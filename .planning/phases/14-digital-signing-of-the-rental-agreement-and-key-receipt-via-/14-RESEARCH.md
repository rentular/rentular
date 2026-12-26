# Phase 14: Digital signing of the rental agreement and key receipt via holosign.co - Research

**Researched:** 2026-12-26
**Domain:** Belgian residential lease law (three regions, five lease types), PDF generation and merging on Node 20, multipart upload in Hono 4, a 4 MB LONGBLOB through mysql2 and Drizzle, and a durable polled connection state machine
**Confidence:** MEDIUM-HIGH. The statutory content is HIGH (read from the consolidated regional texts and an official regional brochure). The three clause verdicts are HIGH where a statute speaks and MEDIUM-LOW where only case law does. The Node-level answers are HIGH (read from the installed packages, not from memory). The provider remains unverified by anyone, which is the state `14-PROVIDER-FACTS.md` already records.

## Summary

The provider is researched and this document does not re-derive it. What was open is the Belgian legal content of the two documents and four build questions, and all five are now answered to the point where the planner can write tasks.

On the law, the single most important finding is that the three regions are not three dialects of one statute. Flanders, Wallonia and Brussels each prescribe a **different list of mandatory written particulars**, a **different deposit cap**, a **different set of landlord exit grounds** and **three mutually incompatible student lease regimes**. Brussels additionally requires a particular that no other region has (the reference rent or rent interval from `loyers.brussels`) and, since the Constitutional Court's judgment of 3 April 2025, a **double registration** (federal MyRent and regional IRISrent). A single document template parameterised by region will be wrong; the region has to select the content, which is exactly what SIG-11 asks for.

On the three named clauses, the research changes one of the owner's proposed verdicts and confirms the other two. A blanket pet ban is **void in Brussels** for leases concluded or renewed from 1 November 2024 (CBL art. 218/1), not merely unenforceable, so the generator must refuse it there. The year-one landlord exit is **void in every region and every residential and student type**, confirmed against each statute's own closed list, with the lifetime lease as the single genuinely unsettled configuration. The fixed inventory expert is **enforceable in all three regions**, with one Walloon trap: a clause charging third party intervention costs to the tenant is deemed unwritten (art. 25/1, AGW of 29 April 2024) unless the tenant commissioned the intervention, which a joint appointment satisfies.

On the build, pdfkit's y axis already runs from the top of the page, as does Holosign's, so the anchor conversion is a pure points-to-percent scaling with no flip; the test SIG-04 demands is therefore a cheap one. Hono's `bodyLimit` rejects on `Content-Length` before reading a byte. Drizzle 0.36 has **no blob column type at all**, so the LONGBLOB needs `customType`, and Drizzle's mysql2 driver always uses the **text protocol**, which hex-expands a Buffer parameter to roughly twice its size on the wire. That is the real `max_allowed_packet` number the operator must check, not 4 MB.

**Primary recommendation:** Build the lease and key receipt as pure text modules in the `formalNoticeText.ts` shape (no database, no clock, no pdfkit), add a second renderer entry point that returns `{ bytes, anchors }` so the four existing `renderLetterPdf` callers stay untouched, store the completed PDF through a `customType` LONGBLOB written with a direct `pool.execute` binary-protocol insert, and model the Holosign connection on `gocardlessConnections.ts` plus the `import_sessions` polled-status pattern that already exist in this repo.

---

<user_constraints>
## User Constraints (from CONTEXT.md)

### Locked Decisions

**The Holosign account model**
- **Each landlord uses their own Holosign account.** Decided 2026-12-22, reversing the earlier shared-account plan. Rentular does not pay for Holosign and does not send on any landlord's behalf. The free tier's five documents a month is therefore per landlord, and a lease plus a key receipt is two of them.
- **The landlord never generates or pastes a key in the normal flow.** Rentular posts an account request, Holosign emails the landlord an approval page, Rentular polls the request and collects the key once. This is the account-request flow published on 2026-12-23. It is not OAuth: no authorization code, no redirect carrying state, no refresh token, no scopes.
- **A hidden key paste path stays behind that flow.** Decided 2026-12-26. Nothing in the account-request flow has been exercised against a live API and there is no sandbox, so a landlord whose approval email never arrives must not be stranded. The paste field sits off the normal route; SIG-14 still governs what the landlord normally sees.
- Keys are stored encrypted, reusing `apps/api/src/lib/encryption.ts`, which fails closed when `AUTH_SECRET` is missing or weak.

**Document generation**
- **Rentular generates both documents itself** from lease data, rather than asking the landlord to upload a PDF. Decided 2026-12-22.
- Both render in en, nl, fr and de, and are region-aware (flanders, wallonia, brussels) and lease-type-aware. The student lease is its own document, not a residential lease with a different heading.
- Built on `apps/api/src/lib/letterDocument.ts` rendered by `apps/api/src/lib/pdfLetter.ts`, the only pdfkit importer, with its committed Liberation Sans fonts and NFC normalisation. `LetterBlock` gains the kinds a lease needs (heading, numbered article) rather than being bypassed.

**Signature field coordinates**
- **The renderer returns the anchors it actually drew**, from the same draw pass that produced the bytes, and the Holosign field metadata is derived from that return value. Hand-tuned or re-derived coordinates are forbidden.
- A test is the guard whatever the API does. Holosign's own schema and its quickstart contradict each other on whether an out-of-range value is rejected, and a wrong coordinate that happens to land inside 0 to 100 passes any version of that check.

**Storage of completed documents**
- **The completed PDF goes in a `LONGBLOB` in MariaDB.** Decided 2026-12-26, so the bytes ride the existing mysqldump backup instead of needing a second backup story on a shared box.
- Two consequences the plans must carry. The download worker writes the bytes itself and never passes a Buffer through a BullMQ payload, because a JSON round trip destroys it. And the operator checks `max_allowed_packet` on m1 against Holosign's 4,000,000 byte document ceiling before the DDL is applied.
- Ownership and access checks run before any read or return, per the cross-landlord IDOR this codebase already shipped in `bankAccounts.ts` and fixed in `431f8c2`.

**Learning the outcome**
- The webhook receiver authenticates over the raw body, before any parse, the way `apps/api/src/routes/stripe.ts` and `apps/api/src/routes/webhooks.ts` already do, compares in constant time, rejects a timestamp outside a replay window, and deduplicates on the existing `webhook_events` table.
- **A reconciliation poller is mandatory, not a fallback.** Holosign's retry queue is drained by a once-daily cron in their deployment, which they say honestly in their own spec, so the documented 1, 5, 30, 120, 720 minute backoff collapses to "next daily run". On top of that, `expired` and `send_failed` are reachable document statuses with no webhook event behind them at all.

**Own-agreement upload**
- **SIG-12 stays inside phase 14.** Decided 2026-12-26. The multipart handling and the PDF merging library it needs do not exist in the repo yet and are added here.
- An uploaded file gets a Rentular-generated signature page appended, so its fields still come from a draw pass we control. Coordinates are never guessed against someone else's layout.

**Optional clauses**
- **I research and draft the clause verdicts** with sources, per region and per lease type; the owner approves the wording. Decided 2026-12-26.
- Each clause carries its verdict for the lease's own region and type: enforceable, or permitted but not enforceable, or void in this configuration. A clause that is void in this configuration cannot be printed into the document at all.
- Clause text is selected per region and per lease type and is never shared across regions by default.

**Honesty constraints**
- Holosign produces an advanced electronic signature, not a qualified one. No UI string, email, marketing copy or document footer anywhere may claim "qualified".
- Quota, rate-limit and not-ready failures are named accurately to the landlord. A 402 is a metered send quota, never a feature gate. Branch on the `code` in the `{error, code}` envelope, never on the message.

### Claude's Discretion
- The internal shape of the clause catalogue, the status state machine and the reconciler's interval within the lease's own timezone.
- How the signature anchors are threaded back out of the renderer.
- Which PDF merging library serves the upload path.
- Table and column naming, within the project's additive idempotent DDL convention.

### Deferred Ideas (OUT OF SCOPE)
- Qualified electronic signing via itsme or eID. Out of scope by owner decision.
- Holosign's templates API. A generated Belgian lease cannot be expressed as merge fields on a fixed PDF.
- Their HubSpot integration.
- Relaxing the reconciler's interval. That waits on an answer about whether the once-daily retry drain will be replaced by the documented backoff.
</user_constraints>

---

<phase_requirements>
## Phase Requirements

| ID | Description (abridged from REQUIREMENTS.md) | Research support |
|----|---------------------------------------------|------------------|
| SIG-01 | Send the rental agreement from the lease and see its status | Connection and status patterns: `gocardlessConnections.ts`, `import_sessions`; state machine in Architecture Patterns |
| SIG-02 | Send the key receipt the same way, independently | Key receipt content section: no statutory form exists, so the content is derived from the inventory and handover rules |
| SIG-03 | Both documents generated from lease data, en/nl/fr/de, region-correct and type-correct | Belgian Lease Content section: three mandatory-particulars lists, three deposit caps, five duration regimes |
| SIG-04 | Fields placed from the anchors the renderer returned | Anchors pattern: pdfkit y runs from the top, as Holosign's does; points-to-percent only; page is 1-based, signer order 0-based |
| SIG-05 | Completed PDF stored by Rentular, arrives even when a webhook is missed | Storage section (customType LONGBLOB, binary protocol insert) plus the reconciler pattern |
| SIG-06 | Webhook verified over the raw body, replay-windowed, deduplicated | `stripe.ts` insert-first dedupe on the unique `event_id`, with the namespacing caution |
| SIG-07 | Quota, rate limit and not-ready named accurately, branching on code | Error-code table in `14-PROVIDER-FACTS.md`; UI copy in four languages per the i18n pattern |
| SIG-08 | Nothing claims a qualified electronic signature | What the signature legally is: eIDAS art. 25 and the Belgian multiple-originals open question |
| SIG-09 | Clauses switched on per lease, each carrying its verdict; void cannot print | Clause Verdict Matrix, with the Brussels pet rule correcting the proposed verdict |
| SIG-10 | A student lease is its own document | Three incompatible student regimes documented per region, including the Flemish all-in rent rule |
| SIG-11 | Clause text per region and per type, never shared by default | Mandatory particulars and terminations differ per region, demonstrated statute by statute |
| SIG-12 | Attach an own agreement to any lease and send that | pdf-lib append pattern, Hono multipart, bodyLimit, magic-byte and encryption checks |
| SIG-13 | Inventory-expert clause names one entity, says who pays, describes the finding accurately | Inventory section: Flemish art. 9, Walloon art. 27 and art. 25/1, Brussels CBL art. 220 |
| SIG-14 | Connect without seeing a key; key encrypted at rest | `encryption.ts` plus the `gocardlessConnections.ts` status projection that never leaks the secret |
| SIG-15 | A dead key surfaces as reconnect, never as a failed send | 401 is indistinguishable from a missing header; `recordConnectionError` and `revokeConnection` precedents |
| SIG-16 | A connection request is durable polled state with a visible status | `import_sessions` status enum plus BullMQ repeatable cron with `getScheduleTimezone()` |
| SIG-17 | The thirty day decline lock named before declining; a missing email is a retry | UI copy requirement in four languages; nothing technical blocks it |
</phase_requirements>

---

## Project Constraints (from CLAUDE.md)

Directives the planner must verify every task against.

| Directive | Source | Consequence for this phase |
|-----------|--------|----------------------------|
| No em-dashes or en-dashes anywhere, including generated content | global CLAUDE.md | The lease and key receipt text, the clause catalogue and every UI string must be free of them. Add this to the i18n completeness test's sibling assertions |
| All UI available in en, nl, fr, de | project CLAUDE.md | Clause text, verdict reasons, status labels and every Holosign error message need four locales |
| Existing stack preserved (Next.js 15, Hono, Drizzle, MySQL) | project CLAUDE.md | No new server framework, no ORM swap. A second PDF library is an addition, not a replacement |
| Belgian rental law context (health index, SEPA, residential and commercial leases) | project CLAUDE.md | The commercial lease type is in scope for SIG-03, and is the weakest-researched type (see Open Questions) |
| Database is the only source of truth, no in-memory fallback; fail fast with a `[Context]` log prefix | project CLAUDE.md | The document store and the connection store both fail closed |
| Hand-written additive idempotent DDL in `packages/db/sql/`, applied by the operator; enum values append last | project CLAUDE.md and MEMORY | Every new table and column is a hand-written `CREATE TABLE IF NOT EXISTS` with a DDL parity test, following `app-handoff-codes.sql` |
| Named exports, camelCase functions, PascalCase types, `...Settings`/`...Result`/`...Options` suffixes | project CLAUDE.md | Naming for the new modules |
| GSD workflow enforcement: no direct repo edits outside a GSD command | project CLAUDE.md | Execution happens under `/bm:execute-phase` |
| No Co-Authored-By lines | global CLAUDE.md | Commit messages |

No `.claude/skills/` or `.agents/skills/` directory exists in this repo, so there are no project skills to load. [VERIFIED: `ls` in the working directory]

---

## Architectural Responsibility Map

