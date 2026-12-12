# Cloudflare and object storage — public-safe architecture summary

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

The edge routes application traffic to the frontend or API and protects origins using server-side authentication. Private object storage is accessed by authorized backend operations, not public object URLs. The detailed deployed Worker configuration, endpoint names, binding inventory, identifiers, rate-limit policy, and storage inspection are not published here.

```mermaid
flowchart TD
 U[Client] --> E[Edge routing and policy]
 E --> V[Frontend]
 E --> A[API]
 A --> D[(PostgreSQL)]
 A --> O[(Private encrypted object storage)]
```

## Engineering and recovery boundaries

The repository [origin rollout](../cloudflare-origin-rollout.md), [security](security-architecture.md), [PWA](pwa-architecture.md), [media](media-architecture.md) and [recovery](disaster-recovery.md) documents explain the code contracts. Preserve private API caching rules, route authorization, object encryption and coordinated credential rotation. Worker settings and actual origin enforcement must be checked privately against the deployed revision. Do not infer zone policy or bucket absence from unavailable connector permissions. EU object jurisdiction was corroborated historically; actual bucket access, lifecycle and restore coverage require current private verification.

## Evidence ownership

Record exact deployed settings, limits, provider identities and operational test results in restricted operator evidence, not Git. No new provider inspection, transfer of a private report, deployment or recovery test is claimed. Previous public commit exposure must be reviewed separately; this replacement is not history removal.
