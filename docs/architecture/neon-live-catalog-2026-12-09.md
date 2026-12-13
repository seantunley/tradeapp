# PostgreSQL architecture — public-safe observation summary

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

The dated inspection established the PostgreSQL-backed document-store architecture. Detailed physical catalog, provider identifiers, endpoint information, relation sizes, privileges, index/trigger DDL, capacity and recovery configuration are deliberately excluded from the public repository. This page is not a backup or current inventory.

```mermaid
flowchart LR
 A[API and background jobs] --> D[PostgreSQL document store]
 D --> G[Audit and integrity controls]
 D --> R[Recovery and restore]
```

## Engineering contract

See [database architecture](database-architecture.md), [source collection register](database-collection-register.md), [audit](audit-and-logging.md), and [recovery](disaster-recovery.md). Use source-defined schema and indexes as engineering references. Independently verify effective application role, TLS, isolation, migration state and backups in a restricted operating record. Verify database/object/key recovery together; provider retained history is not an independent backup. Do not infer live state from the source or publish catalog queries/results in Git.

## Evidence ownership

The private technical pack and restricted operator evidence store are the destination for detailed provider observations and recovery material. No private transfer or renewed inspection is claimed here. The public summary replaces the detailed snapshot on the branch tip; previous public commits may still contain it and require a separate owner-authorized exposure assessment. No credentials were recorded in the original inspection.
