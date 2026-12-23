---
phase: 12-billing-and-plan-limits-aligned-with-the-public-pricing
plan: 02
subsystem: web-copy
tags: [i18n, legal, pricing, bank-tracking, BILL-05]
status: code_complete_awaiting_owner_approval
requires:
  - nothing (wave 1, no dependencies)
provides:
  - "terms.bankConnectionsClause, bankConnections.pricingDisclosure and bankConnections.tosNotice naming the Rentular 5 euro bank tracking charge in EN, NL, FR and DE"
  - "marketing.pricingBankNote (new key) with the locked NL footnote text"
  - "marketing.pricingSmsNote naming the 50 SMS per month limit"
  - "a translated bankConnections namespace in NL, FR and DE (4 values left identical to EN per locale)"
  - "BILL-05 regression tests in apps/api/src/__tests__/i18n-completeness.test.ts"
affects:
  - "apps/web/app/terms/page.tsx (renders bankConnectionsClause)"
  - "apps/web/app/(dashboard)/bank-connections/page.tsx and connect/page.tsx (render pricingDisclosure and tosNotice)"
  - "apps/web/app/(marketing)/page.tsx (renders both bank footnotes and the SMS footnote)"
tech-stack:
  added: []
  patterns: ["next-intl message catalogs per locale", "vitest JSON copy assertions"]
key-files:
  created:
    - .planning/phases/12-billing-and-plan-limits-aligned-with-the-public-pricing/12-02-SUMMARY.md
  modified:
    - apps/web/messages/en/common.json
    - apps/web/messages/nl/common.json
    - apps/web/messages/fr/common.json
    - apps/web/messages/de/common.json
    - apps/web/app/(marketing)/page.tsx
    - apps/api/src/__tests__/i18n-completeness.test.ts
decisions:
  - "D-07/D-09/D-12/D-21 wording applied verbatim from the plan; the NL footnote matches the locked text byte for byte"
  - "marketing.pricingBankNote had to be created, not edited: the key was deleted on 2026-11-10 by 738f7bb"
  - "The SMS footnote marker moved from (*) to (**) so (*) can carry the bank tracking note; pricingUnlimitedFeature3 follows in all four locales"
  - "NL detail.iban became Rekeningnummer and DE eb.appId became Anwendungs-ID to keep the untranslated count at 4 per locale"
metrics:
  tasks_completed: 2
  tasks_total: 3
  duration: ~25min
  completed: 2026-12-23
---

# Phase 12 Plan 02: Bank Tracking and Pricing Copy Summary

Rewrote the bank tracking price copy so the terms clause, the Bank Connections notice and the public pricing footnote all say Rentular charges 5 euro per monitored account per month excl. VAT, translated the bankConnections namespace into NL, FR and DE, and pinned the lot with seven BILL-05 regression tests.

**Base commit:** started from `f2ab6b5` ("docs(14): poll the Holosign spec hourly instead of every two hours"). The worktree was spawned at `a803941` (phase 11.2 tracking), which is an ancestor of the expected base, so the startup check reset the branch forward to `f2ab6b5` before any work.

## Owner approval: STILL OUTSTANDING

Task 3 is the `checkpoint:human-verify` for D-13. The code is written and committed; nothing has been deployed. The exact final wording is quoted below so it can be approved by reading this file alone. Reply "approved", or list the string changes you want per key and locale.

### terms.bankConnectionsClause (formal register, /terms)

**EN:** If you choose to connect a bank account to Rentular, you do so by entering a separate service agreement with Ibanity SA/NV, the licensed Account Information Service Provider under PSD2. Rentular facilitates this connection but is not party to that agreement. Rentular charges a bank tracking fee of 5 euro per monitored account per month, excl. VAT, through your Rentular subscription. You may revoke the connection at any time from the Rentular dashboard. We retain bank statement records for 7 years to comply with Belgian tax law.

