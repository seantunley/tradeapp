"""Count the calls to suppliers who charge per call (#1465). Only which service was asked and whether it answered: never
the vehicle, the dealer, the phone number or the reply. The owner enters the prices, because contracts are private."""
from datetime import datetime, timezone

from core.running_costs import tokens

# Host, part of the path, service. Sign-in, catalogue and balance requests on the same hosts are free, so not listed.
ROUTES = (
    ("kredo.co.za", "/public/tu_values", "tu_value"),
    ("kredo.co.za", "/public/cartrust_pdf", "ownership_report"),
    ("kredo.co.za", "/vinhistory", "accident_report"),
    ("kredo.co.za", "/vehicle/outvin", "service_report"),
    ("outvin.com", "/vehicle/", "vin_report"),
    ("vinrequest.xyz", "/vehicle-order-json", "bmw_options"),
    ("bulksms.com", "/messages", "sms"),
    ("api.apify.com", "/v2/actors/ww6UE1sRF0vZHGwK1/runs", "market_search"),
)
KINDS = tuple(kind for _, _, kind in ROUTES)


def kind_of(host, path):
    host = (host or "").lower().rstrip(".")
    for name, part, kind in ROUTES:
        if kind == "market_search":
            if host == name and path == part:
                return kind
            continue
        if (host == name or host.endswith("." + name)) and part in path:
            return kind
    return None


def seen(host, path, status):
    """One finished outbound request. A 401 is a refused sign-in: the client renews its token and asks again."""
    kind = kind_of(host, path)
    if kind is None or status == 401:
        return
    from core.running_costs import store
    if store.owner_id():
        tokens.enqueue({"supplier": kind, "answered": 200 <= status < 300}, datetime.now(timezone.utc))


def add(book, row, now):
    if "suppliers" not in book:
        # Counting can start later in the month than the AI meter did. Forecast from the first counted day.
        book.update(suppliers={}, suppliers_from=now.date().isoformat())
    entry = book["suppliers"].setdefault(row["supplier"], {"answered": 0, "failed": 0})
    entry["answered" if row["answered"] else "failed"] += 1


def summary(book, now, prefs, days):
    """Answered calls at the owner's rand price, in USD like every other figure. No price: the calls still show."""
    current = book.get("month") == now.strftime("%Y-%m") and "suppliers" in book
    counts = book["suppliers"] if current else {}
    elapsed = tokens.elapsed_days(book["suppliers_from"], now) if current else None
    rows = []
    for kind in KINDS:
        entry = counts.get(kind, {"answered": 0, "failed": 0})
        zar = prefs.supplier_prices.get(kind)
        spent = 0. if not entry["answered"] else None if zar is None else entry["answered"] * zar / prefs.fx
        rows.append({"key": kind, **entry, "zar": zar, "spent": spent,
                     "monthly": None if spent is None or not current else spent * days / elapsed})
    priced = [row for row in rows if row["spent"] is not None]
    return {"rows": rows, "from": book["suppliers_from"] if current else None,
            "spent": sum(row["spent"] for row in priced),
            "monthly": sum(row["monthly"] for row in priced) if current else None,
            "unpriced": len(rows) - len(priced)}
