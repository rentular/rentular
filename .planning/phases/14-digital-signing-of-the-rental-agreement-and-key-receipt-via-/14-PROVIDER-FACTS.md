# Holosign provider facts, verified 2026-12-22, amended 2026-12-23

Everything below was read from the provider's own published material, not from memory.
**Two versions of the spec are pinned next to this file**, both fetched from
`https://holosign.co/openapi.yaml`:

- `holosign-openapi-2026-12-22.yaml`, OpenAPI 3.1, 1747 lines, sha `74a9303a25fd0ec6`.
  **This is the one every SIG requirement was written against** and it is kept for that
  reason even though it is now stale.
- `holosign-openapi-2026-12-23.yaml`, 2065 lines, sha `d38bc31a4517487a`, published at
  some point before 13:07 UTC on 2026-12-23. This is the agent-authored revision written
  against the nine suggestions sent to tom@holosign.co.

What changed between them is set out in its own section below. Facts in this file are
marked with the date they were true on where the two versions disagree. The prose caveats
come from the API reference's `info.description` and the `Webhooks` tag description inside
those files, and from the quickstart at `https://holosign.co/blog/api-quickstart`.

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
- **One active key per owner, plus one per connected platform** (2026-12-23; it was one
  key per owner full stop on 2026-12-22). Generating a new key of your own revokes your
  own previous one immediately, effective on the very next request, with no propagation
  delay, and leaves platform keys alone. A landlord regenerating their key by hand
  therefore no longer breaks Rentular's connection, which is the sideways answer to
  suggestion 5.
- No per-action scopes: a valid key grants everything its owner can do. One exception
  since 2026-12-23: a key collected through an account request cannot call the
  account-request endpoints.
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
| POST | `/api/v1/account-requests` | New 2026-12-23. Asks a landlord to connect their account. No `Idempotency-Key`. |
| GET | `/api/v1/account-requests/{id}` | New 2026-12-23. The only way to learn the outcome; there is no webhook. |
| POST | `/api/v1/account-requests/{id}/key` | New 2026-12-23. Returns the key once. No `Idempotency-Key`. |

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
of the page.

Whether the API rejects a value outside that range is **contradicted by the provider's own
two documents**, in both spec versions. Corrected on 2026-12-23: the OpenAPI schema says it
does reject, the quickstart says it does not, and neither has been tested. The detail and
the reason SIG-04 holds either way are in the dedicated section near the end of this file.
Treat the spec as right until something is tested, and derive the anchors from the same
`pdfLetter.ts` draw pass that produced the bytes regardless, which is what SIG-04 asks
for.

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
| `read` | 600 / 60s | every GET, including download and reading an account request |
| `create` | 300 / 60s | `POST /documents` |
| `instantiate` | 500 / 60s | template instantiation |
| `mutate` | 60 / 60s | `POST /documents/{id}/void`, and both account-request `POST`s |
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
`IDEMPOTENCY_*` (400/409), `INTERNAL_ERROR` (500), and since 2026-12-23 `FORBIDDEN` (403),
which is the nineteenth code and means the key is valid but may not do this: a collected
platform key used on an account-request endpoint, or our own account's email address not
confirmed.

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

## What changed on 2026-12-23, and what did not

The poller caught a new spec at 13:07 UTC on 2026-12-23. Baseline sha
`74a9303a25fd0ec6` moved to `d38bc31a4517487a`. The 2026-12-22 copy is 1747 lines
and 8 paths; the new one is 2065 lines and 11 paths. Both are pinned beside this
file. The diff is 411 lines and was read in full, so the list below is exhaustive
rather than a sample.

**It is one feature.** Every added line belongs to a new account-request flow, or
to the plumbing that flow needed: an auth paragraph, two rate-limit table rows, an
idempotency exemption, a nineteenth error code, three paths, one path parameter,
three schemas and one shared response. Nothing else in the document moved. No
endpoint changed shape, no status enum gained a value, no webhook was added.

Two things stayed deliberately. The webhook retry caveat is still there, word for
word: the queue is still drained by a once-daily cron in this deployment, so the
documented 1, 5, 30, 120, 720 minute backoff still collapses to "next daily run".
A provider who left that caveat in while adding a headline feature is being honest
about its own deployment, and SIG-05 is unaffected. And `info.version` is still
`"1.0.0"` after three new endpoints and a new error code, so the version string is
not a change signal. Keep hashing the file.

### The nine suggestions, scored against the file rather than the claim

