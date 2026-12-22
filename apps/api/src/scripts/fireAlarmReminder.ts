/**
 * Ask every tenant on an active lease to test their smoke alarms, in the
 * tenant's own language, and to replace a replaceable battery.
 *
 *   pnpm --filter @rentular/api exec tsx src/scripts/fireAlarmReminder.ts [--owner <id> | --all-owners] [--apply]
 *
 * A script rather than a job on purpose. The recurring annual version is a
 * phase 15 requirement (NTF-08) and is not written yet; this is the one-off
 * delivery for a fixed date, so it must run on m1 without a deploy and without
 * restarting the API.
 *
 * Default is a dry run: nothing is sent and nothing is written without
 * --apply. The dry run is also how the operator finds the owner ids, which is
 * why it is allowed without a scope flag.
 *
 * Owner scoping: --apply has to name its landlord, either one --owner <id> or
 * --all-owners. These emails go to tenants on a landlord's behalf, and no
 * landlord pressed a button, so the scope is never implied. Each mail leaves
 * through the SMTP settings of its own lease's owner, and carries that
 * landlord's own address as Reply-To, because the copy tells the tenant to
 * contact their landlord. A landlord with no row in smtp_settings sends
 * through the platform transport instead, which means the mail arrives from
 * the Rentular address; the report counts that per owner so the operator knows
 * before applying.
 *
 * Email only. This is informational, and SMS costs money per message.
 *
 * Idempotent by campaign tag: a tenant with a sent communications row carrying
 * campaign fire-alarm-2026-12 is skipped, so a second run after a partial
 * failure only mails whoever is left. A row still queued or failed is retried.
 *
 * Output carries counts, owner ids and language codes only. No tenant name, no
 * email address, no lease id, no property address, and never an error object:
 * SMTP rejection text routinely repeats the recipient address and provider
 * errors can carry credentials. The full error text is on the communications
 * row, which is where to look.
 *
 * Exit codes: 0 the run finished, 1 at least one send failed, 2 bad arguments
 * or a refused scope.
 *
 * Operator: run it without --apply first and read the counts, then run the
 * same command again with --apply.
 */

import { leases } from "@rentular/db";

/** Campaign tag written to communications.metadata and read back to skip. */
export const CAMPAIGN = "fire-alarm-2026-12";

/** The languages the app ships copy in. */
export type Language = "nl" | "fr" | "de" | "en";

const LANGUAGES: readonly Language[] = ["nl", "fr", "de", "en"];

// leases.sepa_lead_days is declared in packages/db/src/schema/leases.ts but
// does not exist in the production database until the operator applies
// packages/db/sql/sepa-collection.sql, so a bare db.select().from(leases)
// makes Drizzle emit that column and the query fails on m1; every select in
// this file that touches leases, payments or payment_follow_up_settings must
// pass an explicit column map; do not simplify this to a bare select.
export const LEASE_COLUMNS = {
  id: leases.id,
  ownerId: leases.ownerId,
  propertyId: leases.propertyId,
  status: leases.status,
};

/** The address fields of one rented property, as the join returns them. */
export interface PropertyAddress {
  street: string;
  streetNumber: string;
  box: string | null;
  postalCode: string;
  city: string;
}

/** One joined row: a tenant, one of their active leases, and its property. */
export interface RecipientRow extends PropertyAddress {
  tenantId: string;
  ownerId: string;
  /** The landlord's own address, used as Reply-To. */
  ownerEmail: string | null;
  firstName: string;
  lastName: string;
  email: string | null;
  language: string | null;
  leaseId: string;
  propertyId: string;
}

/** One tenant, with every active lease and property they are on. */
export interface Recipient {
  tenantId: string;
  ownerId: string;
  ownerEmail: string | null;
  firstName: string;
  lastName: string;
  email: string;
  language: Language;
  leaseIds: string[];
  properties: PropertyAddress[];
}

export interface Options {
  apply: boolean;
  ownerId?: string;
  allOwners: boolean;
}

