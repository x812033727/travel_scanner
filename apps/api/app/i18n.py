from contextvars import ContextVar, Token
from typing import Annotated, Literal

from fastapi import Header

from app.travel_services.errors import SERVICE_ERRORS

Locale = Literal["en", "ja", "ko", "zh-TW", "zh-CN"]
LOCALES: tuple[Locale, ...] = ("en", "ja", "ko", "zh-TW", "zh-CN")
DEFAULT_LOCALE: Locale = "zh-TW"

# The locale of the request being served, bound by RequestContextMiddleware so
# deep serializers (trip items, for one) can localize without every caller
# threading the header through. Outside a request it is the site default.
_request_locale: ContextVar[Locale] = ContextVar("request_locale", default=DEFAULT_LOCALE)

PROVIDER_LOCALES: dict[str, dict[Locale, str]] = {
    "google": {locale: locale for locale in LOCALES},
    "booking": {
        "en": "en-gb",
        "ja": "ja",
        "ko": "ko",
        "zh-TW": "zh-tw",
        "zh-CN": "zh-cn",
    },
    # Klook's own hreflang set on a product page, which keeps one slug per product and
    # varies only this path segment. "en" has no unqualified form there -- every English
    # alternate is a country edition -- so en-US stands in for the site's generic English.
    "klook": {
        "en": "en-US",
        "ja": "ja",
        "ko": "ko",
        "zh-TW": "zh-TW",
        "zh-CN": "zh-CN",
    },
    "skyscanner": {locale: locale for locale in LOCALES},
}

PROBLEM_TITLES: dict[Locale, dict[int | str, str]] = {
    "en": {
        400: "Invalid request",
        401: "Sign-in required",
        402: "Not enough uses",
        403: "Permission denied",
        404: "Not found",
        409: "Data conflict",
        422: "Invalid input",
        429: "Too many requests",
        500: "Server error",
        503: "Service unavailable",
        "default": "Request not completed",
    },
    "ja": {
        400: "リクエストが正しくありません",
        401: "ログインが必要です",
        402: "利用回数が不足しています",
        403: "権限がありません",
        404: "データが見つかりません",
        409: "データが競合しています",
        422: "入力内容が正しくありません",
        429: "操作が多すぎます",
        500: "サーバーエラー",
        503: "サービスを利用できません",
        "default": "リクエストを完了できませんでした",
    },
    "ko": {
        400: "잘못된 요청",
        401: "로그인이 필요합니다",
        402: "사용 횟수가 부족합니다",
        403: "권한이 없습니다",
        404: "데이터를 찾을 수 없습니다",
        409: "데이터 충돌",
        422: "잘못된 입력",
        429: "요청이 너무 많습니다",
        500: "서버 오류",
        503: "서비스를 사용할 수 없습니다",
        "default": "요청을 완료하지 못했습니다",
    },
    "zh-TW": {
        400: "請求內容不正確",
        401: "需要登入",
        402: "可用次數不足",
        403: "沒有操作權限",
        404: "找不到資料",
        409: "資料狀態衝突",
        422: "輸入內容不正確",
        429: "操作太頻繁",
        500: "伺服器發生錯誤",
        503: "服務暫時無法使用",
        "default": "請求未完成",
    },
    "zh-CN": {
        400: "请求内容不正确",
        401: "需要登录",
        402: "可用次数不足",
        403: "没有操作权限",
        404: "找不到数据",
        409: "数据状态冲突",
        422: "输入内容不正确",
        429: "操作太频繁",
        500: "服务器发生错误",
        503: "服务暂时无法使用",
        "default": "请求未完成",
    },
}

GENERIC_DETAILS: dict[Locale, str] = {
    "en": "The request could not be completed. Please try again.",
    "ja": "リクエストを完了できませんでした。もう一度お試しください。",
    "ko": "요청을 완료하지 못했습니다. 다시 시도해 주세요.",
    "zh-TW": "請求未完成，請稍後再試。",
    "zh-CN": "请求未完成，请稍后再试。",
}