| # | Suggestion | Verdict |
|---|---|---|
| 1 | Provisioning or OAuth for integrators | **Landed**, built differently (see below) |
| 2 | Validation of out-of-range field coordinates | Already in the 2026-12-22 spec, untouched here |
| 3 | A way to read remaining quota | Not landed. No endpoint, no field, no header |
| 4 | Webhook events for `expired` and `send_failed` | Not landed. Still the same five events |
| 5 | Multiple active keys or overlapping rotation | Partly, as a side effect of 1 |
| 6 | An `external_id` on a document | Not landed. The string does not occur |
| 7 | The certificate as JSON data | Not landed. "certificate" does not occur in either version |
| 8 | A real sandbox environment | Not landed. Still one server, labelled Production |
| 9 | A documented default for `expiry_days` | Already in the 2026-12-22 spec, untouched here |

So one of the nine actually landed in this version, one was addressed sideways, and
two of the nine should never have been on the list: the pinned baseline already
answered them on the day it was sent. That is a mistake in the suggestions, not in
the provider's response, and it is corrected in the two sections below.

Numbers 3, 4, 6, 7 and 8 are untouched, and number 4 is the one that still costs us
work. `expired` and `send_failed` remain reachable document statuses with no webhook
behind them, which is exactly why the SIG-05 reconciler cannot be dropped.

## Account requests: the provisioning path, new on 2026-12-23

**Read this as documentation, not as verified behaviour.** Nothing below has been
exercised against the live API, so every claim here is the provider's agent describing
its own system.

**Update 2026-12-28: we now hold a platform key and auth is verified.** The owner
generated an `hsk_live_` key on Rentular's own Holosign account and set
`HOLOSIGN_PLATFORM_API_KEY` on m1. A read-only `GET /api/v1/documents?limit=1` from m1
returned **HTTP 200**, which is the exact call `HolosignClient.verifyKey()` makes, so
that path is proven rather than assumed, and the base URL `https://app.holosign.co` and
the bearer scheme are both confirmed. The account is not new: it already holds signed
documents from March 2026. Everything in the account-request section below is still
unexercised, because the only way to test it is to post a real request that emails a
real landlord and locks that address for 30 days on a decline. **Whether our account's
email is confirmed cannot be checked read-only**: there is no account endpoint, and an
unconfirmed address surfaces only as a `403 FORBIDDEN` on the first create. Check it in
the web app before relying on it. The parts that will bite are the parts
no document can confirm: whether the approval email actually arrives, and how often.

Three endpoints, all on the existing base:

| Method | Path | Bucket | Idempotency-Key |
|---|---|---|---|
| POST | `/api/v1/account-requests` | `mutate` | **Not accepted** |
| GET | `/api/v1/account-requests/{id}` | `read` | n/a |
| POST | `/api/v1/account-requests/{id}/key` | `mutate` | **Not accepted** |

The flow as documented: post a request carrying your platform `name`, the
landlord's `email` and an optional `return_url`; Holosign emails the landlord an
approval page naming your platform and the email address of your own Holosign
account; the landlord approves or declines; you poll the request until `status`
leaves `pending`; you then collect the key once. A landlord with no Holosign
account gets a free one by approving.

What this is not: it is not OAuth. There is no authorization code, no redirect
back with a grant, no refresh token and no scopes. It is an out-of-band email
approval that ends in a bearer key being handed to the caller once. The
`return_url` is a button on a page, not a redirect: the spec says there is no
automatic redirect and nothing is appended to the URL, so it carries no state back
and cannot be used to resume a flow. Correlation stays our job, on the request id.

The constraints that will shape the UI, all from the spec's own text:

- **No webhook for approvals.** Polling only, documented at about once a minute per
  request. With a 7 day approval window that is a long-lived piece of state, not a
  request-scoped wait.
- **`expires_at` means two different things** depending on `status`: the approval
  deadline while `pending`, the key collection deadline once `approved`. Each is 7
  days. Reading it without reading `status` gives the wrong answer half the time.
- **The key is returned once and never again.** It is in the body of the collect
  call and nowhere else. A lost key means a fresh request and another approval.
- **Collection has one 409 for four causes.** Not approved, already collected,
  deadline passed, or the connection is dead, all arrive as `INVALID_STATE` and the
  response does not say which. The request's own `status` and `key_collected` are
  the only way to tell them apart, so read the request before reporting anything to
  a landlord.
- **A declined request locks the address for 30 days.** A repeat returns the
  declined request and sends no email. A landlord who clicks Decline by accident
  cannot be re-invited for a month, and the API offers no way to clear it. This
  needs naming in the UI before the landlord clicks, not after.
- **The response never says whether an email was sent**, nor whether the address
  already had an account. A landlord who never receives the email is
  indistinguishable to us from one who has not read it yet. The documented remedy is
  to repeat the request the next day, because a held-back email is sent then.
