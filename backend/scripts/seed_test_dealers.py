"""Seed two test dealers under a single test dealership for Phase 1.

Runs idempotently — if the dealership or users already exist they are
upserted so the script can be re-run safely.

Direct Mongo writes are used because the admin API endpoint
`POST /api/admin/dealerships/{id}/users`:
  * requires a Luhn-valid SA ID number (dealers here have none), and
  * hardcodes `agreement_accepted_at: None` (we need one dealer to
    already have accepted the agreement so both branches of the
    Agreement Modal are testable).

Everything else mirrors the shape produced by that admin endpoint so
downstream code (auth, dealership enrichment, /api/auth/me) sees the
same doc structure.
"""
from __future__ import annotations
import sys as _sys, pathlib as _pl
_sys.path.insert(0, str(_pl.Path(__file__).resolve().parents[1]))  # backend/ for docstore

import asyncio
import os
import secrets
import string
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

import bcrypt
from docstore import AsyncIOMotorClient  # Postgres
from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parent.parent
load_dotenv(ROOT / ".env")



def _test_photo(label: str = "TEST VEHICLE") -> str:
    """A small real JPEG (a labelled grey card), so seeded vehicles show a picture everywhere. A placeholder that only
    looks like a JPEG is dropped by the cover agent's view (core.cover_view decodes every inline photo)."""
    import base64
    import io

    from PIL import Image, ImageDraw
    img = Image.new("RGB", (320, 200), (58, 62, 70))
    draw = ImageDraw.Draw(img)
    draw.rectangle((8, 8, 311, 191), outline=(140, 146, 156), width=2)
    draw.text((20, 90), label, fill=(235, 238, 242))
    out = io.BytesIO()
    img.save(out, format="JPEG", quality=70)
    return "data:image/jpeg;base64," + base64.b64encode(out.getvalue()).decode("ascii")

async def _new_referral_code(db) -> str:
    """Generate a unique 8-char uppercase referral code (matches
    `services.referral.allocate_unique_code` style but standalone)."""
    alphabet = string.ascii_uppercase + string.digits
    for _ in range(50):
        code = "".join(secrets.choice(alphabet) for _ in range(8))
        if not await db.users.count_documents({"referral_code": code}):
            return code
    raise RuntimeError("Could not allocate a unique referral code")


def hash_password(pw: str) -> str:
    return bcrypt.hashpw(pw.encode("utf-8"), bcrypt.gensalt()).decode("utf-8")


def now_utc() -> str:
    return datetime.now(timezone.utc).isoformat()


DEALERSHIP = {
    "name": "TradeAPP Test Dealer",
    "address": "1 Test Rd, Johannesburg, 2001",
    "company_reg_no": "2020/123456/07",
    "vat_no": "4820123456",
    "active": True,
}

DEALERS = [
    {
        "email": "dave@tradeapp.co.za",
        "password": os.environ.get("TRADEAPP_TEST_DAVE_PASSWORD", ""),
        "dealer_info": {
            "first_name": "Dave",
            "last_name": "Reid",
            "phone": "+27848819073",
            "id_number": None,
            "job_title": "Dealer principal",
        },
        "agreement_accepted": False,
        "is_pricing_agent": True,
    },
    {
        "email": "dealer1@test.tradeapp.co.za",
        "password": os.environ.get("TRADEAPP_TEST_DEALER_PASSWORD", ""),
        "dealer_info": {
            "first_name": "Test",
            "last_name": "Dealer",
            "phone": "+27100000000",
            "id_number": None,
            "job_title": "Sales",
        },
        "agreement_accepted": True,
        # Phase 2b: flip to managerial so this default tester account can
        # exercise the deal-outcome PATCH, transfer-to-stock and mark-sold
        # flows (all gated on is_pricing_agent=true).
        "is_pricing_agent": True,
    },
]


