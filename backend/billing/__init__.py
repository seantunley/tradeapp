"""TradeAPP billing on Lago (#862): a monthly subscription plus per-item usage, charged to the client's payer.

Off unless BILLING_ENABLED=true, LAGO_API_URL (https) and LAGO_API_KEY are set (config.enabled). While off nothing here
runs and the app behaves as before: no route, no loop, and the capture calls in the report and Trust Report routes return
at once (billing.capture, which the routes import, and billing.suspension, whose check core.auth calls, are the only
parts loaded, and both return at once). install() loads the rest."""


def install(app, background: set) -> bool:
    """Register the admin routes and start the sync loop at start-up. Does nothing (False) unless billing is switched on."""
    from billing import config
    if not config.enabled():
        return False
    import asyncio

    from billing import api, balances, capture, dunning, routes, sync, webhooks

    app.include_router(routes.router)
    app.include_router(api.router)
    app.include_router(balances.router)
    app.include_router(webhooks.router)

    async def start():
        from routes.operations import register_job
        task = asyncio.create_task(sync.loop(), name="billing")
        background.add(task)
        task.add_done_callback(background.discard)
        register_job(sync.JOB, task)
        dunning.start(background)  # invoices, payments, reminders and holds (#872)

    app.router.add_event_handler("startup", start)  # after server.py's own start-up work, which is registered first
    return True
