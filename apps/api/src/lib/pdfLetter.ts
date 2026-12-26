/**
 * Drawing a LetterDocument on A4 pages.
 *
 * This is the only module in the repo that imports pdfkit, so page size,
 * margins, fonts and pagination are decided in exactly one place. It knows
 * nothing about leases or arrears: it places the blocks of a LetterDocument
 * and breaks tables across pages.
 *
 * Two things here are load-bearing and easy to lose:
 *
 * - The letter fonts are the committed Liberation Sans TTFs, registered with
 *   registerFont. The built-in Helvetica is single-byte WinAnsi and corrupts
 *   any name outside Latin-1 silently, with no exception and no warning. A
 *   formal notice ends up in a court file, so a mangled tenant name is not a
 *   cosmetic bug.
 * - Every string is normalised to NFC inside the one draw helper. A
 *   decomposed accent (an "e" followed by a combining grave) renders as
 *   garbage even with an embedded font, and web form input from macOS
 *   clients arrives decomposed.
 *
 * The font directory is resolved from this module's own location, never from
 * process.cwd(): production runs tsx from src/, the tsup bundle lives in
 * dist/, and PM2's cwd is not a contract. No request value, tenant name or
 * lease id reaches a filesystem path here.
 */

import { existsSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import PDFDocument from "pdfkit";
import type { LetterLanguage } from "./belgianFormat";
import type { LetterBlock, LetterDocument } from "./letterDocument";

const REGULAR_TTF = "LiberationSans-Regular.ttf";
const BOLD_TTF = "LiberationSans-Bold.ttf";

/** Relative to this module: tsx from src/lib, the tsup bundle in dist, flat. */
const FONT_DIR_CANDIDATES = ["../../assets/fonts", "../assets/fonts", "./assets/fonts"];

const BODY = "letter-body";
const BOLD = "letter-bold";

/** A4 in PostScript points. */
const PAGE_HEIGHT = 841.89;
/**
 * The other A4 side, exported because a signature anchor has to carry the
 * page it was measured against: a percentage without its denominator is not
 * a coordinate.
 */
export const PAGE_WIDTH = 595.28;

const MARGIN_TOP = 57;
const MARGIN_BOTTOM = 57;
const MARGIN_LEFT = 71;
const MARGIN_RIGHT = 71;

const CONTENT_WIDTH = 453;
const CONTENT_RIGHT = MARGIN_LEFT + CONTENT_WIDTH;
const BOTTOM_LIMIT = PAGE_HEIGHT - MARGIN_BOTTOM;

/** The right-hand window of a Belgian envelope: 115 mm across, 50 mm down. */
const ADDRESSEE_X = 326;
const ADDRESSEE_Y = 142;
const ADDRESSEE_WIDTH = 227;

/** The body never starts higher than this, whatever the postal blocks do. */
const MIN_BODY_Y = 227;

const SENDER_SIZE = 9.5;
const ADDRESSEE_SIZE = 11;
const DATE_SIZE = 10.5;
const SUBJECT_SIZE = 11;
const BODY_SIZE = 10.5;
const TABLE_SIZE = 10;
const FOOTER_SIZE = 9;

const BLOCK_GAP = 8;
const RULE_WIDTH = 0.5;
const AMOUNT_VALUE_WIDTH = 120;
/** Closing line, room for a pen, name: a signature block needs this much. */
const SIGNATURE_HEIGHT = 96;
const SIGNATURE_SPACE = 54;
/** The pen box of a signature field: wide enough to sign, inside the margin. */
const SIGNATURE_BOX_WIDTH = 200;
/** Between the signer's name and the top of the box below it. */
const SIGNATURE_BOX_GAP = 6;

const HEADING_SIZE: Record<1 | 2, number> = { 1: 14, 2: 12 };

/** Smaller than this on either side is not a page anyone can sign. */
const MIN_PAGE_SIDE = 300;

/**
 * One signature box, as the pass that drew it measured it.
 *
 * `page` is 1-based, like the signing provider's own field page. `yPt` is the
 * top edge of the box measured from the top of the page, which is pdfkit's
 * own origin, so there is no axis flip anywhere downstream. The page size
 * travels with the anchor because the conversion to percent must divide by
 * the page the box was actually placed on, never by a module constant.
 */
export interface SignatureAnchor {
  signerKey: string;
  page: number;
  xPt: number;
  yPt: number;
  widthPt: number;
  heightPt: number;
  pageWidthPt: number;
  pageHeightPt: number;
}

let cachedFontDir: string | null = null;

/** Precomposed form, so a combining accent never reaches the font. */
export function normaliseLetterText(text: string): string {
  return text.normalize("NFC");
}

function candidateList(): string[] {
  const fromEnv = process.env.FORMAL_NOTICE_FONT_DIR;
  // Only an absolute path: a relative one would depend on the working
  // directory, which is exactly what this resolver exists to avoid.
  return fromEnv && isAbsolute(fromEnv) ? [fromEnv, ...FONT_DIR_CANDIDATES] : [...FONT_DIR_CANDIDATES];
}

/**
 * The directory holding both letter TTFs. Candidates are tried in order and
 * the first directory holding both files wins; the error names every path
 * tried, because the only way this fails is a deployment that did not ship
 * the assets, and the message is the whole diagnosis.
 */
export function resolveFontDir(candidates?: string[]): string {
  const explicit = candidates !== undefined;
  if (!explicit && cachedFontDir) return cachedFontDir;

  const here = dirname(fileURLToPath(import.meta.url));
  const tried: string[] = [];
  for (const candidate of explicit ? candidates : candidateList()) {
    const dir = isAbsolute(candidate) ? candidate : join(here, candidate);
    tried.push(dir);
    if (existsSync(join(dir, REGULAR_TTF)) && existsSync(join(dir, BOLD_TTF))) {
      if (!explicit) cachedFontDir = dir;
      return dir;
    }
  }
  throw new Error(`[FormalNotice] letter font not found. Tried: ${tried.join(", ")}`);
}

export interface RenderLetterOptions {
  /** Off only for tests that read the page dictionaries. */
  compress?: boolean;
}

type Doc = PDFKit.PDFDocument;

/** The one place a string reaches the font. */
function draw(doc: Doc, text: string, x: number, y: number, options: PDFKit.Mixins.TextOptions): void {
  doc.text(normaliseLetterText(text), x, y, options);
}

function fontFor(bold: boolean | undefined): string {
  return bold ? BOLD : BODY;
}

/** Start a new page when `height` would not fit above the bottom margin. */
function ensureSpace(doc: Doc, height: number): void {
  if (doc.y + height > BOTTOM_LIMIT) doc.addPage();
}

function rule(doc: Doc, y: number, right: number = CONTENT_RIGHT): void {
  doc
    .save()
    .lineWidth(RULE_WIDTH)
    .moveTo(MARGIN_LEFT, y)
    .lineTo(right, y)
    .stroke()
    .restore();
}

function drawParagraph(doc: Doc, block: Extract<LetterBlock, { kind: "paragraph" }>): void {
  doc.font(fontFor(block.bold)).fontSize(BODY_SIZE);
  draw(doc, block.text, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH, align: "left" });
}