async def main() -> None:
    mongo_url = os.environ["DATABASE_URL"]
    db_name = os.environ["DB_NAME"]
    client = AsyncIOMotorClient(mongo_url)
    db = client[db_name]

    # ---------- Dealership ----------
    existing = await db.dealerships.find_one({"name": DEALERSHIP["name"]})
    if existing:
        dealership_id = existing["id"]
        print(f"[dealership] exists: {dealership_id}")
    else:
        dealership_id = str(uuid.uuid4())
        doc = {
            "id": dealership_id,
            "name": DEALERSHIP["name"],
            "address": DEALERSHIP["address"],
            "company_reg_no": DEALERSHIP["company_reg_no"],
            "vat_no": DEALERSHIP["vat_no"],
            "active": DEALERSHIP["active"],
            "accounts_contact": {"name": None, "phone": None, "email": None},
            "wallet_balance_cents": 0,
            "wallet_credits_cents": 0,
            "wallet_usage_cents": 0,
            "wallet_refunds_cents": 0,
            "created_at": now_utc(),
            "created_by_admin_id": "seed_script",
        }
        await db.dealerships.insert_one(doc)
        print(f"[dealership] created: {dealership_id}")

    # ---------- Wallet top-up (idempotent) ----------
    # /api/billing/my-summary recomputes `wallet.balance_zar` from the
    # `payments` collection (see backend/routes/billing.py:_compute_wallet),
    # so setting `wallet_balance_cents` on the dealership doc directly is
    # not durable — the compute path stomps it back. Insert a single
    # deposit payment as the source-of-truth top-up.
    seed_payment_id = f"seed-topup-{dealership_id}"
    existing_topup = await db.dealer_payments.find_one({"id": seed_payment_id})
    if not existing_topup:
        await db.dealer_payments.insert_one({
            "id": seed_payment_id,
            "dealership_id": dealership_id,
            "amount_cents": 50000,       # R500
            "invoice_id": None,
            "is_deposit": True,
            "note": "Phase 1 QA seed top-up",
            "recorded_at": now_utc(),
            "recorded_by_admin_id": "seed_script",
        })
        print(f"[wallet] seeded R500 deposit for {dealership_id}")
    else:
        print(f"[wallet] deposit already present ({seed_payment_id})")

    # ---------- Dealers ----------
    for d in DEALERS:
        existing_user = await db.users.find_one({"email": d["email"].lower()})
        agreement_ts = now_utc() if d["agreement_accepted"] else None
        user_id = existing_user["id"] if existing_user else str(uuid.uuid4())
        referral_code = (
            existing_user.get("referral_code") if existing_user else None
        ) or await _new_referral_code(db)
        doc = {
            "id": user_id,
            "email": d["email"].lower(),
            "password_hash": hash_password(d["password"]),
            "role": "dealer",
            "active": True,
            "archived_at": None,
            "agreement_accepted_at": agreement_ts,
            "dealer_info": d["dealer_info"],
            "company_info": {
                "company_name": DEALERSHIP["name"],
                "company_address": DEALERSHIP["address"],
                "company_reg_no": DEALERSHIP["company_reg_no"],
                "vat_no": DEALERSHIP["vat_no"],
            },
            "dealership_id": dealership_id,
            "is_pricing_agent": d["is_pricing_agent"],
            "referral_code": referral_code,
            "referred_by_user_id": None,
            "referred_by_code": None,
            "sa_id_number": None,
            "created_at": existing_user.get("created_at") if existing_user else now_utc(),
            "updated_at": now_utc(),
            "created_by_admin_id": "seed_script",
        }
        if existing_user:
            await db.users.update_one({"id": user_id}, {"$set": doc})
            print(f"[dealer] updated: {d['email']} (id={user_id}, agreement={bool(agreement_ts)})")
        else:
            await db.users.insert_one(doc)
            print(f"[dealer] created: {d['email']} (id={user_id}, agreement={bool(agreement_ts)})")

    print("\nSeed complete.")
    await _seed_submissions(db, dealership_id)
    client.close()