- **Two caps on our own account**: 100 new requests a day, and at most 25 approval
  emails a day. The second is the real one. It is a ceiling on how many landlords
  can be onboarded per day across the whole of Rentular, and it is not per landlord.
- **The collected key cannot call the account-request endpoints**, and our own
  account's email must be confirmed before we may create a request at all. Both
  arrive as the new `403 FORBIDDEN`.
- **One connection per platform and account.** If two admins of one organization
  approve, the newest collected key wins. An approved key reaches the whole
  organization's documents when an owner or admin approves; an ordinary member
  cannot approve.
- **A key can start answering 401 at any time**, for instance when the landlord
  revokes the platform or joins another organization, and the only way back is a new
  request. 401 remains indistinguishable from a missing or malformed header, so any
  401 on a landlord's key has to be read as "reconnect", which is what SIG-14
  already asks for.

Plans are unchanged and are now stated plainly for this flow: each landlord has
their own plan, a new account is Free with 5 documents a month, landlords upgrade
themselves, and there is no billing through the platform. That matches the owner's
2026-12-22 decision exactly, and SIG-07's "five documents on that landlord's own
free plan" stays correct.

Request body validation worth knowing before building a form: `name` accepts up to
200 characters but only 60 are kept, links and domain names are stripped, and a name
that ends up empty, resembles "Holosign", or mixes alphabets inside one word is
refused with `400`. `return_url` must be `https`, carry no username or password, and
stay under 2048 characters.

### What this does to SIG-14

SIG-14 was written around a landlord pasting a key by hand, because on 2026-12-22
the published API had no provisioning at all. That premise is gone. A landlord can
now connect without ever seeing a key: Rentular asks, the landlord clicks approve in
an email, Rentular collects the key and stores it. The paste box, the paste
instructions in four languages and the "generate a key under Settings then API Key"
walkthrough are all unnecessary.

What survives unchanged is the second half of the requirement. Rentular still ends up
holding a per-landlord bearer key, so it still has to be stored encrypted at rest,
and a key that has stopped working still has to surface as a reconnect prompt rather
than a failed send. The new flow makes the reconnect trigger cleaner, because the
documented recovery for a dead connection is exactly a new account request.

What the requirement does not yet cover, and now has to: the approval is
asynchronous and can sit pending for 7 days, so a connection is a piece of durable
state with five outcomes (pending, approved, declined, expired, collected) rather
than a form submission; there is no webhook, so something has to poll; the 30 day
decline lock needs saying out loud in the UI; and the 25 emails a day ceiling is a
platform-wide onboarding limit that belongs in the operations notes.

**Done on 2026-12-23, at the owner's instruction.** SIG-14 was rewritten around the new flow
and the three obligations above became their own requirements, because cramming an
asynchronous seven day approval, a reconnect trigger and a thirty day decline lock into one
bullet would have buried all three:

- **SIG-14** is now the connect itself: the landlord never sees, generates or pastes a key,
  and the key Rentular collects is encrypted at rest, never logged and never sent to a client.
- **SIG-15** is the reconnect trigger, including the part that is new and easy to get
  backwards: a landlord regenerating their own key by hand must *not* trigger it any more.
- **SIG-16** is the connection as durable polled state, with the warning not to read the
  collection call's single 409 as if it told you which of four things went wrong.
- **SIG-17** is the two things that will generate support tickets: the thirty day decline
  lock, named before the landlord can decline, and a missing approval email treated as a
  retry rather than an error.

The ROADMAP phase 14 entry was updated to match, including success criterion 9, which
described the paste panel.

## A contradiction in the provider's own material, found while scoring suggestion 2

Suggestion 2 asked for out-of-range field coordinates to be validated. Checking
whether it landed showed it was never missing from the spec. Both pinned versions
carry identical text on `x`, `y`, `width` and `height`: each is a percentage from 0
to 100, a field must sit inside the page, and "a value like `650`, or a field that
runs past the page edge, returns `400 VALIDATION_ERROR` with an issue naming the
field". The schemas even carry `minimum: 0` and `maximum: 100`.

The quickstart at `https://holosign.co/blog/api-quickstart`, read the same day, says
the opposite: that the API does not reject out-of-range values. That is where this
file's earlier claim came from, and where SIG-04's parenthetical came from.

So the provider's two documents disagreed on 2026-12-22 and still disagree, and
neither has been tested. Until one of them is, assume the spec is right, because it
is the machine-readable one and it is the one the provider's agent is maintaining.

