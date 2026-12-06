"""Google Ads Scripts Cloud Bridge: snapshot ingestion and guardrail-enforced command queue."""

from __future__ import annotations

import math
from datetime import UTC, date, datetime
from typing import Any, Literal, cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import VideoToolToken
from app.video_ads import connection
from app.video_ads.errors import AdsRefused
from app.video_ads.models import VideoAdsCommand, VideoAdsSnapshot
from app.video_ads.schemas import (
    AdsAccountSnapshotOut,
    AdsBridgeSyncIn,
    AdsBridgeSyncOut,
    AdsBudgetMutateIn,
    AdsCampaignSnapshotItem,
    AdsCampaignsOut,
    AdsCommandOut,
    AdsEndDateMutateIn,
    AdsMutationOut,
    AdsStatusMutateIn,
    CommandAction,
    CommandStatus,
    normalize_customer_id,
)


def _norm_customer(raw: str) -> str:
    cleaned = normalize_customer_id(raw)
    if not cleaned or len(cleaned) != 12 or cleaned[3] != "-" or cleaned[7] != "-":
        raise AdsRefused(
            422,
            "video_ads_customer_id_invalid",
            f"無效的 Google Ads 帳戶 ID：{raw}（格式應為 123-456-7890）",
        )
    return cleaned


def _cmd_out(row: VideoAdsCommand) -> AdsCommandOut:
    return AdsCommandOut(
        id=row.id,
        created_at=row.created_at,
        updated_at=row.updated_at,
        token_label=row.token_label,
        customer_id=row.customer_id,
        campaign_id=row.campaign_id,
        campaign_name=row.campaign_name,
        action=cast(CommandAction, row.action),
        payload_json=dict(row.payload_json or {}),
        reason=row.reason,
        status=cast(CommandStatus, row.status),
        executed_at=row.executed_at,
        result_json=dict(row.result_json) if isinstance(row.result_json, dict) else None,
        error_message=row.error_message,
    )


def _effective_campaigns_map(
    snapshot: VideoAdsSnapshot | None,
    pending_commands: list[VideoAdsCommand],
) -> dict[str, dict[str, Any]]:
    """Build current effective campaign state = latest snapshot + any pending queued commands."""
    state: dict[str, dict[str, Any]] = {}
    if snapshot and isinstance(snapshot.campaigns_json, list):
        for raw in snapshot.campaigns_json:
            if not isinstance(raw, dict):
                continue
            cid = str(raw.get("campaign_id") or "").strip()
            if cid:
                state[cid] = dict(raw)
    for cmd in pending_commands:
        entry = state.setdefault(
            cmd.campaign_id,
            {
                "campaign_id": cmd.campaign_id,
                "name": cmd.campaign_name or cmd.campaign_id,
                "status": "UNKNOWN",
                "daily_budget_twd": 0.0,
                "end_date": None,
            },
        )
        payload = cmd.payload_json if isinstance(cmd.payload_json, dict) else {}
        if cmd.action == "set_status" and isinstance(payload.get("status"), str):
            entry["status"] = payload["status"]
        elif cmd.action == "set_budget" and isinstance(
            payload.get("daily_budget_twd"), (int, float)
        ):
            entry["daily_budget_twd"] = float(payload["daily_budget_twd"])
        elif cmd.action == "set_end_date" and isinstance(payload.get("end_date"), str):
            entry["end_date"] = payload["end_date"]
    return state


def _other_enabled_budget_twd(
    campaigns: dict[str, dict[str, Any]], *, exclude_campaign_id: str
) -> int:
    total = 0.0
    for cid, item in campaigns.items():
        if cid == exclude_campaign_id:
            continue
        if str(item.get("status") or "").upper() == "ENABLED":
            budget = item.get("daily_budget_twd")
            if isinstance(budget, (int, float)) and budget > 0:
                total += float(budget)
    return int(math.ceil(total))


async def _pending_for_customer(
    session: AsyncSession, customer_id: str
) -> list[VideoAdsCommand]:
    rows = await session.scalars(
        select(VideoAdsCommand)
        .where(
            VideoAdsCommand.customer_id == customer_id,
            VideoAdsCommand.status == "pending",
        )
        .order_by(VideoAdsCommand.id.asc())
    )
    return list(rows)


