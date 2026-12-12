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

## Release notes

<!-- Anything dealers or admins will notice. Leave blank for internal changes. -->

## Living technical documentation

- [ ] Reviewed [technical reference index](../docs/architecture/technical-reference.md); updated affected documents, diagrams, version/history and code baseline, or explained why no documentation changes are needed.
- [ ] Clearly separated verified code, live configuration evidence and proposals; no secrets or customer records included.

<!-- List impacted docs or explain no impact. -->