**SIG-04 stands either way, and the reason is worth keeping straight.** If the API
validates, a coordinate in points fails loudly at create time instead of placing an
invisible box, which is better but is still a failed send. And validation only
catches values outside 0 to 100: a plausible wrong number inside the range, 50 where
12 was meant, passes validation and puts the signature box across the middle of the
page. Deriving anchors from the same `pdfLetter.ts` draw pass that produced the bytes
is what prevents that, and no amount of provider-side validation substitutes for it.
SIG-04's parenthetical, "the API accepts out-of-range values silently", was contradicted by
our own pinned baseline and was reworded on 2026-12-23. It now says that provider-side
validation cannot be relied on either way, and gives the reason that survives the
contradiction: a wrong coordinate inside 0 to 100 passes every check the API makes.
Success criterion 4 in the ROADMAP carried the same claim and was corrected with it.

## Open questions for the provider

The owner knows Holosign's creator personally, so these can simply be asked
(hello@holosign.co):

Pruned on 2026-12-23. Two were answered by the new spec, and one was never open: the
baseline already answered it the day it was asked.

**Answered, removed.**

- *Is there a partner provisioning path or an OAuth flow?* Yes, as of 2026-12-23, and it is
  not OAuth. See the account requests section above.
- *Does `expiry_days` have a default?* Yes, 14, and it was documented in the 2026-12-22
  baseline already, with `default: 14` on both the send body and the template
  instantiation body. This should never have been sent as a suggestion.
- *Are out-of-range field coordinates validated?* The spec said yes on 2026-12-22 and still
  does. This should not have been sent either. What is actually open is the contradiction
  with the quickstart, now question 5 below.

**Still open.**

1. Where are uploaded and completed documents stored, and in which jurisdiction? No longer
   needed for a Rentular DPA under the per-landlord model, but each landlord is the
   controller of their own tenants' data and will be asked by their own tenants.
2. What is the retention policy for completed documents and their certificates?
3. Is the daily-cron retry drain going to be replaced by the documented backoff, and when?
   Our reconciler interval can relax if it is. Still caveated in the 2026-12-23 spec.
4. Is there a sandbox or test environment distinct from production? Still one server,
   `https://app.holosign.co`, labelled Production, while the quickstart says its captured
   run was "against the test environment". Unanswered after the revision, and it is the
   suggestion whose absence costs most: the account-request flow cannot be exercised end to
   end without sending a real approval email to a real address.
5. Which is right about out-of-range field coordinates, the OpenAPI schema or the
   quickstart? They contradict each other in both versions.
6. Does the approval email actually arrive, and within what time? The response deliberately
   does not say whether one was sent, and 25 a day is the cap for our whole account.
7. Will `expired` and `send_failed` get webhook events? They are reachable document
   statuses with no event behind them, and that gap is what forces the reconciler.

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
  2026-12-22 was `74a9303a25fd0ec6`. **It fired at 13:07 UTC on 2026-12-23**, on the
  thirteenth hourly check, moving to `d38bc31a4517487a`. One caution for whoever reads
  the flag next: the poller overwrites `baseline.yaml` with the new copy before writing
  `CHANGED`, so the `previous_copy` path in the flag points at a file that already holds
  the new bytes. The real predecessor is the dated copy in `versions/`, or the pinned
  copy in this directory, which is what the 2026-12-23 diff was taken against after
  confirming it hashed to the flag's `previous_sha`.
- **Acting, session-scoped.** A cron job inside the Claude session at
  `11 * * * *`, also hourly since 2026-12-23, reads that flag and, if it is set, diffs the versions, works
  out which of the nine suggestions landed, amends this file and prunes the
  open questions. **That half dies when the session ends.** The flag and the
  version history survive, so a later session only has to check for
  `/home/rob/.local/state/holosign-spec/CHANGED`. Moving it to a cloud
  scheduled task would make it outlive the session, and has not been done
  because nobody asked for a recurring cloud agent.

## No language, anywhere (verified 2026-12-28)

The provider's emails and signing page are **English only**. This is not a setting we
failed to send: `language`, `locale`, `lang`, `i18n` and `translat` do not occur anywhere
in either pinned spec. `ApiSigner` takes exactly `key`, `name`, `email`, `order`, and
`CreateDocumentMetadata` takes exactly `name`, `signers`, `fields`. There is no
per-signer language, no per-document language and no account default reachable through
the API.

Found by the owner on the invitation email of the first real send, for a Dutch lease.
Rentular localises the completion email in all four languages and has no say in the
invitation, which is the one that asks the tenant to act. It was not among the nine
suggestions, which is an omission on our side. See
`.planning/todos/pending/2026-12-28-holosign-has-no-language-the-signing-invitation-is-english-only.md`.
