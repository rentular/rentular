# Roadmap: Rentular

## Overview

Rentular has a working foundation (auth, property/tenant/lease CRUD, bank accounts, GoCardless integration shell, BullMQ infrastructure) but is non-functional for its core value: automated rent collection. The critical blocker is that GoCardless webhooks acknowledge events without persisting state, silently losing all payment data. This roadmap prioritizes fixing that foundation (security, infrastructure, webhook persistence), then layers on the features that depend on it (notifications, indexation), then adds expansion features (property managers, Smovin import), and finishes with launch polish (UI, onboarding, translations).

## Phases

**Phase Numbering:**

- Integer phases (1, 2, 3): Planned milestone work
- Decimal phases (2.1, 2.2): Urgent insertions (marked with INSERTED)

Decimal phases appear between their surrounding integers in numeric order.

- [x] **Phase 1: Security & Infrastructure Foundation** - CSRF protection, type safety, database indexes, TODO stub completion, and lease type support
- [x] **Phase 2: Payment Processing & Webhooks** - Webhook persistence, idempotency, payment CRUD, GoCardless collection, and payment reporting
- [x] **Phase 3: Rent Indexation** - Belgian health index integration, regional indexation calculations with EPC corrections, and indexation workflow
- [x] **Phase 4: Notifications & Payment Follow-Up** - Email and SMS delivery, automated payment reminder escalation, communication logging, and template localization
- [x] **Phase 5: Property Manager Roles** - Invitation flow, role-based access control, scoped dashboard views, and access management
- [x] **Phase 6: Smovin Import (Beta)** - Authenticated scraping of Smovin accounts, data mapping, and guided import flow
- [x] **Phase 7: UI Polish, Onboarding & Launch Readiness** - Responsive dashboard, visual consistency, guided setup wizard, and full i18n coverage
- [x] **Phase 8: GoCardless Settings UI & SEPA Mandate Management** - GoCardless configuration tab, mandate management page, payment method on leases, onboarding integration
- [x] **Phase 9: PSD2 Bank Connection Flow (Ponto Connect, Customer-Paying)** - Ponto Connect provider, OAuth flow, bank_statements audit table, Bank Connections dashboard, locale-aware renewal emails, TOS + Privacy disclosures, retention cron (09-05 Tasks 1-4 done; awaiting human-verify checkpoint) (completed 2026-06-30)
- [x] **Phase 10: Deploy to Hetzner (m1)** - Production deployment: PM2 behind a containerized Caddy fleet, host MariaDB and Redis, env and secrets, atomic-release deploy (completed, live)
- [x] **Phase 11: MCP Server & External API Access** - Personal Access Tokens for machine auth (reusing per-property role checks), a standalone MCP server exposing scoped read + guarded write tools to Claude/agents, and the path to remote (Streamable HTTP + OAuth) access. See `specs/mcp-and-api-access.md`. (completed 2026-10-05)

## Phase Details

### Phase 1: Security & Infrastructure Foundation

**Goal**: The platform has a hardened, type-safe, and performant backend foundation that all subsequent features build on
**Depends on**: Nothing (first phase)
**Requirements**: SEC-01, SEC-02, INF-01, INF-02, INF-03, INF-04, INF-05, LSE-01, LSE-02
**Success Criteria** (what must be TRUE):

  1. All state-changing API endpoints reject requests without valid CSRF tokens
  2. Database imports throughout the codebase use typed Drizzle schema references with zero `any` casts
  3. All TODO stubs in API routes are either implemented with working logic or explicitly removed with a comment explaining why
  4. Cost tracking, rent adjustment, and communication logging endpoints return valid data when called
  5. Database queries for payments-by-lease, payments-by-status, and properties-by-owner use indexed columns (verified via EXPLAIN)

**Plans**: 5 plans

Plans:

- [x] 01-01-PLAN.md -- Schema foundation: maintenance table, heatingType column, database indexes
- [x] 01-02-PLAN.md -- CSRF middleware with webhook exclusion and enhanced health check
- [x] 01-03-PLAN.md -- Static typed imports for properties, tenants, bankAccounts, authMiddleware
- [x] 01-04-PLAN.md -- Wire costs, rentAdjustments, communications, settings to DB; relabel deferred TODOs
- [x] 01-05-PLAN.md -- Rewrite leases and maintenance to DB; delete memoryStore

### Phase 2: Payment Processing & Webhooks

**Goal**: Landlords can collect rent via SEPA direct debit and have complete visibility into payment status, with no data loss from GoCardless events
**Depends on**: Phase 1
**Requirements**: PAY-01, PAY-02, PAY-03, PAY-04, PAY-05, PAY-06, PAY-07, PAY-08, PAY-09, PAY-10
**Success Criteria** (what must be TRUE):

  1. Landlord can view a list of all payments for their properties, filtered by status (paid, overdue, processing, failed, cancelled)
  2. Landlord can trigger a SEPA direct debit collection for a lease and see the payment appear with "processing" status
  3. Landlord can record a manual cash/transfer payment and see it reflected in the payment list
  4. When GoCardless sends a webhook (payment confirmed, failed, charged back, mandate changed), the event is persisted to the database and the payment/mandate status updates automatically
  5. Sending the same GoCardless webhook event twice does not create duplicate records or change state incorrectly

**Plans**: 5 plans

Plans:

- [x] 02-01-PLAN.md -- Schema foundations (webhook_events, bank_connections) and payment state machine service
- [x] 02-02-PLAN.md -- Idempotent webhook persistence and GoCardless mandate/customer DB wiring
- [x] 02-03-PLAN.md -- Payment CRUD endpoints: list, detail, record, collect, retry, cancel
- [x] 02-04-PLAN.md -- Bank account monitoring interface, transaction matcher, and worker implementations
- [x] 02-05-PLAN.md -- Payment overview report endpoint and webhook event cleanup job

### Phase 3: Rent Indexation

**Goal**: Landlords can automatically calculate and apply Belgian rent indexation with correct regional formulas, giving them a key tool that justifies choosing Rentular
**Depends on**: Phase 1
**Requirements**: IDX-01, IDX-02, IDX-03, IDX-04, IDX-05, IDX-06, IDX-07, IDX-08
**Success Criteria** (what must be TRUE):

  1. System has cached Belgian health index data from Statbel and calculations use real index values (not hardcoded or zero)
  2. Landlord can preview an indexed rent calculation for a lease and see the correct formula applied for the property's region (Brussels, Flanders, or Wallonia) including EPC correction factors
  3. Landlord can apply the indexation (or a lower custom amount), which updates the lease rent amount and creates a history record
  4. Tenant receives an indexation notification email in their preferred language after the landlord applies the indexation

