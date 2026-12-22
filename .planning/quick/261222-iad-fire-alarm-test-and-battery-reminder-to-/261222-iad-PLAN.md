---
phase: quick-261222-iad
plan: 01
type: execute
wave: 1
depends_on: []
files_modified:
  - apps/api/src/scripts/fireAlarmReminder.ts
  - apps/api/src/scripts/__tests__/fireAlarmReminder.test.ts
  - apps/api/src/scripts/__tests__/fireAlarmReminderSql.test.ts
autonomous: true
requirements:
  - QUICK-261222-iad
must_haves:
  truths:
    - "Running the script with no flags sends nothing and writes nothing, and its first output line says it is a dry run"
    - "--apply with neither --owner nor --all-owners refuses with an explanation, exits 2, and reads nothing from the database"
    - "A tenant on two active leases gets exactly one email whose body lists both property addresses"
    - "A tenant with an empty email is never sent to and is counted as skipped"
    - "A tenant who already has a sent communications row tagged campaign fire-alarm-2026-12 is not sent to again, and the skip count is printed"
    - "Each of nl, fr, de, en resolves to its own subject and body; null or unknown language resolves to nl"
    - "No select on leases emits sepa_lead_days, and no select in the script is called without an explicit column map"
    - "One failed send does not stop the loop; the run finishes and exits 1"
    - "Printed output contains counts, statuses, owner ids and language codes only: no tenant name, email address, lease id or property address"
    - "No existing runtime file is modified"
  artifacts:
    - path: "apps/api/src/scripts/fireAlarmReminder.ts"
      provides: "Operator-run one-off reminder script"
      exports: ["parseArgs", "resolveLanguage", "buildMessage", "groupRecipients", "LEASE_COLUMNS", "run", "main", "CAMPAIGN"]
      contains: "fire-alarm-2026-12"
    - path: "apps/api/src/scripts/__tests__/fireAlarmReminder.test.ts"
      provides: "Behaviour tests against a fake db and a mocked sendEmailLogged"
    - path: "apps/api/src/scripts/__tests__/fireAlarmReminderSql.test.ts"
      provides: "Emitted SQL check against the real schema"
      contains: "sepa_lead_days"
  key_links:
    - from: "apps/api/src/scripts/fireAlarmReminder.ts"
      to: "apps/api/src/lib/communicationLog.ts"
      via: "sendEmailLogged with ownerId in the email options and campaign plus tenantId in log.metadata"
      pattern: "sendEmailLogged\\("
    - from: "apps/api/src/scripts/fireAlarmReminder.ts"
      to: "communications.metadata"
      via: "JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.campaign')) filter with status sent"
      pattern: "JSON_EXTRACT"
    - from: "apps/api/src/scripts/fireAlarmReminder.ts"
      to: "leases"
      via: "db.select(explicit column map) only"
      pattern: "LEASE_COLUMNS"
---

<objective>
Add `apps/api/src/scripts/fireAlarmReminder.ts`: a one-off, operator-run script that emails every tenant on an active lease, in the tenant's own language, asking them to test their smoke alarms and replace a replaceable battery. It is run by hand on m1 on the morning of 2026-12-23.

Purpose: the recurring annual version is a phase 15 requirement (NTF-08, not yet written). This is the immediate delivery for a fixed date, so it is a script and not a job: nothing is deployed and the API is not restarted.

Output: one new script and two new test files. Purely additive. No existing file changes.
</objective>

<execution_context>
@/home/rob/.claude/plugins/cache/gsd-plugin/bm/5.1.0/workflows/execute-plan.md
@/home/rob/.claude/plugins/cache/gsd-plugin/bm/5.1.0/templates/summary.md
</execution_context>

<context>
@CLAUDE.md
@apps/api/src/scripts/mergeCollectDuplicates.ts
@apps/api/src/scripts/__tests__/mergeCollectDuplicates.test.ts
@apps/api/src/lib/communicationLog.ts
@packages/db/src/schema/leases.ts

