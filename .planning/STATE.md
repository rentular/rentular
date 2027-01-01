---
gsd_state_version: 1.0
milestone: v1.0
milestone_name: milestone
status: milestone_complete
stopped_at: "Quick task 270101-uoc complete: lease end-date rent cutoff, draft-lease dunning skip, deferred first indexation, tenant copy address. Two DDL files await a human on m1."
last_updated: "2027-01-01T23:20:00.000Z"
progress:
  total_phases: 18
  completed_phases: 11
  total_plans: 126
  completed_plans: 115
  percent: 61
---

# Project State

## Project Reference

See: .planning/PROJECT.md (updated 2026-03-22)

**Core value:** Landlords can automatically collect rent via SEPA direct debit and track all their properties in one affordable, multilingual platform.
**Current focus:** Phase 14: digital-signing-of-the-rental-agreement-and-key-receipt-via-

## Current Position

**Deployed to m1 on 2027-01-01.** Production moved from `7d258c9` (2026-11-14) to
`22e0e77`, clearing the whole backlog: phases 11.2, 12, 13 and 14's code are live and
`git rev-list --count HEAD..origin/main` is 0. Procedure was the documented PM2 one:
mysqldump backup (`~/backups/rentular-predeploy-20270101-155549.sql`, 3.2 MB, 41 tables),
`git pull --ff-only`, `pnpm install --frozen-lockfile`, `pnpm --filter @rentular/web build`
with `.env` sourced, then `pm2 restart rentular-api rentular-web`. Build succeeded before
any restart, so the old code stayed live until the new build existed.

Verified after: www 200, apex 301 to www, `/api/v1/health` reports `database: ok,
redis: ok`, both processes online with 0 unstable restarts, all 14 BullMQ queues
registered, and `fflate@0.8.4` installed, so GHSA-px8p-9vwx-vf98 is closed in production
and not only in the repo. A burst of 27 ioredis ECONNREFUSED lines appeared in the
restart window and stopped: the count was identical 90 seconds apart and Redis answers
PONG, so it was the reconnect, not an outage.

Two facts found during the pre-flight that contradict what was recorded on 2026-12-28.
The gap was **63 commits against a stale `origin/main`, not 459**, because the box's
origin ref was behind; the push of 414 local commits to the public repo is what actually
closed it. And **`HOLOSIGN_PLATFORM_API_KEY` is present in m1's `.env`** (file dated
2026-12-28 18:53), so phase 14 signing is NOT inert in production. It is live and
unexercised, because 14-22 (the production UAT) has not run. No signing fires on its own,
a landlord has to send a document, but the feature is reachable by the 7 live users.


**Phase 14 is planned and ready to execute.** 22 plans in 7 waves. The plan
checker passed it with 0 blockers on the third round (13 issues, then 6, then
3 warnings, all 3 fixed by hand in `bfbcc24`). Waves 1 to 5 are autonomous,
wave 6 is the operator rollout on m1 and wave 7 is the production UAT. Plan
14-14 holds a blocking legitimacy check on `pdf-lib` before install, and plan
14-20 holds the owner approval of clause wording per language and per region.
Next: `/bm:execute-phase 14`.

Phase 14's DDL joins the m1 queue behind `sepa-collection.sql`,
`phase-12-billing.sql` and `app-handoff-codes.sql`, and the operator must check
`max_allowed_packet` clears about 8.1 MB before applying it.

Phase: 14 (digital-signing-of-the-rental-agreement-and-key-receipt-via-): EXECUTING
Plan: 1 of 22
Next: the operator runs plan 18 (rollout on m1), then plan 19 (production UAT and enablement)

All four autonomous waves are merged. 18 of 20 plans done; 11.1-18 and 11.1-19 are
human-only by design, because the live database is changed by the operator after a
backup and there is no staging. Verification is `human_needed`: 5 of 5 roadmap
criteria are proven by code and tests, 0 of 5 are proven in production.
Next: /bm:execute-phase 11.1
Plans: 20 in 6 waves (numbered 01 to 21, no 08). Waves 1 to 4 autonomous; wave 5 is the operator rollout on m1 and wave 6 is the production UAT.

**Deferred, awaiting the owner:** Phase 11.2, 8 of 9 plans done. Plan 09 is the operator applying `packages/db/sql/formal-notice.sql` on m1 after a backup, reporting three `SHOW COLUMNS` outputs, deploying, then printing the 3-month and 12-month letters on A4 to check the window position by eye. Skipped during the autonomous run by owner decision, not failed.

## Performance Metrics

**Velocity:**

- Total plans completed: 12
- Average duration: -
- Total execution time: 0 hours

**By Phase:**

| Phase | Plans | Total | Avg/Plan |
|-------|-------|-------|----------|
| 09 | 5 | - | - |
| 11 | 7 | - | - |

**Recent Trend:**

- Last 5 plans: -
- Trend: -

