# Requirements: Rentular

**Defined:** 2026-03-22
**Core Value:** Landlords can automatically collect rent via SEPA direct debit and track all their properties in one affordable, multilingual platform.

## v1 Requirements

Requirements for initial release. Each maps to roadmap phases.

### Payments

- [x] **PAY-01**: Landlord can view list of all payments with status (paid, overdue, processing, failed, cancelled)
- [x] **PAY-02**: Landlord can view payment details including GoCardless reference, charge date, and method
- [x] **PAY-03**: Landlord can record a manual payment (cash, bank transfer) for a lease
- [ ] **PAY-04**: Landlord can trigger SEPA direct debit collection for a specific lease via GoCardless (code complete in phase 11.1, awaiting production verification; the v1.0 tick was proven wrong by the v1.0 audit)
- [x] **PAY-05**: Landlord can retry a failed GoCardless payment
- [x] **PAY-06**: Landlord can cancel a pending GoCardless payment
- [x] **PAY-07**: GoCardless webhook events persist payment status changes to database (confirmed, failed, charged back, cancelled)
- [x] **PAY-08**: GoCardless webhook events persist mandate status changes (active, failed, expired, cancelled)
- [x] **PAY-09**: Webhook processing is idempotent (duplicate events are safely skipped)
- [x] **PAY-10**: Landlord can view monthly/yearly payment overview report (collected, overdue, fees summary)

### Rent Indexation

- [x] **IDX-01**: System fetches Belgian health index data from Statbel beSTAT API and caches in database
- [x] **IDX-02**: System calculates indexed rent using correct regional formula (Brussels, Flanders, Wallonia)
- [x] **IDX-03**: System applies EPC correction factors for Brussels (E/F/G permanent penalty) and Flanders (correction factor)
- [x] **IDX-04**: Landlord can preview indexed rent calculation before applying
- [x] **IDX-05**: Landlord can choose to apply a lower-than-indexed rent amount
- [x] **IDX-06**: Landlord can customize the indexation notification message to tenant
- [ ] **IDX-07**: Applying indexation updates the lease rent and creates an indexation history record (code complete in phase 11.1, awaiting production verification; the v1.0 tick was proven wrong by the v1.0 audit)
- [x] **IDX-08**: System sends indexation notification email to tenant in their preferred language

### Notifications

- [x] **NTF-01**: System sends automated friendly payment reminder email when rent is overdue
- [x] **NTF-02**: System sends formal payment reminder email after configurable grace period
- [x] **NTF-03**: System sends final payment reminder email before escalation
- [x] **NTF-04**: System sends SMS payment reminders at each reminder level
- [ ] **NTF-05**: Landlord can customize email/SMS templates per language (EN, NL, FR, DE) and per reminder level (code complete in phase 11.1, awaiting production verification; the v1.0 tick was proven wrong by the v1.0 audit)
- [x] **NTF-06**: System logs all sent communications (email, SMS) with delivery status
- [x] **NTF-07**: Email delivery works with domain-specific SMTP configuration

### Property Managers

- [x] **PM-01**: Owner can invite a property manager by email with a specified role (co_owner, manager, accountant, viewer)
- [x] **PM-02**: Invited property manager receives email invitation and can accept/decline
- [x] **PM-03**: Property manager sees only their assigned properties in the dashboard
- [x] **PM-04**: Property manager permissions are enforced on all property-scoped API endpoints
- [x] **PM-05**: Owner can revoke a property manager's access
- [x] **PM-06**: Owner can change a property manager's role

### Security

- [x] **SEC-01**: All state-changing API endpoints have CSRF protection via Hono middleware
- [x] **SEC-02**: Database imports use proper TypeScript types (no `any` typing)

### Mobile Sign-In (Phase 13)