<facts>
Checked while planning on 2026-12-22. Use these directly, no exploration needed.

1. `sendEmail` in `apps/api/src/lib/email.ts` has NO rate limiting. The limit lives in `apps/api/src/jobs/emailQueueWorker.ts` as `Number(process.env.EMAIL_RATE_LIMIT) || 30` per minute, with a gap of `Math.ceil(60000 / limit)` ms. That module must not be imported (it starts a BullMQ worker on import), so the script mirrors those two expressions itself and says in a comment where they come from.

2. `sendEmailLogged(options, log)` inserts a `queued` row, calls `sendEmail(options)`, marks the row `sent` or `failed`, and rethrows on failure. `options.ownerId` is what makes `sendEmail` pick the landlord's own SMTP transport. The log argument takes `ownerId`, `leaseId`, `type`, `recipientName`, `metadata`.

3. `communications` has no tenant id column. The tenant is identified through `metadata.tenantId`. Existing code filters metadata with `sql` fragments of the form JSON_UNQUOTE(JSON_EXTRACT(communications.metadata, '$.kind')) = value (see `apps/api/src/services/transferReview.ts` line 167). Use the same form: on MariaDB the json column can come back as a string, so do not rely on reading `row.metadata` as an object.

4. `communications.type` is an enum and adding a value needs DDL on m1. Use the existing value `other`. Trigger metadata uses `trigger: "manual"` (type `CommunicationTrigger`).

5. `leases.sepa_lead_days` is declared in the schema and is absent from the production database until the operator applies `packages/db/sql/sepa-collection.sql`.

6. Columns available: `tenants` (id, ownerId, firstName, lastName, email, language, isArchived), `leases` (id, ownerId, propertyId, status), `leaseTenants` (leaseId, tenantId), `properties` (id, ownerId, street, streetNumber, box, postalCode, city), `communications` (ownerId, channel, type, status, metadata). All exported from `@rentular/db`.

7. `QueryBuilder` is exported from `drizzle-orm/mysql-core` and builds SQL with no connection: construct one, call select(map).from(table), then toSQL().

8. Tests run with `pnpm --filter @rentular/api exec vitest run <path>`. Type check is `pnpm --filter @rentular/api lint` (tsc --noEmit). The script entry convention is `pnpm --filter @rentular/api exec tsx src/scripts/<name>.ts`, run with the API's environment in the shell.
</facts>

<copy>
The exact message text. `{firstName}` is the tenant's first name. `{addresses}` is one line per property, sorted, each formatted as: street, space, streetNumber, then " bus {box}" (nl), " bte {box}" (fr), " Bfk. {box}" (de) or " box {box}" (en) only when box is non-empty, then comma, space, postalCode, space, city. Plain text only, no html part. Paragraphs are separated by one blank line. Copy the wording exactly: every sentence was checked against the legal split in the task spec. It must never say the tenant replaces a sealed unit, and never say the landlord replaces batteries.

NL
Subject: Test even uw rookmelders
Beste {firstName},

Dit bericht gaat over:
{addresses}

Wilt u op elke rookmelder de testknop indrukken? Dat duurt minder dan een minuut per melder. U hoort dan een luid signaal.

Heeft een melder een vervangbare batterij, dan is het aan u als huurder om die te vervangen. Dit is daar een goed moment voor. Veel melders zijn verzegelde toestellen met een batterij die 10 jaar meegaat en die u niet kunt vervangen. Die hoeft u alleen te testen.

Neem contact op met uw verhuurder als een melder geen geluid geeft, als er een ontbreekt of als hij ouder is dan 10 jaar. De melder zelf vervangen is de taak van de verhuurder.

Met vriendelijke groeten,
Uw verhuurder

FR
Subject: Pensez à tester vos détecteurs de fumée
Bonjour {firstName},