OAUTH_ERROR_DETAILS: dict[Locale, dict[str, str]] = {
    "en": {
        "runpod_cap_reached": "This month's RunPod spending cap has been reached.",
        "runpod_no_stock": "RunPod has no stock of this GPU right now.",
        "runpod_volume_failed": "RunPod could not complete the storage request.",
        "runpod_create_failed": "RunPod could not start the pod.",
        "runpod_not_configured": "The RunPod settings are not complete yet.",
        "runpod_pod_running": "A RunPod pod is already running.",
        "runpod_pod_stopped": "This RunPod pod has already stopped.",
        "runpod_session_not_found": "This RunPod pod could not be found.",
        "runpod_stop_failed": "RunPod could not stop the pod.",
        "video_tool_token_no_runpod": "This video tool token has no RunPod access.",
        "video_tool_token_no_flow": "This video tool token has no Flow / Flow Music MCP access.",
        "flow_mcp_gateway_disabled": "The Flow MCP gateway is not enabled or configured yet.",
        "flow_mcp_gateway_unavailable": "The host Flow MCP gateway is not responding.",
        "flow_mcp_body_too_large": "The MCP request body exceeds the 1 MiB limit.",
        "flow_mcp_invalid_json": "The MCP request must be valid JSON.",
        "flow_mcp_invalid_jsonrpc": "The MCP request must be a valid JSON-RPC 2.0 object.",
        "flow_mcp_method_not_allowed": "This MCP method is not allowed.",
        "password_not_set": "This account does not have a password yet",
        "password_too_common": (
            "That password is too easy to guess. Choose one that is not a common string "
            "and is unrelated to your email address."
        ),
        "oauth_cancelled": "Sign-in was cancelled",
        "oauth_state_invalid": "This sign-in request expired. Please try again.",
        "oauth_state_unavailable": "Sign-in verification is temporarily unavailable",
        "oauth_nonce_invalid": "This sign-in request is no longer valid",
        "oauth_token_invalid": "The provider could not verify this account",
        "oauth_secret_unreadable": "The provider credential could not be read",
        "oauth_email_required": "A verified email is required to create an account",
        "oauth_account_exists": (
            "An account already uses this email. Sign in and link it from Account."
        ),
        "oauth_identity_conflict": "This provider account is linked to another member",
        "oauth_identity_revoked": "Sign in and link this provider account again",
        "oauth_provider_unavailable": "This sign-in provider is not configured",
        "oauth_link_session_invalid": "The account-linking session expired",
        "oauth_identity_not_found": "This sign-in method could not be found",
        "oauth_last_method": "Keep at least one working sign-in method",
        # Added 2026-09-07: every public error code the API raises now says what
        # went wrong. Before this a reader outside zh-TW got GENERIC_DETAILS —
        # one sentence for 124 different problems.
        "admin_required": "This is for system administrators only",
        "affiliate_link_expired": "This partner link has expired. Refresh the page and try again",
        "affiliate_link_invalid": "This partner link is not valid",
        "affiliate_link_not_found": "That partner link could not be found",
        "affiliate_destination_not_found": "That destination could not be found",
        "affiliate_link_unavailable": "That partner link is temporarily unavailable",
        "affiliate_offer_not_found": "That partner offer could not be found",
        "affiliate_partner_not_found": "That partner could not be found",
        "affiliate_source_invalid": "Choose a search or a saved trip first",
        "ai_accounts_agent_invalid_response": "The AI accounts agent returned a malformed response",
        "ai_accounts_agent_unavailable": "The AI accounts agent is unavailable right now",
        "ai_accounts_disabled": "AI account management is not enabled",
        "ai_planner_unavailable": (
            "The AI planner is temporarily unavailable and did not read your description. Try "
            "again shortly"
        ),
        "alert_exists": "This item already has a price alert",
        "alert_limit_reached": "You have reached the limit of 20 price alerts",
        "alert_not_found": "That price alert could not be found",
        "alert_resource_not_found": "There is nothing to track at that price",
        "alert_update_empty": "Change at least one field of the price alert",
        "area_requires_destination": "Filtering by area needs a destination as well",
        "clickout_unavailable": "No secure booking link is available right now",
        "day_outside_trip": "That day is outside the trip's dates",
        "dependencies_unavailable": "The database, its schema or Redis is unavailable",
        "deployment_admin_required": "This is for deployment administrators only",
        "destination_id_required": "Use destination_id for an extension city",
        "destination_mismatch": "city_code and destination_id do not agree",
        "destination_required": "Give either city_code or destination_id",
        "expense_not_found": "That expense could not be found",
        "flight_anchor_unavailable": "The trip's dates are incomplete, so a flight cannot be set",
        "flight_status_item_not_found": "That flight item could not be found",
        "flight_status_lookup_expired": "This flight status lookup has expired",
        "flight_status_lookup_not_found": "That flight status lookup could not be found",
        "flight_track_unavailable": "The schedule has no actual track for this flight yet",
        "flightaware_not_configured": "FlightAware flight status is not enabled",
        "flightaware_unavailable": (
            "FlightAware data is unavailable right now. Please try again later"
        ),
        "food_merchant_location_unverified": "This shop's location has not been verified yet",
        "fx_rate_unavailable": "That exchange rate is unavailable right now",
        "holiday_country_unknown": "There is no holiday data for that country",
        "holiday_range_invalid": "The end date is before the start date",
        "holiday_range_too_wide": "Holidays can be looked up three years at a time",
        "hotel_offer_expired": (
            "This offer has expired. Refresh the hotel comparison and choose again"
        ),
        "hotspot_official_website_invalid": "An official website must be a public HTTPS URL",
        "hotspot_official_website_not_official": (
            "This address is not an official website we can approve"
        ),
        "hotspot_source_not_found": "That source could not be found",
        "idempotency_key_required": "An Idempotency-Key header is required",
        "idempotency_key_reused": (
            "This Idempotency-Key has already been used for another operation"
        ),
        "idempotency_result_unavailable": (
            "This Idempotency-Key has no replayable result; use a new key"
        ),
        "invalid_external_reference": "An external reference must be 1 to 200 characters",
        "invalid_food_cursor": "That food page cursor is not valid",
        "invalid_line_link_token": "That LINE link token is not valid",
        "invalid_line_signature": "The LINE webhook signature is not valid",
        "invalid_line_webhook": "The LINE webhook payload is not valid",
        "invalid_place_bias": "A place search centre needs both a latitude and a longitude",
        "invalid_place_kinds": "Place kinds currently support cities only",
        "invalid_place_query": "A place keyword must be 2 to 120 characters",
        "invalid_place_regions": "Place search currently covers Japan, South Korea and Thailand",
        "invalid_session_token": "That place search session token is not valid",
        "invalid_usage_cursor": "That usage history cursor is not valid",
        "invalid_user": "This account cannot be used right now",
        "itinerary_candidate_invalid": (
            "The planner returned a place that does not exist in the catalog"
        ),
        "itinerary_candidates_changed": "Some places or shops have changed. Preview the plan again",
        "itinerary_date_out_of_range": "That meal date is outside the trip",
        "itinerary_exact_locations_required": (
            "There are not enough verified places or shops, so the plan is unchanged"
        ),
        "itinerary_optimization_limit": "Too many movable places in one day. Lock some items first",
        "itinerary_optimization_unavailable": "No comparable route result came back",
        "itinerary_optimization_unchanged": (
            "This is already the suggested order, so there is nothing to apply"
        ),
        "itinerary_preview_expired": "This plan preview has expired. Generate it again",
        "itinerary_preview_stale": "The plan's items have changed. Preview it again",
        "line_api_unavailable": "The LINE API is temporarily unavailable",
        "line_delivery_failed": "The LINE test message could not be sent right now",
        "line_friend_required": "Add the LINE official account as a friend again",
        "line_not_configured": "LINE price alerts are not enabled",
        "line_not_linked": "No LINE account is linked yet",
        "line_webhook_too_large": "The LINE webhook payload is too large",
        "location_resolve_in_progress": "The same place is already being matched. Please wait",
        "meal_skip_not_supported": "Only lunch and dinner can be skipped",
        "naver_maps_not_configured": "NAVER Maps place search is not enabled",
        "offer_expired": "This offer has expired. Check the price again before booking",
        "offer_not_found": "That offer could not be found",
        "offer_unreadable": "This offer can no longer be read",
        "photo_not_found": "No photo is available for this place",
        "photo_provider_unavailable": "The place photo service is temporarily unavailable",
        "place_not_found": "That place could not be found",
        "place_provider_not_configured": "Place search for South Korea is not enabled",
        "place_provider_not_found": "That place source is not supported",
        "plan_not_found": "That optimization result could not be found",
        "planner_budget_reached": (
            "AI planning has reached its limit for now, so your description was not read. "
            "Try again later"
        ),
        "provider_not_configured": "No live pricing provider is available for this search",
        "provider_unavailable": "The original flight provider is unavailable right now",
        "rate_limit_unavailable": "The safety check service is temporarily unavailable",
        "registration_closed": "New accounts are paused right now",
        "route_apply_in_progress": "The same route is already being applied. Please wait",
        "route_compute_in_progress": "A route for the same day is already being calculated",
        "route_default_mode_mismatch": "Preview the day's default transport mode first",
        "route_items_insufficient": "At least two items with a location are needed",
        "route_items_invalid": "The start and the end must be items on the same day",
        "route_items_limit": "Too many places in one request. Pick a single day or a smaller range",
        "route_items_not_adjacent": (
            "Routes can only be calculated between adjacent items on the same day"
        ),
        "route_location_unavailable": "Confirm both of these places before looking up a route",
        "route_preview_expired": "This route preview has expired. Look it up again",
        "route_provider_not_configured": (
            "The routing service for this transport mode is not enabled yet"
        ),
        "route_queue_unavailable": "The background routing service is temporarily unavailable",
        "route_unavailable": "No usable route came back. Please try again later",
        "saved_item_not_found": "That saved item could not be found",
        "search_not_expandable": "This search is not the kind that can take more flight sources",
        "search_offers_unreadable": (
            "The flight offers saved with this search can no longer be read"
        ),
        "session_expired": "Your session has expired. Please sign in again",
        "shared_trip_not_found": "That shared trip could not be found",
        "system_itinerary_item_immutable": (
            "Fixed flight, hotel and meal cards can only be created by the system"
        ),
        "travel_provider_unavailable": "No live pricing provider is available for this trip",
        "trip_item_not_found": "That item could not be found",
        "trip_ledger_full": "This trip's expense list is full",
        "trip_ledger_not_empty": (
            "The currency cannot change while there are expenses. Clear them first"
        ),
        "trip_place_not_found": "That unscheduled place could not be found",
        "trip_places_empty": "Paste at least one place or Google Maps link",
        "trip_places_too_many_lines": "Too many places in one paste. Paste them in smaller batches",
        "trip_planning_fields_missing": (
            "The trip has no destination or dates, so it cannot be re-planned"
        ),
        "trip_reoptimization_unavailable": (
            "The providers returned no usable combination for this trip"
        ),
        "trip_search_missing": "The original search is no longer available",
        "unsupported_area": "This destination has no such area",
        "unsupported_city_code": "That city code is not supported",
        "unsupported_region": "Destination discovery covers Japan, South Korea and Thailand",
        "usage_balance_invalid": "The reserved-use balance is in an inconsistent state",
        "usage_operation_unknown": "That usage operation is not recognised",
        "usage_package_not_found": "That usage pack could not be found",
        "weather_api_not_enabled": (
            "The Google Weather API is not enabled, or the server key does not allow it"
        ),
        "weather_location_unavailable": (
            "The trip has no usable coordinates yet. Confirm at least one place first"
        ),
        "weather_not_configured": "The weather service is not set up",
        "weather_provider_rejected": (
            "MET Norway rejected the request; check the User-Agent setting"
        ),
        "weather_provider_unavailable": "Google Weather is temporarily not responding",
        "weather_rate_limited": "The Google Weather quota is temporarily exhausted",
        "weather_response_invalid": "The Google Weather response was incomplete",
        "food_area_not_found": "That area could not be found",
        "food_merchant_not_found": "That shop could not be found",
        "google_maps_not_configured": "Google Maps place data is not configured",
        "hotspot_intro_ai_quota_exhausted": "Today's introduction generation quota is used up",
        "queue_unavailable": "The background queue is temporarily unavailable",
        "unsupported_destination": "That destination link includes something we do not support",
        "usage_account_missing": "This account does not have a usage balance yet",
    },
    "ja": {
        "runpod_cap_reached": "今月の RunPod 利用上限に達しました。",
        "runpod_no_stock": "この GPU は現在 RunPod に在庫がありません。",
        "runpod_volume_failed": "RunPod のストレージ操作を完了できませんでした。",
        "runpod_create_failed": "RunPod で pod を起動できませんでした。",
        "runpod_not_configured": "RunPod の設定がまだ完了していません。",
        "runpod_pod_running": "RunPod の pod がすでに稼働中です。",
        "runpod_pod_stopped": "この RunPod の pod はすでに停止しています。",
        "runpod_session_not_found": "この RunPod の pod が見つかりません。",
        "runpod_stop_failed": "RunPod で pod を停止できませんでした。",
        "video_tool_token_no_runpod": "この動画ツールトークンには RunPod の権限がありません。",
        "video_tool_token_no_flow": (
            "この動画ツールトークンには Flow / Flow Music MCP の権限がありません。"
        ),
        "flow_mcp_gateway_disabled": "Flow MCP ゲートウェイはまだ有効化または設定されていません。",
        "flow_mcp_gateway_unavailable": "ホストの Flow MCP ゲートウェイが応答していません。",
        "flow_mcp_body_too_large": "MCP リクエスト本文が 1 MiB の上限を超えています。",
        "flow_mcp_invalid_json": "MCP リクエストは有効な JSON である必要があります。",
        "flow_mcp_invalid_jsonrpc": (
            "MCP リクエストは有効な JSON-RPC 2.0 オブジェクトである必要があります。"
        ),
        "flow_mcp_method_not_allowed": "この MCP メソッドは許可されていません。",
        "password_not_set": "このアカウントにはまだパスワードがありません",
        "password_too_common": (
            "このパスワードは推測されやすすぎます。よくある文字列ではなく、"
            "メールアドレスとも関係のないものを設定してください。"
        ),
        "oauth_cancelled": "ログインをキャンセルしました",
        "oauth_state_invalid": "ログイン操作の有効期限が切れました。もう一度お試しください",
        "oauth_state_unavailable": "ログイン確認を一時的に利用できません",
        "oauth_nonce_invalid": "このログイン操作は無効です",
        "oauth_token_invalid": "プロバイダーでアカウントを確認できませんでした",
        "oauth_secret_unreadable": "ログイン資格情報を読み取れませんでした",
        "oauth_email_required": "アカウント作成には確認済みメールアドレスが必要です",
        "oauth_account_exists": (
            "このメールのアカウントは既にあります。ログイン後、アカウント画面で連携してください"
        ),
        "oauth_identity_conflict": "このプロバイダーアカウントは別の会員に連携されています",
        "oauth_identity_revoked": "ログイン後、このプロバイダーを再連携してください",
        "oauth_provider_unavailable": "このログイン方法は未設定です",
        "oauth_link_session_invalid": "アカウント連携の有効期限が切れました",
        "oauth_identity_not_found": "このログイン方法が見つかりません",
        "oauth_last_method": "利用可能なログイン方法を1つ以上残してください",
        # Added 2026-09-07: every public error code the API raises now says what
        # went wrong. Before this a reader outside zh-TW got GENERIC_DETAILS —
        # one sentence for 124 different problems.
        "admin_required": "この機能はシステム管理者専用です",
        "affiliate_link_expired": "提携リンクの有効期限が切れています。ページを更新してください",
        "affiliate_link_invalid": "この提携リンクは無効です",
        "affiliate_link_not_found": "提携リンクが見つかりません",
        "affiliate_destination_not_found": "目的地が見つかりません",
        "affiliate_link_unavailable": "提携リンクを一時的に利用できません",
        "affiliate_offer_not_found": "提携オファーが見つかりません",
        "affiliate_partner_not_found": "提携先が見つかりません",
        "affiliate_source_invalid": "検索か保存済みの旅程を指定してください",
        "ai_accounts_agent_invalid_response": (
            "AI アカウントエージェントの応答形式が正しくありません"
        ),
        "ai_accounts_agent_unavailable": "AI アカウントエージェントに現在接続できません",
        "ai_accounts_disabled": "AI アカウント管理は有効になっていません",
        "ai_planner_unavailable": (
            "AI プランナーが一時的に利用できず、入力内容は読み取られませんでした。"
            "しばらくしてからお試しください"
        ),
        "alert_exists": "この項目にはすでに価格通知があります",
        "alert_limit_reached": "価格通知は 20 件までです",
        "alert_not_found": "この価格通知が見つかりません",
        "alert_resource_not_found": "追跡できる価格の対象が見つかりません",
        "alert_update_empty": "価格通知の項目を少なくとも一つ変更してください",
        "area_requires_destination": "エリアで絞り込むには目的地の指定も必要です",
        "clickout_unavailable": "現在利用できる安全な予約リンクがありません",
        "day_outside_trip": "その日は旅程の期間外です",
        "dependencies_unavailable": "データベース、スキーマ、または Redis が利用できません",
        "deployment_admin_required": "この機能はデプロイ管理者専用です",
        "destination_id_required": "拡張都市には destination_id を使ってください",
        "destination_mismatch": "city_code と destination_id が一致しません",
        "destination_required": "city_code か destination_id のどちらかが必要です",
        "expense_not_found": "この明細が見つかりません",
        "flight_anchor_unavailable": "旅程の日付が揃っていないため、航空券を設定できません",
        "flight_status_item_not_found": "この航空券の項目が見つかりません",
        "flight_status_lookup_expired": "この運航状況の照会は期限切れです",
        "flight_status_lookup_not_found": "この運航状況の照会が見つかりません",
        "flight_track_unavailable": "この便の実際の航跡データはまだありません",
        "flightaware_not_configured": "FlightAware の運航状況は有効になっていません",
        "flightaware_unavailable": (
            "FlightAware の運航データを取得できません。しばらくしてからお試しください"
        ),
        "food_merchant_location_unverified": "この店舗の場所はまだ確認されていません",
        "fx_rate_unavailable": "この為替レートは現在取得できません",
        "holiday_country_unknown": "その国の祝日データはありません",
        "holiday_range_invalid": "終了日が開始日より前です",
        "holiday_range_too_wide": "祝日は一度に三年分まで照会できます",
        "hotel_offer_expired": "この料金は期限切れです。ホテル比較を更新してから選び直してください",
        "hotspot_official_website_invalid": (
            "公式サイトは公開された HTTPS の URL である必要があります"
        ),
        "hotspot_official_website_not_official": "この URL は承認できる公式サイトではありません",
        "hotspot_source_not_found": "このスポットの情報源が見つかりません",
        "idempotency_key_required": "Idempotency-Key ヘッダーが必要です",
        "idempotency_key_reused": "この Idempotency-Key は別の操作ですでに使われています",
        "idempotency_result_unavailable": (
            "この Idempotency-Key には再生できる結果がありません。新しいキーを使ってください"
        ),
        "invalid_external_reference": "外部参照は 1〜200 文字にしてください",
        "invalid_food_cursor": "グルメ一覧のページ位置が不正です",
        "invalid_line_link_token": "LINE の連携トークンの形式が正しくありません",
        "invalid_line_signature": "LINE Webhook の署名が無効です",
        "invalid_line_webhook": "LINE Webhook の形式が無効です",
        "invalid_place_bias": "地点検索の中心には緯度と経度の両方が必要です",
        "invalid_place_kinds": "地点の種類は現在 cities のみ対応しています",
        "invalid_place_query": "地点のキーワードは 2〜120 文字にしてください",
        "invalid_place_regions": "地点検索は現在、日本・韓国・タイに対応しています",
        "invalid_session_token": "地点検索のセッションコードの形式が正しくありません",
        "invalid_usage_cursor": "利用履歴のページ位置が不正です",
        "invalid_user": "このアカウントは現在利用できません",
        "itinerary_candidate_invalid": "AI が登録されていない場所を返しました",
        "itinerary_candidates_changed": (
            "一部のスポットや店舗が変更されました。もう一度プレビューしてください"
        ),
        "itinerary_date_out_of_range": "食事の日付が旅程の範囲外です",
        "itinerary_exact_locations_required": (
            "確認済みのスポットや店舗が足りないため、旅程は変更されません"
        ),
        "itinerary_optimization_limit": (
            "一日に最適化できる移動可能な場所が多すぎます。いくつか固定してください"
        ),
        "itinerary_optimization_unavailable": "比較できる動線の結果が得られませんでした",
        "itinerary_optimization_unchanged": (
            "すでに推奨どおりの並びなので、適用するものがありません"
        ),
        "itinerary_preview_expired": "旅程のプレビューが期限切れです。もう一度作成してください",
        "itinerary_preview_stale": "旅程の項目が変更されました。もう一度プレビューしてください",
        "line_api_unavailable": "LINE の API が一時的に利用できません",
        "line_delivery_failed": "LINE のテストメッセージを送信できませんでした",
        "line_friend_required": "LINE 公式アカウントを友だちに追加し直してください",
        "line_not_configured": "LINE の価格通知は有効になっていません",
        "line_not_linked": "LINE アカウントがまだ連携されていません",
        "line_webhook_too_large": "LINE Webhook の内容が大きすぎます",
        "location_resolve_in_progress": "同じ場所を照合中です。しばらくお待ちください",
        "meal_skip_not_supported": "スキップできるのは昼食と夕食だけです",
        "naver_maps_not_configured": "NAVER マップの地点検索は有効になっていません",
        "offer_expired": "この料金は期限切れです。予約前に再度確認してください",
        "offer_not_found": "この料金が見つかりません",
        "offer_unreadable": "この料金は読み取れなくなりました",
        "photo_not_found": "この場所の写真はありません",
        "photo_provider_unavailable": "地点写真のサービスが一時的に利用できません",
        "place_not_found": "この地点が見つかりません",
        "place_provider_not_configured": "韓国の地点検索は有効になっていません",
        "place_provider_not_found": "対応していない地点の提供元です",
        "plan_not_found": "最適化のプランが見つかりません",
        "planner_budget_reached": (
            "現在 AI 作成の上限に達しているため、入力内容は読み取られませんでした。"
            "しばらくしてからお試しください"
        ),
        "provider_not_configured": "この検索に使えるリアルタイム価格の提供元がありません",
        "provider_unavailable": "元の航空券の提供元が現在利用できません",
        "rate_limit_unavailable": "安全確認のサービスが一時的に利用できません",
        "registration_closed": "現在、新規登録を停止しています",
        "route_apply_in_progress": "同じルートを適用中です。しばらくお待ちください",
        "route_compute_in_progress": "同じ日のルートを計算中です",
        "route_default_mode_mismatch": "その日の既定の交通手段を先にプレビューしてください",
        "route_items_insufficient": "場所のある項目が二つ以上必要です",
        "route_items_invalid": "出発と到着は同じ日の項目である必要があります",
        "route_items_limit": "一度に計算できる場所が多すぎます。単日か狭い範囲を指定してください",
        "route_items_not_adjacent": "ルートは同じ日の隣り合う項目の間だけ計算できます",
        "route_location_unavailable": "ルートを調べる前に、この二つの場所を確定してください",
        "route_preview_expired": "ルートのプレビューが期限切れです。もう一度検索してください",
        "route_provider_not_configured": "この交通手段のルート検索サービスはまだ有効ではありません",
        "route_queue_unavailable": "バックグラウンドのルート検索が一時的に利用できません",
        "route_unavailable": "利用できるルートが得られませんでした。しばらくしてからお試しください",
        "saved_item_not_found": "この保存済みの項目が見つかりません",
        "search_not_expandable": "この検索は航空券の情報源を追加できる種類ではありません",
        "search_offers_unreadable": "この検索で保存された航空券の料金は読み取れなくなりました",
        "session_expired": "ログインの有効期限が切れました。もう一度ログインしてください",
        "shared_trip_not_found": "この共有された旅程が見つかりません",
        "system_itinerary_item_immutable": (
            "固定の航空券・ホテル・食事のカードはシステムのみが作成できます"
        ),
        "travel_provider_unavailable": "この旅程に使えるリアルタイム価格の提供元がありません",
        "trip_item_not_found": "この項目が見つかりません",
        "trip_ledger_full": "この旅程の明細は上限に達しています",
        "trip_ledger_not_empty": "明細があるうちは通貨を変更できません。先に明細を空にしてください",
        "trip_place_not_found": "この未配置の場所が見つかりません",
        "trip_places_empty": "場所か Google マップのリンクを一つ以上貼り付けてください",
        "trip_places_too_many_lines": "一度に貼り付けた場所が多すぎます。分けて貼り付けてください",
        "trip_planning_fields_missing": "旅程に目的地か日付がないため、組み直せません",
        "trip_reoptimization_unavailable": "提供元から使える組み合わせが返ってきませんでした",
        "trip_search_missing": "元の検索は利用できなくなりました",
        "unsupported_area": "この目的地にそのエリアはありません",
        "unsupported_city_code": "この都市コードには対応していません",
        "unsupported_region": "目的地の探索は日本・韓国・タイに対応しています",
        "usage_balance_invalid": "保留分の回数の帳簿状態が正しくありません",
        "usage_operation_unknown": "不明な回数消費の操作です",
        "usage_package_not_found": "この回数パックが見つかりません",
        "weather_api_not_enabled": (
            "Google Weather API が無効か、サーバーの API キーで許可されていません"
        ),
        "weather_location_unavailable": (
            "旅程に使える座標がまだありません。まず一つ以上の場所を確定してください"
        ),
        "weather_not_configured": "天気のサービスが設定されていません",
        "weather_provider_rejected": (
            "MET Norway がリクエストを拒否しました。User-Agent の設定を確認してください"
        ),
        "weather_provider_unavailable": "Google Weather が一時的に応答していません",
        "weather_rate_limited": "Google Weather の照会枠が一時的に不足しています",
        "weather_response_invalid": "Google Weather の応答が不完全でした",
        "food_area_not_found": "このエリアが見つかりません",
        "food_merchant_not_found": "この店舗の情報が見つかりません",
        "google_maps_not_configured": "Google マップの地点データが設定されていません",
        "hotspot_intro_ai_quota_exhausted": "本日の紹介文の生成枠を使い切りました",
        "queue_unavailable": "バックグラウンドのキューが一時的に利用できません",
        "unsupported_destination": "目的地の指定に対応していない項目が含まれています",
        "usage_account_missing": "このアカウントには回数の残高がまだありません",
    },
    "ko": {
        "runpod_cap_reached": "이번 달 RunPod 지출 한도에 도달했습니다.",
        "runpod_no_stock": "지금은 RunPod에 이 GPU 재고가 없습니다.",
        "runpod_volume_failed": "RunPod 스토리지 작업을 완료하지 못했습니다.",
        "runpod_create_failed": "RunPod에서 pod를 시작하지 못했습니다.",
        "runpod_not_configured": "RunPod 설정이 아직 완료되지 않았습니다.",
        "runpod_pod_running": "RunPod pod가 이미 실행 중입니다.",
        "runpod_pod_stopped": "이 RunPod pod는 이미 중지되었습니다.",
        "runpod_session_not_found": "이 RunPod pod를 찾을 수 없습니다.",
        "runpod_stop_failed": "RunPod에서 pod를 중지하지 못했습니다.",
        "video_tool_token_no_runpod": "이 영상 도구 토큰에는 RunPod 권한이 없습니다.",
        "video_tool_token_no_flow": "이 영상 도구 토큰에는 Flow / Flow Music MCP 권한이 없습니다.",
        "flow_mcp_gateway_disabled": "Flow MCP 게이트웨이가 아직 활성화되거나 설정되지 않았습니다.",
        "flow_mcp_gateway_unavailable": "호스트 Flow MCP 게이트웨이가 응답하지 않습니다.",
        "flow_mcp_body_too_large": "MCP 요청 본문이 1 MiB 제한을 초과했습니다.",
        "flow_mcp_invalid_json": "MCP 요청은 유효한 JSON이어야 합니다.",
        "flow_mcp_invalid_jsonrpc": "MCP 요청은 유효한 JSON-RPC 2.0 객체여야 합니다.",
        "flow_mcp_method_not_allowed": "허용되지 않는 MCP 메서드입니다.",
        "password_not_set": "이 계정에는 아직 비밀번호가 없습니다",
        "password_too_common": (
            "이 비밀번호는 너무 쉽게 추측됩니다. 흔한 문자열이 아니고 "
            "이메일 주소와도 관련 없는 비밀번호로 바꿔 주세요."
        ),
        "oauth_cancelled": "로그인을 취소했습니다",
        "oauth_state_invalid": "로그인 요청이 만료되었습니다. 다시 시도하세요",
        "oauth_state_unavailable": "로그인 확인을 일시적으로 사용할 수 없습니다",
        "oauth_nonce_invalid": "이 로그인 요청은 더 이상 유효하지 않습니다",
        "oauth_token_invalid": "제공자가 이 계정을 확인하지 못했습니다",
        "oauth_secret_unreadable": "로그인 자격 증명을 읽을 수 없습니다",
        "oauth_email_required": "계정을 만들려면 확인된 이메일이 필요합니다",
        "oauth_account_exists": (
            "이 이메일을 사용하는 계정이 있습니다. 로그인 후 계정 화면에서 연결하세요"
        ),
        "oauth_identity_conflict": "이 제공자 계정은 다른 회원에게 연결되어 있습니다",
        "oauth_identity_revoked": "로그인 후 이 제공자 계정을 다시 연결하세요",
        "oauth_provider_unavailable": "이 로그인 방법이 설정되지 않았습니다",
        "oauth_link_session_invalid": "계정 연결 세션이 만료되었습니다",
        "oauth_identity_not_found": "이 로그인 방법을 찾을 수 없습니다",
        "oauth_last_method": "사용 가능한 로그인 방법을 하나 이상 유지하세요",
        # Added 2026-09-07: every public error code the API raises now says what
        # went wrong. Before this a reader outside zh-TW got GENERIC_DETAILS —
        # one sentence for 124 different problems.
        "admin_required": "이 기능은 시스템 관리자 전용입니다",
        "affiliate_link_expired": "제휴 링크가 만료되었습니다. 페이지를 새로고침해 주세요",
        "affiliate_link_invalid": "유효하지 않은 제휴 링크입니다",
        "affiliate_link_not_found": "제휴 링크를 찾을 수 없습니다",
        "affiliate_destination_not_found": "목적지를 찾을 수 없습니다",
        "affiliate_link_unavailable": "제휴 링크를 일시적으로 사용할 수 없습니다",
        "affiliate_offer_not_found": "제휴 상품을 찾을 수 없습니다",
        "affiliate_partner_not_found": "제휴 업체를 찾을 수 없습니다",
        "affiliate_source_invalid": "검색 또는 저장된 여행을 먼저 지정해 주세요",
        "ai_accounts_agent_invalid_response": "AI 계정 에이전트의 응답 형식이 올바르지 않습니다",
        "ai_accounts_agent_unavailable": "지금은 AI 계정 에이전트에 연결할 수 없습니다",
        "ai_accounts_disabled": "AI 계정 관리가 활성화되지 않았습니다",
        "ai_planner_unavailable": (
            "AI 플래너를 일시적으로 사용할 수 없어 입력한 "
            "설명을 읽지 못했습니다. 잠시 후 다시 시도해 "
            "주세요"
        ),
        "alert_exists": "이 항목에는 이미 가격 알림이 있습니다",
        "alert_limit_reached": "가격 알림은 20건까지 만들 수 있습니다",
        "alert_not_found": "해당 가격 알림을 찾을 수 없습니다",
        "alert_resource_not_found": "추적할 가격 항목을 찾을 수 없습니다",
        "alert_update_empty": "가격 알림 항목을 하나 이상 변경해 주세요",
        "area_requires_destination": "지역으로 거르려면 목적지도 함께 지정해야 합니다",
        "clickout_unavailable": "지금 사용할 수 있는 안전한 예약 링크가 없습니다",
        "day_outside_trip": "그 날짜는 여행 기간 밖입니다",
        "dependencies_unavailable": "데이터베이스, 스키마 또는 Redis를 사용할 수 없습니다",
        "deployment_admin_required": "이 기능은 배포 관리자 전용입니다",
        "destination_id_required": "확장 도시에는 destination_id를 사용해 주세요",
        "destination_mismatch": "city_code와 destination_id가 일치하지 않습니다",
        "destination_required": "city_code 또는 destination_id 중 하나가 필요합니다",
        "expense_not_found": "해당 지출 내역을 찾을 수 없습니다",
        "flight_anchor_unavailable": "여행 날짜가 완전하지 않아 항공편을 설정할 수 없습니다",
        "flight_status_item_not_found": "해당 항공편 항목을 찾을 수 없습니다",
        "flight_status_lookup_expired": "이 운항 정보 조회는 만료되었습니다",
        "flight_status_lookup_not_found": "해당 운항 정보 조회를 찾을 수 없습니다",
        "flight_track_unavailable": "이 항공편의 실제 항적 데이터가 아직 없습니다",
        "flightaware_not_configured": "FlightAware 운항 정보가 활성화되지 않았습니다",
        "flightaware_unavailable": (
            "FlightAware 항공 데이터를 가져올 수 없습니다. 잠시 후 다시 시도해 주세요"
        ),
        "food_merchant_location_unverified": "이 가게의 위치가 아직 확인되지 않았습니다",
        "fx_rate_unavailable": "해당 환율을 지금 가져올 수 없습니다",
        "holiday_country_unknown": "해당 국가의 공휴일 데이터가 없습니다",
        "holiday_range_invalid": "종료일이 시작일보다 앞섭니다",
        "holiday_range_too_wide": "공휴일은 한 번에 3년치까지 조회할 수 있습니다",
        "hotel_offer_expired": (
            "이 요금은 만료되었습니다. 호텔 비교를 새로고침한 뒤 다시 선택해 주세요"
        ),
        "hotspot_official_website_invalid": "공식 웹사이트는 공개된 HTTPS 주소여야 합니다",
        "hotspot_official_website_not_official": "이 주소는 승인 가능한 공식 웹사이트가 아닙니다",
        "hotspot_source_not_found": "해당 명소 출처를 찾을 수 없습니다",
        "idempotency_key_required": "Idempotency-Key 헤더가 필요합니다",
        "idempotency_key_reused": "이 Idempotency-Key는 다른 작업에 이미 사용되었습니다",
        "idempotency_result_unavailable": (
            "이 Idempotency-Key에는 재생할 결과가 없습니다. 새 키를 사용해 주세요"
        ),
        "invalid_external_reference": "외부 참조는 1~200자여야 합니다",
        "invalid_food_cursor": "맛집 목록의 페이지 커서 형식이 올바르지 않습니다",
        "invalid_line_link_token": "LINE 연결 토큰 형식이 올바르지 않습니다",
        "invalid_line_signature": "LINE 웹훅 서명이 유효하지 않습니다",
        "invalid_line_webhook": "LINE 웹훅 형식이 유효하지 않습니다",
        "invalid_place_bias": "장소 검색 중심에는 위도와 경도가 모두 필요합니다",
        "invalid_place_kinds": "장소 종류는 현재 cities만 지원합니다",
        "invalid_place_query": "장소 검색어는 2~120자여야 합니다",
        "invalid_place_regions": "장소 검색은 현재 일본, 한국, 태국을 지원합니다",
        "invalid_session_token": "장소 검색 세션 코드 형식이 올바르지 않습니다",
        "invalid_usage_cursor": "사용 내역의 페이지 커서 형식이 올바르지 않습니다",
        "invalid_user": "이 계정은 현재 사용할 수 없습니다",
        "itinerary_candidate_invalid": "AI가 등록되지 않은 장소를 반환했습니다",
        "itinerary_candidates_changed": (
            "일부 명소나 가게가 변경되었습니다. 다시 미리보기를 실행해 주세요"
        ),
        "itinerary_date_out_of_range": "식사 날짜가 여행 범위를 벗어납니다",
        "itinerary_exact_locations_required": "확인된 명소나 가게가 부족하여 일정은 그대로입니다",
        "itinerary_optimization_limit": (
            "하루에 최적화할 수 있는 이동 가능 장소가 너무 많습니다. 일부를 고정해 주세요"
        ),
        "itinerary_optimization_unavailable": "비교할 동선 결과를 얻지 못했습니다",
        "itinerary_optimization_unchanged": "이미 권장 순서이므로 적용할 변경이 없습니다",
        "itinerary_preview_expired": "일정 미리보기가 만료되었습니다. 다시 생성해 주세요",
        "itinerary_preview_stale": "일정 항목이 변경되었습니다. 다시 미리보기를 실행해 주세요",
        "line_api_unavailable": "LINE API를 일시적으로 사용할 수 없습니다",
        "line_delivery_failed": "LINE 테스트 메시지를 보내지 못했습니다",
        "line_friend_required": "LINE 공식 계정을 다시 친구로 추가해 주세요",
        "line_not_configured": "LINE 가격 알림이 활성화되지 않았습니다",
        "line_not_linked": "아직 LINE 계정이 연결되지 않았습니다",
        "line_webhook_too_large": "LINE 웹훅 내용이 너무 큽니다",
        "location_resolve_in_progress": "같은 장소를 매칭하는 중입니다. 잠시 기다려 주세요",
        "meal_skip_not_supported": "점심과 저녁만 건너뛸 수 있습니다",
        "naver_maps_not_configured": "NAVER 지도 장소 검색이 활성화되지 않았습니다",
        "offer_expired": "이 요금은 만료되었습니다. 예약 전에 다시 확인해 주세요",
        "offer_not_found": "해당 요금을 찾을 수 없습니다",
        "offer_unreadable": "이 요금은 더 이상 읽을 수 없습니다",
        "photo_not_found": "이 장소의 사진이 없습니다",
        "photo_provider_unavailable": "장소 사진 서비스를 일시적으로 사용할 수 없습니다",
        "place_not_found": "해당 장소를 찾을 수 없습니다",
        "place_provider_not_configured": "한국 장소 검색이 활성화되지 않았습니다",
        "place_provider_not_found": "지원하지 않는 장소 제공자입니다",
        "plan_not_found": "최적화 결과를 찾을 수 없습니다",
        "planner_budget_reached": (
            "현재 AI 일정 생성 한도에 도달해 입력한 "
            "설명을 읽지 못했습니다. 잠시 후 다시 시도해 "
            "주세요"
        ),
        "provider_not_configured": "이 검색에 사용할 실시간 가격 공급사가 없습니다",
        "provider_unavailable": "원래 항공권 공급사를 지금 사용할 수 없습니다",
        "rate_limit_unavailable": "보안 확인 서비스를 일시적으로 사용할 수 없습니다",
        "registration_closed": "현재 신규 가입을 중단하고 있습니다",
        "route_apply_in_progress": "같은 경로를 적용하는 중입니다. 잠시 기다려 주세요",
        "route_compute_in_progress": "같은 날짜의 경로를 계산하는 중입니다",
        "route_default_mode_mismatch": "해당 날짜의 기본 이동 수단을 먼저 미리보기 해 주세요",
        "route_items_insufficient": "위치가 있는 일정 항목이 두 개 이상 필요합니다",
        "route_items_invalid": "출발과 도착은 같은 날의 항목이어야 합니다",
        "route_items_limit": (
            "한 번에 계산할 장소가 너무 많습니다. 하루 또는 더 좁은 범위를 지정해 주세요"
        ),
        "route_items_not_adjacent": "경로는 같은 날 인접한 항목 사이에서만 계산할 수 있습니다",
        "route_location_unavailable": "경로를 찾기 전에 두 장소를 먼저 확정해 주세요",
        "route_preview_expired": "경로 미리보기가 만료되었습니다. 다시 조회해 주세요",
        "route_provider_not_configured": "이 이동 수단의 경로 서비스가 아직 활성화되지 않았습니다",
        "route_queue_unavailable": "백그라운드 경로 서비스를 일시적으로 사용할 수 없습니다",
        "route_unavailable": "사용할 수 있는 경로를 얻지 못했습니다. 잠시 후 다시 시도해 주세요",
        "saved_item_not_found": "저장한 항목을 찾을 수 없습니다",
        "search_not_expandable": "이 검색은 항공권 출처를 더 추가할 수 있는 유형이 아닙니다",
        "search_offers_unreadable": "이 검색에 저장된 항공권 요금은 더 이상 읽을 수 없습니다",
        "session_expired": "로그인이 만료되었습니다. 다시 로그인해 주세요",
        "shared_trip_not_found": "공유된 여행을 찾을 수 없습니다",
        "system_itinerary_item_immutable": "고정된 항공·숙소·식사 카드는 시스템만 만들 수 있습니다",
        "travel_provider_unavailable": "이 여행에 사용할 실시간 가격 공급사가 없습니다",
        "trip_item_not_found": "해당 항목을 찾을 수 없습니다",
        "trip_ledger_full": "이 여행의 지출 내역이 한도에 도달했습니다",
        "trip_ledger_not_empty": (
            "지출 내역이 있으면 통화를 바꿀 수 없습니다. 먼저 내역을 비워 주세요"
        ),
        "trip_place_not_found": "배치되지 않은 해당 장소를 찾을 수 없습니다",
        "trip_places_empty": "장소 또는 Google 지도 링크를 하나 이상 붙여넣어 주세요",
        "trip_places_too_many_lines": (
            "한 번에 붙여넣은 장소가 너무 많습니다. 나누어 붙여넣어 주세요"
        ),
        "trip_planning_fields_missing": "여행에 목적지나 날짜가 없어 다시 계획할 수 없습니다",
        "trip_reoptimization_unavailable": "공급사에서 사용할 수 있는 조합을 받지 못했습니다",
        "trip_search_missing": "원래 검색을 더 이상 사용할 수 없습니다",
        "unsupported_area": "이 목적지에는 해당 지역이 없습니다",
        "unsupported_city_code": "지원하지 않는 도시 코드입니다",
        "unsupported_region": "목적지 탐색은 일본, 한국, 태국을 지원합니다",
        "usage_balance_invalid": "예약된 사용 횟수의 정산 상태가 올바르지 않습니다",
        "usage_operation_unknown": "알 수 없는 횟수 차감 작업입니다",
        "usage_package_not_found": "해당 횟수 팩을 찾을 수 없습니다",
        "weather_api_not_enabled": (
            "Google Weather API가 비활성 상태이거나 서버 API 키가 이를 허용하지 않습니다"
        ),
        "weather_location_unavailable": (
            "여행에 사용할 수 있는 좌표가 아직 없습니다. 장소를 하나 이상 확정해 주세요"
        ),
        "weather_not_configured": "날씨 서비스가 설정되지 않았습니다",
        "weather_provider_rejected": (
            "MET Norway가 요청을 거부했습니다. User-Agent 설정을 확인해 주세요"
        ),
        "weather_provider_unavailable": "Google Weather가 일시적으로 응답하지 않습니다",
        "weather_rate_limited": "Google Weather 조회 한도가 일시적으로 부족합니다",
        "weather_response_invalid": "Google Weather 응답 형식이 불완전합니다",
        "food_area_not_found": "해당 지역을 찾을 수 없습니다",
        "food_merchant_not_found": "해당 가게 정보를 찾을 수 없습니다",
        "google_maps_not_configured": "Google 지도 장소 데이터가 설정되지 않았습니다",
        "hotspot_intro_ai_quota_exhausted": "오늘의 소개 생성 한도를 모두 사용했습니다",
        "queue_unavailable": "백그라운드 대기열을 일시적으로 사용할 수 없습니다",
        "unsupported_destination": "목적지 연결에 지원하지 않는 항목이 포함되어 있습니다",
        "usage_account_missing": "이 계정에는 아직 사용 횟수 잔액이 없습니다",
    },
    "zh-TW": {
        "password_not_set": "這個帳號尚未設定密碼",
        "oauth_cancelled": "已取消登入",
        "oauth_state_invalid": "登入驗證已失效，請重新操作",
        "oauth_state_unavailable": "登入驗證服務暫時無法使用",
        "oauth_nonce_invalid": "登入驗證已失效，請重新操作",
        "oauth_token_invalid": "登入身份驗證失敗",
        "oauth_secret_unreadable": "登入憑證無法解密",
        "oauth_email_required": "首次建立帳號需要已驗證的 Email",
        "oauth_account_exists": "此 Email 已有帳號，請先登入再到帳號頁連結",
        "oauth_identity_conflict": "這個登入帳號已連結其他會員",
        "oauth_identity_revoked": "請登入後重新連結此登入方式",
        "oauth_provider_unavailable": "這個登入方式尚未設定",
        "oauth_link_session_invalid": "帳號連結工作階段已失效",
        "oauth_identity_not_found": "找不到這個登入方式",
        "oauth_last_method": "至少需要保留一種可用的登入方式",
    },
    "zh-CN": {
        "runpod_cap_reached": "本月 RunPod 花费已达上限。",
        "runpod_no_stock": "这款 GPU 目前在 RunPod 上没有货。",
        "runpod_volume_failed": "RunPod 未能完成存储操作。",
        "runpod_create_failed": "RunPod 无法启动 pod。",
        "runpod_not_configured": "RunPod 设置尚未完成。",
        "runpod_pod_running": "已有一个 RunPod pod 在运行。",
        "runpod_pod_stopped": "这个 RunPod pod 已经停止。",
        "runpod_session_not_found": "找不到这个 RunPod pod。",
        "runpod_stop_failed": "RunPod 无法停止 pod。",
        "video_tool_token_no_runpod": "这组视频工具令牌没有 RunPod 权限。",
        "video_tool_token_no_flow": "这组视频工具令牌没有 Flow / Flow Music MCP 权限。",
        "flow_mcp_gateway_disabled": "Flow MCP 云端网关尚未启用或未完成设置。",
        "flow_mcp_gateway_unavailable": "主机 Flow MCP 网关目前无法响应。",
        "flow_mcp_body_too_large": "MCP 请求内容超过 1 MiB 上限。",
        "flow_mcp_invalid_json": "MCP 请求必须是有效的 JSON。",
        "flow_mcp_invalid_jsonrpc": "MCP 请求必须是有效的 JSON-RPC 2.0 对象。",
        "flow_mcp_method_not_allowed": "不支持此 MCP 方法。",
        "password_not_set": "这个账号尚未设置密码",
        "password_too_common": (
            "这个密码太容易被猜到，请换一个不是常见字符串、也和 Email 无关的密码。"
        ),
        "oauth_cancelled": "已取消登录",
        "oauth_state_invalid": "登录验证已失效，请重新操作",
        "oauth_state_unavailable": "登录验证服务暂时无法使用",
        "oauth_nonce_invalid": "登录验证已失效，请重新操作",
        "oauth_token_invalid": "登录身份验证失败",
        "oauth_secret_unreadable": "无法读取登录凭证",
        "oauth_email_required": "首次创建账号需要已验证的邮箱",
        "oauth_account_exists": "此邮箱已有账号，请先登录再到账户页关联",
        "oauth_identity_conflict": "这个登录账号已关联其他会员",
        "oauth_identity_revoked": "请登录后重新关联此登录方式",
        "oauth_provider_unavailable": "这个登录方式尚未设置",
        "oauth_link_session_invalid": "账号关联会话已失效",
        "oauth_identity_not_found": "找不到这个登录方式",
        "oauth_last_method": "至少需要保留一种可用的登录方式",
        # Added 2026-09-07: every public error code the API raises now says what
        # went wrong. Before this a reader outside zh-TW got GENERIC_DETAILS —
        # one sentence for 124 different problems.
        "admin_required": "此功能仅限系统管理员使用",
        "affiliate_link_expired": "合作链接已过期，请重新整理",
        "affiliate_link_invalid": "合作链接无效",
        "affiliate_link_not_found": "找不到合作链接",
        "affiliate_destination_not_found": "找不到目的地",
        "affiliate_link_unavailable": "合作链接暂时无法使用",
        "affiliate_offer_not_found": "找不到合作方案",
        "affiliate_partner_not_found": "找不到合作平台",
        "affiliate_source_invalid": "请指定搜索或已保存旅程",
        "ai_accounts_agent_invalid_response": "AI 账号代理的回应格式不正确",
        "ai_accounts_agent_unavailable": "AI 账号代理目前无法连接",
        "ai_accounts_disabled": "AI 账号管理尚未启用",
        "ai_planner_unavailable": "AI 规划暂时无法使用，这次没有读到你的描述，请稍后再试",
        "alert_exists": "这个项目已经建立价格通知",
        "alert_limit_reached": "已达 20 笔价格通知上限",
        "alert_not_found": "找不到这笔价格通知",
        "alert_resource_not_found": "找不到可追踪的价格项目",
        "alert_update_empty": "请至少修改一个价格通知栏位",
        "area_requires_destination": "筛选区域时必须同时指定目的地",
        "clickout_unavailable": "目前没有可用的安全订票链接",
        "day_outside_trip": "这一天不在旅程日期范围内",
        "dependencies_unavailable": "数据库、数据结构或 Redis 目前无法使用",
        "deployment_admin_required": "此功能仅限部署管理员使用",
        "destination_id_required": "延伸城市请使用 destination_id",
        "destination_mismatch": "city_code 与 destination_id 不一致",
        "destination_required": "必须提供 city_code 或 destination_id",
        "expense_not_found": "找不到这笔账目",
        "flight_anchor_unavailable": "旅程日期不完整，无法设定航班",
        "flight_status_item_not_found": "找不到这个航班项目",
        "flight_status_lookup_expired": "这笔航班动态查询已到期",
        "flight_status_lookup_not_found": "找不到这笔航班动态查询",
        "flight_track_unavailable": "班表数据尚无可用的实际航迹",
        "flightaware_not_configured": "FlightAware 航班动态尚未启用",
        "flightaware_unavailable": "FlightAware 航班数据目前无法取得，请稍后再试",
        "food_merchant_location_unverified": "店家地点尚未完成验证",
        "fx_rate_unavailable": "目前无法取得这个汇率",
        "holiday_country_unknown": "没有这个国家的假日数据",
        "holiday_range_invalid": "结束日期早于开始日期",
        "holiday_range_too_wide": "一次最多查询三年份的假日",
        "hotel_offer_expired": "这笔报价已过期，请重新整理饭店比价后再选择",
        "hotspot_official_website_invalid": "官方网站必须是公开 HTTPS URL",
        "hotspot_official_website_not_official": "这个网址不是可核准的官方网站",
        "hotspot_source_not_found": "找不到这个景点来源",
        "idempotency_key_required": "缺少 Idempotency-Key",
        "idempotency_key_reused": "这个 Idempotency-Key 已经用于另一个操作",
        "idempotency_result_unavailable": "这个 Idempotency-Key 没有可重播的结果，请改用新的键",
        "invalid_external_reference": "外部参照必须是 1 至 200 个字元",
        "invalid_food_cursor": "美食分页游标格式不正确",
        "invalid_line_link_token": "LINE 关联凭证格式不正确",
        "invalid_line_signature": "LINE webhook 签章无效",
        "invalid_line_webhook": "LINE webhook 格式无效",
        "invalid_place_bias": "地点搜索中心必须同时包含经纬度",
        "invalid_place_kinds": "地点类型目前只支持 cities",
        "invalid_place_query": "地点关键字须为 2 至 120 个字元",
        "invalid_place_regions": "地点搜索目前支持日本、韩国与泰国",
        "invalid_session_token": "地点搜索工作阶段代码格式错误",
        "invalid_usage_cursor": "使用记录游标格式不正确",
        "invalid_user": "这个账号目前无法使用",
        "itinerary_candidate_invalid": "AI 返回了不存在的正式地点",
        "itinerary_candidates_changed": "部分景点或店家已变更，请重新预览",
        "itinerary_date_out_of_range": "用餐日期超出旅程范围",
        "itinerary_exact_locations_required": "正式景点或店家不足，原行程保持不变",
        "itinerary_optimization_limit": "一天可最佳化的可移动地点太多，请先锁定部分项目",
        "itinerary_optimization_unavailable": "没有取得可比较的动线结果",
        "itinerary_optimization_unchanged": "目前已是建议安排，不需要套用",
        "itinerary_preview_expired": "行程预览已过期，请重新产生",
        "itinerary_preview_stale": "行程项目已变更，请重新预览",
        "line_api_unavailable": "LINE API 暂时无法使用",
        "line_delivery_failed": "LINE 测试讯息暂时无法送出",
        "line_friend_required": "请重新加入 LINE 官方账号好友",
        "line_not_configured": "LINE 价格通知尚未启用",
        "line_not_linked": "尚未关联 LINE 账号",
        "line_webhook_too_large": "LINE webhook 内容过大",
        "location_resolve_in_progress": "相同地点正在配对，请稍候",
        "meal_skip_not_supported": "只有午餐与晚餐可以跳过",
        "naver_maps_not_configured": "NAVER Maps 地点搜索尚未启用",
        "offer_expired": "报价已过期，前往订票前请先重新验价",
        "offer_not_found": "找不到这笔报价",
        "offer_unreadable": "这笔报价已无法读取",
        "photo_not_found": "目前没有可用的地点照片",
        "photo_provider_unavailable": "地点照片服务暂时无法使用",
        "place_not_found": "找不到这个地点",
        "place_provider_not_configured": "韩国地点搜索服务尚未启用",
        "place_provider_not_found": "不支持的地点来源",
        "plan_not_found": "找不到最佳化方案",
        "planner_budget_reached": (
            "这段时间的 AI 排程次数已用完，这次没有读到你的描述，请稍后再试"
        ),
        "provider_not_configured": "目前没有可用于这次搜索的实时查价供应商",
        "provider_unavailable": "原始航班供应商目前无法使用",
        "rate_limit_unavailable": "安全验证服务暂时无法使用",
        "registration_closed": "目前暂停开放新账号注册",
        "route_apply_in_progress": "相同路线正在套用，请稍候",
        "route_compute_in_progress": "相同日期的路线正在计算",
        "route_default_mode_mismatch": "请先预览当日默认交通方式",
        "route_items_insufficient": "至少需要两个有位置的行程项目",
        "route_items_invalid": "起点与终点必须是同一天的行程项目",
        "route_items_limit": "一次可计算的行程地点太多，请指定单日或较小范围",
        "route_items_not_adjacent": "只能计算同一天相邻行程之间的路线",
        "route_location_unavailable": "请先确认这两个行程地点后再查路",
        "route_preview_expired": "路线预览已过期，请重新查询",
        "route_provider_not_configured": "此交通方式的路线服务尚未启用，请先设定对应 Provider",
        "route_queue_unavailable": "后台路线服务暂时无法使用",
        "route_unavailable": "目前无法取得可用路线，请稍后再试",
        "saved_item_not_found": "找不到这个收藏项目",
        "search_not_expandable": "这次搜索不是可以再扩充航班来源的类型",
        "search_offers_unreadable": "这次搜索存下来的航班报价已无法读取",
        "session_expired": "登录已逾期，请重新登录",
        "shared_trip_not_found": "找不到这个分享旅程",
        "system_itinerary_item_immutable": "固定航班、饭店与餐食卡只能由系统建立",
        "travel_provider_unavailable": "目前没有可用于这趟旅程的实时查价供应商",
        "trip_item_not_found": "找不到这个行程项目",
        "trip_ledger_full": "这趟旅程的账目已达上限",
        "trip_ledger_not_empty": "账目已有记录，无法更改币别。请先清空账目再切换。",
        "trip_place_not_found": "找不到这个待安排地点",
        "trip_places_empty": "请至少贴上一个地点或 Google Maps 链接",
        "trip_places_too_many_lines": "一次贴上的地点太多，请分批贴",
        "trip_planning_fields_missing": "旅程缺少目的地或日期，无法重新排行程",
        "trip_reoptimization_unavailable": "供应商目前没有可用组合",
        "trip_search_missing": "原始搜索已无法使用",
        "unsupported_area": "这个目的地没有这个区域",
        "unsupported_city_code": "目前不支持这个城市代码",
        "unsupported_region": "目前目的地探索支持日本、韩国与泰国",
        "usage_balance_invalid": "保留次数的账务状态不正确",
        "usage_operation_unknown": "未知的计次操作",
        "usage_package_not_found": "找不到这个次数包",
        "weather_api_not_enabled": "Google Weather API 尚未启用，或服务器 API 密钥限制不允许此服务",
        "weather_location_unavailable": "旅程尚无可用坐标，请先确认至少一个行程地点",
        "weather_not_configured": "天气服务尚未设定",
        "weather_provider_rejected": "MET Norway 拒绝了请求，请检查 User-Agent 设定",
        "weather_provider_unavailable": "Google Weather 暂时无法响应",
        "weather_rate_limited": "Google Weather 查询额度暂时不足",
        "weather_response_invalid": "Google Weather 响应格式不完整",
        "food_area_not_found": "找不到这个区域",
        "food_merchant_not_found": "找不到这笔店家数据",
        "google_maps_not_configured": "Google Maps 地点数据目前未设定",
        "hotspot_intro_ai_quota_exhausted": "今日介绍产生额度已用完",
        "queue_unavailable": "后台队列暂时无法使用",
        "unsupported_destination": "目的地关联包含不支持的项目",
        "usage_account_missing": "此会员尚未建立次数账户",
    },
}

