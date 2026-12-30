# Ava voice preview

TradeAPP Engineering maintains the temporary development demo for #1630. It is a practice call for a fictional vehicle. The anonymous visitor cannot open the signed-in inspection, load a vehicle or save findings.

## Path through the demo

```mermaid
flowchart LR
  Preview[Opt-in website link] --> Page[Separate voice page]
  Page --> Check[Managed browser check]
  Check --> Start[Start and allow microphone]
  Start --> Gate[Validate origin, offer and token]
  Gate --> Limit[Reserve a start on private volume]
  Limit --> Voice[Create supervised guided call]
  Voice -->|Audio only| Page
  Voice --> Timer[Close on end or deadline]
  Timer -->|Confirmed closure| Limit
```

The [bundler](../../infrastructure/ava-demo/bundle.py) packages the development function and reads the voice setting, guided instructions and language rules from the inspection source. Run `python infrastructure/ava-demo/bundle.py` to emit one source file for the development function. The bundle contains no credentials. Rebuild and check the greeting when the source instructions change.

The [page](../../infrastructure/ava-demo/index.html) offers microphone consent after a bot check. The [client](../../infrastructure/ava-demo/demo.js) waits for the session-start signal before unmuting. The visitor says “Hi” first. Ava is instructed to reply in the visitor’s language and ask about bodywork. The browser closes on End call or when the visitor leaves the page. The sample form on the main website stays separate.

## Boundaries and controls

- [Service](../../infrastructure/ava-demo/service.mjs) requires the development environment, its assigned hostname, the launch settings and a persistent volume at `/budget`. Only the preview function receives the separate widget secret and a Railway reference to the development inspection key. It has no dealer session or application database binding.
- [Admission](../../infrastructure/ava-demo/guard.mjs) checks the exact origin, request size, audio and data channels, browser challenge success, hostname and action. A maximum of 24 verifications per minute and three concurrent verifications limit pressure on the bot check. The edge supplies the client address.
- One transaction reserves each start before any paid call. The quota holds across restarts. A keyed digest of the address limits repeat starts for ten minutes. A digest of the single-use challenge prevents parallel replay. Only these digests, a timestamp, an active flag and a random key persist in the quota file. The service does not store audio, session descriptions or transcripts.
- [Voice supervisor](../../infrastructure/ava-demo/voice.mjs) restricts client commands to closing the call. A server connection must open before the browser receives its answer. The timer starts before setup. If supervision fails, one recovery attachment requests closure. Ambiguous creation or unconfirmed closure leaves admissions locked. Investigate with the provider before reopening. Process failure can interrupt a close request.
- Twenty starts in total and forty seconds per start give at most 800 seconds of scheduled calls. This is a usage limit. Actual provider charges depend on metering and closure. The single service and quota volume also have hosting costs.

## Operation and verification

Run `node --test infrastructure/ava-demo/demo.test.mjs` on Node 22.18 or newer. Run `node website/check.mjs`, then `node website/build.mjs --ava-demo` for the temporary build. Ordinary builds omit the link. Rehearse on desktop and a phone. Check permission denial, the “Hi” cue, spoken reply, stopping and returning to the sample. A test with simulated media cannot verify a spoken response.

The preview closes admission before its UTC deadline. To pause sooner, expire the deadline and redeploy after confirming no active call. Remove the opt-in link on the next preview build. Retire the standalone function, its reference, bot widget and volume when the trial is over, with owner approval for resource deletion. Do not rotate the shared development inspection key merely to retire this trial. See the [configuration register](../architecture/configuration-register.md).

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-30 | 1.0 | Initial development trial and guard tests (#1630). |