**Plans**: 2 plans

Plans:

- [x] 03-01-PLAN.md -- Statbel health index service and BullMQ daily refresh worker
- [x] 03-02-PLAN.md -- Wire indexation endpoints to DB, email notification with regional legal references

### Phase 4: Notifications & Payment Follow-Up

**Goal**: The system automatically reminds tenants about overdue payments through escalating email and SMS notifications, with full delivery tracking
**Depends on**: Phase 2
**Requirements**: NTF-01, NTF-02, NTF-03, NTF-04, NTF-05, NTF-06, NTF-07, I18N-02
**Success Criteria** (what must be TRUE):

  1. When a payment is overdue, the system automatically sends a friendly reminder email, then a formal reminder after the grace period, then a final warning before escalation
  2. SMS reminders are sent at each escalation level alongside email reminders
  3. Landlord can customize email and SMS templates per language (EN, NL, FR, DE) and per reminder level, and those templates are used for outgoing messages
  4. Every sent email and SMS is logged with delivery status, and the landlord can see the communication history
  5. Email delivery works through domain-specific SMTP configuration (not a shared/default sender)

**Plans**: 3 plans

Plans:

- [x] 04-01-PLAN.md -- SMTP settings schema, encryption library, and centralized communications logging in queueEmail/queueSms
- [x] 04-02-PLAN.md -- Per-landlord SMTP transport cache, SMTP settings API, and communications resend/send wiring
- [x] 04-03-PLAN.md -- Communications dashboard page, sidebar nav, Email Settings tab, SMS consent notice, i18n in 4 languages

### Phase 5: Property Manager Roles

**Goal**: Property owners can delegate management of their properties to other users with appropriate role-based permissions
**Depends on**: Phase 1
**Requirements**: PM-01, PM-02, PM-03, PM-04, PM-05, PM-06
**Success Criteria** (what must be TRUE):

  1. Owner can invite a property manager by email, specifying a role (co_owner, manager, accountant, viewer), and the invitee receives an email with accept/decline options
  2. An accepted property manager sees only their assigned properties in the dashboard, not the owner's full portfolio
  3. Property manager permissions are enforced on all API endpoints -- a viewer cannot modify data, a manager cannot change billing settings, etc.
  4. Owner can revoke access or change a property manager's role at any time, with immediate effect

**Plans**: 4 plans

Plans:

- [x] 05-01-PLAN.md -- Schema extension, propertyAccess middleware, owner auto-register, migration endpoint
- [x] 05-02-PLAN.md -- Invitation flow API (invite, accept, decline, list, update, remove) and properties userRole
- [x] 05-03-PLAN.md -- Route retrofit for all property-scoped API endpoints (9 route files)
- [x] 05-04-PLAN.md -- Frontend: managers page, invite modal, accept page, sidebar filtering, role badges, i18n

### Phase 6: Smovin Import (Beta)

**Goal**: Landlords migrating from Smovin can bring their existing data into Rentular without manual re-entry, reducing the biggest barrier to switching
**Depends on**: Phase 1
**Requirements**: IMP-01, IMP-02, IMP-03, IMP-04, IMP-05
**Success Criteria** (what must be TRUE):

  1. User can enter their Smovin credentials in Rentular and initiate an import
  2. The system scrapes properties, tenants, leases, and payment history from the user's Smovin account and imports them into Rentular
  3. User sees real-time import progress and a summary of what was imported (counts) and any errors encountered
  4. Smovin credentials are used only for the import session and are never stored in the database

**Plans**: 4 plans

Plans:

- [x] 06-01-PLAN.md -- Schema foundation, Playwright+stealth installation, spike test gate (D-02)
- [x] 06-02-PLAN.md -- Import API routes and BullMQ discovery worker with Smovin scraper
- [x] 06-03-PLAN.md -- Data mapper (Smovin-to-Rentular) and import write worker with duplicate detection
- [x] 06-04-PLAN.md -- Frontend import page (6 view states), sidebar nav, i18n in 4 languages

### Phase 7: UI Polish, Onboarding & Launch Readiness

**Goal**: The platform looks polished, works on mobile, guides new users to success, and every screen is fully translated -- ready for public launch
**Depends on**: Phases 2, 3, 4 (all features must exist before final polish and onboarding can reference them)
**Requirements**: UI-01, UI-02, UI-03, UI-04, UI-05, ONB-01, ONB-02, ONB-03, I18N-01
**Success Criteria** (what must be TRUE):

  1. Dashboard displays a bigger logo top-left and the landing page has properly aligned branding/watermark
  2. Dashboard is fully usable on mobile devices with a collapsible sidebar that does not obscure content
  3. All pages across the application have consistent visual styling, spacing, and layout
  4. New users see a guided setup wizard after first login that walks them through adding a property, tenant, lease, and payment collection -- and can resume it if they leave partway
  5. Every UI screen and feature added in Phases 1-6 has complete translations in EN, NL, FR, and DE

**Plans**: 6 plans

Plans:

- [x] 07-01-PLAN.md -- shadcn/ui foundation: init, 18 components, cn() utility, CSS variables, Toaster, logo fix, DB onboarding columns
- [x] 07-02-PLAN.md -- Mobile responsive layout: hamburger drawer, sidebar extraction + properties/tenants/leases shadcn migration
- [x] 07-03-PLAN.md -- Landing page rewrite: auth routing, marketing page with hero/features/pricing/footer, Stripe plans endpoint
- [x] 07-04-PLAN.md -- Dashboard migration batch 2: payments, communications, indexation, maintenance to shadcn/ui
- [x] 07-05-PLAN.md -- Onboarding wizard: 4-step wizard, middleware redirect, session extension, import detection
- [ ] 07-06-PLAN.md -- Settings/import migration + comprehensive i18n audit across all 4 locales

### Phase 8: GoCardless Settings UI & SEPA Mandate Management

**Goal**: Landlords have a complete UI to configure GoCardless, manage SEPA mandates, and select payment methods on leases -- making the existing backend infrastructure (Phase 2) fully accessible through the dashboard
**Depends on**: Phase 7
**Requirements**: GC-SETTINGS, GC-SHARED-COMPONENTS, GC-MANDATES-PAGE, GC-LEASE-PAYMENT-METHOD, GC-LEASE-MANDATE-STATUS, GC-TENANT-MANDATE, GC-ONBOARDING, GC-I18N-AUDIT
**Success Criteria** (what must be TRUE):

  1. GoCardless settings tab shows connection status, creditor info, and default payment method selector
  2. Dedicated Mandates page lists all mandates with status filtering, search, and per-mandate actions (view, cancel)
  3. Lease creation/edit form has a payment method radio group (GoCardless/Bank Transfer/Manual) with conditional sub-content
  4. Lease detail shows mandate status badge and quick actions (Setup/Cancel Mandate)
  5. Mandate setup modal is accessible from lease detail, tenant profile, mandates page, and onboarding wizard step 4
  6. All strings translated in EN, NL, FR, DE