ERROR_DETAILS: dict[Locale, dict[str, str]] = {
    "en": {
        **OAUTH_ERROR_DETAILS["en"],
        "video_review_file_not_found": (
            "This file is not in a pending, approved or renewal-retained review of this video. "
            "It may have been rejected, replaced by a newer cut, or cleared from the review store."
        ),
        "catalog_enrichment_nothing_pending": "No pending merchants match the enrichment request.",
        "catalog_source_untrusted": (
            "The listing source must be on a trusted tourism or government host."
        ),
        "catalog_scope_invalid": "The review scope is invalid. Select attractions or food.",
        "catalog_scope_mismatch": "This review job belongs to another workspace.",
        "provider_setting_conflict": (
            "Settings were updated by another administrator. Reload before saving."
        ),
        "merchant_style_changed": "This style review has changed. Reload it before saving.",
        "catalog_item_mismatch": "Some selected items do not belong to this review run",
        "catalog_receipt_limit": "This review run has reached its limit for applying results",
        "catalog_relation_invalid": (
            "The candidate references invalid or ineligible foods or categories"
        ),
        "catalog_review_budget_exhausted": "Today's Gemini safety budget is exhausted",
        "catalog_review_incomplete": "Not all snapshot items have been assessed yet",
        "catalog_review_required": "Assess the existing pending catalog before adding candidates",
        "catalog_review_unconfigured": "A Gemini API key has not been configured",
        "catalog_run_in_progress": "Another catalog review is active. View or resume it first",
        "catalog_run_not_found": "This catalog review run could not be found",
        "catalog_run_not_resumable": (
            "This run cannot be resumed, or it has reached its call limit"
        ),
        "catalog_source_required": "The new candidate needs a traceable source",
        "catalog_source_invalid": "The new candidate has an unsupported or invalid source URL",
        "catalog_version_conflict": "The run has changed. Reload the review preview",
        "gemini_not_configured": "Configure the Gemini API key in the admin settings first",
        "idempotency_conflict": "The same idempotency key cannot be used for a different request",
        "invalid_catalog_category": "The new attraction candidate has an invalid category",
        "invalid_catalog_draft": "The new candidate has an invalid destination or slug",
        "invalid_catalog_relations": "The new candidate has invalid or missing related records",
        "authentication_required": "Sign in to continue",
        "invalid_credentials": "Incorrect email or password",
        "email_exists": "This email is already registered",
        "admin_email_reserved": (
            "This email is reserved for an administrator. "
            "Ask the host administrator to create the account."
        ),
        "request_too_large": "The request is too large",
        "session_check_unavailable": (
            "The sign-in service is temporarily unavailable. Try again later."
        ),
        "invalid_token": "Your session expired. Sign in again.",
        "inactive_user": "This account is currently unavailable",
        "rate_limited": "Too many attempts. Try again later.",
        "rate_limit_exceeded": "Too many attempts. Try again later.",
        "insufficient_uses": "You need more uses to continue",
        "trip_not_found": "This trip could not be found",
        "trip_create_payload_conflict": (
            "The trip details differ from the original creation request. Check My trips first."
        ),
        "trip_create_recovery_required": (
            "This creation request cannot be safely retried. Check My trips first."
        ),
        "trip_limit_reached": "You have reached the shared limit of 20 saved trips",
        "search_not_found": "This search could not be found",
        "hotspot_not_found": "This attraction could not be found",
        "unsupported_theme": "This theme is not available",
        "hotspot_theme_not_found": "This theme could not be found",
        "hotspot_intro_not_found": "This introduction could not be found",
        "hotspot_intro_body_required": "The introduction text is empty or too long",
        "hotspot_theme_slug_exists": "A theme with this code already exists",
        "theme_months_not_applicable": "Months do not apply to this theme",
        "hotspot_guide_not_found": "This introduction is no longer available",
        "hotspot_guide_url_invalid": "Use a public HTTPS introduction link",
        "hotspot_guide_youtube_url_invalid": "This YouTube URL is not supported",
        "hotspot_guide_youtube_not_configured": "YouTube discovery is not configured",
        "hotspot_guide_metadata_required": "Article title and website are required",
        "hotspot_guide_ai_search_disabled": "AI attraction research is disabled",
        "hotspot_guide_ai_provider_not_configured": "The selected AI provider is not configured",
        "hotspot_guide_brave_not_configured": "Article research requires Brave Search",
        "hotspot_guide_ai_quota_exhausted": "Today's AI research quota is exhausted",
        "hotspot_guide_ai_search_not_found": "This AI research run could not be found",
        "hotspot_coordinates_missing": "This attraction does not have coordinates yet",
        "restaurant_google_not_configured": "Google restaurant search is not configured",
        "restaurant_google_budget_exhausted": (
            "This month's restaurant search safety budget is exhausted"
        ),
        "restaurant_provider_unavailable": "Google restaurant data is temporarily unavailable",
        "restaurant_hotspot_required": "Choose at least one attraction to scan",
        "restaurant_scan_not_found": "This restaurant scan could not be found",
        "restaurant_place_not_found": "This dining place could not be found",
        "restaurant_place_id_or_maps_url_required": "Enter a Google Place ID or Google Maps URL",
        "restaurant_maps_url_invalid": "Use a valid Google Maps HTTPS URL",
        "restaurant_maps_url_host_invalid": "Only official Google Maps URLs are accepted",
        "restaurant_maps_url_unavailable": "The Google Maps short URL could not be expanded",
        "restaurant_maps_redirect_limit": "The Google Maps URL redirected too many times",
        "restaurant_import_query_required": "Add a restaurant name or address for IDs Only search",
        "restaurant_import_in_progress": "The same import is already in progress",
        "restaurant_import_idempotency_unavailable": (
            "Safe duplicate prevention is temporarily unavailable"
        ),
        "restaurant_threshold_not_met": "The place needs at least 3.8 stars and 1,000 reviews",
        "restaurant_location_unavailable": (
            "The restaurant or attraction has no comparable location"
        ),
        "restaurant_outside_hotspot_radius": (
            "The restaurant is more than 10 km from the attraction"
        ),
        "restaurant_source_url_invalid": "Use a public HTTPS source URL",
        "restaurant_source_provider_owned": "A map page cannot support owned editorial data",
        "restaurant_source_url_private": "The source URL cannot point to a private network",
        "restaurant_source_claims_invalid": "Choose the fields supported by this source",
        "restaurant_coordinate_pair_required": "Ride latitude and longitude are both required",
        "restaurant_source_evidence_missing": "Some fields do not have official source evidence",
        "restaurant_editorial_name_required": "Enter a source-backed restaurant name",
        "trip_meal_slot_unavailable": "This day does not have an available meal slot",
        "trip_version_conflict": "This trip was updated elsewhere. Reload it and try again.",
        "trip_date_change_ambiguous": (
            "Choose either shifting the whole trip or setting explicit dates, not both"
        ),
        "trip_dates_unset": "This trip has no dates yet. Set a start and end date first.",
        "trip_dates_required": "Provide both a start date and an end date",
        "trip_origin_required": "This trip has no departure airport yet. Choose one first.",
        "trip_destination_unsupported": (
            "Flight search does not cover this trip's destination yet. "
            "Choose the arrival airport yourself."
        ),
        "trip_dates_past": "This trip's departure date has passed. Adjust the trip dates first.",
        "trip_dates_too_short": (
            "A round trip needs at least two trip days. Adjust the trip dates first."
        ),
        "trip_dates_mismatch": (
            "This search's dates no longer match the trip. Reload the trip's criteria."
        ),
        "flight_anchor_unavailable": "The trip has no dates yet, so a flight cannot be set",
        "offer_not_found": "This offer could not be found",
        "offer_return_leg_missing": "This offer has no return leg to bring into the trip",
        "offer_dates_mismatch": (
            "This offer departs on a different day than the trip. Adjust the trip dates first."
        ),
        "trip_date_out_of_bounds": "These dates are outside the supported range",
        "trip_date_range_invalid": "The end date cannot be before the start date",
        "trip_date_range_too_long": "A trip can be at most 61 days long",
        "trip_item_day_missing": (
            "Some items have no assigned day yet. Schedule them before changing the trip dates."
        ),
        "trip_shrink_confirmation_required": (
            "Shortening the trip deletes the plans on the removed days. Confirm to continue."
        ),
        "trip_search_dates_diverged": (
            "The trip dates no longer match the original search, so it cannot be repriced. "
            "Run a new search and save it as a trip."
        ),
        "ui_text_namespace_unknown": "That text group does not exist",
        "ui_text_namespace_locked": "This text group cannot be edited from the admin panel",
        "ui_text_value_empty": (
            "The text cannot be blank; use restore default to remove an override"
        ),
        "ui_text_value_control_chars": "The text contains unsupported control characters",
        "ui_text_braces_unbalanced": "The braces in the text do not match up",
        "ui_text_parameters_mismatch": "The placeholders must match the default text exactly",
        "ui_text_override_not_found": "There is no override for this text",
        "ui_text_batch_duplicate_key": "The same text key appears more than once in this save",
        "ui_text_default_required": "The default text is required to validate an override",
    },
    "ja": {
        **OAUTH_ERROR_DETAILS["ja"],
        "video_review_file_not_found": (
            "このファイルは、この動画の審査待ち、承認済み、または差し替えで保持されたレビューにありません。"
            "却下されたか、新しい版に置き換えられたか、レビュー領域から削除された可能性があります。"
        ),
        "catalog_enrichment_nothing_pending": "補完対象の審査待ち店舗がありません。",
        "catalog_source_untrusted": (
            "掲載元は信頼できる観光局または行政機関のホストである必要があります。"
        ),
        "catalog_scope_invalid": (
            "審査範囲が正しくありません。観光スポットまたはグルメを選択してください。"
        ),
        "catalog_scope_mismatch": "この審査ジョブは別のワークスペースに属しています。",
        "provider_setting_conflict": (
            "別の管理者が設定を更新しました。再読み込みしてから保存してください。"
        ),
        "merchant_style_changed": (
            "スタイル審査が更新されました。再読み込みしてから保存してください。"
        ),
        "catalog_item_mismatch": "選択した項目の一部はこの審査処理に属していません",
        "catalog_receipt_limit": "この審査処理は結果の適用回数の上限に達しました",
        "catalog_relation_invalid": (
            "候補に紐づく料理やカテゴリが無効か、利用条件を満たしていません"
        ),
        "catalog_review_budget_exhausted": "本日の Gemini の安全利用枠を使い切りました",
        "catalog_review_incomplete": "スナップショットの全項目の評価がまだ終わっていません",
        "catalog_review_required": "候補を追加する前に、既存の審査待ちデータを評価してください",
        "catalog_review_unconfigured": "Gemini API キーが設定されていません",
        "catalog_run_in_progress": "別の目録審査が実行中です。先に確認または再開してください",
        "catalog_run_not_found": "この目録審査処理が見つかりません",
        "catalog_run_not_resumable": "この処理は再開できないか、呼び出し回数の上限に達しています",
        "catalog_source_required": "新しい候補には追跡可能な情報源が必要です",
        "catalog_source_invalid": "新しい候補の情報源 URL は未対応か、形式が正しくありません",
        "catalog_version_conflict": (
            "処理の状態が変わりました。審査プレビューを再読み込みしてください"
        ),
        "gemini_not_configured": "先に管理設定で Gemini API キーを設定してください",
        "idempotency_conflict": "同じ冪等性キーを異なるリクエストに使用することはできません",
        "invalid_catalog_category": "新しい観光スポット候補のカテゴリが正しくありません",
        "invalid_catalog_draft": "新しい候補の目的地または slug が正しくありません",
        "invalid_catalog_relations": "新しい候補の関連データが正しくないか、存在しません",
        "authentication_required": "続行するにはログインしてください",
        "invalid_credentials": "メールアドレスまたはパスワードが正しくありません",
        "email_exists": "このメールアドレスは登録済みです",
        "admin_email_reserved": (
            "このメールアドレスは管理者用に予約されています。"
            "ホスト管理者にアカウント作成を依頼してください"
        ),
        "request_too_large": "リクエストが大きすぎます",
        "session_check_unavailable": (
            "ログインサービスが一時的に利用できません。しばらくしてからお試しください"
        ),
        "invalid_token": "ログインの有効期限が切れました。再度ログインしてください",
        "inactive_user": "このアカウントは現在利用できません",
        "rate_limited": "操作が多すぎます。しばらくしてからお試しください",
        "rate_limit_exceeded": "操作が多すぎます。しばらくしてからお試しください",
        "insufficient_uses": "続行するには利用回数を追加してください",
        "trip_not_found": "旅行が見つかりません",
        "trip_create_payload_conflict": (
            "旅程の内容が最初の作成リクエストと異なります。先に「マイ旅行」を確認してください。"
        ),
        "trip_create_recovery_required": (
            "この作成リクエストは安全に再送できません。先に「マイ旅行」を確認してください。"
        ),
        "trip_limit_reached": "保存できる旅行は全会員共通で 20 件までです",
        "search_not_found": "検索が見つかりません",
        "hotspot_not_found": "観光スポットが見つかりません",
        "unsupported_theme": "このテーマは利用できません",
        "hotspot_theme_not_found": "テーマが見つかりません",
        "hotspot_intro_not_found": "この紹介文が見つかりません",
        "hotspot_intro_body_required": "紹介文が空か、長すぎます",
        "hotspot_theme_slug_exists": "このコードのテーマはすでにあります",
        "theme_months_not_applicable": "このテーマに月は設定できません",
        "hotspot_guide_not_found": "この紹介は利用できません",
        "hotspot_guide_url_invalid": "公開HTTPSリンクを入力してください",
        "hotspot_guide_youtube_url_invalid": "対応していないYouTube URLです",
        "hotspot_guide_youtube_not_configured": "YouTube検索が設定されていません",
        "hotspot_guide_metadata_required": "記事タイトルとサイト名を入力してください",
        "hotspot_guide_ai_search_disabled": "AIスポット検索は停止中です",
        "hotspot_guide_ai_provider_not_configured": "選択したAIプロバイダーは未設定です",
        "hotspot_guide_brave_not_configured": "記事検索にはBrave Searchが必要です",
        "hotspot_guide_ai_quota_exhausted": "本日のAI検索上限に達しました",
        "hotspot_guide_ai_search_not_found": "AI検索が見つかりません",
        "hotspot_coordinates_missing": "このスポットには座標がありません",
        "restaurant_google_not_configured": "Google レストラン検索は未設定です",
        "restaurant_google_budget_exhausted": "今月のレストラン検索安全上限に達しました",
        "restaurant_provider_unavailable": "Google レストラン情報を取得できません",
        "restaurant_hotspot_required": "スキャンするスポットを選択してください",
        "restaurant_scan_not_found": "レストランスキャンが見つかりません",
        "restaurant_place_not_found": "この飲食店が見つかりません",
        "restaurant_place_id_or_maps_url_required": (
            "Google Place IDまたはMaps URLを入力してください"
        ),
        "restaurant_maps_url_invalid": "有効なGoogle Maps HTTPS URLを使用してください",
        "restaurant_maps_url_host_invalid": "Google公式の地図URLのみ利用できます",
        "restaurant_maps_url_unavailable": "短縮URLを展開できませんでした",
        "restaurant_maps_redirect_limit": "地図URLの転送回数が多すぎます",
        "restaurant_import_query_required": "IDs Only検索用の店名または住所を入力してください",
        "restaurant_import_in_progress": "同じインポートを処理中です",
        "restaurant_import_idempotency_unavailable": "重複防止を一時的に利用できません",
        "restaurant_threshold_not_met": "評価3.8以上、口コミ1,000件以上が必要です",
        "restaurant_location_unavailable": "店舗またはスポットの比較用座標がありません",
        "restaurant_outside_hotspot_radius": "店舗はスポットから10 km以上離れています",
        "restaurant_source_url_invalid": "公開HTTPS情報源を使用してください",
        "restaurant_source_provider_owned": "地図ページは編集情報の根拠にできません",
        "restaurant_source_url_private": "内部ネットワークURLは利用できません",
        "restaurant_source_claims_invalid": "情報源が裏付ける項目を選択してください",
        "restaurant_coordinate_pair_required": "配車用の緯度と経度を両方入力してください",
        "restaurant_source_evidence_missing": "一部項目に公式情報源の根拠がありません",
        "restaurant_editorial_name_required": "情報源で確認できる店名を入力してください",
        "trip_meal_slot_unavailable": "この日には利用可能な食事枠がありません",
        "trip_version_conflict": (
            "旅行が別の場所で更新されました。再読み込みしてやり直してください。"
        ),
        "trip_date_change_ambiguous": (
            "全体の平行移動か日付の直接指定か、どちらか一方を選んでください"
        ),
        "trip_dates_unset": (
            "この旅行にはまだ日付がありません。開始日と終了日を先に設定してください。"
        ),
        "trip_dates_required": "開始日と終了日の両方を指定してください",
        "trip_origin_required": "この旅行には出発空港がまだありません。先に選んでください。",
        "trip_destination_unsupported": (
            "この旅行の目的地はまだ航空券検索の対象外です。到着空港を自分で選んでください。"
        ),
        "trip_dates_past": "この旅行の出発日は過ぎています。先に旅行の日付を調整してください。",
        "trip_dates_too_short": (
            "往復航空券には 2 日以上の旅行日程が必要です。先に旅行の日付を調整してください。"
        ),
        "trip_dates_mismatch": (
            "この検索の日付は旅行の日付と一致しません。旅行の条件を再読み込みしてください。"
        ),
        "flight_anchor_unavailable": "この旅行にはまだ日付がないため、フライトを設定できません",
        "offer_not_found": "この料金が見つかりません",
        "offer_return_leg_missing": "この料金には旅行に取り込める復路がありません",
        "offer_dates_mismatch": (
            "この料金の出発日は旅行の日付と異なります。先に旅行の日付を調整してください。"
        ),
        "trip_date_out_of_bounds": "対応できる範囲外の日付です",
        "trip_date_range_invalid": "終了日は開始日より前にできません",
        "trip_date_range_too_long": "旅行は最長 61 日までです",
        "trip_item_day_missing": (
            "日付未設定の項目があります。先に予定へ組み込んでから日程を変更してください。"
        ),
        "trip_shrink_confirmation_required": (
            "旅行を短縮すると削除される日の予定が消えます。確認のうえ実行してください。"
        ),
        "trip_search_dates_diverged": (
            "旅行の日程が元の検索と一致しないため、再見積もりできません。新しく検索して保存してください。"
        ),
        "ui_text_namespace_unknown": "その文言グループは存在しません",
        "ui_text_namespace_locked": "この文言グループは管理画面から編集できません",
        "ui_text_value_empty": (
            "文言を空にはできません。上書きを外すには「既定に戻す」を使ってください"
        ),
        "ui_text_value_control_chars": "文言にサポートされない制御文字が含まれています",
        "ui_text_braces_unbalanced": "文言の波かっこが対応していません",
        "ui_text_parameters_mismatch": "プレースホルダーは既定の文言と完全に一致させてください",
        "ui_text_override_not_found": "この文言には上書きがありません",
        "ui_text_batch_duplicate_key": "同じ文言キーが一度の保存に複数回含まれています",
        "ui_text_default_required": "上書きを検証するには既定の文言が必要です",
    },
    "ko": {
        **OAUTH_ERROR_DETAILS["ko"],
        "video_review_file_not_found": (
            "이 파일은 이 영상의 검토 대기 중이거나 승인되었거나 교체 시 보존된 검토에 없습니다. "
            "반려되었거나 새 버전으로 대체되었거나 검토 저장소에서 삭제되었을 수 있습니다."
        ),
        "catalog_enrichment_nothing_pending": "보완할 심사 대기 가게가 없습니다.",
        "catalog_source_untrusted": (
            "등록 출처는 신뢰할 수 있는 관광청 또는 정부 호스트여야 합니다."
        ),
        "catalog_scope_invalid": "검토 범위가 잘못되었습니다. 명소 또는 음식을 선택하세요.",
        "catalog_scope_mismatch": "이 검토 작업은 다른 작업 공간에 속합니다.",
        "provider_setting_conflict": "다른 관리자가 설정을 변경했습니다. 새로고침한 후 저장하세요.",
        "merchant_style_changed": "스타일 심사가 변경되었습니다. 다시 불러온 뒤 저장해 주세요.",
        "catalog_item_mismatch": "선택한 항목 중 일부가 이 검토 작업에 속하지 않습니다",
        "catalog_receipt_limit": "이 검토 작업의 결과 적용 횟수 한도에 도달했습니다",
        "catalog_relation_invalid": (
            "후보에 연결된 음식이나 분류가 잘못되었거나 사용 조건을 충족하지 않습니다"
        ),
        "catalog_review_budget_exhausted": "오늘의 Gemini 안전 사용 한도를 모두 사용했습니다",
        "catalog_review_incomplete": "스냅샷의 모든 항목에 대한 평가가 아직 끝나지 않았습니다",
        "catalog_review_required": "후보를 추가하기 전에 기존 검토 대기 목록을 평가하세요",
        "catalog_review_unconfigured": "Gemini API 키가 설정되지 않았습니다",
        "catalog_run_in_progress": "다른 목록 검토가 진행 중입니다. 먼저 확인하거나 재개하세요",
        "catalog_run_not_found": "이 목록 검토 작업을 찾을 수 없습니다",
        "catalog_run_not_resumable": "이 작업은 재개할 수 없거나 호출 한도에 도달했습니다",
        "catalog_source_required": "새 후보에는 추적 가능한 출처가 필요합니다",
        "catalog_source_invalid": "새 후보의 출처 URL을 지원하지 않거나 형식이 올바르지 않습니다",
        "catalog_version_conflict": "작업 상태가 변경되었습니다. 검토 미리보기를 새로 불러오세요",
        "gemini_not_configured": "먼저 관리자 설정에서 Gemini API 키를 설정하세요",
        "idempotency_conflict": "같은 멱등성 키를 다른 요청에 사용할 수 없습니다",
        "invalid_catalog_category": "새 관광지 후보의 분류가 올바르지 않습니다",
        "invalid_catalog_draft": "새 후보의 목적지 또는 slug가 올바르지 않습니다",
        "invalid_catalog_relations": "새 후보의 관련 데이터가 올바르지 않거나 존재하지 않습니다",
        "authentication_required": "계속하려면 로그인하세요",
        "invalid_credentials": "이메일 또는 비밀번호가 올바르지 않습니다",
        "email_exists": "이미 등록된 이메일입니다",
        "admin_email_reserved": (
            "이 이메일은 관리자용으로 예약되어 있습니다. 호스트 관리자에게 계정 생성을 요청하세요"
        ),
        "request_too_large": "요청 내용이 너무 큽니다",
        "session_check_unavailable": (
            "로그인 서비스를 일시적으로 사용할 수 없습니다. 잠시 후 다시 시도해 주세요"
        ),
        "invalid_token": "로그인이 만료되었습니다. 다시 로그인하세요",
        "inactive_user": "현재 사용할 수 없는 계정입니다",
        "rate_limited": "요청이 너무 많습니다. 잠시 후 다시 시도하세요",
        "rate_limit_exceeded": "요청이 너무 많습니다. 잠시 후 다시 시도하세요",
        "insufficient_uses": "계속하려면 사용 횟수를 추가하세요",
        "trip_not_found": "여행을 찾을 수 없습니다",
        "trip_create_payload_conflict": (
            "여행 내용이 최초 생성 요청과 다릅니다. 먼저 내 여행을 확인해 주세요."
        ),
        "trip_create_recovery_required": (
            "이 생성 요청은 안전하게 다시 보낼 수 없습니다. 먼저 내 여행을 확인해 주세요."
        ),
        "trip_limit_reached": "모든 회원이 공유하는 저장 여행 한도 20개에 도달했습니다",
        "search_not_found": "검색을 찾을 수 없습니다",
        "hotspot_not_found": "명소를 찾을 수 없습니다",
        "unsupported_theme": "이 테마는 사용할 수 없습니다",
        "hotspot_theme_not_found": "테마를 찾을 수 없습니다",
        "hotspot_intro_not_found": "이 소개를 찾을 수 없습니다",
        "hotspot_intro_body_required": "소개 내용이 비었거나 너무 깁니다",
        "hotspot_theme_slug_exists": "이 코드의 테마가 이미 있습니다",
        "theme_months_not_applicable": "이 테마에는 월을 설정할 수 없습니다",
        "hotspot_guide_not_found": "이 소개는 더 이상 사용할 수 없습니다",
        "hotspot_guide_url_invalid": "공개 HTTPS 소개 링크를 입력하세요",
        "hotspot_guide_youtube_url_invalid": "지원하지 않는 YouTube URL입니다",
        "hotspot_guide_youtube_not_configured": "YouTube 탐색이 설정되지 않았습니다",
        "hotspot_guide_metadata_required": "글 제목과 사이트 이름이 필요합니다",
        "hotspot_guide_ai_search_disabled": "AI 명소 검색이 중지되었습니다",
        "hotspot_guide_ai_provider_not_configured": "선택한 AI 제공자가 설정되지 않았습니다",
        "hotspot_guide_brave_not_configured": "글 검색에는 Brave Search가 필요합니다",
        "hotspot_guide_ai_quota_exhausted": "오늘의 AI 검색 한도를 모두 사용했습니다",
        "hotspot_guide_ai_search_not_found": "AI 검색 실행을 찾을 수 없습니다",
        "hotspot_coordinates_missing": "이 명소에는 좌표가 없습니다",
        "restaurant_google_not_configured": "Google 음식점 검색이 설정되지 않았습니다",
        "restaurant_google_budget_exhausted": "이번 달 음식점 검색 안전 한도를 모두 사용했습니다",
        "restaurant_provider_unavailable": "Google 음식점 정보를 일시적으로 가져올 수 없습니다",
        "restaurant_hotspot_required": "스캔할 명소를 선택하세요",
        "restaurant_scan_not_found": "음식점 스캔을 찾을 수 없습니다",
        "restaurant_place_not_found": "이 음식점을 찾을 수 없습니다",
        "restaurant_place_id_or_maps_url_required": "Google Place ID 또는 Maps URL을 입력하세요",
        "restaurant_maps_url_invalid": "올바른 Google Maps HTTPS URL을 사용하세요",
        "restaurant_maps_url_host_invalid": "Google 공식 지도 URL만 사용할 수 있습니다",
        "restaurant_maps_url_unavailable": "단축 URL을 확장할 수 없습니다",
        "restaurant_maps_redirect_limit": "지도 URL 리디렉션이 너무 많습니다",
        "restaurant_import_query_required": "IDs Only 검색용 상호명 또는 주소를 입력하세요",
        "restaurant_import_in_progress": "동일한 가져오기를 처리 중입니다",
        "restaurant_import_idempotency_unavailable": "중복 방지를 일시적으로 사용할 수 없습니다",
        "restaurant_threshold_not_met": "평점 3.8 이상, 리뷰 1,000개 이상이어야 합니다",
        "restaurant_location_unavailable": "음식점 또는 명소의 비교 좌표가 없습니다",
        "restaurant_outside_hotspot_radius": "음식점이 명소에서 10 km 이상 떨어져 있습니다",
        "restaurant_source_url_invalid": "공개 HTTPS 출처 URL을 사용하세요",
        "restaurant_source_provider_owned": "지도 페이지는 편집 자료의 근거가 될 수 없습니다",
        "restaurant_source_url_private": "내부 네트워크 URL은 사용할 수 없습니다",
        "restaurant_source_claims_invalid": "출처가 뒷받침하는 항목을 선택하세요",
        "restaurant_coordinate_pair_required": "호출용 위도와 경도를 모두 입력하세요",
        "restaurant_source_evidence_missing": "일부 항목에 공식 출처 근거가 없습니다",
        "restaurant_editorial_name_required": "출처로 확인된 상호명을 입력하세요",
        "trip_meal_slot_unavailable": "이 날짜에는 사용할 수 있는 식사 슬롯이 없습니다",
        "trip_version_conflict": (
            "여행이 다른 곳에서 업데이트되었습니다. 다시 불러온 뒤 시도하세요."
        ),
        "trip_date_change_ambiguous": "전체 이동과 날짜 직접 지정 중 하나만 선택하세요",
        "trip_dates_unset": "이 여행에는 아직 날짜가 없습니다. 시작일과 종료일을 먼저 설정하세요.",
        "trip_dates_required": "시작일과 종료일을 모두 입력하세요",
        "trip_origin_required": "이 여행에는 아직 출발 공항이 없습니다. 먼저 선택하세요.",
        "trip_destination_unsupported": (
            "이 여행의 목적지는 아직 항공권 검색 범위에 없습니다. 도착 공항을 직접 선택하세요."
        ),
        "trip_dates_past": "이 여행의 출발일이 지났습니다. 먼저 여행 날짜를 조정하세요.",
        "trip_dates_too_short": (
            "왕복 항공권에는 최소 2일의 여행 일정이 필요합니다. 먼저 여행 날짜를 조정하세요."
        ),
        "trip_dates_mismatch": (
            "이 검색의 날짜가 여행의 날짜와 다릅니다. 여행 조건을 다시 불러오세요."
        ),
        "flight_anchor_unavailable": "이 여행에는 아직 날짜가 없어 항공편을 설정할 수 없습니다",
        "offer_not_found": "이 요금을 찾을 수 없습니다",
        "offer_return_leg_missing": "이 요금에는 여행에 가져올 귀국편이 없습니다",
        "offer_dates_mismatch": (
            "이 요금의 출발일이 여행 날짜와 다릅니다. 먼저 여행 날짜를 조정하세요."
        ),
        "trip_date_out_of_bounds": "지원 범위를 벗어난 날짜입니다",
        "trip_date_range_invalid": "종료일은 시작일보다 빠를 수 없습니다",
        "trip_date_range_too_long": "여행은 최대 61일까지 가능합니다",
        "trip_item_day_missing": (
            "날짜가 지정되지 않은 항목이 있습니다. 먼저 일정에 배치한 뒤 날짜를 변경하세요."
        ),
        "trip_shrink_confirmation_required": (
            "여행을 줄이면 제외되는 날의 일정이 삭제됩니다. 확인 후 진행하세요."
        ),
        "trip_search_dates_diverged": (
            "여행 날짜가 원래 검색과 달라 다시 견적을 낼 수 없습니다. 새로 검색한 뒤 저장하세요."
        ),
        "ui_text_namespace_unknown": "해당 문구 그룹이 존재하지 않습니다",
        "ui_text_namespace_locked": "이 문구 그룹은 관리자 화면에서 편집할 수 없습니다",
        "ui_text_value_empty": (
            "문구를 비울 수 없습니다. 덮어쓰기를 지우려면 기본값 복원을 사용하세요"
        ),
        "ui_text_value_control_chars": "문구에 지원되지 않는 제어 문자가 포함되어 있습니다",
        "ui_text_braces_unbalanced": "문구의 중괄호 짝이 맞지 않습니다",
        "ui_text_parameters_mismatch": "자리표시자는 기본 문구와 정확히 일치해야 합니다",
        "ui_text_override_not_found": "이 문구에는 덮어쓰기가 없습니다",
        "ui_text_batch_duplicate_key": "같은 문구 키가 한 번의 저장에 여러 번 포함되어 있습니다",
        "ui_text_default_required": "덮어쓰기를 검증하려면 기본 문구가 필요합니다",
    },
    "zh-TW": {
        **OAUTH_ERROR_DETAILS["zh-TW"],
        "trip_create_payload_conflict": "這次建立的內容與原始請求不同，請先到我的旅程確認。",
        "trip_create_recovery_required": "無法安全重送這次建立，請先到我的旅程確認。",
        "catalog_enrichment_nothing_pending": "目前沒有符合條件的待審店家。",
        "catalog_source_untrusted": "觀光局來源必須是信任的官方或政府主機。",
        "catalog_scope_invalid": "審核範圍不正確，請選擇景點或美食。",
        "catalog_scope_mismatch": "這筆審核工作屬於其他工作區。",
        "provider_setting_conflict": "設定已被其他管理員更新，請重新載入後再儲存。",
        "merchant_style_changed": "風格資料已變更，請重新載入後儲存。",
        "hotspot_not_found": "找不到這個景點",
        "unsupported_theme": "目前沒有這個主題",
        "hotspot_theme_not_found": "找不到這個主題",
        "hotspot_intro_not_found": "找不到這筆介紹內容",
        "hotspot_intro_body_required": "介紹內容是空的或超過長度上限",
        "hotspot_theme_slug_exists": "已經有同名的主題代碼",
        "theme_months_not_applicable": "這個主題不適用月份",
        "hotspot_guide_not_found": "這筆景點介紹已無法使用",
        "hotspot_guide_url_invalid": "請使用公開 HTTPS 介紹連結",
        "hotspot_guide_youtube_url_invalid": "無法辨識這個 YouTube 連結",
        "hotspot_guide_youtube_not_configured": "尚未設定 YouTube 內容探索",
        "hotspot_guide_metadata_required": "手動文章需要標題與網站名稱",
        "hotspot_guide_ai_search_disabled": "AI 景點搜尋目前未啟用",
        "hotspot_guide_ai_provider_not_configured": "所選 AI 供應商尚未設定",
        "hotspot_guide_brave_not_configured": "文章搜尋需要 Brave Search 設定",
        "hotspot_guide_ai_quota_exhausted": "今日 AI 搜尋執行額度已用完",
        "hotspot_guide_ai_search_not_found": "找不到這次 AI 搜尋",
        "hotspot_coordinates_missing": "這個景點尚未設定座標",
        "restaurant_google_not_configured": "Google 餐廳搜尋尚未啟用",
        "restaurant_google_budget_exhausted": "本月餐廳搜尋安全額度已用完",
        "restaurant_provider_unavailable": "Google 餐廳資料目前無法取得",
        "restaurant_hotspot_required": "請選擇要掃描的景點",
        "restaurant_scan_not_found": "找不到這次餐廳掃描",
        "restaurant_place_not_found": "找不到這個餐飲地點",
        "restaurant_place_id_or_maps_url_required": "請輸入 Google Place ID 或 Maps 網址",
        "restaurant_maps_url_invalid": "請使用有效的 Google Maps HTTPS 網址",
        "restaurant_maps_url_host_invalid": "只接受 Google 官方地圖網址",
        "restaurant_maps_url_unavailable": "目前無法展開 Google Maps 短網址",
        "restaurant_maps_redirect_limit": "Google Maps 網址重新導向過多",
        "restaurant_import_query_required": "請補上店名或地址以執行 IDs Only 搜尋",
        "restaurant_import_in_progress": "相同匯入正在處理中",
        "restaurant_import_idempotency_unavailable": "目前無法安全保證匯入不重複",
        "restaurant_threshold_not_met": "店家必須至少 3.8 顆星且有 1,000 則評論",
        "restaurant_location_unavailable": "店家或景點缺少可比對座標",
        "restaurant_outside_hotspot_radius": "店家距離景點超過 10 公里",
        "restaurant_source_url_invalid": "請使用公開 HTTPS 來源網址",
        "restaurant_source_provider_owned": "地圖頁不可當成自有編輯資料來源",
        "restaurant_source_url_private": "來源網址不可指向內部網路",
        "restaurant_source_claims_invalid": "請選擇這筆來源實際佐證的欄位",
        "restaurant_coordinate_pair_required": "叫車座標必須同時提供經緯度",
        "restaurant_source_evidence_missing": "部分欄位缺少官方來源佐證",
        "restaurant_editorial_name_required": "請輸入可由來源佐證的店名",
        "trip_meal_slot_unavailable": "這一天沒有可設定的餐食卡",
    },
    "zh-CN": {
        **OAUTH_ERROR_DETAILS["zh-CN"],
        "video_review_file_not_found": (
            "这个文件不在这支视频待审、已核准或换版保留的审核里（可能被退回、已被新版取代，或审核区已清掉）"
        ),
        "catalog_enrichment_nothing_pending": "目前没有符合条件的待审店家。",
        "catalog_source_untrusted": "旅游局来源必须是可信的官方或政府主机。",
        "catalog_scope_invalid": "审核范围不正确，请选择景点或美食。",
        "catalog_scope_mismatch": "此审核工作属于其他工作区。",
        "provider_setting_conflict": "设置已被其他管理员更新，请重新加载后再保存。",
        "merchant_style_changed": "风格资料已变更，请重新加载后保存。",
        "catalog_item_mismatch": "部分选中项目不属于这次审核任务",
        "catalog_receipt_limit": "这次审核任务已达到应用结果的次数上限",
        "catalog_relation_invalid": "候选关联的料理或分类不合法，或不符合使用条件",
        "catalog_review_budget_exhausted": "今天的 Gemini 安全预算已用完",
        "catalog_review_incomplete": "尚未完成所有快照项目的评估",
        "catalog_review_required": "新增候选前必须先完成现有待审目录的评估",
        "catalog_review_unconfigured": "尚未设置 Gemini API Key",
        "catalog_run_in_progress": "已有其他目录审核正在运行，请先查看或继续该任务",
        "catalog_run_not_found": "找不到这次目录审核任务",
        "catalog_run_not_resumable": "当前任务不能继续运行，或已达到单次任务的调用上限",
        "catalog_source_required": "新候选需要可追溯的来源",
        "catalog_source_invalid": "新候选的来源网址不受支持或格式不合法",
        "catalog_version_conflict": "任务状态已改变，请重新加载审核预览",
        "gemini_not_configured": "请先在后台设置 Gemini API Key",
        "idempotency_conflict": "同一个幂等键不能用于不同请求",
        "invalid_catalog_category": "新景点候选的分类不合法",
        "invalid_catalog_draft": "新候选的目的地或 slug 不合法",
        "invalid_catalog_relations": "新候选的关联数据不合法或不存在",
        "authentication_required": "请先登录后再继续",
        "invalid_credentials": "Email 或密码不正确",
        "email_exists": "这个 Email 已经注册",
        "admin_email_reserved": "这个 Email 已保留给系统管理员，请由主机管理员建立账号",
        "request_too_large": "请求内容超过允许大小",
        "session_check_unavailable": "登录状态服务暂时无法使用，请稍后再试",
        "invalid_token": "登录状态已失效，请重新登录",
        "inactive_user": "这个账号目前无法使用",
        "rate_limited": "操作太频繁，请稍后再试",
        "rate_limit_exceeded": "操作太频繁，请稍后再试",
        "insufficient_uses": "可用次数不足，请先获取更多次数",
        "trip_not_found": "找不到这个旅程",
        "trip_create_payload_conflict": "这次创建的内容与原始请求不同，请先到我的旅程确认。",
        "trip_create_recovery_required": "无法安全重发这次创建请求，请先到我的旅程确认。",
        "trip_limit_reached": "已达所有会员共用的 20 条保存旅程上限",
        "search_not_found": "找不到这次搜索",
        "hotspot_not_found": "找不到这个景点",
        "unsupported_theme": "目前没有这个主题",
        "hotspot_theme_not_found": "找不到这个主题",
        "hotspot_intro_not_found": "找不到这条介绍内容",
        "hotspot_intro_body_required": "介绍内容是空的或超过长度上限",
        "hotspot_theme_slug_exists": "已经有同名的主题代码",
        "theme_months_not_applicable": "这个主题不适用月份",
        "hotspot_guide_not_found": "这条景点介绍已不可用",
        "hotspot_guide_url_invalid": "请使用公开 HTTPS 介绍链接",
        "hotspot_guide_youtube_url_invalid": "无法识别这个 YouTube 链接",
        "hotspot_guide_youtube_not_configured": "尚未设置 YouTube 内容探索",
        "hotspot_guide_metadata_required": "手动文章需要标题和网站名称",
        "hotspot_guide_ai_search_disabled": "AI 景点搜索目前未启用",
        "hotspot_guide_ai_provider_not_configured": "所选 AI 供应商尚未设置",
        "hotspot_guide_brave_not_configured": "文章搜索需要 Brave Search 设置",
        "hotspot_guide_ai_quota_exhausted": "今日 AI 搜索执行额度已用完",
        "hotspot_guide_ai_search_not_found": "找不到这次 AI 搜索",
        "hotspot_coordinates_missing": "这个景点尚未设置坐标",
        "restaurant_google_not_configured": "Google 餐厅搜索尚未启用",
        "restaurant_google_budget_exhausted": "本月餐厅搜索安全额度已用完",
        "restaurant_provider_unavailable": "Google 餐厅数据目前无法获取",
        "restaurant_hotspot_required": "请选择要扫描的景点",
        "restaurant_scan_not_found": "找不到这次餐厅扫描",
        "restaurant_place_not_found": "找不到这个餐饮地点",
        "restaurant_place_id_or_maps_url_required": "请输入 Google Place ID 或 Maps 链接",
        "restaurant_maps_url_invalid": "请使用有效的 Google Maps HTTPS 链接",
        "restaurant_maps_url_host_invalid": "仅接受 Google 官方地图链接",
        "restaurant_maps_url_unavailable": "目前无法展开 Google Maps 短链接",
        "restaurant_maps_redirect_limit": "Google Maps 链接重定向过多",
        "restaurant_import_query_required": "请补充店名或地址以执行 IDs Only 搜索",
        "restaurant_import_in_progress": "相同导入正在处理中",
        "restaurant_import_idempotency_unavailable": "目前无法安全保证导入不重复",
        "restaurant_threshold_not_met": "商家必须至少 3.8 星且有 1,000 条评论",
        "restaurant_location_unavailable": "商家或景点缺少可比对坐标",
        "restaurant_outside_hotspot_radius": "商家距离景点超过 10 公里",
        "restaurant_source_url_invalid": "请使用公开 HTTPS 来源链接",
        "restaurant_source_provider_owned": "地图页不可作为自有编辑资料来源",
        "restaurant_source_url_private": "来源链接不可指向内部网络",
        "restaurant_source_claims_invalid": "请选择该来源实际佐证的字段",
        "restaurant_coordinate_pair_required": "叫车坐标必须同时提供经纬度",
        "restaurant_source_evidence_missing": "部分字段缺少官方来源佐证",
        "restaurant_editorial_name_required": "请输入可由来源佐证的店名",
        "trip_meal_slot_unavailable": "这一天没有可设置的餐食卡",
        "trip_version_conflict": "旅程已在其他地方更新，请重新载入后再操作",
        "trip_date_change_ambiguous": "请选择整趟平移，或直接指定开始与结束日期，不能同时使用",
        "trip_dates_unset": "这趟旅程还没有日期，请先指定开始与结束日期",
        "trip_dates_required": "请同时提供开始日期与结束日期",
        "trip_origin_required": "这趟旅程还没有出发机场，请先选择出发地",
        "trip_destination_unsupported": (
            "这趟旅程的目的地不在目前的机票搜索范围，请自行选择抵达机场"
        ),
        "trip_dates_past": "旅程的出发日已经过了，请先调整旅程日期",
        "trip_dates_too_short": "往返机票需要至少两天的旅程日期，请先调整旅程日期",
        "trip_dates_mismatch": "这次搜索的日期与旅程目前的日期不同，请重新载入旅程条件",
        "flight_anchor_unavailable": "旅程日期不完整，无法设置航班",
        "offer_not_found": "找不到这笔报价",
        "offer_return_leg_missing": "这笔报价没有回程航段，无法带入回程",
        "offer_dates_mismatch": "这笔报价的出发日与旅程日期不同，请先调整旅程日期",
        "trip_date_out_of_bounds": "旅程日期超出可支持的范围",
        "trip_date_range_invalid": "结束日期不可早于开始日期",
        "trip_date_range_too_long": "旅程最长 61 天",
        "trip_item_day_missing": "旅程中有尚未指定日期的项目，请先安排它们再调整旅程日期",
        "trip_shrink_confirmation_required": "缩短旅程会删除被移除日期上的安排，请确认后再执行",
        "trip_search_dates_diverged": (
            "旅程日期已与原始搜索不同，无法用旧搜索重新询价；请重新搜索后另存旅程"
        ),
        "ui_text_namespace_unknown": "这个文案分组不存在",
        "ui_text_namespace_locked": "这个文案分组不能在后台编辑",
        "ui_text_value_empty": "文案不能留空；要移除覆写请使用还原默认",
        "ui_text_value_control_chars": "文案含有不支持的控制字符",
        "ui_text_braces_unbalanced": "文案中的大括号没有成对",
        "ui_text_parameters_mismatch": "占位符必须与默认文案完全一致",
        "ui_text_override_not_found": "这条文案没有覆写",
        "ui_text_batch_duplicate_key": "同一条文案键在本次保存中出现了多次",
        "ui_text_default_required": "验证覆写需要提供默认文案",
    },
}


