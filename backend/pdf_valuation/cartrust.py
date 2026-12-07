"""CarTrust results stored on the submission by the vendor callback, printed as the "Ownership report" page.

What is printed is what a dealer can use. Left out (#489): blocks where every value is "No Record Found", the
service's own status objects, and identity numbers (owner, 7 December 2026: names may show, ID numbers never)."""
from __future__ import annotations

import json

from reportlab.platypus import PageBreak, Paragraph

from core.config import logger
from .theme import CONTENT_W_MM, bullet, body, data_table, esc, kv_table, page_title, section, small
from .context import PdfContext

# Values that mean "the service returned nothing here".
_NOTHING = {"", "no record found", "no damage recorded", "r0.00", "none", "null"}
# Never printed: identity numbers, and the lookup's own plumbing (outcome / retryable / retry_action objects).
_NEVER = {"ownerid", "previousownerid", "third_party_checks", "pdf_sections", "accident_claims_payload"}
# The service's run-together field names, as words.
_LABELS = {
    "ownerinitials": "Owner initials", "ownersurname": "Owner surname", "ownernationality": "Owner nationality",
    "previousownerdate": "Previous owner date", "regauthcode": "Registering authority", "registrationtype": "Registration type",
    "licensedstatus": "Licence status", "roadworthystatus": "Roadworthy status", "licensechangedate": "Licence change date",
    "licenseexpirydate": "Licence expiry date", "gvm": "GVM", "enginedisplacement": "Engine displacement",
    "fueltype": "Fuel type", "bodyshape": "Body shape", "driventype": "Driven wheels", "enginetype": "Engine type",
    "airconditioner": "Air conditioner", "electricmotors": "Electric motors", "foldawaymirrors": "Fold-away mirrors",
    "headsupdisplay": "Head-up display", "rainsensors": "Rain sensors", "tyresizefront": "Tyre size, front",
    "tyresizerear": "Tyre size, rear",
}


def _nothing(v) -> bool:
    return v is None or isinstance(v, (dict, list)) and not v or str(v).strip().lower() in _NOTHING


def _label(key) -> str:
    k = str(key)
    return _LABELS.get(k.lower()) or k.replace("_", " ").capitalize()


def _col_widths(n: int) -> list:
    if n == 2:
        return [62, CONTENT_W_MM - 62]
    return [CONTENT_W_MM / n] * n


