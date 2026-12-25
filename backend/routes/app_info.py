"""Version and app configuration: the running version and the minimum app version installed apps must have."""
from __future__ import annotations

import os

from fastapi import APIRouter

router = APIRouter()


# ============ Health (real) ============
@router.get("/")
async def root():
    from app_version import APP_VERSION
    commit = os.environ.get("RAILWAY_GIT_COMMIT_SHA") or os.environ.get("GIT_COMMIT") or ""
    return {"message": "TradeApp API", "status": "ok", "version": APP_VERSION, "commit": commit[:12]}


def features() -> dict:
    """Modules switched on for this server: the app shows them only when true (src/utils/features.ts)."""
    from billing import config as billing_config
    from core.config import rewards_enabled, trading_desk_enabled
    from routes.inspection import enabled as inspection_enabled
    return {"rewards": rewards_enabled(), "trading_desk": trading_desk_enabled(),
            "billing": billing_config.enabled(),  # off: managers' apps skip the account read (#924)
            "guided_inspection": inspection_enabled(),
            "feed_days": True}  # not a switch: this release keeps a car's own days in the live feed (#1063)


@router.get("/app-config")
async def app_config():
    """Public. Lets installed apps check whether they are still supported.

    Raise MIN_APP_VERSION (env) to force every older iOS/Android build to update, e.g. after a security fix or a
    breaking API change. The web app always loads the latest build, so it never needs this.
    """
    from app_version import APP_VERSION
    return {
        "latest_version": APP_VERSION,
        "min_app_version": os.environ.get("MIN_APP_VERSION", "0.0.0"),
        "ios_store_url": os.environ.get("IOS_STORE_URL", "https://apps.apple.com/app/id6826128497"),
        "android_store_url": os.environ.get("ANDROID_STORE_URL", ""),
        "features": features(),
    }
