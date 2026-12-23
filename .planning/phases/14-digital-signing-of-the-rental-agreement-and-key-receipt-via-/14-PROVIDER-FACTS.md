# Holosign provider facts, verified 2026-12-22

Everything below was read from the provider's own published material on 2026-12-22, not
from memory. The spec as fetched that day is pinned next to this file as
`holosign-openapi-2026-12-22.yaml` (OpenAPI 3.1, 1747 lines, from
`https://holosign.co/openapi.yaml`). The prose caveats come from the API reference's
`info.description` and the `Webhooks` tag description inside that same file, and from the
quickstart at `https://holosign.co/blog/api-quickstart`.

**The API is in beta.** The quickstart says so in its own words: "endpoints and behavior
may still change". Treat every fact here as true on 2026-12-22 and re-check the pinned
spec against the live one before planning tasks that depend on a detail.

## Account, plans and quota

| Plan | Price | Documents |
|---|---|---|
| Free | $0 | **5 documents per month** |
| Unlimited | $19/month flat | unlimited documents, unlimited users |

Templates, multi-party signing, all field types, the audit trail and the HubSpot
integration are on every plan. Document quota is the only metered difference, and the
spec says so explicitly: a quota refusal is "a metered quota on sends, never a paid-feature
gate".

**Superseded on 2026-12-22:** the original decision was one shared Rentular account, which
would have made those 5 free documents the whole platform's monthly allowance. The owner
reversed it the same day: Rentular will not pay for Holosign, so each landlord registers
their own account and the 5 free documents a month are per landlord. A lease plus a key
receipt is 2 of them, which is workable for a small landlord and is the landlord's own call
to upgrade.

The legal entity behind Holosign is **Move47 LLC** (from the JSON-LD on their site); the
site footer says "Made in EU". Where documents are actually hosted is not stated anywhere
public.

## Authentication

- `Authorization: Bearer hsk_live_...`, generated in the web app under Settings then API Key.
- 256 bits of randomness, shown **once**, stored by them only as a one-way hash.
- **One active key per owner.** Generating a new key revokes the previous one immediately,
  effective on the very next request, with no propagation delay.
- No per-action scopes: a valid key grants everything its owner can do.
- A missing header, a malformed header and a revoked key all return an identical
  `401 UNAUTHORIZED` body. The spec says this is deliberate and that nothing distinguishes
  the three cases, so do not branch on any difference.

## Endpoints

Base: `https://app.holosign.co`

| Method | Path | Notes |
|---|---|---|
| POST | `/api/v1/documents` | Creates a **draft**. Never sends. |
| GET | `/api/v1/documents` | Cursor-paginated list, `status` filter. |
| GET | `/api/v1/documents/{id}` | The canonical read, and the documented polling fallback. |
| POST | `/api/v1/documents/{id}/send` | **Asynchronous.** Returns `202` with status `sending`. |
| POST | `/api/v1/documents/{id}/void` | |
| GET | `/api/v1/documents/{id}/download` | Only valid once status is `completed`. |
| GET | `/api/v1/templates`, `/api/v1/templates/{id}` | Roles and merge fields. |
| POST | `/api/v1/templates/{id}/documents` | **Synchronous**, `201` only, sends by default. |

Document statuses: `draft`, `sending`, `sent`, `send_failed`, `partially_signed`,
`completed`, `expired`, `voided`.

### Creating a document

Two transports, selected by `Content-Type`, and anything else is `415`:

- `multipart/form-data`: a `file` part (PDF, validated on its `%PDF-` magic bytes, max
  **4,000,000 bytes**) and a `metadata` part that is a **JSON string, not a nested
  multipart part**.
- `application/json` with a `file_url` the server fetches itself, up to 52,428,800 bytes.
  **We do not use this**: it would require exposing a generated lease at a fetchable URL.

Metadata carries `name`, `signers` (`key`, `name`, `email`, `order`) and `fields`
(`signer_key`, `type`, `page`, `x`, `y`, `width`, `height`, `required`).

### Field coordinates, the sharp edge

`x`, `y`, `width` and `height` are each **0-100, a percentage** of the page's own width or
height. `x`/`y` place the field's **top-left corner**, and `y` is measured **from the top**
of the page. The quickstart states plainly that the API **does not reject out-of-range
values**, so a coordinate in points or pixels will not error: it places the field
somewhere unintended, possibly off the visible page entirely. This is why SIG-04 requires
the anchors to come back from the same `pdfLetter.ts` draw pass that produced the bytes.

