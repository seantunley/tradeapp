"""TradeAPP billing on Lago (#862): a monthly subscription plus per-item usage, charged to the client's payer.

Off unless BILLING_ENABLED=true, LAGO_API_URL (https) and LAGO_API_KEY are set (config.enabled). While off nothing here
runs and the app behaves as before: no route, no loop, and the capture calls in the report and Trust Report routes return
at once (billing.capture, which the routes import, is the only part loaded). install() loads the rest."""


def install(app, background: set) -> bool:
    """Register the admin routes and start the sync loop at start-up. Does nothing (False) unless billing is switched on."""
    from billing import config
    if not config.enabled():
        return False
    import asyncio

    import governance
    from billing import capture, routes, sync

    # The sync's own bookkeeping and the charge rows (a row is written for every billable action and updated once when it
    # is sent) are off the audit trail, which is kept for ever: the charge row is itself the permanent record. Admin changes
    # to prices and clients stay on the trail.
    governance.NOT_AUDITED.update({sync.STATE, capture.CHARGES})
    app.include_router(routes.router)

    async def start():
        from routes.operations import register_job
        task = asyncio.create_task(sync.loop(), name="billing")
        background.add(task)
        task.add_done_callback(background.discard)
        register_job(sync.JOB, task)

    app.router.add_event_handler("startup", start)  # after server.py's own start-up work, which is registered first
    return True