| Capability | Primary tier | Secondary tier | Rationale |
|------------|--------------|----------------|-----------|
| Lease and key receipt text (words, law, language) | API, pure service module | none | `formalNoticeText.ts` already proves the pattern: no database, no clock, no pdfkit, so a document is reproducible from its stored inputs and unit-testable without a stack |
| PDF drawing and signature anchors | API, `lib/pdfLetter.ts` | none | The only pdfkit importer, where page size, margins and the embedded fonts live. Anchors must come from the same draw pass, so they cannot be computed anywhere else |
| Clause catalogue and verdicts | API, pure data module | Web, for the toggle UI | The verdict gates printing, which happens server side. The browser must never decide printability |
| Holosign HTTP client (create, send, download, account requests) | API, `lib/holosign.ts` | none | Same tier as `gocardless.ts`, `pontoConnect.ts`, `enableBanking.ts` |
| Per-landlord key storage | API + Database | none | AES-256-GCM via `encryption.ts`, three columns per secret, never leaves the API |
| Connection request polling | API, BullMQ worker | Database | Durable state in MariaDB, timer in BullMQ with a resolved timezone. No browser polling loop owns the state |
| Webhook receipt and dedupe | API route + Database | none | Raw body before parse, unique `event_id` insert-first |
| Reconciliation of non-terminal documents | API, BullMQ cron | Database | Mandatory per SIG-05 |
| Completed PDF bytes | Database (LONGBLOB) | API for authorised streaming | Owner decision, so the bytes ride mysqldump. The web tier never gets a URL to Holosign |
| Own-agreement upload | API multipart route | Browser form | `bodyLimit` and magic-byte validation belong server side; the browser only picks the file |
| Landlord-facing status, toggles, error copy | Web (Next.js) | API for the data | Follows the existing `bank-connections` and `settings` pages |

---

## Standard Stack

### Core (already installed, no action)

| Library | Installed version | Purpose | Why standard here |
|---------|-------------------|---------|-------------------|
| `pdfkit` | 0.20.2 | Draws every page Rentular produces | Already the only PDF writer, with committed Liberation Sans and NFC normalisation that a court-filed letter depends on [VERIFIED: `node_modules/.pnpm`] |
| `hono` | 4.12.7 (range `^4.6.0`) | HTTP, including `hono/body-limit` and `hono/csrf` | Already mounted; `bodyLimit` is already used by `routes/inbound.ts` [VERIFIED: source read] |
| `drizzle-orm` | 0.36.4 | Schema and queries | Project constraint |
| `mysql2` | 3.24.4 | Driver | Project constraint |
| `bullmq` | 5.25.0 | The reconciler and the connection poller | Eleven repeatable crons already registered this way |
| `vitest` | 4.1.2 | Tests | `apps/api/vitest.config.ts`, include `src/**/__tests__/**/*.test.ts` |

### Supporting (one addition)

| Library | Version to pin | Purpose | When used |
|---------|----------------|---------|-----------|
| `pdf-lib` | 1.17.1 | Read an uploaded PDF's page count and page geometry, and append a Rentular-generated signature page to it | The SIG-12 upload path only. Never on the generated path, which pdfkit owns end to end |

**Recommendation and the reasoning.** `pdf-lib` is the recommendation, with `@cantoo/pdf-lib` 2.11.1 named as the swap-in if a concrete bug blocks it. The tradeoff is uncomfortable and should be stated plainly rather than hidden: `pdf-lib` has not published since **12 May 2022** [VERIFIED: npm registry], which is four and a half years of no maintenance, but it is pure JavaScript, has no install scripts, has four small runtime dependencies, and is downloaded 39.5 million times a week [VERIFIED: api.npmjs.org]. `@cantoo/pdf-lib` is the actively maintained fork (last publish 15 September 2026, 3.2 million downloads a week) and would normally win on maintenance, but it pulls `culori` and `node-html-better-parser` for features this phase does not use.

The deciding argument is scope. On the upload path pdf-lib does exactly three things: load bytes, read `getPageCount()` and the first page's `getSize()`, and concatenate two documents with `copyPages` plus `addPage`. No font embedding, no form fields, no rendering. That is the most exercised and most stable surface of the library, and the surface least likely to need a 2026 fix. If the planner prefers a maintained dependency on principle, `@cantoo/pdf-lib` is API-compatible for these three calls and the swap is a one-line import change.

**Rejected alternatives**

| Instead of | Could use | Tradeoff |
|------------|-----------|----------|
| `pdf-lib` | `muhammara` 6.0.6 | Native bindings (C++ via node-gyp with prebuilds). 31k downloads a week. A native module on a PM2 deploy to a shared Hetzner box is a rebuild risk at every Node upgrade, for no capability this phase needs |
| `pdf-lib` | `pdf-merger-js` 5.1.2 | A thin CLI-oriented wrapper around `pdf-lib` 1.17.1 plus `commander`. It adds a dependency and a maintainer without removing the unmaintained one |
| `pdf-lib` | `pdfjs-dist` | A renderer, not an editor. It can read geometry but cannot write a merged file |
| Appending a page at all | Placing fields on the upload's own last page | Forbidden by the owner decision and by SIG-12: coordinates would be guessed against someone else's layout |

**Installation**

```bash
pnpm --filter @rentular/api add pdf-lib@1.17.1
```

Pin exactly, the way `fflate` is pinned at `0.8.2` in the same `package.json`, because an unmaintained package gaining a surprise release is a signal to review rather than to absorb.

---

## Package Legitimacy Audit

**slopcheck could not be run in this session.** Neither `pip` nor `python3 -m pip` exists on this machine, so `slopcheck install` was unavailable. Per the degradation rule, the package below is tagged `[ASSUMED]` and the planner **must** gate its install behind a `checkpoint:human-verify` task. The manual registry checks below were still performed and all passed.

| Package | Registry | Age | Downloads | Source repo | Install scripts | slopcheck | Disposition |
|---------|----------|-----|-----------|-------------|-----------------|-----------|-------------|
| `pdf-lib` | npm | created 2017-09-04, last publish 2022-05-12 | 39,474,045 / week | github.com/Hopding/pdf-lib | none (no `preinstall`, `install` or `postinstall`) | unavailable | **Approved, tagged `[ASSUMED]`, gate behind a human-verify checkpoint** |
| `@cantoo/pdf-lib` | npm | created 2021-03-12, last publish 2026-09-15 | 3,197,395 / week | github.com/cantoo-scribe/pdf-lib | none | unavailable | Fallback only, same gate if adopted |

**Packages removed due to a `[SLOP]` verdict:** none (no verdicts were obtainable).
**Packages flagged suspicious:** none by the manual checks. `pdf-lib`'s four-year publishing gap is a maintenance risk, not a legitimacy risk: the age, the download volume, the named public repository and the absence of install scripts all point the right way.

All other packages this phase uses are already in `apps/api/package.json` and have been running in production, so they are outside the gate.

---

## Belgian Lease Content: what a written lease must contain

> Everything in this section was read from the consolidated statutory text or from an official regional publication, not from training knowledge. Source URLs are in the Sources section. The owner still approves the wording before any generated lease reaches a real tenant; what follows is the sourced input to that approval, not drafted prose.

### The constitutional starting point

Residential lease law was regionalised by the sixth state reform. There is no Belgian residential lease statute any more, there are three. Each region's text is **mandatory law** ("van dwingend recht", "impératif") unless the provision itself says otherwise, which means a deviation in the protected party's favour stands and a deviation against it is relatively void: the protected party can invoke the nullity, the other cannot. For anything the regional decree does not regulate, the suppletive law is the **old Civil Code**, Book III, Title VIII, Chapter II, Section I (Flemish decree art. 3; the Brussels brochure likewise cites "ancien Code civil, 1724" and "1730, §2"). [VERIFIED: consolidated texts]

- Flanders: **Vlaams Woninghuurdecreet** of 9 November 2018, in force 1 January 2019. Title 2 is the main residence lease, Title 3 is the student lease. Art. 6 makes Title 2 mandatory unless a provision says otherwise; art. 54 makes Title 3 mandatory with no such escape.
- Wallonia: **Décret du 15 mars 2018 relatif au bail d'habitation**, as amended (notably the décret of 19 May 2023 and the AGW of 29 April 2024). Chapter III is the main residence lease, Chapter V the student lease. Art. 52 §5 and art. 84 carry the mandatory character.
- Brussels: **Code bruxellois du Logement**, Title XI, as amended by the ordonnance of 4 April 2024, several provisions of which apply only to leases **concluded or renewed from 1 November 2024**. That date is a real branch in the clause catalogue, not a footnote.

### Mandatory written particulars, side by side

[VERIFIED: Flemish decree art. 8; Walloon decree art. 3 §1; Brussels brochure citing CBL art. 218 §§1 and 6 and art. 218/1]

| Particular | Flanders (art. 8) | Wallonia (art. 3 §1) | Brussels (CBL 218) |
|---|---|---|---|
| Identity of every party | yes: name, **first two given names**, domicile and **national register number** (failing that, date and place of birth); legal persons give company name, registered office and enterprise number | yes: names, **first two given names**, domicile, **date and place of birth**; legal persons give company name and enterprise number, failing which the registered office | yes, "l'identité complète des parties" |
| Start date | yes | yes | yes |
| Duration | yes, the **exact** duration | yes | not listed separately |
| Lease type | no | **yes** | no |
| Designation of every room and part let | yes | yes | yes |
| Rent amount | yes | yes, **excluding charges** | yes, **excluding private and common charges** |
| Charges arrangement | yes, "de regeling over de kosten en de lasten" | yes, in four separate items: amount and nature of common charges; amount and nature of private charges if lump sum; whether lump sum or provisional; calculation and allocation method in a multi-dwelling building when not lump sum | yes, list, amount, calculation basis (actual with provision, or lump sum), calculation method, and the number of quotities in a co-ownership |
| Meters | no | yes, existence of individual or collective meters | yes, existence of individual meters for water, gas and electricity, and if so the **meter numbers and EAN codes** |
| Energy certificate | no (handled outside the lease) | **yes**, date of the last PEB certificate where required, plus the performance index of the let property | no |
| Reference rent | no | no | **yes**, the reference rent or the rent interval around it, as published on `loyers.brussels` |
| Reference to the explanatory annex | **yes**, art. 8 7° requires a reference to the art. 10 explanatory note | the annex itself is **obligatorily attached** (art. 3 §2) | the explanatory annex **must be attached** (CBL art. 218 §5) |
| Number of originals | not required by the decree | not required by the decree | **yes**, as many copies as parties, and **each copy states the number of originals drawn up and signed**. In practice three, one being for registration |

Three consequences the generator must carry:

1. **The national register number is a Flemish requirement and a Walloon non-requirement.** Flanders wants the rijksregisternummer, Wallonia wants date and place of birth instead. The tenant record must be able to supply both, and a Flemish lease missing one must either fall back to date and place of birth (which art. 8 expressly permits) or refuse to generate.
2. **A Brussels lease cannot be generated without a reference rent.** `loyers.brussels` is an external value that no table in this repo holds today. Either the landlord supplies it on the form or the Brussels lease cannot be produced. This is a scope item the planner must size.
3. **The explanatory annex is a separate government document in all three regions.** Rentular does not author it. Flanders needs only a reference to it in the body; Wallonia and Brussels require it to be physically attached. Attaching a regional PDF to a generated lease is the same merge operation as SIG-12, which is an argument for building the pdf-lib append helper first and reusing it.

### Duration and termination, per region and per lease type

This is the table the clause verdicts rest on. [VERIFIED: Flemish arts. 16 to 23, 55 to 64; Walloon art. 55 and arts. 76 to 84; Brussels brochure on CBL arts. 237, 238, 239, 256]

