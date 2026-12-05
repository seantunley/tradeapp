"""Lago billing trial (#328, part of #47): usage from the audit trail sent to a self-hosted Lago, no charges.

Self-contained and off unless LAGO_TRIAL_ENABLED=true, LAGO_API_URL (https), LAGO_API_KEY and
LAGO_TRIAL_ORGANIZATION_ID are set, and never on the commercial service (config.enabled). To strip it, see
docs/billing/lago-trial.md."""


def install(app, background: set) -> bool:
    """Register the trial's routes and start its loop at start-up. Does nothing (False) unless it is switched on.
    Call before any catch-all route, so the trial's routes are matched first."""
    from billing_trial import config
    if not config.enabled():
        return False
    import asyncio

    import governance
    from billing_trial import routes as trial_routes, sync, webhooks

    # The trial's own bookkeeping (cursor, lease, counters, the rejected-event ledger, webhook summaries) stays off
    # the audit trail, which is kept for ever: housekeeping like `counters`, and the webhook summaries are pruned.
    governance.NOT_AUDITED.update({sync.STATE, sync.REJECTED, webhooks.COLL})
    app.include_router(trial_routes.router)

    async def start():
        from routes.operations import register_job
        task = asyncio.create_task(sync.loop(), name="billing-trial")
        background.add(task)
        task.add_done_callback(background.discard)
        register_job(sync.JOB, task)

    app.router.add_event_handler("startup", start)  # after server.py's own start-up work, which is registered first
    return True