**NL:** Als u ervoor kiest een bankrekening aan Rentular te koppelen, doet u dit door een afzonderlijke serviceovereenkomst aan te gaan met Ibanity SA/NV, de onder PSD2 vergunde aanbieder van rekeninginformatiediensten. Rentular faciliteert deze koppeling maar is geen partij bij die overeenkomst. Rentular rekent voor bankopvolging 5 euro per opgevolgde rekening per maand aan, excl. btw, via uw Rentular-abonnement. U kunt de koppeling op elk moment intrekken via het Rentular-dashboard. Wij bewaren bankafschriftgegevens gedurende 7 jaar om te voldoen aan de Belgische belastingwetgeving.

**FR:** Si vous choisissez de connecter un compte bancaire à Rentular, vous le faites en concluant un contrat de service distinct avec Ibanity SA/NV, le prestataire de services d'information sur les comptes agréé au titre de la DSP2. Rentular facilite cette connexion mais n'est pas partie à ce contrat. Rentular facture le suivi bancaire 5 euros par compte suivi et par mois, hors TVA, via votre abonnement Rentular. Vous pouvez révoquer la connexion à tout moment depuis le tableau de bord Rentular. Nous conservons les relevés bancaires pendant 7 ans afin de respecter la législation fiscale belge.

**DE:** Wenn Sie ein Bankkonto mit Rentular verbinden möchten, schließen Sie dazu einen separaten Dienstleistungsvertrag mit Ibanity SA/NV ab, dem unter PSD2 zugelassenen Kontoinformationsdienstleister. Rentular ermöglicht diese Verbindung, ist jedoch nicht Vertragspartei. Rentular berechnet für den Bankabgleich 5 Euro pro überwachtem Konto und Monat, zzgl. MwSt., über Ihr Rentular-Abonnement. Sie können die Verbindung jederzeit über das Rentular-Dashboard widerrufen. Wir bewahren Bankauszugsdaten 7 Jahre lang auf, um die belgischen Steuervorschriften einzuhalten.

Only the third sentence changed. The PSD2 sentences (separate agreement with Ibanity SA/NV, Rentular not a party, revocable at any time, 7-year retention) are untouched in all four locales.

### bankConnections.pricingDisclosure (dashboard register)

**EN:** Automatic bank tracking costs 5 euro per monitored bank account per month, excl. VAT. Rentular adds it to your Rentular subscription and stops charging as soon as you disconnect the account.

**NL:** Automatische bankopvolging kost 5 euro per opgevolgd rekeningnummer per maand, excl. btw. Rentular rekent dit aan via je Rentular-abonnement en stopt zodra je de rekening loskoppelt.

**FR:** Le suivi bancaire automatique coûte 5 euros par compte suivi et par mois, hors TVA. Rentular l'ajoute à votre abonnement Rentular et arrête de le facturer dès que vous déconnectez le compte.

**DE:** Der automatische Bankabgleich kostet 5 Euro pro überwachtem Konto und Monat, zzgl. MwSt. Rentular rechnet dies über Ihr Rentular-Abonnement ab und beendet die Abrechnung, sobald Sie das Konto trennen.

### bankConnections.tosNotice (dashboard register)

**EN:** By connecting a bank, you agree to a separate service agreement with Ibanity SA/NV. Rentular is not party to that agreement. (unchanged)

**NL:** Door een bank te koppelen ga je een afzonderlijke serviceovereenkomst aan met Ibanity SA/NV. Rentular is geen partij bij die overeenkomst.

**FR:** En connectant une banque, vous concluez un contrat de service distinct avec Ibanity SA/NV. Rentular n'est pas partie à ce contrat.

**DE:** Mit der Verbindung einer Bank schließen Sie einen separaten Dienstleistungsvertrag mit Ibanity SA/NV ab. Rentular ist nicht Vertragspartei.

### marketing.pricingBankNote (public pricing footnote, new key)

**EN:** (*) Automatic bank tracking is a paid extra: 5 euro per monitored bank account per month, excl. VAT.

**NL:** (*) Automatische bankopvolging is een betalende extra: 5 euro per opgevolgd rekeningnummer per maand, excl. btw.

**FR:** (*) Le suivi bancaire automatique est une option payante : 5 euros par compte suivi et par mois, hors TVA.