# ------------------------------------------------------------------ #
# Submission seed — idempotent via `seed: true` marker on each doc.  #
# Two submissions attributed to dealer1 (first in DEALERS): one      #
# pending (Incoming bucket) and one priced (Priced bucket) so the    #
# tester can exercise both buckets without walking the wizard.       #
# ------------------------------------------------------------------ #
async def _seed_submissions(db, dealership_id: str) -> None:
    dealer1 = await db.users.find_one({"email": DEALERS[0]["email"].lower()})
    if not dealer1:
        print("[submissions] dealer1 missing — skipping submission seed")
        return
    dealer_id = dealer1["id"]

    tiny_photo = _test_photo()

    common = {
        "dealer_id": dealer_id,
        "dealership_id": dealership_id,
        "make": "Audi",
        "model": "A3",
        "derivative": "30 TFSI",
        "fuel_type": "Petrol",
        "transmission": "Automatic",
        "colour": "Nardo Grey",
        "engine_number": "SEEDENG123",
        "mechanical_condition": 8,
        "cosmetic_condition": 7,
        "interior_condition": 8,
        "history_condition": 7,
        "photos": {"front": tiny_photo, "driver_side": "", "passenger_side": "", "rear": "", "interior": ""},
        "billing_accepted": True,
        "unseen": False,
        "seed": True,
    }

    now = datetime.now(timezone.utc)

    subs = [
        {
            **common,
            "id": f"seed-sub-pending-{dealership_id[:8]}",
            "reference": "TA-SEED01",
            "status": "pending",
            "vin": "WAUZZZ8V1KA000001",
            "year_of_production": 2023,
            "year_registered": 2024,
            "mileage": 42000,
            "dealer_offer": 285000,
            "price": None,
            "created_at": now.isoformat(),
            "submitted_at": now.isoformat(),
        },
        {
            **common,
            "id": f"seed-sub-priced-{dealership_id[:8]}",
            "reference": "TA-SEED02",
            "status": "priced",
            "vin": "WAUZZZ8V1KA000002",
            "year_of_production": 2022,
            "year_registered": 2022,
            "mileage": 68500,
            "dealer_offer": 245000,
            "price": 262000,
            "priced_at": (now - timedelta(days=2)).isoformat(),
            "priced_by": "seed_script",
            "created_at": (now - timedelta(days=3)).isoformat(),
            "submitted_at": (now - timedelta(days=3)).isoformat(),
            "deal": {"done": None},
        },
    ]

    for s in subs:
        existing = await db.submissions.find_one({"id": s["id"], "seed": True})
        if existing:
            print(f"[submissions] exists (idempotent skip): {s['id']}")
            continue
        await db.submissions.insert_one(s)
        print(f"[submissions] created: {s['id']} status={s['status']}")

    await _seed_stock(db, dealership_id, dealer_id)
    await _seed_suppliers(db, dealership_id, dealer_id)
    await _seed_rewards(db, dealership_id, dealer_id)
    await _seed_vin_report_orders(db, dealership_id)
    await _seed_cover_targets(db)


