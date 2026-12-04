"""Lago billing trial (#328, part of #47): usage from the audit trail sent to a self-hosted Lago, no charges.

Self-contained and off unless LAGO_TRIAL_ENABLED=true and LAGO_API_URL and LAGO_API_KEY are set. To strip it, see
docs/billing/lago-trial.md."""


def install(app, background: set) -> bool:
    """Register the trial's routes and start its loop at start-up. Does nothing (False) unless it is switched on.
    Call before any catch-all route, so the trial's routes are matched first."""
    from billing_trial import config
    if not config.enabled():
        return False
    import asyncio

    from billing_trial import routes as trial_routes, sync

    app.include_router(trial_routes.router)

    async def start():
        from routes.operations import register_job
        task = asyncio.create_task(sync.loop(), name="billing-trial")
        background.add(task)
        task.add_done_callback(background.discard)
        register_job(sync.JOB, task)

    app.router.add_event_handler("startup", start)  # after server.py's own start-up work, which is registered first
    return True