*Updated after each plan completion*
| Phase 01 P02 | 2min | 2 tasks | 1 files |
| Phase 01 P01 | 3min | 2 tasks | 9 files |
| Phase 01 P03 | 2min | 2 tasks | 4 files |
| Phase 01 P05 | 2min | 2 tasks | 3 files |
| Phase 01 P04 | 6min | 2 tasks | 11 files |
| Phase 02 P01 | 2min | 2 tasks | 4 files |
| Phase 02 P03 | 3min | 2 tasks | 1 files |
| Phase 02 P02 | 3min | 2 tasks | 2 files |
| Phase 02 P04 | 5min | 2 tasks | 6 files |
| Phase 02 P05 | 3min | 2 tasks | 3 files |
| Phase 03 P01 | 2min | 2 tasks | 3 files |
| Phase 03 P02 | 5min | 2 tasks | 2 files |
| Phase 04 P01 | 5min | 3 tasks | 9 files |
| Phase 04 P02 | 4min | 2 tasks | 5 files |
| Phase 05 P02 | 3min | 2 tasks | 2 files |
| Phase 05 P03 | 10min | 2 tasks | 9 files |
| Phase 06 P02 | 4min | 2 tasks | 3 files |
| Phase 06 P03 | 3min | 2 tasks | 3 files |
| Phase 06 P04 | 5min | 2 tasks | 6 files |
| Phase 07 P01 | 4min | 2 tasks | 28 files |
| Phase 07 P03 | 3min | 1 tasks | 8 files |
| Phase 07 P02 | 9min | 2 tasks | 10 files |
| Phase 07 P05 | 6min | 2 tasks | 10 files |
| Phase 07 P06 | 10min | 2 tasks | 6 files |
| Phase 10 P01 | 4min | 2 tasks | 4 files |
| Phase 10 P02 | 2min | 2 tasks | 3 files |
| Phase 10 P03 | 6min | 2 tasks | 6 files |
| Phase 10 P04 | 2min | 2 tasks | 2 files |
| Phase 10 P05 | 4min | 3 tasks | 6 files |
| Phase 11 P01 | 16min | 3 tasks | 10 files |
| Phase 11 P02 | 6min | 3 tasks | 6 files |
| Phase 11 P03 | 12min | 3 tasks | 6 files |
| Phase 11 P04 | 7min | 3 tasks | 5 files |
| Phase 11 P5 | 4min | 2 tasks | 6 files |
| Phase 11 P06 | 5min | 3 tasks | 11 files |

## Accumulated Context

### Roadmap Evolution

