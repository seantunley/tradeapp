"""Select small, ordered pages of dealer vehicles before reading any images or enriching covers."""
from typing import Literal

WORKLIST_SIZE = 40
Outcome = Literal["all", "progress", "done", "nodeal", "check"]


def worklist_page(rows: list[dict], cap: int, outcome: Outcome, offset: int) -> tuple[list[str], dict]:
    """Mirror carStatus.ts on the same newest-car window as the full list, before the status filter."""
    counts = dict.fromkeys(("all", "progress", "done", "nodeal", "check"), 0)
    ids = []
    for row in rows[:cap]:
        if row.get("retracted") or not row.get("id"):
            continue
        deal = row.get("deal")
        done = deal.get("done") if isinstance(deal, dict) else None
        status = "done" if done is True else "nodeal" if done is False else "progress"
        check = status == "progress" and row.get("status") == "declined"
        counts["all"] += 1
        counts[status] += 1
        counts["check"] += int(check)
        if outcome in ("all", status) or (outcome == "check" and check):
            ids.append(row["id"])
    end = offset + WORKLIST_SIZE
    return ids[offset:end], {"facets": counts, "total": len(ids), "truncated": len(rows) > cap,
                             "limit": WORKLIST_SIZE, "offset": offset, "has_more": end < len(ids),
                             "next_offset": end if end < len(ids) else None}
