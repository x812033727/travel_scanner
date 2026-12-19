"""Show or change the news automation switch from the host.

    python -m app.news_automation.settings_cli                       # show, change nothing
    python -m app.news_automation.settings_cli --enable --writer-provider minimax \\
        --verifier-provider minimax                                   # dry run of a change
    python -m app.news_automation.settings_cli --enable ... --apply --actor-email <admin>

The same settings live on /admin/news; this exists for hosts where nobody can open the
admin page. Changes go through ``service.update_settings`` (audit row, activation-gate
rules), mode and auto-publish are never touched here, and the scanner is only switched
on when the writer and checker vendors have a key, neither is Gemini (its schema adapter
cannot express a news article yet), and Jev is configured -- otherwise every candidate
would fail after spending its Jev calls. The judge (``--judge-enable``, ``--judge-disable``,
``--judge-provider``, ``--judge-model``) has its vendor held to the same while it is
switched on, and not looked at while it is off. A vendor changed without naming a model
puts that role's model back to the new vendor's default. Keys are reported as present or
missing only.
"""

from __future__ import annotations

import argparse
import asyncio
import json
from typing import Any, cast

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.admin.service import load_runtime_settings
from app.ai.subscription import vendor_ready
from app.config import Settings
from app.db import SessionFactory, engine
from app.models import User
from app.news_automation import service
from app.news_automation.models import NewsSource
from app.news_automation.schemas import ProviderName, SettingsWrite
from app.news_automation.sources_cli import admin_actor

PROVIDERS: tuple[ProviderName, ...] = ("openai", "anthropic", "minimax", "gemini")
# Gemini's responseSchema adapter keeps one option of every union (follow-up task
# 2026-09-24-let-gemini-serve-news-stages-without).
UNSUPPORTED_FOR_NEWS = frozenset({"gemini"})


def readiness(runtime: Settings) -> dict[str, bool]:
    # Claude counts as ready on the host's subscription accounts too (app.ai.subscription).
    ready: dict[str, bool] = {name: vendor_ready(runtime, name) for name in PROVIDERS}
    return {**ready, "jev": runtime.jev_configured}


def blockers(payload: SettingsWrite, ready: dict[str, bool]) -> list[str]:
    if not payload.enabled:
        return []
    problems: list[str] = []
    roles = ["writer", "verifier", "editor"]
    # The judge is only called while its switch is on.
    if payload.judge_enabled:
        roles.append("judge")
    for role in roles:
        vendor = cast(str, getattr(payload, f"{role}_provider"))
        if vendor in UNSUPPORTED_FOR_NEWS:
            # The judge reads a story and decides; the other three produce its text.
            task = "judge a news story" if role == "judge" else "write a news article"
            problems.append(f"{role} vendor {vendor} cannot {task} yet")
        elif not ready.get(vendor):
            problems.append(f"{role} vendor {vendor} has no API key configured")
    if not ready["jev"]:
        problems.append("Jev is not configured (its key is in the admin AI vendor card)")
    return problems


async def _source_counts(session: AsyncSession) -> dict[str, int]:
    total = int(await session.scalar(select(func.count()).select_from(NewsSource)) or 0)
    enabled = int(
        await session.scalar(
            select(func.count()).select_from(NewsSource).where(NewsSource.enabled.is_(True))
        )
        or 0
    )
    return {"total": total, "enabled": enabled}


