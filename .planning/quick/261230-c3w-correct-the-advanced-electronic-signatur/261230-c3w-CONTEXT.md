# Quick Task 261230-c3w: Signature-characterisation correction - Context

**Gathered:** 2026-12-30
**Status:** Ready for planning

<domain>
## Task Boundary

Thirty-two generated-document and UI strings characterise the Holosign signature as an
*advanced* electronic signature, and four of them cite Regulation (EU) No 910/2014 as the
authority for that characterisation. The claim does not hold. Reword the thirty-two strings
to what is true, and fix the expectation at `apps/api/src/services/__tests__/leaseText.test.ts:530`
that pins the citation.

Out of scope for this task (the owner listed them separately): correcting
`14-PROVIDER-FACTS.md`, the per-page-footer sentence, and phase 14's remaining steps.

</domain>

<decisions>
## Implementation Decisions

### Why the claim fails

Holosign signs by emailed link and a click, then appends a certificate of completion
carrying a SHA-256 document hash, signer details, IP addresses and timestamps. Against
eIDAS art. 26 that satisfies (d), detectability of later change, and weakly (a). It fails
(b), capability of identifying the signatory, because an email address is not
identification and there is no eID or itsme proofing anywhere in the flow. It fails (c),
signature creation data under the signatory's sole control at a high level of confidence,
because there is no such data: no key, no device, no credential belongs to the signer.
Two of the four conditions therefore do not hold, so what Holosign produces is an ordinary
electronic signature under art. 3(10) with tamper evidence and an audit trail, not an
advanced one under art. 3(11).

### The replacement term (locked)

Plain "electronic signature", with no level word at all:

| Language | Term |
|---|---|
| nl | elektronische handtekening |
| fr | signature electronique (with the accents the file already uses) |
| de | elektronische Signatur |
| en | electronic signature |

The factual descriptor stays wherever it already appears: the SHA-256 certificate of
completion, the audit trail. Those are mechanism, not legal tier, and they are true.

Do not substitute "simple" or "ordinary" as the level word. The owner chose the term that
claims nothing rather than the one that names the weakest tier in so many words.

### The 910/2014 citation (locked)

Dropped from all four residential closing strings in `leaseText.ts`. A plain electronic
signature needs no citation, and citing the regulation while naming no tier invites the
question the correction exists to close. The sentence keeps its subject, that the parties
sign electronically; it loses "in de zin van / au sens du / im Sinne der Verordnung /
within the meaning of Regulation (EU) No 910/2014".

`leaseText.test.ts:530` then pins only the count of originals. The `expect(closing).toContain("910/2014")`
assertion goes; `expect(closing).toContain("3")` stays, and the test's name has to stop
promising a signature level it no longer checks.

### Consequential edits, in scope because the suite breaks without them

- `apps/api/src/services/__tests__/signingTexts.test.ts:24-29`, the `ADVANCED` map asserting
  each footer carries its language's word for advanced. The map and its comment both go or
  invert; the `BANNED_WORDING` guard against "qualified" is untouched and stays.
- `apps/api/src/lib/__tests__/holosignUpload.test.ts:92`, a footer fixture reading
  "Geavanceerde elektronische handtekening.".
- The doc comment at `apps/api/src/services/leaseText.ts:80-81`, which states the signature
  level "is stated as advanced and never as anything higher, because that is what the
  signing provider produces". Both halves are now wrong.

### Claude's Discretion

Whether to add a positive guard, a regex banning the word for advanced in all four
languages alongside the existing "qualified" guard, so the claim cannot return by copy and
paste. Recommended, and cheap, since `BANNED_WORDING` already exists in both test files.

SIG-08 in `.planning/REQUIREMENTS.md:76` asserts the same thing the strings did: "What
Holosign produces is an advanced signature with a SHA-256 certificate and an audit trail."
Correct that line, since it is the requirement the strings were written from, but leave the
rest of the requirement, the ban on "qualified", as it stands.

</decisions>

<specifics>
## The thirty-two strings

| File | Count | Note |
|---|---|---|
| `apps/api/src/services/leaseText.ts` | 4 | lines 89, 96, 103, 110. The only four carrying the 910/2014 citation |
| `apps/api/src/services/commercialLeaseText.ts` | 4 | lines 178, 249, 316, 383 |
| `apps/api/src/services/studentLeaseText.ts` | 12 | three regions x four languages: 308, 411, 510, 608, 903, 1029, 1154, 1278, 1607, 1718, 1828, 1938 |
| `apps/api/src/services/keyReceiptText.ts` | 4 | lines 81, 111, 141, 171 |
| `apps/api/src/services/signaturePageText.ts` | 4 | lines 45, 56, 67, 78. Carry the SHA-256 and audit-trail descriptor |
| `apps/web/messages/{nl,fr,de,en}/common.json` | 4 | key `signing.signatureType`, line 2171 in each |

`signaturePageText.ts` says in its own header comment that its signature-type line is
`signing.signatureType` copied word for word, so those two sets of four have to stay
identical to each other or `signingTexts.test.ts` fails.

Several files store their accents as `\u` escapes rather than literal characters. Match
whatever each file already does; do not normalise one into the other.

</specifics>

<canonical_refs>
## Canonical References

- `.planning/phases/14-digital-signing-of-the-rental-agreement-and-key-receipt-via-/14-PROVIDER-FACTS.md`,
  section "What the signature legally is". It is the source of the claim being corrected and
  is itself wrong on this point; it is being fixed separately, so do not treat it as
  authority during this task.
- Regulation (EU) No 910/2014 art. 3(10), 3(11), 25 and 26.
- No em-dashes or en-dashes in any string, per CLAUDE.md. Both test files already assert this.

</canonical_refs>
