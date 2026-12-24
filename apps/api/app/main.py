import logging

from fastapi import FastAPI
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from sqlalchemy import text

from app.admin.dashboard_router import router as admin_dashboard_router
from app.admin.operations_router import router as admin_operations_router
from app.admin.router import router as admin_router
from app.admin.router import runtime_router
from app.admin.security_router import router as admin_security_router
from app.admin.user_router import router as admin_user_router
from app.admin_ai_accounts.router import colab_accounts_router
from app.admin_ai_accounts.router import colab_tool_router as colab_credentials_router
from app.admin_ai_accounts.router import router as ai_accounts_router
from app.ads.router import router as ads_router
from app.affiliates.router import router as affiliates_router
from app.ai.router import router as ai_router
from app.alerts.router import router as alerts_router
from app.analytics.discovery import router as discovery_metrics_router
from app.analytics.router import admin_router as admin_analytics_router
from app.analytics.router import router as analytics_router
from app.auth.router import router as auth_router
from app.catalog_review.router import router as catalog_review_router
from app.community.accounts import router as community_accounts_router
from app.community.admin import report_router as community_report_router
from app.community.admin import router as community_admin_router
from app.community.discovery import router as community_discovery_router
from app.community.messaging import router as community_messaging_router
from app.community.pet_planning import router as pet_planning_router
from app.community.pets import admin_router as pet_admin_router
from app.community.pets import router as pet_router
from app.community.router import router as community_router
from app.community.translation import router as community_translation_router
from app.config import get_settings
from app.crawlers.router import router as crawlers_router
from app.database_admin.router import router as database_admin_router
from app.db import engine
from app.deployments.router import router as deployments_router
from app.discovery.router import router as discovery_router
from app.drive_overview.admin_api import router as admin_drive_router
from app.flights.router import router as flight_status_router
from app.foods.admin_router import router as admin_foods_router
from app.foods.router import router as foods_router
from app.fx.router import router as fx_router
from app.guides.router import admin_router as admin_guides_router
from app.guides.router import public_router as guides_public_router
from app.holidays.router import router as holidays_router
from app.hotspots.admin_router import router as admin_hotspots_router
from app.hotspots.router import router as hotspots_router
from app.infra import get_redis
from app.line.router import router as line_router
from app.locations.map_identity_router import router as map_identity_router
from app.middleware import (
    PublicReadRateLimitMiddleware,
    RequestBodyLimitMiddleware,
    RequestContextMiddleware,
)
from app.news_automation.router import admin_router as admin_news_router
from app.news_automation.router import public_router as news_assets_router
from app.places.router import public_router as public_places_router
from app.places.router import router as places_router
from app.problems import AppError, app_error_handler, validation_error_handler
from app.providers.flight_router import router as flight_router
from app.providers.router import router as providers_router
from app.restaurants.admin_router import router as admin_restaurants_router
from app.restaurants.admin_sources_router import router as admin_restaurant_sources_router
from app.restaurants.router import router as restaurants_router
from app.restaurants.user_router import router as restaurant_user_router
from app.saved.router import router as saved_items_router
from app.schema import expected_schema_revision, schema_is_current
from app.search.router import router as search_router
from app.site_pages.router import admin_router as admin_site_pages_router
from app.site_pages.router import public_router as site_pages_public_router
from app.travel_services.admin import router as travel_services_admin_router
from app.travel_services.hotel_admin import router as hotel_admin_router
from app.travel_services.router import router as travel_services_router
from app.trips.export_router import router as trip_export_router
from app.trips.ingest_router import router as trip_places_router
from app.trips.intents import router as trip_intents_router
from app.trips.router import public_router as public_trips_router
from app.trips.router import router as trips_router
from app.trips.share_router import router as trip_share_router
from app.trips.stay_router import router as trip_stay_router
from app.ui_text.router import admin_router as admin_ui_text_router
from app.ui_text.router import runtime_router as ui_text_runtime_router
from app.usage.router import admin_router as admin_usage_router
from app.usage.router import router as usage_router
from app.video_ads.admin_api import admin_router as admin_video_ads_router
from app.video_ads.admin_api import tool_router as video_ads_tool_router
from app.video_automation.admin_api import admin_router as admin_video_automation_router
from app.video_automation.admin_api import tool_router as video_automation_router
from app.video_backup.admin_api import admin_router as admin_video_backup_router
from app.video_backup.admin_api import tool_router as video_backup_router
from app.video_dramas.router import router as admin_video_dramas_router
from app.video_flow_mcp.router import router as video_flow_mcp_router
from app.video_media.admin_api import media_router as video_media_router
from app.video_plans.router import router as admin_video_plans_router
from app.video_pools.router import router as admin_video_pools_router
from app.video_reviews.admin_api import admin_router as admin_video_reviews_router
from app.video_reviews.admin_api import tool_router as video_reviews_router
from app.video_reviews.public_api import public_router as videos_public_router
from app.video_runpod.router import admin_router as runpod_admin_router
from app.video_runpod.router import routes_router as gpu_routes_router
from app.video_runpod.router import tool_router as runpod_tool_router
from app.video_scripts.router import router as admin_video_scripts_router
from app.video_shorts.admin_api import admin_router as admin_video_shorts_router
from app.video_shorts.admin_api import tool_router as video_shorts_router
from app.video_shorts.admin_automation_api import admin_router as admin_video_shorts_jobs_router
from app.video_shorts.admin_automation_api import tool_router as video_shorts_jobs_router
from app.video_shorts.admin_publish_api import admin_router as admin_video_shorts_publish_router
from app.video_shorts.admin_publish_api import tool_router as video_shorts_publish_router
from app.video_speech.admin_api import admin_router as video_tool_tokens_router
from app.video_speech.admin_api import speech_router as video_speech_router
from app.video_speech.align_api import align_router as video_speech_align_router
from app.video_youtube.admin_api import connection_router as video_youtube_router
from app.video_youtube.admin_api import publish_router as video_youtube_publish_router
from app.video_youtube.admin_reports_api import admin_router as video_youtube_reports_admin_router
from app.video_youtube.admin_reports_api import tool_router as video_youtube_reports_router


