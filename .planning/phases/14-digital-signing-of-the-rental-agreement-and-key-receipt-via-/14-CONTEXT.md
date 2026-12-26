# Phase 14: Digital signing of the rental agreement and key receipt via holosign.co - Context

**Gathered:** 2026-12-26
**Status:** Ready for planning
**Source:** Owner decisions taken on 2026-12-22, 2026-12-23 and 2026-12-26, plus the verified provider facts pinned in this directory

<domain>
## Phase Boundary

A landlord sends the rental agreement and the key receipt for signature from the
lease page. The tenant signs in the browser from an emailed link with no Rentular
account and no Holosign account. The completed certificate-stamped PDF comes back
and is stored by Rentular against the lease, and is served from Rentular's own
storage rather than from Holosign.

Nothing in the repo generates a lease or a key receipt today, so the phase builds
both documents on the existing A4 engine before it sends anything. It also lets a
landlord attach an agreement they already have, for an existing lease or a new one.

Out of scope, by owner decision: itsme or eID qualified signing, Holosign's
templates API, their HubSpot integration, and any Rentular-wide shared Holosign
account.

</domain>

<decisions>
## Implementation Decisions

### The Holosign account model
- **Each landlord uses their own Holosign account.** Decided 2026-12-22, reversing
  the earlier shared-account plan. Rentular does not pay for Holosign and does not
  send on any landlord's behalf. The free tier's five documents a month is therefore
  per landlord, and a lease plus a key receipt is two of them.
- **The landlord never generates or pastes a key in the normal flow.** Rentular posts
  an account request, Holosign emails the landlord an approval page, Rentular polls
  the request and collects the key once. This is the account-request flow published
  on 2026-12-23. It is not OAuth: no authorization code, no redirect carrying state,
  no refresh token, no scopes.
- **A hidden key paste path stays behind that flow.** Decided 2026-12-26. Nothing in
  the account-request flow has been exercised against a live API and there is no
  sandbox, so a landlord whose approval email never arrives must not be stranded.
  The paste field sits off the normal route; SIG-14 still governs what the landlord
  normally sees.
- Keys are stored encrypted, reusing `apps/api/src/lib/encryption.ts`, which fails
  closed when `AUTH_SECRET` is missing or weak.

### Document generation
- **Rentular generates both documents itself** from lease data, rather than asking
  the landlord to upload a PDF. Decided 2026-12-22.
- Both render in en, nl, fr and de, and are region-aware (flanders, wallonia,
  brussels) and lease-type-aware. The student lease is its own document, not a
  residential lease with a different heading.
- Built on `apps/api/src/lib/letterDocument.ts` rendered by
  `apps/api/src/lib/pdfLetter.ts`, the only pdfkit importer, with its committed
  Liberation Sans fonts and NFC normalisation. `LetterBlock` gains the kinds a lease
  needs (heading, numbered article) rather than being bypassed.

### Signature field coordinates
- **The renderer returns the anchors it actually drew**, from the same draw pass that
  produced the bytes, and the Holosign field metadata is derived from that return
  value. Hand-tuned or re-derived coordinates are forbidden.
- A test is the guard whatever the API does. Holosign's own schema and its quickstart
  contradict each other on whether an out-of-range value is rejected, and a wrong
  coordinate that happens to land inside 0 to 100 passes any version of that check.

### Storage of completed documents
- **The completed PDF goes in a `LONGBLOB` in MariaDB.** Decided 2026-12-26, so the
  bytes ride the existing mysqldump backup instead of needing a second backup story
  on a shared box.
- Two consequences the plans must carry. The download worker writes the bytes itself
  and never passes a Buffer through a BullMQ payload, because a JSON round trip
  destroys it. And the operator checks `max_allowed_packet` on m1 against Holosign's
  4,000,000 byte document ceiling before the DDL is applied.
- Ownership and access checks run before any read or return, per the cross-landlord
  IDOR this codebase already shipped in `bankAccounts.ts` and fixed in `431f8c2`.

### Learning the outcome
- The webhook receiver authenticates over the raw body, before any parse, the way
  `apps/api/src/routes/stripe.ts` and `apps/api/src/routes/webhooks.ts` already do,
  compares in constant time, rejects a timestamp outside a replay window, and
  deduplicates on the existing `webhook_events` table.