for _service_locale in LOCALES:
    ERROR_DETAILS[_service_locale].update(SERVICE_ERRORS[_service_locale])

_DISCOVERY_ERRORS: dict[str, dict[str, str]] = {
    "en": {
        "discovery_unavailable": "Travel discovery is not available right now.",
        "discovery_version_conflict": "Your interests changed elsewhere. Reload before saving.",
        "community_feed_expired": "These results have expired. Refresh to continue.",
        "community_invalid_cursor": "This results page is no longer valid. Start a new search.",
        "community_not_found": "This public content is no longer available.",
        "validation_error": "Please check the information you entered and try again.",
    },
    "zh-TW": {
        "discovery_unavailable": "旅遊探索目前尚未開放，請稍後再試。",
        "discovery_version_conflict": "你的興趣設定已在其他地方更新，請重新載入後再儲存。",
        "community_feed_expired": "搜尋結果已過期，請重新整理後繼續。",
        "community_invalid_cursor": "這一頁搜尋結果已失效，請重新搜尋。",
        "community_not_found": "這筆公開內容目前無法使用。",
        "validation_error": "請檢查輸入的資料後再試一次。",
    },
    "zh-CN": {
        "discovery_unavailable": "旅游探索目前尚未开放，请稍后再试。",
        "discovery_version_conflict": "你的兴趣设置已在其他地方更新，请重新加载后再保存。",
        "community_feed_expired": "搜索结果已过期，请刷新后继续。",
        "community_invalid_cursor": "这一页搜索结果已失效，请重新搜索。",
        "community_not_found": "这条公开内容目前无法使用。",
        "validation_error": "请检查输入的信息后再试一次。",
    },
    "ja": {
        "discovery_unavailable": "旅行の探索は現在利用できません。",
        "discovery_version_conflict": (
            "興味の設定が別の場所で更新されました。再読み込みしてから保存してください。"
        ),
        "community_feed_expired": "検索結果の有効期限が切れました。再読み込みしてください。",
        "community_invalid_cursor": "この検索結果ページは無効です。もう一度検索してください。",
        "community_not_found": "この公開コンテンツは現在利用できません。",
        "validation_error": "入力内容を確認して、もう一度お試しください。",
    },
    "ko": {
        "discovery_unavailable": "여행 둘러보기를 현재 이용할 수 없습니다.",
        "discovery_version_conflict": (
            "관심사가 다른 곳에서 변경되었습니다. 새로고침한 후 저장하세요."
        ),
        "community_feed_expired": "검색 결과가 만료되었습니다. 새로고침해 주세요.",
        "community_invalid_cursor": "유효하지 않은 결과 페이지입니다. 다시 검색해 주세요.",
        "community_not_found": "이 공개 콘텐츠는 현재 이용할 수 없습니다.",
        "validation_error": "입력한 정보를 확인한 후 다시 시도해 주세요.",
    },
}
for _discovery_locale in LOCALES:
    ERROR_DETAILS[_discovery_locale].update(_DISCOVERY_ERRORS[_discovery_locale])