### Sending

`POST /send` returns `202` and the status in that same body is `sending`, a non-terminal
status. The spec warns: "A `202` from this endpoint never carries a finished, terminal
status in its body. If you ever see one that does, something has changed and you should not
build against it."

By contrast `POST /templates/{id}/documents` sends **synchronously** and returns `201` with
the final state. The spec calls this out as a deliberate asymmetry. We do not use templates
(a generated Belgian lease cannot be expressed as merge fields on a fixed PDF), but anyone
reading both endpoints should not carry one mental model onto the other.

## Idempotency

Every mutating endpoint (create, send, void, instantiate) **requires** an
`Idempotency-Key` header, or `400 IDEMPOTENCY_KEY_REQUIRED`. Four outcomes:

1. Fresh key: proceeds.
2. Same key, same body, prior response exists: the stored response is replayed
   byte-for-byte and no side effect runs again.
3. Same key, different body: `409 IDEMPOTENCY_CONFLICT`.
4. Same key while an earlier request with it is still running: `409 IDEMPOTENCY_IN_PROGRESS`,
   retry later rather than immediately.

The distinction the spec stresses: **the key deduplicates a request, not a resource**. Two
different keys can both act on the same resource. On `send` specifically, a separate guard
on the document's own state, independent of this header, is what prevents a second send.

This repo has already shipped an idempotency key that serialised to `[object Object]`
against GoCardless, which silently collapsed every create onto one key. A test must assert
the actual header value is the intended string.

## Rate limits

| Bucket | Limit | Endpoints |
|---|---|---|
| `read` | 600 / 60s | every GET, including download |
| `create` | 300 / 60s | `POST /documents` |
| `instantiate` | 500 / 60s | template instantiation |
| `mutate` | 60 / 60s | `POST /documents/{id}/void` |
| `send` | **30 / 60s and 500 / day** | `POST /documents/{id}/send` |

`send` is the only bucket with two simultaneous windows, and the only one that **fails
closed** when the counter itself is unavailable; the other four fail open. Every `429`
carries `Retry-After` in seconds, and when both send windows are exceeded the header
reflects whichever reset is further away.

Polling is cheap: 600 reads a minute is far more than a reconciler needs.

## Errors

One envelope from every endpoint: `{ "error": "...", "code": "MACHINE_READABLE_CODE" }`.
**Branch on `code` only.** The spec says the message text can change and the code is the
stable contract.

The codes that will actually reach our UI: `QUOTA_EXCEEDED` (402, the monthly send
allowance), `RATE_LIMITED` (429), `INVALID_STATE` (409, for instance downloading a document
that is not yet `completed`), `VALIDATION_ERROR` (400), `INVALID_UPLOAD` (400, bad PDF
bytes), `PAYLOAD_TOO_LARGE` (413), `UNAUTHORIZED` (401), `NOT_FOUND` (404),
`IDEMPOTENCY_*` (400/409), `INTERNAL_ERROR` (500).

A resource that does not exist and one belonging to another owner both return `404`, so a
`404` is never proof that an id was never issued.

## Webhooks

Five events: `sent`, `viewed`, `signed`, `completed`, `voided`. `viewed` fires exactly once
per signer however many times they reload.

- Header: `Holosign-Signature: t=<unix_ts>,v1=<hex_hmac_sha256>`.
- The HMAC is `HMAC-SHA256(signing_secret, "<t>.<raw_request_body>")`, hex-encoded, over the
  **raw** body exactly as sent. Re-serialising parsed JSON will never match, because key
  order and whitespace do not round-trip.
- Compare in **constant time**. The timestamp is part of what is signed, so a receiver can
  additionally reject a `t` outside a replay window.
- The receiver URL **must be HTTPS**. There is no supported non-HTTPS configuration.
- Any `2xx` acknowledges; anything else counts as a failure.
- Be idempotent on the envelope's `id`, since a retry may redeliver.

**The caveat that drives SIG-05, in their own words:** the documented retry backoff is 1, 5,
30, 120 and 720 minutes over 5 attempts, but "the retry queue is currently drained by a cron
job that runs once daily in this deployment, so every backoff step above currently collapses
in practice to 'next daily run' rather than the finer-grained latency the schedule
describes. The schedule is the designed behavior, not today's observed latency."

So a receiver outage of minutes can delay a `completed` event by up to a day. A
reconciliation poll over non-terminal requests is not optional.