| Configuration | Default duration | Tenant may end early | Landlord may end early |
|---|---|---|---|
| **Flanders, 9 years** (`residential_long`) | 9 years (art. 16) | at any time, 3 months notice; indemnity 3 / 2 / 1 months rent in year 1 / 2 / 3 (art. 20 §1) | closed list only: own occupation at any time with 6 months (art. 17); heavy renovation at the end of a triennium with 6 months (art. 18); no motive at the end of the first or second triennium with 6 months and an indemnity (art. 19) |
| **Flanders, short** (`residential_short`, 3 years or less) | as agreed, max 3 years, extendable once, 3 years total (art. 21 §1) | at any time, 3 months notice; indemnity 1.5 / 1 / 0.5 months (art. 21 §2) | **none at all.** Art. 21 §1 al. 2 disapplies arts. 17 to 20 outright. The only exit is 3 months notice before the agreed end date, available to either party |
| **Flanders, lifetime** (`residential_lifetime`) | for the tenant's life, ends by operation of law on death (art. 23) | art. 20 still applies, so 3 months notice with the indemnity | arts. 17 to 19 **do not apply unless the parties agree otherwise** (art. 23) |
| **Flanders, student** | not fixed by the decree, commonly 12 months | three enumerated cases only: before the lease takes effect (2 months indemnity if within 3 months of the start), on ending studies with proof, on the death of a parent or maintainer; 2 months notice in the last two (art. 64) | **none.** The decree gives the landlord no early termination |
| **Wallonia, 9 years** | 9 years (art. 55 §1) | at any time, 3 months notice; indemnity 3 / 2 / 1 months in the first triennium (art. 55 §5) | closed list: own or family occupation at any time with 6 months (§2); works at the end of the first or second triennium with 6 months (§3); no motive at the end of the first or second triennium with 6 months and 9 or 6 months indemnity (§4). Each of the three **may be excluded or limited by the lease**, never extended |
| **Wallonia, short** (3 years or less) | as agreed, extendable twice, 3 years total (art. 55 §6) | at any time, 3 months notice, indemnity 1 month | **only after the first year of letting**, only on the §2 ground (own or family occupation), with 3 months notice and 1 month indemnity (art. 55 §6 al. 5) |
| **Wallonia, lifetime** | for the tenant's life (art. 55 §8) | §5 applies | §§2 to 4 **do not apply unless the parties provide otherwise** |
| **Wallonia, student** | 1 year unless a shorter term is agreed (art. 80) | at any time, 2 months notice, **indemnity of 3 months rent**, and the notice may not be given after 15 March. The indemnity falls away on refused or abandoned registration, on an accepted assignment, or on the death of a parent or maintainer (art. 81) | **none** |
| **Brussels, 9 years** | 9 years, and a term between 3 and 9 years is converted to 9 (CBL 237 §1) | at any time, 3 months notice; indemnity 3 / 2 / 1 months in the first three years, nothing after (237 §5) | own occupation at any time with 6 months (237 §2); works at a triennium (237 §3); no motive at the end of the first or second triennium with 6 months and 9 or 6 months indemnity (237 §4). The lease **may exclude or limit** each of them |
| **Brussels, short** (3 years or less) | as agreed, extendable once, 3 years total (CBL 238) | 3 months notice at any time with 1 month indemnity, **but a lease of under 6 months cannot be terminated early at all** | **only after the first year**, only for personal or family occupation, 3 months notice and 1 month indemnity. Works and no-motive exits do not apply to short leases |
| **Brussels, lifetime** | for the tenant's life (CBL 239 §2) | as for a 9 year lease | personal occupation, works and no motive are all **excluded unless the parties decide otherwise** |
| **Brussels, student** | 12 months by default and **never more than 12** (CBL 256 §1). A longer term converts the lease to common law or main residence law | at any time, **2 months notice and no indemnity**; early pre-entry termination up to 1 month before entry on just grounds with 1 month indemnity; a lease under 3 months cannot be terminated early (256 §2, §5) | **only at expiry**, with 3 months notice |

A registration trap that belongs in both the document and the product: in Flanders (art. 20 §1 al. 3, art. 21 §2 al. 3) and in Wallonia (art. 54), **while the lease is unregistered after the two month deadline, the tenant's notice period and indemnity do not apply at all**. The tenant can leave with effect from the first day of the following month and owe nothing. In Wallonia this is conditioned on a formal notice to register having been sent. Registration is the landlord's own duty (Flemish art. 11, Walloon art. 53), and late registration costs are entirely the landlord's.

### Deposits, caps per configuration

[VERIFIED: Flemish arts. 37 and 62; Walloon arts. 62 and 82/1; Brussels brochure]

| Configuration | Cap |
|---|---|
| Flanders, residential | **3 months** rent, in one of the statutory forms (art. 37 §1) |
| Flanders, student | **2 months**, and may not be demanded earlier than 3 months before the lease takes effect (art. 62 §1) |
| Wallonia, residential | **2 months** since the décret of 19 May 2023 (art. 62 §1) |
| Wallonia, student | **2 months** (art. 82/1) |
| Brussels, from 1 November 2024 | **2 months**, in five exhaustively listed forms. The progressive bank guarantee form keeps a 3 month ceiling |
| Brussels, before 1 November 2024 | 3 months for some forms |

`leases.deposit` is a free decimal today with no regional validation. SIG-03's "correct for the lease's region" reasonably implies the generator refuses, or at minimum warns loudly, when the stored deposit exceeds the cap for that region and type. The planner should decide which, and say so.

### The inventory (plaatsbeschrijving, état des lieux)

[VERIFIED: Flemish art. 9 and art. 56; Walloon art. 27 and art. 25/1; Brussels CBL art. 220 via the official brochure]

Common to all three regions: the **entry inventory is mandatory**, must be detailed, must be drawn up **contradictorily** (in both parties' presence or their representatives'), and must be made either while the premises are unoccupied or **within the first month** of occupation. It is annexed to the written lease and is itself registered. It applies to student leases too (Flemish art. 56 applies arts. 9 and 39 to Title 3).

Region-specific points that matter for clause 3 and for the key receipt:

- **Flanders (art. 9 §1):** "op tegenspraak en voor gezamenlijke rekening", contradictorily and at **joint cost**, full stop. If the parties cannot agree, a judge seized by petition **before the one month deadline expires** appoints an expert; that judgment is enforceable notwithstanding opposition and cannot be appealed.
- **Wallonia (art. 27):** on a **joint** appointment of an expert the inventory is drawn up "à frais communs et à part égale", at common cost in equal shares. On a **single-party** appointment, that party bears the cost. The Government publishes an indicative model. §2 and §5 set a statutory minimum content for the entry and the exit inventory. §3 allows either party to require an addendum after significant changes, at joint cost. §4: **each party may require** a contradictory exit inventory at shared cost, so the exit inventory is optional in Wallonia where the entry one is not.
- **Wallonia, the trap (art. 25/1, inserted by AGW of 29 April 2024):** "Est réputée non écrite toute clause qui met à charge du preneur les frais d'intervention d'un tiers [...] **sauf si le preneur est le commanditaire de l'intervention**. La présente disposition est impérative." A clause charging the tenant for a third party's intervention is deemed unwritten unless the tenant commissioned it. A **jointly appointed** expert with equally shared costs survives this; a landlord-appointed expert charged to the tenant does not.
- **Brussels (CBL art. 220):** the parties may agree to appoint **one specialised third party** (surveyor, architect) and "les honoraires de l'expert seront partagés entre les parties". A party may bring its own expert, which that party alone pays. An inventory drawn up by one party, or by an expert appointed by one party, **can always be contested by the other**. A style clause such as "the building is in good repair and well known to the parties" does not count as an inventory. Where individual meters exist, the entry and exit inventories must carry the meter readings, meter numbers and EAN codes.
- **Brussels exit timing, which is the key receipt's anchor:** each party may require a contradictory exit inventory at shared cost, "établi **après la libération des lieux** du preneur et **avant la remise des clés** au bailleur, et au plus tard dans le mois de la libération des lieux". After the tenant has vacated and **before the keys are handed back**, within one month of vacating at the latest.

### The key receipt: there is no statutory form, and that is the finding

No regional decree and no Civil Code provision prescribes a key receipt ("sleutelovername", "remise des clés"). The grep is explicit: the Flemish decree never uses the word "dier" either, and neither statute has a key handover article. [VERIFIED: full-text search of the consolidated Flemish and Walloon texts and the Brussels brochure]

That does not make the document empty. It makes it an **evidentiary** document whose content is derived from the surrounding rules, and the generator should say so rather than inventing a legal status for it:

- The date and time of handover, because in Brussels the exit inventory must precede it and because the Flemish and Walloon entry inventory window runs from the first month during which the tenant can dispose of the property.
- Which keys, badges, fobs, garage remotes and mailbox keys, with counts, because the return obligation (Flemish art. 39) is what a dispute turns on.
- Which meters were read and at what index, because the inventories carry that in Brussels by statute and it is good practice everywhere.
- Whether this is an **ingoing** handover (keys to the tenant) or an **outgoing** return (keys to the landlord), and a cross-reference to the inventory of the same date.
- A statement that it records a fact and is not a substitute for the inventory, which is the honest equivalent of SIG-13's accuracy requirement.
- An explicit statement that no lock change was made, or was made, and by whom, since a lock change by the landlord during the lease is an interference with quiet enjoyment (Flemish art. 14).

Two signers, same as the lease, so SIG-02's "independently of the agreement" costs the landlord a second document out of their five per month.

### Registration

[VERIFIED: fin.belgium.be and belgium.be for the federal rules, be.brussels for the Brussels duplication]

| Point | Value |
|---|---|
| Deadline, lease of a building used exclusively for housing | **2 months** (art. 32, 5° of the Registration Code, the provision the Flemish and Walloon decrees both cite by number) |
| Deadline, other leases including commercial | **4 months** |
| Cost, main residence | free |
| Cost, other leases | **0.2%** of total rent plus charges over the term, minimum **50 EUR** |
| Who | the landlord for a residential lease; the tenant may also register it |
| How, since 20 March 2025 | **MyRent only**, digital. Paper is accepted only on force majeure or technical failure |
| Brussels, since the Constitutional Court judgment of 3 April 2025 | **both** the federal MyRent and the regional **IRISrent**. The Court annulled the Brussels provision that made regional registration exclusive, so neither replaces the other |
| Brussels consequence of not registering | the rent **cannot be indexed** |
| Mixed contracts | only the housing part registers free, and only if the two are separate contracts |

`leases.leaseRegistered` is a single boolean. For Brussels that is now **one boolean short**: a Brussels lease is registered federally, regionally, both or neither, and only one of those states permits indexation. The planner should decide whether phase 14 widens it or records the gap for a later phase; the lease document itself should state the duty, the deadline and, for Brussels, both registries.

---

## Clause Verdict Matrix

> These are the sourced verdicts the owner approves. Verdicts marked HIGH rest on a statutory text read in this session. Verdicts marked MEDIUM or LOW rest on the absence of a statute plus commentary, which is exactly the case the catalogue's `permitted_unenforceable` value exists for.

### Clause 1: animals forbidden

| Region | Lease types | Verdict | Confidence | Basis |
|---|---|---|---|---|
| **Brussels** | all residential and student, leases **concluded or renewed from 1 November 2024** | **`void`** | HIGH | CBL art. 218/1, via the ordonnance of 4 April 2024: "Toute disposition interdisant purement et simplement la détention d'un animal de compagnie dans les lieux loués n'est pas valable." A conditional clause remains valid: the contract may make keeping an animal conditional on the absence of nuisance, and may limit the number or the species on reasonable grounds |
| **Brussels** | leases concluded or renewed **before 1 November 2024** | `permitted_unenforceable` | MEDIUM | The prohibition is in the new regime only. Older leases fall back to the general case law position |
| **Flanders** | all | `permitted_unenforceable` | MEDIUM-LOW | The Woninghuurdecreet never uses the word "dier" anywhere [VERIFIED: full-text search]. The position rests on quiet enjoyment (art. 14), on ECHR art. 8, and on Flemish first-instance case law that commentators describe as moving against absolute bans while at least one reported justice of the peace upheld one |
| **Wallonia** | all | `permitted_unenforceable` | MEDIUM-LOW | The décret never uses "animal" outside a minister's job title [VERIFIED: full-text search]. Same reasoning as Flanders |

**This corrects the proposed verdict in `14-OPTIONAL-CLAUSES.md`**, which had `permitted_unenforceable` in all three regions. Brussels is harder than that now, and a landlord who prints a blanket ban on a Brussels lease signed today is printing something the Code declares invalid.

**Recommendation, which the owner's file already anticipated:** offer the nuisance-and-damage variant as a **separate `enforceable` clause in all three regions and all types**. Brussels expressly blesses it ("conditionner la détention des animaux à l'absence de nuisance"), and it is the version that holds in Flanders and Wallonia too. The pair is: a conditional clause that is enforceable everywhere, and a blanket ban that is void in Brussels from 1 November 2024 and unenforceable elsewhere.

### Clause 2: first year, three months notice by either party, no indemnity

Split in two, as `14-OPTIONAL-CLAUSES.md` proposed. The research confirms the split and hardens both halves.

**2a. Tenant half: the landlord waives the statutory early-termination indemnity in year one.**

| Region and type | Verdict | Confidence | Basis |
|---|---|---|---|
| Flanders, Wallonia, Brussels, all residential types | `enforceable` | HIGH | The indemnity is the landlord's own claim. Waiving it is a deviation in the protected party's favour, which mandatory-in-favour-of-the-tenant law permits. Flemish art. 22 §2 proves the inverse: the legislator had to legislate expressly to let one narrow category of lease exclude the tenant's exit right, which it would not have needed if parties could freely vary it against the tenant |
| Student, all three regions | `enforceable` but **redundant or wrong-shaped** | HIGH | The student regimes do not have a year-one indemnity in the same shape. Brussels already gives the student 2 months notice with no indemnity (CBL 256 §2), so the clause adds nothing. Wallonia's student indemnity is 3 months with named exceptions (art. 81), and a waiver of it is a concession that holds. Flanders has no general student exit at all (art. 64), so the clause does not engage |
| Commercial | not offered | - | The 1951 Act has its own regime (see Open Questions) |

**2b. Landlord half: the landlord may end the lease in year one on three months notice.**