_SAVED_FLOW_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "saved_account_changed": "Your signed-in account changed. Reload before saving.",
        "saved_item_limit": "Your saved-reference inbox is full. Remove some saved items first.",
        "saved_cursor_invalid": "This saved-items page is no longer valid. Reload your collection.",
    },
    "zh-TW": {
        "saved_account_changed": "登入帳號已變更，請重新載入後再收藏。",
        "saved_item_limit": "收藏收件匣已滿，請先移除部分收藏。",
        "saved_cursor_invalid": "這頁收藏已失效，請重新載入收藏清單。",
    },
    "zh-CN": {
        "saved_account_changed": "登录账号已变更，请重新加载后再收藏。",
        "saved_item_limit": "收藏收件箱已满，请先移除部分收藏。",
        "saved_cursor_invalid": "这页收藏已失效，请重新加载收藏列表。",
    },
    "ja": {
        "saved_account_changed": "ログイン中のアカウントが変わりました。再読み込みしてください。",
        "saved_item_limit": "保存済み項目が上限に達しました。先に一部の項目を削除してください。",
        "saved_cursor_invalid": "この保存済み一覧ページは無効です。再読み込みしてください。",
    },
    "ko": {
        "saved_account_changed": "로그인 계정이 변경되었습니다. 새로고침한 후 저장하세요.",
        "saved_item_limit": "저장함이 가득 찼습니다. 일부 저장 항목을 먼저 삭제하세요.",
        "saved_cursor_invalid": "유효하지 않은 저장 목록 페이지입니다. 새로고침해 주세요.",
    },
}
for _saved_locale in LOCALES:
    ERROR_DETAILS[_saved_locale].update(_SAVED_FLOW_ERRORS[_saved_locale])