**DE:** (*) Der automatische Bankabgleich ist ein kostenpflichtiges Extra: 5 Euro pro überwachtem Konto und Monat, zzgl. MwSt.

The NL value matches the locked D-09 text byte for byte (verified by `grep -c`, one hit).

### marketing.pricingSmsNote (public pricing footnote)

**EN:** (**) Up to 50 SMS per month.

**NL:** (**) Tot 50 sms per maand.

**FR:** (**) Jusqu'à 50 SMS par mois.

**DE:** (**) Bis zu 50 SMS pro Monat.

### Two points for the owner to rule on

1. **The free Enable Banking note sits next to the new paid note.** `marketing.pricingBankFreeNote` still says, in NL, "Op het gratis plan koppel je je bank zonder kosten met je eigen Enable Banking-app." The new `(*)` note says automatic bank tracking is a paid extra at 5 euro. Read together on the pricing page they look contradictory unless the reader knows that free means "your own Enable Banking app" and paid means Ponto. The locked NL footnote text does not allow a "via Ponto" qualifier, so the two notes ship side by side, paid note first. If you want them reconciled, say how and both are one-line edits.
2. **The `(*)` marker has no referent in the plan table.** Bank tracking is not a feature row, so `(*)` only appears in the footnote. `(**)` is attached to the SMS row in both plan cards. Options: leave it, or append `(*)` to the "All features" row.

## What Was Built

### Task 1: copy rewritten and the namespace translated (commit `69ab704`)

- Replaced the third sentence of `terms.bankConnectionsClause` in all four locales. The old sentence said Ibanity bills the landlord directly, up to EUR 4 per linked account per month.
- Replaced `bankConnections.pricingDisclosure` in all four locales (it was the same English string in nl, fr and de).
- Translated `bankConnections.tosNotice` into NL, FR and DE; EN unchanged.
- Added `marketing.pricingBankNote` in all four locales, inserted immediately before `pricingSmsNote` so the key order stays aligned across locales.
- Rewrote `marketing.pricingSmsNote` to name the 50 per month limit and moved its marker to `(**)`; `pricingUnlimitedFeature3` now carries `(**)` in all four locales.
- Translated the rest of the `bankConnections` namespace in NL, FR and DE: 68 untranslated values in NL and 67 each in FR and DE came down to exactly 4 per locale (`statusLabel`, `detail.iban`, `email.renewalWarning.ctaUrl`, `choose.pontoTitle`, `eb.appId` in the per-locale combinations where the value is genuinely the same word, a brand name or a URL template).
- Dashboard register kept: NL "je", DE "Sie". Terms page register kept: NL "u", DE "Sie".

### Task 2: BILL-05 regression tests (commit `1af97b8`)

Appended `describe("i18n copy for billing and bank tracking (BILL-05)")` with seven tests to `apps/api/src/__tests__/i18n-completeness.test.ts`:

1. the terms clause, the notice and the footnote contain "5" and the locale VAT phrase (`EXCL_VAT` map: en `excl. VAT`, nl `excl. btw`, fr `hors TVA`, de `zzgl. MwSt.`)
2. none of the three carries the old billing wording (`receives no portion`, `up to EUR 4`, and the FR/NL/DE variants)
3. the four locale values of each of the three keys are pairwise different
4. `pricingDisclosure` and `tosNotice` differ from the EN value in nl, fr and de
5. `pricingSmsNote` names 50 in every locale
6. no en dash or em dash anywhere under `terms.bankConnectionsClause`, `bankConnections.*` or `marketing.pricing*`, in any locale
7. at most 4 `bankConnections.*` values per locale are still identical to EN

The dash and euro characters in the test file are written as `\u` escapes, so the test file itself is pure ASCII (verified with `grep -P '[\x80-\xFF]'`, no hits).

### Task 3: owner approval

Not done. See the section above. Nothing is deployed.

## Verification Results (observed, not assumed)