| Region and type | Verdict | Confidence | Basis |
|---|---|---|---|
| Flanders, 9 years | **`void`** | HIGH | Arts. 17 to 19 are a closed list and none of them is a year-one three-month exit. Art. 6 makes Title 2 mandatory |
| Flanders, short | **`void`** | HIGH | Art. 21 §1 al. 2 disapplies arts. 17 to 20 entirely. The landlord has no early exit to extend |
| Flanders, student | **`void`** | HIGH | Art. 64 gives the landlord nothing, and art. 54 makes Title 3 mandatory with no escape clause |
| Wallonia, 9 years | **`void`** | HIGH | Art. 55 §§2 to 4 is a closed list and each paragraph says the parties may "exclure ou limiter" the right, never extend it |
| Wallonia, short | **`void`** | HIGH | Art. 55 §6 al. 5 is explicit: the landlord may end early **only after the first year**, only on the §2 ground, with 3 months notice **and** one month's indemnity. The proposed clause contradicts all three conditions at once |
| Wallonia, student | **`void`** | HIGH | Chapter V gives the landlord no early exit; art. 84 makes it mandatory |
| Brussels, 9 years | **`void`** | HIGH | CBL 237 §§2 to 4, same closed-list structure, same exclude-or-limit wording |
| Brussels, short | **`void`** | HIGH | CBL 238: only after the first year, personal occupation only, 3 months and 1 month indemnity. Works and no-motive exits do not apply to short leases at all |
| Brussels, student | **`void`** | HIGH | CBL 256: the landlord may terminate only at expiry with 3 months notice |
| **Lifetime, all three regions** | **`void` recommended, genuinely unsettled** | **LOW** | Flemish art. 23, Walloon art. 55 §8 and Brussels CBL 239 §2 all say the landlord's statutory exits do not apply "unless the parties agree otherwise". The settled reading is that the parties may **opt back into the statutory grounds**, not invent new ones, because those grounds remain mandatory in their own terms. But the text does not say so in words, and this is the one configuration where a competent lawyer could argue the other way. **Recommend `void`, and name this as the question for the lawyer** |

The practical point the owner's file already made and the research supports: printing a sentence that reads as mutual when it is enforceable in one direction only is worse than printing nothing. A landlord who believes they bought a year-one exit and did not is in a worse position than one who was told no.

### Clause 3: a fixed entity for the ingoing and outgoing inventory, whose finding is final

| Region | Lease types | Verdict | Confidence | Basis |
|---|---|---|---|---|
| Flanders | all residential and student | `enforceable` | HIGH | Art. 9 §1 requires the inventory to be contradictory and at joint cost; nothing forbids the parties naming the person who draws it up. Art. 56 extends art. 9 to student leases |
| Wallonia | all residential and student | `enforceable` **with a cost constraint** | HIGH | Art. 27 §1 expressly contemplates "désignation conjointe d'un expert" with costs "à frais communs et à part égale". **But art. 25/1 deems unwritten any clause charging a third party's intervention costs to the tenant unless the tenant commissioned it.** A joint appointment with equal shares survives; any other cost split against the tenant does not |
| Brussels | all residential and student | `enforceable` | HIGH | CBL art. 220: the parties may agree to appoint one specialised third party and "les honoraires de l'expert seront partagés entre les parties" |

What the clause text must carry, which is SIG-13 in substance:

1. **One named entity for both the ingoing and the outgoing inventory**, which is the whole point: a different expert on the way out is how these disputes start.
2. **Who pays and in what share.** Default to equal shares in all three regions; in Wallonia equal shares is the only safe split.
3. **What happens if that entity is unavailable or has ceased trading** when the lease ends, which over a nine year lease is a realistic event. Without a fallback the clause fails at the moment it is needed.
4. **The deadline for the ingoing inventory relative to entry**, because all three regions close the window at one month of occupation, and in Flanders a judge can only be seized to appoint an expert **before** that month expires.
5. **An accurate description of what a binding third party finding does.** It binds the parties contractually and a court will normally hold them to it, but it can be set aside for manifest error or a procedurally unfair appraisal. The clause must not claim the finding is beyond review. In Brussels the Code itself says an inventory drawn by one party or by a single-party expert **can always be contested**, which is the statutory echo of the same point.
6. For Brussels specifically, **meter readings, meter numbers and EAN codes** in both inventories.

### Candidate clauses worth offering, with first-pass verdicts

Listed so discuss-phase and the owner have them in front of them rather than inventing them later. Each still needs owner approval.

| Clause | Flanders | Wallonia | Brussels | Note |
|---|---|---|---|---|
| Nuisance-and-damage pet conditions | `enforceable` | `enforceable` | `enforceable` | The partner to clause 1. Brussels expressly permits it |
| Subletting and assignment prohibited | `enforceable`, restates art. 31 and 32 | `enforceable` | `enforceable` | **Flemish student lease:** art. 59 already prohibits it and forces consent for exchange programmes and internships, so the clause is a restatement that must not contradict the exception |
| Tenant insurance against fire and water damage, with annual proof | `enforceable` | `enforceable` | **statutory default from 1 Nov 2024** (CBL 220/1), and the parties may contract out of it | A Brussels lease that is silent already imposes it; a clause there should restate rather than invent |
| Smoking prohibited | likely `permitted_unenforceable` | likely `permitted_unenforceable` | likely `permitted_unenforceable` | Same structural problem as a pet ban: no statute, private life, nuisance framing holds better. Needs its own research pass before it ships |
| Garden and maintenance split | `enforceable` within arts. 25 to 28 | `enforceable` | `enforceable` within CBL 223 | Each region has (or will have) a government list of small repairs. Flanders must publish a **separate list for student leases** (art. 58 al. 2) |
| Ingoing inventory deadline as a standalone | `enforceable` | `enforceable` | `enforceable` | Cannot extend past the statutory one month |
| Works and alterations by the tenant | `enforceable` | `enforceable` | `enforceable` | Brussels CBL 221 gives the landlord energy and accessibility works rights in 9 year leases that a clause must not contradict |
| Syndic or house rules compliance | `enforceable` | `enforceable` | `enforceable` | Standard for an apartment in a co-ownership |
| Tacit renewal of a student lease | **`void`** | n/a, art. 80 regulates it | n/a, CBL 256 regulates it | Flemish art. 63: a tacit-renewal clause in a student lease "wordt voor niet geschreven gehouden" |
| Separate charges or a provision on a Flemish student lease | **`void`** | n/a | n/a | Flemish art. 60 requires an **all-in** rent covering use and all costs and charges, except energy, water and telecom consumption and the second-residence tax. A Flemish student lease therefore cannot carry `monthlyCharges` as a separate provision at all |

That last row is the sharpest example of SIG-10 and SIG-11 in one line: the same `leases.monthlyCharges` field that renders as a charges clause on a Flemish nine-year lease must **not** render at all on a Flemish student lease, and must render in four separate itemised particulars on any Walloon lease.

---

## Architecture Patterns

### System architecture

```
Landlord browser (Next.js, cookie session, credentials: include)
   |
   |  1. POST /api/v1/holosign/connect            (start an account request)
   |  2. GET  /api/v1/holosign/connection         (poll visible status)
   |  3. POST /api/v1/leases/:id/documents        (generate + send)
   |  4. POST /api/v1/leases/:id/documents/upload (multipart, own agreement)
   |  5. GET  /api/v1/lease-documents/:id/file    (stream stored bytes)
   v
Caddy  ->  Hono API (PM2, port 4100)
   |
   +-- csrf() + authMiddleware + requireAuth  (already global)
   |
   +-- services/leaseDocument.ts (pure)  --> lib/letterDocument.ts
   |        words, law, clause selection        {blocks, language, title}
   |                                                   |
   +-- lib/pdfLetter.ts  renderSignableLetterPdf() -----+
   |        single pdfkit draw pass -> { bytes, anchors[] }
   |
   +-- lib/holosignUpload.ts (pdf-lib)   upload + generated signature page -> merged bytes
   |
   +-- lib/holosign.ts  multipart create -> send -> (later) download
   |        Idempotency-Key, {error, code} envelope, Retry-After
   |
   +-- routes/holosignWebhook.ts   raw body -> HMAC -> webhook_events insert-first
   |
   +-- jobs/holosignReconcileWorker.ts   cron, getScheduleTimezone()
   |        non-terminal docs -> GET /documents/{id} -> download -> LONGBLOB
   |
   +-- jobs/holosignConnectPollWorker.ts cron
            pending requests -> GET /account-requests/{id} -> collect key once
                                                 |
                                                 v
                              MariaDB: holosign_connections (encrypted key)
                                       holosign_requests   (polled state)
                                       lease_documents     (LONGBLOB)
                                       webhook_events      (existing)
                                                 |
                                            mysqldump
```

### Pattern 1: anchors from the draw pass, threaded out without breaking four callers

**What:** add a second entry point to `pdfLetter.ts` that returns the anchors the draw pass produced, alongside the bytes.

**Why this shape:** `renderLetterPdf` has four call sites today (`formalNotice.ts:368`, `paymentFollowUp.ts:672`, and two in `scripts/formalNoticeSample.ts`) and one of its outputs ends up in a court file. Changing its return type touches all four for no benefit. Add, do not change.

**The coordinate conversion, which is simpler than it looks:**

```typescript
// A4 in PostScript points, already constants in pdfLetter.ts.
const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;

export interface SignatureAnchor {
  /** Which signer this box belongs to: "landlord", "tenant-0", "tenant-1". */
  signerKey: string;
  /** 1-based, because Holosign's ApiField.page has `minimum: 1`. */
  page: number;
  /** All four are percentages of the page, 0 to 100. */
  x: number;
  y: number;
  width: number;
  height: number;
}
```

pdfkit's origin is the top-left corner with y increasing downward. Holosign's `y` is "the field's top edge [...] measured from the **top** of the page" [VERIFIED: pinned spec `ApiField.y`]. **There is no flip.** The conversion is `x / PAGE_WIDTH * 100` and `y / PAGE_HEIGHT * 100` and nothing else, which removes the single most likely place to get this wrong.

Two numbering traps in the same payload, both verified in the pinned spec:
- `ApiField.page` has `minimum: 1`, so pages are **1-based**.
- `ApiSigner.order` is documented as "Zero-based sequential signing order", so signers are **0-based**.

Getting the current page index during the draw pass: `renderLetterPdf` already constructs the document with `bufferPages: true`, so `doc.bufferedPageRange()` is available while drawing. The current page is `range.start + range.count - 1`, and the 1-based Holosign page is `range.count` while no `switchToPage` has run. `drawPageNumbers()` calls `switchToPage` at the very end, so anchors must be captured **before** that call, which they naturally are because the signature block is drawn during the block loop.

**The test SIG-04 demands.** It must fail on a value in points. The cheapest formulation that cannot pass accidentally:

```typescript
it("derives Holosign fields from the anchors the draw pass returned", async () => {
  const { bytes, anchors } = await renderSignableLetterPdf(leaseDocument(), { compress: false });
  const fields = holosignFieldsFrom(anchors);

  expect(anchors.length).toBeGreaterThan(0);
  for (const f of fields) {
    // A point value on A4 is >= 57 for any margin we use, so the upper bound
    // is what catches "71" where "11.9" was meant.
    expect(f.x).toBeGreaterThanOrEqual(0);
    expect(f.y).toBeGreaterThanOrEqual(0);
    expect(f.x + f.width).toBeLessThanOrEqual(100);
    expect(f.y + f.height).toBeLessThanOrEqual(100);
    expect(Number.isInteger(f.page) && f.page >= 1).toBe(true);
  }
  // The pages the fields claim must exist in the bytes that were produced.
  expect(Math.max(...fields.map((f) => f.page))).toBeLessThanOrEqual(pageCountOf(bytes));
});
```

The last assertion is the one that makes this a guard rather than a range check: it ties the field metadata to the **same bytes**, so a page number re-derived from a different render fails. Count the pages with `/Type\s*/Page[^s]/g` on the uncompressed bytes, which is the technique `pdfLetter.test.ts` already uses, or with `pdftotext`, which is already a test dependency on this machine.

### Pattern 2: appending a signature page to an uploaded PDF