- Phase 8 added: GoCardless Settings UI & SEPA Mandate Management
- Phase 9 added: PSD2 bank connection flow: API routes + UI for landlords to connect their bank account so the existing polling worker can auto-import statements and match incoming rent transfers
- Phase 10 added: Deploy to Hetzner (m1): production deployment (Docker web+api, nginx reverse proxy + LE TLS, env/secrets, atomic-release deploy; folds in Stripe-boot and API-env bug fixes). Depends on Phase 9 incl. 09-05.
- Phase 11.1 inserted after Phase 11: Launch blockers from v1.0 re-audit: NTF-05 settings save, ONB-03 onboarding JWT refresh, PAY-04 SEPA collection (per-lease button + automatic on due date), indexation re-schedules expected payments, BANK-MATCHER matchedPaymentId (URGENT)
- Phase 12 added: Billing and plan limits aligned with the public pricing (Onbeperkt EUR 19/month excl. VAT, 3-property free limit, SMS on Onbeperkt only, bank tracking 5 euro per account)
- Phase 11.2 inserted after Phase 11: Aangetekende ingebrekestelling genereren bij huurachterstal (URGENT)
- Phase 13 added: Google sign-in inside the Android app via Custom Tabs and verified App Links (OAuth leg in a Custom Tab, single-use challenge-bound handoff code back through an App Link so NextAuth sets the WebView session cookie; canonical origin only, self-hosted keeps email and password)
- Phase 14 added: Digital signing of the rental agreement and key receipt via holosign.co. Rentular generates both documents on the existing A4 letter engine (neither exists today) and sends them from one shared Rentular Holosign account, both owner decisions taken on 2026-12-22 over the alternatives of per-landlord API keys and landlord-uploaded PDFs. Carries three owner checkpoints: the $19 Unlimited plan before the first real lease (the free tier is 5 documents a month platform-wide), a DPA with Move47 LLC with the hosting location recorded, and approval of the lease clause text per language and region.
- Phase 14 scope extended (2026-12-22, same day): optional clauses carrying a per-region and per-type enforceability verdict, with `void` configurations refused rather than warned about (SIG-09); the student lease as its own document (SIG-10); clause text selected per region and type (SIG-11); landlord-supplied agreements attachable to any lease, new or existing, signed via an appended Rentular signature page rather than guessed coordinates (SIG-12); and an accurate inventory-expert clause (SIG-13). The three clauses the owner named, with my reading of each and the half of the year-one notice clause that is void against the landlord, are in 14-OPTIONAL-CLAUSES.md.
- Phase 14 account model REVERSED (2026-12-22, hours after it was set): per-landlord Holosign accounts, not one shared Rentular account. Reason given: Rentular will not pay for Holosign. Consequences, all good: each landlord's free allowance is their own five documents a month rather than five for the whole platform, each landlord stays controller of their own tenants' data, and the two owner checkpoints the shared model carried (the $19 Unlimited plan, and a DPA with Move47 LLC plus a hosting location) both fall away. Only the clause-text approval checkpoint remains. New SIG-14 covers the connect flow. Constraint found while recording this: the published API has no OAuth and no partner provisioning, only a Bearer key a landlord generates by hand in Holosign Settings, so "without leaving Rentular" reaches a guided panel, a deep link, a paste and a live validation, and no further unless the provider adds a provisioning path. That is now the first thing to ask the provider.
- Holosign spec watch running since 2026-12-22: the provider's founder set his own agent to work on the nine API suggestions Rentular sent that afternoon, so the spec will change under us. Detection is a shell poller in rob's crontab, hourly since 2026-12-23 at the owner's request, that keeps a dated copy and raises a CHANGED flag only on a real change; acting on it is a session-scoped Claude cron that dies with the session. A later session should check for /home/rob/.local/state/holosign-spec/CHANGED. Details in 14-PROVIDER-FACTS.md.
- Holosign spec watch FIRED (2026-12-23 13:07 UTC, thirteenth hourly check): the provider published an agent-authored revision, sha 74a9303a25fd0ec6 to d38bc31a45174874, 1747 lines and 8 paths to 2065 lines and 11 paths. Of the nine suggestions Rentular sent, exactly one landed: provisioning. It is not OAuth. Three new endpoints let any API key holder ask a landlord by email to connect their Holosign account, and hand back that account's key once after the landlord approves (POST /api/v1/account-requests, GET it to poll, POST .../key to collect). So SIG-14's premise is gone: a landlord can connect without ever seeing or pasting a key. The half of SIG-14 that survives is storing the key encrypted and surfacing a dead connection as a reconnect prompt. The requirement itself has NOT been rewritten; it still describes the paste flow and that is an owner decision. Eight of nine did not land, two of which were never missing: the baseline already documented expiry_days default 14 and already said out-of-range field coordinates are rejected, which means two of the nine suggestions were wrong when sent. That second one also exposed a contradiction in the provider's own material that is still unresolved, so SIG-04's parenthetical "the API accepts out-of-range values silently" is contradicted by our own pinned baseline and needs rewording. Still missing and still costing us work: no webhook for expired or send_failed, so the SIG-05 reconciler stays mandatory; no sandbox, so the new connect flow cannot be tested without emailing a real address; no quota read, no external_id, no certificate as JSON. The once-daily webhook retry cron caveat is unchanged, and info.version is still 1.0.0 after three new endpoints, so keep hashing the file rather than trusting the version. Both spec versions are pinned in the phase 14 directory; the scorecard and the account-request constraints are in 14-PROVIDER-FACTS.md. Nothing has been implemented.
- Phase 14 requirements rewritten for the new Holosign API (2026-12-23, owner instruction, immediately after the spec watch fired). SIG-14 no longer describes a landlord pasting an API key: it is now the account-request connect, where the landlord never sees or generates a key and the one Rentular collects is encrypted at rest, never logged and never sent to a client. Three obligations the new flow creates were split out rather than buried in it: SIG-15 the reconnect trigger, which now has an inverted case worth knowing (a landlord regenerating their own key by hand must NOT trigger it, because platform keys survive that); SIG-16 the connection as durable polled state, seven day pending window, visible status, and the warning not to read the collect call's single 409 as if it said which of four causes applied; SIG-17 the thirty day decline lock named before the landlord can decline plus a missing approval email treated as retry-tomorrow rather than an error, since Holosign caps approval emails at 25 a day across the whole of Rentular and never says whether one was sent. SIG-04's false parenthetical was corrected in the same pass: it claimed the API accepts out-of-range coordinates silently, which our own pinned baseline contradicts. ROADMAP phase 14 updated to match, including success criterion 9 (the paste panel) and criterion 4 (the same false claim). Still nothing implemented and phase 14 is still unplanned.
- Phase 13 waves 1 to 3 executed and merged (2026-12-23, autonomous run). Eight of twelve plans done, head 5c0febc, verified green: 120 files and 1915 tests in the api suite, tsc clean in both apps, next build exit 0 with all five /api/app-handoff routes and all three /app pages in the manifest, 52 Android JVM tests, assembleDebug exit 0, and the new handoff e2e suite 23 passed 0 failed on merged main including two tests that wait on a real clock. The remaining four plans (13-09 to 13-12) are marked autonomous:false and are operator and device work: apply packages/db/sql/app-handoff-codes.sql on m1, deploy, bump the version and rebuild the APK on the Mac that holds the signing key, verify sign-in on a real handset, then take the three signing fingerprints so Android verifies the App Link. THE FINDING THAT MATTERS: the fallback confirmation leg was dead in production and only a browser could see it. 13-06 set Referrer-Policy: no-referrer on the confirm page, Fetch then serialises Origin as the literal string "null" for any non-GET under that policy, and 13-05's isSameOriginPost refused "null" outright, so every fallback confirmation answered 400 and bounced to /app/handoff-done?error=1. Two separately correct mitigations that were incompatible, invisible to 13-05 (no browser), to 13-06 (no route to post to) and to the unit tests (they call confirmHandoff below the HTTP layer). Fixed in bd2f13e by accepting an opaque origin only when Sec-Fetch-Site is same-origin, which a page cannot forge because it is a forbidden header name; cross-site and missing-header cases stay refused and the SameSite=Lax parked cookie is untouched, so both D-32 defences remain. That commit is in 13-05's file, not 13-08's, so it was deliberately kept as its own revertable commit, and whatever 13-09 deploys must include it. Requirements: MOB-04 and MOB-07 ticked, MOB-02, MOB-03 and MOB-06 annotated with what is proven and left open because plan 13-11 on a real device is their gate, MOB-05 untouched because no fingerprint exists yet. Two plan premises were found false while executing: 13-06's order to repair 21 mangled FR and DE strings (they were already correct at base, verified by exact comparison, so nothing changed) and 13-08's criterion that the Location contain no "challenge" string (NextAuth sends its own code_challenge on the Google leg, so it is false by construction).
- Phase 13 review findings closed (2026-12-26). All four actionable findings from the code review are fixed and committed: CR-01 (pairing code, `9814831`), WR-02 (one mint per start, `35013dc`), WR-03 (return intent token, `3655621`), WR-04 (rate limiters keyed on the hop our own proxy appended, `5bf78ba`). See `13-REVIEW-FIX.md`. Two things changed outside the findings themselves. First, CR-01 is narrowed rather than closed, and the summary says so: the pairing code is derived from the challenge and in a lure the attacker chose the challenge, so a lure that also supplies the code still works on someone who never opens the app; closing it needs the typed code to select the handoff rather than authenticate it, which is filed as a todo while `app-handoff-codes.sql` is still unapplied and the table can change cheaply. Second, ROADMAP.md's framing of MOB-05 and plan 13-12 as "polish, not a gate" and 13-10's fingerprints as "optional" was wrong and is corrected: with `sha256_cert_fingerprints` empty, App Link verification fails on every build, so every sign-in takes the fallback leg, which is the leg the lure lives on, and the fingerprints are therefore the control that keeps the happy path off it. 13-09 must not deploy the server with 13-10 and 13-12 still ahead of it. Waves 4 to 7 remain operator and device work and none of it has run.