async def list_snapshots(
    session: AsyncSession, *, customer_id: str | None = None
) -> AdsCampaignsOut:
    conn = await connection.connection_row(session)
    stmt = select(VideoAdsSnapshot).order_by(VideoAdsSnapshot.customer_id.asc())
    if customer_id:
        stmt = stmt.where(VideoAdsSnapshot.customer_id == _norm_customer(customer_id))
    snapshots = list(await session.scalars(stmt))

    pending_counts_rows = await session.execute(
        select(VideoAdsCommand.customer_id, func.count())
        .where(VideoAdsCommand.status == "pending")
        .group_by(VideoAdsCommand.customer_id)
    )
    pending_map = {str(cid): int(cnt) for cid, cnt in pending_counts_rows.all()}

    accounts: list[AdsAccountSnapshotOut] = []
    for snap in snapshots:
        items = [
            AdsCampaignSnapshotItem.model_validate(item)
            for item in (snap.campaigns_json or [])
            if isinstance(item, dict)
        ]
        accounts.append(
            AdsAccountSnapshotOut(
                customer_id=snap.customer_id,
                account_name=snap.account_name,
                currency_code=snap.currency_code,
                time_zone=snap.time_zone,
                synced_at=snap.synced_at,
                today_total_cost=float(snap.today_total_cost or 0.0),
                campaigns=items,
                summary=dict(snap.summary_json) if isinstance(snap.summary_json, dict) else None,
                pending_commands_count=pending_map.get(snap.customer_id, 0),
            )
        )
    return AdsCampaignsOut(
        guardrails=connection.guardrails_summary(conn),
        accounts=accounts,
    )


async def list_commands(
    session: AsyncSession,
    *,
    customer_id: str | None = None,
    status: CommandStatus | None = None,
    limit: int = 50,
) -> list[AdsCommandOut]:
    capped = min(max(limit, 1), 200)
    stmt = select(VideoAdsCommand).order_by(VideoAdsCommand.id.desc()).limit(capped)
    if customer_id:
        stmt = stmt.where(VideoAdsCommand.customer_id == _norm_customer(customer_id))
    if status:
        stmt = stmt.where(VideoAdsCommand.status == status)
    rows = await session.scalars(stmt)
    return [_cmd_out(row) for row in rows]


async def enqueue_status_change(
    session: AsyncSession,
    *,
    tool: VideoToolToken,
    customer_id: str,
    campaign_id: str,
    payload: AdsStatusMutateIn,
) -> AdsMutationOut:
    cid = _norm_customer(customer_id)
    conn = await connection.connection_row(session)
    connection.enforce_autopilot_enabled(conn, dry_run=payload.dry_run)

    snapshot = await session.get(VideoAdsSnapshot, cid)
    pending = await _pending_for_customer(session, cid)
    effective = _effective_campaigns_map(snapshot, pending)
    current = effective.get(campaign_id, {})
    campaign_name = str(current.get("name")) if current.get("name") else None
    before_status = str(current.get("status") or "UNKNOWN")

    if payload.status == "ENABLED":
        raw_budget = current.get("daily_budget_twd")
        req_budget = (
            int(math.ceil(float(raw_budget))) if isinstance(raw_budget, (int, float)) else 0
        )
        if req_budget > 0:
            other_total = _other_enabled_budget_twd(effective, exclude_campaign_id=campaign_id)
            connection.enforce_budget_caps(
                conn,
                requested_daily_twd=req_budget,
                other_enabled_total_twd=other_total,
            )

    before = {"status": before_status}
    after = {"status": payload.status}
    queued_cmd: VideoAdsCommand | None = None

    if not payload.dry_run:
        queued_cmd = VideoAdsCommand(
            token_id=tool.id,
            token_label=tool.name[:100],
            customer_id=cid,
            campaign_id=campaign_id,
            campaign_name=campaign_name,
            action="set_status",
            payload_json={"status": payload.status},
            reason=payload.reason,
            status="pending",
        )
        session.add(queued_cmd)
        await session.flush()

    connection.record_audit_log(
        session,
        token_id=tool.id,
        token_label=tool.name,
        action="campaign.set_status",
        customer_id=cid,
        target_id=campaign_id,
        dry_run=payload.dry_run,
        reason=payload.reason,
        before_json=before,
        after_json=after,
        status="dry_run" if payload.dry_run else "queued",
    )
    await session.commit()
    return AdsMutationOut(
        dry_run=payload.dry_run,
        queued=queued_cmd is not None,
        customer_id=cid,
        campaign_id=campaign_id,
        campaign_name=campaign_name,
        action="set_status",
        before=before,
        after=after,
        command=_cmd_out(queued_cmd) if queued_cmd is not None else None,
    )


