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