_ADMIN_AUTH_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "account_suspended": "This account is currently suspended.",
        "admin_capability_required": "Your administrator role cannot perform this operation.",
        "admin_step_up_required": "Enter your password again before performing this operation.",
        "admin_step_up_scope_required": "Verify your password again for this specific operation.",
        "admin_step_up_invalid": "Password verification has expired. Enter it again.",
    },
    "ja": {
        "account_suspended": "このアカウントは現在停止されています。",
        "admin_capability_required": "現在の管理者ロールではこの操作を実行できません。",
        "admin_step_up_required": "この操作を行う前に、もう一度パスワードを入力してください。",
        "admin_step_up_scope_required": "この操作のために、もう一度パスワードを確認してください。",
        "admin_step_up_invalid": "パスワード確認の有効期限が切れました。もう一度入力してください。",
    },
    "ko": {
        "account_suspended": "이 계정은 현재 정지되어 있습니다.",
        "admin_capability_required": "현재 관리자 역할로는 이 작업을 수행할 수 없습니다.",
        "admin_step_up_required": "이 작업을 수행하기 전에 비밀번호를 다시 입력하세요.",
        "admin_step_up_scope_required": "이 작업에 대한 비밀번호를 다시 확인하세요.",
        "admin_step_up_invalid": "비밀번호 확인이 만료되었습니다. 다시 입력하세요.",
    },
    "zh-TW": {
        "account_suspended": "這個帳號目前已被停權。",
        "admin_capability_required": "目前管理員角色沒有這項操作權限。",
        "admin_step_up_required": "請重新輸入密碼後再執行此操作。",
        "admin_step_up_scope_required": "請重新驗證這項操作的權限。",
        "admin_step_up_invalid": "重新驗證已失效，請再輸入一次密碼。",
    },
    "zh-CN": {
        "account_suspended": "这个账号目前已被停权。",
        "admin_capability_required": "当前管理员角色没有这项操作权限。",
        "admin_step_up_required": "请重新输入密码后再执行此操作。",
        "admin_step_up_scope_required": "请重新验证这项操作的权限。",
        "admin_step_up_invalid": "重新验证已失效，请再输入一次密码。",
    },
}
for _admin_auth_locale in LOCALES:
    ERROR_DETAILS[_admin_auth_locale].update(_ADMIN_AUTH_ERRORS[_admin_auth_locale])


# The four trip-selections endpoints (app.trips.selections): a meal card the traveller
# already chose a place for is only replaced when the request says so.
_TRIP_SELECTION_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "meal_slot_occupied": (
            "This meal already has a place you chose. Confirm again to replace it."
        ),
    },
    "ja": {
        "meal_slot_occupied": (
            "この食事にはすでに選んだお店があります。置き換えるにはもう一度確認してください。"
        ),
    },
    "ko": {
        "meal_slot_occupied": (
            "이 식사에는 이미 직접 고른 장소가 있습니다. 바꾸려면 다시 확인하세요."
        ),
    },
    "zh-TW": {
        "meal_slot_occupied": "這一餐已經有你選好的店家，確認要換掉再送出一次。",
    },
    "zh-CN": {
        "meal_slot_occupied": "这一餐已经有你选好的店家，确认要换掉再提交一次。",
    },
}
for _trip_selection_locale in LOCALES:
    ERROR_DETAILS[_trip_selection_locale].update(_TRIP_SELECTION_ERRORS[_trip_selection_locale])


def request_locale(headers: object) -> Locale:
    getter = getattr(headers, "get", None)
    return normalize_locale(getter("x-travel-locale") if callable(getter) else None)


def bind_request_locale(locale: str | None) -> Token[Locale]:
    """Make ``locale`` the active request locale; reset with :func:`reset_request_locale`."""

    return _request_locale.set(normalize_locale(locale))


def reset_request_locale(token: Token[Locale]) -> None:
    _request_locale.reset(token)


_SITE_PAGE_ERRORS: dict[Locale, dict[str, str]] = {
    "zh-TW": {
        "site_page_not_found": "請先初始化網站資訊草稿",
        "site_page_revision_not_found": "找不到這份文件的指定版本",
        "site_page_version_conflict": "文件已被更新，請重新載入後再操作",
        "site_page_requirements_pending": "請填妥待確認資料及生效日期後再發布",
        "site_page_unavailable": "暫時無法取得網站資訊，請稍後再試",
        "content_link_affiliate": "連結不能帶分潤追蹤或是短網址，請貼原始網址",
    },
    "zh-CN": {
        "site_page_not_found": "请先初始化网站信息草稿",
        "site_page_revision_not_found": "找不到这份文件的指定版本",
        "site_page_version_conflict": "文件已更新，请重新加载后再操作",
        "site_page_requirements_pending": "请填写待确认信息及生效日期后再发布",
        "site_page_unavailable": "暂时无法获取网站信息，请稍后重试",
        "content_link_affiliate": "链接不能带有联盟追踪参数或短链接，请粘贴原始网址",
    },
    "en": {
        "site_page_not_found": "Initialize the website information drafts first",
        "site_page_revision_not_found": "That revision does not belong to this document",
        "site_page_version_conflict": "The document changed; reload it before continuing",
        "site_page_requirements_pending": (
            "Complete the required information and effective date before publishing"
        ),
        "site_page_unavailable": "Website information is temporarily unavailable; try again later",
        "content_link_affiliate": (
            "Links cannot carry affiliate tracking or be short links; paste the original URL"
        ),
    },
    "ja": {
        "site_page_not_found": "先にサイト情報の下書きを初期化してください",
        "site_page_revision_not_found": "この文書の指定バージョンが見つかりません",
        "site_page_version_conflict": "文書が更新されました。再読み込みしてから操作してください",
        "site_page_requirements_pending": "確認事項と発効日を入力してから公開してください",
        "site_page_unavailable": "サイト情報を取得できません。しばらくしてから再試行してください",
        "content_link_affiliate": (
            "リンクにアフィリエイト計測や短縮URLは使えません。元のURLを貼り付けてください"
        ),
    },
    "ko": {
        "site_page_not_found": "먼저 사이트 정보 초안을 초기화해 주세요",
        "site_page_revision_not_found": "이 문서의 지정된 버전을 찾을 수 없습니다",
        "site_page_version_conflict": "문서가 변경되었습니다. 새로 불러온 후 계속해 주세요",
        "site_page_requirements_pending": "필수 확인 정보와 시행일을 입력한 후 게시해 주세요",
        "site_page_unavailable": "사이트 정보를 가져올 수 없습니다. 잠시 후 다시 시도해 주세요",
        "content_link_affiliate": (
            "링크에 제휴 추적 정보나 단축 URL을 사용할 수 없습니다. 원래 URL을 붙여 넣어 주세요"
        ),
    },
}
for _site_page_locale, _site_page_errors in _SITE_PAGE_ERRORS.items():
    ERROR_DETAILS[_site_page_locale].update(_site_page_errors)


# Only the two a reader of /guides can actually reach. Authoring errors are raised from
# app/guides/admin_service.py, which is an operator surface and reads its own codes.
_GUIDE_ERRORS: dict[Locale, dict[str, str]] = {
    "zh-TW": {
        "guide_article_unavailable": "暫時無法取得這篇文章，請稍後再試",
        "guide_cursor_invalid": "這頁文章清單已失效，請重新瀏覽",
        "guide_search_query_invalid": "請輸入要搜尋的字詞",
        "guide_related_unknown": "延伸閱讀指定的文章不存在",
        "guide_related_self": "文章不能把自己列為延伸閱讀",
    },
    "zh-CN": {
        "guide_article_unavailable": "暂时无法获取这篇文章，请稍后重试",
        "guide_cursor_invalid": "这页文章列表已失效，请重新浏览",
        "guide_search_query_invalid": "请输入要搜索的字词",
        "guide_related_unknown": "延伸阅读指定的文章不存在",
        "guide_related_self": "文章不能把自己列为延伸阅读",
    },
    "en": {
        "guide_article_unavailable": "This guide is temporarily unavailable; try again later",
        "guide_cursor_invalid": "This page of guides is no longer valid; browse again",
        "guide_search_query_invalid": "Enter a word or phrase to search for",
        "guide_related_unknown": "A related article named here does not exist",
        "guide_related_self": "An article cannot list itself as related reading",
    },
    "ja": {
        "guide_article_unavailable": "この記事を取得できません。しばらくしてから再試行してください",
        "guide_cursor_invalid": "この記事一覧ページは無効です。最初から表示し直してください",
        "guide_search_query_invalid": "検索する語句を入力してください",
        "guide_related_unknown": "関連記事に指定された記事が存在しません",
        "guide_related_self": "記事自身を関連記事にはできません",
    },
    "ko": {
        "guide_article_unavailable": "이 글을 가져올 수 없습니다. 잠시 후 다시 시도해 주세요",
        "guide_cursor_invalid": "유효하지 않은 목록 페이지입니다. 다시 둘러봐 주세요",
        "guide_search_query_invalid": "검색할 단어나 문구를 입력해 주세요",
        "guide_related_unknown": "관련 글로 지정한 글이 없습니다",
        "guide_related_self": "글은 자기 자신을 관련 글로 둘 수 없습니다",
    },
}
for _guide_locale, _guide_errors in _GUIDE_ERRORS.items():
    ERROR_DETAILS[_guide_locale].update(_guide_errors)


_MAP_IDENTITY_ERRORS: dict[Locale, dict[str, str]] = {
    "zh-TW": {
        "catalog_place_not_found": "找不到這筆目錄地點",
        "google_maps_usage_guard": "Google 地點配對已達用量保護門檻，請稍後再試",
        "idempotency_key_conflict": "相同操作代碼不能用於不同地點",
        "invalid_place_provider": "NAVER 地點搜尋只支援韓國地點",
        "itinerary_item_not_found": "找不到這個行程項目",
        "korean_place_required": "雙地圖配對目前只處理韓國地點",
        "map_identity_batch_expired": "配對批次已過期，請建立新批次",
        "map_identity_batch_in_progress": "配對批次正在建立，請稍候",
        "map_identity_batch_not_found": "找不到這個配對批次",
        "map_identity_changed": "地點或配對候選已更新，請重新取得候選並確認",
        "map_identity_duplicate": "此 Google 地點已由其他目錄項目使用",
        "map_identity_in_progress": "相同地圖身分正在確認，請稍候",
        "map_identity_location_mismatch": "這個地圖地點與目前行程地點不符，請確認分店與地址",
        "map_identity_queue_unavailable": "配對工作暫時無法排程，請稍後再試",
        "map_identity_snapshot_expired": "地點比較已過期，請重新取得候選",
        "map_identity_unavailable": "暫時無法確認這個地圖地點，請稍後再試",
    },
    "zh-CN": {
        "catalog_place_not_found": "找不到这条目录地点",
        "google_maps_usage_guard": "Google 地点匹配已达到用量保护阈值，请稍后重试",
        "idempotency_key_conflict": "相同操作代码不能用于不同地点",
        "invalid_place_provider": "NAVER 地点搜索仅支持韩国地点",
        "itinerary_item_not_found": "找不到这个行程项目",
        "korean_place_required": "双地图匹配目前仅处理韩国地点",
        "map_identity_batch_expired": "匹配批次已过期，请创建新批次",
        "map_identity_batch_in_progress": "正在创建匹配批次，请稍候",
        "map_identity_batch_not_found": "找不到这个匹配批次",
        "map_identity_changed": "地点或匹配候选已更新，请重新获取候选并确认",
        "map_identity_duplicate": "此 Google 地点已由其他目录项目使用",
        "map_identity_in_progress": "正在确认相同地图身份，请稍候",
        "map_identity_location_mismatch": "这个地图地点与当前行程地点不符，请确认分店和地址",
        "map_identity_queue_unavailable": "暂时无法安排匹配任务，请稍后重试",
        "map_identity_snapshot_expired": "地点比较已过期，请重新获取候选",
        "map_identity_unavailable": "暂时无法确认这个地图地点，请稍后重试",
    },
    "en": {
        "catalog_place_not_found": "This catalog place could not be found",
        "google_maps_usage_guard": "Google place matching reached its usage limit; try again later",
        "idempotency_key_conflict": "The same operation key cannot be used for different places",
        "invalid_place_provider": "NAVER place search only supports places in Korea",
        "itinerary_item_not_found": "This itinerary item could not be found",
        "korean_place_required": "Dual map matching currently supports Korean places only",
        "map_identity_batch_expired": "This matching batch expired; create a new batch",
        "map_identity_batch_in_progress": "This matching batch is being created; please wait",
        "map_identity_batch_not_found": "This matching batch could not be found",
        "map_identity_changed": (
            "The place or candidate changed; reload the candidates and confirm again"
        ),
        "map_identity_duplicate": "Another catalog item already uses this Google place",
        "map_identity_in_progress": "This map identity is being confirmed; please wait",
        "map_identity_location_mismatch": (
            "This map place differs from the itinerary stop; check the branch and address"
        ),
        "map_identity_queue_unavailable": "The matching job could not be queued; try again later",
        "map_identity_snapshot_expired": "This place comparison expired; reload the candidates",
        "map_identity_unavailable": "This map place could not be confirmed; try again later",
    },
    "ja": {
        "catalog_place_not_found": "このカタログの場所が見つかりません",
        "google_maps_usage_guard": (
            "Google の場所照合が利用上限に達しました。後でもう一度お試しください"
        ),
        "idempotency_key_conflict": "同じ操作キーを異なる場所に使用できません",
        "invalid_place_provider": "NAVER の場所検索は韓国内の場所のみ対応しています",
        "itinerary_item_not_found": "この旅程項目が見つかりません",
        "korean_place_required": "2つの地図の照合は現在、韓国の場所のみ対応しています",
        "map_identity_batch_expired": "照合バッチの有効期限が切れました。新しく作成してください",
        "map_identity_batch_in_progress": "照合バッチを作成しています。お待ちください",
        "map_identity_batch_not_found": "この照合バッチが見つかりません",
        "map_identity_changed": "場所または候補が更新されました。候補を再取得して確認してください",
        "map_identity_duplicate": "この Google の場所は別のカタログ項目で使用されています",
        "map_identity_in_progress": "この地図上の場所を確認しています。お待ちください",
        "map_identity_location_mismatch": (
            "地図上の場所が旅程の目的地と一致しません。支店と住所を確認してください"
        ),
        "map_identity_queue_unavailable": "照合処理を開始できません。後でもう一度お試しください",
        "map_identity_snapshot_expired": (
            "場所の比較の有効期限が切れました。候補を再取得してください"
        ),
        "map_identity_unavailable": "地図上の場所を確認できません。後でもう一度お試しください",
    },
    "ko": {
        "catalog_place_not_found": "이 목록의 장소를 찾을 수 없습니다",
        "google_maps_usage_guard": (
            "Google 장소 대조 사용 한도에 도달했습니다. 나중에 다시 시도해 주세요"
        ),
        "idempotency_key_conflict": "같은 작업 키를 서로 다른 장소에 사용할 수 없습니다",
        "invalid_place_provider": "NAVER 장소 검색은 한국 내 장소만 지원합니다",
        "itinerary_item_not_found": "이 일정 항목을 찾을 수 없습니다",
        "korean_place_required": "두 지도 간 장소 대조는 현재 한국 장소만 지원합니다",
        "map_identity_batch_expired": "장소 대조 작업이 만료되었습니다. 새 작업을 만들어 주세요",
        "map_identity_batch_in_progress": "장소 대조 작업을 만들고 있습니다. 잠시 기다려 주세요",
        "map_identity_batch_not_found": "이 장소 대조 작업을 찾을 수 없습니다",
        "map_identity_changed": "장소 또는 후보가 변경되었습니다. 후보를 다시 불러와 확인해 주세요",
        "map_identity_duplicate": "다른 목록 항목에서 이미 이 Google 장소를 사용하고 있습니다",
        "map_identity_in_progress": "이 지도 장소를 확인하고 있습니다. 잠시 기다려 주세요",
        "map_identity_location_mismatch": (
            "지도 장소가 일정의 장소와 다릅니다. 지점과 주소를 확인해 주세요"
        ),
        "map_identity_queue_unavailable": (
            "장소 대조 작업을 시작할 수 없습니다. 나중에 다시 시도해 주세요"
        ),
        "map_identity_snapshot_expired": "장소 비교가 만료되었습니다. 후보를 다시 불러와 주세요",
        "map_identity_unavailable": "이 지도 장소를 확인할 수 없습니다. 나중에 다시 시도해 주세요",
    },
}
for _map_identity_locale, _map_identity_errors in _MAP_IDENTITY_ERRORS.items():
    ERROR_DETAILS[_map_identity_locale].update(_map_identity_errors)


