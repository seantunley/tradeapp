## What and why

<!-- One or two sentences. Title must follow Conventional Commits: feat: / fix: / sec: / chore: / docs: ... -->

## How it was tested

<!-- Commands run, screens checked, test accounts used (never real customer data). -->

## Security checklist

- [ ] Every new or changed endpoint checks who the caller is **and** that they may act on this specific record (own dealership, role).
- [ ] Pricing agents can still only *read* other dealerships' submissions, never change them.
- [ ] No secrets, keys, passwords or customer data in code, tests, logs or screenshots.
- [ ] User input is validated (types, sizes, allowed values); uploads have size limits.
- [ ] New personal data is covered by the privacy policy and retention rules.
- [ ] New dependencies are pinned and from a trusted source.

## Database migration

<!-- Does this PR add or change a table or an index? The "schema-migration" check lists them. If it does, before
merging run the owner job in development from this head, then the restricted check (docs/architecture/
deployment-and-release.md, Schema changes), and replace the line below with the one the check prints:
"Owner job: done in development for shape <hash>". A later commit that changes the shape needs a new line. -->
Owner job: none

## Release notes

<!-- Anything dealers or admins will notice. Leave blank for internal changes. -->

## Living technical documentation

- [ ] Reviewed [technical reference index](../docs/architecture/technical-reference.md); updated affected documents, diagrams, version/history (history rows in `docs/history/pending/<branch>.tsv`) and code baseline, for changed module source; new modules have a reference and registry/index entry.
- [ ] Clearly separated verified code, live configuration evidence and proposals; no secrets or customer records included.

<!-- List impacted docs or explain no impact. -->


## Independent technical documentation review

- [ ] Compared changed source with affected route, schema, configuration and event contracts.
- [ ] Checked diagram topology/order, process/storage and security/tenant boundaries.
- [ ] Checked retries, partial failures, rollback, observability, performance and cost.
- [ ] Distinguished source/default evidence, dated provider observations and unverified assumptions.
- [ ] Rejected thin/generic prose; new modules have complete dedicated references and registry/index links.
- [ ] Checked historical baseline debt; no self-approval or unreviewed policy weakening.

<!-- Reviewer records actual evidence on the reviewed head; author-ticked boxes are not approval. -->