export type ParsedArgs =
  | { ok: true; options: Options }
  | { ok: false; error: string };

/**
 * Read the command line.
 *
 * --apply without a scope flag is refused before anything is read, because the
 * blast radius of a wrong scope is mail in a stranger's inbox.
 */
export function parseArgs(argv: string[]): ParsedArgs {
  let apply = false;
  let allOwners = false;
  let ownerId: string | undefined;

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--apply") {
      apply = true;
      continue;
    }
    if (arg === "--all-owners") {
      allOwners = true;
      continue;
    }
    if (arg === "--owner") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) {
        return { ok: false, error: "--owner needs a landlord user id" };
      }
      ownerId = value;
      i++;
      continue;
    }
    return { ok: false, error: `unknown argument ${arg}` };
  }

  if (ownerId && allOwners) {
    return {
      ok: false,
      error: "--owner and --all-owners cannot be combined, pick one scope",
    };
  }

  if (apply && !ownerId && !allOwners) {
    return {
      ok: false,
      error:
        "--apply needs --owner <id> or --all-owners. These emails go to tenants " +
        "on a landlord's behalf, and no landlord asked for them, so the scope " +
        "has to be named. Run without --apply first to see the owner ids.",
    };
  }

  return { ok: true, options: { apply, ownerId, allOwners } };
}

/** The tenant's language, falling back to nl for anything unknown. */
export function resolveLanguage(value: string | null | undefined): Language {
  const code = (value ?? "").trim().toLowerCase();
  return (LANGUAGES as readonly string[]).includes(code)
    ? (code as Language)
    : "nl";
}

/** The word each language puts before a box number on an envelope. */
const BOX_WORD: Record<Language, string> = {
  nl: "bus",
  fr: "bte",
  de: "Bfk.",
  en: "box",
};

/** One property as a single address line, in the tenant's language. */
export function formatAddress(
  language: Language,
  property: PropertyAddress,
): string {
  const box = (property.box ?? "").trim();
  const house = box
    ? `${property.streetNumber} ${BOX_WORD[language]} ${box}`
    : property.streetNumber;
  return `${property.street} ${house}, ${property.postalCode} ${property.city}`;
}

/**
 * The message, one per language.
 *
 * Every sentence was checked against the Belgian split of duties: the tenant
 * tests the alarm and replaces a replaceable battery, the landlord replaces
 * the alarm itself. Do not add sentences, and do not let the copy say the
 * tenant replaces a sealed unit or that the landlord replaces batteries.
 */