- Phase 15 added: Tenant accounts. Tenants register and see their own lease, signed documents, payments and outstanding balance, with a way to pay that does not involve transcribing a structured communication (recommended: a SEPA credit transfer QR code, since Rentular must not hold tenant money and Stripe is reserved for Rentular's own billing). Includes a four-language region-aware FAQ and a read-only, audited "view as tenant" for the landlord's own current and past tenants. The work is not the UI: `tenants` is a landlord-owned record with no link to `users`, `users` has no role column, and every authenticated route assumes the session is a landlord, so TEN-06 (a tenant session is never treated as a landlord session) is the phase.

### Decisions

Decisions are logged in PROJECT.md Key Decisions table.
Recent decisions affecting current work:

- [Roadmap]: Phases ordered to prioritize core value (payments) before expansion features (property managers, Smovin import)
- [Roadmap]: Smovin import treated as beta feature due to LOW confidence on scraping approach
- [Roadmap]: I18N-01 (full translation coverage) placed in final phase since it validates all prior phases
- [Phase 01]: Used Hono built-in csrf() middleware with ALLOWED_ORIGINS env var shared by both CORS and CSRF
- [Phase 01]: Health check verifies DB and Redis but skips SMTP (email is async via BullMQ)
- [Phase 01]: Used object-return callback format for Drizzle index definitions matching existing propertyManagers.ts convention
- [Phase 01]: Removed memoryStore fallback from properties, tenants, bankAccounts routes -- fail-fast on DB errors instead of silent degradation
- [Phase 01]: Added 401 auth guard to bankAccounts GET / endpoint after removing memoryStore fallback
- [Phase 01]: Full rewrite of leases.ts and maintenance.ts (100% memoryStore) to database; memoryStore.ts deleted
- [Phase 01]: Used static imports for DB access in route files instead of dynamic require() with memory-store fallback
- [Phase 01]: Phase marker format established: // Phase N: brief description of deferred work
- [Phase 02]: eventId unique constraint for DB-level webhook idempotency
- [Phase 02]: Provider-agnostic bank_connections table supporting GoCardless BAD, Ponto, Enable Banking
- [Phase 02]: Forward-jump state transitions allowed to handle out-of-order GoCardless webhook events
- [Phase 02]: Overdue summary route placed before /:id to avoid Hono route parameter conflict
- [Phase 02]: Manual payments immediately marked as paid (no state machine transition needed)
- [Phase 02]: GoCardless not configured returns 503 vs missing mandate returns 400 to distinguish infra vs data issues
- [Phase 02]: Webhook events inserted as processing before handler runs, updated to processed/failed after -- ensures audit trail even on crash
- [Phase 02]: Unknown GoCardless payments auto-created with amount 0.00 and review note (D-12), rather than silently discarding
- [Phase 02]: Mandate terminal events append timestamped note to lease.notes before clearing mandateId (D-13 lease flagging)
- [Phase 02]: Provider-agnostic BankAccountDataProvider interface supports future Ponto/Enable Banking swap
- [Phase 02]: GoCardless BAD silent renewal not supported; email warning at 7/1 day thresholds
- [Phase 02]: Transaction matching: digits-only normalization of structured communications for tolerance
- [Phase 02]: Payment overview uses in-memory aggregation after single Drizzle query for flexibility with ignored payment filtering
- [Phase 02]: Webhook cleanup runs weekly Sunday 03:00 following same BullMQ pattern as paymentCheckWorker
- [Phase 03]: Skip-if-exists upsert for health index: values never change once published by Statbel
- [Phase 03]: Silent failure on Statbel API errors with retry-next-day via daily cron (D-03)
- [Phase 03]: Shared calculateLeaseIndexation helper centralizes lease/property/index lookup across 3 endpoints
- [Phase 03]: Override rent capped at EPC-restricted maximum, base rent never modified (D-07/D-08)
- [Phase 04]: CommunicationMeta is optional third parameter on queueEmail/queueSms for backward compatibility
- [Phase 04]: Support chat endpoint skipped for communication logging (no authenticated user, ownerId is NOT NULL)
- [Phase 04]: Direct sendEmail calls replaced with queueEmail in landlordReportWorker and paymentCheckWorker for centralized logging
- [Phase 04]: SMTP transport cache stores transport + fromAddress/fromName together to avoid extra DB query on cache hit
- [Phase 04]: ownerId passed through email queue job data for per-landlord SMTP transport selection at send time
- [Phase 04]: Communications send endpoint relies on queueEmail/queueSms auto-logging instead of manual db.insert
- [Phase 05]: D-01 implemented as full auto-accept (sets userId + acceptedAt + clears token) for all pending invitations on first token accept
- [Phase 05]: Properties PATCH requires manager+ role, DELETE requires co_owner+ role -- graduated access replacing ownerId checks
- [Phase 05]: Removed memoryStore fallback from properties.ts -- fail-fast with typed DB imports
- [Phase 05]: Lease ownerId on creation set to property owner (not current user) so managers can create leases that belong to the property owner
- [Phase 05]: Communications use OR filter (accessible leases OR ownerId=user) for backwards compatibility
- [Phase 05]: Costs with no propertyId remain accessible only to ownerId user (general costs not property-scoped)
- [Phase 05]: Tenant POST does not require property check; tenants linked to properties via leases
- [Phase 06]: Dynamic import for importWriteWorker to avoid compile-time dependency on Plan 03 (concurrent execution)
- [Phase 06]: sessionPublicFields pattern excludes credential columns from all GET API responses
- [Phase 06]: Discovery worker uses per-section try-catch for partial scraping resilience
- [Phase 06]: Belgian address parser handles bus/bte/boite/slash box indicators for street number parsing
- [Phase 06]: Duplicate property detection by street+streetNumber+postalCode+city for same owner (D-06)
- [Phase 06]: Payments linked to first lease of property; skipped if no leases exist
- [Phase 06]: NAV_VISIBILITY blocking pattern added to layout to restrict import and settings sidebar items to owner role
- [Phase 07]: Used shadcn@2.3.0 (pinned) for Tailwind v3 compatibility instead of @latest which targets v4
- [Phase 07]: Preserved brand primary color (207 90% 46%) during CSS variable merge with shadcn/ui defaults
- [Phase 07]: Database migration generated but push/migrate deferred -- migration file committed for deployment
- [Phase 07]: Used Stripe.Product type cast instead of any for GET /plans endpoint
- [Phase 07]: Marketing page uses useEffect fetch for pricing with static fallback for resilience
- [Phase 07]: DashboardSidebar/MobileNav split: server layout passes data as props to client components for responsive sidebar/drawer
- [Phase 07]: Table-to-Card responsive pattern (hidden md:block / md:hidden) for properties, tenants, leases pages
- [Phase 07]: NextAuth type augmentation via .d.ts module declaration eliminates as-any casts for session.onboardingComplete
- [Phase 07]: Onboarding status cached in JWT token at sign-in to avoid per-request database queries
- [Phase 07]: Settings page uses shadcn Tabs with grid-cols-2/md:grid-cols-4 for mobile-responsive tab wrapping
- [Phase 07]: All 9 dashboard pages now use shadcn/ui exclusively; i18n audit confirms 751 keys per locale with 0 missing
- [Phase 09]: Plan 04 already seeded the bankConnections.* UI keys with full NL/FR/DE values; Plan 05 added only the email.renewalWarning block (11 keys → 76 total per locale) to avoid churn that could break the live UI
- [Phase 09]: Renewal-warning email is locale-aware (loaded from web messages by users.locale at runtime, fallback en); no tokens interpolated (T-09-05-02)
- [Phase 09]: bank_statements GDPR retention is a hard-delete weekly cron (Sunday 03:00) driven by BANK_STATEMENTS_RETENTION_DAYS (default 2555 / 7-year Belgian tax law), mirroring the webhookCleanup pattern
- [Phase 09]: Rule 1 fix in 09-05: transactionMatcher auto-mark-paid wrote a string to payments.paidDate (Date column) in the bank-reconciliation path; wrapped with new Date()
- [Phase 10]: Stripe client lazily constructed via getStripeClient() inside handlers (mirrors gocardless guard) so API boots crash-safe with STRIPE_SECRET_KEY unset (D-09)
- [Phase 10]: D-10 confirmed: no dotenv in apps/api/src; container-injected process.env is sufficient
- [Phase 10]: next.config.ts uses output standalone + outputFileTracingRoot at monorepo root; build emits apps/web/server.js for Docker runner
- [Phase ?]: [Phase 10]: First-run bootstrap seeds owner as plain user (name=Owner, onboardingComplete=true): no role column in users schema (D-08)
- [Phase ?]: [Phase 10]: Bootstrap CLI guarded by import.meta.url entrypoint check so the unit test imports createOwnerIfMissing without triggering drizzle-kit push or a DB connection
- [Phase ?]: [Phase 10]: tsup bundles first-party @rentular/* (main points at raw .ts) + createRequire banner for CJS deps so the API ESM entry dist/index.mjs is actually runnable: verified by booting it locally
- [Phase ?]: [Phase 10]: NEXT_PUBLIC_API_URL baked as a Docker build ARG (ENV before next build) in apps/web/Dockerfile; runtime injection is ignored by the compiled browser bundle
- [Phase ?]: [Phase 10]: docker-compose.prod.yml publishes every port on 127.0.0.1 loopback only (host nginx sole ingress); mariadb/redis loopback-published so deploy.sh host-shell bootstrap reaches DB at 127.0.0.1:3306 while off the public interface
- [Phase ?]: [Phase 10]: prod DB passwords required via VAR-colon-question form (no default fallbacks/literals); api+web secrets via env_file /opt/rentular/.env (root:600); web NEXT_PUBLIC_API_URL baked via compose build.args
- [Phase 11]: Wave 0 RED tests load not-yet-existing modules via non-literal import specifiers so tsc --noEmit stays green while tests fail at runtime
- [Phase 11]: 11-01 is RED-only; API-01/02/03 and MCP-03 are tested but not implemented, so requirements stay unmarked until Plans 02/03/04
- [Phase ?]: [Phase 11]: Dedicated API_TOKEN_PEPPER env var (not HKDF from AUTH_SECRET) so the PAT pepper rotates independently of session encryption
- [Phase ?]: [Phase 11]: Peppered SHA-256 over 256-bit random tokens (no bcrypt) for O(1) indexed Bearer lookup plus timingSafeEqual compare
- [Phase ?]: [Phase 11]: /api-tokens router is session-only (403 when tokenId set) and re-projects to ApiTokenPublic so a leaked PAT cannot manage tokens and the stored hash never leaks
- [Phase ?]: [Phase 11]: record-payment and send-reminder hardened to manager+ via the mark-month-paid gate (getUserPropertyRole + hasMinimumRole); send-reminder keeps the access check so writeGuards can distinguish not-accessible from accessible-manager
- [Phase ?]: [Phase 11]: one shared reminderChannel.sendReminderViaPreferredChannel dispatch used by both the 19:15 worker and the manual send-reminder path; channel used is recorded in payment_reminders, email is the fallback
- [Phase ?]: [Phase 11]: added dueDate to the formal SMS templates (all 4 locales) to resolve the 11-01 advisory without weakening reminderChannel.test.ts
- [Phase 11]: 11-04: Bearer PAT branch is exclusive and fail-closed at the top of authMiddleware; a non-rtl or unresolved Bearer sets userId null and returns before any cookie read
- [Phase 11]: 11-04: CSRF exemption is rtl_-only (narrower than the auth branch); requireWriteScope applied at prefix and prefix/* blocks read PATs on writes while cookie sessions pass
- [Phase 11]: 11-04: redactAuditArgs keeps exact sensitive field names (value masked) but masks compound keys embedding a sensitive word, so audit rows leak no token material or field-name context
- [Phase ?]: [Phase 11]: 11-05 Settings API-tokens UI keeps the plaintext rtl_ token only in React newToken state (show-once dialog, cleared on close), scope defaults to read, revoke needs a naming confirmation; 34 keys added across en/nl/fr/de
- [Phase 11]: 11-06 MCP server is a standalone ESM package (apps/mcp-server) holding a PAT and calling the HTTP API; 7 read + 4 write tools, Bearer rtl_ + X-Rentular-Tool, transport confined to index.ts so remote/OpenAPI stay a clean follow-on
- [Phase 14]: pdf-lib@1.17.1 (unscoped, exact pin) approved for apps/api: plan 14-14 blocking human gate. Owner reviewed npm registry facts (created 2017-09-04, last publish 2022-05-12, ~39.5M weekly downloads, github.com/Hopding/pdf-lib, no install scripts) and replied verbatim "approved pdf-lib 1.17.1". The maintained fork @cantoo/pdf-lib 2.11.1 was offered and not chosen; it remains the named swap-in. Install deferred until the other wave-1 worktrees merge, since pnpm add mutates the shared node_modules those worktrees symlink.
- [Phase 14]: 14-20 legal gate, owner reply 2026-12-27 ("2" / "continue as recommended"): French gender-agreement fixed by rewording to invariable constructions (option 2 of 3), applied at five sites (Walloon residential, student lease in all three regions, commercial lease), commit 2c44dd1. Remaining gate items taken as drafted, per "continue as recommended": (a) landlord exit on a lifetime lease stays VOID, (b) smoking clause stays permitted-but-unenforceable, (c) electronic originals mitigated by stating the number of originals and mailing every signer the file, commercial lease ships minimal, 55 added screen strings ship as drafted. No region/language pair was individually approved: all twelve are recorded NOT APPROVED (no legal sign-off, no lawyer has read the content) and none is on hold, so all twelve stay generatable. Any pair that must not reach a real tenant needs an explicit hold later.
- [Phase 14]: 14-21 on m1 (2026-12-28): schema applied, code deploy deliberately not run. The plan named three waiting DDL files; six were waiting, because production code sat 459 commits behind main at 7d258c9 (2026-11-14) with phases 11.2, 12 and 13 all undeployed. formal-notice.sql, payment-follow-up-templates.sql and payments-gc-unique-index.sql were pending too; indexation-alerts.sql was already applied and correctly skipped. All seven applied after a 733K mysqldump backup; schema drift against the drizzle schema is now 0; holosign column counts 16/14/29 confirmed; live app unaffected. Steps 6 to 8 remain open: HOLOSIGN_PLATFORM_API_KEY exists nowhere on disk, the Holosign account is not reachable from here, and step 8 would ship four undeployed phases to seven live users while the feature stays inert without the key, so it is the owner's call. Two deploy blockers pre-flighted: apps/api/src/scripts/fireAlarmReminder.ts sits untracked on the box and tracked in main so git pull will abort (box copy is byte-identical, safe to delete), and the box runs Node v22.23.4 against a volta pin of 20.19.0. Separately: m1's scheduled database backup has never produced a file since April 2022 because its crontab line has three unescaped % characters; shared box, so the fix belongs to the box owner.

### Pending Todos

None yet.

### Blockers/Concerns

- [Research]: GoCardless webhook handlers return 200 OK without persisting state -- critical bug, addressed in Phase 2
- [Research]: Statbel beSTAT API has no SLA or versioning -- needs caching with manual fallback in Phase 3
- [Research]: Smovin scraping approach has LOW confidence -- Cloudflare anti-bot may block Playwright
- [RESOLVED 2026-07-09, quick 260708-x0r]: ~~`pnpm lint` is RED: ~57 pre-existing @rentular/api `tsc --noEmit` errors~~ Fixed: 59 errors → 0. Root cause was Drizzle `date()` columns typed as `Date` while mysql2/code use strings: flipped 17 columns to `mode:"string"` (type-only), fixed `getDb()` generic, added module shims. `pnpm lint` now clean (api+web); 77 tests pass.
- [Phase 09]: `db:push` idempotency unverified in sandbox (no MySQL; ECONNREFUSED). Plan 05 changed zero schema files: human must confirm "no changes to apply" against the real DB at the checkpoint.

### Quick Tasks Completed

| # | Description | Date | Commit | Directory | Status |
|---|-------------|------|--------|-----------|--------|
| 270101-uoc | Lease lifecycle correctness: stop generating rent after the lease end date, never dun a draft lease, let a contract postpone its first indexation (renovation lease, first indexation 2029-04-01), and copy a second address such as a bewindvoerder on tenant correspondence across every channel | 2027-01-01 | 9ecc9b0 | [270101-uoc-lease-lifecycle-correctness-enddate-cuto](./quick/270101-uoc-lease-lifecycle-correctness-enddate-cuto/) | Needs Review |
| 261230-c3w | Correct the signature characterisation: 32 document and UI strings claimed an advanced electronic signature Holosign does not produce, and four cited Regulation (EU) No 910/2014 as its authority | 2026-12-30 | a009046 | [261230-c3w-correct-the-advanced-electronic-signatur](./quick/261230-c3w-correct-the-advanced-electronic-signatur/) |
| 261230-2ys | Bump the fflate pin to 0.8.4 (closes GHSA-px8p-9vwx-vf98, the unzipSync ZIP64 hang reachable from the Statbel health index fetch) | 2026-12-30 | 151ffce | [261230-2ys-bump-the-fflate-pin-to-0-8-4-and-run-the](./quick/261230-2ys-bump-the-fflate-pin-to-0-8-4-and-run-the/) |
| 261222-iad | Smoke alarm test and battery reminder to tenants, operator-run script for 2026-12-23 | 2026-12-22 | 413add2 | [261222-iad-fire-alarm-test-and-battery-reminder-to-](./quick/261222-iad-fire-alarm-test-and-battery-reminder-to-/) |
| 260708-x0r | Fix @rentular/api tsc typecheck errors so pnpm lint passes (59 → 0) | 2026-07-09 | c56743a | [260708-x0r-fix-rentular-api-tsc-typecheck-errors-so](./quick/260708-x0r-fix-rentular-api-tsc-typecheck-errors-so/) |
| 260810-e8q | Add SEO sitemap.xml + robots.txt (AI crawlers allowed, private paths blocked) | 2026-08-10 | 2e24e8d | [260810-e8q-ensure-sitemap-and-robots-txt-allowing-a](./quick/260810-e8q-ensure-sitemap-and-robots-txt-allowing-a/) |
| 261012-kpc | Soften third payment reminder wording (en/nl/fr/de) and email landlord 2 days before the automatic third reminder | 2026-10-12 | ab3e276 | [261012-kpc-soften-final-reminder-wording-and-gate-f](./quick/261012-kpc-soften-final-reminder-wording-and-gate-f/) |
| 261012-mko | Bank matcher prefers exact rent (deduction aware) over deposits, older contracts presume deposit paid, add reduction in rent ledger | 2026-10-12 | e46b8d8 | [261012-mko-fix-bank-matcher-assigning-rent-to-depos](./quick/261012-mko-fix-bank-matcher-assigning-rent-to-depos/) |
| 261012-wma | Recognise deposits by note prefix so appended reconciliation notes no longer create duplicate deposits | 2026-10-12 | b516b6e | [261012-wma-fix-duplicate-deposit-when-deposit-notes](./quick/261012-wma-fix-duplicate-deposit-when-deposit-notes/) |
| 261014-d9e | Replace the empty homepage "Dashboard Preview" with a static mock of the rent indexation page (en, nl, fr, de) | 2026-10-14 | 3779d20 | [261014-d9e-replace-empty-dashboard-preview-placehol](./quick/261014-d9e-replace-empty-dashboard-preview-placehol/) |
| 261015-e1u | Indexation due alerts: daily WhatsApp/email digest to owners and managers with deep link to the lease | 2026-10-15 | 1b23dca | [261015-e1u-indexation-due-whatsapp-alerts](./quick/261015-e1u-indexation-due-whatsapp-alerts/) |
| 261021-euc | Health index from Statbel open-data zip with overdue/failure admin alert, Rentular sender display name, deduped property label in indexation digest | 2026-10-21 | cbbc31d | [261021-euc-health-index-opendata-email-sender-name-](./quick/261021-euc-health-index-opendata-email-sender-name-/) |
| 261021-ez7 | Flemish EPC correction after the 2022-2023 freeze uses the official anniversary-month factor table instead of subtracting Sep 2022 to Sep 2023 index growth; shared reference-month helper for API and web | 2026-10-21 | 7e9190c | [261021-ez7-fix-flemish-epc-correction-factor-after-](./quick/261021-ez7-fix-flemish-epc-correction-factor-after-/) |
| 261021-nj9 | Email all lease tenants (cc co-tenants) and new four-language indexation letter | 2026-10-21 | 7dada57 | [261021-nj9-email-all-lease-tenants-and-new-indexati](./quick/261021-nj9-email-all-lease-tenants-and-new-indexati/) |
| fast | Late indexation starts on the next rent due date; local date formatting fix | 2026-10-21 | 277c784 | n/a |
| 261021-pd2 | Landlord picks the indexation start date (next due date default, up to 3 months back residential) | 2026-10-21 | b0bce90 | [261021-pd2-landlord-picks-indexation-start-date](./quick/261021-pd2-landlord-picks-indexation-start-date/) |
| 261022-g4j | Snooze buttons in the indexation alert email (next month, 3 months, next yearly indexation) via one-click links | 2026-10-22 | 8edc6bf | [261022-g4j-indexation-alert-snooze-buttons](./quick/261022-g4j-indexation-alert-snooze-buttons/) |
| 261028-t58 | Third bank matching pass: assign unmatched transfers by unique amount and learn the sender IBAN on the tenant | 2026-10-28 | 71a8673 | [261028-t58-amount-matcher-for-bank-transfers](./quick/261028-t58-amount-matcher-for-bank-transfers/) |
| 261031-mm5 | Overview card: possible indexation today, per contract with total | 2026-10-31 | 5e5a35a | [261031-mm5-overview-card-possible-indexation-today-](./quick/261031-mm5-overview-card-possible-indexation-today-/) |
| 261031-o1j | Pricing section: free hosted up to 3 properties, EUR 19/month excl. VAT unlimited hosted, self-host (AGPL) | 2026-10-31 | d9372c4 | [261031-o1j-pricing-section-free-hosted-up-to-3-prop](./quick/261031-o1j-pricing-section-free-hosted-up-to-3-prop/) |
| 261104-pvu | Exact rent settlement: partial payments and pre-indexation rent shown as shortfall, no 90% rule | 2026-11-04 | e3c551b | [261104-pvu-rent-shortfall-visible-after-indexation](./quick/261104-pvu-rent-shortfall-visible-after-indexation/) |
| 261104-qk9 | Automatic reminders for the shortfall of partly paid months; reminder texts in Belgian formats with remaining-amount context | 2026-11-04 | f01cca4 | [261104-qk9-automatic-reminders-for-the-shortfall-of](./quick/261104-qk9-automatic-reminders-for-the-shortfall-of/) |
| 261104-qfd | Android app for Google Play: server choice (rentular.com or self-hosted), strict version gate, API 36, release signing scripts, store listing drafts | 2026-11-05 | 39e2a7f | [261104-qfd-android-app-for-google-play-with-self-ho](./quick/261104-qfd-android-app-for-google-play-with-self-ho/) |
| 261104-qhe | Visual redesign (tasks 1-3): navy/green design tokens, sidebar, overview with 12-month chart, portfolio, to-do, quick actions; new marketing homepage; Android navy/green theme | 2026-11-05 | 5e9feb7 | [261104-qhe-redesign-look-and-feel-of-website-app-an](./quick/261104-qhe-redesign-look-and-feel-of-website-app-an/) |
| 261105-lgo | 12-month chart equals the overview Betaald per month (shared monthTotals), transparent logo everywhere, new key image | 2026-11-05 | 6c9ce17 | [261105-lgo-chart-matches-overview-logo-and-key-fixes](./quick/261105-lgo-chart-matches-overview-logo-and-key-fixes/) |
| 261105-com | Never remind a tenant whose payment is in the bank (shortfall matching + unmatched-transfer hold); every message logged per contract; /leases/[id] communication history with schedule | 2026-11-05 | 245ccc3 | [261105-com-contract-communication-history](./quick/261105-com-contract-communication-history/) |
| 261106-tzs | All timestamps stored/read as true UTC (UTC DB sessions + one-off correction script), today and display in the location time zone | 2026-11-06 | a6b0ac3 | [261106-tzs-timestamps-utc-and-location-aware-display](./quick/261106-tzs-timestamps-utc-and-location-aware-display/) |
| 261106-bal | Reminders follow the contract balance (credit, arrears marking), every known-tenant transfer booked oldest month first | 2026-11-06 | f7713e3 | [261106-bal-contract-balance-reminders-and-odd-amounts](./quick/261106-bal-contract-balance-reminders-and-odd-amounts/) |
| 261107-rpl | Per-contract reply address: tenant replies filed on the contract and forwarded to the managers, Cloudflare email worker | 2026-11-08 | 81cdf11 | [261107-rpl-tenant-reply-address](./quick/261107-rpl-tenant-reply-address/) |
| 261108-shd | Current self-hosting docs (SELF-HOSTING.md, CONTRIBUTING.md, README, env templates), SMTP auth, turbo env and compose fixes, stray worktree copy untracked | 2026-11-08 | 84e0764 | [261108-shd-self-hosting-docs](./quick/261108-shd-self-hosting-docs/) |
| 261109-agr | Per-contract "mute late payment reminders until" (next rent, next week, date) on overview, payments and contract page, internal notes in the contract history | 2026-11-09 | 4222cbc | [261109-agr-payment-agreement-pause-reminders](./quick/261109-agr-payment-agreement-pause-reminders/) |
| 261109-ebk | Enable Banking provider (own app, free) for self-hosted and free users next to Ponto, re-login warnings at 14/7/3/1/0 days, no automatic reminders on stale bank data | 2026-11-09 | c021d86 | [261109-ebk-enable-banking-provider](./quick/261109-ebk-enable-banking-provider/) |
| 261110-ebw | Enable Banking step-by-step wizard in the app and public tutorial at /help/enable-banking (EN/NL/FR/DE) | 2026-11-10 | worktree-agent-a0fd4d82bc3a65f0f | [261110-ebw-enable-banking-wizard-and-tutorial](./quick/261110-ebw-enable-banking-wizard-and-tutorial/) |
| 261114-bru | Brussels EPC indexation per be.brussels (E/F/G only, pre-14/10/2022 leases, monthly factor on the whole rent, persisted per lease, registration required) + month-based health index alert | 2026-11-14 | 7f2df3f | [261114-bru-brussels-epc-indexation-fix](./quick/261114-bru-brussels-epc-indexation-fix/) |
| 261114-fcs | Onboarding add-tenant/property fields lost focus after every letter (FormField declared inside the page); moved to module level | 2026-11-14 | 0eae15c | - |
| 261114-e2e | Browser suite types into every field (Chromium/WebKit, desktop/mobile), 3 bugs fixed (API token tab blank, onboarding loop, phone menu off screen), container runner for linuxbe-cluster, ops testing guide | 2026-11-14 | worktree-agent-ae37f9c091b7c6d40 | [261114-e2e-focus-tests-and-ops-testing](./quick/261114-e2e-focus-tests-and-ops-testing/) |
| 261114-wal | Wallonia PEB 2022-2023 adapted rent carried forward per lease (official examples as tests); announced Flemish 2028 ban no longer enforced, shown as notice | 2026-11-14 | 4e1eac2 | [261114-wal-wallonia-peb-and-flemish-plan](./quick/261114-wal-wallonia-peb-and-flemish-plan/) |
| 261114-gcx | GoCardless per landlord on hosted (partner OAuth, encrypted token, revoke, webhooks by organisation), instance token only for self-hosted; access checks added to mandate/customer routes | 2026-11-14 | a2805fd | [261114-gcx-gocardless-per-landlord](./quick/261114-gcx-gocardless-per-landlord/) |
| 261114-umk | Undo for mark month paid everywhere (overview, payments, contract page, toast, email link, API, MCP), exact restore from recorded before-state, internal notes | 2026-11-14 | 07834ac | [261114-umk-undo-mark-month-paid](./quick/261114-umk-undo-mark-month-paid/) |
| 261117-11m | Point the CLAUDE.md GSD enforcement block at the /bm: command prefix | 2026-11-17 | dc7845f | [261117-11m-point-the-claude-md-gsd-enforcement-bloc](./quick/261117-11m-point-the-claude-md-gsd-enforcement-bloc/) |
| 2026-10-29 | fast | sendWhatsApp can send a picture, video or document through the bridge (bridge on muncher updated too) | ✅ |

## Session Continuity

Last session: 2026-12-26T16:56:01.911Z
Stopped at: Phase 14 planned: 22 plans in 7 waves, plan-checker passed with 0 blockers
Resume file: .planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/14-01-PLAN.md
| 2026-10-20 | fast | Belgian amount notation (€ 1.150,00) in indexation alert digest | ✅ |
| 2026-10-20 | fast | Indexation alert dedup keyed on latest anniversary, unapplied leases re-alerted yearly | ✅ |
| 2026-10-31 | fast | Wider indexation apply dialog, NL/FR accent fixes | ✅ |
| 2026-10-31 | fast | Box number in indexation letter address (65 bus 102 / 65 boîte 102) | ✅ |
| 2026-10-31 | fast | Overview: future months no longer show not-yet-due rent as overdue | ✅ |
| 2026-10-31 | fast | Bigger logo in mobile menu header | ✅ |
| 2026-10-31 | fast | Pricing: self-host card turned into a footnote with GitHub link | ✅ |
| 2026-10-31 | fast | Pricing copy: indexation pitch, bank tracking extra, SMS only in unlimited | ✅ |
| 2026-10-31 | fast | Website header: proper Functies/Prijzen menu labels | ✅ |
