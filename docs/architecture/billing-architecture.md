# Billing architecture — supersession notice

## Development hosting on 31 December 2026

AWS development runs the test organisation on a private Cape Town Lago stack with an independent Redis and PostgreSQL store. Signed billing callbacks remain isolated. Seller details are labelled for testing. Payment processing and real invoice delivery stay outside this development workflow.

[Current architecture, verification and recovery](../modules/aws-development.md) · [#1653](https://github.com/seantunley/tradeapp/issues/1653)

## Earlier reference and implementation details

> **Historical baseline — 9 December 2026; not yet re-verified against current main (12 December 2026).** Do not treat this reference as a current deployment or business-rule certification. Reconciliation is tracked in [#909](https://github.com/seantunley/tradeapp/issues/909).

This reference describes the retired pre-Lago design at the 9 December baseline, not the active billing contract. The proposed replacement was superseded by the Lago billing work tracked in [#862](https://github.com/seantunley/tradeapp/issues/862). [PR #908](https://github.com/seantunley/tradeapp/pull/908) supplies the intended canonical `docs/architecture/billing.md`; it was open at the 12 December check. Until that merges, consult current source and the reviewed billing PRs, not the old proposal. This compatibility notice preserves existing inbound links without creating a competing billing reference. Rewards and advertising have their own [rewards](rewards-architecture.md) and [advertising](advertising-architecture.md) references.