# ------------------------------------------------------------------ #
# VIN report orders seed (Phase 5a). Two rows on dealer1 —           #
# one completed (bimmervin, R0 · zero wallet impact) and one failed  #
# (outvin, error message · zero wallet impact — failed orders don't  #
# stamp `billing_charge_cents`). Idempotent via {seed:true}.         #
# ------------------------------------------------------------------ #
async def _seed_vin_report_orders(db, dealership_id: str) -> None:
    dealer1 = await db.users.find_one(
        {"email": "dealer1@test.tradeapp.co.za"},
        {"_id": 0, "id": 1, "email": 1, "dealer_info": 1},
    )
    if not dealer1:
        print("[vin_reports] SKIP — dealer1@test.tradeapp.co.za not found")
        return
    d1_id = dealer1["id"]
    ordered_by_name = "Test Dealer One"
    now = datetime.now(timezone.utc)
    suffix = dealership_id[:8]

    # -------- 1. Completed BMW factory options order (5 days ago) --------
    completed_id = f"seed-vin-completed-1-{suffix}"
    existing_c = await db.vin_report_orders.find_one({"id": completed_id, "seed": True})
    if existing_c:
        print(f"[vin_reports] exists (idempotent skip): {completed_id}")
    else:
        ordered = now - timedelta(days=5)
        completed = ordered + timedelta(minutes=3)
        await db.vin_report_orders.insert_one({
            "id": completed_id,
            "user_id": d1_id,
            "dealership_id": dealership_id,
            "make": "BMW",
            "vin": "WBAJB1C50KB123456",
            "report_type": "bimmervin",
            "report_label": "BMW Factory Options",
            "status": "completed",
            "cost_zar": 0,                        # bimmervin is R0 in REPORT_CATALOG
            "billing_charge_cents": 0,            # zero wallet impact
            "billed": False,                       # `billed` follows cost_zar > 0
            "ordered_at": ordered,
            "ordered_by_name": ordered_by_name,
            "completed_at": completed,
            "error": None,
            "result_data": {
                "vin": "WBAJB1C50KB123456",
                "make": "BMW",
                "model": "320i M Sport",
                "year": 2019,
                "colour": "Alpine White",
                "production_date": "2019-04-12",
                "options": [
                    {"code": "S337A", "description": "M Sport Package"},
                    {"code": "S710A", "description": "M leather steering wheel"},
                    {"code": "S6NR", "description": "Apple CarPlay preparation"},
                    {"code": "S688A", "description": "HiFi loudspeaker system"},
                    {"code": "S4T4A", "description": "Sun protection glass"},
                ],
            },
            "seed": True,
        })
        print(f"[vin_reports] created: {completed_id} (bimmervin · completed · R0)")

    # -------- 2. Failed Outvin order (2 days ago) --------
    failed_id = f"seed-vin-failed-1-{suffix}"
    existing_f = await db.vin_report_orders.find_one({"id": failed_id, "seed": True})
    if existing_f:
        print(f"[vin_reports] exists (idempotent skip): {failed_id}")
    else:
        ordered = now - timedelta(days=2)
        completed = ordered + timedelta(seconds=8)
        await db.vin_report_orders.insert_one({
            "id": failed_id,
            "user_id": d1_id,
            "dealership_id": dealership_id,
            "make": "Volkswagen",
            "vin": "WVWZZZ3CZKE042313",
            "report_type": "outvin",
            "report_label": "OEM Spec Decode",
            "status": "failed",
            "cost_zar": 0,                        # not billed on failure
            # NO billing_charge_cents stamped — failed orders never
            # touch _recompute_wallet (verified vin_reports.py:403-414)
            "billed": False,
            "ordered_at": ordered,
            "ordered_by_name": ordered_by_name,
            "completed_at": completed,
            "error": "Provider API key not configured",
            "result_data": None,
            "seed": True,
        })
        print(f"[vin_reports] created: {failed_id} (outvin · failed · not billed)")


