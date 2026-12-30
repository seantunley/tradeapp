# Ava voice preview

TradeAPP Engineering maintains the temporary development demo for #1630. It is a practice call for a fictional vehicle. The anonymous visitor cannot open the signed-in inspection, load a vehicle or save findings.

## Path through the demo

```mermaid
flowchart LR
  Preview[Opt-in homepage button] --> Page[Same-page voice dialog]
  Standalone[Direct demo page] --> Check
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

The [homepage dialog](../../website/src/ava-live.html) and [direct page](../../infrastructure/ava-demo/index.html) run the same browser module. The opt-in website build copies it to a content-hashed local asset. The browser imports it when the visitor opens the panel. Both entry points offer microphone consent after a bot check. The [client](../../infrastructure/ava-demo/demo.js) waits for the session-start signal before unmuting. The visitor says “Hi” first. Ava is instructed to reply in the visitor’s language and ask about bodywork. The browser ends the call on End call, dialog dismissal, hiding an active call or leaving the page. Reopening creates fresh controls and a new challenge. No recording or live audio is sent to the static host. The sample form on the main website stays separate.

## Boundaries and controls

- [Service](../../infrastructure/ava-demo/service.mjs) requires the development environment, its assigned hostname, the launch settings and a persistent volume at `/budget`. Only the preview function receives the separate widget secret and a Railway reference to the development inspection key. It has no dealer session or application database binding.
- The exact HTTPS origin of `AVA_DEMO_RETURN` is paired to the preview. The widget must allow this hostname and the direct demo hostname. Only the paired origin gets cross-origin access to `GET /available` (public widget key), the `OPTIONS /start` preflight and `POST /start` (offer and answer). No credentials or wildcard access. Each challenge must match the requesting origin's hostname. Both entry points use the same budget. Revoke the widget hostname when retiring the preview.
- [Admission](../../infrastructure/ava-demo/guard.mjs) checks the exact origin, request size, audio and data channels, browser challenge success, hostname and action. A maximum of 24 verifications per minute and three concurrent verifications limit pressure on the bot check. The edge supplies the client address.
- One transaction reserves each start before any paid call. The quota holds across restarts. A keyed digest of the address limits repeat starts for ten minutes. A digest of the single-use challenge prevents parallel replay. Only these digests, a timestamp, an active flag and a random key persist in the quota file. The service does not store audio, session descriptions or transcripts.
- [Voice supervisor](../../infrastructure/ava-demo/voice.mjs) restricts client commands to closing the call. A server connection must open before the browser receives its answer. The timer starts before setup. If supervision fails, one recovery attachment requests closure. Ambiguous creation or unconfirmed closure leaves admissions locked. Investigate with the provider before reopening. Process failure can interrupt a close request.
- Twenty starts in total and sixty seconds per start give at most 1,200 seconds of scheduled calls. This is a usage limit. Actual provider charges depend on metering and closure. The single service and quota volume also have hosting costs.

## Operation and verification

Run `node --test infrastructure/ava-demo/demo.test.mjs` on Node 22.18 or newer. Run `node website/check.mjs`, then `node website/build.mjs --ava-demo` for the temporary build. Ordinary builds omit the live controls. Rehearse on desktop and a phone. Check permission denial, the “Hi” cue, spoken reply, End call, Escape, close while awaiting microphone access and reopening the panel without leaving the homepage or losing the practice form. A test with simulated media cannot verify a spoken response.

The preview closes admission before its UTC deadline. To pause sooner, expire the deadline and redeploy after confirming no active call. Remove the opt-in link on the next preview build. Retire the standalone function, its reference, bot widget and volume when the trial is over, with owner approval for resource deletion. Do not rotate the shared development inspection key merely to retire this trial. See the [configuration register](../architecture/configuration-register.md).

## Revision history

| Date | Version | Change |
| --- | --- | --- |
| 2026-12-30 | 1.0 | Initial development trial and guard tests (#1630). |
