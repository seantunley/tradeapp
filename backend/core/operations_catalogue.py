"""Every service the operations console knows about, declared once (#96). Adding a service as TradeAPP grows is one
entry here: the console lists it, places it in the topology from `depends_on`, and shows it as "planned" with what
it still needs until it is switched on (`enabled_by`, an environment variable) and probed (OPS_HEALTH_ENDPOINTS,
see operations_registry). Nothing is shown healthy that isn't measured."""
from __future__ import annotations

import os

from core import aws_development as dev

# group: where it sits in the topology (clients -> edge -> app -> data -> providers). measured_by: the providers
# (core.ops_telemetry.PROVIDERS names) whose measured calls give the service its status.
CATALOGUE: tuple[dict, ...] = (
    {"id": "web", "name": "Web app", "group": "clients", "depends_on": ["api"]},
    {"id": "mobile", "name": "Android and iOS apps", "group": "clients", "depends_on": ["api"]},
    {"id": "edge", "name": "Edge zone probe", "group": "edge", "depends_on": ["api"],
     "enabled_by": "CLOUDFLARE_ZONE_ID", "needs": "Confirm edge routing and configure its monitoring signal"},
    {"id": "api", "name": "API (FastAPI)", "group": "app",
     "depends_on": ["database", "storage", "vehicle_reports", "authentication", "email", "push", "ai"]},
    {"id": "background_jobs", "name": "Background jobs", "group": "app", "depends_on": ["database"]},
    {"id": "database", "name": "PostgreSQL (primary)", "group": "data", "depends_on": []},
    {"id": "replication", "name": "Database replica (HA)", "group": "data", "depends_on": ["database"],
     "enabled_by": "OPS_HA_ENABLED", "needs": "A streaming replica and failover (HA target, docs/architecture/ha-target.md)"},
    {"id": "secondary_host", "name": "Secondary API host (HA)", "group": "app", "depends_on": ["database"],
     "enabled_by": "OPS_HA_ENABLED", "needs": "A second API instance in another zone behind the edge"},
    {"id": "backups", "name": "Backups and restore checks", "group": "data", "depends_on": ["database"],
     "enabled_by": "OPS_BACKUP_STATUS_URL", "needs": "Connect the read-only recovery account and verify a restore"},
    {"id": "storage", "name": "File storage", "group": "data", "depends_on": [], "measured_by": ["Storage", "File storage SDK"]},
    {"id": "authentication", "name": "Sign-in, passkeys and MFA", "group": "app", "depends_on": ["database"]},
    {"id": "webhooks", "name": "Inbound webhooks", "group": "providers", "depends_on": ["api"]},
    {"id": "vehicle_reports", "name": "Vehicle data (Kredo, TransUnion, OEM)", "group": "providers", "depends_on": [],
     "measured_by": ["Kredo", "TransUnion", "CarTrust", "AutoTrader", "Cars.co.za", "OutVIN", "Land Rover OSH", "MB Tools",
                     "VIN Request"],
     # A provider without its settings makes no calls: the card says "not configured" instead of leaving it out (#368).
     "setup": {"OutVIN": ("OUTVIN_USERNAME", "OUTVIN_PASSWORD")}},
    {"id": "email", "name": "E-mail", "group": "providers", "depends_on": [],
     "measured_by": ["Postmark", "E-mail", "Postmark check"]},
    {"id": "push", "name": "Push notifications", "group": "providers", "depends_on": [],
     "measured_by": ["Google (FCM)", "Apple Push"]},
    {"id": "ai", "name": "AI analysis", "group": "providers", "depends_on": [], "measured_by": ["OpenAI", "Anthropic"]},
    {"id": "external_monitor", "name": "External uptime monitor", "group": "edge", "depends_on": ["api"],
     "enabled_by": "OPS_EXTERNAL_MONITOR_URL", "needs": "An outside monitor watching /api/operations/live"},
)

IDS = tuple(s["id"] for s in CATALOGUE)