# ------------------------------------------------------------------ #
# Rewards seed (Phase 4b). 4 earn rows + 1 historical redemption     #
# (with a matching spend ledger row) so dealer1's rewards screen     #
# renders with a non-trivial balance, ledger, and history.           #
#                                                                    #
# Backend constants (server.py:263-266, verified 2026-09-08):        #
#   REWARD_POINTS_PER_VOUCHER = 50    (Dave's brief assumed 100)     #
#   REWARD_VOUCHER_VALUE_ZAR  = 500   (Dave's brief assumed R100)    #
# Values re-scaled to hit the same NARRATIVE (balance = 150, one     #
# past redemption, redemption-eligible for the E2E flow).            #
# ------------------------------------------------------------------ #
async def _seed_rewards(db, dealership_id: str, dealer_id: str) -> None:
    # The primary seed flow's `dealer_id` param is the dealership creator
    # (dave@tradeapp.co.za). Rewards must attach to dealer1@ specifically
    # since that's the E2E test account (see /app/memory/test_credentials.md).
    dealer1 = await db.users.find_one(
        {"email": "dealer1@test.tradeapp.co.za"},
        {"_id": 0, "id": 1},
    )
    if not dealer1:
        print("[rewards] SKIP — dealer1@test.tradeapp.co.za not found (yet)")
        return
    dealer1_id = dealer1["id"]
    now = datetime.now(timezone.utc)
    suffix = dealership_id[:8]

    # 4 earn rows summing to +200, minus 1 historical -50 spend = +150 net.
    ledger_rows = [
        {
            "id": f"seed-ledger-1-{suffix}",
            "user_id": dealer1_id,
            "dealership_id": dealership_id,
            "type": "referral_earn",
            "delta": 50,
            "referral_of_reference": "SEED-REF-01",
            "referral_of_user_id": None,
            "note": "Referred dealer signed up",
            "at": (now - timedelta(days=14)).isoformat(),
            "seed": True,
        },
        {
            "id": f"seed-ledger-2-{suffix}",
            "user_id": dealer1_id,
            "dealership_id": dealership_id,
            "type": "adjust",
            "delta": 50,
            "note": "Admin adjustment · Vehicle priced bonus",
            "granted_by_admin_id": "seed_script",
            "granted_by_admin_email": "seed_script",
            "at": (now - timedelta(days=10)).isoformat(),
            "seed": True,
        },
        {
            "id": f"seed-ledger-3-{suffix}",
            "user_id": dealer1_id,
            "dealership_id": dealership_id,
            "type": "adjust",
            "delta": 50,
            "note": "Admin adjustment · Deal completed bonus",
            "granted_by_admin_id": "seed_script",
            "granted_by_admin_email": "seed_script",
            "at": (now - timedelta(days=5)).isoformat(),
            "seed": True,
        },
        {
            "id": f"seed-ledger-4-{suffix}",
            "user_id": dealer1_id,
            "dealership_id": dealership_id,
            "type": "adjust",
            "delta": 50,
            "note": "Admin adjustment · Cover placement bonus",
            "granted_by_admin_id": "seed_script",
            "granted_by_admin_email": "seed_script",
            "at": (now - timedelta(days=2)).isoformat(),
            "seed": True,
        },
    ]

    seed_redemption_id = f"seed-redemption-1-{suffix}"
    seed_spend_id = f"seed-ledger-spend-1-{suffix}"

    for row in ledger_rows:
        existing = await db.reward_ledger.find_one({"id": row["id"], "seed": True})
        if existing:
            print(f"[rewards.ledger] exists (idempotent skip): {row['id']}")
            continue
        await db.reward_ledger.insert_one(row)
        print(f"[rewards.ledger] created: {row['id']} · {row['type']} {row['delta']:+d}")

    # Historical redemption + matching spend ledger row (20 days ago).
    existing_r = await db.reward_redemptions.find_one({"id": seed_redemption_id, "seed": True})
    if existing_r:
        print(f"[rewards.redemption] exists (idempotent skip): {seed_redemption_id}")
    else:
        info = {}
        # Look up dealer for the display fields on the redemption row.
        u = await db.users.find_one({"id": dealer1_id}, {"_id": 0, "dealer_info": 1, "email": 1})
        if u:
            info = u.get("dealer_info") or {}
        rdoc = {
            "id": seed_redemption_id,
            "user_id": dealer1_id,
            "user_name": (f"{info.get('first_name','')} {info.get('last_name','')}".strip()) or None,
            "user_email": (u or {}).get("email"),
            "user_job_title": info.get("job_title"),
            "dealership_id": dealership_id,
            "requested_email": (u or {}).get("email"),
            "points_cost": 50,
            "voucher_value_zar": 500,
            "voucher_provider": "Takealot",
            "status": "delivered",
            "voucher_code": "SEED-TAKEALOT-0001",
            "admin_note": "Seed redemption (historical)",
            "actioned_by_admin_id": "seed_script",
            "actioned_at": (now - timedelta(days=19)).isoformat(),
            "requested_at": (now - timedelta(days=20)).isoformat(),
            "seed": True,
        }
        await db.reward_redemptions.insert_one(rdoc)
        print(f"[rewards.redemption] created: {seed_redemption_id} (R500 Takealot, delivered)")

    existing_s = await db.reward_ledger.find_one({"id": seed_spend_id, "seed": True})
    if existing_s:
        print(f"[rewards.ledger] exists (idempotent skip): {seed_spend_id}")
    else:
        await db.reward_ledger.insert_one({
            "id": seed_spend_id,
            "user_id": dealer1_id,
            "dealership_id": dealership_id,
            "type": "spend",
            "delta": -50,
            "redemption_id": seed_redemption_id,
            "note": "Voucher redemption request → seeded",
            "at": (now - timedelta(days=20)).isoformat(),
            "seed": True,
        })
        print(f"[rewards.ledger] created: {seed_spend_id} · spend -50 (matches historical redemption)")


# ------------------------------------------------------------------ #
# Suppliers seed (Phase 4a). 3 recon suppliers on TradeAPP Test      #
# Dealer. Categories use REAL RECON_CATEGORIES enum values from      #
# routes/suppliers.py:53. Idempotent via {seed: true, name} lookup.  #
# ------------------------------------------------------------------ #
_SEED_SUPPLIERS = [
    {
        "id_suffix": "1",
        "name": "Ace Auto Paint",
        "contact_name": "Fikile M.",
        "contact_phone": "+27110000101",
        "categories": ["Bodywork"],
    },
    {
        "id_suffix": "2",
        "name": "Detail Kings",
        "contact_name": "Tumi R.",
        "contact_phone": "+27110000102",
        # "detailing" isn't in the RECON_CATEGORIES enum — closest match is
        # "Valet" (interior/exterior cleaning). Confirmed in
        # routes/suppliers.py:53-61.
        "categories": ["Valet"],
    },
    {
        "id_suffix": "3",
        "name": "Precision Mechanical",
        "contact_name": "Willem J.",
        "contact_phone": "+27110000103",
        "categories": ["Mechanical", "Tyres"],
    },
]