Ce message concerne :
{addresses}

Pourriez-vous appuyer sur le bouton de test de chaque détecteur de fumée ? Cela prend moins d'une minute par détecteur. Vous devez entendre un signal sonore fort.

Si un détecteur a une pile remplaçable, c'est à vous, en tant que locataire, de la remplacer, et c'est le bon moment pour le faire. Beaucoup de détecteurs sont des appareils scellés, avec une pile d'une durée de 10 ans qui ne se remplace pas. Il suffit de les tester.

Contactez votre bailleur si un détecteur ne sonne pas, s'il en manque un ou s'il a plus de 10 ans. Le remplacement du détecteur lui-même incombe au bailleur.

Cordialement,
Votre bailleur

DE
Subject: Bitte testen Sie Ihre Rauchmelder
Guten Tag {firstName},

es geht um:
{addresses}

Bitte drücken Sie an jedem Rauchmelder die Testtaste. Das dauert weniger als eine Minute pro Melder. Sie sollten einen lauten Signalton hören.

Hat ein Melder eine austauschbare Batterie, dann ist der Austausch Ihre Aufgabe als Mieter, und jetzt ist ein guter Zeitpunkt dafür. Viele Melder sind versiegelte Geräte mit einer 10-Jahres-Batterie, die sich nicht wechseln lässt. Diese müssen Sie nur testen.

Bitte melden Sie sich bei Ihrem Vermieter, wenn ein Melder keinen Ton von sich gibt, wenn einer fehlt oder wenn er älter als 10 Jahre ist. Den Melder selbst zu ersetzen ist Aufgabe des Vermieters.

Mit freundlichen Grüßen
Ihr Vermieter

EN
Subject: Please test your smoke alarms
Hello {firstName},

This message is about:
{addresses}

Please press the test button on every smoke alarm. It takes less than a minute per alarm, and you should hear a loud beep.

If an alarm has a battery you can replace, replacing it is your job as the tenant, and now is a good moment. Many alarms are sealed 10-year units with no replaceable battery. Those only need testing.

Please contact your landlord if an alarm stays silent, is missing, or is more than 10 years old. Replacing the alarm itself is the landlord's job.

Kind regards,
Your landlord
</copy>
</context>

<tasks>