async def run(
    *,
    enable: bool | None,
    writer_provider: str | None,
    writer_model: str | None,
    verifier_provider: str | None,
    verifier_model: str | None,
    apply: bool,
    editor_provider: str | None = None,
    editor_model: str | None = None,
    judge_enabled: bool | None = None,
    judge_provider: str | None = None,
    judge_model: str | None = None,
    deep_enabled: bool | None = None,
    deep_daily: dict[str, int] | None = None,
    actor_email: str | None,
) -> dict[str, Any]:
    try:
        async with SessionFactory() as session:
            view = await service.settings_view(session)
            runtime = await load_runtime_settings(session)
            ready = readiness(runtime)
            current = SettingsWrite.model_validate(
                view.model_dump(include=set(SettingsWrite.model_fields))
            )
            overrides: dict[str, Any] = {}
            if enable is not None:
                overrides["enabled"] = enable
            if judge_enabled is not None:
                overrides["judge_enabled"] = judge_enabled
            if deep_enabled is not None:
                overrides["deep_enabled"] = deep_enabled
            for vertical, count in (deep_daily or {}).items():
                overrides[f"deep_daily_{vertical}"] = count
            for key, value in (
                ("writer_provider", writer_provider),
                ("writer_model", writer_model),
                ("verifier_provider", verifier_provider),
                ("verifier_model", verifier_model),
                ("editor_provider", editor_provider),
                ("editor_model", editor_model),
                ("judge_provider", judge_provider),
                ("judge_model", judge_model),
            ):
                if value is not None:
                    # An empty string means "back to the vendor default".
                    overrides[key] = value or None
            # A vendor change without a model takes the new vendor's default, as the admin
            # page does: the stored id belongs to the vendor being left, and the editor's
            # and the judge's are never empty to begin with.
            for role in ("writer", "verifier", "editor", "judge"):
                vendor = overrides.get(f"{role}_provider")
                if (
                    vendor is not None
                    and vendor != getattr(current, f"{role}_provider")
                    and f"{role}_model" not in overrides
                ):
                    overrides[f"{role}_model"] = None
            wanted = SettingsWrite.model_validate({**current.model_dump(), **overrides})
            changes = {
                key: value
                for key, value in wanted.model_dump().items()
                if getattr(current, key) != value
            }
            problems = blockers(wanted, ready)
            report: dict[str, Any] = {
                "settings": {
                    key: getattr(view, key)
                    for key in (
                        "enabled",
                        "mode",
                        "writer_provider",
                        "writer_model",
                        "verifier_provider",
                        "verifier_model",
                        "editor_provider",
                        "editor_model",
                        "judge_enabled",
                        "judge_provider",
                        "judge_model",
                        "deep_enabled",
                        "deep_daily_ai",
                        "deep_daily_tech",
                        "deep_daily_crypto",
                        "auto_publish_ai",
                        "auto_publish_tech",
                        "auto_publish_crypto",
                    )
                },
                "default_models": view.default_models,
                "keys_configured": ready,
                "sources": await _source_counts(session),
                "changes": changes,
                "blockers": problems,
                "applied": False,
            }
            if not changes or not apply:
                return report
            if problems:
                raise SystemExit("Refusing to apply: " + "; ".join(problems))
            if not actor_email:
                raise SystemExit("--actor-email is required with --apply")
            actor: User | None = await admin_actor(session, actor_email)
            if actor is None:
                raise SystemExit("The actor must be an active administrator")
            session.expunge(actor)
            updated = await service.update_settings(session, actor, wanted)
            report["applied"] = True
            report["settings"] = {key: getattr(updated, key) for key in report["settings"]}
            return report
    finally:
        await engine.dispose()


def deep_daily_option(value: str) -> tuple[str, int]:
    vertical, separator, count = value.partition("=")
    if not separator or vertical not in {"ai", "tech", "crypto"} or not count.isdigit():
        raise argparse.ArgumentTypeError("expected ai=N, tech=N or crypto=N")
    if int(count) > 10:
        raise argparse.ArgumentTypeError("at most 10 deep stories a day")
    return vertical, int(count)


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    switch = parser.add_mutually_exclusive_group()
    switch.add_argument("--enable", dest="enable", action="store_true", default=None)
    switch.add_argument("--disable", dest="enable", action="store_false")
    parser.add_argument("--writer-provider", choices=PROVIDERS)
    parser.add_argument("--writer-model", help="Model id; an empty string restores the default")
    parser.add_argument("--verifier-provider", choices=PROVIDERS)
    parser.add_argument("--verifier-model", help="Model id; an empty string restores the default")
    parser.add_argument("--editor-provider", choices=PROVIDERS)
    parser.add_argument("--editor-model", help="Model id; an empty string restores the default")
    judge = parser.add_mutually_exclusive_group()
    judge.add_argument("--judge-enable", dest="judge_enabled", action="store_true", default=None)
    judge.add_argument("--judge-disable", dest="judge_enabled", action="store_false")
    parser.add_argument("--judge-provider", choices=PROVIDERS)
    parser.add_argument("--judge-model", help="Model id; an empty string restores the default")
    deep = parser.add_mutually_exclusive_group()
    deep.add_argument("--deep-enable", dest="deep_enabled", action="store_true", default=None)
    deep.add_argument("--deep-disable", dest="deep_enabled", action="store_false")
    parser.add_argument(
        "--deep-daily",
        action="append",
        default=[],
        type=deep_daily_option,
        metavar="VERTICAL=N",
        help="Deep stories a vertical may have per Taipei day, 0-10 (ai, tech or crypto)",
    )
    parser.add_argument("--apply", action="store_true", help="Write; show the change otherwise")
    parser.add_argument("--actor-email", help="Administrator the audit row is recorded for")
    args = parser.parse_args()
    report = asyncio.run(
        run(
            enable=args.enable,
            writer_provider=args.writer_provider,
            writer_model=args.writer_model,
            verifier_provider=args.verifier_provider,
            verifier_model=args.verifier_model,
            editor_provider=args.editor_provider,
            editor_model=args.editor_model,
            judge_enabled=args.judge_enabled,
            judge_provider=args.judge_provider,
            judge_model=args.judge_model,
            deep_enabled=args.deep_enabled,
            deep_daily=dict(args.deep_daily),
            apply=args.apply,
            actor_email=args.actor_email,
        )
    )
    print(json.dumps(report, ensure_ascii=False, indent=2, default=str))


if __name__ == "__main__":
    main()