async def _seed_suppliers(db, dealership_id: str, dealer_id: str) -> None:
    suffix = dealership_id[:8]
    for s in _SEED_SUPPLIERS:
        sid = f"seed-supplier-{s['id_suffix']}-{suffix}"
        existing = await db.suppliers.find_one({"id": sid, "seed": True})
        if existing:
            print(f"[suppliers] exists (idempotent skip): {sid} ({s['name']})")
            continue
        doc = {
            "id": sid,
            "dealership_id": dealership_id,
            "name": s["name"],
            "contact_name": s["contact_name"],
            "contact_phone": s["contact_phone"],
            "categories": list(s["categories"]),
            "created_at": now_utc(),
            "created_by": dealer_id,
            "updated_at": now_utc(),
            "deleted_at": None,
            "seed": True,
        }
        await db.suppliers.insert_one(doc)
        print(f"[suppliers] created: {sid} ({s['name']} · {', '.join(s['categories'])})")


# ------------------------------------------------------------------ #
# Cover seed — a SECOND dealership + dealer with FOUR priced         #
# submissions that dealer1 (on the primary dealership) can cover:    #
#   • Legacy:  seed-sub-cover-target-<suffix>    (Audi A3 35 TFSI)   #
#   • Target1: seed-sub-cover-target-1-<suffix>  (Audi A3 30 TFSI)   #
#   • Target2: seed-sub-cover-target-2-<suffix>  (BMW 118i)          #
#   • Target3: seed-sub-cover-target-3-<suffix>  (VW Golf 8 GTI)     #
# Each is idempotent via {id, seed: true}: re-running the seed will  #
# NOT clobber existing dealer1 covers on any of these subs.          #
# ------------------------------------------------------------------ #
async def _seed_cover_targets(db) -> None:
    d2_name = "Test Dealer 2"
    existing = await db.dealerships.find_one({"name": d2_name})
    if existing:
        d2_id = existing["id"]
    else:
        d2_id = str(uuid.uuid4())
        await db.dealerships.insert_one({
            "id": d2_id, "name": d2_name,
            "address": "2 Test Rd, Cape Town, 8001",
            "company_reg_no": "2021/000002/07", "vat_no": "4820000002",
            "active": True,
            "accounts_contact": {"name": None, "phone": None, "email": None},
            "wallet_balance_cents": 0, "wallet_credits_cents": 0,
            "wallet_usage_cents": 0, "wallet_refunds_cents": 0,
            "created_at": now_utc(), "created_by_admin_id": "seed_script",
        })
        print(f"[dealership2] created: {d2_id}")

    d2_email = "dealer2@test.tradeapp.co.za"
    existing_u = await db.users.find_one({"email": d2_email})
    d2_user_id = existing_u["id"] if existing_u else str(uuid.uuid4())
    referral_code = (existing_u.get("referral_code") if existing_u else None) or await _new_referral_code(db)
    u = {
        "id": d2_user_id, "email": d2_email,
        "password_hash": hash_password(os.environ.get("TRADEAPP_TEST_DEALER_PASSWORD", "")),
        "role": "dealer", "active": True, "archived_at": None,
        "agreement_accepted_at": now_utc(),
        "dealer_info": {"first_name": "Cover", "last_name": "Two", "phone": "+27200000000", "id_number": None, "job_title": "Sales"},
        "company_info": {"company_name": d2_name, "company_address": "2 Test Rd, Cape Town", "company_reg_no": "2021/000002/07", "vat_no": "4820000002"},
        "dealership_id": d2_id, "is_pricing_agent": False,
        "referral_code": referral_code, "referred_by_user_id": None, "referred_by_code": None, "sa_id_number": None,
        "created_at": existing_u.get("created_at") if existing_u else now_utc(),
        "updated_at": now_utc(), "created_by_admin_id": "seed_script",
    }
    if existing_u:
        await db.users.update_one({"id": d2_user_id}, {"$set": u})
        print(f"[dealer2] updated: {d2_email}")
    else:
        await db.users.insert_one(u)
        print(f"[dealer2] created: {d2_email}")

    now = datetime.now(timezone.utc)
    tiny_photo = _test_photo("TEST COVER VEHICLE")
    suffix = d2_id[:8]

    # -------- Legacy target (kept for backwards compat) --------
    legacy_id = f"seed-sub-cover-target-{suffix}"
    existing_legacy = await db.submissions.find_one({"id": legacy_id, "seed": True})
    if existing_legacy:
        print(f"[cover-target] legacy exists (idempotent skip): {legacy_id}")
    else:
        await db.submissions.insert_one({
            "id": legacy_id, "reference": "TA-COVER-01",
            "dealer_id": d2_user_id, "dealership_id": d2_id,
            "make": "Audi", "model": "A3", "derivative": "35 TFSI S line",
            "make_name": "Audi", "model_name": "A3", "derivative_name": "35 TFSI S line",
            "fuel_type": "Petrol", "transmission": "Automatic",
            "colour": "Mythos Black", "vin": "WAUZZZ8V1KA000301", "engine_number": "SEEDENG301",
            "year_of_production": 2022, "year_registered": 2022,
            "mileage": 51200,
            "mechanical_condition": 8, "cosmetic_condition": 8, "interior_condition": 8, "history_condition": 7,
            "photos": {"front": tiny_photo, "driver_side": "", "passenger_side": "", "rear": "", "interior": ""},
            "billing_accepted": True, "unseen": False,
            "status": "priced",
            "price": 250000, "priced_at": (now - timedelta(days=1)).isoformat(),
            "priced_by": "seed_script", "dealer_offer": 240000,
            "created_at": (now - timedelta(days=2)).isoformat(),
            "submitted_at": (now - timedelta(days=2)).isoformat(),
            "seed": True,
        })
        print(f"[cover-target] created legacy: {legacy_id} (priced R2500,00)")

    # -------- Three fresh targets for re-runnable tests --------
    # Each carries BOTH the mobile-era `make/model/derivative` fields and
    # the web-era `make_name/model_name/derivative_name` fields so the
    # cover-list projection in backend/routes/cover.py (which selects the
    # `_name` variants) renders a real make/model in the UI.
    targets = [
        {
            "id": f"seed-sub-cover-target-1-{suffix}",
            "reference": "TA-COVER-02",
            "make_": "Audi", "model_": "A3", "derivative_": "30 TFSI",
            "colour": "Nardo Grey",
            "vin": "WAUZZZ8V1KA000401", "engine_number": "SEEDENG401",
            "year_of_production": 2023, "year_registered": 2023,
            "mileage": 42000,
            "price": 260000, "dealer_offer": 250000,
            "priced_delta_days": 3,
        },
        {
            "id": f"seed-sub-cover-target-2-{suffix}",
            "reference": "TA-COVER-03",
            "make_": "BMW", "model_": "1 Series", "derivative_": "118i M Sport",
            "colour": "Alpine White",
            "vin": "WBA1S51050V000402", "engine_number": "SEEDENG402",
            "year_of_production": 2021, "year_registered": 2022,
            "mileage": 55000,
            "price": 240000, "dealer_offer": 230000,
            "priced_delta_days": 2,
        },
        {
            "id": f"seed-sub-cover-target-3-{suffix}",
            "reference": "TA-COVER-04",
            "make_": "Volkswagen", "model_": "Golf 8", "derivative_": "GTI",
            "colour": "Kings Red",
            "vin": "WVWZZZAUZKW000403", "engine_number": "SEEDENG403",
            "year_of_production": 2024, "year_registered": 2024,
            "mileage": 38000,
            "price": 465000, "dealer_offer": 450000,
            "priced_delta_days": 1,
        },
    ]

    for t in targets:
        existing_t = await db.submissions.find_one({"id": t["id"], "seed": True})
        if existing_t:
            print(f"[cover-target] exists (idempotent skip): {t['id']}")
            continue
        priced_at = (now - timedelta(days=t["priced_delta_days"])).isoformat()
        created_at = (now - timedelta(days=t["priced_delta_days"] + 1)).isoformat()
        await db.submissions.insert_one({
            "id": t["id"], "reference": t["reference"],
            "dealer_id": d2_user_id, "dealership_id": d2_id,
            # Duplicate both naming conventions so both mobile and web
            # projections render the make/model correctly.
            "make": t["make_"], "model": t["model_"], "derivative": t["derivative_"],
            "make_name": t["make_"], "model_name": t["model_"], "derivative_name": t["derivative_"],
            "fuel_type": "Petrol", "transmission": "Automatic",
            "colour": t["colour"],
            "vin": t["vin"], "engine_number": t["engine_number"],
            "year_of_production": t["year_of_production"],
            "year_registered": t["year_registered"],
            "mileage": t["mileage"],
            "mechanical_condition": 8, "cosmetic_condition": 8,
            "interior_condition": 8, "history_condition": 7,
            "photos": {"front": tiny_photo, "driver_side": "", "passenger_side": "", "rear": "", "interior": ""},
            "billing_accepted": True, "unseen": False,
            "status": "priced",
            "price": t["price"],
            "priced_at": priced_at,
            "priced_by": "seed_script",
            "dealer_offer": t["dealer_offer"],
            "created_at": created_at,
            "submitted_at": created_at,
            "seed": True,
        })
        print(f"[cover-target] created: {t['id']} ({t['make_']} {t['model_']} · R{t['price']:,})")