**What:** pdfkit draws a Rentular signature page (in the lease's language, with the anchors), pdf-lib concatenates it onto the upload. pdf-lib never draws and never embeds a font, so the Liberation Sans and NFC guarantees stay inside pdfkit where they already are.

```typescript
import { PDFDocument } from "pdf-lib";

export interface AppendResult {
  bytes: Buffer;
  /** Anchors with `page` shifted by the upload's own page count. */
  anchors: SignatureAnchor[];
  uploadedPageCount: number;
}

export async function appendSignaturePage(
  uploaded: Buffer,
  renderPage: (size: [number, number]) => Promise<{ bytes: Buffer; anchors: SignatureAnchor[] }>,
): Promise<AppendResult> {
  const src = await PDFDocument.load(uploaded);            // throws on an encrypted file
  const uploadedPageCount = src.getPageCount();
  const first = src.getPage(0);
  const { width, height } = first.getSize();               // points

  const page = await renderPage([width, height]);          // pdfkit draws at the upload's own size
  const addition = await PDFDocument.load(page.bytes);
  const [copied] = await src.copyPages(addition, [0]);
  src.addPage(copied);

  return {
    bytes: Buffer.from(await src.save()),
    anchors: page.anchors.map((a) => ({ ...a, page: a.page + uploadedPageCount })),
    uploadedPageCount,
  };
}
```

[CITED: pdf-lib.js.org/docs/api/classes/pdfdocument for `load(pdf: string | Uint8Array | ArrayBuffer, options: LoadOptions)`, `getPageCount(): number`, `getPages(): PDFPage[]`, `copyPages(srcDoc, indices): Promise<PDFPage[]>`, `addPage(page?)`, `save(options): Promise<Uint8Array>`]

Four details that are easy to get wrong:

1. **Buffer in, Buffer out.** `load` accepts a `Uint8Array`, and a Node `Buffer` **is** a `Uint8Array`, so the upload goes straight in. `save()` returns a `Uint8Array`, so wrap it in `Buffer.from(...)` before it meets mysql2.
2. **Render the appended page at the upload's own page size**, not always A4. pdfkit accepts `size: [width, height]` in points. The percentage coordinates are per page, so an A4 page appended to a US Letter document would still place correctly, but it would look like a different document stapled on, and that is what a tenant sees.
3. **An encrypted upload throws.** `LoadOptions.ignoreEncryption` exists [CITED: pdf-lib.js.org/docs/api/interfaces/loadoptions], and the default is not to ignore. Do **not** set it to true as a convenience: a password-protected PDF that loads with `ignoreEncryption` can still be undecryptable content. Catch the error and tell the landlord their file is password protected, in four languages. Write a test with an encrypted fixture.
4. **Page count is the only geometry you strictly need**, because the anchors are on our own page. Reading `getSize()` is for looks, not correctness, so a failure there should degrade to A4 rather than reject the upload.

### Pattern 3: multipart upload in Hono 4.12 with the ceiling enforced before the bytes

[VERIFIED: source of `hono/dist/middleware/body-limit/index.js`, `hono/dist/utils/body.js` and `hono/dist/request.js` in `node_modules`]

```typescript
import { bodyLimit } from "hono/body-limit";

/** 4,000,000 is Holosign's file ceiling; the multipart envelope needs headroom. */
const HOLOSIGN_FILE_MAX = 4_000_000;
const MULTIPART_MAX = 4_200_000;

leasesRouter.post(
  "/:id/documents/upload",
  bodyLimit({ maxSize: MULTIPART_MAX, onError: (c) => c.json({ error: "File too large", code: "FILE_TOO_LARGE" }, 413) }),
  async (c) => {
    const form = await c.req.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return c.json({ error: "No file", code: "NO_FILE" }, 400);

    const bytes = Buffer.from(await file.arrayBuffer());
    if (bytes.length > HOLOSIGN_FILE_MAX) return c.json({ error: "File too large", code: "FILE_TOO_LARGE" }, 413);
    if (bytes.subarray(0, 5).toString("latin1") !== "%PDF-") {
      return c.json({ error: "Not a PDF", code: "INVALID_UPLOAD" }, 400);
    }
    // ... ownership check on the lease, then appendSignaturePage
  },
);
```

How the ceiling is actually enforced, which is the question asked:

- When the request carries a `Content-Length` and **no** `Transfer-Encoding`, which is every browser `fetch` with a `FormData` body, `bodyLimit` compares the header to `maxSize` and calls `onError` **before reading a single byte of the body**. It returns 413 without touching the stream.
- When the request is chunked, `bodyLimit` wraps `c.req.raw.body` in a counting `ReadableStream` and errors the stream the moment the running total exceeds `maxSize`. Bytes do flow, but memory is bounded by `maxSize`.
- A lying `Content-Length` smaller than the real body does not defeat this, because Node's HTTP server does not deliver more than `Content-Length` bytes on a non-chunked HTTP/1.1 request.
- `bodyLimit` measures the **whole multipart envelope**, not the file part, which is why `MULTIPART_MAX` sits above `HOLOSIGN_FILE_MAX` and the exact file size is re-checked after parsing. Setting both to 4,000,000 would reject a 3.99 MB file because of boundary and header overhead.

Hono's own `parseBody` just calls the runtime's `Request.formData()` [VERIFIED: `utils/body.js`], so this is Node 20's undici multipart parser and the file part arrives fully buffered in memory as a `File`. For a 4 MB ceiling that is acceptable and avoids a streaming-to-disk story in a repo that has **no file storage of any kind today**. Prefer `c.req.formData()` over `c.req.parseBody()`: `parseBody` builds an intermediate plain object and buys nothing here.

**CSRF is already handled and must not be weakened.** Hono's `csrf()` middleware guards exactly the content types a cross-site HTML form can send, and its regex names `multipart/form-data` explicitly [VERIFIED: `middleware/csrf/index.js`]. The global `app.use("*", ...)` in `index.ts` applies it to every path not in `shouldSkipCsrf`. The upload route must **not** be added to that skip list. The Holosign webhook route **must** be, following the `/api/v1/webhooks/` and `/api/v1/stripe/webhook` precedent, because it authenticates with a provider signature rather than a cookie.

### Pattern 4: a 4 MB LONGBLOB through mysql2 and Drizzle

Three facts, all read from the installed packages rather than from documentation:

**1. Drizzle 0.36 has no blob column type.** The `mysql-core/columns/` directory contains `binary`, `varbinary`, `char`, `varchar`, `text`, `json`, the numerics, the dates, `enum` and `custom`. There is no `blob`, `tinyblob`, `mediumblob` or `longblob`. [VERIFIED: directory listing of the installed `drizzle-orm@0.36.4`] `varbinary` is capped by the MySQL row limit and is not an option for 4 MB. So the column needs `customType`:

```typescript
import { customType } from "drizzle-orm/mysql-core";

/** LONGBLOB. Drizzle 0.36 ships no blob type for MySQL, so declare it. */
export const longblob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "longblob",
});

export const leaseDocuments = mysqlTable("lease_documents", {
  // ...
  completedPdf: longblob("completed_pdf"),
  completedPdfBytes: int("completed_pdf_bytes"),
  completedPdfSha256: char("completed_pdf_sha256", { length: 64 }),
});
```

Reading back works without a mapper: Drizzle's mysql2 session installs a `typeCast` that special-cases only `TIMESTAMP`, `DATETIME` and `DATE` and calls `next()` for everything else [VERIFIED: `drizzle-orm/mysql2/session.cjs`], so mysql2's default casting returns a BLOB column as a `Buffer`.

**2. Drizzle's mysql2 driver always uses the text protocol, and that hex-doubles the blob.** Every `MySql2PreparedQuery.execute` path calls `client.query(rawQuery, params)` or `client.query(query, params)`; `client.execute` appears only in an internal `all()` helper [VERIFIED: `drizzle-orm/mysql2/session.cjs` lines 72, 96, 108, 191]. mysql2's `query` with array params formats client-side through `sql-escaper`, whose `bufferToString` is `` `X${escapeString(buffer.toString('hex'))}` `` [VERIFIED: `sql-escaper@1.5.2/lib/index.js:420`]. A 4,000,000 byte PDF therefore becomes an **8,000,000+ character SQL statement**, built as a JavaScript string and then encoded into the outgoing packet.

So the honest answer to "does anything in the driver path copy it twice" is **yes, and worse**: on the Drizzle path the bytes are hex-expanded to 2x as a string and that string is then written into a packet buffer, so the transient cost is roughly 3x to 4x the blob and the **wire size is 2x**. `max_allowed_packet` on m1 must clear **about 8.1 MB**, not 4 MB. MariaDB's default is 16 MB, which clears it, but the operator check the owner already mandated should be measured against 8.1 MB and the result recorded.

**3. The binary protocol does not do this, and is one call away.** `connection.execute()` uses a prepared statement, and mysql2 encodes a `Buffer` parameter as `Types.BLOB` with `writeLengthCodedBuffer`, which is one length prefix plus one copy of the bytes [VERIFIED: `mysql2/lib/packets/encode_parameter.js:71-78` and `packets/execute.js`]. The packet is then about 4 MB, not 8 MB.

**Recommendation:** write the blob with a direct `pool.execute()` and read it back with Drizzle. That needs a handle on the mysql2 pool, which `packages/db/src/connection.ts` does not export today (it only exports `getDb`, `applyUtcSession`, `buildPoolOptions` and `UTC_SESSION_SQL`). Export the pool, or add a narrow `insertDocumentBytes()` helper inside `packages/db` so the raw pool does not leak. Either way the planner should treat it as a small deliberate change to `connection.ts` rather than something a task stumbles into. If the planner prefers not to touch `connection.ts`, the Drizzle path works provided `max_allowed_packet` clears 8.1 MB, and the tradeoff should be written down rather than discovered in production.

Also worth stating because the owner chose the database for backup reasons: **`mysqldump` has its own `max-allowed-packet`**, and restoring a dump containing multi-megabyte blobs needs the client and server limits to clear the dumped row. Verify the restore, not only the dump. `--hex-blob` makes the dump portable at the cost of doubling those rows in the dump file.

**The BullMQ rule the owner already stated, with the reason:** a `Buffer` serialises through BullMQ's JSON payload as `{"type":"Buffer","data":[...]}` and comes back as a plain object, not a Buffer. The reconciler worker must download and write the bytes **inside the job**, passing only identifiers through the queue.

### Pattern 5: the connection as durable polled state (SIG-16)

This repo has the pieces already and the planner should assemble rather than invent.

**For the encrypted per-landlord credential and the status projection, copy `apps/api/src/lib/gocardlessConnections.ts`.** Its shape is exactly right: a `ConnectionRow` type, a `toConnectionStatus(row)` whose doc comment reads "Only these fields of a connection row ever leave the API", `loadConnection`, `loadActiveCredentials`, `saveConnection`, `revokeConnection(ownerId, reason)` and `recordConnectionError(ownerId, message)`. SIG-14's "never sent to any client" is enforced by the projection function, not by remembering to omit a field at each call site.

**For the encrypted columns, copy the `bank_connections` triplet convention:** `encrypted_access_token TEXT`, `token_iv VARCHAR(64)`, `token_auth_tag VARCHAR(64)`, because `encryption.ts` returns `{ encrypted, iv, tag }` as three base64 strings. Note that `import_sessions` uses `VARCHAR(50)` for the same iv and tag; 64 is the right size and the one to follow.

**For the polled status with five outcomes, copy the `import_sessions` pattern:** a `mysqlEnum` status column, a `json` progress column, the BullMQ job id stored on the row, and a `GET` route the browser polls. The Holosign status enum is `pending | approved | declined | expired | collected`, plus whatever terminal error state the planner wants. Remember the project's enum rule from MEMORY: **enum values append last** in the hand-written DDL.

**For the cron, copy any of the eleven existing registrations**, for example `setupIndexationAlertSchedule()`: remove existing repeatables by key first (idempotent setup), then add with `repeat: { pattern, tz: getScheduleTimezone() }`. Never pass a bare pattern without a timezone; `lib/timezone.ts` exists precisely so that nobody does.

**For the OAuth-style correlation, do not copy `bankOAuthState.ts`.** It is a signed JWT carrying state through a redirect, and the Holosign account-request flow has no redirect carrying state: the spec says the `return_url` is a button on a page with nothing appended. Correlation is the request id in our own table, full stop. Reaching for the JWT helper here would be cargo cult.

**The four-cause 409.** `POST /account-requests/{id}/key` returns a single `INVALID_STATE` for not-approved, already-collected, deadline-passed and dead-connection. The collector must therefore `GET /account-requests/{id}` first and branch on that request's own `status` and `key_collected`, never on the 409. SIG-16 says this and the code must make it structurally hard to do otherwise: have the collect helper take the freshly read request as a parameter rather than fetching it itself.

**`expires_at` means two different things** depending on `status`: the approval deadline while `pending`, the key collection deadline once `approved`. Store it under one column but never render it without reading `status` in the same breath. A labelled union in TypeScript is the cheap guard.

### Pattern 6: the webhook receiver

Copy `apps/api/src/routes/stripe.ts` lines 100 to 177 structurally:

1. `const body = await c.req.text()` **before anything else**, exactly as `stripe.ts:118` and `webhooks.ts:38` already do.
2. Parse the `Holosign-Signature: t=<ts>,v1=<hex>` header, recompute `HMAC-SHA256(secret, "<t>.<rawBody>")`, compare with `crypto.timingSafeEqual` on equal-length buffers (compare lengths first, because `timingSafeEqual` throws on a length mismatch).
3. Reject a `t` outside the replay window.
4. **Insert into `webhook_events` first**, with `status: "processing"`, and treat a duplicate key error as an acknowledged repeat. `isDuplicateKey` already exists in `stripe.ts:43`, and three near-identical copies exist elsewhere; this phase should reuse one rather than add a fifth.
5. Only then parse the JSON and act, marking the row `processed`, `skipped` or `failed`.

One caution the existing code does not have to worry about: `webhook_events.event_id` is `VARCHAR(255) NOT NULL UNIQUE` and is **global across providers**. Holosign envelope ids must be namespaced on insert (`holosign:<id>`) so a collision with a Stripe or GoCardless id cannot silently swallow a delivery.

### Pattern 7: document text modules

Follow `apps/api/src/services/formalNoticeText.ts` exactly. Its header states the contract: "This module is pure: no database, no pdfkit, no filesystem, no clock. Every fact it needs is a parameter, the letter date included, so a letter is reproducible from its stored inputs." Four-language dictionaries live inline, keyed `nl`, `fr`, `de`, `en`, and the module returns `{ document, ... }` where `document` is a `LetterDocument`.

For a lease the same shape generalises to `buildLease(params) -> { document, anchors, clauses }` where `params` carries region, type, language, parties, premises, money, the selected clause ids and the signing date. The clause catalogue is a separate pure module keyed by `(clauseId, region, leaseType)` returning `{ verdict, text, reason }` in four languages, and the builder **drops any clause whose verdict is `void`** before a block is emitted, so SIG-09's refusal is a property of the builder rather than a check someone has to remember.

`LetterBlock` needs two new kinds for a lease, as the owner decided: a `heading` and a `numbered article`. Add them to the union in `letterDocument.ts` and to the `switch` in `drawBlock`, which is exhaustive and will fail to compile until both are handled. That exhaustiveness is the reason to extend the union rather than bypass it.

---

## Don't Hand-Roll

| Problem | Do not build | Use instead | Why |
|---------|--------------|-------------|-----|
| Reading an uploaded PDF's page count or geometry | A `%PDF` / `/Type /Page` byte scanner | `pdf-lib` `getPageCount()` and `getSize()` | Linearised files, object streams, cross-reference streams and incremental updates all defeat naive scanning. The existing test's regex count works only because we also control `compress: false` |
| Concatenating two PDFs | Byte concatenation or xref rewriting | `pdf-lib` `copyPages` + `addPage` | Object renumbering, the cross-reference table and the page tree all have to be rebuilt |
| Multipart parsing | A boundary splitter | `c.req.formData()` (Node 20 / undici, via Hono) | Already in the runtime, already tested, handles quoted boundaries and encodings |
| An upload size ceiling | Counting bytes in the handler | `hono/body-limit` | It rejects on `Content-Length` before any byte is read, which a handler-level check cannot do |
| CSRF on a multipart POST | A custom token | the existing global `csrf()` | It already covers `multipart/form-data` by content type. Do not add the route to `shouldSkipCsrf` |
| Encrypting the Holosign key | A fresh AES wrapper | `lib/encryption.ts` | AES-256-GCM, fails closed on a missing or weak `AUTH_SECRET`, already audited |
| Constant-time comparison | `===` or a loop | `crypto.timingSafeEqual` | Length check first, because it throws on unequal lengths |
| Webhook deduplication | An in-memory `Set` | the `webhook_events` unique `event_id`, insert-first | Survives a restart, and the insert closes the window a check-then-act leaves open |
| A LONGBLOB column type | A hand-written `sql\`\`` fragment per query | `customType({ dataType: () => "longblob" })` | Keeps the column in the schema so the DDL parity test can see it |
| Timezone-correct cron scheduling | A UTC pattern | `getScheduleTimezone()` | Eleven existing crons already do this, and the scheduling-timezone decision is recorded |
| Belgian date and money formatting | `toLocaleString` ad hoc | `lib/belgianFormat.ts` (`formatEur`, `formatLongDate`, `formatShortDate`, `formatMonthYear`, `letterLanguage`) | dd/mm/yyyy and the Belgian decimal comma are already solved, and `formalNoticeText.ts` shows the usage |
| Unicode-safe drawing | Calling `doc.text` directly | the `draw()` helper in `pdfLetter.ts` | It NFC-normalises in exactly one place; a decomposed accent from a macOS browser renders as garbage otherwise |

**Key insight:** every one of the rows above already exists in this repository or in the installed runtime. The genuinely new code in this phase is the Belgian legal text, the clause catalogue, the anchor plumbing and the Holosign client. Everything else is assembly, and a plan that writes new infrastructure for any of these rows has taken a wrong turn.

---

## Common Pitfalls

### Pitfall 1: the 4 MB ceiling checked against the wrong number
**What goes wrong:** the operator verifies `max_allowed_packet > 4 MB`, the DDL ships, and the first 3.5 MB certificate-stamped PDF fails with a packet error because the Drizzle path sent 7 MB of hex.
**Why:** Drizzle's mysql2 driver uses the text protocol, which hex-encodes a Buffer parameter at two characters per byte.
**Avoid:** check against roughly 8.1 MB, or write the blob with `pool.execute()` on the binary protocol and check against roughly 4.2 MB. Record which path was chosen next to the number that was verified.
**Warning signs:** `ER_NET_PACKET_TOO_LARGE`, or a connection that resets with `PROTOCOL_PACKETS_OUT_OF_ORDER` instead of a clean error.

### Pitfall 2: a Buffer through a BullMQ payload
**What goes wrong:** the stored PDF is a few hundred kilobytes of JSON that is not a PDF.
**Why:** BullMQ serialises job data as JSON; a Buffer becomes `{"type":"Buffer","data":[...]}` and returns as a plain object.
**Avoid:** the queue carries identifiers only. The worker downloads and writes inside the job.
**Warning signs:** a stored blob whose first five bytes are not `%PDF-`. Assert that invariant in a test and on write.

### Pitfall 3: the idempotency key that serialises to `[object Object]`
**What goes wrong:** every create collapses onto one key, and the provider replays one stored response forever.
**Why:** this repo has already shipped exactly this bug against GoCardless.
**Avoid:** a test that asserts the literal header string. Not that a key was passed, the actual value.
**Warning signs:** `409 IDEMPOTENCY_CONFLICT` on an unrelated send, or a document id that is identical across two leases.

### Pitfall 4: 1-based pages and 0-based signer order in one payload
**What goes wrong:** a signature box lands on the wrong page, or the signing order is off by one so the tenant is asked first.
**Why:** `ApiField.page` has `minimum: 1`; `ApiSigner.order` is documented as zero-based. Two conventions, one request body.
**Avoid:** name them in the types (`page1Based`, `order0Based` if the planner wants it blunt) and assert both in the SIG-04 test.
**Warning signs:** a field on the last page of a two-page document appearing on page one.

### Pitfall 5: re-serialising the webhook body before verifying
**What goes wrong:** every signature fails, or worse, verification is quietly skipped to make it work.
**Why:** `JSON.stringify(JSON.parse(body))` does not round-trip key order or whitespace, and the HMAC is over the raw bytes joined to the timestamp.
**Avoid:** `await c.req.text()` first, verify, then parse. Both existing receivers already do this.
**Warning signs:** a verification that passes locally against a hand-built fixture and fails against every real delivery.

### Pitfall 6: treating 401 as a transient failure
**What goes wrong:** a landlord sees "send failed, try again", tries again for a week, and their connection is dead the whole time.
**Why:** a missing header, a malformed header and a revoked key all return an identical `401 UNAUTHORIZED`, deliberately, and a key can start answering 401 at any time.
**Avoid:** any 401 on a landlord's key sets the connection to a reconnect-required state and surfaces "reconnect your signing account". SIG-15 requires it, and the documented recovery is a fresh account request.
**Warning signs:** a connection row that has been `active` for weeks with a growing `lastError`.

### Pitfall 7: a void clause that warns instead of refusing
**What goes wrong:** a landlord prints a blanket pet ban on a Brussels lease signed in 2026 and the tenant believes it.
**Why:** a warning that can be clicked through will be clicked through.
**Avoid:** the builder drops `void` clauses before emitting blocks, and a test renders a lease with every clause switched on in every region and type and asserts no void clause text appears in the output.
**Warning signs:** a `confirm()` dialog anywhere near the clause toggles.

### Pitfall 8: one lease template parameterised by region
**What goes wrong:** a Walloon lease without the PEB date and index, a Brussels lease without the reference rent, a Flemish student lease with a separate charges provision that art. 60 forbids.
**Why:** the three statutes have different mandatory lists and the student regimes are genuinely different documents.
**Avoid:** the content selection is keyed by `(region, leaseType)` from the start, and a test asserts that each region's mandatory particulars all appear in the extracted text, which `pdftotext` already makes easy.
**Warning signs:** a single `leaseBlocks()` function with `if (region === ...)` branches inside paragraphs.

### Pitfall 9: an encrypted or corrupt upload crashing the request
**What goes wrong:** a 500 and a stack trace where the landlord needed "this file is password protected".
**Why:** `PDFDocument.load` throws on an encrypted document unless `ignoreEncryption` is set, and on malformed bytes regardless.
**Avoid:** magic-byte check first, then `load` inside a try, then a named error code in four languages. Do not set `ignoreEncryption: true` to make the error go away.
**Warning signs:** a generic catch-all around the whole handler.

### Pitfall 10: the explanatory annex forgotten
**What goes wrong:** a Walloon or Brussels lease is sent for signature without the government annex that the statute requires to be attached to it.
**Why:** it is a separate PDF Rentular does not author, so it is easy to treat as somebody else's problem.
**Avoid:** decide explicitly in the plan. Either the annex is merged in (the same pdf-lib append helper), or the lease carries the reference and the landlord is told to attach it, and the UI says so.
**Warning signs:** the word "annex" appearing nowhere in the phase's tasks.

### Pitfall 11: adding the upload route to `shouldSkipCsrf`
**What goes wrong:** a cross-site HTML form posts a PDF to a logged-in landlord's lease.
**Why:** `multipart/form-data` is a simple request type that needs no preflight, and someone debugging a 403 will reach for the skip list.
**Avoid:** the skip list is for provider-signed webhooks and `Bearer rtl_` tokens only, which its own doc comment already says. Debug the `Origin` header instead.
**Warning signs:** a diff touching `csrfPolicy.ts` in this phase.

---

## Code Examples

### Belgian formatting and four languages, the existing pattern

```typescript
// Source: apps/api/src/services/formalNoticeText.ts (this repo, verified)
import {
  formatEur, formatLongDate, formatShortDate, letterLanguage, type LetterLanguage,
} from "../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../lib/letterDocument";

const TEXT: Record<LetterLanguage, { subject: string; /* ... */ }> = {
  nl: { subject: "..." },
  fr: { subject: "..." },
  de: { subject: "..." },
  en: { subject: "..." },
};
```

### A repeatable cron with a resolved timezone

```typescript
// Source: apps/api/src/jobs/indexationAlertWorker.ts (this repo, verified)
export async function setupHolosignReconcileSchedule(): Promise<void> {
  const existing = await holosignReconcileQueue.getRepeatableJobs();
  for (const job of existing) await holosignReconcileQueue.removeRepeatableByKey(job.key);

  const tz = getScheduleTimezone();
  await holosignReconcileQueue.add("reconcile-holosign", {}, {
    repeat: { pattern: "*/15 * * * *", tz },
    removeOnComplete: { count: 100 },
    removeOnFail: { count: 50 },
  });
}
```

Fifteen minutes is cheap: the `read` bucket allows 600 requests a minute and a reconciler touches only non-terminal documents. The connection poller is documented at about once a minute per request with a seven day window, so a separate, lighter cron for pending requests is reasonable.

### Insert-first webhook dedupe

```typescript
// Source: apps/api/src/routes/stripe.ts:117-137 (this repo, verified)
try {
  await db.insert(webhookEvents).values({
    id: rowId,
    eventId: `holosign:${envelope.id}`,   // namespaced: event_id is globally unique
    resourceType: "holosign",
    action: envelope.event,
    resourceId: envelope.document_id ?? null,
    payload: envelope as unknown as Record<string, unknown>,
    status: "processing",
    receivedAt: new Date(),
  });
} catch (err) {
  if (isDuplicateKey(err)) return c.json({ received: true, duplicate: true });
  return c.json({ error: "Webhook storage failed" }, 500);
}
```

### A status projection that cannot leak the key

```typescript
// Source: apps/api/src/lib/gocardlessConnections.ts (this repo, verified)
/** Only these fields of a connection row ever leave the API. */
export function toConnectionStatus(row: ConnectionRow | null): HolosignConnectionStatus {
  if (!row) return { connected: false, status: null, /* ... */ };
  return {
    connected: row.status === "active" && !!row.encryptedKey,
    status: row.status,
    connectedAt: row.connectedAt ? row.connectedAt.toISOString() : null,
    lastError: row.lastError ?? null,
  };
}
```

---

## State of the Art

| Old approach | Current approach | When it changed | Impact on this phase |
|---|---|---|---|
| One federal Belgian residential lease law | Three regional decrees, each mandatory in its own terms | 2018 and 2019 | SIG-03 and SIG-11 exist because of this. A single template is wrong |
| Brussels: a blanket pet ban is a grey area | A blanket ban is invalid; conditional clauses remain valid | ordonnance of 4 April 2024, for leases concluded or renewed from **1 November 2024** | Clause 1's Brussels verdict becomes `void`, not `permitted_unenforceable` |
| Brussels deposit: 3 months | 2 months, five exhaustive forms | 1 November 2024 | Deposit validation per region |
| Wallonia deposit: 3 months | 2 months | décret of 19 May 2023 | Deposit validation per region |
| Brussels: tenant insurance optional unless agreed | Statutory default, with annual proof of premium, and the parties may contract out | 1 November 2024 (CBL 220/1) | The insurance clause is a restatement in Brussels, an addition elsewhere |
| Lease registration by post or at a counter | **MyRent only**, digital, force majeure aside | 20 March 2025 | What the lease document tells the landlord to do |
| Brussels: regional registration only | **Both** federal MyRent and regional IRISrent | Constitutional Court judgment, 3 April 2025 | `leases.leaseRegistered` is one boolean short for Brussels |
| Wallonia: inventory cost freely allocable | Any clause charging a third party's intervention to the tenant is deemed unwritten unless the tenant commissioned it | AGW of 29 April 2024, art. 25/1 | Clause 3's Walloon cost split must be equal shares on a joint appointment |

**Deprecated or simply wrong to assume:**
- That the "Belgian lease law" is the law of 20 February 1991. It is not, for any residential lease, in any region, and has not been since 2018 or 2019.
- That `pdf-lib` is actively maintained. It is not; it is widely used, which is a different property.
- That Drizzle has a blob type for MySQL. It does not, in 0.36.
- That `info.version` in the Holosign spec signals change. It has stayed `"1.0.0"` across three new endpoints and a new error code.

---

## Environment Availability

| Dependency | Required by | Available here | Version | Fallback |
|---|---|---|---|---|
| Node.js | everything | yes | 20.19.0 | none needed |
| pnpm | install, test | yes | 9.15.0 | none needed |
| `pdftotext` (poppler) | the document content tests, as `pdfLetter.test.ts` already uses it | yes | `/usr/bin/pdftotext` | the uncompressed `/Type /Page` regex the same test already uses |
| `qpdf` | nothing in the current plan | no | - | not needed; `pdftotext` covers the assertions |
| `mysql` client | the operator's `max_allowed_packet` check | yes (`/usr/bin/mysql`) | - | the operator runs it on m1 regardless |
| MariaDB `rentular` | the DDL and the blob round trip | **not reachable from this machine** | - | the operator checkpoint the owner already mandated |
| Redis | BullMQ workers | **not running locally** | - | the queue tests in this repo mock the queue; see `jobs/__tests__/` |
| Liberation Sans TTFs | every rendered document | yes, committed at `apps/api/assets/fonts/` | - | none; the renderer throws naming every path tried |
| Holosign sandbox | end-to-end verification of the account-request flow | **does not exist** | - | none. This is Open Question 4 in `14-PROVIDER-FACTS.md` and the reason the hidden paste path survives |
| `slopcheck` | the package legitimacy gate | **no, `pip` is absent** | - | manual registry checks, done above, plus a human-verify checkpoint |

**Missing with no fallback, blocking:**
- A Holosign sandbox. The connect flow cannot be exercised without sending a real approval email to a real address. The plan must contain a human checkpoint for the first real connect, and the hidden paste path must land in the same wave, not later.

**Missing with a fallback:**
- Local MariaDB and Redis. The repo's test suite already runs without either, and the blob round trip belongs in the operator's production smoke rather than in CI.

---

## Validation Architecture

### Test framework

| Property | Value |
|---|---|
| Framework | `vitest` 4.1.2 (`apps/api`), plus a bespoke Playwright runner in `e2e/` driven by `tsx src/run.ts` |
| Config file | `apps/api/vitest.config.ts`: `globals: true`, `environment: "node"`, `include: ["src/**/__tests__/**/*.test.ts"]`, `testTimeout: 10000` |
| Quick run command | `pnpm --filter @rentular/api exec vitest run src/<path>/__tests__/<file>.test.ts` |
| Full suite command | `pnpm --filter @rentular/api test` |
| Browser suite | `pnpm --filter @rentular/e2e test` (needs a running stack; `e2e/run-local.sh` and `run-compose.sh` exist) |
| Type gate | `pnpm --filter @rentular/api lint` (which is `tsc --noEmit`) |

### Phase requirements to test map

| Req | Behaviour | Type | Automated command | File exists? |
|---|---|---|---|---|
| SIG-03 | Each region's mandatory particulars appear in the rendered text, for every language and type | unit | `vitest run src/services/__tests__/leaseText.test.ts` | Wave 0 |
| SIG-03 | Belgian dates and amounts, and a non-Latin-1 name surviving into the extracted text | unit | `vitest run src/lib/__tests__/leasePdf.test.ts` | Wave 0 (model on `pdfLetter.test.ts`) |
| SIG-04 | Holosign fields derive from the anchors of the pass that produced the bytes; a points value fails | unit | `vitest run src/lib/__tests__/holosignAnchors.test.ts` | Wave 0 |
| SIG-05 | A completed document with no webhook is finished by one reconciliation run | unit, mocked client | `vitest run src/jobs/__tests__/holosignReconcile.test.ts` | Wave 0 |
| SIG-05 | Stored bytes start with `%PDF-` and the stored length matches | unit | same file | Wave 0 |
| SIG-06 | A forged, altered or stale signature changes nothing and is recorded as rejected | unit | `vitest run src/routes/__tests__/holosignWebhook.test.ts` | Wave 0 (model on `stripeWebhook.test.ts`) |
| SIG-06 | A redelivered envelope is acknowledged once | unit | same file | Wave 0 |
| SIG-07 | Each error code maps to its own message, branching on `code` not on text | unit | `vitest run src/lib/__tests__/holosignErrors.test.ts` | Wave 0 (model on `gocardlessErrors.test.ts`) |
| SIG-08 | No string in any of the four locale files, nor any document footer, contains "qualified", "gekwalificeerd", "qualifiée" or "qualifiziert" | unit | `vitest run src/__tests__/i18n-completeness.test.ts` (extend it) | exists, extend |
| SIG-09 | Every clause off, then every permitted clause on, renders exactly the expected set; a void clause never appears | unit | `vitest run src/services/__tests__/leaseClauses.test.ts` | Wave 0 |
| SIG-10 | The student document differs structurally per region and carries no separate charges provision in Flanders | unit | `vitest run src/services/__tests__/studentLeaseText.test.ts` | Wave 0 |
| SIG-11 | No clause text string is reused across two regions unless the catalogue records the sharing | unit | same file as SIG-09 | Wave 0 |
| SIG-12 | An upload over 4,000,000 bytes is refused; a non-PDF is refused; an encrypted PDF is named; a 3-page upload yields a 4-page document with anchors on page 4 | unit | `vitest run src/routes/__tests__/leaseDocumentUpload.test.ts` | Wave 0 |
| SIG-13 | The inventory clause names one entity for both inventories and never claims the finding is beyond review | unit | same file as SIG-09 | Wave 0 |
| SIG-14 | The key never appears in any API response or log line | unit | `vitest run src/lib/__tests__/holosignConnections.test.ts` | Wave 0 (model on `gocardlessConnections.test.ts`) |
| SIG-15 | A 401 on any call sets reconnect-required and never surfaces as a send failure | unit | same file | Wave 0 |
| SIG-16 | The collector reads the request's own `status` and `key_collected` and never branches on the 409 | unit | `vitest run src/jobs/__tests__/holosignConnectPoll.test.ts` | Wave 0 |
| SIG-16 | A pending request survives a restart and is visible on a fresh session | e2e | `pnpm --filter @rentular/e2e test` | Wave 0 |
| SIG-17 | The decline lock is named before any control that can decline | e2e | same | Wave 0 |
| DDL | The hand-written SQL and the Drizzle schema agree | unit | `vitest run src/__tests__/holosignDdl.test.ts` | Wave 0 (model on `appHandoffDdl.test.ts`) |
| Idempotency | The `Idempotency-Key` header value is the intended string, not `[object Object]` | unit | `vitest run src/lib/__tests__/holosign.test.ts` | Wave 0 |

### Sampling rate

- **Per task commit:** the touched file's own test, `pnpm --filter @rentular/api exec vitest run <file>`, which stays well under 30 seconds.
- **Per wave merge:** `pnpm --filter @rentular/api test` plus `pnpm --filter @rentular/api lint`.
- **Phase gate:** the full API suite green, the e2e suite green against a running stack, and the operator's production smoke for the blob round trip, before `/bm:verify-work`.

### Wave 0 gaps

- [ ] `src/services/__tests__/leaseText.test.ts`, mandatory particulars per region (SIG-03, SIG-11)
- [ ] `src/services/__tests__/leaseClauses.test.ts`, verdicts and the void refusal (SIG-09, SIG-11, SIG-13)
- [ ] `src/services/__tests__/studentLeaseText.test.ts` (SIG-10)
- [ ] `src/lib/__tests__/holosignAnchors.test.ts` (SIG-04), the gate for the whole send path
- [ ] `src/lib/__tests__/holosign.test.ts`, client, idempotency and error envelope (SIG-07)
- [ ] `src/lib/__tests__/holosignConnections.test.ts` (SIG-14, SIG-15)
- [ ] `src/routes/__tests__/holosignWebhook.test.ts` (SIG-06)
- [ ] `src/routes/__tests__/leaseDocumentUpload.test.ts` (SIG-12)
- [ ] `src/jobs/__tests__/holosignReconcile.test.ts` and `holosignConnectPoll.test.ts` (SIG-05, SIG-16)
- [ ] `src/__tests__/holosignDdl.test.ts`, DDL parity
- [ ] A test fixture directory with a small valid PDF, an encrypted PDF and a non-PDF file
- No framework install is needed: vitest, Playwright and `pdftotext` are all present.

---

## Security Domain

### Applicable ASVS categories

| ASVS category | Applies | Standard control in this phase |
|---|---|---|
| V2 Authentication | yes | Existing NextAuth cookie plus `authMiddleware`. The tenant signs at Holosign with no Rentular account, so no new authentication surface is created here |
| V3 Session management | no new surface | Unchanged |
| V4 Access control | **yes, the sharpest one** | Every read of a lease document checks `ownerId` (or property-manager access via `lib/propertyAccess.ts`) **before** fetching bytes. The repo has already shipped a cross-landlord IDOR in `bankAccounts.ts` and fixed it in `431f8c2`; a stored PDF is a strictly worse thing to leak than an IBAN |
| V5 Input validation | yes | `zod` for every body; magic-byte and size validation for uploads; `@hono/zod-validator` is already the project idiom |
| V6 Cryptography | yes | `lib/encryption.ts` (AES-256-GCM, fails closed), `crypto.timingSafeEqual` for the webhook HMAC. Nothing hand-rolled |
| V7 Error handling and logging | yes | The key is never logged. Log the connection id and the status, never the secret. The `[Holosign]` prefix per project convention |
| V12 Files and resources | **yes, new in this repo** | This is the first file upload the API has ever accepted. Size ceiling, content-type independence (trust the bytes, not the declared type), no filesystem write at all (straight to a blob), and no user-controlled path anywhere |
| V13 API and web service | yes | CSRF already global and already covers multipart; the webhook is the only new exemption and it authenticates by signature |

### Known threat patterns for this stack

| Pattern | STRIDE | Mitigation |
|---|---|---|
| Cross-landlord document read (IDOR) | Information disclosure | Ownership check before the blob query, identical 404 whether the id does not exist or belongs to someone else, mirroring the GoCardless-connection precedent |
| Cross-site multipart upload with an ambient cookie | Spoofing, Tampering | Keep the global `csrf()`; never add the upload path to `shouldSkipCsrf` |
| Forged or replayed webhook | Spoofing | HMAC over the raw body joined to the signed timestamp, constant-time compare, replay window, unique `event_id` |
| Webhook id collision across providers | Tampering | Namespace `event_id` as `holosign:<id>` |
| PDF upload as a memory or parser DoS | Denial of service | `bodyLimit` rejects on `Content-Length` before reading; `pdf-lib` parse inside a try; no `ignoreEncryption` shortcut |
| A stored key read out of the database | Information disclosure | AES-256-GCM at rest, decrypted only to build a request, never returned by any route, never logged |
| A landlord's key used to act on another landlord's documents | Elevation of privilege | One connection row per owner, and the credential loader takes the `ownerId` and never a document id |
| Over-claiming the legal weight of the signature | Repudiation | SIG-08, enforced by a test over the locale files and the document footers |
| Printing a void clause | Repudiation, legal | The builder drops void clauses before emitting blocks; a render test asserts the absence |

---

## Assumptions Log

| # | Claim | Section | Risk if wrong |
|---|---|---|---|
| A1 | A blanket pet ban is unenforceable but printable in Flanders and Wallonia | Clause 1 | A landlord prints a clause that a particular justice of the peace would in fact uphold, or would strike. The reason text shown to the landlord is the mitigation, and the owner approves it |
| A2 | In a lifetime lease, "unless the parties agree otherwise" lets the parties opt back into the statutory grounds but not invent new ones | Clause 2b | If it is wider than that, Rentular refuses to print something that was lawful. This is the safe direction to be wrong in, and it is flagged as the lawyer question |
| A3 | Waiving the tenant's early-termination indemnity is a valid deviation in the tenant's favour | Clause 2a | A landlord relies on a waiver that is set aside. Low risk: the waiver only ever costs the landlord |
| A4 | `pdf-lib` throws a distinguishable error on an encrypted PDF when `ignoreEncryption` is not set | Pattern 2 | The landlord gets a generic error instead of "password protected". An encrypted fixture in the test settles it in one run |
| A5 | mysqldump restores the blob rows without a `max-allowed-packet` adjustment | Pattern 4 | The backup the owner chose this storage for cannot be restored. The operator must verify a restore, not only a dump |
| A6 | A commercial lease of more than nine years needs a notarial deed, and the same transcription rule touches long residential leases | Open Questions | The generator could produce a document that is unenforceable against a later purchaser. Stated as an open question, not as a verdict |
| A7 | The Walloon and Brussels explanatory annexes can be merged into the generated PDF rather than sent separately | Pitfall 10 | A lease is sent without a legally required attachment. The planner must decide explicitly either way |
| A8 | `loyers.brussels` reference rents are not available programmatically and must be entered by the landlord | Belgian Lease Content | A Brussels lease cannot be generated at all, or is generated with a missing mandatory particular |
| A9 | 15 minutes is a sensible reconciler interval | Pattern 5 | Only cost, and the `read` bucket has room for far more |
| A10 | Flanders accepts date and place of birth in place of a national register number for a tenant who has none | Mandatory particulars | Art. 8 1° a) says exactly this, so the risk is in the implementation reading, not the statute |

