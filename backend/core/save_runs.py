"""A draft save whose answer was lost, told apart from an edit made on another device (#1499).

A draft is saved against the revision the app last heard of, so an edit from another device is never overwritten. When
an answer is lost the app never hears of the revision its own save made. It therefore numbers its saves in the
Idempotency-Key header, `<run>.<number>`, and starts a new run after each answer it gets. The draft keeps the mark of
its last save (inside the record, no column). A save on an older revision goes on when the draft's last save is an
earlier one of the same run. A save that arrives late, after a newer one of its run, never does, and neither does any
save after another device's."""
from __future__ import annotations

import re
from typing import Optional

HEADER = "Idempotency-Key"
_MARK = re.compile(r"([A-Za-z0-9-]{8,60})\.([1-9][0-9]{0,5})")


def mark(sent: Optional[str]) -> Optional[str]:
    """The mark to keep on the draft; None from an app that sends none, which ends any run."""
    return sent if sent and _MARK.fullmatch(sent) else None


def continues(kept: Optional[str], sent: Optional[str]) -> bool:
    """Whether the save sent follows the draft's last one in the same run, with nobody else's in between."""
    a, b = _MARK.fullmatch(kept or ""), _MARK.fullmatch(sent or "")
    return bool(a and b) and a[1] == b[1] and int(a[2]) < int(b[2])
