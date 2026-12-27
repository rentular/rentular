# Phase 14: Digital signing of the rental agreement and key receipt via holosign.co - Pattern Map

**Mapped:** 2026-12-26
**Files analyzed:** 36 (23 new, 13 modified)
**Analogs found:** 29 / 36 with a real analog, 7 with none

> **Every citation in this file was opened and read in this session.** Where an
> upstream document (14-RESEARCH.md or 14-UI-SPEC.md) cited a line that has
> drifted or a symbol that does not exist, the real value is given here and the
> stale one is named in [Corrections to Upstream Citations](#corrections-to-upstream-citations).
> Where no analog exists, the row says so and names the primitives instead. Do
> not go looking for an analog this file does not name.

---

## Negative Findings, Confirmed Before Anything Else

Three things 14-RESEARCH.md says do not exist. All three re-verified here, because
phase 14 builds them from nothing and the executor must not waste a pass hunting
for a pattern.

| Claim | Verified | Evidence |
|-------|----------|----------|
| No multipart handling in any API route | **TRUE** | `grep -rn "formData\|parseBody\|multipart" apps/api/src` returns only `lib/mimeParse.ts` (RFC 2046 email MIME, not HTTP multipart) and `services/inboundEmail.ts`. No route calls `c.req.formData()` or `c.req.parseBody()` anywhere |
| No file storage of any kind | **TRUE** | `grep -rn "writeFile\|createWriteStream\|fs.write" apps/api/src` returns only `lib/__tests__/pdfLetter.test.ts:67` (a temp file for `pdftotext`) and `scripts/formalNoticeSample.ts:122` (a developer sample script). No production path writes a file. No blob column: `grep -rn "longblob\|blob(" packages/db` returns nothing |
| No PDF merging library | **TRUE** | `apps/api/package.json` line 31 has `"pdfkit": "^0.20.2"` and nothing else PDF-related. `fflate` is pinned at `"0.8.2"` on line 23, which is the exact-pin precedent 14-RESEARCH.md cites for `pdf-lib` |

A fourth, checked because the DDL plan depends on it:

| Claim | Verified | Evidence |
|-------|----------|----------|
| No `customType` usage anywhere in this repo | **TRUE** | `grep -rn "customType" packages apps --include=*.ts` returns zero hits. The `longblob` helper in 14-RESEARCH.md Pattern 4 is the **first** `customType` in the codebase. There is no in-repo analog for it; the only guide is the drizzle-orm `mysql-core/columns/custom` source and the research snippet |

**Schema convention, restated because it is non-negotiable.** `drizzle-kit push`
throws on this MariaDB and `db:generate` replays a stale 0000 baseline. Both are
forbidden. Every schema change in this phase is a hand-written additive
idempotent file in `packages/db/sql/`, applied by the operator on m1, mirrored by
a module in `packages/db/src/schema/`, and held together by a parity test. The
two analog files and the two analog tests are named in the assignments below.

---

## File Classification

### API, library tier

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `apps/api/src/lib/holosign.ts` | service (HTTP client) | request-response | `apps/api/src/lib/enableBanking.ts` (class `EnableBankingClient`, lines 300 to 420) | exact |
| `apps/api/src/lib/holosignConnections.ts` | service (credential store) | CRUD | `apps/api/src/lib/gocardlessConnections.ts` (whole file, 187 lines) | exact |
| `apps/api/src/lib/holosignErrors.ts` | utility | transform | **partial.** `lib/enableBanking.ts:100-110` (`EnableBankingApiError` carrying `status` + `code`) for the shape; no analog for a code-to-message table |
| `apps/api/src/lib/holosignAnchors.ts` | utility | transform | **no analog exists in this codebase.** Built from `lib/pdfLetter.ts` constants and the pinned spec |
| `apps/api/src/lib/pdfLetter.ts` **(modified)** | utility (renderer) | transform | itself: `renderLetterPdf` at lines 330 to 360 is the shape the new entry point copies | exact |
| `apps/api/src/lib/letterDocument.ts` **(modified)** | model (type union) | transform | itself: the `LetterBlock` union at lines 14 to 22 | exact |
| `apps/api/src/lib/holosignUpload.ts` | utility (pdf-lib merge) | file-I/O | **no analog exists in this codebase.** First pdf-lib use, first PDF read of any kind |
| `apps/api/src/lib/csrfPolicy.ts` **(READ ONLY, not modified)** | config | request-response | itself: the anchored prefix list at lines 17 to 23 | exact |

> Correction, 2026-12-27 (plan 14-16): the row above said **(modified)**. It is
> wrong and it contradicts this same document at lines 514 and 529, which say not
> to touch the file and call a diff on it a warning sign. `csrfPolicy.ts:18`
> already anchors `/api/v1/webhooks/`, so the webhook mount sits outside CSRF
> with no edit, and 14-16 shipped with `git diff --stat -- apps/api/src/lib/csrfPolicy.ts`
> empty. Plans 14-15, 14-16 and 14-21 all gate on that diff being empty. Read the
> file; do not change it.

### API, service tier

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `apps/api/src/services/leaseText.ts` | service (pure text) | transform | `apps/api/src/services/formalNoticeText.ts` (463 lines, purity contract in the header) | exact |
| `apps/api/src/services/keyReceiptText.ts` | service (pure text) | transform | same | exact |
| `apps/api/src/services/leaseClauses.ts` | service (pure data) | transform | `formalNoticeText.ts:212` (`FORMAL_NOTICE_COPY: Record<LetterLanguage, FormalNoticeCopy>`) for the four-language dictionary shape only. **No analog for a verdict matrix keyed by (clauseId, region, leaseType)** | role-match |
| `apps/api/src/services/holosignSend.ts` | service (orchestration) | request-response | `apps/api/src/services/formalNotice.ts` (calls the text module, then `renderLetterPdf` at :368, returns a discriminated `{ ok }` result) | exact |

### API, route tier

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `apps/api/src/routes/holosign.ts` | controller | request-response | `apps/api/src/routes/gocardless.ts` (`/status` at :150, `/connect` at :215, `/disconnect` at :301) | exact |
| `apps/api/src/routes/holosignWebhook.ts` | controller | event-driven | `apps/api/src/routes/stripe.ts` (raw body at :94, insert-first dedupe at :119-137) plus `lib/gocardless.ts:437-459` for the HMAC. **Neither has a replay window** | role-match |
| lease signing routes (send, status, withdraw, pdf) | controller | request-response, streaming | `apps/api/src/routes/payments.ts:1567-1624` (`POST /formal-notice`) | exact |
| the upload route | controller | file-I/O | `apps/api/src/routes/inbound.ts:73-76` for `bodyLimit` only. **No analog for the multipart parse** | partial |
| `apps/api/src/index.ts` **(modified)** | config | request-response | itself: `app.route()` at lines 182 to 213, `setup*Schedule()` at lines 216 to 242 | exact |

### API, job tier

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `apps/api/src/jobs/holosignReconcileWorker.ts` | worker | batch (cron) | `apps/api/src/jobs/indexationAlertWorker.ts` (60 lines, the smallest complete example) | exact |
| `apps/api/src/jobs/holosignConnectPollWorker.ts` | worker | batch (cron) | same | exact |

### Database tier

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| `packages/db/src/schema/holosign*.ts` | model | CRUD | `packages/db/src/schema/gocardlessConnections.ts` (42 lines) for the connection; `packages/db/src/schema/imports.ts:12-55` (`import_sessions`) for the polled status | exact |
| `packages/db/sql/<holosign>.sql` | migration | batch | `packages/db/sql/app-handoff-codes.sql` (new table) and `packages/db/sql/formal-notice.sql` (enum restatement) | exact |
| `packages/db/src/schema/index.ts` **(modified)** | config | CRUD | itself (barrel re-export) | exact |
| `packages/db/src/connection.ts` **(modified)** | config | CRUD | **no analog.** Nothing in the repo exports the mysql2 pool today; see the assignment |

### Web tier

| New/Modified File | Role | Data Flow | Closest Analog | Match Quality |
|-------------------|------|-----------|----------------|---------------|
| S1 connect card | component | request-response (polled) | `apps/web/components/GoCardlessConnectionCard.tsx` (220 lines) | exact |
| S2 signing card | component | request-response (polled) | `apps/web/components/leases/FormalNotice.tsx:303-338` (`FormalNoticeCard`) for the card, `:209-230` for the rows | role-match |
| S3 and S3b dialogs | component | request-response | `apps/web/components/leases/FormalNotice.tsx:87-301` (`FormalNoticeDialog`) | exact |
| the clause toggle | component | request-response | `apps/web/app/(dashboard)/leases/page.tsx:1220-1234` | exact |
| the route radio group | component | request-response | `apps/web/components/PaymentMethodRadioGroup.tsx:51-64` | exact |
| the connect confirmation | component | request-response | `apps/web/components/CancelMandateDialog.tsx:64-86` | exact |
| the drop zone | component | file-I/O | `apps/web/components/enableBanking/EnableBankingWizard.tsx:440-470` | exact |
| the repeatable key and meter rows | component | request-response | **no analog exists in this codebase.** 14-UI-SPEC.md settles the shape itself |
| S4 reconnect banner | component | request-response | `apps/web/components/BankReauthBanner.tsx:95-99` | exact |
| `apps/web/components/leases/FormalNotice.tsx` **(modified)** | utility | file-I/O | itself: `downloadPdf` at lines 68 to 81 | exact |
| `apps/web/app/(dashboard)/settings/page.tsx` **(modified)** | page | request-response | itself: `TabsList` at line 946 | exact |
| `apps/web/app/(dashboard)/leases/[id]/page.tsx` **(modified)** | page | request-response | itself: lines 422 to 437 | exact |
| `apps/web/messages/{en,nl,fr,de}/common.json` **(modified)** | config | transform | itself: all four are exactly 2169 lines today | exact |

### Test tier

| New File | Role | Data Flow | Closest Analog | Match Quality |
|----------|------|-----------|----------------|---------------|
| `src/__tests__/holosignDdl.test.ts` | test | batch | `apps/api/src/__tests__/appHandoffDdl.test.ts` (new table) and `formalNoticeDdl.test.ts` (enum) | exact |
| `src/lib/__tests__/leasePdf.test.ts`, `holosignAnchors.test.ts` | test | transform | `apps/api/src/lib/__tests__/pdfLetter.test.ts` | exact |
| `src/lib/__tests__/holosignConnections.test.ts` | test | CRUD | `apps/api/src/lib/__tests__/gocardlessConnections.test.ts` | exact |
| `src/routes/__tests__/holosignWebhook.test.ts` | test | event-driven | `apps/api/src/routes/__tests__/stripeWebhook.test.ts` | exact |
| `src/routes/__tests__/leaseDocumentUpload.test.ts` | test | file-I/O | `apps/api/src/routes/__tests__/inbound.test.ts` for the `bodyLimit` half only | partial |
| `src/jobs/__tests__/holosign*.test.ts` | test | batch | `apps/api/src/jobs/__tests__/sepaCollectionWorker.test.ts` | role-match |
| `src/services/__tests__/lease*.test.ts` | test | transform | `apps/api/src/lib/__tests__/pdfLetter.test.ts` (it already tests `formalNoticeText` through the renderer) | role-match |
| the SIG-08 banned-wording test | test | transform | `apps/api/src/__tests__/i18n-completeness.test.ts` (extend) | exact |

---

## Pattern Assignments

### `apps/api/src/lib/holosign.ts` (service, request-response)

**Analog:** `apps/api/src/lib/enableBanking.ts`. This is the right analog and not
`lib/gocardless.ts`, because GoCardless goes through a vendor SDK and Holosign is
raw `fetch` against a JSON API, exactly as Enable Banking is.

**Error class** (`enableBanking.ts:100-110`, verified):

```typescript
export class EnableBankingApiError extends Error {
  readonly status: number;
  readonly code?: string;
  constructor(status: number, message: string, code?: string) {
    // ...
    this.code = code;
  }
}
```

That `code` field is where the `{error, code}` envelope lands, and it is what
SIG-07 branches on. **Never branch on `message`.**

**Client shape with an injectable fetch** (`enableBanking.ts:291-311`, verified):

```typescript
export interface EnableBankingClientOptions {
  baseUrl?: string;
  fetchImpl?: FetchLike;
  now?: () => Date;
}

export class EnableBankingClient {
  constructor(creds: EnableBankingCredentials, opts: EnableBankingClientOptions = {}) {
    this.baseUrl = (opts.baseUrl || ENABLE_BANKING_API_BASE).replace(/\/$/, "");
    this.fetchImpl = opts.fetchImpl || ((url, init) => fetch(url, init));
    this.now = opts.now || (() => new Date());
  }
```

`fetchImpl` is why `lib/__tests__/enableBanking.test.ts` needs no network, and it
is how the SIG-07 and idempotency tests will assert the literal header string.
Copy it.

**The single request method** (`enableBanking.ts:312-356`, verified). The load
bearing part is that the body is read as text first and only then parsed, so a
non-JSON error page does not throw inside the error path:

```typescript
    const res = await this.fetchImpl(url, { method, headers, body: ... });
    const text = await res.text();
    let json: unknown = null;
    if (text) {
      try { json = JSON.parse(text); } catch { json = null; }
    }
    if (!res.ok) {
      const j = (json || {}) as { message?: string; error?: string; code?: string | number; detail?: unknown };
      // ... builds the message, then:
      throw new EnableBankingApiError(
        res.status,
        `Enable Banking ${res.status}: ${message}`,
        j.code !== undefined ? String(j.code) : undefined,
      );
    }
    return json as T;
```

**Idempotency-Key, and the bug this repo already shipped.** Pitfall 3 is not
hypothetical and the scar is in the source. `apps/api/src/lib/gocardless.ts:65-69`:

```typescript
    // The SDK's own signature (4.8.2, services/paymentService.js:8): the
    // idempotency key is its own positional argument and becomes the
    // Idempotency-Key header; customHeaders is a third argument. Declaring it
    // as a headers object is how the key stopped reaching GoCardless.
```

For the key-string shape itself, copy the deterministic template literals in
`apps/api/src/lib/billingStripe.ts`, which are the only correct examples in the
repo: `` `customer-${userId}` `` (:104), `` `checkout-${intent}-${userId}-${bucket}` ``
(:175), `` `onbeperkt-item-${userId}` `` (:202). A template literal of scalars,
never an object.

**Repo convention to follow, not the analog's own deviation.** `lib/gocardless.ts`
uses `require()` three times (lines 96, 97 and 444) inside an ESM module. Those are
the only three CJS requires in `apps/api/src` and they are what makes the
import-style axis 99.2% rather than 100%. Use top-level ESM imports, the way
`lib/encryption.ts:1` and `lib/pontoSignature.ts:16` do.

---

### `apps/api/src/lib/holosignConnections.ts` (service, CRUD)

**Analog:** `apps/api/src/lib/gocardlessConnections.ts`, whole file. Copy the
function set one for one: `toConnectionStatus`, `loadConnection`,
`getConnectionStatus`, `loadActiveCredentials`, `saveConnection`,
`revokeConnection`, `recordConnectionError`.

**The projection that satisfies SIG-14** (`gocardlessConnections.ts:29-55`,
verified). The doc comment is the contract and it should be carried over verbatim
in spirit:

```typescript
/** Only these fields of a connection row ever leave the API. */
export function toConnectionStatus(row: ConnectionRow | null): GoCardlessConnectionStatus {
  if (!row) {
    return { connected: false, status: null, /* ...every field explicitly null... */ };
  }
  return {
    connected: row.status === "active" && !!row.accessTokenEncrypted,
    status: row.status,
    // ...
    connectedAt: row.connectedAt ? row.connectedAt.toISOString() : null,
    lastError: row.lastError ?? null,
  };
}
```

The secret column is read only inside the `connected` boolean. The null branch
enumerates every field rather than spreading, so a new field cannot be forgotten
in one of the two branches.

**Decrypting only to build a request** (`gocardlessConnections.ts:78-88`, verified):

```typescript
export async function loadActiveCredentials(ownerId: string): Promise<ActiveCredentials | null> {
  const row = await loadConnection(ownerId);
  if (!row || row.status !== "active") return null;
  if (!row.accessTokenEncrypted || !row.accessTokenIv || !row.accessTokenAuthTag) return null;
  return {
    accessToken: decrypt(row.accessTokenEncrypted, row.accessTokenIv, row.accessTokenAuthTag),
    // ...
  };
}
```

Note the two separate guards: status first, then all three crypto columns
present. A row can be `active` with a wiped token.

**Revoke wipes all three columns** (`gocardlessConnections.ts:135-147`, verified).
This is also what 14-UI-SPEC.md's disconnect copy promises ("the key was removed
from Rentular"), so the promise and the code already agree:

```typescript
    .set({
      status: "revoked",
      accessTokenEncrypted: null,
      accessTokenIv: null,
      accessTokenAuthTag: null,
      lastError: reason,
      updatedAt: new Date(),
    })
```

**`recordConnectionError` truncates** (`:152`): `lastError: message.slice(0, 1000)`.
The column is `text`, so the cap is deliberate, not a column limit.

**Encryption, unchanged** (`apps/api/src/lib/encryption.ts`, 32 lines, verified in
full). `encrypt()` returns `{ encrypted, iv, tag }` as three base64 strings.
`getEncryptionKey()` calls `requireAuthSecret()` with the comment
"Fails closed if AUTH_SECRET is missing/weak". Do not touch this file. The three
column widths to copy are `gocardlessConnections.ts:27-29`:
`text("access_token_encrypted")`, `varchar(..., { length: 64 })` for the iv and
`varchar(..., { length: 64 })` for the tag. `import_sessions` uses 50 for the same
two; 64 is the one to follow.

**SIG-15, the 401 path.** `revokeConnection(ownerId, reason)` and
`recordConnectionError(ownerId, message)` are both already in place and are what a
401 handler calls. Note that the GoCardless status enum is
`["active", "revoked", "error"]` (`packages/db/src/schema/gocardlessConnections.ts:32`),
which has no `reconnect_required` value. 14-UI-SPEC.md needs seven states, so the
Holosign enum is wider. Per the project enum rule, **new values append LAST** in
the hand-written DDL, and the Drizzle array order must stay byte-identical.

---

### `apps/api/src/lib/pdfLetter.ts` (modified: a second entry point)

**Analog:** itself. `renderLetterPdf` at lines 330 to 360 is the exact shape to
copy, because the new function does the same setup and differs only in what it
returns.

**Why a second entry point and not a changed return type.** Verified call sites of
`renderLetterPdf`, from `grep -rn "renderLetterPdf" apps/api/src`:

| Call site | Line |
|---|---|
| `apps/api/src/services/formalNotice.ts` | 368 |
| `apps/api/src/services/paymentFollowUp.ts` | 672 |
| `apps/api/src/scripts/formalNoticeSample.ts` | 121 and 135 |
| `apps/api/src/lib/__tests__/pdfLetter.test.ts` | 47, 73, 104, 117, 138, 143, 158 |

Four production call sites, seven test calls, and one of the outputs ends in a
court file. Add, do not change.

**The construction block to copy** (`pdfLetter.ts:334-347`, verified):

```typescript
  const fontDir = resolveFontDir();
  const doc = new PDFDocument({
    size: "A4",
    margins: { top: MARGIN_TOP, bottom: MARGIN_BOTTOM, left: MARGIN_LEFT, right: MARGIN_RIGHT },
    info: { Title: document.title },
    compress: opts.compress !== false,
    bufferPages: true,
    autoFirstPage: true,
  });
  doc.registerFont(BODY, join(fontDir, REGULAR_TTF));
  doc.registerFont(BOLD, join(fontDir, BOLD_TTF));
  // Select the embedded font before anything is drawn, so the built-in
  // Helvetica is never written into the document.
  doc.font(BODY);
```

`bufferPages: true` is already set, which is what makes `doc.bufferedPageRange()`
available during the draw pass. For the upload path, `size: "A4"` becomes
`size: [width, height]` from `pdf-lib`'s `getSize()`.

**The stream contract, which must be awaited** (`pdfLetter.ts:349-359`, verified):

```typescript
  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", () => resolve());
    doc.on("error", (err: Error) => reject(err));
  });

  drawLetter(doc, document);
  doc.end();
  await done;
  return Buffer.concat(chunks);
```

**The one place a string reaches the font** (`pdfLetter.ts:122-124`, verified):

```typescript
/** The one place a string reaches the font. */
function draw(doc: Doc, text: string, x: number, y: number, options: PDFKit.Mixins.TextOptions): void {
  doc.text(normaliseLetterText(text), x, y, options);
}
```

Every new block drawer calls `draw()`, never `doc.text()`. NFC normalisation
lives here and nowhere else.

**The exhaustive switch the new block kinds must satisfy** (`pdfLetter.ts:234-249`,
verified). It has no `default`, so adding a member to the `LetterBlock` union in
`letterDocument.ts` makes this fail to compile until it is handled. That is the
reason to extend the union rather than bypass it:

```typescript
function drawBlock(doc: Doc, block: LetterBlock): void {
  switch (block.kind) {
    case "paragraph": drawParagraph(doc, block); return;
    case "table":     drawTable(doc, block);     return;
    case "amounts":   drawAmounts(doc, block);   return;
    case "signature": drawSignature(doc, block); return;
  }
}
```

**The existing signature drawer, which the anchors come from**
(`pdfLetter.ts:226-232`, verified):

```typescript
function drawSignature(doc: Doc, block: Extract<LetterBlock, { kind: "signature" }>): void {
  doc.font(BODY).fontSize(BODY_SIZE);
  ensureSpace(doc, SIGNATURE_HEIGHT);
  draw(doc, block.closing, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
  doc.y += SIGNATURE_SPACE;
  draw(doc, block.name, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
}
```

`SIGNATURE_HEIGHT = 96` (:74) and `SIGNATURE_SPACE = 54` (:75) are the gap a pen
needs. The anchor box for a signer is derived from `doc.y` inside this function,
which is why the anchor cannot be computed anywhere else.

**Constants available at line 42 onward** (verified by reading lines 42 to 75):
`PAGE_HEIGHT = 841.89`, `MARGIN_TOP/BOTTOM = 57`, `MARGIN_LEFT/RIGHT = 71`,
`CONTENT_WIDTH = 453`, `CONTENT_RIGHT = MARGIN_LEFT + CONTENT_WIDTH`,
`BOTTOM_LIMIT = PAGE_HEIGHT - MARGIN_BOTTOM`, `BLOCK_GAP = 8`.

**There is no `PAGE_WIDTH` constant.** See Corrections.

**`drawPageNumbers` runs last and calls `switchToPage`** (`pdfLetter.ts:286-302`,
verified). It is invoked at `:323`, after the block loop at `:317-321`. Anchors are
captured during the block loop, which is before `switchToPage` moves the cursor,
so the ordering is already correct. Do not move `drawPageNumbers` earlier.

---

### `apps/api/src/lib/holosignAnchors.ts` (utility, transform)

**No analog exists in this codebase.** Nothing here has ever converted page
geometry to anything. Build it from:

- the `pdfLetter.ts` constants above, for the denominators,
- `apps/api/src/lib/__tests__/pdfLetter.test.ts` for the test technique.

**The page-count technique already in the test file** (`pdfLetter.test.ts:46-53`,
verified):

```typescript
async function renderPlain(document: LetterDocument): Promise<{ bytes: Buffer; raw: string }> {
  const bytes = await renderLetterPdf(document, { compress: false });
  return { bytes, raw: bytes.toString("latin1") };
}

function countPages(raw: string): number {
  return (raw.match(/\/Type\s*\/Page(?![s])/g) ?? []).length;
}
```

Note the negative lookahead `(?![s])`, not a character class. It only works on
`compress: false` bytes, which is what `RenderLetterOptions.compress` exists for
(`pdfLetter.ts:114-117`: "Off only for tests that read the page dictionaries").

**The text-extraction helper, with its own availability guard**
(`pdfLetter.test.ts:55-70`, verified):

```typescript
function hasPdftotext(): boolean {
  try { execFileSync("pdftotext", ["-v"], { stdio: "ignore" }); return true; }
  catch { return false; }
}

function extractText(bytes: Buffer): string {
  const dir = mkdtempSync(join(tmpdir(), "pdfletter-"));
  const file = join(dir, "letter.pdf");
  writeFileSync(file, bytes);
  return execFileSync("pdftotext", ["-layout", "-enc", "UTF-8", file, "-"], { encoding: "utf8" });
}
```

`pdftotext` is present at `/usr/bin/pdftotext` [verified]. The mandatory-particulars
tests for SIG-03 use `extractText`; the SIG-04 anchor test uses `countPages`.

---

### `apps/api/src/lib/holosignUpload.ts` (utility, file-I/O)

**No analog exists in this codebase.** First `pdf-lib` use, first read of a PDF of
any kind, first merge. Build it from the research's Pattern 2 snippet and the
official pdf-lib docs. There is nothing in this repo to copy.

The one in-repo constraint that applies: the appended page is drawn by
`pdfLetter.ts`, so the Liberation Sans and NFC guarantees stay inside pdfkit.
`pdf-lib` must never draw text and never embed a font.

`pdf-lib` is `[ASSUMED]` per the package legitimacy audit and its install is gated
behind a `checkpoint:human-verify` task. Pin exactly, following
`apps/api/package.json:23` (`"fflate": "0.8.2"`, no caret).

---

### The upload route (controller, file-I/O)

**Analog for the size ceiling only:** `apps/api/src/routes/inbound.ts`. This is the
repo's only `bodyLimit` user.

**The `bodyLimit` call** (`inbound.ts:73-76`, verified):

```typescript
    bodyLimit({
      maxSize: MAX_INBOUND_BYTES,
      onError: (c) => c.json({ error: "Message too large" }, 413),
    }),
```

with `export const MAX_INBOUND_BYTES = 12 * 1024 * 1024;` at `:20`. Note the
ceiling is an exported constant, which is what lets `routes/__tests__/inbound.test.ts`
assert against it. Do the same with `HOLOSIGN_FILE_MAX` and `MULTIPART_MAX`.

**Middleware ordering, which matters.** In `inbound.ts` the auth-and-rate-limit
middleware runs at `:64-71` **before** `bodyLimit` at `:73`, so an unauthenticated
flood is rejected without the body being read. On the upload route the global
`requireAuth` already runs first (`index.ts:120-133`), so `bodyLimit` is the first
route-level middleware.

**Reading raw bytes** (`inbound.ts:78`, verified):
`const raw = Buffer.from(await c.req.arrayBuffer());`
followed immediately by `if (raw.length === 0) return c.json({ error: "Empty message" }, 400);`.
The upload route reads `await c.req.formData()` instead, **for which there is no
analog in this repo**, then `Buffer.from(await file.arrayBuffer())`.

**CSRF: do not touch `csrfPolicy.ts` for the upload route.** The skip list
(`lib/csrfPolicy.ts:17-23`, verified) is:

```typescript
  if (
    path.startsWith("/api/v1/webhooks/") ||
    path.startsWith("/api/v1/stripe/webhook") ||
    path.startsWith("/api/v1/inbound/")
  ) {
    return true;
  }
```

The doc comment at `:3-11` says exactly what belongs there: provider-signed
webhooks and `Bearer rtl_` tokens. The Holosign webhook path is added here. The
upload path is not. Pitfall 11's warning sign is "a diff touching `csrfPolicy.ts`
in this phase", so be precise: the diff is one line, adding the webhook prefix,
and nothing else.

---

### `apps/api/src/routes/holosignWebhook.ts` (controller, event-driven)

**Two analogs, because no single file has all the pieces.**

**Raw body before parse, and insert-first dedupe:** `apps/api/src/routes/stripe.ts`.
The file header at `:1-21` states the rule and should be read in full. The raw read
is at **line 94**, not 118:

```typescript
  // Raw bytes, before any parse. The signature is computed over exactly this.
  const body = await c.req.text();
```

The duplicate-key test (`stripe.ts:39-46`, verified):

```typescript
/**
 * A unique-key collision on webhook_events.event_id. Branch on the driver's
 * code, never on the message text, which is localised and version dependent.
 */
function isDuplicateKey(err: unknown): boolean {
  const e = err as { code?: unknown; errno?: unknown };
  return e?.code === "ER_DUP_ENTRY" || e?.code === "ER_DUP_KEY" || e?.errno === 1062;
}
```

The insert-first block (`stripe.ts:117-137`, verified):

```typescript
  // Record first: the unique event_id is what makes a repeat delivery a no-op,
  // and inserting before processing leaves no window for a concurrent retry.
  try {
    await db.insert(webhookEvents).values({
      id: rowId,
      eventId: event.id,
      resourceType: "stripe",
      action: event.type,
      resourceId: null,
      payload: event as unknown as Record<string, unknown>,
      status: "processing",
      receivedAt: new Date(),
    });
  } catch (err) {
    if (isDuplicateKey(err)) {
      console.log(`[Stripe] webhook ${event.id} (${event.type}) already seen; acknowledged`);
      return c.json({ received: true, duplicate: true });
    }
    console.error(`[Stripe] webhook ${event.type} could not be recorded: ${message(err)}`);
    return c.json({ error: "Webhook storage failed" }, 500);
  }
```

And the status-marking helper that never breaks the handler (`stripe.ts:139-146`):

```typescript
  /** Marking the row must never be what breaks the handler. */
  const mark = async (set: Record<string, unknown>): Promise<void> => {
    try {
      await db.update(webhookEvents).set(set).where(eq(webhookEvents.id, rowId));
    } catch (err) {
      console.error(`[Stripe] webhook ${event.id} status update failed: ${message(err)}`);
    }
  };
```

Used at `:150` (`skipped`), `:158` (`processed`) and `:173` (`failed`), which are the
three terminal values in `webhookEvents.status`
(`packages/db/src/schema/webhookEvents.ts:18`:
`["pending", "processing", "processed", "failed", "skipped"]`).

**`event_id` is globally unique across providers.**
`packages/db/src/schema/webhookEvents.ts:13`:
`eventId: varchar("event_id", { length: 255 }).notNull().unique()`. Stripe inserts
a bare `event.id` (`stripe.ts:122`). Namespace the Holosign id as
`holosign:<id>` so a collision cannot silently swallow a delivery.

**The HMAC itself:** `apps/api/src/lib/gocardless.ts:437-459`, verified. It is the
only raw-body HMAC in the repo, because `stripe.ts:108` delegates to
`stripe.webhooks.constructEvent`:

```typescript
export function verifyWebhookSignature(
  body: string,
  signature: string | undefined,
  secret: string
): boolean {
  if (!signature) return false;

  const crypto = require("crypto");
  const computed = crypto.createHmac("sha256", secret).update(body).digest("hex");

  // Constant-time comparison to prevent timing attacks
  try {
    return crypto.timingSafeEqual(Buffer.from(signature), Buffer.from(computed));
  } catch {
    return false;
  }
}
```

Two things to copy and two to improve on:

- **Copy:** `createHmac("sha256", secret).update(body).digest("hex")`, and the
  `try`/`catch` around `timingSafeEqual`, which is what absorbs the
  length-mismatch throw.
- **Copy:** the early `if (!signature) return false`.
- **Improve:** use a top-level `import { createHmac, timingSafeEqual } from "node:crypto"`
  instead of the in-function `require` on line 444. That require is one of only
  three CJS requires in `apps/api/src`.
- **Improve:** compare lengths explicitly first rather than relying on the catch.
  `apps/api/src/lib/replyAddress.ts:97` already does this and is the better pattern:
  `return ab.length === bb.length && crypto.timingSafeEqual(ab, bb);`

**No replay window exists anywhere in this repo.** The GoCardless signature carries
no timestamp and `stripe.ts` delegates the tolerance check to the SDK. The
`t=<ts>,v1=<hex>` header parse and the window check are **new code with no analog**.
The closest hashing-then-comparing precedent for the overall gate shape is
`apps/api/src/routes/inbound.ts:23-29` (`secretMatches`), which hashes both sides to
equal length before comparing.

**Register the route in both places.** `app.route()` in `index.ts` (lines 182 to 213
show 28 existing mounts) and the prefix in `lib/csrfPolicy.ts:17-23`.

---

### Lease signing routes: send, status, withdraw, stream (controller, request-response)

**Analog:** `apps/api/src/routes/payments.ts:1567-1624`, `POST /formal-notice`. It
is the only route in the repo that takes a lease id, authorises it, calls a
document service and returns a `{error, code}` envelope. Read the whole block.

**The authorisation chain, in order** (`payments.ts:1575-1597`, verified):

```typescript
    const userId = getRequiredUserId(c);
    const { leaseId, deadlineDays, extraParagraph } = c.req.valid("json");

    // Confirm the user can access this lease's property.
    const leaseRow = await db
      .select({ propertyId: leases.propertyId })
      .from(leases)
      .where(eq(leases.id, leaseId))
      .limit(1);
    if (!leaseRow[0]) return c.json({ error: "Lease not found" }, 404);
    const accessible = await getAccessiblePropertyIds(userId);
    if (!accessible.includes(leaseRow[0].propertyId)) {
      return c.json({ error: "Forbidden" }, 403);
    }
    // T-11.2-19: a legal notice is a write, so a viewer or an accountant with
    // property access is still refused.
    const role = await getUserPropertyRole(userId, leaseRow[0].propertyId);
    if (!role || !hasMinimumRole(role, "manager")) {
      return c.json({ error: "Forbidden" }, 403);
    }
```

Four gates: authenticated, lease exists, property accessible, role at least
`manager`. A signature request is at least as much a write as a formal notice, so
copy all four. The helpers are in `apps/api/src/lib/propertyAccess.ts`:
`hasMinimumRole` (:23), `canAccessDomain` (:31), `getAccessiblePropertyIds` (:103),
`getUserPropertyRole` (:145).

**The `{error, code}` envelope out of the service** (`payments.ts:1601-1609`, verified):

```typescript
      const result = await generateFormalNotice({ /* ... */ });
      if (!result.ok) {
        return c.json({ error: result.error, code: result.code }, 400);
      }
      return c.json({ data: { /* ... */ } });
```

That discriminated `{ ok }` result is the shape `holosignSend.ts` returns, and
`result.code` is what 14-UI-SPEC.md's `signing.errors.*` table keys off.

**The catch and the log prefix** (`payments.ts:1619-1622`, verified):

```typescript
    } catch (err) {
      console.error("[Payments] formal notice failed:", err);
      return c.json({ error: "Could not generate the formal notice" }, 500);
    }
```

`[Holosign]` is the prefix for this phase, per the project convention.

**`getRequiredUserId` throws rather than returning null**
(`apps/api/src/lib/routeAuth.ts:40-46`, verified):

```typescript
export function getRequiredUserId(c: { get: (key: string) => unknown }): string {
  const userId = c.get("userId") as string | null;
  if (!userId) {
    throw new Error("Authenticated user is required");
  }
  return userId;
}
```

**The IDOR precedent for the blob read route, which is the sharpest gate in the
phase.** Commit `431f8c2`, "fix(security): scope bank-account :id routes to the
authenticated owner". The pattern the fix introduced, verified from the diff:

```typescript
bankAccountsRouter.get("/:id", async (c) => {
  const ownerId = c.get("userId");
  if (!ownerId) {
    return c.json({ error: "Authentication required" }, 401);
  }
  const id = c.req.param("id");
  const result = await db
    .select()
    .from(bankAccounts)
    .where(and(eq(bankAccounts.id, id), eq(bankAccounts.ownerId, ownerId)));
  return c.json({ data: result[0] || null });
});
```

Two properties to carry to `GET .../signing/:documentId/pdf`: the owner predicate
is **in the WHERE clause**, not a check after the fetch, so the bytes are never
loaded for a row the caller cannot have; and a missing row and a foreign row give
the **identical** response, so the id space is not enumerable.

---

### `apps/api/src/jobs/holosignReconcileWorker.ts` and `holosignConnectPollWorker.ts` (worker, cron)

**Analog:** `apps/api/src/jobs/indexationAlertWorker.ts`, 60 lines, the complete
file and the smallest example. Copy its whole structure: `QUEUE_NAME` constant,
the `connection` object, `new Queue`, `new Worker`, the two event handlers, the
`setup*Schedule()` export, and `export { queue, worker }` at the bottom.

**The connection object** (`indexationAlertWorker.ts:7-11`, verified):

```typescript
const connection = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};
```

**The idempotent schedule setup** (`indexationAlertWorker.ts:40-58`, verified):

```typescript
export async function setupIndexationAlertSchedule(): Promise<void> {
  const existing = await indexationAlertQueue.getRepeatableJobs();
  for (const job of existing) {
    await indexationAlertQueue.removeRepeatableByKey(job.key);
  }

  const tz = getScheduleTimezone();
  await indexationAlertQueue.add(
    "send-indexation-alerts",
    {},
    {
      repeat: { pattern: "0 9 * * *", tz },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 50 },
    }
  );

  console.log(`[IndexationAlert] Daily digest scheduled at 09:00 ${tz}`);
}
```

Remove-by-key first, then add. Without the removal, changing a pattern leaves the
old repeatable behind and both fire.

**`tz` on every repeat, with no exceptions.** Ten repeatable registrations exist
across eight modules and every one passes `tz`:

| File | Line | Pattern |
|---|---|---|
| `jobs/paymentCheckWorker.ts` | 1143, 1158, 1170 | configurable, `15 19 * * *`, `REAUTH_WARNING_CRON` |
| `jobs/sepaCollectionWorker.ts` | 690 | `CRON_PATTERN` |
| `jobs/landlordReportWorker.ts` | 209 | `0 8 * * *` |
| `jobs/bankStatementRetentionWorker.ts` | 43 | `CRON_PATTERN` |
| `jobs/healthIndexWorker.ts` | 90 | `0 6 * * *` |
| `jobs/billingReconcileWorker.ts` | 122 | `30 4 * * *` |
| `jobs/indexationAlertWorker.ts` | 51 | `0 9 * * *` |
| `services/webhookCleanup.ts` | 56 | `0 3 * * 0` |

`getScheduleTimezone()` is `apps/api/src/lib/timezone.ts:36-38` and returns
`DEFAULT_TIMEZONE`, which is `process.env.APP_TIMEZONE || "Europe/Brussels"` (:14).
The module header at `:1-12` explains the product rule and why per-entity fan-out
is future work. Do not invent a per-lease timezone here.

Also from `timezone.ts`: `ymdInZone` (:45) and `todayInZone` (:57) exist, with the
comment at `:40-44` warning against `toISOString().slice(0, 10)`. The 14-UI-SPEC's
"disabled until the next calendar day" on `askAgainButton` is a `todayInZone`
comparison, not a 24-hour subtraction.

**Registration in `index.ts`:** import at the top with the other seven
(`index.ts:39-46`), call at the bottom with a `.catch` (`index.ts:216-242`):

```typescript
setupIndexationAlertSchedule().catch((err) =>
  console.error("Failed to setup indexation alert schedule:", err)
);
```

**The BullMQ Buffer rule has no analog, because no worker has ever carried bytes.**
Nothing in `apps/api/src/jobs/` passes a Buffer. The rule stands on its own: the
queue payload carries identifiers only and the worker downloads and writes inside
the job.

---

### `packages/db/src/schema/holosign*.ts` (model, CRUD)

**Analog for the connection table:** `packages/db/src/schema/gocardlessConnections.ts`,
42 lines, verified in full. Copy its import block, the `mysqlTable(name, cols, fn)`
three-argument form with a named index, the `ownerId` with `.unique()` and
`.references(() => users.id)`, the three crypto columns, the status enum with a
`.default()`, and the trailing `connectedAt` / `lastError` / `updatedAt` trio:

```typescript
    ownerId: varchar("owner_id", { length: 255 })
      .notNull()
      .unique()
      .references(() => users.id),
    // ...
    accessTokenEncrypted: text("access_token_encrypted"),
    accessTokenIv: varchar("access_token_iv", { length: 64 }),
    accessTokenAuthTag: varchar("access_token_auth_tag", { length: 64 }),
    // ...
    status: mysqlEnum("status", ["active", "revoked", "error"]).default("active").notNull(),
    connectedAt: timestamp("connected_at").defaultNow().notNull(),
    lastError: text("last_error"),
    updatedAt: timestamp("updated_at").defaultNow().notNull(),
  },
  (table) => ({
    organisationIdx: index("gocardless_connections_organisation_idx").on(table.organisationId),
  }),
```

**Analog for the polled request table:** `packages/db/src/schema/imports.ts:12-55`,
`import_sessions`, verified. It is the only durable polled-status table in the repo.
The pieces to copy: a `mysqlEnum` status with a `.default()`, a `json("progress")`
column, the BullMQ job id on the row
(`discoveryJobId: varchar("discovery_job_id", { length: 100 })` at :46), and
`createdAt` / `updatedAt`. Note again that its iv and tag columns are
`{ length: 50 }` (:31-35) while `gocardless_connections` uses 64. Follow the 64.

**The LONGBLOB column has no analog.** `customType` appears nowhere in this repo
[verified]. The research's snippet is the whole guidance:

```typescript
import { customType } from "drizzle-orm/mysql-core";

/** LONGBLOB. Drizzle 0.36 ships no blob type for MySQL, so declare it. */
export const longblob = customType<{ data: Buffer; driverData: Buffer }>({
  dataType: () => "longblob",
});
```

**Lease fields the documents render from** (`packages/db/src/schema/leases.ts`,
verified):

```typescript
  type: mysqlEnum("type", [
    "residential_short",
    "residential_long",
    "residential_lifetime",
    "student",
    "commercial",
  ]).notNull(),                                                        // :25-31
  region: mysqlEnum("region", ["flanders", "wallonia", "brussels"]).notNull(),  // :32
```

Five types, three regions, both already present and both `notNull`, so the clause
catalogue's `(clauseId, region, leaseType)` key has a real domain to range over.
Also present: `signingDate` (:36), `monthlyRent` (:40), `baseRent` (:43),
`monthlyCharges` (:44), `chargesType` (:47), `deposit` (:50), `depositAccount`
(:51), `leaseRegistered` (:89).

**Tenant fields the signer list comes from** (`packages/db/src/schema/tenants.ts`,
verified): `firstName` (:17) and `lastName` (:18) are `notNull`, `email` (:19) is
`varchar("email", { length: 255 })` with **no** `notNull`. The UI-SPEC's claim that
a tenant with no email is a real row in this database is correct.

---

### `packages/db/sql/<holosign>.sql` (migration, batch)

**Two analogs, one per operation.**

**A new table:** `packages/db/sql/app-handoff-codes.sql`, read in full. The file is
as much comment as SQL and that is the pattern. Copy:

- A phase-tagged header naming the requirement the table serves.
- The three operator lines, verbatim in substance:
  `-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup.`,
  `-- Idempotent: safe to run more than once.`, and
  `-- Apply BEFORE deploying the code that reads the table.`
- The "Hand-written on purpose" paragraph that names both failures:
  `drizzle-kit push` throwing `TypeError: reading 'checkConstraint'` on this
  MariaDB, and `db:generate` replaying a stale 0000 baseline.
- The mirror line: "Mirrors packages/db/src/schema/<file>.ts. Keep both sides in
  step when either changes; apps/api/src/__tests__/<name>Ddl.test.ts asserts it."
- `CREATE TABLE IF NOT EXISTS`, every column with an explicit
  `CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci`, `PRIMARY KEY` and named
  `UNIQUE KEY` / `KEY` entries inside the body,
  `) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;`
- A closing `-- Verify afterwards:` block with the exact statements the operator
  runs.

Two substantive decisions that file records and which recur here:

1. **No foreign key**, on purpose, because a constraint rejected on a charset or
   collation mismatch (errno 150) makes the file unsafe to apply unattended. The
   Drizzle module still declares `.references(() => users.id)`; the DDL does not
   carry it. Decide this explicitly for each new table and write the reason down.
2. **An explicit `DEFAULT CURRENT_TIMESTAMP` on the first TIMESTAMP column**,
   because with `explicit_defaults_for_timestamp` off MariaDB otherwise adds an
   implicit `ON UPDATE CURRENT_TIMESTAMP` that silently refreshes the value on
   every UPDATE. The signing tables are updated on every status change, so this
   trap applies in full.

**An enum widened or a column added:** `packages/db/sql/formal-notice.sql`, read in
full. Every column add is
`ADD COLUMN IF NOT EXISTS <name> <type> CHARACTER SET ... COLLATE ... NULL`. The
enum comment is the rule:

```sql
-- MariaDB stores ENUM values as ordinal indexes and has no ADD VALUE, so the
-- whole list is restated with 'formal_notice' appended LAST. Restating a
-- superset in the same order keeps existing rows intact and can be re-run
-- without effect. The order must stay byte-identical to the array in
-- packages/db/src/schema/communications.ts (asserted by
-- apps/api/src/__tests__/formalNoticeDdl.test.ts).
```

If this phase logs a signing event in `communications.type`, that is an enum
restatement with the new value appended LAST, and this is the file to copy.

---

### `apps/api/src/__tests__/holosignDdl.test.ts` (test, batch)

**Analog:** `apps/api/src/__tests__/appHandoffDdl.test.ts`, read in full. It is the
mechanism that holds the hand-written SQL and the Drizzle module together, and it
is the reason the LONGBLOB column must live in the schema rather than in an inline
`sql``` fragment.

**Reading the DDL with its comments stripped** (`appHandoffDdl.test.ts:24-34`, verified):

```typescript
const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/__tests__ -> repo root
const ddlPath = resolve(here, "../../../../packages/db/sql/app-handoff-codes.sql");

const raw = readFileSync(ddlPath, "utf8");
/** The file without its comment lines, so prose cannot satisfy these checks. */
const sql = raw
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
```

Both `raw` and `sql` are kept: `sql` for the structural assertions, `raw` for the
two prose assertions at the end.

**The Drizzle side** (`appHandoffDdl.test.ts:21-22, 35`, verified):

```typescript
import { getTableConfig } from "drizzle-orm/mysql-core";
import { appHandoffCodes } from "@rentular/db";
// ...
const tableConfig = getTableConfig(appHandoffCodes);
```

`getTableConfig(...).columns.map((c) => c.name)` gives the column names and
`.indexes.map((e) => ({ name: e.config.name, unique: e.config.unique === true }))`
gives the indexes. Column types are checked with `column.getSQLType()`, which is
how the LONGBLOB `customType` gets asserted:
`expect(column.getSQLType().toLowerCase()).toBe("longblob")`.

**The seven assertions, all of which transfer** (`appHandoffDdl.test.ts:87-170`, verified):

1. the DDL declares exactly the columns the Drizzle table has, both directions,
2. the digest columns are `CHAR(64)` on both sides,
3. the same indexes, with the same ones unique, matched by name,
4. additive only: `expect(sql).not.toMatch(/\bDROP\b/i)` and the same for
   `TRUNCATE`, `DELETE`, `RENAME`, `ALTER`,
5. idempotent, and no `ON UPDATE`, no `FOREIGN KEY`, no `ENUM`,
6. the first TIMESTAMP column carries an explicit `DEFAULT CURRENT_TIMESTAMP`,
7. the prose assertions: `expect(raw).toMatch(/mysqldump/)` and
   `expect(raw).toMatch(/Idempotent/)`.

Assertions 4 and 5 need adjusting, not dropping: the signing tables **do** carry
enums, so the `/\bENUM\b/i` prohibition becomes the enum-order assertion from
`formalNoticeDdl.test.ts:42-57` instead ("restates the enum exactly as the Drizzle
schema has it" and "appends the new value last and nowhere else"). If the phase
also adds columns to an existing table, `/\bALTER\b/i` has to allow
`ALTER TABLE ... ADD COLUMN IF NOT EXISTS`, which is what
`formalNoticeDdl.test.ts:58-71` does ("is additive only: no DROP, TRUNCATE, DELETE
or RENAME" and "guards every column add with IF NOT EXISTS so it can be re-run").

---

### `packages/db/src/connection.ts` (modified)

**No analog.** The file is 78 lines and was read in full. `createDb()` at `:67-71`
creates the pool as a local and hands it straight to `drizzleMysql`:

```typescript
function createDb() {
  const pool = mysql.createPool(buildPoolOptions(process.env));
  applyUtcSession(pool as unknown as PoolLike);
  return drizzleMysql(pool, { schema, mode: "default" });
}
```

The pool handle is not retained and not exported. The module's exports are
`UTC_SESSION_SQL`, `buildPoolOptions`, `applyUtcSession` and `getDb` only
[verified by reading the file].

So the binary-protocol blob write the research recommends needs a deliberate change
here: either retain and export the pool, or add a narrow
`insertDocumentBytes()` helper inside `packages/db` so the raw pool does not leak.
Either way it is a decision with a test (`lib/__tests__/dbUtcSession.test.ts`
already covers the UTC session contract this file carries) and not something a task
stumbles into. If the planner declines to touch it, the Drizzle text-protocol path
works provided `max_allowed_packet` clears roughly 8.1 MB, and the plan must record
which path was chosen next to the number the operator verified.

---

### `apps/api/src/services/leaseText.ts` and `keyReceiptText.ts` (service, pure transform)

**Analog:** `apps/api/src/services/formalNoticeText.ts`, 463 lines. The header is
the contract and should be restated in the new modules' own words
(`formalNoticeText.ts:1-10`, verified):

```typescript
/**
 * The words and the money of a formal notice of default for rent arrears.
 *
 * This module is pure: no database, no pdfkit, no filesystem, no clock. Every
 * fact it needs is a parameter, the letter date included, so a letter is
 * reproducible from its stored inputs. The interest formula arrives as a
 * function for the same reason: services/paymentFollowUp.ts owns the formula
 * but importing it would pull in the database and start the e-mail queue
 * worker.
 */
```

"The interest formula arrives as a function" is the generalisable move: a
dependency that would drag in the database is injected as a parameter rather than
imported.

**The import block, which is the repo's formatting contract**
(`formalNoticeText.ts:12-22`, verified):

```typescript
import {
  formatCountry,
  formatEur,
  formatHouseNumber,
  formatLongDate,
  formatMonthYear,
  formatShortDate,
  letterLanguage,
  type LetterLanguage,
} from "../lib/belgianFormat";
import type { LetterBlock, LetterDocument } from "../lib/letterDocument";
```

Exported from `apps/api/src/lib/belgianFormat.ts` [verified by grep]:
`LetterLanguage` (:7), `MONTH_NAMES` (:9), `letterLanguage` (:25), `formatEur` (:31),
`formatIndexValue` (:38), `formatShortDate` (:43), `formatMonthName` (:49),
`formatLongDate` (:57), `formatMonthYear` (:69), `formatCountry` (:76),
`formatHouseNumber` (:88). dd/mm/yyyy and the Belgian decimal comma are solved
here. Do not reach for `toLocaleString`.

**The four-language dictionary** (`formalNoticeText.ts:212`, verified):

```typescript
export const FORMAL_NOTICE_COPY: Record<LetterLanguage, FormalNoticeCopy> = {
```

`LetterLanguage` is `"nl" | "fr" | "de" | "en"` (`belgianFormat.ts:7`), so
`Record<LetterLanguage, T>` makes a missing language a compile error. That is the
cheapest four-language guard available and it should key the clause catalogue too.

**Typed, documented domain interfaces, not loose records**
(`formalNoticeText.ts:32-51`, verified): `PostalParty`, `FormalNoticeArrearsRow`,
`FormalNoticeTotals`, each with a doc comment naming the units ("`/** YYYY-MM */`",
"`/** YYYY-MM-DD */`", "`/** Every amount the letter claims, in cents-rounded euro. */`").
The project's `...Params` / `...Result` / `...Options` suffix convention is visible
across this file.

**No analog for the clause verdict matrix.** `formalNoticeText.ts` has one document
shape with no regional branching. A table keyed by `(clauseId, region, leaseType)`
returning `{ verdict, text, reason }` is new. What the analog does give is the
return-shape discipline and the `Record<LetterLanguage, T>` guard.

---

### `apps/api/src/services/holosignSend.ts` (service, orchestration)

**Analog:** `apps/api/src/services/formalNotice.ts`. It imports `renderLetterPdf`
at `:37`, calls it at `:368` (`const pdf = await renderLetterPdf(letter.document);`)
and returns a discriminated result the route unwraps with `if (!result.ok)`.

**A note for the test plan.** `apps/api/src/services/__tests__/formalNotice.test.ts:51-53`
partially mocks the renderer module while delegating to the real implementation:

```typescript
    renderLetterPdf: (...args: unknown[]) => {
      // records the call, then
      return actual.renderLetterPdf(...args);
    },
```

That is the pattern for asserting "the anchors came from the pass that produced
these bytes" without stubbing the renderer out entirely.

---

### `apps/api/src/routes/holosign.ts` (controller, request-response)

**Analog:** `apps/api/src/routes/gocardless.ts`. Verified route shape:

| Route | Line | Holosign counterpart |
|---|---|---|
| `GET /status` | 150 | `GET /connection` |
| `GET /creditor` | 199 | none |
| `GET /connect` | 215 | `POST /connect` |
| `GET /connect/callback` | 250 | **none.** The account-request flow has no redirect carrying state |
| `POST /disconnect` | 301 | `POST /disconnect` |

Both `/status` (:174) and `/disconnect` (:321) end by returning
`getConnectionStatus(userId)`, so the browser always re-reads the projection rather
than trusting a locally mutated copy.

**Do not copy `lib/bankOAuthState.ts`.** It is a signed state JWT for a redirect,
and the Holosign account-request flow has no redirect. The three callback
exemptions in `index.ts:124-132` exist for exactly that JWT pattern and the
Holosign routes need none of them. Correlation is the request id in our own table.

**Validation:** `@hono/zod-validator`. `routes/leases.ts:2` imports it and every
body-taking route uses `zValidator("json", schema)` with
`c.req.valid("json")`. `routes/payments.ts:1568-1576` shows the inline-schema form
for a single-use body. Bound every string with `.min`/`.max` matching the column
width, as `routes/tenants.ts:34-36` does with the comment "The bounds are the
column widths, so an oversized value is a 400 and never a truncated row."

---

### S1, the connect card (component, polled request-response)

**Analog:** `apps/web/components/GoCardlessConnectionCard.tsx`, 220 lines, read in
full. **The 14-UI-SPEC line numbers for this file have drifted; the real ones are
below.**

**Component signature and i18n namespace** (`:43-51`, verified):

```typescript
export function GoCardlessConnectionCard({ apiUrl, onStatus }: {
  apiUrl: string;
  onStatus?: (status: GoCardlessSetupStatus | null) => void;
}) {
  const t = useTranslations("settings.goCardlessConnect");
  const [status, setStatus] = useState<GoCardlessSetupStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
```

Two separate flags: `loading` for the first fetch (which renders the `Loader2`) and
`busy` for an action in flight (which renders a small spinner inside the button).
14-UI-SPEC's "Never both at once" rule is this split.

**The fetch** (`:55-68`, verified):

```typescript
  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`${apiUrl}/api/v1/gocardless/status`, { credentials: "include" });
      const json = res.ok ? await res.json() : null;
      setStatus(json?.data ?? null);
      onStatus?.(json?.data ?? null);
    } catch {
      setStatus(null);
      onStatus?.(null);
    } finally {
      setLoading(false);
    }
  }, [apiUrl, onStatus]);
```

`credentials: "include"` on every call, `json?.data ?? null`, and a `catch` that
sets null rather than throwing. The API base arrives as an `apiUrl` prop, not from
`process.env` inside the component.

**Card and loading** (`:125-135`, verified):

```tsx
    <Card>
      <CardHeader>
        <CardTitle>{t("title")}</CardTitle>
        <CardDescription>{t("intro")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {loading ? (
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        ) : !status ? (
          <p className="text-sm text-muted-foreground">{t("connectError")}</p>
```

**Corrected line numbers for the values 14-UI-SPEC.md cites:**

| Value | 14-UI-SPEC says | Actually at | Exact text |
|---|---|---|---|
| `CardContent` padding stack | n/a | **131** | `className="space-y-4"` |
| first-mount loader | 133 (correct) | **133** | `<Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />` |
| status dot, conditional | 134 | **139** | `` className={`inline-block h-2.5 w-2.5 rounded-full ${status.configured ? "bg-green-500" : "bg-red-500"}`} `` |
| green dot, connected | 144 | **151** | `<span className="inline-block h-2.5 w-2.5 rounded-full bg-green-500" />` |
| amber dot | n/a | **188** | `<span className="inline-block h-2.5 w-2.5 rounded-full bg-amber-500" />` |
| `space-y-3` inner stack | 129 | **149** and **186** | `<div className="space-y-3">` |
| `font-mono` organisation id | 150 | **162** | `<span className="font-mono">{connection.organisationId}</span>` |
| in-button spinner | n/a | **204** | `{busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}` |
| `window.confirm` | 108 (correct) | **108** | `if (!window.confirm(t("disconnectConfirm"))) return;` |

The `h-2.5 w-2.5` dot and the `space-y-3` stack are both real; only the line
numbers moved. 14-UI-SPEC is right that line 108's `window.confirm` is the older
pattern and must not be copied: use `AlertDialog`.

---

### S2, the signing card and its rows (component)

**Analog:** `apps/web/components/leases/FormalNotice.tsx`, 338 lines, read in full.
**Two of 14-UI-SPEC's claims about this file need correcting. See Corrections.**

**The letter rows, which are the document rows' model** (`:209-213`, verified):

```tsx
                  <li key={letter.tenantId} className="rounded-lg border p-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex min-w-0 items-center gap-2 text-sm">
```

The row is **`rounded-lg border p-2`**, not `p-3`. `gap-2` inside, `text-sm` for the
label. `flex-wrap` is what keeps the row from overflowing when the badge and the
button both sit on it.

**The muted explanatory block** (`:193`, verified):

```tsx
            <div className="space-y-1 rounded-lg bg-muted p-3">
```

This is where `p-3` actually lives in this file, and it is the model for the S2
empty-state block. One caveat the planner should know: it sits inside
`FormalNoticeDialog`, not inside `FormalNoticeCard`, so "FormalNotice.tsx uses the
same muted block for its explanatory copy" is true of the file but not of the card.

A second `p-3` block is at `:232`:
`<p className="rounded-lg bg-sky-50 p-3 text-sm text-sky-900 dark:bg-sky-900/30 dark:text-sky-100">`.
Note the `dark:` classes. The theme is light-only
(`apps/web/app/globals.css:51` repeats the light variables inside
`@media (prefers-color-scheme: dark)` and `:88`/`:101` set `color-scheme: light`
[verified]), so those `dark:` classes are dead weight in this file and must not be
copied into new code, which 14-UI-SPEC already forbids.

**The card itself** (`:303-337`, verified). It has **no `CardHeader`, no `CardTitle`
and no `CardDescription`**:

```tsx
    <Card>
      <CardContent className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2">
          <FileText className="mt-0.5 h-5 w-5 text-muted-foreground" />
          <div>
            <p className="font-semibold">{t("cardTitle")}</p>
            <p className="text-sm text-muted-foreground">{t("cardDescription")}</p>
          </div>
        </div>
        <Button type="button" variant="outline" size="sm" className="shrink-0" onClick={() => setOpen(true)}>
```

This is where `gap-3 p-4` comes from. S2 needs a header with a `CardTitle` and
`CardDescription` (per 14-UI-SPEC's focal-point table), so take the **header from
`GoCardlessConnectionCard.tsx:126-130`** and the **rows from `FormalNotice.tsx:209-230`**.
That is a two-analog assembly, not one file copied.

**The download helper to copy and extend** (`:62-81`, verified):

```typescript
/**
 * Save a base64 PDF as a file. The API hands the bytes over inside JSON, so
 * there is no response to stream: the base64 is decoded here, wrapped in a
 * Blob and handed to a synthetic anchor. The object URL is always revoked, or
 * the bytes stay alive for the rest of the browser session.
 */
export function downloadPdf(filename: string, base64: string): void {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  const url = URL.createObjectURL(new Blob([bytes], { type: "application/pdf" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.rel = "noopener";
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
```

`downloadBlob(filename, blob)` is lines 72 to 80 with the base64 decode removed and
the `Blob` taken as a parameter. Keep `a.rel = "noopener"`, the
`appendChild`/`click`/`remove` trio and the deferred `revokeObjectURL`.

**Card placement on the lease page** (`apps/web/app/(dashboard)/leases/[id]/page.tsx:422-437`,
verified):

```tsx
      {data && (
        <>
          <ReminderMuteCard leaseId={leaseId} mute={data.mute} nextDueDate={data.nextDueDate} canEdit onChanged={reload} />
          <FormalNoticeCard
            leaseId={leaseId}
            label={[data.lease.propertyName, data.lease.tenantName].filter(Boolean).join(", ")}
            onChanged={reload}
          />
        </>
      )}

      <ManualMarksCard
```

`FormalNoticeCard` ends at 436 and `ManualMarksCard` starts at 439, so the signing
card goes between them inside the same `data && (<>...</>)` fragment. Note that
`ManualMarksCard` is **outside** that fragment, so "inside the same block" means
after `FormalNoticeCard` and before the closing `</>`.

---

### S3 and S3b, the send dialogs (component)

**Analog:** `FormalNoticeDialog`, `apps/web/components/leases/FormalNotice.tsx:87-301`.
Props: `{ open, onOpenChange, leaseId, label, onChanged }` (:87-92, verified).
`DialogFooter className="gap-2"` at `:278`. The result stack and the per-letter
download button at `:219` are the model for a per-document action.

**The route radio group:** `apps/web/components/PaymentMethodRadioGroup.tsx:51-64`,
verified:

```tsx
    <RadioGroup value={value} onValueChange={onChange} className="space-y-4">
      {/* ... */}
          <RadioGroupItem value="gocardless" id="pm-gocardless" />
          <Label htmlFor="pm-gocardless" className="cursor-pointer font-medium">
```

Each `RadioGroupItem` carries an `id` and a `Label` with a matching `htmlFor`, with
`cursor-pointer` on the label. Imports are from `@/components/ui/radio-group` and
`@/components/ui/label` (:4-5).

**The clause toggle:** `apps/web/app/(dashboard)/leases/page.tsx:1220-1234`, verified.
14-UI-SPEC's citation of line 1222 is correct (`role="switch"` is on that line):

```tsx
                <button
                  type="button"
                  role="switch"
                  aria-checked={priorPaymentsSettled}
                  aria-label={t("priorPaymentsSettled")}
                  onClick={() => setPriorPaymentsSettled(!priorPaymentsSettled)}
                  className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                    priorPaymentsSettled ? "bg-primary" : "bg-muted"
                  }`}
                >
                  <span
                    className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                      priorPaymentsSettled ? "translate-x-6" : "translate-x-1"
```

The track `h-6 w-11` is at **1226** and the knob at **1232**. There are four
instances of this toggle in that file (track classes at 1226, 1263, 1490, 1510) and
two `role="switch"` buttons (1222, 1486), so the pattern is established rather than
one-off. The surrounding row is
`flex items-center justify-between gap-4 rounded-lg border border-input px-4 py-3`
(:1215) with a `text-sm font-medium` label and a `text-xs text-muted-foreground`
help line, which is the clause row's layout.

**The connect confirmation:** `apps/web/components/CancelMandateDialog.tsx:64-86`,
verified. Imports the eight `AlertDialog*` parts (:8-15) and nests them
`AlertDialog > AlertDialogContent > AlertDialogHeader > {Title, Description}` then
`AlertDialogFooter > {AlertDialogCancel, AlertDialogAction}`, with
`disabled={cancelling}` on both actions while in flight.

**The repeatable key and meter rows have no analog.** `grep` finds no
add-row/remove-row list anywhere in `apps/web`. 14-UI-SPEC settles the shape itself
and is the authority. The one piece it borrows is real: the icon-button treatment,
at `apps/web/app/(dashboard)/settings/page.tsx:1521` (14-UI-SPEC says 1518):

```tsx
                              <Button variant="outline" size="icon" className="text-muted-foreground hover:text-destructive">
                                <Trash2 className="h-4 w-4" />
                              </Button>
```

In the settings file that button is wrapped in an `AlertDialogTrigger asChild`
(:1519-1520). 14-UI-SPEC deliberately drops the confirmation for an unsaved row,
which is a stated departure and not a mistake.

**The date input:** `apps/web/components/LocaleDateInput.tsx`. Verified props
(:13-25): `value` ("Controlled ISO value (yyyy-mm-dd)"), `defaultValue`,
`onChange: (iso: string) => void`, `required`, `disabled`, `className`, `id`, `name`
("When set, a hidden native date input carries this name for FormData"). The
handover date uses the controlled `value` + `onChange` form. Display formatting
comes from `apps/web/lib/dateLocale.ts`: `formatDate` (:83), `localeDateOrder` (:42),
`isoToDisplay` (:52), `displayToIso` (:60), `datePlaceholder` (:74).

**The drop zone:** `apps/web/components/enableBanking/EnableBankingWizard.tsx:440-470`,
verified. 14-UI-SPEC's "440-468" is one line short at the end and its "`:450`" for
the dashed border is one off:

```tsx
      <div
        onDragOver={(e) => { e.preventDefault(); setDragging(true); }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => { e.preventDefault(); setDragging(false); onFile(e.dataTransfer.files?.[0]); }}
        className={`flex flex-col items-center gap-2 rounded-xl border-2 border-dashed p-6 text-center text-sm transition-colors ${
          dragging ? "border-primary bg-primary/5" : "border-muted-foreground/30"
        }`}
      >
        {fileName ? <FileKey className="h-8 w-8 text-green-600" /> : <Upload className="h-8 w-8 text-muted-foreground" />}
        <p>{fileName ? t("s4.fileChosen", { name: fileName }) : t("s4.drop")}</p>
        <label className="cursor-pointer text-primary underline underline-offset-4">
          {t("s4.pick")}
          <input
            type="file"
            className="sr-only"
            accept=".pem,.key,application/x-pem-file,text/plain"
            onChange={(e) => onFile(e.target.files?.[0])}
          />
        </label>
```

Exact line numbers: the container opens at **440**, the three drag handlers at
441 to 450, the `border-2 border-dashed ... rounded-xl p-6` class at **451**, the
icon ternary at **455**, and the `input type="file" className="sr-only"` at
**460-461** inside a `label` at **457**. The `accept` becomes
`"application/pdf,.pdf"` and the chosen-file icon stays
`text-muted-foreground` (14-UI-SPEC drops the `text-green-600` on purpose, because
accent is reserved).

**S4, the reconnect banner:** `apps/web/components/BankReauthBanner.tsx:95-99`,
verified:

```tsx
            role="alert"
            // ...
                : "flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
```

`role="alert"` at 95 and the amber banner classes at 99, exactly as 14-UI-SPEC says.

---

### Design tokens, every one re-verified

All values 14-UI-SPEC declares were checked against the files it names. Every one
holds.

| Token | File and line | Value |
|---|---|---|
| card radius | `apps/web/components/ui/card.tsx:12` | `rounded-2xl border border-border/60 bg-card text-card-foreground shadow-soft` |
| button radius and weight | `apps/web/components/ui/button.tsx:8` | `rounded-xl text-sm font-semibold` |
| button `default` variant | `button.tsx:12-13` | `bg-green-pill text-navy shadow-sm hover:brightness-105 ...` |
| button `outline` variant | `button.tsx:16-17` | `border border-navy/25 bg-white text-navy hover:border-navy/40 hover:bg-accent` |
| `size="icon"` | `button.tsx:24` | `h-10 w-10` |
| `.bg-green-pill` | `apps/web/app/globals.css:109-111` | `linear-gradient(90deg, hsl(var(--brand-lime)) 0%, hsl(var(--brand-green)) 100%)` |
| badge `default` | `apps/web/components/ui/badge.tsx:12-13` | `border-transparent bg-tint-green text-green-dark hover:bg-tint-green/80` |
| badge `secondary` | `badge.tsx:14-15` | `border-transparent bg-tint-blue text-navy` |
| badge `destructive` | `badge.tsx:16-17` | `border-transparent bg-red-100 text-red-700` |
| badge `outline` | `badge.tsx:18` | `border-border bg-white text-foreground` |
| badge base | `badge.tsx:7` | `rounded-full border px-2.5 py-0.5 text-xs font-semibold` |
| label weight | `apps/web/components/ui/label.tsx:10` | `text-sm font-medium leading-none peer-disabled:...` |
| `--primary` | `globals.css:33` | `110 61% 42%` |
| `--destructive` | `globals.css:41` | `0 84% 60%` |
| `--muted` / `--muted-foreground` | `globals.css:37-38` | `214 35% 95%` / `215 16% 45%` |
| `--border` | `globals.css:43` | `214 32% 90%` |
| `--background` / `--card` | `globals.css:27, 29` | `214 60% 98%` / `0 0% 100%` |
| `--brand-navy` | `globals.css:12` | `217 78% 20%` |
| `--tint-green` | `globals.css:19` | `100 60% 94%` |
| light-only theme | `globals.css:50-51, 88, 101` | the dark media query repeats the light vars; `color-scheme: light` twice |
| `components.json` | whole file | `style: "default"`, `baseColor: "slate"`, `cssVariables: true`, `rsc: true`, **no `registries` key** |
| vendored primitives | `apps/web/components/ui/` | exactly 19 files; **no `switch.tsx`**, no `form.tsx`, no `progress.tsx` |

The 19 files are: `alert-dialog`, `alert`, `badge`, `button`, `card`, `dialog`,
`dropdown-menu`, `input`, `label`, `radio-group`, `select`, `separator`, `sheet`,
`skeleton`, `sonner`, `table`, `tabs`, `textarea`, `tooltip`. Every primitive
14-UI-SPEC lists is present, so "no new shadcn component is installed" is achievable
as written.

**Settings tab:** `apps/web/app/(dashboard)/settings/page.tsx:946` (14-UI-SPEC says 945):

```tsx
        <TabsList className="grid w-full grid-cols-2 md:grid-cols-7 mb-6">
```

Seven columns today, eight after this phase. A second, unrelated `TabsList` is at
`:1099` (`className="w-fit"`); do not confuse them.

**First-mount skeletons:** `settings/page.tsx:926-931` (14-UI-SPEC says 928):

```tsx
        <div className="space-y-4">
          <Skeleton className="h-10 w-full max-w-md" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
```

---

### `apps/web/messages/{en,nl,fr,de}/common.json` (config, i18n)

All four are **exactly 2169 lines** today [verified by `wc -l`], which is itself a
useful before-and-after check: the four line counts should stay equal after the
`signing.*` namespace lands.

**The SIG-08 banned-wording glob returns nothing today, as 14-UI-SPEC claims**
[verified]:

```
grep -rinE "qualified|gekwalificeerd|qualifi[ée]e?|qualifiziert|\bQES\b" \
  apps/web/messages/ apps/api/src/services/
```

Zero matches. The test passes from its first commit and can only be broken by new
copy, exactly as 14-UI-SPEC says.

**Analog for the test:** `apps/api/src/__tests__/i18n-completeness.test.ts`, verified.
Extend it rather than writing a new harness. Its three helpers are what the new
assertions need:

```typescript
// process.cwd() is apps/api when run via pnpm --filter=api
const MESSAGES_DIR = join(process.cwd(), "../web/messages");
const LOCALES = ["en", "nl", "fr", "de"] as const;

function loadMessages(locale: string): Record<string, unknown> {
  const raw = readFileSync(join(MESSAGES_DIR, locale, "common.json"), "utf-8");
  return JSON.parse(raw);
}

function flattenKeys(obj: Record<string, unknown>, prefix = ""): string[] { /* recursive, returns sorted */ }
```

The parity assertion to copy for `signing.*` (`i18n-completeness.test.ts:44-54`):

```typescript
    const enComm = enKeys.filter((k) => k.startsWith("communications"));
    for (const locale of ["nl", "fr", "de"] as const) {
      const localeComm = keysByLocale[locale].filter((k) => k.startsWith("communications"));
      const missingInLocale = enComm.filter((k) => !localeComm.includes(k));
      const extraInLocale = localeComm.filter((k) => !enComm.includes(k));
      expect(missingInLocale, `${locale} missing keys vs en`).toEqual([]);
      expect(extraInLocale, `${locale} extra keys vs en`).toEqual([]);
    }
```

Swap `"communications"` for `"signing"`, and add the non-empty assertion the file
already has at `:38-43`. The "no placeholder left untranslated" rule and the
em-dash and banned-wording greps are new assertions in the same file.

---

## Shared Patterns

### Authentication and authorisation
**Source:** `apps/api/src/index.ts:100-143`, `apps/api/src/lib/routeAuth.ts`,
`apps/api/src/lib/propertyAccess.ts`
**Apply to:** every new API route except the webhook

The global chain, in order (`index.ts:100-119`, verified): `cors` with
`credentials: true`, then the `shouldSkipCsrf`-guarded `csrf()`, then
`authMiddleware`, then `bearerRateLimit`, then `bearerAuditLog`, then per-prefix
`requireAuth` and `requireWriteScope`. A new router mounted under a protected
prefix inherits all of it. The Holosign routes need no callback exemption, unlike
the three at `:124-132`.

### Ownership check before any read
**Source:** commit `431f8c2` on `apps/api/src/routes/bankAccounts.ts`
**Apply to:** every `:id` route this phase adds, above all the PDF stream

`and(eq(table.id, id), eq(table.ownerId, ownerId))` in the WHERE clause, with an
identical response for a missing row and a foreign row. Never fetch then check.

### Error handling and logging
**Source:** project CLAUDE.md, `apps/api/src/routes/payments.ts:1619-1622`,
`apps/api/src/routes/properties.ts`
**Apply to:** every new route, service and worker

`try`/`catch` around the database and provider calls, a bracketed context prefix
(`[Holosign]`), and fail fast with no in-memory fallback. The one place to be
careful is secrets in error objects. `stripe.ts:33-37` is the precedent:

```typescript
/**
 * Only the message. A Stripe error object carries the bearer token in
 * err.response.request.options.headers, so it must never be logged whole.
 */
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));
```

A Holosign error object can carry the landlord's key the same way. Log
`message(err)`, never `err`.

### Belgian formatting
**Source:** `apps/api/src/lib/belgianFormat.ts` (API),
`apps/web/lib/dateLocale.ts` (web)
**Apply to:** every date and amount in a generated document and in the new UI

API side: `formatEur`, `formatLongDate`, `formatShortDate`, `formatMonthYear`,
`letterLanguage`. Web side: `formatDate` only, never `toLocaleDateString`.

### Scheduling
**Source:** `apps/api/src/lib/timezone.ts:36-38`
**Apply to:** both new workers

`repeat: { pattern, tz: getScheduleTimezone() }`. Ten existing registrations, zero
exceptions.

### Webhook dedupe
**Source:** `apps/api/src/routes/stripe.ts:39-46` and `:117-137`,
`packages/db/src/schema/webhookEvents.ts`
**Apply to:** the Holosign webhook

Insert first with `status: "processing"`, treat a duplicate key as an
acknowledged repeat, namespace `event_id` as `holosign:<id>` because the unique
index is global across providers.

**The duplicate-key helper is deliberately duplicated in this repo, four times**
[verified by `grep -rn "ER_DUP_ENTRY"`]: `routes/stripe.ts:43`,
`services/bankStatementImporter.ts:44`, `services/sepaCollection.ts:314` and
`services/gocardlessWebhook.ts:89`. The last carries the reason in its own doc
comment: "Mirrors isDuplicateKeyError in services/bankStatementImporter.ts (not
imported across services for six lines)." So **write a fifth local copy with the
same kind of mirror comment** rather than extracting a shared helper, which would
be a refactor this phase did not ask for. Take the richer two-branch form, which
`stripe.ts:43-46` does not have:

```typescript
function isDuplicateKeyError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { code?: string; message?: string };
  if (e.code === "ER_DUP_ENTRY") return true;
  return typeof e.message === "string" && e.message.includes("Duplicate entry");
}
```

mysql2 surfaces the condition both on `.code` and in the message, and the two
newer copies accept either.

---

## Conventions

Derived with `gsd-tools verify conventions --derive`, the same deterministic module
`bm-code-reviewer` runs. Three scopes, because the monorepo's halves genuinely
differ.

**`apps/api/src`** (where most of this phase lands):

| Axis | Dominant | Share | Entropy | Status |
|---|---|---|---|---|
| file-name casing | `camel` | 98.5% (129 / 131) | 0.114 | named contract |
| identifier casing | `camel` | 98.9% (782 / 791) | 0.090 | named contract |
| export style | `esm` | 100% (118 / 118) | 0.000 | named contract |
| import style | `esm` | 99.2% (120 / 121) | 0.069 | named contract |

**`packages/db`**:

| Axis | Dominant | Share | Entropy | Status |
|---|---|---|---|---|
| file-name casing | `camel` | 96.7% (29 / 30) | 0.211 | named contract |
| identifier casing | `camel` | 4 samples | n/a | insufficient data |
| export style | `esm` | 100% (30 / 30) | 0.000 | named contract |
| import style | `esm` | 100% (28 / 28) | 0.000 | named contract |

**`apps/web`**:

| Axis | Dominant | Share | Entropy | Status |
|---|---|---|---|---|
| file-name casing | none | 46% (`camel` 46, `Pascal` 45, other 5, `kebab` 4) | 0.718 | **contested hotspot** |
| identifier casing | none | 57.5% (`camel` 104, `Pascal` 72, `CONSTANT` 5) | 0.714 | **contested hotspot** |
| export style | `esm` | 99.0% (97 / 98) | 0.082 | named contract |
| import style | `esm` | 100% (90 / 90) | 0.000 | named contract |

### Contested hotspots (author's choice)

**`apps/web` file-name and identifier casing is an intentional split, not drift.**
React component files are PascalCase (`GoCardlessConnectionCard.tsx`,
`LocaleDateInput.tsx`, `BankReauthBanner.tsx`) and everything else is camelCase
(`lib/dateLocale.ts`, `lib/useBillingStatus.ts`), with the App Router's own
`kebab-case` directories (`bank-connections`, `app/(dashboard)/leases/[id]`) on top.
Project CLAUDE.md states this split verbatim. Each directory is internally
consistent; the repo-wide number is contested only because the measurement pools
three populations. This is the same shape as the plugin's own prototype split, the
CJS/SDK dual resolver where `bin/lib/**` is CJS `module.exports`/`require` and
`sdk/src/**` is ESM `export`/`import`: each half consistent per directory,
contested only in aggregate. **Match the local directory's style and do not
"normalise" either side.** For this phase: new files in
`apps/web/components/` and `apps/web/components/leases/` are PascalCase, new files
in `apps/web/lib/` are camelCase, and nothing under `apps/web/app/` changes name.

**The 1 CJS import in `apps/api/src` is not a convention.** It is three `require()`
calls in one file: `apps/api/src/lib/gocardless.ts:96`, `:97` and `:444`. The last
is inside `verifyWebhookSignature`, which this phase copies. **Copy the algorithm,
not the `require`.** Use `import { createHmac, timingSafeEqual } from "node:crypto"`
at the top, as `lib/encryption.ts:1` and `lib/pontoSignature.ts:16` do.

Naming, from project CLAUDE.md and confirmed by the derivation: named exports
throughout (`export const holosignRouter = new Hono()`,
`export async function ...`), camelCase functions and exported constants,
PascalCase types and interfaces, uppercase for environment-derived constants
(`QUEUE_NAME`, `HOLOSIGN_FILE_MAX`), and the `...Options` / `...Params` /
`...Result` / `...Settings` suffixes. Default export only for a Next.js page.

---

## Corrections to Upstream Citations

The three the orchestrator flagged, re-verified, plus five more found while
reading.

| # | Claim | Source | Verified value |
|---|---|---|---|
| 1 | `FormalNotice.tsx` letter rows are `p-3` | 14-UI-SPEC, Spacing exceptions | **`p-2`.** The row at `FormalNotice.tsx:209` is `rounded-lg border p-2`. `p-3` in that file is the muted block at **:193** (`space-y-1 rounded-lg bg-muted p-3`) and the sky note at **:232** |
| 2 | `GoCardlessConnectionCard.tsx` lines 129, 134, 144, 150 | 14-UI-SPEC, Spacing / Typography / Color | **Drifted.** `space-y-3` is at **149** and **186**; the loader at **133**; the conditional dot at **139**; the green dot at **151**; the `font-mono` id at **162**. The amber dot, uncited, is at **188**. The classes themselves are all correct |
| 3 | The tenant email check is "one `@` and a dot in the domain" | 14-UI-SPEC, connect confirmation | **`z.string().email()`.** `apps/api/src/routes/tenants.ts:21` inside `createTenantSchema`, and it is **required** there, not optional. The column is nullable (`tenants.ts:19`), so a null email is a legacy or imported row rather than something the create route allows. The client-side rule in the dialog may still be shallow, but it must not be justified by this citation |
| 4 | `PAGE_WIDTH = 595.28` is "already a constant in `pdfLetter.ts`" | 14-RESEARCH, Pattern 1 | **Only `PAGE_HEIGHT` exists**, at `pdfLetter.ts:43`. There is no `PAGE_WIDTH` anywhere in `apps/api/src` [grep verified]. The new entry point has to declare it |
| 5 | "`eleven` existing crons / eleven repeatable registrations" | 14-RESEARCH, Pattern 5 and Standard Stack | **Ten** `repeat: {}` registrations across **eight** modules. All ten pass `tz`. The list is in the worker assignment above |
| 6 | `c.req.text()` is at `stripe.ts:118`; the insert is at `:117-137`; the dedupe helper at `:43` | 14-RESEARCH, Pattern 6 and Code Examples | The raw read is at **:94**. The insert block is at **:117-137** (comment at 117, `try` at 119) and the helper at **:43**, both correct |
| 7 | `toConnectionStatus` reads `row.encryptedKey` | 14-RESEARCH, Code Examples | The real field is **`row.accessTokenEncrypted`** (`gocardlessConnections.ts:45`). The snippet is illustrative for Holosign, but the GoCardless status enum is `["active", "revoked", "error"]` with no `reconnect_required`, so the Holosign enum is genuinely wider and not a copy |
| 8 | The page-count regex is `/\/Type\s*\/Page[^s]/g` | 14-RESEARCH, Pattern 1 | The real one is `/\/Type\s*\/Page(?![s])/g`, a negative lookahead rather than a character class (`pdfLetter.test.ts:51-53`). The difference matters on the last `/Type /Page` in a file |

Two more, not errors but worth the planner knowing:

- **`FormalNoticeCard` has no `CardHeader`.** 14-UI-SPEC's S2 focal-point table
  assumes a `CardTitle` and `CardDescription`. Those come from
  `GoCardlessConnectionCard.tsx:126-130`, not from `FormalNotice.tsx`. S2 is a
  two-analog assembly.
- **`FormalNotice.tsx:232` contains `dark:` classes** in a light-only app. Do not
  carry them forward; 14-UI-SPEC already forbids a dark variant on any new string.

---

## No Analog Found

Files with nothing close enough in this codebase. The planner should use
14-RESEARCH.md's patterns and the primitives named here, and should expect these
tasks to be the slow ones.

| File | Role | Data Flow | Reason, and what to build it from |
|---|---|---|---|
| `apps/api/src/lib/holosignUpload.ts` | utility | file-I/O | No PDF is read anywhere in this repo and no merge library exists. Build from 14-RESEARCH Pattern 2 and the pdf-lib docs. `pdfkit` draws the appended page; `pdf-lib` only loads, counts, measures and concatenates |
| the multipart half of the upload route | controller | file-I/O | `c.req.formData()` appears in no route. `routes/inbound.ts` gives the `bodyLimit` and the raw-bytes read only. Build the parse from 14-RESEARCH Pattern 3 |
| `apps/api/src/lib/holosignAnchors.ts` | utility | transform | No geometry conversion exists. Build from the `pdfLetter.ts` constants and the pinned spec's `ApiField` (page 1-based) and `ApiSigner.order` (0-based) |
| the LONGBLOB column | model | CRUD | `customType` appears nowhere in this repo. First use. Also means `getSQLType()` in the DDL parity test is checking something no other test has checked |
| the webhook replay window | controller | event-driven | No timestamped signature exists here. GoCardless's has no timestamp; Stripe's tolerance lives inside the SDK. The `t=,v1=` parse and the window check are new |
| the clause verdict matrix | service | transform | `formalNoticeText.ts` has one document and no regional branching. A `(clauseId, region, leaseType) -> {verdict, text, reason}` table is new. Only the `Record<LetterLanguage, T>` guard transfers |
| the repeatable key and meter rows | component | request-response | No add-row list exists in `apps/web`. 14-UI-SPEC settles the shape; the only borrowed piece is the icon-button treatment at `settings/page.tsx:1521` |
| the mysql2 pool handle | config | CRUD | `packages/db/src/connection.ts` does not retain or export it. A deliberate, tested change, not an incidental one |

---

## Metadata

**Analog search scope:** `apps/api/src/{lib,routes,services,jobs,scripts,__tests__}`,
`packages/db/src/{schema,connection.ts}`, `packages/db/sql/`,
`apps/web/{components,components/ui,components/leases,components/enableBanking,lib,app/(dashboard),messages}`,
`apps/api/package.json`, `apps/web/components.json`, `apps/web/app/globals.css`,
`apps/api/vitest.config.ts`, and `git show 431f8c2`.

**Files read in full:** `lib/letterDocument.ts`, `lib/encryption.ts`,
`lib/pdfLetter.ts`, `lib/csrfPolicy.ts`, `lib/timezone.ts`,
`lib/gocardlessConnections.ts`, `routes/stripe.ts`, `routes/webhooks.ts`,
`routes/inbound.ts`, `jobs/indexationAlertWorker.ts`,
`packages/db/src/connection.ts`, `packages/db/src/schema/gocardlessConnections.ts`,
`packages/db/src/schema/webhookEvents.ts`, `packages/db/sql/app-handoff-codes.sql`,
`packages/db/sql/formal-notice.sql`, `apps/api/src/__tests__/appHandoffDdl.test.ts`,
`apps/web/components.json`.

**Files read in part (targeted ranges):** `lib/enableBanking.ts`,
`lib/gocardless.ts`, `lib/belgianFormat.ts`, `lib/routeAuth.ts`,
`lib/propertyAccess.ts`, `lib/pontoSignature.ts`, `services/formalNoticeText.ts`,
`routes/payments.ts`, `routes/leases.ts`, `routes/tenants.ts`,
`routes/gocardless.ts`, `index.ts`, `lib/__tests__/pdfLetter.test.ts`,
`__tests__/i18n-completeness.test.ts`, `__tests__/formalNoticeDdl.test.ts`,
`packages/db/src/schema/{leases,tenants,imports}.ts`, and on the web side
`GoCardlessConnectionCard.tsx`, `leases/FormalNotice.tsx`, `BankReauthBanner.tsx`,
`CancelMandateDialog.tsx`, `PaymentMethodRadioGroup.tsx`, `LocaleDateInput.tsx`,
`enableBanking/EnableBankingWizard.tsx`, `ui/{card,button,badge,label}.tsx`,
`app/globals.css`, `app/(dashboard)/settings/page.tsx`,
`app/(dashboard)/leases/page.tsx`, `app/(dashboard)/leases/[id]/page.tsx`.

**Environment facts confirmed:** `pdftotext` at `/usr/bin/pdftotext`; vitest config
is `include: ["src/**/__tests__/**/*.test.ts"]`, `environment: "node"`,
`testTimeout: 10000`; the four locale catalogues are 2169 lines each; the
banned-wording grep returns zero matches today.

**Pattern extraction date:** 2026-12-26
