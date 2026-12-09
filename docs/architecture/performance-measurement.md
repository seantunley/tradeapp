# PERF-10 measurement protocol

Use the same lockfile, Node version, platform and build flags on baseline and candidate commits, in separate working trees. Never compare a development bundle against a minified export.

```sh
cd mobile
yarn install --frozen-lockfile
yarn build:web
yarn measure:web > /tmp/tradeapp-web-export.json
npx jest --ci __tests__/boardPerformanceBaseline.test.ts
```

The export analyzer reports raw size and deterministic gzip/Brotli estimates for JavaScript, CSS and HTML, plus asset groups and largest files. These are not measured request bytes, compression settings, initial chunk costs, or real-user latency. Record the Git SHA alongside each report. The synthetic 1,000-row test compares equivalent chip counts; it is not a React render or a production benchmark.

For actual device acceptance: profile the same seeded dealership in desktop Chrome and a mobile device; capture cold load, warm navigation, React commit count/duration and browser long tasks. Include 1,000 rows, filtering, scroll, keyboard navigation and expanding a detail row. Export only aggregate timings and redacted resource-size data. Retain originals, existing visual design and keyboard semantics. Use a separate virtualization PR only after measuring the list, and compare DOM/render counts and input-to-paint. Do not use production customer data, screenshot trace bodies or session tokens.

No bundle target or virtualized implementation is claimed by this PR. #700 supplies the measured single-pass count candidate; browser/device evidence remains the release gate.

## Reproducible isolated evidence campaign

The separate Performance acceptance evidence workflow compares the pinned pre-performance main `7f4dd8cc5cb00583186e71567c43f6e9a03ce164` with the exact candidate head. Both use Node 22, locked dependencies, identical Expo environment flags, production exports, a disposable PostgreSQL 18 database and Chromium. The local-only harness seeds 1,000 vehicles and uses real application authorization/routes, with all external HTTP blocked. No live environment, secret, cloud origin, customer record, HAR, screenshot or trace is used. Startup background jobs and service worker are deliberately excluded; the controlled hosted, PWA and native gates remain separate. The artifact contains build byte estimates and individual aggregate-only journey measurements with sample sufficiency, resource timing counts/bytes, long tasks and Chromium heap approximation. Browser timings include automation overhead; report unmet targets rather than silently passing them. P95 requires >=20 and P99 >=100 successful samples. The five cold samples are exploratory only. If the harness fails, the failed cohort and partial evidence are retained; no target is certified. Run on #753/this acceptance PR only, or manual workflow dispatch on a trusted branch. No required CI checks are removed or changed.

The harness uses ephemeral loopback HTTPS so Chromium can accept the real `__Host` Secure/HttpOnly session cookie; TLS verification is bypassed **only within that disposable browser context**. Browser request interception blocks external hosts and disables the HTTP cache. Interpret warm measurements as application memory/state reuse, not browser HTTP cache or PWA service-worker performance.

### Representative PostgreSQL plans

The isolated evidence workflow also executes the real read routes against 10,000 synthetic cars across ten dealerships and 20,000 cover offers in a separate disposable loopback schema. Existing unique/query index installers and ANALYZE establish representative index/statistics state. The observer runs EXPLAIN (ANALYZE, BUFFERS, FORMAT JSON) on actual emitted scoped SELECTs with their original bound parameters, capped at 60 statements per route. The artifact contains sanitized node types, estimated/actual rows, loops, timings, buffers, query counts and response bytes; no raw SQL, values or records. The extra EXPLAIN executions are separate from browser measurements and must not be interpreted as API wall time. Reject incomplete plans, unexpected scans or large parameter/planning costs in review. No real database, schema or migration changes.