_RESERVATION_PLATFORM_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "reservation_platform_version_conflict": (
            "Another administrator changed this platform. "
            "Reload its saved state, review the changes, then save again."
        ),
        "reservation_platform_url_conflict": (
            "This exact platform page belongs to another merchant."
        ),
        "invalid_reservation_platform_status": "Choose a supported reservation review status.",
    },
    "ja": {
        "reservation_platform_version_conflict": (
            "別の管理者がこのプラットフォームを変更しました。"
            "保存済みの状態を再読み込みし、変更を確認してから再度保存してください。"
        ),
        "reservation_platform_url_conflict": (
            "このプラットフォームの店舗ページは別の店舗に登録されています。"
        ),
        "invalid_reservation_platform_status": (
            "有効な予約プラットフォームの確認状態を選択してください。"
        ),
    },
    "ko": {
        "reservation_platform_version_conflict": (
            "다른 관리자가 이 플랫폼을 변경했습니다. "
            "저장된 상태를 다시 불러와 변경 사항을 확인한 뒤 다시 저장해 주세요."
        ),
        "reservation_platform_url_conflict": (
            "이 플랫폼의 매장 페이지는 다른 매장에 등록되어 있습니다."
        ),
        "invalid_reservation_platform_status": "지원되는 예약 플랫폼 검토 상태를 선택해 주세요.",
    },
    "zh-TW": {
        "reservation_platform_version_conflict": (
            "另一位管理員已修改此平台。請重新載入已儲存狀態，確認差異後再儲存。"
        ),
        "reservation_platform_url_conflict": "這個精準平台頁已經對應到另一間店家。",
        "invalid_reservation_platform_status": "請選擇有效的訂位平台查核狀態。",
    },
    "zh-CN": {
        "reservation_platform_version_conflict": (
            "另一位管理员已修改此平台。请重新加载已保存状态，确认差异后再保存。"
        ),
        "reservation_platform_url_conflict": "这个精确平台页已经对应到另一家店。",
        "invalid_reservation_platform_status": "请选择有效的订位平台核查状态。",
    },
}
for _reservation_locale, _reservation_errors in _RESERVATION_PLATFORM_ERRORS.items():
    ERROR_DETAILS[_reservation_locale].update(_reservation_errors)


_NEWS_AUTOMATION_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "news_article_already_published": "This news article already has a published version",
        "news_asset_not_found": "This news image is unavailable or has not been published",
        "news_asset_storage_unavailable": "News image storage is temporarily unavailable",
        "news_candidate_not_found": "This news candidate could not be found",
        "news_candidate_not_approvable": (
            "This candidate has no verified Traditional Chinese draft to confirm"
        ),
        "news_candidate_not_publishable": "This candidate is not ready for publication",
        "news_candidate_not_published": "Only a published candidate can report this incident",
        "news_candidate_not_duplicate_uncertain": (
            "This candidate is not waiting for a duplicate decision"
        ),
        "news_candidate_not_refreshable": (
            "This candidate is not waiting for its changed sources to be re-checked"
        ),
        "news_evidence_refresh_failed": "The current source pages could not be read",
        "news_candidate_not_retryable": "This candidate cannot be run again in its current state",
        "news_candidate_not_reopenable": (
            "This candidate was not closed by the AI review, so it cannot be taken back"
        ),
        "news_candidate_not_reviewable": "This candidate cannot be rejected in its current state",
        "news_draft_unavailable": "This candidate does not have a complete editable draft",
        "news_evidence_changed": "The source material changed; verify the article again",
        "news_evidence_insufficient": (
            "Publication requires two evidence sources, including one first-party source"
        ),
        "news_gate_not_met": "This category has not met the automatic-publication gate",
        "news_hard_checks_failed": "The required format or editorial checks did not pass",
        "news_locale_bundle_incomplete": "All five language versions must be complete",
        "news_locale_review_required": "All five language versions must pass locale review",
        "news_mode_shadow": "Automatic publication cannot be enabled in shadow mode",
        "news_scanner_disabled": "The global news scanner is disabled",
        "news_slug_conflict": "This news page address is already in use",
        "news_source_detail_unreadable": "The source list is readable, but its article page is not",
        "news_source_disabled": "This source is disabled; validate it before scanning",
        "news_source_exists": "This news source already exists",
        "news_source_in_use": "This source has candidate history and can only be disabled",
        "news_source_not_found": "This news source could not be found",
        "news_source_role_invalid": "A first-party source must have the evidence role",
        "news_source_unreadable": "The source is reachable, but no news items can be read",
        "news_source_validation_failed": "The source failed its safety or readability check",
        "news_topic_unavailable": "The required news topic is not available",
        "news_verification_required": "Verify this article before publishing it",
        "news_verification_stale": "The Traditional Chinese draft changed; verify it again",
        "news_event_date_invalid": (
            "The article date or date in the page address does not meet the candidate and "
            "source date rules"
        ),
        "news_ingestion_actor_required": (
            "An active account with content management permission is required"
        ),
        "news_ingestion_busy": "The candidate is published, not on hold, or has unfinished work",
        "news_ingestion_candidate_mismatch": "The draft bundle is for a different news candidate",
        "news_ingestion_digest_invalid": "The draft bundle or review file hash is invalid",
        "news_ingestion_guide_exists": (
            "This candidate already has an article; use the existing draft editor"
        ),
        "news_ingestion_manifest_invalid": (
            "The draft ingestion manifest does not match the required format"
        ),
        "news_ingestion_operation_used": (
            "This operation already has a save record; check it instead of retrying"
        ),
        "news_ingestion_policy_failed": "The draft bundle failed the required editorial checks",
        "news_ingestion_review_mismatch": (
            "The review record is invalid or does not match this operation, all five drafts and "
            "stored evidence"
        ),
        "news_ingestion_slug_invalid": "The article page address is invalid or reserved",
        "news_ingestion_snapshot_expired": (
            "The ingestion snapshot expired or has an invalid capture time"
        ),
        "news_ingestion_source_busy": "The source is missing or locked for scanning",
        "news_ingestion_source_mismatch": (
            "The drafts' source references do not match the stored evidence"
        ),
        "news_ingestion_state_changed": (
            "The candidate, source or complete history no longer matches the snapshot"
        ),
        "news_navigation_actor_required": (
            "An active account with content management permission is required."
        ),
        "news_navigation_busy": (
            "Repair requires a held, unpublished candidate with five saved drafts, an available s"
            "ource and no unfinished work."
        ),
        "news_navigation_claim_source": (
            "The original claim record still cites this navigation page, so its evidence cannot b"
            "e removed."
        ),
        "news_navigation_manifest_invalid": (
            "The repair manifest or independent review has an invalid format, operation ID or rev"
            "iew time."
        ),
        "news_navigation_not_listing": (
            "Only independently verified navigation listings from the same source website can be "
            "repaired."
        ),
        "news_navigation_operation_used": (
            "This candidate already has a repair record. Check its receipt instead of repeating t"
            "he operation."
        ),
        "news_navigation_receipt_mismatch": "The retained sources or repair receipt have changed",
        "news_navigation_receipt_missing": "No valid manual navigation repair receipt was found",
        "news_navigation_refresh_busy": (
            "The source repair still has editing or processing work in progress"
        ),
        "news_navigation_refresh_unavailable": (
            "The source repair cannot be confirmed as complete right now"
        ),
        "news_navigation_review_mismatch": (
            "The independent review is invalid or does not match the stored evidence, claims, fiv"
            "e drafts and dated, readable navigation pages."
        ),
        "news_navigation_selection_invalid": (
            "Choose unique, valid evidence IDs and retain the original report and actual evidence"
            "."
        ),
        "news_navigation_snapshot_expired": (
            "The repair snapshot has expired or has an invalid capture time. Read a fresh snapsho"
            "t before repairing."
        ),
        "news_navigation_state_changed": (
            "The candidate, sources, drafts or complete history no longer match the repair snapsh"
            "ot."
        ),
        "news_navigation_still_cited": (
            "The saved drafts still cite this navigation page. Correct those references in the dr"
            "aft editor first."
        ),
    },
    "ja": {
        "news_article_already_published": "このニュース記事には公開済みの版があります",
        "news_asset_not_found": "このニュース画像は利用できないか、まだ公開されていません",
        "news_asset_storage_unavailable": "ニュース画像の保存先を一時的に利用できません",
        "news_candidate_not_found": "このニュース候補が見つかりません",
        "news_candidate_not_approvable": (
            "この候補には確認できる検証済みの繁体字中国語原稿がありません"
        ),
        "news_candidate_not_publishable": "この候補はまだ公開できません",
        "news_candidate_not_published": "公開後の重大エラーは公開済み候補でのみ報告できます",
        "news_candidate_not_duplicate_uncertain": "この候補は重複判定待ちではありません",
        "news_candidate_not_refreshable": "この候補は情報源の再確認待ちではありません",
        "news_evidence_refresh_failed": "最新の情報源ページを読み込めませんでした",
        "news_candidate_not_retryable": "現在の状態ではこの候補を再実行できません",
        "news_candidate_not_reopenable": (
            "この候補は AI レビューが終了させたものではないため、取り戻せません"
        ),
        "news_candidate_not_reviewable": "現在の状態ではこの候補を却下できません",
        "news_draft_unavailable": "この候補には編集可能な完全原稿がありません",
        "news_evidence_changed": "情報源の内容が変わりました。記事を再検証してください",
        "news_evidence_insufficient": "公開には一次情報を含む2件の証拠情報源が必要です",
        "news_gate_not_met": "この分類は自動公開の基準を満たしていません",
        "news_hard_checks_failed": "必須の形式または編集チェックに合格していません",
        "news_locale_bundle_incomplete": "5言語すべての版を完成させてください",
        "news_locale_review_required": "5言語すべてで言語レビューに合格する必要があります",
        "news_mode_shadow": "シャドーモードでは自動公開を有効にできません",
        "news_scanner_disabled": "ニューススキャナーの全体設定が無効です",
        "news_slug_conflict": "このニュースページのアドレスは既に使用されています",
        "news_source_detail_unreadable": "情報源一覧は読めますが、記事本文を取得できません",
        "news_source_disabled": "この情報源は無効です。スキャン前に検証してください",
        "news_source_exists": "このニュース情報源は既に登録されています",
        "news_source_in_use": "候補履歴があるため、この情報源は無効化のみ可能です",
        "news_source_not_found": "このニュース情報源が見つかりません",
        "news_source_role_invalid": "一次情報には evidence の役割が必要です",
        "news_source_unreadable": "接続できましたが、ニュース項目を読み取れません",
        "news_source_validation_failed": "情報源の安全性または可読性チェックに失敗しました",
        "news_topic_unavailable": "必要なニューストピックを利用できません",
        "news_verification_required": "公開前にこの記事を検証してください",
        "news_verification_stale": "繁体字中国語の原稿が変更されました。再検証してください",
        "news_event_date_invalid": (
            "記事の日付またはページアドレス内の日付が、"
            "候補と情報源の日付の条件を満たしていません"
        ),
        "news_ingestion_actor_required": "コンテンツ管理権限を持つ有効なアカウントが必要です",
        "news_ingestion_busy": "候補が公開済み、保留中ではない、または未完了の処理があります",
        "news_ingestion_candidate_mismatch": "この原稿一式は別のニュース候補のものです",
        "news_ingestion_digest_invalid": "原稿一式または審査ファイルのハッシュ値が無効です",
        "news_ingestion_guide_exists": (
            "この候補には既に記事があります。既存の原稿編集画面を使ってください"
        ),
        "news_ingestion_manifest_invalid": "原稿の取り込みマニフェストが必要な形式と一致しません",
        "news_ingestion_operation_used": (
            "この操作には既に保存記録があります。再実行せずにその記録を確認してください"
        ),
        "news_ingestion_policy_failed": "原稿一式が必須の編集チェックに合格していません",
        "news_ingestion_review_mismatch": (
            "審査記録が無効か、この操作、5言語の原稿または保存済みの根拠と一致しません"
        ),
        "news_ingestion_slug_invalid": "記事のページアドレスが無効か、予約済みです",
        "news_ingestion_snapshot_expired": (
            "取り込み用のスナップショットが期限切れか、取得時刻が無効です"
        ),
        "news_ingestion_source_busy": "情報源が存在しないか、スキャン用にロックされています",
        "news_ingestion_source_mismatch": "原稿の出典情報が保存済みの根拠と一致しません",
        "news_ingestion_state_changed": (
            "候補、情報源または履歴全体がスナップショットと一致しなくなりました"
        ),
        "news_navigation_actor_required": "コンテンツ管理権限を持つ有効なアカウントが必要です。",
        "news_navigation_busy": (
            "修正するには、候補が保留中かつ未公開で、5言語の原稿と利用可能な情報源がそろい、未完"
            "了の処理がないことが必要です。"
        ),
        "news_navigation_claim_source": (
            "元の主張記録がこのナビゲーションページを引用しています。その根拠情報は削除できません"
            "。"
        ),
        "news_navigation_manifest_invalid": (
            "修正用のマニフェストまたは独立審査の形式、操作番号、審査日時が要件に一致しません。"
        ),
        "news_navigation_not_listing": (
            "修正できるのは、同じ情報源サイトのナビゲーション用一覧ページであると独立審査で確認さ"
            "れたものだけです。"
        ),
        "news_navigation_operation_used": (
            "この候補にはすでに修正記録があります。操作を繰り返さず、元の処理記録を確認してくださ"
            "い。"
        ),
        "news_navigation_receipt_mismatch": "保持した情報源または修正の処理記録が変更されました。",
        "news_navigation_receipt_missing": "有効な手動のナビゲーション修正記録が見つかりません。",
        "news_navigation_refresh_busy": "情報源の修正で編集または処理が続いています。",
        "news_navigation_refresh_unavailable": "情報源の修正が完了したことを確認できません。",
        "news_navigation_review_mismatch": (
            "独立審査が無効か、保存済みの根拠情報・主張記録・5言語の原稿・読み取り日時が確認でき"
            "るナビゲーションページの全文と一致しません。"
        ),
        "news_navigation_selection_invalid": (
            "重複のない有効な根拠情報のIDを指定し、元の報道記事と実際の根拠情報を残してください。"
        ),
        "news_navigation_snapshot_expired": (
            "修正用のスナップショットが期限切れか、取得日時が無効です。修正前に新しいスナップショ"
            "ットを取得してください。"
        ),
        "news_navigation_state_changed": (
            "候補、情報源、原稿、または履歴全体が修正用のスナップショットと一致しません。"
        ),
        "news_navigation_still_cited": (
            "保存済みの原稿がこのナビゲーションページを引用しています。先に原稿エディターで参照を"
            "修正してください。"
        ),
    },
    "ko": {
        "news_article_already_published": "이 뉴스 기사에는 이미 게시된 버전이 있습니다",
        "news_asset_not_found": "이 뉴스 이미지를 사용할 수 없거나 아직 게시되지 않았습니다",
        "news_asset_storage_unavailable": "뉴스 이미지 저장소를 일시적으로 사용할 수 없습니다",
        "news_candidate_not_found": "이 뉴스 후보를 찾을 수 없습니다",
        "news_candidate_not_approvable": "이 후보에는 확인할 검증된 번체 중국어 초안이 없습니다",
        "news_candidate_not_publishable": "이 후보는 아직 게시할 수 없습니다",
        "news_candidate_not_published": "게시 후 중대 오류는 게시된 후보에서만 신고할 수 있습니다",
        "news_candidate_not_duplicate_uncertain": "이 후보는 중복 판정을 기다리고 있지 않습니다",
        "news_candidate_not_refreshable": "이 후보는 출처 재확인을 기다리고 있지 않습니다",
        "news_evidence_refresh_failed": "최신 출처 페이지를 읽을 수 없습니다",
        "news_candidate_not_retryable": "현재 상태에서는 이 후보를 다시 실행할 수 없습니다",
        "news_candidate_not_reopenable": (
            "이 후보는 AI 검토가 종료한 것이 아니어서 되돌릴 수 없습니다"
        ),
        "news_candidate_not_reviewable": "현재 상태에서는 이 후보를 거절할 수 없습니다",
        "news_draft_unavailable": "이 후보에는 편집 가능한 전체 초안이 없습니다",
        "news_evidence_changed": "출처 내용이 변경되었습니다. 기사를 다시 검증해 주세요",
        "news_evidence_insufficient": "게시하려면 1차 출처를 포함한 근거 출처 2개가 필요합니다",
        "news_gate_not_met": "이 분류는 자동 게시 기준을 충족하지 못했습니다",
        "news_hard_checks_failed": "필수 형식 또는 편집 검사를 통과하지 못했습니다",
        "news_locale_bundle_incomplete": "5개 언어 버전을 모두 완성해야 합니다",
        "news_locale_review_required": "5개 언어 버전이 모두 언어 검토를 통과해야 합니다",
        "news_mode_shadow": "섀도 모드에서는 자동 게시를 활성화할 수 없습니다",
        "news_scanner_disabled": "전체 뉴스 스캐너가 비활성화되어 있습니다",
        "news_slug_conflict": "이 뉴스 페이지 주소는 이미 사용 중입니다",
        "news_source_detail_unreadable": (
            "출처 목록은 읽을 수 있지만 기사 본문을 가져올 수 없습니다"
        ),
        "news_source_disabled": "이 출처는 비활성 상태입니다. 스캔 전에 검증해 주세요",
        "news_source_exists": "이 뉴스 출처는 이미 등록되어 있습니다",
        "news_source_in_use": "후보 기록이 있어 이 출처는 비활성화만 할 수 있습니다",
        "news_source_not_found": "이 뉴스 출처를 찾을 수 없습니다",
        "news_source_role_invalid": "1차 출처는 evidence 역할이어야 합니다",
        "news_source_unreadable": "출처에 연결했지만 뉴스 항목을 읽을 수 없습니다",
        "news_source_validation_failed": "출처의 안전성 또는 가독성 검사를 통과하지 못했습니다",
        "news_topic_unavailable": "필요한 뉴스 주제를 사용할 수 없습니다",
        "news_verification_required": "게시하기 전에 이 기사를 검증해 주세요",
        "news_verification_stale": "번체 중국어 초안이 변경되었습니다. 다시 검증해 주세요",
        "news_event_date_invalid": (
            "기사 날짜 또는 페이지 주소의 날짜가 후보 및 출처의 날짜 규칙에 맞지 않습니다"
        ),
        "news_ingestion_actor_required": "콘텐츠 관리 권한이 있는 활성 계정이 필요합니다",
        "news_ingestion_busy": (
            "후보가 이미 게시되었거나 보류 상태가 아니거나 아직 끝나지 않은 작업이 있습니다"
        ),
        "news_ingestion_candidate_mismatch": "이 초안 묶음은 다른 뉴스 후보의 것입니다",
        "news_ingestion_digest_invalid": "초안 묶음 또는 검토 파일의 해시가 유효하지 않습니다",
        "news_ingestion_guide_exists": (
            "이 후보에는 이미 기사가 있습니다. 기존 초안 편집기를 사용하세요"
        ),
        "news_ingestion_manifest_invalid": "초안 가져오기 명세가 필요한 형식과 일치하지 않습니다",
        "news_ingestion_operation_used": (
            "이 작업에는 이미 저장 기록이 있습니다. 재시도하지 말고 해당 기록을 확인하세요"
        ),
        "news_ingestion_policy_failed": "초안 묶음이 필수 편집 검사를 통과하지 못했습니다",
        "news_ingestion_review_mismatch": (
            "검토 기록이 유효하지 않거나 이 작업, 5개 언어 초안 또는 저장된 근거와 일치하지 "
            "않습니다"
        ),
        "news_ingestion_slug_invalid": "기사 페이지 주소가 유효하지 않거나 예약되어 있습니다",
        "news_ingestion_snapshot_expired": (
            "가져오기 스냅샷이 만료되었거나 캡처 시간이 유효하지 않습니다"
        ),
        "news_ingestion_source_busy": "출처가 없거나 스캔 잠금이 설정되어 있습니다",
        "news_ingestion_source_mismatch": "초안의 출처 정보가 저장된 근거와 일치하지 않습니다",
        "news_ingestion_state_changed": (
            "후보, 출처 또는 전체 이력이 더 이상 스냅샷과 일치하지 않습니다"
        ),
        "news_navigation_actor_required": "콘텐츠 관리 권한이 있는 활성 계정이 필요합니다.",
        "news_navigation_busy": (
            "수정하려면 보류 중인 미게시 후보에 5개 언어의 저장된 초안과 사용 가능한 출처가 있어"
            "야 하며, 미완료 작업이 없어야 합니다."
        ),
        "news_navigation_claim_source": (
            "원래 주장 기록이 아직 이 탐색 페이지를 인용하고 있어 해당 근거를 삭제할 수 없습니다."
        ),
        "news_navigation_manifest_invalid": (
            "수정 명세 또는 독립 검토의 형식, 작업 ID나 검토 시각이 요구 조건에 맞지 않습니다."
        ),
        "news_navigation_not_listing": (
            "동일한 출처 사이트의 탐색용 목록 페이지로 독립 검토에서 확인된 항목만 수정할 수 있습"
            "니다."
        ),
        "news_navigation_operation_used": (
            "이 후보에는 이미 수정 기록이 있습니다. 작업을 반복하지 말고 원래 처리 기록을 확인해 "
            "주세요."
        ),
        "news_navigation_receipt_mismatch": "유지한 출처 또는 수정 처리 기록이 변경되었습니다.",
        "news_navigation_receipt_missing": "유효한 수동 탐색 페이지 수정 기록을 찾을 수 없습니다.",
        "news_navigation_refresh_busy": "출처 수정에 대한 편집 또는 처리가 아직 진행 중입니다.",
        "news_navigation_refresh_unavailable": "출처 수정이 완료되었는지 확인할 수 없습니다.",
        "news_navigation_review_mismatch": (
            "독립 검토가 유효하지 않거나 저장된 근거, 주장 기록, 5개 언어의 초안 또는 조회 시각이"
            " 확인된 탐색 페이지의 전체 내용과 일치하지 않습니다."
        ),
        "news_navigation_selection_invalid": (
            "중복되지 않는 유효한 근거 ID를 지정하고 원래 보도 기사와 실제 근거를 남겨 주세요."
        ),
        "news_navigation_snapshot_expired": (
            "수정 스냅샷이 만료되었거나 캡처 시각이 유효하지 않습니다. 수정 전에 새 스냅샷을 조회"
            "해 주세요."
        ),
        "news_navigation_state_changed": (
            "후보, 출처, 초안 또는 전체 이력이 수정 스냅샷과 더 이상 일치하지 않습니다."
        ),
        "news_navigation_still_cited": (
            "저장된 초안이 아직 이 탐색 페이지를 인용하고 있습니다. 먼저 초안 편집기에서 해당 참"
            "조를 수정해 주세요."
        ),
    },
    "zh-TW": {
        "news_article_already_published": "這篇新聞已有公開版本",
        "news_asset_not_found": "找不到新聞圖片，或圖片尚未發布",
        "news_asset_storage_unavailable": "新聞圖片儲存暫時無法使用",
        "news_candidate_not_found": "找不到新聞候選",
        "news_candidate_not_approvable": "這個候選沒有可以確認的已查核繁中草稿",
        "news_candidate_not_publishable": "這個候選目前不能發布",
        "news_candidate_not_published": "只有已發布候選可回報重大錯誤",
        "news_candidate_not_duplicate_uncertain": "這個候選沒有在等待重複判定",
        "news_candidate_not_refreshable": "這個候選不是在等來源更新後重新查核",
        "news_evidence_refresh_failed": "無法讀取最新的來源頁",
        "news_candidate_not_retryable": "這個候選目前不能重新執行",
        "news_candidate_not_reopenable": "這個候選不是 AI 結案的，不能拿回來",
        "news_candidate_not_reviewable": "這個候選目前不能退件",
        "news_draft_unavailable": "候選沒有完整的可編輯草稿",
        "news_evidence_changed": "來源內容已變更，請重新查核",
        "news_evidence_insufficient": "發布需要兩個證據來源及一個第一方來源",
        "news_gate_not_met": "這個分類尚未達到自動發布門檻",
        "news_hard_checks_failed": "硬性格式或編輯政策檢查未通過",
        "news_locale_bundle_incomplete": "五個語言版本必須完整",
        "news_locale_review_required": "五個語言都必須通過語系檢查",
        "news_mode_shadow": "影子模式不能開啟自動發布",
        "news_scanner_disabled": "全域新聞掃描尚未啟用",
        "news_slug_conflict": "這個新聞網址代稱已被使用",
        "news_source_detail_unreadable": "來源清單可讀，但無法擷取新聞內頁內容",
        "news_source_disabled": "來源尚未啟用，請先驗證再掃描",
        "news_source_exists": "這個新聞來源已存在",
        "news_source_in_use": "來源已有候選紀錄，只能停用",
        "news_source_not_found": "找不到新聞來源",
        "news_source_role_invalid": "第一方來源必須設定為 evidence",
        "news_source_unreadable": "來源可以連線，但無法讀出新聞項目",
        "news_source_validation_failed": "來源未通過安全或內容可讀性檢查",
        "news_topic_unavailable": "新聞主題尚未建立",
        "news_verification_required": "請先查核文章再發布",
        "news_verification_stale": "繁中草稿已修改，請重新查核",
        "news_event_date_invalid": "文章日期或網址中的日期不符合候選與來源的日期規則",
        "news_ingestion_actor_required": "需要具有內容管理權限的有效帳號",
        "news_ingestion_busy": "候選已發布、不在待處理狀態，或仍有未完成的工作",
        "news_ingestion_candidate_mismatch": "草稿內容包屬於另一個新聞候選",
        "news_ingestion_digest_invalid": "草稿內容包或審查檔案的雜湊不符",
        "news_ingestion_guide_exists": "此候選已有文章，請使用既有草稿編輯流程",
        "news_ingestion_manifest_invalid": "草稿匯入清單不符合所需格式",
        "news_ingestion_operation_used": "此操作已有保存紀錄，請查看原紀錄，不要重複執行",
        "news_ingestion_policy_failed": "草稿內容包未通過必要的編輯政策檢查",
        "news_ingestion_review_mismatch": "審查紀錄無效，或未對應此操作、五語草稿及保存的來源證據",
        "news_ingestion_slug_invalid": "文章網址代稱格式不符，或已被保留",
        "news_ingestion_snapshot_expired": "匯入快照已過期，或擷取時間不符",
        "news_ingestion_source_busy": "來源不存在，或仍有掃描鎖定",
        "news_ingestion_source_mismatch": "草稿的來源引用與保存的證據不符",
        "news_ingestion_state_changed": "候選、來源或完整歷史已與快照不同",
        "news_navigation_actor_required": "需要具有內容管理權限的有效帳號。",
        "news_navigation_busy": (
            "修補前候選須處於待審且未發布狀態、具備已保存的五語草稿與可用來源，且沒有未完成的工作"
            "。"
        ),
        "news_navigation_claim_source": "原始主張紀錄仍引用此導覽頁，不能移除這筆證據。",
        "news_navigation_manifest_invalid": (
            "修補清單或獨立審查的格式、操作編號或審查時間不符合要求。"
        ),
        "news_navigation_not_listing": "只能修補經獨立審查確認的同一來源網站導覽頁。",
        "news_navigation_operation_used": "此候選已有修補紀錄，請查看原處理紀錄，不要重複執行。",
        "news_navigation_receipt_mismatch": "保留來源或修補收據已變更。",
        "news_navigation_receipt_missing": "找不到有效的人工導覽修補紀錄。",
        "news_navigation_refresh_busy": "來源修補仍有編輯或處理中的工作。",
        "news_navigation_refresh_unavailable": "目前無法確認來源修補是否完成。",
        "news_navigation_review_mismatch": (
            "獨立審查無效，或未對應完整證據、主張紀錄、五語草稿，以及附有讀取時間的可讀導覽頁全文"
            "。"
        ),
        "news_navigation_selection_invalid": (
            "請指定不重複的有效證據編號，並保留原始報導及實際證據。"
        ),
        "news_navigation_snapshot_expired": (
            "修補快照已過期，或擷取時間不符；修補前請重新讀取快照。"
        ),
        "news_navigation_state_changed": "候選、來源、草稿或完整歷史已與修補快照不符。",
        "news_navigation_still_cited": (
            "已保存的草稿仍引用此導覽頁，請先透過草稿編輯器修正這些引用。"
        ),
    },
    "zh-CN": {
        "news_article_already_published": "这篇新闻已有公开版本",
        "news_asset_not_found": "找不到新闻图片，或图片尚未发布",
        "news_asset_storage_unavailable": "新闻图片存储暂时无法使用",
        "news_candidate_not_found": "找不到新闻候选",
        "news_candidate_not_approvable": "这个候选没有可以确认的已核查繁中草稿",
        "news_candidate_not_publishable": "这个候选目前不能发布",
        "news_candidate_not_published": "只有已发布候选可报告重大错误",
        "news_candidate_not_duplicate_uncertain": "这个候选没有在等待重复判定",
        "news_candidate_not_refreshable": "这个候选不是在等来源更新后重新核查",
        "news_evidence_refresh_failed": "无法读取最新的来源页",
        "news_candidate_not_retryable": "这个候选目前不能重新运行",
        "news_candidate_not_reopenable": "这个候选不是 AI 结案的，不能拿回来",
        "news_candidate_not_reviewable": "这个候选目前不能退回",
        "news_draft_unavailable": "候选没有完整的可编辑草稿",
        "news_evidence_changed": "来源内容已变更，请重新核查",
        "news_evidence_insufficient": "发布需要两个证据来源及一个第一方来源",
        "news_gate_not_met": "这个分类尚未达到自动发布门槛",
        "news_hard_checks_failed": "硬性格式或编辑政策检查未通过",
        "news_locale_bundle_incomplete": "五个语言版本必须完整",
        "news_locale_review_required": "五个语言都必须通过语言检查",
        "news_mode_shadow": "影子模式不能开启自动发布",
        "news_scanner_disabled": "全局新闻扫描尚未启用",
        "news_slug_conflict": "这个新闻页面地址已被使用",
        "news_source_detail_unreadable": "来源列表可读，但无法提取新闻内页内容",
        "news_source_disabled": "来源尚未启用，请先验证再扫描",
        "news_source_exists": "这个新闻来源已存在",
        "news_source_in_use": "来源已有候选记录，只能停用",
        "news_source_not_found": "找不到新闻来源",
        "news_source_role_invalid": "第一方来源必须设置为 evidence",
        "news_source_unreadable": "来源可以连接，但无法读取新闻项目",
        "news_source_validation_failed": "来源未通过安全或内容可读性检查",
        "news_topic_unavailable": "新闻主题尚未建立",
        "news_verification_required": "请先核查文章再发布",
        "news_verification_stale": "繁体中文草稿已修改，请重新核查",
        "news_event_date_invalid": "文章日期或网址中的日期不符合候选与来源的日期规则",
        "news_ingestion_actor_required": "需要具有内容管理权限的有效账号",
        "news_ingestion_busy": "候选已发布、不在待处理状态，或仍有未完成的工作",
        "news_ingestion_candidate_mismatch": "草稿内容包属于另一个新闻候选",
        "news_ingestion_digest_invalid": "草稿内容包或审查文件的哈希不符",
        "news_ingestion_guide_exists": "此候选已有文章，请使用现有草稿编辑流程",
        "news_ingestion_manifest_invalid": "草稿导入清单不符合所需格式",
        "news_ingestion_operation_used": "此操作已有保存记录，请查看原记录，不要重复执行",
        "news_ingestion_policy_failed": "草稿内容包未通过必要的编辑政策检查",
        "news_ingestion_review_mismatch": "审查记录无效，或未对应此操作、五语草稿及保存的来源证据",
        "news_ingestion_slug_invalid": "文章页面地址格式不符，或已被保留",
        "news_ingestion_snapshot_expired": "导入快照已过期，或获取时间不符",
        "news_ingestion_source_busy": "来源不存在，或仍有扫描锁定",
        "news_ingestion_source_mismatch": "草稿的来源引用与保存的证据不符",
        "news_ingestion_state_changed": "候选、来源或完整历史已与快照不同",
        "news_navigation_actor_required": "需要具有内容管理权限的有效账号。",
        "news_navigation_busy": (
            "修补前候选须处于待审且未发布状态、具备已保存的五语草稿与可用来源，且没有未完成的工作"
            "。"
        ),
        "news_navigation_claim_source": "原始主张记录仍引用此导航页，不能移除这笔证据。",
        "news_navigation_manifest_invalid": (
            "修补清单或独立审查的格式、操作编号或审查时间不符合要求。"
        ),
        "news_navigation_not_listing": "仅可修补经独立审查确认的同一来源网站导航页。",
        "news_navigation_operation_used": "此候选已有修补记录，请查看原处理记录，不要重复执行。",
        "news_navigation_receipt_mismatch": "保留来源或修补收据已变更。",
        "news_navigation_receipt_missing": "找不到有效的人工导航修补记录。",
        "news_navigation_refresh_busy": "来源修补仍有编辑或处理中的工作。",
        "news_navigation_refresh_unavailable": "目前无法确认来源修补是否完成。",
        "news_navigation_review_mismatch": (
            "独立审查无效，或未对应完整证据、主张记录、五语草稿，以及附有读取时间的可读导航页全文"
            "。"
        ),
        "news_navigation_selection_invalid": (
            "请指定不重复的有效证据编号，并保留原始报道及实际证据。"
        ),
        "news_navigation_snapshot_expired": (
            "修补快照已过期，或获取时间无效；修补前请重新读取快照。"
        ),
        "news_navigation_state_changed": "候选、来源、草稿或完整历史已与修补快照不符。",
        "news_navigation_still_cited": (
            "已保存的草稿仍引用此导航页，请先通过草稿编辑器修正这些引用。"
        ),
    },
}
for _news_locale, _news_errors in _NEWS_AUTOMATION_ERRORS.items():
    ERROR_DETAILS[_news_locale].update(_news_errors)


