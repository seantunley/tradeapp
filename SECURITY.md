# Security policy

## Reporting a vulnerability

Please do not open a public issue. Contact the repository owner privately (GitHub: @seantunley) with:

- what you found and where (URL, endpoint or screen),
- steps to reproduce,
- the impact you believe it has.

We acknowledge reports within 2 business days and aim to fix critical issues within 7 days. Please give us
reasonable time to fix an issue before disclosing it.

## Supported versions

Only the latest release is supported. Mobile builds older than the minimum version set on the server are asked to
update before they can be used.

## How this project handles security

- Every change goes through a pull request with automated checks (tests, secret scanning, dependency audit).
- Dependabot opens pull requests for vulnerable dependencies.
- Secrets live only in the hosting platforms' encrypted variables, never in this repository.