const MESSAGES: Record<Language, { subject: string; body: string }> = {
  nl: {
    subject: "Test even uw rookmelders",
    body: `Beste {firstName},

Dit bericht gaat over:
{addresses}

Wilt u op elke rookmelder de testknop indrukken? Dat duurt minder dan een minuut per melder. U hoort dan een luid signaal.

Heeft een melder een vervangbare batterij, dan is het aan u als huurder om die te vervangen. Dit is daar een goed moment voor. Veel melders zijn verzegelde toestellen met een batterij die 10 jaar meegaat en die u niet kunt vervangen. Die hoeft u alleen te testen.

Neem contact op met uw verhuurder als een melder geen geluid geeft, als er een ontbreekt of als hij ouder is dan 10 jaar. De melder zelf vervangen is de taak van de verhuurder.

Met vriendelijke groeten,
Uw verhuurder`,
  },
  fr: {
    subject: "Pensez à tester vos détecteurs de fumée",
    body: `Bonjour {firstName},

Ce message concerne :
{addresses}

Pourriez-vous appuyer sur le bouton de test de chaque détecteur de fumée ? Cela prend moins d'une minute par détecteur. Vous devez entendre un signal sonore fort.

Si un détecteur a une pile remplaçable, c'est à vous, en tant que locataire, de la remplacer, et c'est le bon moment pour le faire. Beaucoup de détecteurs sont des appareils scellés, avec une pile d'une durée de 10 ans qui ne se remplace pas. Il suffit de les tester.

Contactez votre bailleur si un détecteur ne sonne pas, s'il en manque un ou s'il a plus de 10 ans. Le remplacement du détecteur lui-même incombe au bailleur.

Cordialement,
Votre bailleur`,
  },
  de: {
    subject: "Bitte testen Sie Ihre Rauchmelder",
    body: `Guten Tag {firstName},

es geht um:
{addresses}

Bitte drücken Sie an jedem Rauchmelder die Testtaste. Das dauert weniger als eine Minute pro Melder. Sie sollten einen lauten Signalton hören.

Hat ein Melder eine austauschbare Batterie, dann ist der Austausch Ihre Aufgabe als Mieter, und jetzt ist ein guter Zeitpunkt dafür. Viele Melder sind versiegelte Geräte mit einer 10-Jahres-Batterie, die sich nicht wechseln lässt. Diese müssen Sie nur testen.

Bitte melden Sie sich bei Ihrem Vermieter, wenn ein Melder keinen Ton von sich gibt, wenn einer fehlt oder wenn er älter als 10 Jahre ist. Den Melder selbst zu ersetzen ist Aufgabe des Vermieters.

Mit freundlichen Grüßen
Ihr Vermieter`,
  },
  en: {
    subject: "Please test your smoke alarms",
    body: `Hello {firstName},

This message is about:
{addresses}

Please press the test button on every smoke alarm. It takes less than a minute per alarm, and you should hear a loud beep.

If an alarm has a battery you can replace, replacing it is your job as the tenant, and now is a good moment. Many alarms are sealed 10-year units with no replaceable battery. Those only need testing.

Please contact your landlord if an alarm stays silent, is missing, or is more than 10 years old. Replacing the alarm itself is the landlord's job.

Kind regards,
Your landlord`,
  },
};

/** The plain text message for one tenant. No html part. */
export function buildMessage(
  language: Language,
  firstName: string,
  addresses: string[],
): { subject: string; body: string } {
  const template = MESSAGES[language];
  const list = [...addresses].sort().join("\n");
  return {
    subject: template.subject,
    body: template.body
      .replace("{firstName}", firstName)
      .replace("{addresses}", list),
  };
}

/**
 * Fold the joined rows into one entry per tenant.
 *
 * A tenant on two active leases is one person with one inbox, so they get one
 * mail that names both addresses rather than two near-identical mails.
 */
export function groupRecipients(rows: RecipientRow[]): {
  recipients: Recipient[];
  noEmail: number;
} {
  const byTenant = new Map<
    string,
    {
      recipient: Recipient;
      leaseIds: Set<string>;
      propertyIds: Set<string>;
    }
  >();
  const noEmail = new Set<string>();

  for (const row of rows) {
    const email = (row.email ?? "").trim();
    if (!email) {
      noEmail.add(row.tenantId);
      continue;
    }

    let entry = byTenant.get(row.tenantId);
    if (!entry) {
      entry = {
        recipient: {
          tenantId: row.tenantId,
          ownerId: row.ownerId,
          ownerEmail: (row.ownerEmail ?? "").trim() || null,
          firstName: row.firstName,
          lastName: row.lastName,
          email,
          language: resolveLanguage(row.language),
          leaseIds: [],
          properties: [],
        },
        leaseIds: new Set<string>(),
        propertyIds: new Set<string>(),
      };
      byTenant.set(row.tenantId, entry);
    }

    entry.leaseIds.add(row.leaseId);
    if (!entry.propertyIds.has(row.propertyId)) {
      entry.propertyIds.add(row.propertyId);
      entry.recipient.properties.push({
        street: row.street,
        streetNumber: row.streetNumber,
        box: row.box,
        postalCode: row.postalCode,
        city: row.city,
      });
    }
  }

  const recipients = [...byTenant.values()].map((entry) => ({
    ...entry.recipient,
    leaseIds: [...entry.leaseIds].sort(),
  }));

  return { recipients, noEmail: noEmail.size };
}
