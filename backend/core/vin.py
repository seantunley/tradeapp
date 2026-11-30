"""VIN clean-up shared by every place that accepts a VIN."""


def clean_vin(raw) -> str:
    """Trimmed and upper-cased; "" for a missing VIN."""
    return (raw or "").strip().upper()