---

## Open Questions (RESOLVED)

Every question below carries a RESOLVED line added during plan revision on 2026-12-26. "Resolved" means the plans now contain a decision and say where it lives. Where the underlying legal or provider question is still open in the world, the line says so and names the checkpoint that carries it.

1. **The lifetime lease and the landlord's contractual exits.**
   - What we know: all three statutes disapply the landlord's statutory exits in a lifetime lease "unless the parties agree otherwise".
   - What is unclear: whether that phrase lets the parties create an exit the statute does not contain, or only switch the statutory ones back on.
   - Recommendation: verdict `void` for the landlord half in a lifetime lease, and put this single question to a lawyer at the owner-approval checkpoint. It is the highest-value legal question in the phase and the cheapest to ask.
   - RESOLVED (for planning): `landlord_year_one_exit` is `void` in every residential and student configuration, lifetime included, with LOW confidence recorded on the lifetime entries (plan 14-04). The legal question itself stays open and is put to the owner by name in plan 14-20, step 4 (a).

2. **The commercial lease, the weakest-researched type in scope.**
   - What we know, verified: the Flemish short-term commercial lease decree of 17 June 2016 (in force 1 September 2016) caps the term below one full year, ends the lease automatically at its term with no renewal right, lets the **tenant** terminate at any time on one month's notice by registered letter or bailiff, gives the **landlord** no unilateral exit, prohibits assignment and subletting outright (art. 13), and converts the lease into a nine-year commercial lease once extensions pass one year. Registration of a commercial lease is due within **four months** at 0.2% with a 50 EUR minimum, and a commercial lease of more than nine years must be by notarial deed.
   - What is unclear: the ordinary Handelshuurwet of 30 April 1951 itself. Sources in this session disagreed on the tenant's and landlord's triennial notice periods, and the Walloon and Brussels short-term commercial regimes were only confirmed to exist (Walloon décret of 15 March 2018 on the bail commercial de courte durée; Brussels ordonnance of 24 or 25 April 2019, where the sources disagree on the date).
   - Recommendation: generate a **minimal** commercial lease (parties, premises, permitted activity, term, rent, charges, inventory, registration, signature) and gate its clause content behind the same owner checkpoint, with a note that only the Flemish short-term regime was verified here. Do not offer the three optional clauses on commercial leases at all.
   - RESOLVED: plan 14-09 builds the minimal commercial lease, states no termination regime it cannot source, and offers no optional clause (`listClauses` is empty for commercial, plan 14-04). The owner decides in plan 14-20, step 5, whether it ships in that form or is switched off.

