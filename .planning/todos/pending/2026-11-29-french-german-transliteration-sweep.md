---
created: 2026-11-29T00:00:00.000Z
title: Sweep the FR and DE locale files for ASCII transliterations
area: web
files:
  - apps/web/messages/fr/common.json
  - apps/web/messages/de/common.json
---

## Problem

Several French and German strings are written as ASCII transliterations instead of
proper accented characters. They read as broken to a native speaker, and they appear
in the UI, not in developer-facing text.

Confirmed examples:

- `auth.appLoginHint`, fr: "Dans lapplication" (no apostrophe), "le meme compte"
- `auth.appLoginHint`, de: "Google-Schaltflaeche"
- `auth.invalidCredentials`, de: "ungueltigtes Passwort" (also a word-level typo)
- `nav.overview`, fr: "Apercu"; de: "Uebersicht"
- `settings.smsTemplatesDescription`, fr: "Modeles SMS", "envoyes a chaque"

Phase 11.1 plan 03 repaired 14 FR and 7 DE strings in the `auth` namespace and
overwrote the two dead `settings.smsTemplates*` keys. It did not touch the other
33 namespaces, correctly: a full sweep is its own task, not a rider on a wave-1 plan.

## Why it matters

`nav.overview` is in the main navigation, so it is on every screen. The product
promises EN, NL, FR and DE as a core constraint and competes in Belgium, where a
French-speaking landlord seeing "Apercu" in the nav reads it as an unfinished
product.

## Approach

Audit all 35 namespaces in `fr/common.json` and `de/common.json` for the pattern:
`ae`, `oe`, `ue`, `ss` where the accented or eszett form is correct, and missing
apostrophes in French elisions (`l'application`, `d'un`, `qu'il`).

A mechanical find-and-replace is wrong: `ue` is correct in plenty of words. Each hit
needs reading in context, which is why this is a task rather than a script.

Verify by asserting each string's exact current value before replacing it, asserting
one occurrence, and asserting no key or placeholder moved. That is the method plan 03
used for the `auth` namespace and it caught no collateral damage.

Ideally a native FR and NL speaker reads the result. The same gap applies to the
formal notice letter copy from phase 11.2, which is one agent's translation and has
never been read by a native speaker.