def configure_logging() -> None:
    # Request URLs may contain credentials for providers that require query keys.
    for name in ("httpx", "httpcore"):
        logging.getLogger(name).setLevel(logging.WARNING)


configure_logging()
settings = get_settings()
settings.validate_api_serving_security()
app = FastAPI(
    title="Mokaair API",
    version="0.1.0",
    docs_url=None if settings.production else "/docs",
    redoc_url=None if settings.production else "/redoc",
    openapi_url=None if settings.production else "/openapi.json",
)
app.add_middleware(RequestBodyLimitMiddleware, max_bytes=settings.api_max_request_bytes)
# Registration order is reversed at runtime, so this sits inside CORS and the request
# context -- a 429 still carries its CORS headers and request id -- but outside the body
# reader, so a refused caller is answered before its upload is buffered.
app.add_middleware(PublicReadRateLimitMiddleware)
app.add_middleware(RequestContextMiddleware)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)
app.add_exception_handler(AppError, app_error_handler)  # type: ignore[arg-type]
app.add_exception_handler(RequestValidationError, validation_error_handler)  # type: ignore[arg-type]
app.include_router(auth_router, prefix="/api/v1")
app.include_router(community_accounts_router, prefix="/api/v1")
app.include_router(community_admin_router, prefix="/api/v1")
app.include_router(community_report_router, prefix="/api/v1")
app.include_router(community_translation_router, prefix="/api/v1")
app.include_router(pet_router, prefix="/api/v1")
app.include_router(pet_planning_router, prefix="/api/v1")
app.include_router(pet_admin_router, prefix="/api/v1")
app.include_router(community_router, prefix="/api/v1")
app.include_router(community_discovery_router, prefix="/api/v1")
app.include_router(discovery_router, prefix="/api/v1")
app.include_router(discovery_metrics_router, prefix="/api/v1")
app.include_router(community_messaging_router, prefix="/api/v1")
app.include_router(admin_router, prefix="/api/v1")
app.include_router(catalog_review_router, prefix="/api/v1")
app.include_router(admin_dashboard_router, prefix="/api/v1")
app.include_router(admin_operations_router, prefix="/api/v1")
app.include_router(admin_security_router, prefix="/api/v1")
app.include_router(admin_user_router, prefix="/api/v1")
app.include_router(database_admin_router, prefix="/api/v1")
app.include_router(deployments_router, prefix="/api/v1")
app.include_router(ai_accounts_router, prefix="/api/v1")
app.include_router(runtime_router, prefix="/api/v1")
app.include_router(ui_text_runtime_router, prefix="/api/v1")
app.include_router(admin_ui_text_router, prefix="/api/v1")
app.include_router(admin_guides_router, prefix="/api/v1")
app.include_router(guides_public_router, prefix="/api/v1")
app.include_router(admin_news_router, prefix="/api/v1")
app.include_router(news_assets_router, prefix="/api/v1")
app.include_router(admin_site_pages_router, prefix="/api/v1")
app.include_router(site_pages_public_router, prefix="/api/v1")
app.include_router(videos_public_router, prefix="/api/v1")
app.include_router(ads_router, prefix="/api/v1")
app.include_router(affiliates_router, prefix="/api/v1")
app.include_router(usage_router, prefix="/api/v1")
app.include_router(admin_usage_router, prefix="/api/v1")
app.include_router(search_router, prefix="/api/v1")
app.include_router(flight_status_router, prefix="/api/v1")
app.include_router(trips_router, prefix="/api/v1")
app.include_router(trip_intents_router, prefix="/api/v1")
app.include_router(trip_stay_router, prefix="/api/v1")
app.include_router(travel_services_router, prefix="/api/v1")
app.include_router(travel_services_admin_router, prefix="/api/v1")
app.include_router(hotel_admin_router, prefix="/api/v1")
app.include_router(trip_export_router, prefix="/api/v1")
app.include_router(trip_share_router, prefix="/api/v1")
app.include_router(trip_places_router, prefix="/api/v1")
app.include_router(public_trips_router, prefix="/api/v1")
app.include_router(alerts_router, prefix="/api/v1")
app.include_router(analytics_router, prefix="/api/v1")
app.include_router(admin_analytics_router, prefix="/api/v1")
app.include_router(ai_router, prefix="/api/v1")
app.include_router(places_router, prefix="/api/v1")
app.include_router(fx_router, prefix="/api/v1")
app.include_router(holidays_router, prefix="/api/v1")
app.include_router(public_places_router, prefix="/api/v1")
app.include_router(providers_router, prefix="/api/v1")
app.include_router(flight_router, prefix="/api/v1")
app.include_router(crawlers_router, prefix="/api/v1")
app.include_router(hotspots_router, prefix="/api/v1")
app.include_router(admin_hotspots_router, prefix="/api/v1")
app.include_router(map_identity_router, prefix="/api/v1")
app.include_router(restaurants_router, prefix="/api/v1")
app.include_router(restaurant_user_router, prefix="/api/v1")
app.include_router(saved_items_router, prefix="/api/v1")
app.include_router(admin_restaurants_router, prefix="/api/v1")
app.include_router(admin_restaurant_sources_router, prefix="/api/v1")
app.include_router(foods_router, prefix="/api/v1")
app.include_router(admin_foods_router, prefix="/api/v1")
app.include_router(line_router, prefix="/api/v1")
app.include_router(video_tool_tokens_router, prefix="/api/v1")
app.include_router(video_speech_router, prefix="/api/v1")
app.include_router(colab_credentials_router, prefix="/api/v1")
app.include_router(colab_accounts_router, prefix="/api/v1")
app.include_router(runpod_tool_router, prefix="/api/v1")
app.include_router(gpu_routes_router, prefix="/api/v1")
app.include_router(runpod_admin_router, prefix="/api/v1")
app.include_router(video_flow_mcp_router, prefix="/api/v1")
app.include_router(video_speech_align_router, prefix="/api/v1")
app.include_router(video_reviews_router, prefix="/api/v1")
app.include_router(admin_video_reviews_router, prefix="/api/v1")
# Before the connection card's router, which shares its /admin/video-youtube prefix.
app.include_router(video_youtube_reports_admin_router, prefix="/api/v1")
app.include_router(video_youtube_reports_router, prefix="/api/v1")
app.include_router(video_youtube_router, prefix="/api/v1")
app.include_router(video_youtube_publish_router, prefix="/api/v1")
app.include_router(admin_video_ads_router, prefix="/api/v1")
app.include_router(video_ads_tool_router, prefix="/api/v1")
# Registered before the automation routes, which share its /video/automation prefix.
app.include_router(video_backup_router, prefix="/api/v1")
app.include_router(admin_video_backup_router, prefix="/api/v1")
app.include_router(video_automation_router, prefix="/api/v1")
app.include_router(admin_video_automation_router, prefix="/api/v1")
app.include_router(video_media_router, prefix="/api/v1")
app.include_router(admin_video_plans_router, prefix="/api/v1")
app.include_router(admin_video_pools_router, prefix="/api/v1")
app.include_router(admin_video_scripts_router, prefix="/api/v1")
app.include_router(admin_drive_router, prefix="/api/v1")
app.include_router(admin_video_dramas_router, prefix="/api/v1")
# The Shorts tab (docs/videos/SHORTS.md). The publish and the jobs routers start empty: the
# tickets that fill them add routes to their own file and leave this one alone.
app.include_router(video_shorts_router, prefix="/api/v1")
app.include_router(admin_video_shorts_router, prefix="/api/v1")
app.include_router(video_shorts_publish_router, prefix="/api/v1")
app.include_router(admin_video_shorts_publish_router, prefix="/api/v1")
app.include_router(video_shorts_jobs_router, prefix="/api/v1")
app.include_router(admin_video_shorts_jobs_router, prefix="/api/v1")


@app.get("/health", tags=["system"])
async def health() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/ready", tags=["system"])
async def ready() -> dict[str, str]:
    try:
        async with engine.connect() as connection:
            await connection.execute(text("SELECT 1"))
            current_revision = await connection.scalar(
                text("SELECT version_num FROM alembic_version")
            )
            if not schema_is_current(current_revision):
                raise RuntimeError(
                    "Database schema is not current: "
                    f"expected {expected_schema_revision()}, found {current_revision or 'none'}"
                )
        await get_redis().ping()
    except Exception as exc:
        raise AppError(
            503,
            "dependencies_unavailable",
            "資料庫、資料結構或 Redis 目前無法使用",
        ) from exc
    return {
        "status": "ready",
        "database": "ok",
        "redis": "ok",
        "schema": str(current_revision),
    }