3. **Does an electronically signed lease satisfy the multiple-originals rule?**
   - What we know: art. 8.20 of the Belgian Civil Code (Book 8, in force 1 November 2020) restates the old arts. 1325, 1326 and 1328, so a synallagmatic private deed needs as many originals as there are parties with distinct interests. Brussels makes it explicit for leases: as many copies as parties, each stating how many originals were drawn up. Luxembourg's version of art. 1325 carries an express electronic-signature exemption; **no source found in this session confirms an equivalent exemption in Belgian law**.
   - What is unclear: whether a single certificate-stamped PDF delivered to every signer satisfies the rule, and whether the generated lease should still carry the "number of originals" line.
   - Recommendation: keep the line (Brussels requires it regardless), state the number of electronic originals as the number of parties, and **deliver the completed PDF to every signer**, not only to the landlord. This also removes the question's practical bite, because each party then holds an identical original. Confirm with a lawyer at the same checkpoint as question 1.
   - RESOLVED (for planning): the originals line is printed in every region (plans 14-08 and 14-09) and the completed PDF is emailed to every signer, with delivery recorded per signer (plan 14-13). Whether Belgian law accepts electronic originals is not settled by this; it is a named owner question in plan 14-20, step 4 (c), and an accepted risk in plan 14-08 (T-14-44).

