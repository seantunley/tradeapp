# TradeAPP: guidelines for anyone changing this code

## Design principle: fast, efficient and cost-effective, in balance

Set by the owner on 8 December 2026. It applies to every design, feature, fix and review.

Speed is the first goal, but it must never eat the profit. Every byte read from Neon, every byte sent from Railway, and every call to a paid supplier (TransUnion, Kredo, CarTrust, the AI models, later R2) is a cost. Choose the design that is fast for the user **and** cheap to run. When the two pull apart, say so and pick the balance on purpose.

**Data**
- Read only the fields you need. Use projections that trim inside Postgres (`docstore._read_col`); `{"_id": 0}` alone reads the whole row.
- Keep large items (photos, PDFs, supplier reports) out of records that are read often. Put them in their own store and serve them on their own.
- Never poll a full record. Poll a small status read, and stop when it is done.

**Paid calls**
- Call a paid supplier at most once per need. Claim the call atomically, so two requests can't both pay.
- Cache the answer, including a definitive "no result".
- Never call a paid supplier on its own when a page opens, refocuses or retries.

**Transfer**
- Send binary, not base64 inside JSON. Size images on the device before upload.
- Compress responses.
- Let browsers cache what can't change: content-hash URLs, `immutable`.

**Compute**
- Do heavy work once, off the request path. The API runs one worker.
- Run background jobs at their intended rate, and let the database sleep when nothing needs it.

**Prove it**
- Every pull request states its speed and cost trade-off.
- Anything on a hot path measures bytes and time before and after.

The 8 December audit (issues #548 to #559, and #360) lists where the code did not yet follow this.
