# Holosign has no language setting, so the signing invitation is English for every tenant

**Found:** 2026-12-28, by the owner, looking at the invitation email from the first real end-to-end test (document `b4097f65-fd80-4798-99c7-c21fb3083387`, a Dutch Flemish residential lease).

The lease is in Dutch. The email asking the tenant to sign it is in English.

## It is not a setting we missed

Verified against both pinned spec versions, not inferred:

- The strings `language`, `locale`, `lang`, `i18n` and `translat` do not occur **anywhere** in `holosign-openapi-2026-12-22.yaml` or `holosign-openapi-2026-12-23.yaml`. Zero matches in either file.
- `ApiSigner` accepts exactly four properties: `key`, `name`, `email`, `order`. Nothing else is allowed per signer.
- `CreateDocumentMetadata` accepts exactly three: `name`, `signers`, `fields`.

So there is no per-signer language, no per-document language, and no account default exposed through the API. The provider's emails and its signing page are English only, for everyone, regardless of what the document says.

## Where this bites, precisely

Rentular's own split:

| Email | Sent by | Language |
|---|---|---|
| **Invitation**, the one that asks the tenant to act | Holosign | **English only** |
| **Completion**, delivering the signed PDF | Rentular (`COMPLETED_EMAIL_COPY` in `signingEmailText.ts`) | nl, fr, de, en |

We localised the one that arrives after everything is over, and have no say in the one that arrives first and actually asks for something. `holosignSend.ts` sends no mail of its own at all: the only email in that path is the provider's.

The worst case is a Walloon tenant receiving an English request to sign a French contract, or an elderly Flemish tenant who reads no English being asked to click through an English page to bind themselves to a lease. The project constraint in CLAUDE.md is "All UI must be available in EN, NL, FR, DE". The signing step currently is not, and it is the one step where the user is a tenant rather than a landlord.

## Worth asking the legal review, not asserting

Whether an English invitation weakens consent on a Dutch or French lease is a lawyer's question, not ours, and it belongs with the other unanswered legal questions from 14-20 where no lawyer has read anything yet. Flag it there rather than guessing. The contract itself is in the right language, which is the part the regional language rules actually reach.

## Options

1. **Ask Tom for a `language` on the signer, or on the document.** This is the real fix and it was not among the nine suggestions sent on 2026-12-22, which is an omission on our side. Holosign is "Made in EU" and already serves a Belgian customer, so nl and fr are not exotic asks. Make it suggestion 10 and put it first: for us it outranks the quota endpoint and the `external_id`.
2. **Send our own localised heads-up before the provider's.** A short Rentular email in the tenant's language saying a signing request is coming from Holosign, what it is, and that the page will be in English. Mitigates, does not fix, and adds an email to every send.
3. **Say it in the Rentular UI**, so at least the landlord knows what their tenant will receive before they press send. Cheap, honest, and does nothing for the tenant.
4. **Accept it.** Defensible only while every tenant reads English, which is not a safe assumption in Belgium.

1 plus 3 is the sensible pair: ask for the fix, and until it lands, do not let the landlord be surprised by it.

## Also fixed while checking this

`14-PROVIDER-FACTS.md` recorded the 2026-12-23 spec hash as `d38bc31a45174874`. The real hash, confirmed identical between the pinned copy and the poller's baseline, is `d38bc31a4517487a`. The last character was wrong, in the one value whose whole job is to detect change.