- [ ] **MOB-02**: Tapping "Continue with Google" in the Android app on the canonical origin signs the app itself in, not just the phone's browser (code complete after phase 13 wave 3; every leg that does not need a handset is proven in a browser, but the requirement is about the app itself and plan 13-11 is its gate, on a real device)
- [ ] **MOB-03**: The session reached that way is the same account as the web Google login and as an email/password login on the same address (the account identity half is proven in phase 13 plan 08: a Google-only account can set a password and sign in with it, and email and password login still works. "Reached that way" means reached from the app, so it closes with MOB-02 at plan 13-11)
- [x] **MOB-04**: The handoff code is single-use, expires within 60 seconds, is bound to an app-generated challenge, and never appears in a log (all four clauses proven in phase 13 plan 08 against the real mysql2 driver and a real clock: two simultaneous exchanges leave one winner, a replay gets no session, a wrong verifier burns the row, the stored TTL reads 60000ms, a code exchanged 61 real seconds after minting is refused, and 30 values scanned against the app logs gave zero hits. Two stated limits: the challenge was generated by the test acting as the app rather than by a device, and the log scan covers the app's own logs, not Caddy's access log or production's pipeline)
- [ ] **MOB-05**: assetlinks.json is served over https from the canonical origin with all three signing fingerprints (debug, upload, Play app-signing) and Android reports the App Link verified. Polish, not a gate: sign-in must work without it
- [ ] **MOB-06**: On a self-hosted origin the app shows no social buttons and keeps email and password, attempting no App Link (the page behaviour is proven in phase 13 plan 08 by driving a real browser with the self-hosted app user agent: the hint shows and no social buttons render. "Attempting no App Link" is an app-side claim and is verified on a device at plan 13-11)
- [x] **MOB-07**: Facebook and Twitter ride the same handoff with no provider-specific code, and stay hidden when their credentials are unset (proven in phase 13 plan 08 in a real browser: the provider list carries google and app-handoff and not facebook, and the app user agent on the canonical origin sees only configured providers. Needs no device, so nothing is pending on it)

### Document Signing (Phase 14)

- [ ] **SIG-01**: A landlord sends the rental agreement for signature from the lease and sees its status without leaving Rentular
- [ ] **SIG-02**: A landlord sends the key receipt the same way, independently of the agreement
- [ ] **SIG-03**: Both documents are generated by Rentular from lease data, in en, nl, fr and de, correct for the lease's region (flanders, wallonia, brussels) and its type
- [ ] **SIG-04**: Signature fields are placed from the anchors the PDF renderer returned for the pass that produced the bytes, never from hand-tuned or re-derived coordinates. Provider-side validation is not a substitute and cannot be relied on as one: Holosign's schema and its quickstart contradict each other on whether an out-of-range value is rejected, and either way a coordinate inside 0 to 100 but wrong, 50 where 12 was meant, passes every check the API makes and still puts the signature box across the middle of the page
- [ ] **SIG-05**: The completed certificate-stamped PDF is stored by Rentular and reaches the lease even when a webhook delivery is missed, since Holosign's retry queue currently drains once a day
- [ ] **SIG-06**: Webhook deliveries are verified as HMAC-SHA256 over the raw body joined to the signed timestamp, compared in constant time, replay-windowed and deduplicated; an unverified delivery changes nothing
- [ ] **SIG-07**: Quota (402), rate-limit (429) and not-yet-ready (409) outcomes are named accurately to the landlord, branching on the error code and never on the message text. A quota refusal names that landlord's own monthly allowance, five documents on Holosign's free plan
- [ ] **SIG-08**: No UI string, email or document footer claims a qualified electronic signature. Nor does any claim an advanced one. What Holosign produces is an electronic signature with a SHA-256 certificate and an audit trail, and that is all the strings say
- [ ] **SIG-09**: Clauses can be switched on per lease, and each optional clause shows the landlord its enforceability verdict for that lease's own region and type before it is included. A clause the regional statute voids in that configuration cannot be printed
- [ ] **SIG-10**: A student lease is generated from its own document, with its own mandatory content, its own termination grounds and no tacit renewal, not a residential lease with a different heading
- [ ] **SIG-11**: Clause text is selected per region (flanders, wallonia, brussels) and per lease type. No clause is shared across regions unless that sharing was reviewed and recorded
- [ ] **SIG-12**: A landlord can attach an agreement they already have to any lease, new or existing, and send that for signature instead of a generated one, with the same tenant experience
- [ ] **SIG-14**: A landlord connects their own Holosign account without ever seeing, generating or pasting an API key. Rentular asks on their behalf, the landlord approves from Holosign's own email, and Rentular collects the key itself. A landlord with no Holosign account gets one by approving. The key is stored encrypted at rest, never written to a log, and never sent to any client
- [ ] **SIG-15**: A key that has stopped working surfaces as a reconnect prompt, not as a failed send. Any 401 on a landlord's key means the connection is gone, whether the landlord revoked Rentular or moved to another organization, and a fresh connection request is the only way back. A landlord regenerating their own key by hand does not break the connection and must not trigger the prompt
- [ ] **SIG-16**: A connection request is durable state, not a form submission. It can sit pending for up to seven days, and the landlord sees where theirs stands (pending, approved, declined, expired, connected) across sessions and devices. Rentular learns the outcome by polling, because Holosign sends no webhook for approvals, and decides whether a key was collected from the request's own status and key_collected rather than from the collection call's 409, which returns one code for four different causes
- [ ] **SIG-17**: The landlord is told that declining locks their address for thirty days before they are sent somewhere they can decline, because neither Rentular nor Holosign can clear that lock. A landlord who receives no approval email is told to retry the next day rather than shown an error, since Holosign does not report whether an email was sent and holds back anything over twenty five approval emails a day across the whole of Rentular
- [ ] **SIG-13**: The inventory-expert clause names one entity for both the ingoing and the outgoing inventory, says who pays, and describes a binding third-party finding accurately rather than claiming it is beyond review

### Tenant Accounts (Phase 15)

- [ ] **TEN-01**: A tenant creates their own account and is linked to the tenant record their landlord already holds, without the landlord ever seeing their password or session
- [ ] **TEN-02**: A signed-in tenant sees their own lease, documents and payments, and nothing belonging to any other tenant, lease, property or landlord
- [ ] **TEN-03**: The payment history and outstanding balance a tenant sees are computed from the same source as the landlord's arrears view and agree with it
- [ ] **TEN-04**: A tenant can pay what they owe without transcribing a structured communication by hand
- [ ] **TEN-05**: A tenant maintains their own contact details and the landlord sees the change; a tenant can change nothing belonging to the lease, the rent or the landlord
- [ ] **TEN-06**: A tenant session is never treated as a landlord session on any route in the API, including routes that predate tenant accounts
- [ ] **TEN-07**: The tenant FAQ answers in nl, fr, de and en, names the region where an answer differs by region, and does not present itself as legal advice
- [ ] **TEN-08**: "View as tenant" is read-only, audited per entry, scoped to the landlord's own current and past tenants, and renders the landlord's own data in the tenant's layout rather than minting a tenant session
- [ ] **TEN-09**: The FAQ ships with the agreed starting set of answers, each one split into what the tenant does and what the landlord does: rodents and vermin, a water leak, smoke detectors, heating and boiler service, blocked drains, mould and ventilation, small repairs versus structural ones, who insures what, and what to do when something breaks outside office hours
- [ ] **TEN-10**: FAQ answers may be written from the landlord's side and may emphasise the tenant's own duties wherever the law genuinely places them, but may never assert a duty the law does not impose. Tone leans, facts do not

### Notifications (Phase 15 addition)

- [ ] **NTF-08**: Tenants receive a recurring reminder to test their smoke detectors and replace a replaceable battery, in their own language, sent from their landlord's own SMTP, logged, and never sent twice for the same occurrence

### Smovin Import (Beta)

- [x] **IMP-01**: User can enter Smovin credentials in Rentular import settings
- [x] **IMP-02**: System scrapes properties, tenants, leases, and payment history from user's own Smovin account
- [x] **IMP-03**: Scraped data is mapped to Rentular's data model and imported
- [x] **IMP-04**: User sees import progress and results (counts, errors)
- [x] **IMP-05**: Credentials are used once for import and never persisted

### Onboarding

- [x] **ONB-01**: New user sees a guided setup wizard after first login
- [x] **ONB-02**: Wizard walks through: add property -> add tenant -> create lease -> set up payment collection
- [ ] **ONB-03**: Wizard tracks completion and can be resumed (fixed by commit 3fee190 before phase 11.1; e2e coverage added by plan 11.1-07, awaiting production verification; the v1.0 tick was proven wrong by the v1.0 audit)

### UI & Layout

- [x] **UI-01**: Dashboard has bigger logo in top-left position
- [x] **UI-02**: Landing page has properly aligned watermark/branding
- [x] **UI-03**: Dashboard is responsive and usable on mobile devices (collapsible sidebar)
- [x] **UI-04**: Landing page is refreshed with better layout and visual consistency
- [x] **UI-05**: All pages have consistent visual styling and spacing

### Infrastructure

- [x] **INF-01**: All remaining TODO stubs in API routes are implemented or explicitly removed
- [x] **INF-02**: Cost tracking endpoints are functional
- [x] **INF-03**: Rent adjustment endpoints are functional
- [x] **INF-04**: Communication logging endpoints are functional
- [x] **INF-05**: Database indexes exist for common query patterns (payments by lease+status, properties by owner)

### Leases

- [x] **LSE-01**: System supports both residential and commercial lease types
- [x] **LSE-02**: Basic auto-generated maintenance reminders based on property/lease type

### Internationalization

- [x] **I18N-01**: All new UI screens and features are translated in EN, NL, FR, DE
- [ ] **I18N-02**: Notification templates support all four languages

### PSD2 Bank Connection (Phase 9)

- [ ] **BANK-INFRA**: Vitest fixtures (Ponto sandbox JSON) + MSW dev-dep installed; per-task verification map populated
- [ ] **BANK-SCHEMA**: Drizzle migration adds encrypted-token + provider-metadata + country columns to bank_connections and creates bank_statements audit table with UNIQUE(connectionId, externalTransactionId), match_status enum, and PII-encryption triplets
- [ ] **BANK-PROVIDER**: PontoConnectProvider class implements BankAccountDataProvider; factory dispatches via BANK_DATA_PROVIDER env; GoCardless BAD remains as dormant reference
- [ ] **BANK-OAUTH**: signOAuthState / verifyOAuthState helpers using jose HS256 + AUTH_SECRET + 10-min TTL; HTTPS-only redirect URI registered with Ponto in production
- [ ] **BANK-ROUTES**: 8 Hono endpoints under /api/v1/bank-connections (POST /, GET /, GET /:id, GET /callback, GET /institutions, POST /:id/renew, DELETE /:id, POST /:id/sync) with auth + CSRF + zod validation + ownership scoping + token-column sanitization on responses
- [ ] **BANK-UI-LIST**: /dashboard/bank-connections list page with shadcn Card+Table responsive layout, empty state including €4/account/month Ibanity disclosure + ToS link + Connect CTA
- [ ] **BANK-UI-DETAIL**: /dashboard/bank-connections/[id] detail page with status badge, last synced, consent expiry countdown, Sync now / Renew consent / Revoke (AlertDialog confirmation) actions
- [ ] **BANK-UI-CALLBACK**: /dashboard/bank-connections/callback handles all error codes (access_denied, expired_state, missing_params, no_accounts, unknown) and ?connected=1 success
- [ ] **BANK-UI-NAV**: Sidebar entry between Payments and Mandates with Banknote icon; owner-only visibility via NAV_VISIBILITY
- [ ] **BANK-WORKER**: paymentCheckWorker Phase B delegates to syncBankConnection service; first-sync backfill window 90 days; Phase C consent-expiry warnings unchanged
- [ ] **BANK-MATCHER**: bankStatementImporter inserts encrypted rows BEFORE matcher; matcher results update bank_statements.matchedPaymentId + matchStatus + matchedAt
- [ ] **BANK-EMAIL**: Renewal warning emails (7-day and 1-day thresholds) use locale-aware templates from bankConnections.email.renewalWarning namespace in EN/NL/FR/DE
- [ ] **BANK-I18N**: Full bankConnections.* namespace coverage in all 4 locales with zero missing keys (enforced by extended i18n-completeness vitest)
- [ ] **BANK-TOS**: Terms of Service includes Bank Account Connections clause disclosing separate Ibanity agreement; Privacy Policy lists Ibanity SA/NV as third-party processor with purpose, lawful basis, retention, data categories
- [ ] **BANK-RETENTION**: BullMQ weekly cron (Sunday 03:00) hard-deletes bank_statements older than BANK_STATEMENTS_RETENTION_DAYS (default 2555 = 7 years per Belgian tax law)

### Billing and plan limits (Phase 12)

- [ ] **BILL-01**: One Onbeperkt Stripe plan (EUR 19/month excl. VAT), subscribe through Checkout, manage and cancel through the portal; Starter/Standard/Professional removed
- [ ] **BILL-02**: Free hosted accounts are limited to 3 active properties; the 4th create returns a clear message with an upgrade link; nothing is deleted or hidden
- [ ] **BILL-03**: SMS only on Onbeperkt and exempt accounts, fair-use 50 SMS per calendar month, clear message at the limit, fallback to WhatsApp then email; free accounts see SMS disabled
- [ ] **BILL-04**: Bank tracking billed by Rentular at 5 euro per monitored account per month excl. VAT as a Stripe subscription item whose quantity follows the active monitored accounts
- [ ] **BILL-05**: terms.bankConnectionsClause and bankConnections.pricingDisclosure rewritten in EN/NL/FR/DE with owner-approved wording
- [ ] **BILL-06**: With billing not configured (no key or price ids) no limit or charge applies

## v2 Requirements

Deferred to future release. Tracked but not in current roadmap.

### Contracts

- **CTR-01**: Landlord can generate lease contract suggestions/templates
- **CTR-02**: Integration with Holosign.co for automated signing (pending their API launch)

### Import

- **IMP-06**: CSV/Excel bulk import for properties, tenants, and leases
- **IMP-07**: Google address book integration for contact import

### Mobile

- **MOB-01**: Native Android app for property management on the go

### Maintenance

- **MNT-01**: Full maintenance request tracking with cost and scheduling
- **MNT-02**: Tenant-facing maintenance request submission

### Reports

- **RPT-01**: Property P&L reports
- **RPT-02**: Tax-ready export for Belgian tax declaration

### Compliance

- **CMP-01**: Enforced legal compliance checks (deposit rules, indexation limits)

## Out of Scope

Explicitly excluded. Documented to prevent scope creep.

| Feature | Reason |
|---------|--------|
| PDF lease contract generation | Track only for now; contracts handled externally |
| Real-time chat / messaging | Not core to property management |
| Enforced legal compliance | Informational only; avoid legal liability |
| Card payments for rent (Stripe) | GoCardless SEPA only for rent collection; Stripe for subscriptions |
| Tailwind CSS v4 migration | Major breaking changes, no launch benefit |
| Native mobile app | Responsive web first; native later |
| Manual statement upload (CAMT.053 / CODA / CSV / MT940) | Deferred from Phase 9 in favor of full Ponto integration; revisit only if Ponto onboarding friction is high |
| Multi-account picker on Ponto callback | v1 takes accounts[0]; multi-account picker is a v1.5 enhancement |
| Rentular-as-AISP (own PSD2 license) | NBB + eIDAS QWAC multi-month regulatory project; far out of v1 scope |
| Ponto Partner-Paying model | Customer-Paying chosen to keep Rentular's variable cost at €0 |

## Traceability

Which phases cover which requirements. Updated during roadmap creation.

| Requirement | Phase | Status |
|-------------|-------|--------|
| SEC-01 | Phase 1: Security & Infrastructure Foundation | Complete |
| SEC-02 | Phase 1: Security & Infrastructure Foundation | Complete |
| INF-01 | Phase 1: Security & Infrastructure Foundation | Complete |
| INF-02 | Phase 1: Security & Infrastructure Foundation | Complete |
| INF-03 | Phase 1: Security & Infrastructure Foundation | Complete |
| INF-04 | Phase 1: Security & Infrastructure Foundation | Complete |
| INF-05 | Phase 1: Security & Infrastructure Foundation | Complete |
| LSE-01 | Phase 1: Security & Infrastructure Foundation | Complete |
| LSE-02 | Phase 1: Security & Infrastructure Foundation | Complete |
| PAY-01 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-02 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-03 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-04 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-05 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-06 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-07 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-08 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-09 | Phase 2: Payment Processing & Webhooks | Complete |
| PAY-10 | Phase 2: Payment Processing & Webhooks | Complete |
| IDX-01 | Phase 3: Rent Indexation | Complete |
| IDX-02 | Phase 3: Rent Indexation | Complete |
| IDX-03 | Phase 3: Rent Indexation | Complete |
| IDX-04 | Phase 3: Rent Indexation | Complete |
| IDX-05 | Phase 3: Rent Indexation | Complete |
| IDX-06 | Phase 3: Rent Indexation | Complete |
| IDX-07 | Phase 3: Rent Indexation | Complete |
| IDX-08 | Phase 3: Rent Indexation | Complete |
| NTF-01 | Phase 4: Notifications & Payment Follow-Up | Complete |
| NTF-02 | Phase 4: Notifications & Payment Follow-Up | Complete |
| NTF-03 | Phase 4: Notifications & Payment Follow-Up | Complete |
| NTF-04 | Phase 4: Notifications & Payment Follow-Up | Complete |
| NTF-05 | Phase 4: Notifications & Payment Follow-Up | Complete |
| NTF-06 | Phase 4: Notifications & Payment Follow-Up | Complete |
| NTF-07 | Phase 4: Notifications & Payment Follow-Up | Complete |
| I18N-02 | Phase 4: Notifications & Payment Follow-Up | Pending |
| PM-01 | Phase 5: Property Manager Roles | Complete |
| PM-02 | Phase 5: Property Manager Roles | Complete |
| PM-03 | Phase 5: Property Manager Roles | Complete |
| PM-04 | Phase 5: Property Manager Roles | Complete |
| PM-05 | Phase 5: Property Manager Roles | Complete |
| PM-06 | Phase 5: Property Manager Roles | Complete |
| IMP-01 | Phase 6: Smovin Import (Beta) | Complete |
| IMP-02 | Phase 6: Smovin Import (Beta) | Complete |
| IMP-03 | Phase 6: Smovin Import (Beta) | Complete |
| IMP-04 | Phase 6: Smovin Import (Beta) | Complete |
| IMP-05 | Phase 6: Smovin Import (Beta) | Complete |
| UI-01 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| UI-02 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| UI-03 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| UI-04 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| UI-05 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| ONB-01 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| ONB-02 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| ONB-03 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| I18N-01 | Phase 7: UI Polish, Onboarding & Launch Readiness | Complete |
| BANK-INFRA | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-SCHEMA | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-PROVIDER | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-OAUTH | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-ROUTES | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-UI-LIST | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-UI-DETAIL | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-UI-CALLBACK | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-UI-NAV | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-WORKER | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-MATCHER | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-EMAIL | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-I18N | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-TOS | Phase 9: PSD2 Bank Connection Flow | Pending |
| BANK-RETENTION | Phase 9: PSD2 Bank Connection Flow | Pending |
| API-01 | Phase 11: MCP Server & External API Access | Complete |
| API-02 | Phase 11: MCP Server & External API Access | Complete |
| API-03 | Phase 11: MCP Server & External API Access | Complete |
| MCP-01 | Phase 11: MCP Server & External API Access | Complete |
| MCP-02 | Phase 11: MCP Server & External API Access | Complete |
| MCP-03 | Phase 11: MCP Server & External API Access | Complete |
| BILL-01 | Phase 12: Billing and plan limits aligned with the public pricing | Pending |
| BILL-02 | Phase 12: Billing and plan limits aligned with the public pricing | Pending |
| BILL-03 | Phase 12: Billing and plan limits aligned with the public pricing | Pending |
| BILL-04 | Phase 12: Billing and plan limits aligned with the public pricing | Pending |
| BILL-05 | Phase 12: Billing and plan limits aligned with the public pricing | Pending |
| BILL-06 | Phase 12: Billing and plan limits aligned with the public pricing | Pending |

**Phase 11 requirement family (MCP & API access):**
- **API-01** , Personal Access Tokens: an `api_tokens` store (hashed token, userId, scopes, expiry, lastUsedAt) with mint/revoke.
- **API-02** , `authMiddleware` accepts `Authorization: Bearer rtl_…` resolving to the same userId + per-property role checks as the session cookie; rejects expired/revoked.
- **API-03** , token management UI in Settings (create, name, scope read/write, revoke, show once).
- **MCP-01** , standalone MCP server (`@modelcontextprotocol/sdk`) authenticating with a PAT, stdio transport.
- **MCP-02** , scoped read tools (properties, leases, tenants, payment overview, ledger, indexation status).
- **MCP-03** , guarded write tools (mark paid, send reminder, record ledger payment, apply indexation) requiring manager+, logged.

**Coverage:**
- v1 requirements: 70 total (55 v1 launch features + 15 Phase 9 BANK-* additions)
- Mapped to phases: 70
- Unmapped: 0

---
*Requirements defined: 2026-03-22*
*Last updated: 2026-12-23. SIG-14 rewritten and SIG-15 to SIG-17 added after Holosign published
account requests, which removed the pasted API key SIG-14 was built around. SIG-04's claim that the
API accepts out-of-range coordinates silently was corrected: it was never true of the pinned spec.
See 14-PROVIDER-FACTS.md.*