- **A reconciliation poller is mandatory, not a fallback.** Holosign's retry queue is
  drained by a once-daily cron in their deployment, which they say honestly in their
  own spec, so the documented 1, 5, 30, 120, 720 minute backoff collapses to "next
  daily run". On top of that, `expired` and `send_failed` are reachable document
  statuses with no webhook event behind them at all.

### Own-agreement upload
- **SIG-12 stays inside phase 14.** Decided 2026-12-26. The multipart handling and the
  PDF merging library it needs do not exist in the repo yet and are added here.
- An uploaded file gets a Rentular-generated signature page appended, so its fields
  still come from a draw pass we control. Coordinates are never guessed against
  someone else's layout.

### Optional clauses
- **I research and draft the clause verdicts** with sources, per region and per lease
  type; the owner approves the wording. Decided 2026-12-26.
- Each clause carries its verdict for the lease's own region and type: enforceable, or
  permitted but not enforceable, or void in this configuration. A clause that is void
  in this configuration cannot be printed into the document at all.
- Clause text is selected per region and per lease type and is never shared across
  regions by default.

### Honesty constraints
- Holosign produces an advanced electronic signature, not a qualified one. No UI
  string, email, marketing copy or document footer anywhere may claim "qualified".
- Quota, rate-limit and not-ready failures are named accurately to the landlord. A
  402 is a metered send quota, never a feature gate. Branch on the `code` in the
  `{error, code}` envelope, never on the message.

### Claude's Discretion
- The internal shape of the clause catalogue, the status state machine and the
  reconciler's interval within the lease's own timezone.
- How the signature anchors are threaded back out of the renderer.
- Which PDF merging library serves the upload path.
- Table and column naming, within the project's additive idempotent DDL convention.

</decisions>

<canonical_refs>
## Canonical References

**Downstream agents MUST read these before planning or implementing.**

### The provider, verified rather than relayed
- `.planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/14-PROVIDER-FACTS.md`
  Everything known about Holosign, read from their published material, with the
  contradictions and caveats kept in. Read this before the specs.
- `.planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/holosign-openapi-2026-12-22.yaml`
  The version every SIG requirement was written against. Stale, kept deliberately.
- `.planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/holosign-openapi-2026-12-23.yaml`
  The current pinned version, which added the account-request flow and nothing else.

### The clauses
- `.planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/14-OPTIONAL-CLAUSES.md`
  The mechanism, the three clauses the owner named, and candidates worth offering.

### Code this phase builds on
- `apps/api/src/lib/letterDocument.ts` and `apps/api/src/lib/pdfLetter.ts`
  The A4 document engine. The only pdfkit importer, with the embedded fonts.
- `apps/api/src/lib/encryption.ts` AES-256-GCM, fails closed on a weak `AUTH_SECRET`.
- `apps/api/src/routes/stripe.ts` and `apps/api/src/routes/webhooks.ts`
  The raw-body signature pattern and the `webhook_events` dedupe table.
- `apps/api/src/lib/timezone.ts` Every BullMQ cron passes a resolved timezone.
- `packages/db/src/schema/leases.ts` The lease data both documents render from.
- `packages/db/sql/` Hand-written additive idempotent DDL, applied by the operator.

</canonical_refs>

<specifics>
## Specific Ideas

- The phase breakdown agreed with the owner on 2026-12-26, as four waves:
  foundations (DDL and encrypted key store, document storage, the Holosign client),
  documents (the renderer extension and anchors, the clause catalogue, the lease,
  the key receipt), the provider (send pipeline, webhook receiver and reconciler,
  the connect flow), and the rest (own-agreement upload, lease page UI and e2e).
- The repo has no file storage of any kind today: no upload directory, no blob
  column, no `writeFile` in the API, and no multipart handling in any route.
- `pdfkit` only writes PDFs. Reading an uploaded file's page geometry needs a
  second library.
- `info.version` in the Holosign spec is still "1.0.0" after three new endpoints
  and a new error code, so the version string is not a change signal.

</specifics>

<deferred>
## Deferred Ideas

- Qualified electronic signing via itsme or eID. Out of scope by owner decision.
- Holosign's templates API. A generated Belgian lease cannot be expressed as merge
  fields on a fixed PDF.
- Their HubSpot integration.
- Relaxing the reconciler's interval. That waits on an answer about whether the
  once-daily retry drain will be replaced by the documented backoff.

</deferred>

---

*Phase: 14-digital-signing-of-the-rental-agreement-and-key-receipt-via-*
*Context gathered: 2026-12-26 from owner decisions and the pinned provider facts*
