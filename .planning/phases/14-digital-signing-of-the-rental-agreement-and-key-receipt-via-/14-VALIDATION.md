---
phase: 14
slug: digital-signing-of-the-rental-agreement-and-key-receipt-via
status: draft
nyquist_compliant: false
wave_0_complete: false
created: 2026-12-26
---

# Phase 14 Validation Strategy

> Per-phase validation contract for feedback sampling during execution.
> Derived from the Validation Architecture section of `14-RESEARCH.md`.

---

## Test Infrastructure

| Property | Value |
|----------|-------|
| **Framework** | vitest 4.1.2 (`apps/api`), plus the bespoke Playwright runner in `e2e/` driven by `tsx src/run.ts` |
| **Config file** | `apps/api/vitest.config.ts` (globals, node environment, `src/**/__tests__/**/*.test.ts`, 10s timeout) |
| **Quick run command** | `pnpm --filter @rentular/api exec vitest run src/<path>/__tests__/<file>.test.ts` |
| **Full suite command** | `pnpm --filter @rentular/api test` |
| **Browser suite** | `pnpm --filter @rentular/e2e test` (needs a running stack; `e2e/run-local.sh`, `run-compose.sh`) |
| **Type gate** | `pnpm --filter @rentular/api lint` (which is `tsc --noEmit`) |
| **Estimated runtime** | ~90 seconds for the full API suite at its current 1922 tests, under 30 seconds per touched file |

---

## Sampling Rate

- **After every task commit:** Run the touched file's own test, `pnpm --filter @rentular/api exec vitest run <file>`
- **After every plan wave:** Run `pnpm --filter @rentular/api test` plus `pnpm --filter @rentular/api lint`
- **Before `/bm:verify-work`:** Full API suite green, e2e suite green against a running stack, and the operator's production smoke for the blob round trip
- **Max feedback latency:** 30 seconds per task, 120 seconds per wave

---

## Per-Requirement Verification Map

Task ids are assigned when the plans are written. This map is the contract each
plan's tasks must satisfy; the planner fills the Task ID and Plan columns.