<task type="auto" tdd="true">
  <name>Task 1: Pure parts: flags, language, message copy, recipient grouping, lease column map</name>
  <files>apps/api/src/scripts/fireAlarmReminder.ts, apps/api/src/scripts/__tests__/fireAlarmReminder.test.ts, apps/api/src/scripts/__tests__/fireAlarmReminderSql.test.ts</files>
  <behavior>
    - parseArgs([]) gives apply false, no owner, allOwners false.
    - parseArgs(["--apply"]) gives an error result whose text names both --owner and --all-owners and says why (mail goes to third parties on a landlord's behalf).
    - parseArgs(["--apply", "--owner", "u1"]) and parseArgs(["--apply", "--all-owners"]) are accepted; --owner with no value, --owner together with --all-owners, and any unknown argument are errors.
    - resolveLanguage returns nl, fr, de, en for those inputs, and nl for null, undefined, "" and "es".
    - buildMessage for each of the four languages returns the subject and body from the copy block, with the first name filled in; the subject has no exclamation mark; subject and body contain neither U+2013 nor U+2014.
    - buildMessage with two addresses puts both in the body, one per line, in sorted order.
    - groupRecipients given two joined rows for one tenant (two leases, two properties) returns one recipient with two addresses and two lease ids; given the same property twice it lists the address once.
    - groupRecipients puts a tenant whose email is null, "" or whitespace in the noEmail count and not in the recipients.
    - LEASE_COLUMNS has exactly the keys id, ownerId, propertyId, status and none of its values is leases.sepaLeadDays.
    - (fireAlarmReminderSql.test.ts, real schema) the SQL built by QueryBuilder from select(LEASE_COLUMNS).from(leases) does not contain sepa_lead_days, and as a control the SQL built from a bare select().from(leases) does contain it.
  </behavior>
  <action>
Create the script, modelled on mergeCollectDuplicates.ts for header style, exported pure functions, an injectable run and the entrypoint guard.

Header comment: what it does, why it is a script and not a job (NTF-08 in phase 15 is the recurring version; this must not need an API restart), the invocation line `pnpm --filter @rentular/api exec tsx src/scripts/fireAlarmReminder.ts [--owner <id> | --all-owners] [--apply]`, that the default is a dry run, the owner scoping rule, that it is email only (informational, SMS costs money per message), the idempotency rule, what the output does and does not contain, and exit codes (0 finished, 1 at least one send failed, 2 bad arguments or refused). End the header with a one-line usage note for the operator: run it without --apply first and read the counts, then run the same command again with --apply.

Exports for this task: CAMPAIGN (the string fire-alarm-2026-12), type Language, parseArgs(argv) returning either the parsed options or an error text, resolveLanguage(value), buildMessage(language, firstName, addresses) returning subject and body, formatAddress(language, property), groupRecipients(rows) returning recipients plus a noEmail count, and LEASE_COLUMNS.

parseArgs rules: --apply, --all-owners, --owner followed by a non-empty value that does not start with "--". Both scoping flags together is an error. --apply with neither scoping flag is an error whose text explains that these emails go to tenants on a landlord's behalf, so the landlord scope has to be named explicitly. A dry run with neither scoping flag is allowed and covers every owner, because it only prints counts and it is how the operator finds the owner ids.

Message copy: store the four languages as a typed record keyed by Language and use the text in the copy block of this plan verbatim. Plain text body only. Do not add sentences. No en-dash or em-dash anywhere in the file, comments included; use regular hyphens only inside compound words.

groupRecipients takes the joined rows (tenant id, owner id, first name, last name, email, language, lease id, and the five property address fields) and returns one recipient per tenant id with: ownerId, firstName, lastName, trimmed email, resolved language, sorted unique lease ids, and unique raw property records for formatting. Trim the email; empty after trim goes to noEmail, counted once per tenant.

LEASE_COLUMNS is the explicit map id, ownerId, propertyId, status of the leases table. Directly above it put a comment that says exactly this: leases.sepa_lead_days is declared in packages/db/src/schema/leases.ts but does not exist in the production database until the operator applies packages/db/sql/sepa-collection.sql, so a bare db.select().from(leases) makes Drizzle emit that column and the query fails on m1; every select in this file that touches leases, payments or payment_follow_up_settings must pass an explicit column map; do not simplify this to a bare select.

Tests, file one (fireAlarmReminder.test.ts): follow the mocking setup of mergeCollectDuplicates.test.ts. Mock @rentular/db with getDb returning a fake db and with string-valued column stand-ins for tenants, leases (include a sepaLeadDays stand-in so the negative assertion means something), leaseTenants, properties, communications and smtpSettings. Mock drizzle-orm with recording stand-ins for eq, and, inArray and sql (sql as a tagged-template function that returns its strings and values). Mock ../../lib/communicationLog so sendEmailLogged is a vi.fn and the real email, whatsapp and encryption modules never load. Do NOT import emailQueueWorker or reminderChannel anywhere, directly or through another module: importing them starts a BullMQ worker that retries Redis forever.

Tests, file two (fireAlarmReminderSql.test.ts): mock only ../../lib/communicationLog, leave @rentular/db and drizzle-orm real, import leases from @rentular/db, QueryBuilder from drizzle-orm/mysql-core and LEASE_COLUMNS from the script, and assert on the emitted SQL as described in the behavior list. If the real @rentular/db cannot be resolved under vitest in this workspace, do not work around it by editing config: keep the column-set assertions in file one, delete file two, and record that in the SUMMARY.
  </action>
  <verify>
    <automated>cd /home/rob/src/rentular/source && pnpm --filter @rentular/api exec vitest run src/scripts/__tests__/fireAlarmReminder.test.ts src/scripts/__tests__/fireAlarmReminderSql.test.ts</automated>
  </verify>
  <done>All behaviors above pass. The four-language copy matches the copy block. The sepa_lead_days comment sits above LEASE_COLUMNS.</done>
</task>

<task type="auto" tdd="true">
  <name>Task 2: run() and main(): scoped read, campaign skip, paced logged sends, counts-only report</name>
  <files>apps/api/src/scripts/fireAlarmReminder.ts, apps/api/src/scripts/__tests__/fireAlarmReminder.test.ts</files>
  <behavior>
    - Dry run (apply false) over two recipients: sendEmailLogged is never called, the fake db records zero insert, update or delete calls, sleep is never called, and the first log line starts with "DRY RUN".
    - main(["--apply"]) returns 2, logs the refusal text, and the fake db select count stays 0.
    - Apply for one owner, one tenant on two active leases: sendEmailLogged is called exactly once; options.to is the tenant email, options.ownerId is the lease owner, options.body contains both addresses; the log argument has type "other", ownerId, a leaseId that is one of the two, and metadata with campaign fire-alarm-2026-12, the tenantId, both leaseIds and trigger "manual".
    - A tenant with no email is not sent to and shows up in the "skipped, no email" count.
    - A tenant whose id is returned by the already-sent read is not sent to and shows up in the "skipped, already sent" count; the where clause of that read carries status sent and the campaign value.
    - Three recipients where the second send rejects with an error whose message contains an email address and whose code is EENVELOPE: all three are attempted, the result has sent 2 and failed 1, main returns 1, and no log line contains the address or the error message; the failure line shows the code only.
    - Apply with three recipients calls sleep exactly twice (between sends, not after the last), each with the delay derived from EMAIL_RATE_LIMIT, and one log line says the run is pacing and at what rate.
    - With --owner u1 the recipient read's where clause includes an eq on leases.ownerId with u1; with --all-owners it does not.
    - Every recorded db.select call received a column map argument (none was called bare).
    - No log line in any test contains a fixture tenant first name, last name, email, lease id, street or city.
  </behavior>
  <action>
Add run(opts) and main(argv) to the script, plus the entrypoint guard copied in form from mergeCollectDuplicates.ts.

run options: apply, ownerId (optional), allOwners, and injectable db, log, send (defaults to sendEmailLogged), sleep (defaults to a setTimeout promise) and delayMs. It returns a result object with counts: recipients, sent, failed, skippedNoEmail, skippedAlreadySent, plus byLanguage and byOwner maps.

Pacing: default delayMs is Math.ceil(60000 / (Number(process.env.EMAIL_RATE_LIMIT) || 30)). Comment that this mirrors MAX_EMAILS_PER_MINUTE and DELAY_BETWEEN_MS in jobs/emailQueueWorker.ts, which cannot be imported because importing it starts a worker, and that sendEmail itself applies no limit. Sleep between sends only, never in a dry run, never after the last one.

Read 1, recipients: one select with an explicit column map (never bare) from leaseTenants, inner join leases on lease id, inner join tenants on tenant id AND tenants.ownerId equal to leases.ownerId, inner join properties on leases.propertyId AND properties.ownerId equal to leases.ownerId. Where: leases.status equals "active", tenants.isArchived equals false, and, when ownerId is given, leases.ownerId equals it. The owner equality inside the joins is the ownership check: a tenant or property row that belongs to another landlord can never ride along on a lease, and the lease owner is the only owner whose SMTP settings are used. Do not filter on email in SQL: the no-email tenants have to be counted. Pass the rows to groupRecipients.

Read 2, already sent: select, with an explicit map, one column that is the sql fragment JSON_UNQUOTE(JSON_EXTRACT(communications.metadata, '$.tenantId')), from communications where channel is "email", type is "other", status is "sent", the same JSON_UNQUOTE(JSON_EXTRACT(...)) form on '$.campaign' equals CAMPAIGN, and ownerId equals the scoped owner when one is given. Build a Set of tenant ids. A tenant in the set is skipped and counted. Only status sent counts, per the spec: a row still queued or failed is retried.

Loop, in a stable order (owner id, then tenant id): for each remaining recipient call send with options { to, subject, body, ownerId } and log { ownerId, leaseId: the first of the sorted lease ids, type: "other", recipientName: first and last name, metadata: { campaign: CAMPAIGN, tenantId, leaseIds, trigger: "manual" } }. No cc, no html, no SMS, no WhatsApp. Wrap each send in try/catch: on failure count it, record only a coarse code (the error's code property when it is a string of capitals, digits and underscores, otherwise the text UNKNOWN), and continue. Never print err, err.message or err.stack: SMTP rejection text routinely contains the recipient address, and provider errors can carry credentials. The full text is already stored on the communications row by markCommunication, which is where the operator looks.

Report through log, counts only: first line "DRY RUN: nothing will be sent" or "APPLY: emails will be sent"; the scope (the owner id, or "all owners"); recipients total; totals per language (all four codes, zero included); totals per owner keyed by owner id; skipped, no email; skipped, already sent; in apply mode the pacing line (for example "pacing: 1 email every 2000 ms (30 per minute), about N minutes"), then sent and failed with the per-code failure breakdown; in a dry run "would send: N" and, when no scope flag was given, a closing line that --apply needs --owner <id> or --all-owners. Owner ids and language codes may be printed. Tenant names, email addresses, lease ids and property addresses may not, in any line, in either mode.

main(argv): parseArgs; on an error print it with the usage line and return 2 before getDb is ever called. Otherwise run and return 1 when failed is above zero, else 0. The entrypoint guard calls process.exit with that code. Its catch must not print the error object: print a fixed line with the context prefix [FireAlarmReminder] and the coarse code only, then exit 1.

Do not modify any existing file. In particular do not touch lib/email.ts, lib/communicationLog.ts, package.json or any schema file, and do not run drizzle-kit push or db:generate.
  </action>
  <verify>
    <automated>cd /home/rob/src/rentular/source && pnpm --filter @rentular/api exec vitest run src/scripts/__tests__/fireAlarmReminder.test.ts src/scripts/__tests__/fireAlarmReminderSql.test.ts && pnpm --filter @rentular/api lint && ! grep -nP '[\x{2013}\x{2014}]' apps/api/src/scripts/fireAlarmReminder.ts apps/api/src/scripts/__tests__/fireAlarmReminder*.test.ts && ! grep -nE 'emailQueueWorker"|reminderChannel"|\.select\(\)' apps/api/src/scripts/fireAlarmReminder.ts && ! grep -rnE 'from ".*(emailQueueWorker|reminderChannel)"' apps/api/src/scripts/__tests__/fireAlarmReminder.test.ts apps/api/src/scripts/__tests__/fireAlarmReminderSql.test.ts && test -z "$(git status --porcelain | grep -v 'fireAlarmReminder' | grep -v '^?? .planning/' | grep -v ' .planning/')"</automated>
  </verify>
  <done>All behaviors pass, tsc is clean, no en-dash or em-dash in the three files, no bare select in the script, the worker modules are not imported, and git status shows only the three new files plus planning artifacts. Commit message has no dashes other than regular hyphens and no Co-Authored-By line (user global rule).</done>
</task>

</tasks>

<threat_model>
## Trust Boundaries

| Boundary | Description |
|----------|-------------|
| operator shell on m1 to third-party inboxes | One command mails tenants on behalf of landlords who did not press a button themselves |
| script stdout to chat | Output from the shared box gets pasted into chat |
| landlord A data to landlord B transport | Each mail must leave through the SMTP settings of the lease's own owner |

## STRIDE Threat Register

| Threat ID | Category | Component | Disposition | Mitigation Plan |
|-----------|----------|-----------|-------------|-----------------|
| T-iad-01 | Elevation | flag parsing | mitigate | Dry run is the default; --apply refuses without --owner or --all-owners and returns 2 before any read; both flags together refused |
| T-iad-02 | Information disclosure | stdout | mitigate | Counts, owner ids and language codes only; test asserts no fixture name, email, lease id or address appears in any log line |
| T-iad-03 | Information disclosure | error output | mitigate | Failures print a coarse error code only, never the error object or message; entrypoint catch does the same |
| T-iad-04 | Spoofing / Information disclosure | cross-landlord join | mitigate | tenants.ownerId and properties.ownerId must equal leases.ownerId inside the joins; send uses the lease owner's id |
| T-iad-05 | Denial of service | production reads | mitigate | Explicit column maps on every select so the missing sepa_lead_days column is never emitted; pinned by a test on the emitted SQL |
| T-iad-06 | Tampering (duplicate sends) | rerun after partial failure | mitigate | Skip tenants with a sent row tagged with the campaign; skip count printed |
| T-iad-07 | Denial of service | landlord SMTP relays | mitigate | Loop paced at the EMAIL_RATE_LIMIT rate |
| T-iad-08 | Tampering (duplicate sends) | logCommunication and markCommunication swallow their own DB errors | accept | If the log insert or the sent update fails, the mail has gone out with no sent row and a rerun sends it again. Worst case is a second smoke alarm reminder. Fixing it means changing lib/communicationLog.ts, which is out of scope here |
| T-iad-09 | Information disclosure | console.error in logCommunication prints the whole DB error, and lib/email.ts logs the SMTP host per owner | accept | Existing code, not changed by this plan. Only fires on a DB failure. Noted under Existing Files below |
| T-iad-SC | Tampering | package installs | accept | No new dependency is installed |
</threat_model>

<existing_files_note>
This plan changes no existing file. Three things in existing code would be worth a separate decision, and none is planned here:

1. `logCommunication` in `apps/api/src/lib/communicationLog.ts` prints the whole error on an insert failure. A Drizzle insert error carries the query parameters, which here would include a tenant name, email and the message body. It only happens if the communications insert fails, and it would break the counts-only output on the shared box.
2. An owner with no row in `smtp_settings` sends through the platform transport, so that landlord's tenants receive this mail from "Rentular <noreply@rentular.com>" and a reply goes nowhere. The spec assumes mail comes from the landlord. The copy says "contact your landlord" and never "reply to this mail", so it still reads correctly, but nothing here sets a Reply-To.
3. The legal split in the copy was verified against Vlaanderen.be. The script does not filter on `leases.region` or `leases.type`, so tenants in Wallonia and Brussels and tenants on commercial leases receive the same text.
</existing_files_note>

<verification>
- `pnpm --filter @rentular/api exec vitest run src/scripts/__tests__/fireAlarmReminder.test.ts src/scripts/__tests__/fireAlarmReminderSql.test.ts` passes.
- `pnpm --filter @rentular/api lint` passes.
- `git status --porcelain` lists only the three new files (and planning artifacts).
- No U+2013 or U+2014 in any of the three files.
- Nothing in this plan runs the script against a database. The first real run is the operator's dry run on m1.
</verification>

<success_criteria>
- The operator can run the dry run on m1 without a deploy or restart and read per-language and per-owner counts.
- A second `--apply` run after a partial failure sends only to tenants without a sent row for campaign fire-alarm-2026-12.
- The seven test cases named in the task spec exist and pass.
- No existing runtime code changed.
</success_criteria>

<output>
Create `.planning/quick/261222-iad-fire-alarm-test-and-battery-reminder-to-/261222-iad-SUMMARY.md` when done
</output>