| Check | Command | Observed |
|-------|---------|----------|
| i18n suite green | `./node_modules/.bin/vitest run src/__tests__/i18n-completeness.test.ts` in `apps/api` | `Test Files 1 passed (1)`, `Tests 14 passed (14)` (7 pre-existing + 7 new) |
| Old wording gone from the catalogs | `grep -n "receives no portion\|up to EUR4\|tot EUR4\|..." apps/web/messages/*/common.json` | exit 1, no matches |
| NL footnote exact | `grep -c "5 euro per opgevolgd rekeningnummer per maand, excl. btw"` on nl/common.json | 1 |
| Key parity across locales | flattened key sets compared to EN | identical in nl, fr and de |
| Untranslated bankConnections values | script count | nl 4, fr 4, de 4 |
| Dash scan of the touched namespaces | script over all four catalogs | 0 violations |
| Test catches a regression | reverted nl `pricingDisclosure` to the EN string | 4 tests failed, including "has the bank connection notices translated in nl, fr and de"; restored, green again |
| Test catches the old billing sentence | reverted en `pricingDisclosure` to the EUR 4 wording | 2 tests failed, including "no longer says the provider bills up to 4 euro directly"; restored, green again |
| API typecheck | `tsc --noEmit -p tsconfig.json` in `apps/api` | no output, exit 0 |
| Web typecheck | `tsc --noEmit -p tsconfig.json` in `apps/web` | no output, exit 0 |

Not verified: the rendered pages. No browser or dev server was run from this worktree. Per project memory, UAT happens in production, which is after the owner approves.

## Deviations from Plan

### Auto-fixed Issues

**1. [Rule 3 - Blocking] `marketing.pricingBankNote` did not exist, so it was created rather than edited**
- **Found during:** Task 1
- **Issue:** The plan and 12-RESEARCH.md both describe editing an existing `marketing.pricingBankNote`. At the base commit the key is absent from all four catalogs. `git log -S` shows it was deleted on 2026-11-10 by `738f7bb` ("feat(marketing): bank tracking is no longer a paid extra, it is free with your own Enable Banking app"), which replaced it with `pricingBankFreeNote`. The planned edit was therefore impossible, and the BILL-05 must-have (a public footnote with the locked NL text) could not be met without the key.
- **Fix:** Added the key in all four locales at the same position (right before `pricingSmsNote`) so the key sets stay identical and the existing parity tests stay green.
- **Cost if wrong:** If the owner meant to keep bank tracking free, the whole footnote is wrong and gets deleted again, a one-line revert per locale plus the test block.
- **Files modified:** all four `common.json`
- **Commit:** `69ab704`

**2. [Rule 2 - Missing] Rendered the new footnote and realigned the footnote markers**
- **Found during:** Task 1
- **Issue:** `apps/web/app/(marketing)/page.tsx` is not in the plan's `files_modified`, but a footnote that exists only in JSON is not a public pricing footnote, and the must-have is about what the page says. Separately, the SMS footnote already owned `(*)`, so shipping a second `(*)` note would have produced two different footnotes with the same marker.
- **Fix:** One line added to the marketing page (`<p>{t("pricingBankNote")}</p>`, placed above the free Enable Banking note), and the SMS footnote plus `pricingUnlimitedFeature3` moved to `(**)` in all four locales.
- **Cost if wrong:** A cosmetic ordering or marker change on the pricing page, reverted in one commit.
- **Files modified:** `apps/web/app/(marketing)/page.tsx`, all four `common.json`
- **Commit:** `69ab704`

**3. [Rule 2 - Missing] NL `detail.iban` and DE `eb.appId` changed beyond a literal translation**
- **Found during:** Task 1
- **Issue:** With literal translations, five `bankConnections` values per locale stay identical to EN (`IBAN`, `Status`, `Application ID`, `Ponto`, the CTA URL template), which breaks the plan's cap of 4.
- **Fix:** NL `detail.iban` is now "Rekeningnummer" (standard Belgian Dutch, and the same word the locked NL footnote uses) and DE `eb.appId` is "Anwendungs-ID", which also agrees with the existing DE help text ("Sie finden sie im Control Panel..."). FR keeps "IBAN" and "Application ID" because FR differs on `statusLabel` ("Statut").
- **Cost if wrong:** Two UI labels read slightly differently from the Enable Banking Control Panel; a one-word edit each.
- **Files modified:** `apps/web/messages/nl/common.json`, `apps/web/messages/de/common.json`
- **Commit:** `69ab704`