function drawAmounts(doc: Doc, block: Extract<LetterBlock, { kind: "amounts" }>): void {
  doc.fontSize(BODY_SIZE);
  const labelWidth = CONTENT_WIDTH - AMOUNT_VALUE_WIDTH - 8;
  for (const row of block.rows) {
    doc.font(fontFor(row.bold));
    const lineHeight = doc.currentLineHeight() + 3;
    ensureSpace(doc, lineHeight + (row.bold ? 6 : 0));
    if (row.bold) {
      rule(doc, doc.y);
      doc.y += 4;
    }
    const top = doc.y;
    draw(doc, row.label, MARGIN_LEFT, top, { width: labelWidth, lineBreak: false });
    draw(doc, row.value, CONTENT_RIGHT - AMOUNT_VALUE_WIDTH, top, {
      width: AMOUNT_VALUE_WIDTH,
      align: "right",
      lineBreak: false,
    });
    doc.y = top + lineHeight;
  }
}

function drawTable(doc: Doc, block: Extract<LetterBlock, { kind: "table" }>): void {
  const widths = block.columns.map((column) => (column.widthPercent / 100) * CONTENT_WIDTH);
  const offsets: number[] = [];
  let x = MARGIN_LEFT;
  for (const width of widths) {
    offsets.push(x);
    x += width;
  }

  const drawHeader = (): void => {
    doc.font(BOLD).fontSize(TABLE_SIZE);
    const top = doc.y;
    block.columns.forEach((column, i) => {
      draw(doc, column.header, offsets[i]!, top, {
        width: widths[i]! - 6,
        align: column.align,
        lineBreak: false,
      });
    });
    const bottom = top + doc.currentLineHeight() + 3;
    rule(doc, bottom);
    doc.y = bottom + 4;
  };

  doc.font(BOLD).fontSize(TABLE_SIZE);
  const headerHeight = doc.currentLineHeight() + 7;
  ensureSpace(doc, headerHeight + 20);
  drawHeader();

  doc.font(BODY).fontSize(TABLE_SIZE);
  for (const row of block.rows) {
    const height =
      Math.max(
        ...row.map((cell, i) =>
          doc.heightOfString(normaliseLetterText(cell), { width: widths[i]! - 6 }),
        ),
      ) + 3;
    if (doc.y + height > BOTTOM_LIMIT) {
      doc.addPage();
      drawHeader();
      doc.font(BODY).fontSize(TABLE_SIZE);
    }
    const top = doc.y;
    row.forEach((cell, i) => {
      draw(doc, cell, offsets[i]!, top, {
        width: widths[i]! - 6,
        align: block.columns[i]?.align ?? "left",
        lineBreak: false,
      });
    });
    doc.y = top + height;
  }
}

