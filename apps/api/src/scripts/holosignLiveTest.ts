/**
 * One real document through the live Holosign API, end to end.
 *
 *   pnpm --filter @rentular/api exec tsx src/scripts/holosignLiveTest.ts            # draft only
 *   pnpm --filter @rentular/api exec tsx src/scripts/holosignLiveTest.ts --send     # draft, then send
 *   pnpm --filter @rentular/api exec tsx src/scripts/holosignLiveTest.ts --send-existing <id>
 *   pnpm --filter @rentular/api exec tsx src/scripts/holosignLiveTest.ts --void <id>
 *   pnpm --filter @rentular/api exec tsx src/scripts/holosignLiveTest.ts --status <id>
 *   pnpm --filter @rentular/api exec tsx src/scripts/holosignLiveTest.ts --download <id> <path>
 *
 * Why this exists. Everything in 14-PROVIDER-FACTS.md was the provider's own
 * agent describing its own system: no endpoint of it had been exercised. The
 * unit tests all run against test doubles, so they prove our side of the
 * contract and nothing about theirs. The parts that can only be learned from a
 * real send are whether the provider accepts our multipart shape, whether it
 * accepts field coordinates as percentages measured from the top left, and
 * whether a signature actually lands on the box we drew. That last one is the
 * reason this is worth real quota: the provider's own two documents contradict
 * each other on whether out-of-range coordinates are even validated.
 *
 * There is no sandbox. Holosign publishes one server and labels it Production,
 * so a test here is a real document on a real account and it consumes real
 * quota. Hence: a draft by default, and nothing is sent without --send.
 *
 * Every party below is invented, exactly as in leaseSample.ts, so no real
 * tenant's data can reach the provider. The signer addresses are deliberately
 * the account owner's own, plus-tagged, so the only person who receives a
 * signing request is the person who asked for the test.
 */

import { randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import { HolosignClient } from "../lib/holosign";
import { assertFieldsWithinPage, holosignFieldsFrom } from "../lib/holosignAnchors";
import { renderSignableLetterPdf } from "../lib/pdfLetter";
import { buildResidentialLease } from "../services/leaseText";
import { signerKeyFor, type LeaseParty } from "../services/leaseDocumentTypes";

/** Where the signing requests go. Both are the account owner, plus-tagged. */
const SIGNER_EMAIL = {
  landlord: "jnuyens+holosign-landlord@gmail.com",
  tenant: "jnuyens+holosign-tenant@gmail.com",
} as const;

function landlord(): LeaseParty {
  return {
    role: "landlord",
    signerKey: signerKeyFor("landlord", 0),
    firstName: "Hendrik",
    lastName: "Beeckman",
    secondGivenName: "Jozef",
    email: SIGNER_EMAIL.landlord,
    addressLines: ["Lange Leemstraat 7", "2018 Antwerpen"],
    domicile: "Lange Leemstraat 7, 2018 Antwerpen",
    nationalRegister: "66.08.23-567.89",
    birthDate: "1966-08-23",
    birthPlace: "Mechelen",
    companyName: null,
    enterpriseNumber: null,
  };
}

/** The glyph-carrying name, kept because a dropped glyph shows here first. */
function tenant(): LeaseParty {
  return {
    role: "tenant",
    signerKey: signerKeyFor("tenant", 0),
    firstName: "Ma\u0142gorzata",
    lastName: "Wi\u015bniewska",
    secondGivenName: "Zofia",
    email: SIGNER_EMAIL.tenant,
    addressLines: ["Paardenmarkt 18", "2000 Antwerpen"],
    domicile: "Paardenmarkt 18, 2000 Antwerpen",
    nationalRegister: "92.04.18-345.67",
    birthDate: "1992-04-18",
    birthPlace: "Gdansk",
    companyName: null,
    enterpriseNumber: null,
  };
}

function client(): HolosignClient {
  const key = process.env.HOLOSIGN_PLATFORM_API_KEY;
  if (!key) {
    console.error("[HolosignLiveTest] HOLOSIGN_PLATFORM_API_KEY is not set");
    process.exit(2);
  }
  return new HolosignClient(key);
}

async function buildPdf(): Promise<{
  bytes: Buffer;
  fields: ReturnType<typeof holosignFieldsFrom>;
  pageCount: number;
}> {
  const built = buildResidentialLease({
    region: "flanders",
    leaseType: "residential_long",
    language: "nl",
    landlord: landlord(),
    tenants: [tenant()],
    premises: {
      addressLines: ["Lange Leemstraat 7, bus 3", "2018 Antwerpen"],
      description: "Appartement op de tweede verdieping met twee slaapkamers en een terras.",
      permittedActivity: null,
      epcCertificateDate: "2024-03-19",
      epcIndex: "168 kWh/m2",
      metersKind: "individual",
      meters:
        "elektriciteit 541234567 met EAN 541448800000012345, aardgas 598765432 met EAN 541448800000054321",
    },
    money: {
      monthlyRent: 1150,
      monthlyCharges: 100,
      chargesType: "fixed",
      chargesBreakdown: "onderhoud gemeenschappelijke delen, lift, poetsdienst",
      chargesAllocation: "volgens de quotiteiten van de basisakte",
      chargesCommon: "lift, traphal, tuinonderhoud",
      chargesPrivate: "water, elektriciteit, aardgas",
      quotities: "85/1000",
      deposit: 2300,
      depositAccount: "BE68 5390 0754 7034",
      paymentDay: 5,
      referenceRent: "de indicatieve huurprijs van de Vlaamse huurschatter",
    },
    signingDate: "2026-12-28",
    startDate: "2027-01-01",
    endDate: "2035-12-31",
    documentDate: "2026-12-28",
    selectedClauseIds: [],
    clauseInputs: {},
  });

  if (!built.ok) {
    console.error("[HolosignLiveTest] the lease refused to build:", JSON.stringify(built));
    process.exit(3);
  }

  const { bytes, anchors, pageCount } = await renderSignableLetterPdf(built.document);
  const fields = holosignFieldsFrom(anchors);
  // The same gate the send service runs. A box off the page must never reach
  // the provider, whatever the provider does or does not validate.
  assertFieldsWithinPage(fields, pageCount);
  return { bytes, fields, pageCount };
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  if (argv[0] === "--status") {
    const doc = await client().getDocument(argv[1]);
    console.log(JSON.stringify(doc, null, 2));
    return;
  }

  if (argv[0] === "--send-existing") {
    const sent = await client().sendDocument({ documentId: argv[1], idempotencyKey: randomUUID() });
    console.log(`[HolosignLiveTest] send returned status ${sent.status}, sent_at ${sent.sent_at}`);
    console.log(`[HolosignLiveTest] expires_at ${sent.expires_at}`);
    if (sent.status !== "sending") {
      console.log(
        `[HolosignLiveTest] NOTE: the spec says a 202 here always carries the non-terminal "sending". It carried "${sent.status}".`,
      );
    }
    return;
  }

  if (argv[0] === "--void") {
    const doc = await client().voidDocument({ documentId: argv[1], idempotencyKey: randomUUID() });
    console.log(`[HolosignLiveTest] voided ${doc.id}, status ${doc.status}`);
    return;
  }

  if (argv[0] === "--download") {
    const bytes = await client().downloadDocument(argv[1]);
    writeFileSync(argv[2], bytes);
    console.log(
      `[HolosignLiveTest] wrote ${bytes.length} bytes to ${argv[2]}, header ${bytes
        .subarray(0, 5)
        .toString("latin1")}`,
    );
    return;
  }

  const { bytes, fields, pageCount } = await buildPdf();
  console.log(`[HolosignLiveTest] pdf: ${bytes.length} bytes, ${pageCount} pages`);
  for (const f of fields) {
    console.log(
      `[HolosignLiveTest] field ${f.signer_key}: page ${f.page} of ${pageCount}, ` +
        `x ${f.x}% y ${f.y}% w ${f.width}% h ${f.height}%`,
    );
  }

  const metadata = {
    name: `TEST huurovereenkomst Rentular ${new Date().toISOString().slice(0, 10)}`,
    signers: [
      { key: signerKeyFor("landlord", 0), name: "Hendrik Jozef Beeckman", email: SIGNER_EMAIL.landlord, order: 0 },
      {
        key: signerKeyFor("tenant", 0),
        name: "Ma\u0142gorzata Zofia Wi\u015bniewska",
        email: SIGNER_EMAIL.tenant,
        order: 1,
      },
    ],
    fields,
  };

  const hs = client();
  const draft = await hs.createDocument({
    pdf: bytes,
    fileName: "test-huurovereenkomst.pdf",
    metadata,
    idempotencyKey: randomUUID(),
  });
  console.log(`[HolosignLiveTest] created draft ${draft.id}, status ${draft.status}`);
  console.log(`[HolosignLiveTest] signers: ${draft.signers.map((s) => `${s.email} (${s.id})`).join(", ")}`);

  if (!argv.includes("--send")) {
    console.log("[HolosignLiveTest] draft only. Re-run with --send to send it for signing.");
    return;
  }

  const sent = await hs.sendDocument({ documentId: draft.id, idempotencyKey: randomUUID() });
  console.log(`[HolosignLiveTest] send returned status ${sent.status}, sent_at ${sent.sent_at}`);
  console.log(`[HolosignLiveTest] expires_at ${sent.expires_at}`);
  if (sent.status !== "sending") {
    console.log(
      `[HolosignLiveTest] NOTE: the spec says a 202 here always carries the non-terminal "sending". It carried "${sent.status}".`,
    );
  }
  console.log(`[HolosignLiveTest] document id: ${draft.id}`);
}

main().catch((err) => {
  console.error("[HolosignLiveTest] threw:", err);
  process.exit(1);
});