**Plans**: 4 plans

Plans:

- [x] 08-01-PLAN.md -- Shared components (MandateStatusBadge, MandateSetupModal, CancelMandateDialog, PaymentMethodRadioGroup), API extensions, GoCardless settings tab
- [x] 08-02-PLAN.md -- Mandates management page with table/card views, status filter, search, sidebar navigation
- [x] 08-03-PLAN.md -- Lease form payment method radio group, lease detail mandate status, tenant profile mandate display
- [x] 08-04-PLAN.md -- Onboarding wizard step 4 mandate integration and comprehensive i18n verification

### Phase 9: PSD2 Bank Connection Flow (Ponto Connect, Customer-Paying)

**Goal**: Landlords can link their Belgian bank account via Ponto Connect (Ibanity) under the Customer-Paying model so the existing polling worker auto-imports statements and matches incoming rent transfers, with PSD2-compliant 180-day consent renewal, encrypted token storage, locale-aware renewal emails, GDPR disclosures, and a 7-year retention policy aligned to Belgian tax law
**Depends on**: Phase 8
**Requirements**: BANK-INFRA, BANK-SCHEMA, BANK-PROVIDER, BANK-OAUTH, BANK-ROUTES, BANK-UI-LIST, BANK-UI-DETAIL, BANK-UI-CALLBACK, BANK-UI-NAV, BANK-WORKER, BANK-MATCHER, BANK-EMAIL, BANK-I18N, BANK-TOS, BANK-RETENTION
**Success Criteria** (what must be TRUE):

  1. Landlord can click "Connect bank account" from /dashboard/bank-connections, view the €4/account/month Ibanity cost disclosure + ToS notice, select a Belgian bank from the picker, and be redirected through Ponto's OAuth flow
  2. On successful OAuth callback the system stores AES-256-GCM-encrypted access + refresh tokens in `bank_connections`, sources `consentExpiresAt` from the provider response (not a hardcoded value), and shows the connection as Active in the dashboard
  3. The Phase 2 polling worker picks up the new active connection on its next cycle and persists every transaction to a new `bank_statements` audit table with encrypted counterparty PII before invoking the existing matcher
  4. Landlord can manually Sync now (rate-limited 1/min), Renew consent (signs a fresh state JWT and redirects to Ponto), and Revoke (calls Ponto revoke endpoint then soft-deletes — bank_statements retained for 7 years)
  5. Renewal warning emails sent at 7-day and 1-day pre-expiry thresholds use locale-aware subject and body strings (EN/NL/FR/DE) rather than hardcoded English
  6. Sidebar "Bank Connections" entry appears between Payments and Mandates for owner role only; hidden from co_owner/manager/accountant/viewer
  7. All UI strings translated in EN, NL, FR, DE with zero missing keys (enforced by extended i18n-completeness test)
  8. Terms of Service includes a Bank Account Connections clause and Privacy Policy lists Ibanity SA/NV as a third-party processor
  9. BullMQ weekly cron (Sunday 03:00) hard-deletes bank_statements older than `BANK_STATEMENTS_RETENTION_DAYS` (default 2555 = 7 years)

**Plans**: 5 plans

Plans:

- [x] 09-01-PLAN.md -- Schema additions (bank_connections encrypted-token columns + bank_statements table), Ponto test fixtures, MSW dev-dep, drizzle-kit push
- [x] 09-02-PLAN.md -- PontoConnectProvider class + pontoConnect.ts REST client + bankOAuthState.ts JWT helper + factory dispatch + .env.example
- [x] 09-03-PLAN.md -- /api/v1/bank-connections Hono router (8 endpoints), bankStatementImporter, bankConnectionSync service, paymentCheckWorker Phase B refactor
- [x] 09-04-PLAN.md -- Bank Connections dashboard UI (list, connect, detail, callback pages), sidebar nav, status badge, institution picker, Settings tab cross-link
- [x] 09-05-PLAN.md -- i18n in 4 locales, locale-aware renewal emails, TOS + Privacy clauses, BANK_STATEMENTS_RETENTION_DAYS cron, full integration gates (lint + build + db:push + test + i18n audit) — Tasks 1-4 done; awaiting human-verify checkpoint

## Progress

**Execution Order:**
Phases execute in numeric order: 1 -> 2 -> 3 -> 4 -> 5 -> 6 -> 7 -> 8 -> 9
Note: Phases 3 and 5 depend only on Phase 1 (not Phase 2), so they could theoretically be reordered, but the listed order prioritizes core value delivery (payments -> indexation -> notifications) before expansion features.

| Phase | Plans Complete | Status | Completed |
|-------|----------------|--------|-----------|
| 1. Security & Infrastructure Foundation | 5/5 | Complete | - |
| 2. Payment Processing & Webhooks | 0/5 | Planning complete | - |
| 3. Rent Indexation | 0/2 | Planning complete | - |
| 4. Notifications & Payment Follow-Up | 0/3 | Planning complete | - |
| 5. Property Manager Roles | 0/4 | Planning complete | - |
| 6. Smovin Import (Beta) | 0/4 | Planning complete | - |
| 7. UI Polish, Onboarding & Launch Readiness | 0/6 | Planning complete | - |
| 8. GoCardless Settings UI & SEPA Mandate Management | 0/4 | Planning complete | - |
| 9. PSD2 Bank Connection Flow (Ponto Connect, Customer-Paying) | 5/5 | Complete   | 2026-06-30 |

### Phase 10: Deploy to Hetzner (m1) — production deployment

**Goal:** A complete, translated Rentular (Phase 09 incl. 09-05 done) deployed and reachable at https://rentular.com on the m1 host, enabling live end-to-end UI verification and Ponto sandbox→production bank-connection testing.
**Requirements**: TBD
**Depends on:** Phase 9 (must include 09-05)
**Plans:** 6/6 plans complete

**Scope / context:**