async def enqueue_budget_change(
    session: AsyncSession,
    *,
    tool: VideoToolToken,
    customer_id: str,
    campaign_id: str,
    payload: AdsBudgetMutateIn,
) -> AdsMutationOut:
    cid = _norm_customer(customer_id)
    conn = await connection.connection_row(session)
    connection.enforce_autopilot_enabled(conn, dry_run=payload.dry_run)

    snapshot = await session.get(VideoAdsSnapshot, cid)
    pending = await _pending_for_customer(session, cid)
    effective = _effective_campaigns_map(snapshot, pending)
    current = effective.get(campaign_id, {})
    campaign_name = str(current.get("name")) if current.get("name") else None

    other_total = _other_enabled_budget_twd(effective, exclude_campaign_id=campaign_id)
    connection.enforce_budget_caps(
        conn,
        requested_daily_twd=payload.daily_budget_twd,
        other_enabled_total_twd=other_total,
    )

    before = {"daily_budget_twd": current.get("daily_budget_twd")}
    after = {"daily_budget_twd": payload.daily_budget_twd}
    queued_cmd: VideoAdsCommand | None = None

    if not payload.dry_run:
        queued_cmd = VideoAdsCommand(
            token_id=tool.id,
            token_label=tool.name[:100],
            customer_id=cid,
            campaign_id=campaign_id,
            campaign_name=campaign_name,
            action="set_budget",
            payload_json={"daily_budget_twd": payload.daily_budget_twd},
            reason=payload.reason,
            status="pending",
        )
        session.add(queued_cmd)
        await session.flush()

    connection.record_audit_log(
        session,
        token_id=tool.id,
        token_label=tool.name,
        action="campaign.set_budget",
        customer_id=cid,
        target_id=campaign_id,
        dry_run=payload.dry_run,
        reason=payload.reason,
        before_json=before,
        after_json=after,
        status="dry_run" if payload.dry_run else "queued",
    )
    await session.commit()
    return AdsMutationOut(
        dry_run=payload.dry_run,
        queued=queued_cmd is not None,
        customer_id=cid,
        campaign_id=campaign_id,
        campaign_name=campaign_name,
        action="set_budget",
        before=before,
        after=after,
        command=_cmd_out(queued_cmd) if queued_cmd is not None else None,
    )


async def enqueue_end_date_change(
    session: AsyncSession,
    *,
    tool: VideoToolToken,
    customer_id: str,
    campaign_id: str,
    payload: AdsEndDateMutateIn,
    today: date | None = None,
) -> AdsMutationOut:
    cid = _norm_customer(customer_id)
    conn = await connection.connection_row(session)
    connection.enforce_autopilot_enabled(conn, dry_run=payload.dry_run)

    current_day = today or datetime.now(UTC).date()
    if payload.end_date < current_day:
        raise AdsRefused(
            422,
            "video_ads_end_date_in_past",
            f"結束日期 {payload.end_date.isoformat()} 不可早於今天 {current_day.isoformat()}",
        )

    snapshot = await session.get(VideoAdsSnapshot, cid)
    pending = await _pending_for_customer(session, cid)
    effective = _effective_campaigns_map(snapshot, pending)
    current = effective.get(campaign_id, {})
    campaign_name = str(current.get("name")) if current.get("name") else None

    before = {"end_date": current.get("end_date")}
    after = {"end_date": payload.end_date.isoformat()}
    queued_cmd: VideoAdsCommand | None = None

    if not payload.dry_run:
        queued_cmd = VideoAdsCommand(
            token_id=tool.id,
            token_label=tool.name[:100],
            customer_id=cid,
            campaign_id=campaign_id,
            campaign_name=campaign_name,
            action="set_end_date",
            payload_json={"end_date": payload.end_date.isoformat()},
            reason=payload.reason,
            status="pending",
        )
        session.add(queued_cmd)
        await session.flush()

    connection.record_audit_log(
        session,
        token_id=tool.id,
        token_label=tool.name,
        action="campaign.set_end_date",
        customer_id=cid,
        target_id=campaign_id,
        dry_run=payload.dry_run,
        reason=payload.reason,
        before_json=before,
        after_json=after,
        status="dry_run" if payload.dry_run else "queued",
    )
    await session.commit()
    return AdsMutationOut(
        dry_run=payload.dry_run,
        queued=queued_cmd is not None,
        customer_id=cid,
        campaign_id=campaign_id,
        campaign_name=campaign_name,
        action="set_end_date",
        before=before,
        after=after,
        command=_cmd_out(queued_cmd) if queued_cmd is not None else None,
    )


