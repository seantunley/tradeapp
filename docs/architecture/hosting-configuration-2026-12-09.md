# Hosted development — public-safe architecture summary

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

Historical inspection covered Railway, Vercel, Neon and Cloudflare. Private provider identifiers, deployment revisions, endpoints, account/project names, resource sizing, exact provider configuration and deployed variable presence are intentionally omitted. Do not use this page as a live configuration or recovery vault.

```mermaid
flowchart LR
 C[Clients] --> E[Cloudflare edge]
 E --> W[Vercel web]
 E --> A[Railway API]
 A --> N[(Neon PostgreSQL)]
 A --> R[(Private R2)]
```

## Code and deployment contracts

Build and application configuration contracts live in [deployment](deployment-and-release.md), [configuration register](configuration-register.md), [database](database-architecture.md), [media](media-architecture.md) and [recovery](disaster-recovery.md). Compare the actual deployed revision, required checks, resource configuration, readiness, origin policy and recovery prerequisites in the restricted operator record before release. Readiness is not liveness or proof of disaster recovery. A repository merge alone does not prove deployment.

## Evidence ownership

The private technical pack is the client architecture backup; detailed provider observations and recovery custody belong in the private reports store. Public Git holds engineering contracts only. No private copy or new provider verification is claimed; past public commit exposure needs a separately authorized review.