| Requirement | Behaviour | Test Type | Automated Command | File Exists | Status | Plan / Task |
|---|---|---|---|---|---|---|
| SIG-03 | Each region's mandatory particulars appear in the rendered text, for every language and type | unit | `vitest run src/services/__tests__/leaseText.test.ts` | W0 | pending | 14-08 / T1, T2, T3 |
| SIG-03 | Belgian dates and amounts, and a non-Latin-1 name surviving into extracted text | unit | `vitest run src/lib/__tests__/leasePdf.test.ts` | W0 | pending | 14-08 / T3 |
| SIG-04 | Holosign fields derive from the anchors of the pass that produced the bytes; a points value fails | unit | `vitest run src/lib/__tests__/holosignAnchors.test.ts` | W0 | pending | 14-03 / T2 |
| SIG-05 | A completed document with no webhook is finished by one reconciliation run | unit | `vitest run src/jobs/__tests__/holosignReconcile.test.ts` | W0 | pending | 14-13 / T1 |
| SIG-05 | Stored bytes start with `%PDF-` and the stored length matches | unit | same file | W0 | pending | 14-13 / T1 |
| SIG-01, SIG-15 | A row left in `sending` whose provider document is still `draft` returns to a resendable draft; a second open document of the same kind on one lease is refused | unit | `vitest run src/services/__tests__/holosignSend.test.ts src/jobs/__tests__/holosignReconcile.test.ts` | W0 | pending | 14-11 / T2, 14-13 / T1 |
| SIG-03 | Domicile, both given names, the meter arrangement and the Brussels charges list are asked for and printed | unit | `vitest run src/services/__tests__/leaseParticulars.test.ts src/services/__tests__/leaseText.test.ts` | W0 | pending | 14-04 / T1, 14-08 / T1, T2, T3 |
| SIG-06 | A forged, altered or stale signature changes nothing and is recorded as rejected | unit | `vitest run src/routes/__tests__/holosignWebhook.test.ts` | W0 | pending | 14-13 / T2 |
| SIG-06 | A redelivered envelope is acknowledged once | unit | same file | W0 | pending | 14-13 / T2 |
| SIG-07 | Each error code maps to its own message, branching on `code` not on text | unit | `vitest run src/lib/__tests__/holosignErrors.test.ts` | W0 | pending | 14-02 / T2 |
| SIG-08 | No locale string and no document footer contains qualified, gekwalificeerd, qualifiee or qualifiziert | unit | `vitest run src/__tests__/i18n-completeness.test.ts` | exists, extend | pending | 14-05 / T2 |
| SIG-09 | Every clause off, then every permitted clause on, renders exactly the expected set; a void clause never appears | unit | `vitest run src/services/__tests__/leaseClauses.test.ts` | W0 | pending | 14-04 / T2, T3 |
| SIG-10 | The student document differs structurally per region and carries no separate charges provision in Flanders | unit | `vitest run src/services/__tests__/studentLeaseText.test.ts` | W0 | pending | 14-09 / T1 |
| SIG-11 | No clause text string is reused across two regions unless the catalogue records the sharing | unit | same file as SIG-09 | W0 | pending | 14-04 / T3 |
| SIG-12 | An oversize upload is refused, a non-PDF is refused, an encrypted PDF is named, a 3 page upload yields a 4 page document with anchors on page 4 | unit | `vitest run src/routes/__tests__/leaseDocumentUpload.test.ts` | W0 | pending | 14-15 / T2 |
| SIG-13 | The inventory clause names one entity for both inventories and never claims the finding is beyond review | unit | same file as SIG-09 | W0 | pending | 14-04 / T2, T3 |
| SIG-14 | The key never appears in any API response or log line | unit | `vitest run src/lib/__tests__/holosignConnections.test.ts` | W0 | pending | 14-06 / T1, T2 |
| SIG-15 | A 401 on any call sets reconnect-required and never surfaces as a send failure | unit | same file | W0 | pending | 14-06 / T1, T2 |
| SIG-16 | The collector reads the request's own status and key_collected and never branches on the 409 | unit | `vitest run src/jobs/__tests__/holosignConnectPoll.test.ts` | W0 | pending | 14-12 / T1 |
| SIG-16 | A pending request survives a restart and is visible on a fresh session | e2e | `pnpm --filter @rentular/e2e test` | W0 | pending | 14-19 / T2 |
| SIG-17 | The decline lock is named before any control that can decline | e2e | same | W0 | pending | 14-19 / T2 |
| SIG-01, SIG-02 | A lease and a key receipt each reach completed and are served from Rentular storage | e2e | same | W0 | pending | 14-19 / T2 |
| DDL | The hand-written SQL and the Drizzle schema agree | unit | `vitest run src/__tests__/holosignDdl.test.ts` | W0 | pending | 14-01 / T2 |
| Idempotency | The `Idempotency-Key` header value is the intended string, not `[object Object]` | unit | `vitest run src/lib/__tests__/holosign.test.ts` | W0 | pending | 14-02 / T1 |

*Status: pending, green, red, flaky*

---

## Wave 0 Requirements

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
- [ ] A fixture directory with a small valid PDF, an encrypted PDF and a non-PDF file

No framework install is needed: vitest, Playwright and `pdftotext` are all present.

---

## Manual-Only Verifications

| Behavior | Requirement | Why Manual | Test Instructions |
|---|---|---|---|
| The approval email actually arrives | SIG-14, SIG-17 | Holosign has no sandbox. The only way to exercise the account-request flow is to send a real approval email to a real address | The owner posts one account request against their own address on production and records whether the email arrived and how long it took |
| A real tenant signs from a real email link | SIG-01, SIG-02 | The tenant leg happens entirely inside Holosign's own pages, which we do not control and cannot drive from Playwright | The owner signs as both parties on one real lease and confirms the completed PDF is served from Rentular |
| `max_allowed_packet` clears the hex-expanded blob | storage decision | A production MariaDB setting on a shared box, not something a test can assert | The operator reads the value on m1 and compares it against roughly 8.1 MB before the DDL is applied |
| The clause wording is legally correct | SIG-09, SIG-11, SIG-13 | Code review does not make Belgian lease wording correct. The owner approves per language and per region | The owner reads the rendered clause text in each of the four languages for each region before any real tenant sees it |

---

## Validation Sign-Off

- [ ] All tasks have an automated verify or a Wave 0 dependency
- [ ] Sampling continuity: no 3 consecutive tasks without an automated verify
- [ ] Wave 0 covers all missing references
- [ ] No watch-mode flags
- [ ] Feedback latency under 30 seconds per task
- [ ] `nyquist_compliant: true` set in frontmatter

**Approval:** pending