def add_cartrust(ctx: PdfContext) -> None:
    sub, story = ctx.sub, ctx.story

    # The callback's data lives on the submission, not in report_orders.
    kct = (sub.get("reports") or {}).get("kredo_cartrust") or {}
    from services.cartrust_store import payload_content
    ct_payload = payload_content(kct.get("callback_payload"))  # stored sealed (#466)
    ct_json_raw = ct_payload.get("cartrust_json") if ct_payload else None
    ct_data = None
    if isinstance(ct_json_raw, str):
        try:
            ct_data = json.loads(ct_json_raw)
        except Exception:
            logger.warning("_build_valuation_pdf: handled failure, continuing with: ct_data = None", exc_info=True)
    elif isinstance(ct_json_raw, dict):
        ct_data = ct_json_raw
    if not isinstance(ct_data, dict) or not ct_data:
        return

    story.append(PageBreak())
    story.append(page_title("OWNERSHIP REPORT"))

    # Vehicle confirmation, when it comes as plain fields (as {heading, columns, rows} it is a table below).
    vconf = ct_data.get("vehicle_confirmation") or ct_data.get("vehicle") or {}
    if isinstance(vconf, dict) and vconf and not (
            isinstance(vconf.get("rows"), list) and isinstance(vconf.get("columns"), list)):
        vc_rows = [[_label(k), str(v)] for k, v in vconf.items()
                   if not _nothing(v) and not isinstance(v, (dict, list))]
        if vc_rows:
            story.append(section("VEHICLE CONFIRMATION"))
            story.append(kv_table(vc_rows))

    claims = (
        ct_data.get("accident_claims")
        or ct_data.get("claims")
        or (ct_data.get("accident_history") or {}).get("claims")
        or []
    )
    if isinstance(claims, list) and claims:
        rows = [[
            c.get("accident_date") or c.get("date"),
            c.get("damage") or c.get("area") or c.get("description"),
            f"{c.get('odometer')} km" if c.get("odometer") else "",
            c.get("insurer") or c.get("type"),
        ] for c in claims if isinstance(c, dict)]
        story.append(section(f"ACCIDENT / CLAIM HISTORY ({len(claims)})"))
        story.append(data_table(["Date", "Damage", "Mileage", "Insurer / type"], rows,
                                [26, CONTENT_W_MM - 26 - 26 - 56, 26, 56]))

    # `pdf_sections` holds {heading, columns, rows} tables: the service's own layout of each section. They are the
    # main content; the plain fields further down only fill in what no table covered.
    pdf_sections = ct_data.get("pdf_sections")
    rendered_headings: set[str] = set()
    if isinstance(pdf_sections, dict):
        for _name, sect in pdf_sections.items():
            if not isinstance(sect, dict):
                continue
            heading = str(sect.get("heading") or _name)
            cols = sect.get("columns")
            rows = sect.get("rows")
            if not (isinstance(cols, list) and isinstance(rows, list) and cols):
                continue
            rendered_headings.add(heading.upper())
            tbl_rows = []
            for r in rows:
                if not isinstance(r, dict):
                    continue
                row = []
                for c in cols:
                    val = r.get(c)
                    if val is None:
                        for kc in (c.lower(), c.replace(" ", ""), c.replace(" ", "").lower()):
                            if kc in r:
                                val = r[kc]
                                break
                    row.append(val)
                tbl_rows.append(row)
            if not tbl_rows:
                continue
            # "User Input" echoes what the search was run on: the same details are in the "Information Supplied"
            # column of the vehicle confirmation.
            if heading.upper() == "USER INPUT":
                continue
            # Nothing but "No Record Found": a label/value table (the label column aside) is left out; a table
            # of records (claims) says so in one line, because "none" is the finding.
            values = [v for row in tbl_rows for v in (row[1:] if len(cols) == 2 else row)]
            if all(_nothing(v) for v in values):
                if len(cols) > 2:
                    story.append(section(esc(heading).upper()))
                    story.append(Paragraph("No records found.", small))
            else:
                story.append(section(esc(heading).upper()))
                story.append(data_table([str(c) for c in cols], tbl_rows, _col_widths(len(cols))))

    # Plain fields already shown as a table above are not printed twice.
    skip = set(_NEVER)
    if "VEHICLE CONFIRMATION" in rendered_headings:
        skip.update({"vehicle_confirmation", "vehicle", "user_input"})
    if any("ACCIDENT" in h for h in rendered_headings):
        skip.update({"accident_claims", "claims", "accident_history", "accident", "all_accidents"})
    if "MICRODOT VERIFICATION" in rendered_headings:
        skip.add("microdot")
    if "FINANCIAL INTEREST" in rendered_headings:
        skip.add("financial_interest")
    if "POLICE INTEREST" in rendered_headings:
        skip.add("police_interest")

    for k, v in ct_data.items():
        if str(k).lower() in skip or _nothing(v):
            continue
        heading = section(esc(str(k).replace("_", " ").upper()))
        if isinstance(v, dict):
            rows = [[_label(kk), str(vv)] for kk, vv in v.items()
                    if str(kk).lower() not in _NEVER and not _nothing(vv) and not isinstance(vv, (dict, list))]
            if rows:
                story.append(heading)
                story.append(kv_table(rows))
        elif isinstance(v, list):
            items = [i for i in v[:20] if not _nothing(i) and not isinstance(i, (dict, list))]
            if items:
                story.append(heading)
                for item in items:
                    story.append(Paragraph(f"•  {esc(item)}", bullet))
        else:
            story.append(heading)
            story.append(Paragraph(esc(v), body))