**4. [Rule 2 - CLAUDE.md] Removed two pre-existing em dashes from the test file titles**
- **Found during:** Task 2
- **Issue:** The two existing `describe` titles in `i18n-completeness.test.ts` contained em dashes, which the project forbids in any output including code. The file was being edited anyway and the new block adds a dash guard, so leaving them would have been self-contradictory.
- **Fix:** Titles now read "i18n completeness: communications keys (I18N-02)" and "i18n completeness: bankConnections keys (BANK-I18N)". No assertion changed.
- **Cost if wrong:** Nothing beyond two renamed test titles; anyone filtering tests by that exact name would need the new string.
- **Files modified:** `apps/api/src/__tests__/i18n-completeness.test.ts`
- **Commit:** `1af97b8`

## Assumption Drift (advisory)

**1. Bank tracking is not uniformly a paid extra any more**
- **Found during:** Task 1
- **Planned:** The plan and 12-CONTEXT.md D-07 treat bank tracking as one thing, a paid extra at 5 euro per monitored account per month.
- **Actual:** The product has two bank paths. Enable Banking with the landlord's own app is free (`bankConnections.choose.ebLine1`, `marketing.pricingBankFreeNote`), Ponto is the managed path and the one phase 12 bills. The new copy, written as instructed, says "automatic bank tracking is a paid extra" without naming Ponto, so on the pricing page it sits right next to a note saying bank connections are free on the free plan.
- **Why:** `738f7bb` (2026-11-10) introduced the free Enable Banking route after the phase 12 research was written.
- **Cost if wrong:** A landlord on the free plan reads the footnote and thinks they must pay 5 euro to connect a bank. That is a pricing-page clarity problem, not a billing bug; the code gate in plan 08 only bills the Ponto route.

**2. The planned line numbers and "current strings" no longer matched the files**
- **Found during:** Task 1
- **Planned:** The plan quotes `terms.bankConnectionsClause` at line 895, `pricingDisclosure`/`tosNotice` at 1124-1125 and the pricing footnotes at 1012-1013, and says NL `pricingSmsNote` is "(**) Binnen redelijke limieten."
- **Actual:** The clause is at line 979, the notices at 1239-1240, the footnotes at 1095-1096, and NL `pricingSmsNote` was "(*) Binnen redelijke limieten." with a single marker. All edits were made by key path, not by line, so nothing was mis-targeted.
- **Why:** The catalogs grew by roughly 120 keys (the whole `eb`, `choose`, `pick` and `relogin` blocks) between the research pass and this base commit.
- **Cost if wrong:** None observed; keys were resolved by path and the parity tests confirm the result.

## Deferred Issues

- `marketing.priceFrom` still says "From EUR 4/mo" and `indexationRoiCostDesc` says "(EUR 4-EUR 19/month)" in all four locales. Those are about Rentular's own plan price, not bank tracking, and they are out of this plan's scope, but they are stale against the published 0 / 19 euro plans and they contain hyphen-minus ranges that read like dashes. Worth a look in plan 11 or 12.
- `apps/web/messages/*/common.json` key `terms.bankConnectionsTitle` says "Bank Account Connections (PSD2)" while the privacy section calls it "(Ibanity / PSD2)". Not touched.

## Known Stubs

None. Every string added is real copy in its target language.

## Threat Flags

None. No new network surface, auth path, file access or schema change; this plan only edits message catalogs, one JSX line and one test file. T-12-05 is mitigated by the test block plus the still-open owner approval; T-12-06 is mitigated by the key parity tests, which stay green.

## Self-Check: PASSED

- `.planning/phases/12-billing-and-plan-limits-aligned-with-the-public-pricing/12-02-SUMMARY.md` FOUND
- `apps/web/messages/en/common.json`, `nl`, `fr`, `de` FOUND and modified
- `apps/api/src/__tests__/i18n-completeness.test.ts` FOUND and modified
- commit `69ab704` FOUND
- commit `1af97b8` FOUND
- STATE.md and ROADMAP.md untouched by this agent