async def cancel_command(
    session: AsyncSession,
    *,
    command_id: int,
    actor_token_id: Any,
    actor_label: str,
) -> AdsCommandOut:
    cmd = await session.get(VideoAdsCommand, command_id)
    if cmd is None:
        raise AdsRefused(404, "video_ads_command_not_found", f"找不到指令 #{command_id}")
    if cmd.status != "pending":
        raise AdsRefused(
            409,
            "video_ads_command_not_pending",
            f"指令 #{command_id} 狀態為 {cmd.status}，無法取消",
        )
    cmd.status = "cancelled"
    cmd.updated_at = datetime.now(UTC)
    connection.record_audit_log(
        session,
        token_id=actor_token_id,
        token_label=actor_label,
        action="command.cancelled",
        customer_id=cmd.customer_id,
        target_id=str(cmd.id),
        status="cancelled",
        before_json={"status": "pending", "action": cmd.action},
        after_json={"status": "cancelled"},
    )
    await session.commit()
    return _cmd_out(cmd)


async def sync_bridge(
    session: AsyncSession,
    *,
    tool: VideoToolToken,
    payload: AdsBridgeSyncIn,
) -> AdsBridgeSyncOut:
    """Ingest hourly Google Ads Script snapshot + acks, and return approved pending commands."""
    cid = _norm_customer(payload.customer_id)
    now = datetime.now(UTC)
    conn = await connection.connection_row(session)

    # 1. Upsert live account snapshot
    snap = await session.get(VideoAdsSnapshot, cid)
    serialized_campaigns = [item.model_dump() for item in payload.campaigns]
    if snap is None:
        snap = VideoAdsSnapshot(
            customer_id=cid,
            account_name=payload.account_name,
            currency_code=payload.currency_code,
            time_zone=payload.time_zone,
            synced_at=now,
            today_total_cost=payload.today_total_cost,
            campaigns_json=serialized_campaigns,
            summary_json=payload.summary,
            updated_at=now,
        )
        session.add(snap)
    else:
        snap.account_name = payload.account_name or snap.account_name
        snap.currency_code = payload.currency_code
        snap.time_zone = payload.time_zone or snap.time_zone
        snap.synced_at = now
        snap.today_total_cost = payload.today_total_cost
        snap.campaigns_json = serialized_campaigns
        snap.summary_json = payload.summary
        snap.updated_at = now

    # 2. Apply execution acknowledgements from the script
    results_processed = 0
    for ack in payload.command_results:
        cmd = await session.get(VideoAdsCommand, ack.command_id)
        if cmd is None or cmd.customer_id != cid or cmd.status != "pending":
            continue
        ack_status: Literal["applied", "failed"] = ack.status
        cmd.status = ack_status
        cmd.executed_at = now
        cmd.updated_at = now
        cmd.result_json = ack.result
        cmd.error_message = ack.error_message
        results_processed += 1
        connection.record_audit_log(
            session,
            token_id=tool.id,
            token_label=tool.name,
            action=f"bridge.{cmd.action}",
            customer_id=cid,
            target_id=cmd.campaign_id,
            reason=cmd.reason,
            after_json=ack.result or cmd.payload_json,
            status=ack_status,
            error_message=ack.error_message,
        )

    connection.record_audit_log(
        session,
        token_id=tool.id,
        token_label=tool.name,
        action="bridge.sync",
        customer_id=cid,
        target_id=cid,
        status="ok",
        after_json={
            "campaigns_count": len(serialized_campaigns),
            "today_total_cost": payload.today_total_cost,
            "results_processed": results_processed,
            "autopilot_enabled": bool(conn.autopilot_enabled),
        },
    )
    await session.flush()

    # 3. Double Kill Switch: only dispatch pending commands when autopilot_enabled is ON
    pending_out: list[AdsCommandOut] = []
    if conn.autopilot_enabled:
        pending_rows = await _pending_for_customer(session, cid)
        pending_out = [_cmd_out(item) for item in pending_rows]

    await session.commit()
    return AdsBridgeSyncOut(
        customer_id=cid,
        synced_at=now,
        campaigns_recorded=len(serialized_campaigns),
        results_processed=results_processed,
        guardrails=connection.guardrails_summary(conn),
        pending_commands=pending_out,
    )