def _on(value: str | None) -> bool:
    """A yes/no switch: only 1, true, yes or on (any case) switch it on; "false", "0" or a typo leave it off."""
    return (value or "").strip().lower() in ("1", "true", "yes", "on")


def _switches() -> dict:
    """The catalogue's switches, read by name so every variable the code reads is listed (tests/test_env_example).
    A new `enabled_by` needs its line here and in .env.example."""
    return {"CLOUDFLARE_ZONE_ID": os.getenv("CLOUDFLARE_ZONE_ID"), "OPS_HA_ENABLED": _on(os.getenv("OPS_HA_ENABLED")),
            "OPS_BACKUP_STATUS_URL": os.getenv("OPS_BACKUP_STATUS_URL") or os.getenv("RECOVERY_BUCKET"),
            "OPS_EXTERNAL_MONITOR_URL": os.getenv("OPS_EXTERNAL_MONITOR_URL")}


def planned(service: dict) -> bool:
    """Declared, but what it needs isn't switched on yet (for example HA before the replica exists)."""
    if not service.get("enabled_by"):
        return False
    switches = _switches()
    assert service["enabled_by"] in switches, f"add {service['enabled_by']} to _switches()"
    return not switches[service["enabled_by"]]


def topology(statuses: dict[str, dict]) -> dict:
    """Nodes with their live status (or planned) and edges from depends_on, for the topology view."""
    nodes = []
    for s in CATALOGUE:
        live = statuses.get(s["id"]) or {}
        status = "planned" if planned(s) else live.get("status", "unknown")
        nodes.append({"id": s["id"], "name": s["name"], "group": s["group"], "status": status,
                      "source": live.get("source") or ("not built yet" if status == "planned" else "not monitored"),
                      **({"recovery": live["recovery"]} if s["id"] == "backups" and "recovery" in live else {}),
                      **({"providers": s["measured_by"]} if s.get("measured_by") else {}),
                      **({"needs": s["needs"]} if status == "planned" else {})})
    edges = [{"from": s["id"], "to": d} for s in CATALOGUE for d in s["depends_on"]]
    if dev.active():
        evidence = dev.evidence()
        labels = {"api": "FastAPI · AWS Cape Town", "edge": "Cloudflare Tunnel", "database": "RDS · PostgreSQL 18",
                  "storage": "Cloudflare R2 · primary", "replication": "Streaming replica · not configured",
                  "secondary_host": "Railway · cold recovery", "backups": "S3 Cape Town and Neon Frankfurt",
                  "email": "Email · test recipient only", "push": "Device delivery · paused"}
        for node in nodes:
            node["name"] = labels.get(node["id"], node["name"])
            if node["id"] in ("secondary_host", "replication", "push"):
                node.update(status="planned", source="No automatic failover" if node["id"] != "push" else "Push delivery disabled")
            if node["id"] == "edge":
                node.pop("needs", None)
                node.update(status="failed" if evidence.get("tunnel") is False else "unknown",
                            source="Tunnel process running · zone metrics unavailable" if evidence.get("tunnel")
                            else "Check the Cloudflare Tunnel service")
            if node["id"] == "backups":
                node.pop("needs", None)
                node.update(status="degraded" if evidence.get("matched") else "unknown",
                            source="See Backup NOC for readback and restore times. Manual recovery only.")
        for identifier, name, group, field in (
            ("operations_db", "RDS · Operations", "data", None), ("valkey", "Valkey · TLS", "data", None),
            ("lago", "Lago · test billing", "app", "lago"), ("market", "Market worker", "app", "market"),
            ("notifications", "Test notifications", "app", "notifications")):
            up = evidence.get(field)
            nodes.append({"id": identifier, "name": name, "group": group,
                          "status": "failed" if up is False else "unknown",
                          "source": "Process running · check workload separately" if up else
                          "Check service and telemetry" if field else "Check the API readiness and Operations store"})
            edges.append({"from": "api", "to": identifier})
    return {"nodes": nodes, "edges": edges}