4. **Does `leases.leaseRegistered` need to become two flags for Brussels?**
   - What we know: since 3 April 2025 a Brussels lease needs both MyRent and IRISrent, and indexation depends on registration.
   - What is unclear: which of the two gates indexation, and whether widening the column belongs in phase 14 or in a later one.
   - Recommendation: out of scope for phase 14's code, in scope for phase 14's **document text**, which should name both registries for a Brussels lease. Record the column gap for the roadmap.
   - RESOLVED: no schema change in phase 14. The Brussels text names both MyRent and IRISrent (plan 14-08, task 3). `leases.leaseRegistered` stays a single flag and the gap is recorded for the roadmap.

5. **The explanatory annex: merged or referenced?** See Pitfall 10. The planner decides; the law requires attachment in Wallonia and Brussels and only a reference in Flanders.
   - RESOLVED (for planning): referenced, not merged. Rentular holds no government annex PDF, so the Walloon and Brussels texts say the annex is not part of the electronic document and that the landlord hands it over separately, and the send dialog repeats that (plans 14-08, 14-09, 14-18). Because the law requires attachment in those two regions, the choice between this, merging the official PDFs, or holding back Walloon and Brussels generation is an owner question in plan 14-20, step 4 (d).

6. **Deposit cap enforcement: refuse or warn?** The statutes cap the deposit at 2 or 3 months depending on region and type, and `leases.deposit` is unvalidated today. The planner should pick one behaviour and make it a test.
   - RESOLVED: refuse. A stored deposit above the regional cap returns `DEPOSIT_OVER_CAP` and no document is built (plans 14-04 and 14-08, with tests in both).

7. **All seven open questions already recorded in `14-PROVIDER-FACTS.md` remain open**, including whether the once-daily retry drain will be replaced, whether `expired` and `send_failed` will get webhook events, and whether a sandbox will exist. None of them is resolved by this research and none of them blocks planning.
   - RESOLVED (for planning): none blocks a plan. The reconciler runs every fifteen minutes and does not depend on any webhook (plan 14-13); `expired` and `send_failed` are learned by polling; the stand-in for a sandbox is the e2e stub (plan 14-19) plus one real run (plan 14-22), which records what was observed. One provider question was added in revision: the pinned spec does not say whether a `draft` document can be voided, so plan 14-11 discards a draft locally and treats the provider call as best effort.

---

## Sources

### Primary (HIGH confidence)

- **Vlaamse Codex**, consolidated Vlaams Woninghuurdecreet of 9 November 2018, version in force on 26 December 2026: `https://codex.vlaanderen.be/PrintDocument.ashx?id=1029963`. Read in full. Articles used: 3, 6, 8, 9, 10, 11, 14, 16 to 24, 25 to 28, 31, 32, 34, 37, 39, 53 to 64.
- **Vlaamse Codex**, consolidated Decreet van 17 juni 2016 houdende huur van korte duur voor handel en ambacht: `https://codex.vlaanderen.be/PrintDocument.ashx?id=1027051`. Read in full. Articles 2 to 20.
- **Wallex**, consolidated Décret du 15 mars 2018 relatif au bail d'habitation, latest published version: `https://wallex.wallonie.be/contents/acts/5/5046/10.html`. Read in full. Articles used: 2, 3, 20, 25/1, 26, 27, 52 to 57, 62, 76 to 84.
- **Bruxelles Logement**, official regional brochure "Les baux d'habitation à Bruxelles", January 2025, 70 pages: `https://admin.be.brussels/sites/default/files/2025-01/Logement_BrochureJuridique_bail_A4_FR_janvier25_BAT.pdf`. Read in full. Cites CBL arts. 218, 218/1, 220, 220/1, 221, 223, 226, 237, 238, 239, 255, 256, 257 to 261, and the 1 November 2024 transitional regime from the ordonnance of 4 April 2024.
- **be.brussels**, "Registratie van Brusselse huurcontracten: ook registratie op federaal niveau verplicht", on the Constitutional Court judgment of 3 April 2025 and the IRISrent plus MyRent duplication: `https://be.brussels/nl/huisvesting/registratie-van-brusselse-huurcontracten-ook-registratie-op-federaal-niveau-verplicht`.
- **vlaanderen.be**, official page "Handelshuur en pop-up": `https://www.vlaanderen.be/economie-en-ondernemen/een-eigen-zaak-starten/handelshuur-en-pop-up`.
- **pdf-lib official API docs**: `https://pdf-lib.js.org/docs/api/classes/pdfdocument` and `https://pdf-lib.js.org/docs/api/interfaces/loadoptions`.
- **The installed packages themselves**, read as source rather than as documentation: `hono@4.12.7` (`middleware/body-limit`, `middleware/csrf`, `utils/body`, `request`), `drizzle-orm@0.36.4` (`mysql2/session.cjs`, `mysql-core/columns/`), `mysql2@3.24.4` (`packets/encode_parameter.js`, `packets/execute.js`), `sql-escaper@1.5.2` (`lib/index.js`).
- **This repository**: `lib/pdfLetter.ts`, `lib/letterDocument.ts`, `lib/encryption.ts`, `lib/timezone.ts`, `lib/csrfPolicy.ts`, `lib/gocardlessConnections.ts`, `lib/bankOAuthState.ts`, `routes/stripe.ts`, `routes/webhooks.ts`, `routes/inbound.ts`, `services/formalNoticeText.ts`, `jobs/indexationAlertWorker.ts`, `jobs/importDiscoveryWorker.ts`, `packages/db/src/connection.ts`, `packages/db/src/schema/*`, `packages/db/sql/app-handoff-codes.sql`, `apps/api/vitest.config.ts`.
- **The pinned Holosign spec** `holosign-openapi-2026-12-23.yaml` in this phase directory, for `ApiField` (`page` minimum 1; `x`, `y`, `width`, `height` as 0 to 100 percentages with `y` from the top) and `ApiSigner.order` (zero-based). Treated, as `14-PROVIDER-FACTS.md` instructs, as a claim by the provider's own agent.
- **npm registry**, for versions, publish dates, download counts, dependency lists and the absence of install scripts on `pdf-lib`, `@cantoo/pdf-lib`, `muhammara` and `pdf-merger-js`.

### Secondary (MEDIUM confidence)

- **fin.belgium.be** and **belgium.be** on lease registration: the two-month residential deadline, the four-month general deadline, free registration for a main residence, 0.2% with a 50 EUR minimum otherwise, the landlord's duty, and MyRent-only since 20 March 2025. Cross-checked against the registration articles the Flemish (art. 11, art. 20 §1 al. 3) and Walloon (arts. 53, 54) decrees cite by number.
- **Test-Aankoop / Test-Achats** on pets in a rented home, used only to confirm the negative: neither the Flemish nor the Walloon statute addresses pets, which a full-text search of both consolidated texts independently confirmed.
- **ORBi, Université de Liège**, "Réforme du droit de la preuve et pratique notariale", for art. 8.20 of the Belgian Civil Code restating the old arts. 1325, 1326 and 1328.

### Tertiary (LOW confidence, flagged, not relied on for any verdict)

- Belgian legal-news commentary and forum reports on justice-of-the-peace decisions about absolute pet bans, both directions. Used only to establish that the case law is genuinely mixed, which is itself the finding.
- Secondary summaries of the Handelshuurwet of 30 April 1951, which disagreed with each other on the notice periods. This is why the commercial lease is Open Question 2 rather than a table row.
- Secondary summaries of the Walloon and Brussels short-term commercial lease regimes, which disagreed on the Brussels ordonnance's date (24 or 25 April 2019).

---

## Metadata

**Confidence breakdown:**

| Area | Level | Reason |
|---|---|---|
| Mandatory written particulars, three regions | HIGH | Read article by article from two consolidated statutes and one official regional brochure |
| Duration and termination, three regions, five types | HIGH | Same, and cross-checked between regions for structural consistency |
| Deposit caps and registration | HIGH for the caps and the federal rules, MEDIUM for the Brussels double registration detail (official page, but it does not state deadlines or sanctions) |
| Clause 1, Brussels | HIGH | A statutory invalidity, quoted |
| Clause 1, Flanders and Wallonia | MEDIUM-LOW | The absence of a statute is verified; the case law position is commentary |
| Clause 2b, all residential and student types | HIGH | Each regional statute's closed list read directly |
| Clause 2b, lifetime leases | LOW | Genuinely unsettled; flagged as the lawyer question |
| Clause 3 | HIGH | Three statutory inventory provisions plus the Walloon art. 25/1 trap |
| Key receipt | HIGH as a negative (no statutory form exists, verified by full-text search), MEDIUM for the recommended content, which is derived rather than prescribed |
| Commercial lease | LOW for the 1951 Act, HIGH for the Flemish pop-up decree |
| pdf-lib choice and API | HIGH on the API (official docs), MEDIUM on the maintenance judgement (a four-year gap is a real risk, weighed against 39.5 million downloads a week) |
| Hono multipart and bodyLimit | HIGH | Read from the installed source |
| mysql2 and Drizzle blob path | HIGH | Read from the installed source of all four packages in the chain |
| Repo patterns to reuse | HIGH | Read from this repository |
| Holosign | unchanged from `14-PROVIDER-FACTS.md`: documented, not verified, no sandbox |

**Research date:** 2026-12-26
**Valid until:** the legal content, 2027-06-26 (regional lease statutes move in multi-year steps, and the 1 November 2024 Brussels regime is the most recent change). The Node-level findings, 2027-03-26. The Holosign facts, as long as the hourly poller says the spec hash has not moved, which is the arrangement `14-PROVIDER-FACTS.md` already describes.