# ------------------------------------------------------------------ #
# Stock seed — 1 active + 1 sold-recently, idempotent via seed:true. #
# ------------------------------------------------------------------ #
async def _seed_stock(db, dealership_id: str, dealer_id: str) -> None:
    now = datetime.now(timezone.utc)
    items = [
        {
            "id": f"seed-stock-active-{dealership_id[:8]}",
            "dealership_id": dealership_id,
            "dealer_id": dealer_id,
            "submission_id": None,
            "stock_number": "TA-STK-001",
            "target_sell_price_zar": 305000,
            "year": 2022,
            "make_name": "Audi",
            "model_name": "A3",
            "derivative_name": "35 TFSI",
            "mm_code": None,
            "mileage": 55200,
            "vin": "WAUZZZ8V1KA000101",
            "colour": "Glacier White",
            "condition_score": 8,
            "my_offer_price_zar": 265000,
            "sold": False,
            "sold_at": None, "sale_price_zar": None, "recon_cost_zar": None,
            "buyer_name": None, "buyer_notes": None, "days_to_sell": None,
            "created_at": (now - timedelta(days=18)).isoformat(),
            "updated_at": (now - timedelta(days=18)).isoformat(),
            "seed": True,
        },
        {
            "id": f"seed-stock-sold-{dealership_id[:8]}",
            "dealership_id": dealership_id,
            "dealer_id": dealer_id,
            "submission_id": None,
            "stock_number": "TA-STK-002",
            "target_sell_price_zar": 199000,
            "year": 2020,
            "make_name": "BMW",
            "model_name": "1 Series",
            "derivative_name": "118i M Sport",
            "mm_code": None,
            "mileage": 78400,
            "vin": "WBA1S51050V000202",
            "colour": "Mineral Grey",
            "condition_score": 7,
            "my_offer_price_zar": 165000,
            "sold": True,
            "sold_at": (now - timedelta(days=4)).isoformat(),
            "sale_price_zar": 195000,
            "recon_cost_zar": 8000,
            "buyer_name": "Walk-in customer",
            "buyer_notes": "Phase 2b seed item — sold as-is",
            "days_to_sell": 26,
            "created_at": (now - timedelta(days=30)).isoformat(),
            "updated_at": (now - timedelta(days=4)).isoformat(),
            "seed": True,
        },
    ]
    for it in items:
        existing = await db.stock_items.find_one({"id": it["id"], "seed": True})
        if existing:
            print(f"[stock] exists (idempotent skip): {it['id']}")
            continue
        await db.stock_items.insert_one(it)
        print(f"[stock] created: {it['id']} sold={it['sold']}")


if __name__ == "__main__":
    try:
        asyncio.run(main())
    except Exception as e:
        print(f"Seed failed: {type(e).__name__}: {e}", file=sys.stderr)
        sys.exit(1)