Their published Node verification sample (stated to have been run against a real captured
delivery) uses `crypto.createHmac('sha256', secret).update(`${t}.${rawBody}`).digest('hex')`
and `crypto.timingSafeEqual`. Our receivers already read the raw body first:
`apps/api/src/routes/stripe.ts:118` and `apps/api/src/routes/webhooks.ts:38` both call
`await c.req.text()`.

## What the signature legally is

Holosign appends a certificate of completion carrying a SHA-256 hash, signer details, IP
addresses and timestamps. That is an advanced electronic signature with an audit trail. It
is **not** a qualified electronic signature: there is no eID or itsme identity proofing
anywhere in the flow.

Under eIDAS art. 25 an electronic signature cannot be denied legal effect merely for being
electronic, and Belgian practice accepts this kind of signature for a lease. But only a QES
carries the presumption of equivalence to a handwritten signature, so a tenant who later
denies signing is a weaker position than with eID or itsme. Hence SIG-08: no UI string,
email or document footer may use the word "qualified".

Unchanged by any of this: a Belgian residential lease must be in writing, and registering it
with FOD Financien within two months stays the landlord's obligation, already tracked by
`leases.leaseRegistered`.

## Open questions for the provider

The owner knows Holosign's creator personally, so these can simply be asked
(hello@holosign.co):

1. **Is there a partner provisioning path or an OAuth flow, or could there be?** This is now
   the most valuable question. The owner decided on 2026-12-22 that each landlord registers
   their own Holosign account rather than Rentular paying for a shared one, and asked that
   connecting it involve leaving Rentular as little as possible. The published API has no
   OAuth and no account or key provisioning: a landlord must sign up on holosign.co and
   generate a key by hand under Settings then API Key. With a provisioning path the whole
   connect step could happen inside Rentular. Without one, the best achievable is a guided
   panel, a deep link, a paste and a live validation.
2. Where are uploaded and completed documents stored, and in which jurisdiction? No longer
   needed for a Rentular DPA under the per-landlord model, but each landlord is the
   controller of their own tenants' data and will be asked by their own tenants.
3. What is the retention policy for completed documents and their certificates?
4. Is the daily-cron retry drain going to be replaced by the documented backoff, and when?
   Our reconciler interval can relax if it is.
5. Does `expiry_days` have a default, and what is it? The captured walkthrough showed
   `expires_at` at +14 days without the field being passed.
6. Is there a sandbox or test environment distinct from production? The spec lists only one
   server, `https://app.holosign.co`, described as Production, while the quickstart says its
   captured run was "against the test environment".

## The spec is being changed, and is being watched

On 2026-12-22 the owner asked Holosign's founder directly whether Rentular's
developer agent should write up API suggestions. He agreed ("ook beter voor
agents die het willen gebruiken"), the nine suggestions in this file's open
questions went to tom@holosign.co that afternoon, and he replied that his own
agent was already working on them.

So the next version of this API will be agent-authored, against a list we
wrote. Two consequences. The pinned
`holosign-openapi-2026-12-22.yaml` beside this file is what every SIG
requirement was written against and must be kept even once it is stale, because
it is the only record of what the requirements meant. And the new spec is
third-party data produced by someone else's agent: a documented behaviour in it
is a claim, not a verified fact. This provider has already published a
retry schedule its own deployment did not keep, and said so honestly in the same
document.

A watch is running, in two halves:

- **Detection, durable and free.** `/home/rob/bin/holosign-spec-poll.sh`, in
  rob's crontab at `7 * * * *`, hourly since 2026-12-23 at the owner's
  request (it ran at `17 */2 * * *` for the first night). It hashes the published spec, and only when
  the hash moves does it keep a dated copy under
  `/home/rob/.local/state/holosign-spec/versions/` and write a `CHANGED` flag
  with both hashes and a path count. It costs nothing when nothing changes and
  it keeps the history whether or not anybody is watching. Baseline sha on
  2026-12-22 was `74a9303a25fd0ec6`, still matching the live spec at 22:09.
- **Acting, session-scoped.** A cron job inside the Claude session at
  `11 * * * *`, also hourly since 2026-12-23, reads that flag and, if it is set, diffs the versions, works
  out which of the nine suggestions landed, amends this file and prunes the
  open questions. **That half dies when the session ends.** The flag and the
  version history survive, so a later session only has to check for
  `/home/rob/.local/state/holosign-spec/CHANGED`. Moving it to a cloud
  scheduled task would make it outlive the session, and has not been done
  because nobody asked for a recurring cloud agent.