- **Host:** `m1` (`m1.linuxbe.com`), Hetzner Ubuntu 24.04, passwordless sudo. Already runs nginx + Let's Encrypt TLS automation and hosts linuxbe.com / opensource-enterprise.com / modulejail.com. Point `rentular.com` A record here.
- **Containerize:** Dockerfile for `apps/web` (Next `start`, :3000) and `apps/api` (`node dist`, :4000); extend `docker-compose.yml` with `web` + `api` services alongside the existing mariadb/redis/mailpit.
- **Reverse proxy:** nginx `rentular.com` → web :3000, `/api/v1` → api :4000, TLS via existing LE automation.
- **Env/secrets:** inject on the box via compose/systemd — the Hono API does NOT load `.env` itself, so prod env cannot rely on a `.env` file being read by the app.
- **First-run:** DB schema push + initial owner-user bootstrap (no seed script exists).
- **Deploy model:** atomic `releases/<ts>` + `current` symlink + git-push→webhook, adapted from modulejail.com (which is static rsync; Rentular needs the dynamic multi-process variant).
- **Prerequisite bug fixes folded in:** (1) guard the Stripe client so the API does not crash at boot when `STRIPE_SECRET_KEY` is unset (mirror `isGoCardlessConfigured`); (2) make env loading reliable for the API.
- **Out of scope (tracked separately):** production Ponto Connect mTLS + request-signing in `pontoConnect.ts` — sandbox works with Basic auth; production hardening is its own work.

Plans:

- [x] 10-01-PLAN.md — Prerequisite code fixes: Stripe boot-guard (D-09), Next standalone config, env-loading confirm (D-10)
- [x] 10-02-PLAN.md — Idempotent first-run bootstrap: drizzle-kit push + owner creation (D-08)
- [x] 10-03-PLAN.md — Multi-stage Dockerfiles (api tsup ESM, web Next standalone w/ NEXT_PUBLIC_API_URL build ARG) + .dockerignore
- [x] 10-04-PLAN.md — Hardened docker-compose.prod.yml (loopback binds, no default DB passwords, env_file) + prod env template
- [x] 10-05-PLAN.md — Deploy pipeline: atomic deploy.sh (build gate not lint), HMAC webhook receiver, smoke.sh, nginx conf
- [x] 10-06-PLAN.md — Live deployment on m1: DNS/secrets/TLS, deploy+bootstrap+smoke, owner login, unblock 09-HUMAN-UAT (checkpoints)

### Phase 11: MCP Server & External API Access

**Goal**: Rentular is reachable by agents and integrations through token-authenticated API access and an MCP server, without weakening the browser session flow, and every tool/endpoint stays scoped to the caller's accessible properties and role.
**Depends on**: Phase 5 (Property Manager Roles / access model), Phase 10 (production deploy)
**Requirements**: API-01, API-02, API-03, MCP-01, MCP-02, MCP-03
**Success Criteria** (what must be TRUE):

  1. A user can mint and revoke Personal Access Tokens in Settings; tokens are stored hashed with an expiry and last-used timestamp
  2. The API authenticates `Authorization: Bearer rtl_…` to the same userId + per-property role checks as the session cookie, and rejects revoked/expired tokens
  3. A standalone MCP server exposes read tools (properties, leases, tenants, payment overview, ledger, indexation status) scoped to the token's accessible properties
  4. The MCP server exposes guarded write tools (mark rent paid, send reminder, record ledger payment, apply indexation) that require manager+ and are logged
  5. The design decision (`specs/mcp-and-api-access.md`) is reflected: standalone server, stdio first, remote (Streamable HTTP + OAuth) documented as the follow-on

**Plans**: 7 plans

Plans:

- [x] 11-01-PLAN.md -- Shared token contracts, Hono context typing, Wave 0 red tests for the API side
- [x] 11-02-PLAN.md -- api_tokens + api_tool_calls schema, SHA-256+pepper token service, owner-scoped /api-tokens routes
- [x] 11-03-PLAN.md -- Harden ledger record-payment and payments send-reminder to manager+
- [x] 11-04-PLAN.md -- Fail-closed Bearer branch, CSRF exemption, requireWriteScope, per-token rate limit, audit log, index.ts wiring
- [x] 11-05-PLAN.md -- Settings API tokens tab (create show-once, scope, expiry, revoke) with EN/NL/FR/DE strings
- [x] 11-06-PLAN.md -- Standalone stdio MCP server package: 7 read + 4 write tools, README with remote/OpenAPI follow-on
- [x] 11-07-PLAN.md -- [BLOCKING] Drizzle migration generation + human-run apply on m1 with API_TOKEN_PEPPER

## Backlog

### Phase 11.2: Aangetekende ingebrekestelling genereren bij huurachterstal: afdrukbare brief in NL/FR/DE/EN met achterstallige maanden, rente en kosten, betaaltermijn, download in de app, gelogd als communications channel=letter, plus postadressen in het schema en echte documentrendering (INSERTED)

**Goal:** A landlord can generate a print-ready aangetekende ingebrekestelling (formal notice of default) for a contract in rent arrears, in the tenant's language, containing everything Belgian law and a vrederechter expect: sender and addressee postal addresses, the contract reference, the arrears per month, interest and late fee, a payment deadline, and the warning that judicial dissolution will be sought. The letter is downloadable, the landlord posts it registered, and the app logs it as a `letter` communication so the arrears file is complete when the case goes to the justice of the peace.
**Requirements**: TBD
**Depends on:** Phase 11
**Plans:** 8/9 plans executed

**Known starting points (from code review 2026-11-18):**

- Nothing like it exists. Reminders stop at friendly/formal/final e-mail/SMS/WhatsApp (`apps/api/src/services/paymentFollowUp.ts`, `manualReminder.ts`, `POST /api/v1/payments/send-reminder`).
- `communications.channel` already has `letter`; `type` has no formal-notice value yet.
- `generateLatePaymentPdf()` (paymentFollowUp.ts:351) returns plain text under a `.pdf` filename and carries its own TODO. No PDF library in `apps/api/package.json`; `playwright` is already a dependency (used by `smovinScraper.ts`), so Chromium availability on m1 needs checking before relying on it.
- Interest and fee maths to reuse: `calculateInterest()`, `latePaymentFeeEnabled/Amount/Enforcement`, `contractBalance.ts`.
- Address gap: `properties` has street/number/postalCode/city/country, but `users` (landlord sender) and `tenants` (addressee, which may differ from the rented property) have no postal address. Schema addition needed, and `drizzle-baseline-stale` means `db:push`, not `db:generate`.

Plans:

- [x] 11.2-01-PLAN.md: registry check for pdfkit, install, commit the Liberation Sans fonts (wave 1, human checkpoint)
- [x] 11.2-02-PLAN.md: address columns, formal_notice enum value, hand-written DDL file, address fields on the settings and tenant routes (wave 1)
- [x] 11.2-03-PLAN.md: letter document contract, totals and deadline arithmetic, letter copy in NL/FR/DE/EN (wave 1)
- [x] 11.2-04-PLAN.md: A4 PDF renderer on pdfkit, real queue-safe PDF on the final reminder (wave 2)
- [x] 11.2-05-PLAN.md: formal notice orchestrator and POST /payments/formal-notice (wave 3)
- [x] 11.2-06-PLAN.md: mark a letter as posted, posting date and reference in the contract history (wave 2)
- [x] 11.2-07-PLAN.md: locale strings in four languages, address forms in Settings and on the tenant, letter labels in the communications list (wave 2)
- [x] 11.2-08-PLAN.md: generate dialog with download and mark-as-posted control on the contract page (wave 4)
- [ ] 11.2-09-PLAN.md: [BLOCKING] DDL applied on m1 by the operator, deploy, printed-letter check (wave 5, human checkpoints)

### Phase 11.1: Launch blockers: settings save, onboarding JWT, SEPA collect trigger (per-lease button + automatic collection on due date), indexation re-schedule, bank matcher matchedPaymentId (INSERTED)

**Goal:** Close the v1.0 audit gaps (see `.planning/v1.0-MILESTONE-AUDIT.md`) so a new landlord can sign up, finish onboarding, configure reminders and actually collect rent by SEPA.
**Requirements**: PAY-04, NTF-05, ONB-03, BANK-MATCHER, IDX-07
**Success criteria:**

1. Saving payment follow-up settings (days, interest, per-language templates) succeeds and the saved values load back into the Settings page (NTF-05).
2. After finishing or skipping onboarding, the user lands on /properties without signing out and in again (ONB-03).
3. Landlord can trigger a SEPA collection per lease from the UI, and pending rent with an active mandate is collected automatically on the due date; no duplicate payment rows result (PAY-04).
4. Applying an indexation updates future pending expected payments to the new rent (IDX-07).
5. The OGM matching pass records matchedPaymentId per bank statement row and only marks rows that actually matched (BANK-MATCHER).

**Depends on:** Phase 11
**Plans:** 20 plans (numbered 01 to 21; 08 was withdrawn with D-19, see D-33)

Plans:

- [ ] 11.1-01-PLAN.md: read-only preflight on m1 (backup tool, external /collect callers, duplicate row count) (checkpoint)
- [ ] 11.1-02-PLAN.md: Drizzle schema for six columns and the unique index, three hand-written DDL files, guard test
- [ ] 11.1-03-PLAN.md: all new UI strings in EN/NL/FR/DE (settings, payments, leases, indexation)
- [ ] 11.1-04-PLAN.md: GoCardless error classifiers checked against the SDK, webhook auto-create allowlist and duplicate-key swallow
- [ ] 11.1-05-PLAN.md: OGM matcher returns per-transaction results, sync links each bank statement row, dry-run-first backfill script
- [ ] 11.1-06-PLAN.md: lease payment day in indexation date options, remainder rows proven against the month dedupe, deposits no longer occupy a rent month, count of paid months beyond the remainder lookback
- [ ] 11.1-07-PLAN.md: e2e cases for onboarding Skip and for an already finished landlord (ONB-03 verification only)
- [ ] 11.1-09-PLAN.md: per-language template resolver on every reminder path, SMS and WhatsApp custom text, Dutch fallback
- [ ] 11.1-10-PLAN.md: GET and PUT /settings/payment-follow-up on the per-language contract
- [ ] 11.1-11-PLAN.md: Settings page loads stored values, SMS editor, reset per template
- [ ] 11.1-12-PLAN.md: sepaCollection service (compare-and-set claim, deterministic idempotency key, charge date clamp, retry)
- [ ] 11.1-13-PLAN.md: mergeCollectDuplicates script, dry run by default
- [ ] 11.1-14-PLAN.md: SEPA lead days on the contract, Collect via SEPA row action with confirm dialog, indexation paid-months note and apply summary
- [ ] 11.1-15-PLAN.md: POST /payments/:id/collect and preview, old /collect answers 410 Gone (not deleted: plan 01's preflight was unanswered so an external caller could not be ruled out), canCollectSepa on the list
- [ ] 11.1-16-PLAN.md: daily SEPA collection worker (off unless SEPA_AUTO_COLLECT is set), landlord mandate notice
- [ ] 11.1-17-PLAN.md: indexation apply: cancel and resubmit of submitted debits, one transaction, schedule summary with the months that will not be billed
- [ ] 11.1-18-PLAN.md: operator rollout on m1: backup, additive DDL, duplicate cleanup, unique index, deploy (checkpoints)
- [ ] 11.1-19-PLAN.md: production UAT of the five criteria, switch automatic collection on, close requirements (checkpoints)
- [ ] 11.1-20-PLAN.md: reminder worker: every failed debit that will not be retried automatically is reminded
- [ ] 11.1-21-PLAN.md: a cancelled mandate keeps the rent open; an unclear debit cancellation stays cancelled with a landlord notice; dead cascade helper deleted

### Phase 999.1: Smovin import scraper hardening (Beta follow-on) (BACKLOG)

**Goal:** Fix the three deferred data-quality issues from the resolved `smovin-import-write-failure` debug session so Smovin import produces accurate, complete data.
**Requirements:** TBD
**Plans:** 0 plans

Deferred items (see `.planning/debug/resolved/smovin-import-write-failure.md`):

- **Issue 3 (payments never imported):** the discovery worker explicitly skips payment scraping, so the payments array is always empty. Needs new scraping logic plus a mapping decision against `expectedPayments.ts`.
- **Issue 1 (wrong rent amounts):** rent scraping falls back to the largest euro amount on the page instead of the labeled contract rent.
- **Issue 5 (wrong/missing lease start dates):** start-date scraping fails and falls back to today, which also drives the identical-indexation-date symptom and weakens the `propertyId + startDate` lease dedup across import days.

Issues 1 and 5 are regex-over-page-text heuristics that do not match Smovin's real DOM; fixing them properly requires a real Smovin login with saved contract-page HTML (NL + FR) and known-correct values. No selectors should be guessed blind.

Plans:

- [ ] TBD (promote with /bm:review-backlog when ready)

### Phase 12: Billing and plan limits aligned with the public pricing

**Goal:** The hosted product charges and limits exactly what rentular.com promises: Gratis (up to 3 properties, no SMS), Onbeperkt (EUR 19/month excl. VAT, unlimited properties, SMS within a fair-use limit), and bank tracking as a paid extra of 5 euro per monitored account per month. Self-hosted installs keep working without limits. Source: `.planning/todos/pending/2026-10-31-align-billing-and-limits-with-new-pricing.md`.
**Requirements**: BILL-01 (one Onbeperkt Stripe plan), BILL-02 (3-property limit on free), BILL-03 (SMS only on Onbeperkt, fair-use limit), BILL-04 (bank tracking billed per account), BILL-05 (terms and bank notice rewritten), BILL-06 (self-hosted unlimited)
**Success criteria:**

1. A landlord can subscribe to Onbeperkt (EUR 19/month excl. VAT) through Stripe checkout and manage or cancel it; the old Starter/Standard/Professional plans are no longer offered.
2. A free hosted account cannot add a 4th property and sees a clear message with an upgrade link; existing data is never deleted or hidden.
3. SMS can only be sent from Onbeperkt accounts and stops at the fair-use limit with a clear message; free accounts do not see SMS as a usable channel.
4. Connecting a bank account for automatic tracking adds 5 euro per monitored account per month to the landlord's Stripe billing, and disconnecting removes it.
5. The terms and the Bank Connections notice describe the new bank tracking charge correctly in EN/NL/FR/DE, with wording approved by the owner.
6. With billing not configured (self-hosted), none of these limits apply.

**Depends on:** Phase 11
**Plans:** 12 plans

Plans:

- [ ] 12-01-PLAN.md : Stripe key checkpoint, requirements entries, billing schema and DDL, shared limits, lib/billing.ts plan-check helper
- [ ] 12-02-PLAN.md : Legal and pricing copy rewritten in EN/NL/FR/DE, bankConnections namespace translated, owner wording approval
- [ ] 12-03-PLAN.md : Stripe layer (customer, checkout, portal, cancel, bank quantity sync, subscription mirror), reconcile worker, setup script
- [ ] 12-04-PLAN.md : /billing routes (status, checkout, portal, cancel, resume), webhook persistence, legacy plans removed
- [ ] 12-05-PLAN.md : 3-property limit on POST /properties and in the Smovin import
- [ ] 12-06-PLAN.md : SMS gate in queueSms and worker, 402 on test SMS and custom send/resend
- [ ] 12-07-PLAN.md : SMS fallback to WhatsApp then email in reminders, follow-up, due-date nudge and landlord magic link
- [ ] 12-08-PLAN.md : Bank tracking paywall on first connection and quantity sync on callback, delete, expiry
- [ ] 12-09-PLAN.md : Settings Abonnement tab (BillingCard), useBillingStatus hook, billing.* i18n namespace
- [ ] 12-10-PLAN.md : Upgrade hints: property limit notice, disabled SMS channel, bank paywall flow, import skipped count
- [ ] 12-11-PLAN.md : Prod backup and DDL checkpoint, Stripe test-mode object creation checkpoint
- [ ] 12-12-PLAN.md : Two-step deploy, end-to-end UAT in Stripe test mode, go-live or hold decision

### Phase 13: Google sign-in inside the Android app via Custom Tabs and verified App Links

**Goal:** A landlord on the canonical origin can sign in to the Android app with their Google account and end up signed in to the app itself. Today the login page hides all three social buttons whenever the user agent contains `RentularApp` (`apps/web/app/(auth)/login/page.tsx:40` and `:253`), because Google answers `403 disallowed_useragent` for embedded WebViews, `MainActivity.shouldOverrideUrlLoading` sends `accounts.google.com` out to Chrome, and nothing routes the callback back into the app. The fix runs the OAuth leg in a Chrome Custom Tab, then hands a single-use code back through a verified App Link so NextAuth sets the session cookie inside the WebView.
**Requirements**: MOB-02 (Google sign-in works in the app), MOB-03 (same account across providers), MOB-04 (handoff code single-use, 60s, challenge-bound, never logged), MOB-05 (verified App Link for all three signing keys, a gate: see the note below), MOB-06 (self-hosted keeps email and password), MOB-07 (Facebook and Twitter ride the same mechanism)
**Success criteria:**

1. In the Android app on `rentular.com`, "Continue with Google" opens a Custom Tab; after choosing an account the tab closes and the app lands on the dashboard signed in.
2. That session is the same user row as the web Google login, and as an email/password login on the same address; the landlord sees the same properties either way.
3. A handoff code works exactly once, is refused after 60 seconds, and is refused when the verifier does not hash to the challenge. None of the three refusals signs anyone in, and the code appears in no log line.
4. On a self-hosted origin the app shows the email and password hint with no social buttons, and no App Link is attempted.
5. Sign-in still completes with App Link verification deliberately absent (the claim path is load-bearing, the App Link only dismisses the Custom Tab). And `https://www.rentular.com/.well-known/assetlinks.json` is served as `application/json` with all three signing fingerprints, and Android reports the App Link verified. This second half was written as polish rather than a gate, and the code review (2026-12-23) showed that framing is wrong. With `sha256_cert_fingerprints` empty, verification fails on every build, so every sign-in takes the fallback leg, and the fallback leg is where the lure of D-31 lives. The fingerprints are the control that keeps the happy path off that leg, so they gate the phase.
6. Facebook and Twitter work through the same handoff with no provider-specific code, and stay hidden when their credentials are unset.

**Depends on:** Phase 10 (production deploy on the canonical origin)
**Plans:** 12 plans

Plans:

- [x] 13-01-PLAN.md: shared handoff logic (hashing, claim, consume, rate limiter) with tests, plus the Drizzle result and Next cookie checks
- [x] 13-02-PLAN.md: app_handoff_codes table, hand-written DDL and the parity test
- [x] 13-03-PLAN.md: Handoff.kt, the plain Kotlin helpers, with JVM tests
- [x] 13-04-PLAN.md: assetlinks.json (no fingerprints yet), its shape test and the serving probes
- [x] 13-05-PLAN.md: web server leg (start, return, confirm, claim, exchange routes, store, app-handoff provider)
- [x] 13-06-PLAN.md: login page gating, fallback confirm page at the App Link URL, middleware entry, strings in four languages, FR and DE auth strings repaired
- [x] 13-07-PLAN.md: Android wiring (Custom Tab, App Link code delivery, fallback claim poll, postUrl exchange, user agent fix)
- [x] 13-08-PLAN.md: Playwright suites for the web half, gating and the password regression
- [ ] 13-09-PLAN.md: operator applies the DDL and deploys, then production smoke (checkpoint)
- [ ] 13-10-PLAN.md: version bump to 4, fingerprints (required, not optional: review finding CR-01), APK rebuilt on the Mac and published (checkpoints)
- [ ] 13-11-PLAN.md: device verification of both paths, App Link approved (no tap) and denied (one tap) (checkpoints, gate for MOB-02)
- [ ] 13-12-PLAN.md: fingerprints live, Android verifies the App Link by itself (checkpoints, MOB-05, a gate)

### Phase 14: Digital signing of the rental agreement and key receipt via holosign.co

**Goal:** A landlord sends the rental agreement and the key receipt for signature from the lease page, the tenant signs in the browser from an emailed link without any account, and the completed certificate-stamped PDF comes back and is stored by Rentular against the lease. Nothing in the repo generates either document today, so the phase builds both on the existing A4 engine (`apps/api/src/lib/letterDocument.ts` rendered by `apps/api/src/lib/pdfLetter.ts`) and then sends them through holosign.co from the landlord's own Holosign account, connected from Rentular's own Settings. Generation is not the only route: a landlord can also attach an agreement they already have, for an existing lease or a new one, which means reading an uploaded PDF's page geometry and appending a signature page to it (a merging library such as pdf-lib, since pdfkit only writes).
**Requirements**: SIG-01 (send the rental agreement and track status), SIG-02 (send the key receipt), SIG-03 (both documents generated from lease data in en/nl/fr/de, region-aware and type-aware), SIG-04 (signature fields derived from the renderer's own draw pass), SIG-05 (completed PDF stored by Rentular, and arrives even when a webhook is missed), SIG-06 (webhook deliveries authenticated over the raw body and deduplicated), SIG-07 (quota, rate-limit and not-ready failures named accurately to the landlord), SIG-08 (nothing claims a qualified electronic signature), SIG-09 (optional clauses, each carrying its enforceability verdict for this lease's region and type), SIG-10 (the student lease is its own document, not a residential lease with a different heading), SIG-11 (clause text selected per region and per lease type, never shared across regions by default), SIG-12 (a landlord can attach their own agreement to any lease, new or existing, and send that instead), SIG-13 (the inventory-expert clause names one entity for the ingoing and the outgoing inventory and states accurately what a binding third-party finding does), SIG-14 (a landlord connects their own Holosign account without ever handling an API key, via Holosign's account-request flow), SIG-15 (a dead key surfaces as reconnect, never as a failed send), SIG-16 (a connection request is durable polled state with a visible status, not a form submission), SIG-17 (the thirty day decline lock is named before the landlord can decline, and a missing approval email is a retry rather than an error)
**Success criteria:**

1. From a lease, the landlord sends the rental agreement. The tenant receives an email, opens the link with no Rentular and no Holosign account, and signs; the landlord signs; the lease page then shows the request completed and offers the certificate-stamped PDF from Rentular's own storage, not from Holosign.
2. The same flow works for the key receipt, independently of whether the agreement has been signed.
3. The generated agreement renders in all four languages and for each region (flanders, wallonia, brussels) and lease type the app supports, with Belgian date and amount formatting, and with names outside Latin-1 intact (the embedded Liberation Sans and NFC normalisation the existing renderer already guarantees).
4. Every signature field in a sent document sits where the renderer drew its anchor. A test asserts the Holosign field metadata is derived from the anchors the draw pass returned, and a coordinate expressed in points or pixels fails that test instead of reaching the API. The test is the guard whatever the API does: Holosign's schema and its quickstart disagree on whether an out-of-range value is rejected, and a wrong coordinate that happens to fall inside 0 to 100 is accepted by any version of that check.
5. A `completed` event that never reaches the receiver still completes the request within one reconciliation run, because Holosign's retry queue is currently drained by a once-daily cron. A forged, altered or stale `Holosign-Signature` changes nothing and is recorded as rejected.
6. When a landlord's own monthly send quota is exhausted (five documents a month on Holosign's free plan) they see a message naming the quota and the period rather than a generic failure, and no UI string, email or document footer anywhere claims a qualified electronic signature.
7. Optional clauses are switched on per lease. Before including one the landlord sees its verdict for that lease's own region and type: enforceable, or permitted but not enforceable, or void in this configuration. A clause that is void in this configuration cannot be printed into the document at all, and the generated document contains exactly the clauses that were switched on, verified by a test that renders a lease with every clause off and with every permitted clause on.
8. A landlord attaches their own agreement PDF to a lease, new or existing, and sends that for signature instead of a generated one, and the tenant's signing experience is identical. Since no renderer drew anchors for an uploaded file, its signature fields come from a Rentular-generated signature page appended to the upload, never from coordinates guessed against someone else's layout.
9. A landlord connects their own Holosign account from Rentular Settings without handling a key at all: Rentular posts an account request, the landlord approves from Holosign's email (which creates their free account if they have none), and Rentular polls and collects the key itself, storing it encrypted. The panel names the thirty day decline lock before the landlord can decline, shows a pending request's status across sessions, and tells a landlord who received no email to retry the next day rather than showing a failure. A key that has stopped working is detected on first use and surfaced as "reconnect your signing account", never as a failed send, while a landlord regenerating their own key by hand does not break the connection. Rentular's own account sends nothing on any landlord's behalf; it is only the asking party.

**Owner checkpoint (gates its own criterion, does not block the code):** the lease clause text is approved per language and per region before any generated lease reaches a real tenant.
**Answered 2026-12-23:** provisioning now exists. Holosign published an account-request flow (three endpoints, no OAuth) that lets Rentular ask a landlord by email to connect their account and collect that account's key once they approve, so the landlord never generates or copies anything. What it does not give us is a sandbox, so this flow cannot be exercised end to end without sending a real approval email to a real address. Still worth asking: where documents are hosted, the retention policy, whether the once-daily webhook retry drain will be replaced, and whether expired and send_failed will get webhook events.
**Depends on:** Phase 10 (production deploy on the canonical origin, for the HTTPS webhook receiver)
**Plans:** 20/22 plans executed

Plans:
**Wave 1**

- [x] 14-01-PLAN.md: schema for connections, account requests and lease documents, hand-written DDL with parity test, binary-protocol byte helpers
- [x] 14-02-PLAN.md: Holosign API client with deterministic idempotency keys, and the error code mapping
- [x] 14-03-PLAN.md: contract block kinds, anchor-returning renderer, points-to-percent field conversion with the SIG-04 guard
- [x] 14-04-PLAN.md: document contracts, per-region particulars and deposit caps, clause catalogue with verdict matrix and clause text
- [x] 14-05-PLAN.md: signing copy in four languages, extended i18n and banned-wording test, shared web types, reconnect banner
- [x] 14-14-PLAN.md: pdf-lib legitimacy check (blocking human checkpoint), exact-pin install, upload fixtures

**Wave 2** *(blocked on Wave 1 completion)*

- [x] 14-06-PLAN.md: encrypted connection store, status projection, the single path for calls on a landlord's key
- [x] 14-07-PLAN.md: document row store with monotonic status, lease-to-document loader, recipient ordering
- [x] 14-08-PLAN.md: residential lease text: Flanders, Wallonia and Brussels modules behind one builder
- [x] 14-09-PLAN.md: student lease as its own document per region, and the minimal commercial lease
- [x] 14-10-PLAN.md: key receipt, signature page content and the completion email, in four languages

**Wave 3** *(blocked on Wave 2 completion)*

- [x] 14-11-PLAN.md: send, resend and withdraw pipeline and the lease signing routes behind the access gate
- [x] 14-12-PLAN.md: account-request connect flow as polled durable state, disconnect, hidden key paste API, poll worker
- [x] 14-13-PLAN.md: reconciler with completed-PDF storage and delivery to every signer, raw-body webhook receiver, reconcile worker
- [x] 14-20-PLAN.md: sample documents and verdict matrix, owner approval of clauses and wording (checkpoint, gates SIG-09 and SIG-11)

**Wave 4** *(blocked on Wave 3 completion)*

- [x] 14-15-PLAN.md: upload of a landlord's own PDF with an appended signature page
- [x] 14-16-PLAN.md: mount routers, protect the prefix, register schedules, document the env
- [x] 14-17-PLAN.md: Settings: the connection card with the decline-lock dialog, and the hidden paste card
- [x] 14-18-PLAN.md: lease page: signing card, agreement dialog with clause verdicts and upload, key receipt dialog

**Wave 5** *(blocked on Wave 4 completion)*

- [x] 14-19-PLAN.md: browser suite against a local Holosign stand-in

**Wave 6** *(blocked on Wave 5 completion)*

- [ ] 14-21-PLAN.md: release readiness, then operator applies the DDL on m1 and deploys, restore check for PDF rows (checkpoints)

**Wave 7** *(blocked on Wave 6 completion)*

- [ ] 14-22-PLAN.md: production UAT against the live provider, observed provider facts recorded (checkpoints)

### Phase 15: Tenant accounts: tenants register and see their lease, payments, outstanding balance and how to pay

**Goal:** A tenant signs up for their own Rentular account, is linked to the tenant record their landlord already created, and sees their lease, their signed documents, their payment history, what they currently owe, and a way to pay it without transcribing a structured communication by hand. The portal also answers the questions tenants actually ask, and a landlord can view that portal as any of their own tenants, current or past, to see what the tenant sees.

This is a second class of user on an API where every authenticated route today assumes the session's user is a landlord and filters by `ownerId`: `tenants` is a landlord-owned record with no link to a `users` row, and `users` has no role column at all. That assumption, not the UI, is the work.
**Requirements**: TEN-01 (tenant signs up and is linked to their landlord's tenant record), TEN-02 (a tenant sees their own lease and documents and nothing else), TEN-03 (payment history and outstanding balance agree with the landlord's view), TEN-04 (pay without transcribing a structured communication), TEN-05 (tenant maintains their own contact details and the landlord sees the change), TEN-06 (a tenant session is never treated as a landlord session on any route), TEN-07 (FAQ in four languages, region-correct where the answer differs), TEN-08 (view as tenant is read-only, audited, and shows only what the landlord is already entitled to see), TEN-09 (the agreed starting set of FAQ answers, each split into what the tenant does and what the landlord does), TEN-10 (FAQ tone may lean to the landlord's side, FAQ facts may not), NTF-08 (recurring smoke detector test and battery reminder to tenants)
**Success criteria:**

1. A tenant whose landlord entered their email can register, verify, sign in, and land on their own lease. A tenant whose email is not on any lease cannot reach any lease at all.
2. A tenant signed in sees exactly one landlord's data: their own lease, their own signed documents, their own payments. Every existing authenticated route is exercised with a tenant session in a test, and each one either serves that tenant's own scope or refuses; none returns a landlord's view. This includes the three payment endpoints currently filed as reading before filtering by owner.
3. The outstanding balance a tenant sees is computed from the same source as the landlord's arrears view, and a test asserts the two agree for a lease with a part payment, a remainder row and a failed debit.
4. A tenant can pay what they owe without typing a structured communication: the amount, the IBAN and the `+++xxx/xxxx/xxxxx+++` reference arrive pre-filled, and the recommended route is a SEPA credit transfer QR code scannable in Belgian banking apps plus one-tap copy, because Rentular must never hold tenant money and Stripe is reserved by project constraint for Rentular's own subscription billing.
5. A tenant updates their phone, language or correspondence address and the landlord sees the new value; a tenant cannot change anything that belongs to the lease, the rent, or the landlord.
6. The FAQ answers in nl, fr, de and en, and where an answer differs by region it says which region it applies to. It states plainly that it is not legal advice and points to the official source. Each answer in the starting set names what the tenant does and what the landlord does, separately, so neither side has to infer their half. The rodents answer is the worked example: the tenant keeps food sealed, bins closed and the premises clean and reports an infestation promptly, while the landlord closes gaps and holes in walls, floors and around pipes and deals with an infestation that was present at the start or has a structural cause. The water leak answer tells the tenant to shut off the supply if they can and contact the landlord the same day, and says that a tenant who delays can be liable for the damage the delay added. The smoke detector answer follows the split verified on 2026-12-22: landlord buys, installs and replaces the unit and may not charge that to the tenant, tenant tests, dusts, and replaces a replaceable battery at their own cost.
7. A reminder to test smoke detectors and replace a replaceable battery reaches tenants in their own language, from their landlord's own SMTP, logged per send, and a second run of the same occurrence sends nothing. The one-off operator-run version of this shipped as quick task 261222-iad for 2026-12-23; this criterion covers making it recurring and unattended.
8. A landlord opens "view as tenant" for a current tenant and for a past one, sees the tenant's portal as that tenant would, and cannot act: nothing is writable in that mode. Every entry into the mode is recorded with who, which tenant and when. The mode renders the landlord's own data in the tenant's layout and never mints a tenant session, so anything a tenant later holds privately in the portal does not become visible to the landlord by default.
9. A landlord cannot view as a tenant belonging to another landlord, and the refusal is identical whether the tenant id does not exist or belongs to someone else.

**Depends on:** Phase 14 (the signed documents a tenant is shown), Phase 12 (plan limits, since a tenant is not a billable seat)
**Plans:** 0 plans

Plans:

- [ ] TBD (run /bm:plan-phase 15 to break down)