function drawSignature(doc: Doc, block: Extract<LetterBlock, { kind: "signature" }>): void {
  doc.font(BODY).fontSize(BODY_SIZE);
  ensureSpace(doc, SIGNATURE_HEIGHT);
  draw(doc, block.closing, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
  doc.y += SIGNATURE_SPACE;
  draw(doc, block.name, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
}

function drawHeading(doc: Doc, block: Extract<LetterBlock, { kind: "heading" }>): void {
  doc.font(BOLD).fontSize(HEADING_SIZE[block.level]);
  const height = doc.heightOfString(normaliseLetterText(block.text), { width: CONTENT_WIDTH });
  // A heading at the foot of a page belongs to what follows it, not to what
  // is above it, so it moves with its section.
  ensureSpace(doc, height + BLOCK_GAP + doc.currentLineHeight());
  draw(doc, block.text, MARGIN_LEFT, doc.y, {
    width: CONTENT_WIDTH,
    align: block.level === 1 ? "center" : "left",
  });
}

/**
 * A numbered article: its number and title on one bold line, its paragraphs
 * beneath. The title never ends a page on its own.
 */
function drawArticle(doc: Doc, block: Extract<LetterBlock, { kind: "article" }>): void {
  const title = block.title === "" ? block.number : `${block.number} ${block.title}`;

  doc.font(BOLD).fontSize(BODY_SIZE);
  const titleHeight = doc.heightOfString(normaliseLetterText(title), { width: CONTENT_WIDTH });

  doc.font(BODY).fontSize(BODY_SIZE);
  const lineHeight = doc.currentLineHeight();
  const first = block.paragraphs[0];
  const firstHeight =
    first === undefined ? 0 : doc.heightOfString(normaliseLetterText(first), { width: CONTENT_WIDTH });
  // Keep the title with the opening of its first paragraph. A paragraph taller
  // than a few lines is allowed to break: demanding all of it would push a
  // long article onto a fresh page and leave the previous one half empty.
  ensureSpace(doc, titleHeight + BLOCK_GAP + Math.min(firstHeight, lineHeight * 3));

  doc.font(BOLD).fontSize(BODY_SIZE);
  draw(doc, title, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
  doc.y += BLOCK_GAP;

  doc.font(BODY).fontSize(BODY_SIZE);
  block.paragraphs.forEach((paragraph, i) => {
    if (i > 0) doc.y += BLOCK_GAP;
    draw(doc, paragraph, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH, align: "left" });
  });
}

/**
 * The boxes a signing provider places its fields on.
 *
 * The anchor of a box can only be taken here, from doc.y at the moment the
 * box is reserved, and from the page count at that same moment. Anything
 * re-derived later is a guess about a layout that has already happened.
 */
function drawSignatureFields(
  doc: Doc,
  block: Extract<LetterBlock, { kind: "signatureFields" }>,
  anchors?: SignatureAnchor[],
): void {
  doc.font(BODY).fontSize(BODY_SIZE);
  const intro = block.intro ?? "";
  const introHeight =
    intro === ""
      ? 0
      : doc.heightOfString(normaliseLetterText(intro), { width: CONTENT_WIDTH }) + BLOCK_GAP;
  // The whole block first: a signature page split between two sheets reads
  // like a different document was stapled on.
  ensureSpace(doc, introHeight + block.signers.length * SIGNATURE_HEIGHT);

  if (intro !== "") {
    draw(doc, intro, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
    doc.y += BLOCK_GAP;
  }

  for (const signer of block.signers) {
    // Belt and braces for a block too tall for any single page: the row-level
    // check never fires once the block-level one above has succeeded, because
    // both measure a row as SIGNATURE_HEIGHT.
    ensureSpace(doc, SIGNATURE_HEIGHT);
    const rowTop = doc.y;

    doc.font(BODY).fontSize(BODY_SIZE);
    draw(doc, signer.roleLabel, MARGIN_LEFT, rowTop, { width: CONTENT_WIDTH });
    doc.font(BOLD).fontSize(BODY_SIZE);
    draw(doc, signer.name, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });

    const boxTop = doc.y + SIGNATURE_BOX_GAP;
    anchors?.push({
      signerKey: signer.signerKey,
      page: doc.bufferedPageRange().count,
      xPt: MARGIN_LEFT,
      yPt: boxTop,
      widthPt: SIGNATURE_BOX_WIDTH,
      heightPt: SIGNATURE_SPACE,
      pageWidthPt: PAGE_WIDTH,
      pageHeightPt: PAGE_HEIGHT,
    });
    rule(doc, boxTop + SIGNATURE_SPACE, MARGIN_LEFT + SIGNATURE_BOX_WIDTH);
    doc.y = rowTop + SIGNATURE_HEIGHT;
  }
}

function drawBlock(doc: Doc, block: LetterBlock, anchors?: SignatureAnchor[]): void {
  switch (block.kind) {
    case "paragraph":
      drawParagraph(doc, block);
      return;
    case "table":
      drawTable(doc, block);
      return;
    case "amounts":
      drawAmounts(doc, block);
      return;
    case "signature":
      drawSignature(doc, block);
      return;
    case "heading":
      drawHeading(doc, block);
      return;
    case "article":
      drawArticle(doc, block);
      return;
    case "signatureFields":
      drawSignatureFields(doc, block, anchors);
      return;
  }
}

/**
 * A closing paragraph and the signature belong together: a signature standing
 * alone on a last page looks like a different document was stapled on. When
 * the two do not fit, the page break goes before the paragraph.
 */
function keepSignatureWithParagraph(doc: Doc, block: LetterBlock, next: LetterBlock | undefined): void {
  if (block.kind !== "paragraph" || next?.kind !== "signature") return;
  doc.font(fontFor(block.bold)).fontSize(BODY_SIZE);
  const height = doc.heightOfString(normaliseLetterText(block.text), { width: CONTENT_WIDTH });
  if (doc.y + height + BLOCK_GAP + SIGNATURE_HEIGHT > BOTTOM_LIMIT) doc.addPage();
}

function drawPostalBlocks(doc: Doc, document: LetterDocument): number {
  let senderBottom = MARGIN_TOP;
  if (document.senderLines.length > 0) {
    doc.font(BODY).fontSize(SENDER_SIZE);
    draw(doc, document.senderLines.join("\n"), MARGIN_LEFT, MARGIN_TOP, {
      width: CONTENT_WIDTH,
      lineGap: 1,
    });
    senderBottom = doc.y;
  }
  let addresseeBottom = ADDRESSEE_Y;
  if (document.addresseeLines.length > 0) {
    doc.font(BODY).fontSize(ADDRESSEE_SIZE);
    draw(doc, document.addresseeLines.join("\n"), ADDRESSEE_X, ADDRESSEE_Y, {
      width: ADDRESSEE_WIDTH,
      lineGap: 1,
    });
    addresseeBottom = doc.y;
  }
  return Math.max(Math.max(senderBottom, addresseeBottom) + 28, MIN_BODY_Y);
}

/** "2 / 3" in the bottom margin, only on a letter of more than one page. */
function drawPageNumbers(doc: Doc): void {
  const range = doc.bufferedPageRange();
  if (range.count < 2) return;
  for (let i = 0; i < range.count; i++) {
    doc.switchToPage(range.start + i);
    // Writing inside the bottom margin would otherwise trigger a new page.
    const bottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    doc.font(BODY).fontSize(FOOTER_SIZE);
    doc.text(`${i + 1} / ${range.count}`, MARGIN_LEFT, PAGE_HEIGHT - MARGIN_BOTTOM + 20, {
      width: CONTENT_WIDTH,
      align: "center",
      lineBreak: false,
    });
    doc.page.margins.bottom = bottom;
  }
}

function drawLetter(doc: Doc, document: LetterDocument, anchors?: SignatureAnchor[]): void {
  if ((document.layout ?? "letter") === "contract") {
    // No sender block, no address window, no subject line: the agreement
    // starts with its own title at the top margin.
    doc.y = MARGIN_TOP;
  } else {
    doc.y = drawPostalBlocks(doc, document);

    if (document.placeAndDate !== "") {
      doc.font(BODY).fontSize(DATE_SIZE);
      draw(doc, document.placeAndDate, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
      doc.y += BLOCK_GAP + 6;
    }

    doc.font(BOLD).fontSize(SUBJECT_SIZE);
    draw(doc, document.subject, MARGIN_LEFT, doc.y, { width: CONTENT_WIDTH });
    doc.y += BLOCK_GAP;
  }

  document.blocks.forEach((block, i) => {
    keepSignatureWithParagraph(doc, block, document.blocks[i + 1]);
    drawBlock(doc, block, anchors);
    doc.y += BLOCK_GAP;
  });

  // Anchors were collected in the loop above, before switchToPage moves the
  // cursor off the page that was being drawn. Do not run this any earlier.
  drawPageNumbers(doc);
}

/**
 * The letter as PDF bytes. The buffer is only complete after the "end" event,
 * so this has to be awaited: a zero-byte or truncated PDF means it was not.
 */
export async function renderLetterPdf(
  document: LetterDocument,
  opts: RenderLetterOptions = {},
): Promise<Buffer> {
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
}

/**
 * The same letter, plus the signature boxes this pass placed.
 *
 * A separate entry point on purpose: renderLetterPdf has four production call
 * sites, one of which ends up in a court file, and none of them needs
 * anchors. The page count is read before doc.end(), while the buffered pages
 * still exist.
 */
export async function renderSignableLetterPdf(
  document: LetterDocument,
  opts: RenderLetterOptions = {},
): Promise<{ bytes: Buffer; anchors: SignatureAnchor[]; pageCount: number }> {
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
  doc.font(BODY);

  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", () => resolve());
    doc.on("error", (err: Error) => reject(err));
  });

  const anchors: SignatureAnchor[] = [];
  drawLetter(doc, document, anchors);
  const pageCount = doc.bufferedPageRange().count;
  doc.end();
  await done;
  return { bytes: Buffer.concat(chunks), anchors, pageCount };
}

/** A signature page appended to a document this renderer did not draw. */
export interface SignaturePageContent {
  language: LetterLanguage;
  title: string;
  intro: string;
  signers: Array<{ signerKey: string; roleLabel: string; name: string }>;
  footer?: string;
}

/**
 * One signature page at the size of the document it will be appended to.
 *
 * Self-contained on purpose: an uploaded PDF is not A4, so the geometry here
 * comes from the given page size, never from the A4 module constants. The
 * fonts and the NFC guarantee are the same ones the letters use, because the
 * names on this page are the names on the agreement.
 */
export async function renderSignaturePagePdf(
  content: SignaturePageContent,
  opts: { size?: [number, number]; compress?: boolean } = {},
): Promise<{ bytes: Buffer; anchors: SignatureAnchor[] }> {
  const requested = opts.size;
  const usable =
    requested !== undefined && requested[0] >= MIN_PAGE_SIDE && requested[1] >= MIN_PAGE_SIDE;
  const pageWidth = usable ? requested![0] : PAGE_WIDTH;
  const pageHeight = usable ? requested![1] : PAGE_HEIGHT;

  const fontDir = resolveFontDir();
  const doc = new PDFDocument({
    size: [pageWidth, pageHeight],
    margins: { top: MARGIN_TOP, bottom: MARGIN_BOTTOM, left: MARGIN_LEFT, right: MARGIN_RIGHT },
    info: { Title: content.title },
    compress: opts.compress !== false,
    bufferPages: true,
    autoFirstPage: true,
  });
  doc.registerFont(BODY, join(fontDir, REGULAR_TTF));
  doc.registerFont(BOLD, join(fontDir, BOLD_TTF));
  doc.font(BODY);

  const chunks: Buffer[] = [];
  doc.on("data", (chunk: Buffer) => chunks.push(chunk));
  const done = new Promise<void>((resolve, reject) => {
    doc.on("end", () => resolve());
    doc.on("error", (err: Error) => reject(err));
  });

  const contentWidth = pageWidth - MARGIN_LEFT - MARGIN_RIGHT;
  const bottomLimit = pageHeight - MARGIN_BOTTOM;
  const boxWidth = Math.min(SIGNATURE_BOX_WIDTH, contentWidth);
  const anchors: SignatureAnchor[] = [];

  doc.y = MARGIN_TOP;
  doc.font(BOLD).fontSize(SUBJECT_SIZE);
  draw(doc, content.title, MARGIN_LEFT, doc.y, { width: contentWidth });
  doc.y += BLOCK_GAP;

  doc.font(BODY).fontSize(BODY_SIZE);
  if (content.intro !== "") {
    draw(doc, content.intro, MARGIN_LEFT, doc.y, { width: contentWidth });
    doc.y += BLOCK_GAP;
  }

  const footer = content.footer ?? "";
  doc.font(BODY).fontSize(FOOTER_SIZE);
  const footerHeight =
    footer === ""
      ? 0
      : doc.heightOfString(normaliseLetterText(footer), { width: contentWidth }) + BLOCK_GAP;

  doc.font(BODY).fontSize(BODY_SIZE);
  const nameHeight = doc.currentLineHeight() * 2 + SIGNATURE_BOX_GAP;
  const signerCount = Math.max(content.signers.length, 1);
  // Everything has to land on this one page: the rows share what is left
  // after the title, the intro and the footer, and shrink rather than spill.
  const rowHeight = Math.min(SIGNATURE_HEIGHT, (bottomLimit - doc.y - footerHeight) / signerCount);
  const boxHeight = Math.min(SIGNATURE_SPACE, rowHeight - nameHeight);
  if (boxHeight <= 0) {
    throw new Error(
      `[SignaturePage] ${content.signers.length} signers do not fit on one ${Math.round(pageWidth)} by ${Math.round(pageHeight)} point page`,
    );
  }

  for (const signer of content.signers) {
    const rowTop = doc.y;
    doc.font(BODY).fontSize(BODY_SIZE);
    draw(doc, signer.roleLabel, MARGIN_LEFT, rowTop, { width: contentWidth });
    doc.font(BOLD).fontSize(BODY_SIZE);
    draw(doc, signer.name, MARGIN_LEFT, doc.y, { width: contentWidth });

    const boxTop = doc.y + SIGNATURE_BOX_GAP;
    anchors.push({
      signerKey: signer.signerKey,
      page: 1,
      xPt: MARGIN_LEFT,
      yPt: boxTop,
      widthPt: boxWidth,
      heightPt: boxHeight,
      pageWidthPt: pageWidth,
      pageHeightPt: pageHeight,
    });
    doc
      .save()
      .lineWidth(RULE_WIDTH)
      .moveTo(MARGIN_LEFT, boxTop + boxHeight)
      .lineTo(MARGIN_LEFT + boxWidth, boxTop + boxHeight)
      .stroke()
      .restore();
    doc.y = rowTop + rowHeight;
  }

  if (footer !== "") {
    doc.font(BODY).fontSize(FOOTER_SIZE);
    draw(doc, footer, MARGIN_LEFT, doc.y, { width: contentWidth });
  }

  doc.end();
  await done;
  return { bytes: Buffer.concat(chunks), anchors };
}