_VIDEO_PLAN_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "video_plans_unavailable": (
            "The video planning catalog is missing or invalid. Check the deployed version."
        ),
    },
    "ja": {
        "video_plans_unavailable": (
            "動画企画カタログが見つからないか、検証に失敗しました。"
            "デプロイされたバージョンを確認してください"
        ),
    },
    "ko": {
        "video_plans_unavailable": (
            "영상 기획 카탈로그가 없거나 검증에 실패했습니다. 배포된 버전을 확인해 주세요"
        ),
    },
    "zh-CN": {
        "video_plans_unavailable": "视频企划数据包缺失或验证失败，请检查部署版本",
    },
}
for _video_plan_locale, _video_plan_errors in _VIDEO_PLAN_ERRORS.items():
    ERROR_DETAILS[_video_plan_locale].update(_video_plan_errors)


_VIDEO_POOL_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "video_pools_unavailable": (
            "The topic pool bundle is missing or invalid. Check the deployed version."
        ),
        "video_pool_theme_not_found": "This topic theme was not found.",
        "video_dramas_unavailable": (
            "The AI drama script bundle is missing or invalid. Check the deployed version."
        ),
        "video_drama_not_found": "This drama, episode or document was not found.",
    },
    "ja": {
        "video_pools_unavailable": (
            "題材プールのデータが見つからないか、検証に失敗しました。"
            "デプロイされたバージョンを確認してください"
        ),
        "video_pool_theme_not_found": "この企画テーマは見つかりません",
        "video_dramas_unavailable": (
            "AIドラマ台本のデータが見つからないか、検証に失敗しました。"
            "デプロイされたバージョンを確認してください"
        ),
        "video_drama_not_found": "このドラマ、エピソード、または文書は見つかりません",
    },
    "ko": {
        "video_pools_unavailable": (
            "주제 풀 데이터가 없거나 검증에 실패했습니다. 배포된 버전을 확인해 주세요"
        ),
        "video_pool_theme_not_found": "이 주제 기획을 찾을 수 없습니다",
        "video_dramas_unavailable": (
            "AI 드라마 대본 데이터가 없거나 검증에 실패했습니다. 배포된 버전을 확인해 주세요"
        ),
        "video_drama_not_found": "이 드라마, 회차 또는 문서를 찾을 수 없습니다",
    },
    "zh-CN": {
        "video_pools_unavailable": "题目池数据包缺失或验证失败，请检查部署版本",
        "video_pool_theme_not_found": "找不到这个题案",
        "video_dramas_unavailable": "剧本数据包缺失或验证失败，请检查部署版本",
        "video_drama_not_found": "找不到这部剧、这一集或这份文件",
    },
}
for _video_pool_locale, _video_pool_errors in _VIDEO_POOL_ERRORS.items():
    ERROR_DETAILS[_video_pool_locale].update(_video_pool_errors)

# The scripts tab of /admin/videos (app/video_scripts): the episode folders read from Drive.
_VIDEO_SCRIPT_ERRORS: dict[Locale, dict[str, str]] = {
    "en": {
        "video_script_not_found": (
            "This file is no longer on Google Drive; it may have been renamed or moved."
        ),
        "video_scripts_unavailable": (
            "The episode scripts cannot be read or saved right now. Read Google Drive again, "
            "or try again shortly."
        ),
    },
    "ja": {
        "video_script_not_found": (
            "このファイルは Google ドライブに見つかりません。名前の変更または移動の可能性があります"
        ),
        "video_scripts_unavailable": (
            "台本を読み込めないか保存できません。Google ドライブを再読み込みするか、"
            "しばらくしてからもう一度お試しください"
        ),
    },
    "ko": {
        "video_script_not_found": (
            "이 파일을 Google 드라이브에서 찾을 수 없습니다. 이름이 바뀌었거나 옮겨졌을 수 있습니다"
        ),
        "video_scripts_unavailable": (
            "대본을 읽거나 저장할 수 없습니다. Google 드라이브를 다시 읽거나 "
            "잠시 후 다시 시도하세요"
        ),
    },
    "zh-CN": {
        "video_script_not_found": "云端硬盘上找不到这份文件，可能已经改名或移走",
        "video_scripts_unavailable": "脚本暂时无法读取或保存，请重新读取云端硬盘或稍后再试",
    },
}
for _video_script_locale, _video_script_errors in _VIDEO_SCRIPT_ERRORS.items():
    ERROR_DETAILS[_video_script_locale].update(_video_script_errors)


def active_locale() -> Locale:
    """The locale of the request being served, or the site default outside a request."""

    return _request_locale.get()


def normalize_locale(value: str | None) -> Locale:
    if value in LOCALES:
        return value
    return DEFAULT_LOCALE


async def current_locale(
    x_travel_locale: Annotated[str | None, Header()] = None,
) -> Locale:
    return normalize_locale(x_travel_locale)


def provider_locale(provider: str, locale: Locale) -> str:
    return PROVIDER_LOCALES.get(provider, PROVIDER_LOCALES["google"])[locale]
