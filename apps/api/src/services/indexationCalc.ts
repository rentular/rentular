import {
  BRUSSELS_EPC_CORRECTED_LABELS,
  BRUSSELS_EPC_CORRECTION_FACTORS,
  BRUSSELS_EPC_CUTOFF,
  type BrusselsAnniversaryPeriod,
  FLANDERS_EPC_FREEZE_START,
  FLANDERS_EPC_FREEZE_END,
  FLANDERS_EPC_FREEZE_FACTOR,
  FLANDERS_EPC_NEEDS_CORRECTION,
  FLANDERS_EPC_CORRECTION_FACTORS,
  FLANDERS_FUTURE_BAN_IN_FORCE,
  FLANDERS_FUTURE_RESTRICTIONS,
  WALLONIA_PEB_INDEXATION_SHARE,
  WALLONIA_PEB_WINDOW_START,
} from "@rentular/shared/constants";
import { calculateIndexedRent } from "@rentular/shared/validation";
import { getHealthIndexValue, getLatestHealthIndex } from "./healthIndex";

/** A YYYY-MM-DD value, or undefined when the input is empty or ill-formed. */
function calendarDateOrNull(value: string | null | undefined): string | undefined {
  if (!value) return undefined;
  return /^\d{4}-\d{2}-\d{2}/.test(value) ? value.slice(0, 10) : undefined;
}

/**
 * Indexation may be applied once a year, from the anniversary of the later of
 * (last indexation, contract start). Before that date it is informational only.
 *
 * A contract may also postpone its first indexation past the first anniversary,
 * which is what indexationFirstDate records. The result is then the LATER of the
 * two dates, so the field can only ever delay indexation, never bring it
 * forward: a first date earlier than the one-year gate has no effect, and an
 * unreadable one is ignored. It also retires itself. Once the first indexation
 * has been applied, the one-year gate counts from last_indexation_date, which is
 * on or after the first date, so the field stops deciding anything without
 * having to be cleared.
 */
export function getIndexationApplicability(input: {
  startDate: string;
  lastIndexationDate?: string | null;
  indexationFirstDate?: string | null;
  today?: Date;
}): { canApply: boolean; applicableFrom: string } {
  const today = input.today ?? new Date();
  const gateBase = parseLocalDate(input.lastIndexationDate || input.startDate);
  const applicableFrom = new Date(gateBase);
  applicableFrom.setFullYear(applicableFrom.getFullYear() + 1);

  const firstDate = calendarDateOrNull(input.indexationFirstDate);
  const deferred = firstDate ? parseLocalDate(firstDate) : null;
  const gate = deferred && deferred > applicableFrom ? deferred : applicableFrom;

  return {
    canApply: today >= gate,
    applicableFrom: localYmd(gate),
  };
}

/**
 * The anniversary a contract actually reaches first, given that it may postpone
 * its first indexation. Returns the given YYYY-MM-DD anniversary unchanged when
 * there is no readable first date or the anniversary is already on or after it;
 * otherwise the first anniversary on or after the first date.
 *
 * The target year is computed with numbers. A loop that compares date strings
 * would not terminate for a far-future first date such as 9999-12-31, because
 * year 10000 sorts before year 9999 as text, and the stateless preview endpoint
 * accepts any YYYY-MM-DD-shaped query value, so that would hang the API process.
 */
export function deferAnniversary(
  anniversary: string,
  indexationFirstDate?: string | null
): string {
  const firstDate = calendarDateOrNull(indexationFirstDate);
  if (!firstDate) return anniversary;
  const anniv = calendarDateOrNull(anniversary);
  if (!anniv) return anniversary;

  const [fy, fm, fd] = firstDate.split("-").map(Number) as [number, number, number];
  const annivMonth = Number(anniv.slice(5, 7));
  const annivDay = Number(anniv.slice(8, 10));

  // Already on or after the first date? Compare as numbers, per the note above.
  const annivYear = Number(anniv.slice(0, 4));
  if (
    annivYear > fy ||
    (annivYear === fy && (annivMonth > fm || (annivMonth === fm && annivDay >= fd)))
  ) {
    return anniversary;
  }

  // The same month and day in the first date's year, then the year after when
  // that is still too early. A 29 February day lands on the last day of
  // February in a non-leap year, as dueIn does for the payment day.
  const inYear = (year: number): Date =>
    new Date(year, annivMonth - 1, Math.min(annivDay, new Date(year, annivMonth, 0).getDate()));
  const candidate = inYear(fy);
  const tooEarly =
    candidate.getMonth() + 1 < fm ||
    (candidate.getMonth() + 1 === fm && candidate.getDate() < fd);
  return localYmd(tooEarly ? inYear(fy + 1) : candidate);
}

/**
 * Local midnight of a YYYY-MM-DD date. new Date("YYYY-MM-DD") would give UTC
 * midnight, which in Brussels is still the previous evening for a few hours.
 */
function parseLocalDate(value: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(value);
  if (!m) return new Date(value);
  return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
}

/** YYYY-MM-DD of a local-time date. toISOString() would shift local midnight back a day east of UTC. */
export function localYmd(d: Date): string {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

export function addDays(d: Date, days: number): Date {
  return new Date(d.getFullYear(), d.getMonth(), d.getDate() + days);
}

/**
 * First rent due date on or after `from`, for rent due on `paymentDay` of each
 * month. In short months the due day is capped at the last day of the month.
 */
export function firstDueOnOrAfter(from: Date, paymentDay: number): Date {
  const day = normalizePaymentDay(paymentDay);
  const start = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const sameMonth = dueIn(start.getFullYear(), start.getMonth(), day);
  return sameMonth >= start ? sameMonth : dueIn(start.getFullYear(), start.getMonth() + 1, day);
}

function normalizePaymentDay(paymentDay: number): number {
  return Math.min(Math.max(Math.trunc(paymentDay) || 1, 1), 31);
}

/** Rent due date in a given month, with the due day capped at the month's last day. */
function dueIn(year: number, month: number, day: number): Date {
  return new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()));
}

/**
 * Rent due dates the landlord may pick as the start of the new rent, newest
 * first. The default (index 0) is the first due date on or after the
 * anniversary, or the next one after today when the landlord applies late.
 *
 * Belgian rule: for residential leases the indexation may be claimed for at
 * most 3 months before the request; for commercial leases it may go back all
 * the way to the anniversary. It never starts before the anniversary itself.
 */
export function computeEffectiveDateOptions(input: {
  indexationDate: string;
  paymentDay: number;
  leaseType: string;
  today: Date;
  applicable: boolean;
}): { effectiveDate: string; options: string[] } {
  const { today } = input;
  const day = normalizePaymentDay(input.paymentDay);
  const anniv = parseLocalDate(input.indexationDate);
  const from = anniv > today ? anniv : addDays(today, 1);
  const defaultDue = firstDueOnOrAfter(from, day);
  const effectiveDate = localYmd(defaultDue);
  if (!input.applicable || anniv > today) return { effectiveDate, options: [effectiveDate] };

  let floor = firstDueOnOrAfter(anniv, day);
  if (input.leaseType !== "commercial") {
    // Residential cap, day-based: the floor is three calendar months before
    // today, to the day. The official Brussels text says "the three months
    // preceding the month of the request", a month-based reading that would
    // reach up to a month further back. Kept day-based, which is the stricter
    // of the two, pending an owner decision (research open question 4). The
    // test named "residential cap is day-based, see open question 4" pins it.
    const capDue = firstDueOnOrAfter(
      new Date(today.getFullYear(), today.getMonth() - 3, today.getDate()),
      day
    );
    if (capDue > floor) floor = capDue;
  }
  // Commercial: no explicit cap beyond the anniversary floor. Only a secondary
  // source (Unizo) was found, stating that arrears of a commercial indexation
  // prescribe after one year; no primary text could be confirmed. The
  // anniversary floor plus the once-a-year applicability gate already bound
  // this to about twelve months, so nothing is added here pending an owner
  // decision (research open question 3).

  const options: string[] = [];
  let year = defaultDue.getFullYear();
  let month = defaultDue.getMonth();
  for (let i = 0; i < 14; i++) {
    const due = dueIn(year, month, day);
    if (due < floor) break;
    options.push(localYmd(due));
    month -= 1;
    if (month < 0) {
      month = 11;
      year -= 1;
    }
  }
  return { effectiveDate, options: options.length > 0 ? options : [effectiveDate] };
}

/**
 * Pure indexation math: given the base rent/index, region, start date, EPC label
 * and lease type, compute the current index, the (EPC-restricted) new rent and the
 * effective date. Shared by the saved-lease calculation and the stateless preview
 * endpoint so both use identical Belgian rules -- keep them in sync.
 */
export async function computeIndexationCore(input: {
  baseRent: number;
  baseIndex: number;
  region: string;
  startDate: string;
  epcLabel: string | null;
  leaseType: string;
  lastIndexationDate?: string | null;
  // Earliest date the contract allows indexation to be applied, when it is
  // later than the first anniversary. Null means the first anniversary.
  indexationFirstDate?: string | null;
  // Day of the month the tenant pays. The offered start dates are real rent due
  // dates of this lease, so the residential 3-month cap is measured against the
  // lease's own due days. Omitted or null means the 1st.
  paymentDay?: number | null;
  // Reference date for "today". Defaults to the current time.
  today?: Date;
  // Brussels: correction factor stored on the lease at an earlier indexation.
  // It is reused as is until it is cleared (better EPB certificate or new lease).
  brusselsEpcFactor?: number | null;
  // Brussels: whether the lease is registered. Undefined means unknown and is
  // treated as not registered, so an unregistered lease is never indexed.
  leaseRegistered?: boolean | null;
  // Current rent, used as the result when indexation is blocked. Defaults to baseRent.
  currentRent?: number | null;
  // Wallonia: PEB label in force from 1 November 2022 to 31 October 2023, when
  // set on the lease (explicitly, or stored at the first indexation). When
  // null, the property's current EPC label is used.
  walloniaPebLabel2022?: string | null;
  // Wallonia: "loyer adapté PEB" and its base index, stored on the lease at the
  // first indexation. When both are set they are used as is.
  walloniaAdaptedRent?: number | null;
  walloniaAdaptedIndex?: number | null;
  walloniaAdaptedIndexMonth?: string | null;
}): Promise<{
  currentIndex: number;
  currentIndexMonth: string;
  unrestrictedNewRent: number;
  newRent: number;
  epcIndexationFactor: number;
  epcRestricted: boolean;
  correctionApplied: boolean;
  // Anniversary month (1..12) whose Flemish correction factor was applied, else null.
  correctionMonth: number | null;
  formulaNote: string | undefined;
  // Brussels details for the landlord (factor, label, anniversary period), else null.
  brussels: BrusselsEpcInfo | null;
  // Wallonia PEB rule of 2022-2023 (base rent and index used), else null.
  wallonia: WalloniaPebInfo | null;
  // Flanders: announced (not voted) indexation ban that names this lease's label, else null.
  announcedRestriction: FlandersAnnouncedRestriction | null;
  // Set when the rent may not be indexed at all; newRent then equals the current rent.
  indexationBlocked: IndexationBlockReason | null;
  effectiveDate: string;
  // Legal anniversary date: drives the EPC rules and next year's applicability.
  indexationDate: string;
  // Rent due dates the landlord may pick as the start of the new rent, newest first, default first.
  effectiveDateOptions: string[];
  // Informational "risen so far" figure, using the latest published index.
  latestIndex: number;
  latestIndexMonth: string;
  newRentAtLatest: number;
  // Applicability: indexation may be applied once a year from the anniversary.
  canApply: boolean;
  applicableFrom: string;
  // Next upcoming anniversary -- for a "coming up" forecast at the latest index.
  nextAnniversary: string;
  // True only when the index for the month before the most recent anniversary
  // is published (false on the latest-index fallback and before the first
  // anniversary).
  currentIndexPublished: boolean;
}> {
  const startDate = new Date(input.startDate);
  const startMonth = startDate.getMonth();
  const startDay = startDate.getDate();
  const today = input.today ?? new Date();
  const paymentDay = normalizePaymentDay(input.paymentDay ?? 1);

  // Latest published index -- how much the rent has already risen, even before
  // this lease's anniversary comes round again.
  const latest = await getLatestHealthIndex();
  const latestIndex = latest ? Number(latest.value) : input.baseIndex;
  const latestIndexMonth = latest ? `${latest.year}-${latest.month}` : "";

  // The applicable indexation is the one for the most recent anniversary that has
  // already occurred; it uses the health index of the month BEFORE that
  // anniversary (NOT this calendar year's, which for a lease whose anniversary is
  // later in the year would be an unpublished, future month).
  let anniversaryYear = today.getFullYear();
  if (new Date(anniversaryYear, startMonth, startDay) > today) anniversaryYear -= 1;
  const anniversaryHasPassed = anniversaryYear > startDate.getFullYear();

  let currentIndex: number;
  let currentIndexPublished = false;
  let currentIndexYearStr: string;
  let currentIndexMonthStr: string;
  let effectiveDateStr: string;
  // Legal indexation date (the anniversary). Drives the Flemish EPC rules, which
  // depend on when the indexation is due, not on when the new rent starts.
  let indexationDateStr: string;
  if (anniversaryHasPassed) {
    const idxDate = new Date(anniversaryYear, startMonth - 1, 1); // month before the anniversary
    currentIndexYearStr = String(idxDate.getFullYear());
    currentIndexMonthStr = String(idxDate.getMonth() + 1).padStart(2, "0");
    const v = await getHealthIndexValue(currentIndexYearStr, currentIndexMonthStr);
    // If that month isn't published yet, fall back to the latest available index.
    currentIndex = v ? Number(v) : latestIndex;
    currentIndexPublished = Boolean(v);
    // The new rent starts with the first rent due on or after the anniversary.
    // A late application takes effect going forward, from the next rent due
    // after today, never in the middle of a period. The landlord may pick an
    // earlier due date from effectiveDateOptions, within the legal limits.
    const anniv = new Date(anniversaryYear, startMonth, startDay);
    indexationDateStr = localYmd(anniv);
    const from = anniv > today ? anniv : addDays(today, 1);
    effectiveDateStr = localYmd(firstDueOnOrAfter(from, paymentDay));
  } else {
    // Before the first anniversary there is nothing to apply: the legal "current"
    // index equals the base (0 change) and we avoid looking up a future month.
    currentIndex = input.baseIndex;
    const baseRefDate = new Date(startDate);
    baseRefDate.setMonth(startDate.getMonth() - 1);
    currentIndexYearStr = String(baseRefDate.getFullYear());
    currentIndexMonthStr = String(baseRefDate.getMonth() + 1).padStart(2, "0");
    const firstAnniversary = new Date(startDate);
    firstAnniversary.setFullYear(startDate.getFullYear() + 1);
    effectiveDateStr = firstAnniversary.toISOString().split("T")[0]!;
    indexationDateStr = effectiveDateStr;
  }

  // Wallonia: the base fixed by the 2022-2023 PEB rule, if the lease has one.
  const wallonia =
    input.region === "wallonia"
      ? await resolveWalloniaPeb({
          baseRent: input.baseRent,
          baseIndex: input.baseIndex,
          startDate: input.startDate,
          leaseType: input.leaseType,
          epcLabel: input.epcLabel,
          indexationDate: indexationDateStr,
          storedLabel: input.walloniaPebLabel2022 ?? null,
          storedRent: input.walloniaAdaptedRent ?? null,
          storedIndex: input.walloniaAdaptedIndex ?? null,
          storedIndexMonth: input.walloniaAdaptedIndexMonth ?? null,
        })
      : null;

  // Apply EPC restrictions for a given "current" index value.
  const applyEpc = (atIndex: number) => {
    const unrestricted = calculateIndexedRent(input.baseRent, input.baseIndex, atIndex);
    if (input.region === "brussels") {
      const r = applyBrusselsEpcRestriction({
        baseRent: input.baseRent,
        unrestrictedNewRent: unrestricted,
        epcLabel: input.epcLabel,
        startDate: input.startDate,
        anniversaryDate: indexationDateStr,
        persistedFactor: input.brusselsEpcFactor ?? null,
        registered: input.leaseRegistered ?? false,
        currentRent: input.currentRent ?? input.baseRent,
      });
      return { unrestricted, newRent: r.newRent, factor: r.factor, epcRestricted: r.restricted, correctionApplied: r.correctionApplied, correctionMonth: null as number | null, note: r.note, brussels: r.info, wallonia: null as WalloniaPebInfo | null, blocked: r.blocked };
    }
    if (input.region === "flanders") {
      const r = applyFlandersEpcRestriction(
        input.baseRent,
        unrestricted,
        input.epcLabel,
        input.startDate,
        indexationDateStr,
        input.leaseType
      );
      return { unrestricted, newRent: r.newRent, factor: r.factor, epcRestricted: r.restricted, correctionApplied: r.correctionApplied, correctionMonth: r.correctionMonth, note: r.note, brussels: null as BrusselsEpcInfo | null, wallonia: null as WalloniaPebInfo | null, blocked: null as IndexationBlockReason | null };
    }
    if (input.region === "wallonia" && wallonia) {
      const r = applyWalloniaPebRestriction({
        unrestrictedNewRent: unrestricted,
        atIndex,
        info: wallonia,
        currentRent: input.currentRent ?? input.baseRent,
      });
      return { unrestricted, newRent: r.newRent, factor: r.factor, epcRestricted: r.restricted, correctionApplied: false, correctionMonth: null as number | null, note: r.note, brussels: null as BrusselsEpcInfo | null, wallonia: wallonia as WalloniaPebInfo | null, blocked: r.blocked };
    }
    // Wallonia lease outside the 2022-2023 PEB rule, or no regional rule.
    return { unrestricted, newRent: unrestricted, factor: 1.0, epcRestricted: false, correctionApplied: false, correctionMonth: null as number | null, note: undefined as string | undefined, brussels: null as BrusselsEpcInfo | null, wallonia: null as WalloniaPebInfo | null, blocked: null as IndexationBlockReason | null };
  };

  const legal = applyEpc(currentIndex);
  const atLatest = applyEpc(latestIndex);

  // Indexation may be applied once a year, from the anniversary of the later of
  // (last indexation, contract start). Before that date it's informational only.
  const { canApply, applicableFrom: applicableFromStr } = getIndexationApplicability({
    startDate: input.startDate,
    lastIndexationDate: input.lastIndexationDate,
    indexationFirstDate: input.indexationFirstDate,
    today,
  });
  const firstDateStr = calendarDateOrNull(input.indexationFirstDate);

  let effectiveDateOptions = [effectiveDateStr];
  if (anniversaryHasPassed) {
    const opts = computeEffectiveDateOptions({
      indexationDate: indexationDateStr,
      paymentDay,
      leaseType: input.leaseType,
      today,
      applicable: canApply,
    });
    effectiveDateStr = opts.effectiveDate;
    effectiveDateOptions = opts.options;
  }

  // Keep the offered dates consistent with the gate.
  if (!canApply && firstDateStr && applicableFromStr === firstDateStr) {
    // The postponement is what blocks, so the only date worth offering is the
    // first rent due on or after it, not a due date in the meantime.
    effectiveDateStr = localYmd(firstDueOnOrAfter(parseLocalDate(firstDateStr), paymentDay));
    effectiveDateOptions = [effectiveDateStr];
  } else if (canApply && firstDateStr) {
    // The landlord may pick an earlier due date, but never one before the
    // contractually agreed first indexation.
    const allowed = effectiveDateOptions.filter((d) => d >= firstDateStr);
    effectiveDateOptions = allowed.length > 0 ? allowed : [effectiveDateStr];
  }

  // Next upcoming anniversary (strictly after today), never before the agreed
  // first indexation date: the web forecast, the upcoming list and the contract
  // schedule all read this.
  let nextAnnivYear = today.getFullYear();
  if (new Date(nextAnnivYear, startMonth, startDay) <= today) nextAnnivYear += 1;
  const nextAnniversaryStr = deferAnniversary(
    localYmd(new Date(nextAnnivYear, startMonth, startDay)),
    input.indexationFirstDate
  );

  return {
    currentIndex,
    currentIndexMonth: `${currentIndexYearStr}-${currentIndexMonthStr}`,
    unrestrictedNewRent: legal.unrestricted,
    newRent: legal.newRent,
    epcIndexationFactor: legal.factor,
    epcRestricted: legal.epcRestricted,
    correctionApplied: legal.correctionApplied,
    correctionMonth: legal.correctionMonth,
    formulaNote: legal.note,
    brussels: legal.brussels,
    wallonia: legal.wallonia,
    announcedRestriction: getFlandersAnnouncedRestriction(input.region, input.epcLabel, input.leaseType),
    indexationBlocked: legal.blocked,
    effectiveDate: effectiveDateStr,
    indexationDate: indexationDateStr,
    effectiveDateOptions,
    latestIndex,
    latestIndexMonth,
    newRentAtLatest: atLatest.newRent,
    canApply,
    applicableFrom: applicableFromStr,
    nextAnniversary: nextAnniversaryStr,
    currentIndexPublished,
  };
}

// =====================================================================
// EPC restriction helper functions
// =====================================================================

export type IndexationBlockReason = "brussels_no_epc" | "brussels_not_registered" | "wallonia_index_missing";

export type WalloniaPebInfo = {
  // PEB label of the 2022-2023 window ("none" without a certificate).
  label: string;
  // "lease": the label set on the lease; "property": the property's current label.
  labelSource: "lease" | "property";
  // Share of the increase allowed in the window: 1, 0.75, 0.5 or 0.
  share: number;
  // Anniversary of the lease in the window (YYYY-MM-DD).
  windowAnniversary: string;
  // How the indexation being computed relates to the window anniversary.
  phase: "before" | "window" | "after";
  // "Loyer adapté PEB", the base rent from the window on. Null when the label
  // allowed full indexation (the contract base keeps applying) or when an index
  // needed to compute it is missing.
  adaptedRent: number | null;
  // Health index of the month before the window anniversary, and that month (YYYY-MM).
  adaptedIndex: number | null;
  adaptedIndexMonth: string;
  // Rent due before the window anniversary and the indexed rent at it (for the letter).
  rentDueBefore: number | null;
  indexedAtWindow: number | null;
  // True when the adapted rent and index came from the lease (stored earlier).
  fromLease: boolean;
  // Set when a health index needed for the computation is missing (YYYY-MM).
  missingIndexMonth: string | null;
};

const round2 = (x: number): number => Math.round(x * 100) / 100;

/**
 * Anniversary of a Walloon lease in the PEB window (1 November 2022 to
 * 31 October 2023), as YYYY-MM-DD, or null when the lease took effect on or
 * after 1 November 2022 (the rule does not apply to it).
 */
export function walloniaWindowAnniversary(startDate: string): string | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(startDate);
  if (!m) return null;
  if (startDate.slice(0, 10) >= WALLONIA_PEB_WINDOW_START) return null;
  const month = Number(m[2]);
  const day = Number(m[3]);
  const year = month >= 11 ? 2022 : 2023;
  // Through a Date so that 29 February becomes 1 March, like the other anniversary code.
  return localYmd(new Date(year, month - 1, day));
}

/** YYYY-MM of the month before the month of a YYYY-MM-DD date. */
function monthBeforeYm(ymd: string): string {
  const y = Number(ymd.slice(0, 4));
  const mo = Number(ymd.slice(5, 7));
  const d = new Date(y, mo - 2, 1);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}`;
}

/**
 * Walloon "loyer adapté PEB" (decree of 19 October 2022): the rent due before
 * the window anniversary plus the allowed share of the increase. The rent due
 * is the rent indexed for the previous year (even if that indexation was never
 * asked), or the contract rent when the window anniversary is the first one.
 * Rounded to the cent at the end, as in the official examples.
 */
export function walloniaAdaptedRent(input: {
  baseRent: number;
  baseIndex: number;
  windowIndex: number;
  previousIndex: number | null;
  share: number;
}): { adaptedRent: number; rentDueBefore: number; indexedAtWindow: number } {
  const indexed = (input.baseRent * input.windowIndex) / input.baseIndex;
  const due =
    input.previousIndex == null ? input.baseRent : (input.baseRent * input.previousIndex) / input.baseIndex;
  return {
    adaptedRent: round2(due + input.share * (indexed - due)),
    rentDueBefore: round2(due),
    indexedAtWindow: round2(indexed),
  };
}

/**
 * Work out the Walloon PEB base for a lease: the window anniversary, the label
 * in force then and, for D to G or no certificate, the adapted rent and index.
 * Values stored on the lease win, so a later certificate never changes the
 * base. Returns null when the rule does not apply (lease in force from
 * 1 November 2022 on, or a commercial lease, which follows federal law).
 */
export async function resolveWalloniaPeb(input: {
  baseRent: number;
  baseIndex: number;
  startDate: string;
  leaseType: string;
  epcLabel: string | null;
  indexationDate: string;
  storedLabel: string | null;
  storedRent: number | null;
  storedIndex: number | null;
  storedIndexMonth: string | null;
}): Promise<WalloniaPebInfo | null> {
  if (input.leaseType === "commercial") return null;
  const windowAnniversary = walloniaWindowAnniversary(input.startDate);
  if (!windowAnniversary) return null;

  const storedLabel = input.storedLabel && input.storedLabel.trim() !== "" ? input.storedLabel : null;
  const label = storedLabel ?? (input.epcLabel || "none");
  const share = WALLONIA_PEB_INDEXATION_SHARE[label] ?? 0;
  const indexationDate = input.indexationDate.slice(0, 10);
  const phase: WalloniaPebInfo["phase"] =
    indexationDate < windowAnniversary ? "before" : indexationDate === windowAnniversary ? "window" : "after";
  const adaptedIndexMonth = monthBeforeYm(windowAnniversary);

  const info: WalloniaPebInfo = {
    label,
    labelSource: storedLabel ? "lease" : "property",
    share,
    windowAnniversary,
    phase,
    adaptedRent: null,
    adaptedIndex: null,
    adaptedIndexMonth,
    rentDueBefore: null,
    indexedAtWindow: null,
    fromLease: false,
    missingIndexMonth: null,
  };

  const valid = (v: number | null): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;
  if (valid(input.storedRent) && valid(input.storedIndex)) {
    return {
      ...info,
      adaptedRent: input.storedRent,
      adaptedIndex: input.storedIndex,
      adaptedIndexMonth: input.storedIndexMonth || adaptedIndexMonth,
      fromLease: true,
    };
  }
  if (share >= 1) return info;

  const windowIndexRaw = await getHealthIndexValue(adaptedIndexMonth.slice(0, 4), adaptedIndexMonth.slice(5, 7));
  if (!windowIndexRaw) return { ...info, missingIndexMonth: adaptedIndexMonth };
  const windowIndex = Number(windowIndexRaw);

  // The rent due before the window is the one indexed at the previous
  // anniversary, when there was one (not for a lease in its first year).
  const previousAnniversaryYear = Number(windowAnniversary.slice(0, 4)) - 1;
  let previousIndex: number | null = null;
  if (previousAnniversaryYear > Number(input.startDate.slice(0, 4))) {
    const prevMonth = monthBeforeYm(`${previousAnniversaryYear}${windowAnniversary.slice(4)}`);
    const raw = await getHealthIndexValue(prevMonth.slice(0, 4), prevMonth.slice(5, 7));
    if (!raw) return { ...info, missingIndexMonth: prevMonth };
    previousIndex = Number(raw);
  }

  const r = walloniaAdaptedRent({
    baseRent: input.baseRent,
    baseIndex: input.baseIndex,
    windowIndex,
    previousIndex,
    share,
  });
  return { ...info, adaptedIndex: windowIndex, ...r };
}

/**
 * Apply the Walloon PEB rule to one indexation.
 *
 * - Before the window anniversary, or a label that allowed full indexation and
 *   no stored adapted rent: the standard indexation.
 * - At the window anniversary: the adapted rent (D 75%, E 50% of the increase).
 *   For F, G or no certificate the rent stays as it is (never above the rent
 *   due before the window).
 * - After it: adapted rent x current index / index of the month before the
 *   window anniversary, for the rest of the lease.
 * - A health index needed to compute the adapted rent is missing: no
 *   indexation until it is available.
 *
 * Guard: never above the standard indexed rent.
 */
export function applyWalloniaPebRestriction(input: {
  unrestrictedNewRent: number;
  atIndex: number;
  info: WalloniaPebInfo;
  currentRent: number;
}): {
  newRent: number;
  factor: number;
  restricted: boolean;
  note: string | undefined;
  blocked: IndexationBlockReason | null;
} {
  const { info } = input;
  const full = {
    newRent: input.unrestrictedNewRent,
    factor: 1.0,
    restricted: false,
    note: undefined,
    blocked: null,
  };
  if (info.phase === "before") return full;
  if (info.missingIndexMonth) {
    return {
      newRent: input.currentRent,
      factor: 0,
      restricted: true,
      note: `Wallonia: the health index of ${info.missingIndexMonth} is needed for the 2022-2023 PEB rule and is missing`,
      blocked: "wallonia_index_missing",
    };
  }
  if (info.adaptedRent === null || info.adaptedIndex === null) return full;

  if (info.phase === "window") {
    const atWindow = info.share <= 0 ? Math.min(input.currentRent, info.adaptedRent) : info.adaptedRent;
    return {
      newRent: Math.min(input.unrestrictedNewRent, atWindow),
      factor: info.share,
      restricted: true,
      note: `Wallonia PEB ${info.label}: ${info.share * 100}% of the increase in the 2022-2023 window, adapted rent ${info.adaptedRent.toFixed(2)}`,
      blocked: null,
    };
  }

  const indexed = round2((info.adaptedRent * input.atIndex) / info.adaptedIndex);
  return {
    newRent: Math.min(input.unrestrictedNewRent, indexed),
    factor: info.share,
    restricted: true,
    note: `Wallonia: base rent ${info.adaptedRent.toFixed(2)} (adapted rent, PEB ${info.label}, ${info.windowAnniversary}), base index ${info.adaptedIndex.toFixed(2)}${info.fromLease ? ", stored on the lease" : ""}`,
    blocked: null,
  };
}


export type BrusselsEpcInfo = {
  // EPB label used for the decision ("none" without a certificate).
  label: string;
  // Lease took effect before 14 October 2022.
  beforeCutoff: boolean;
  // Anniversary period of the lease (see BRUSSELS_EPC_CORRECTION_FACTORS).
  anniversaryPeriod: BrusselsAnniversaryPeriod;
  // Correction factor applied, or null when the rent indexes in full or is blocked.
  factor: number | null;
  // True when the factor came from the lease (stored at an earlier indexation).
  factorFromLease: boolean;
};

/**
 * Anniversary period of a lease for the Brussels table: the start month, with
 * October split into 1 to 13 ("10a") and 14 to 31 ("10b"). Read from the
 * YYYY-MM-DD string so no timezone can shift the day.
 */
export function brusselsAnniversaryPeriod(startDate: string): BrusselsAnniversaryPeriod {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(startDate);
  const d = m ? null : new Date(startDate);
  const month = m ? Number(m[2]) : d!.getMonth() + 1;
  const day = m ? Number(m[3]) : d!.getDate();
  if (month === 10) return day >= 14 ? "10b" : "10a";
  return String(month) as BrusselsAnniversaryPeriod;
}

/** Official Brussels correction factor for a label and anniversary period, or 1 when none applies. */
export function getBrusselsCorrectionFactor(epcLabel: string | null, period: BrusselsAnniversaryPeriod): number {
  const label = epcLabel || "none";
  if (!BRUSSELS_EPC_CORRECTED_LABELS.includes(label)) return 1;
  const row = BRUSSELS_EPC_CORRECTION_FACTORS[period];
  return label === "E" ? row.e : row.fg;
}

/** EPB labels A++ to D: a certificate this good ends a stored Brussels correction factor. */
export function isBrusselsLabelBetterThanE(epcLabel: string | null): boolean {
  if (!epcLabel || epcLabel === "none") return false;
  return ["A++", "A+", "A", "B", "C", "D"].includes(epcLabel);
}

/**
 * Apply the Brussels EPB rules to an indexation (Brussels Housing Code
 * art. 224/2, ordinance of 13 October 2023).
 *
 * - Not registered, or no EPB certificate: no indexation. The rent stays as it is.
 * - Lease took effect on or after 14 October 2022: full indexation, any label.
 * - Older lease with EPB A++ to D and no stored factor: full indexation.
 * - Older lease with EPB E, F or G: new rent = round2(standard indexed rent x
 *   correction factor). The factor multiplies the whole indexed rent. A factor
 *   stored on the lease at an earlier indexation is reused, even if the label
 *   changed since, until it is cleared by recording a better certificate.
 *
 * Guards: the result never exceeds the standard indexed rent. Like Flanders,
 * a corrected rent does not go below the base rent, unless the standard indexed
 * rent itself is lower (a falling index).
 */
export function applyBrusselsEpcRestriction(input: {
  baseRent: number;
  unrestrictedNewRent: number;
  epcLabel: string | null;
  startDate: string;
  anniversaryDate: string;
  persistedFactor?: number | null;
  registered: boolean;
  currentRent?: number;
}): {
  newRent: number;
  factor: number;
  restricted: boolean;
  correctionApplied: boolean;
  note: string | undefined;
  info: BrusselsEpcInfo;
  blocked: IndexationBlockReason | null;
} {
  const label = input.epcLabel || "none";
  const period = brusselsAnniversaryPeriod(input.startDate);
  const beforeCutoff = input.startDate.slice(0, 10) < BRUSSELS_EPC_CUTOFF;
  const unchangedRent = input.currentRent ?? input.baseRent;
  const info: BrusselsEpcInfo = { label, beforeCutoff, anniversaryPeriod: period, factor: null, factorFromLease: false };

  if (!input.registered) {
    return {
      newRent: unchangedRent,
      factor: 0,
      restricted: true,
      correctionApplied: false,
      note: "Brussels: the lease is not registered, so the rent may not be indexed",
      info,
      blocked: "brussels_not_registered",
    };
  }
  if (label === "none") {
    return {
      newRent: unchangedRent,
      factor: 0,
      restricted: true,
      correctionApplied: false,
      note: "Brussels: no EPB certificate was given to the tenant, so the rent may not be indexed",
      info,
      blocked: "brussels_no_epc",
    };
  }

  const full = {
    newRent: input.unrestrictedNewRent,
    factor: 1.0,
    restricted: false,
    correctionApplied: false,
    note: undefined as string | undefined,
    info,
    blocked: null as IndexationBlockReason | null,
  };
  // Leases that took effect on or after 14 October 2022 index in full.
  if (!beforeCutoff) return full;

  const stored = input.persistedFactor;
  const hasStored = typeof stored === "number" && Number.isFinite(stored) && stored > 0 && stored < 1;
  if (!hasStored && !BRUSSELS_EPC_CORRECTED_LABELS.includes(label)) return full;

  const factor = hasStored ? stored! : getBrusselsCorrectionFactor(label, period);
  const corrected = Math.round(input.unrestrictedNewRent * factor * 100) / 100;
  const newRent = Math.min(input.unrestrictedNewRent, Math.max(corrected, input.baseRent));
  return {
    newRent,
    factor,
    restricted: true,
    correctionApplied: true,
    note: `Brussels correction factor ${factor} applied (EPB ${label}, lease effective before 14/10/2022, anniversary period ${period}${hasStored ? ", factor stored on the lease" : ""})`,
    info: { ...info, factor, factorFromLease: hasStored },
    blocked: null,
  };
}

export type FlandersAnnouncedRestriction = {
  // First year of the announced indexation ban and the labels it names.
  fromYear: number;
  labels: string[];
  // Always false until a decree is voted and FLANDERS_FUTURE_BAN_IN_FORCE is set.
  inForce: boolean;
};

/**
 * The announced Flemish indexation ban that would hit this lease, for a notice
 * to the landlord, or null. Only residential leases (not student or commercial)
 * whose EPC label is named. Returned whether or not the ban is in force.
 */
export function getFlandersAnnouncedRestriction(
  region: string,
  epcLabel: string | null,
  leaseType: string
): FlandersAnnouncedRestriction | null {
  if (region !== "flanders" || leaseType === "student" || leaseType === "commercial") return null;
  const label = epcLabel || "none";
  const years = Object.keys(FLANDERS_FUTURE_RESTRICTIONS)
    .map(Number)
    .sort((a, b) => a - b);
  for (const year of years) {
    const r = FLANDERS_FUTURE_RESTRICTIONS[year]!;
    if (r.bannedLabels.includes(label)) {
      return { fromYear: year, labels: [...r.bannedLabels], inForce: FLANDERS_FUTURE_BAN_IN_FORCE };
    }
  }
  return null;
}

type FlandersEpcResult = {
  newRent: number;
  factor: number;
  restricted: boolean;
  correctionApplied: boolean;
  correctionMonth: number | null;
  note: string | undefined;
};

const MONTH_NAMES_EN = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/**
 * Official Flemish correction factor for indexations after the 2022-2023 freeze.
 * Returns 1 for labels that need no correction (A++ to C), column d for EPC D
 * and column efNone for E, F, G, no EPC or any unknown label.
 */
export function getFlandersCorrectionFactor(epcLabel: string | null, anniversaryMonth: number): number {
  const label = epcLabel || "none";
  if (FLANDERS_EPC_NEEDS_CORRECTION[label] === false) return 1;
  const row = FLANDERS_EPC_CORRECTION_FACTORS[anniversaryMonth];
  if (!row) return 1;
  return label === "D" ? row.d : row.efNone;
}

/**
 * Apply EPC-based indexation restrictions for Flanders.
 *
 * Rules:
 * 1. Only applies to residential leases (NOT student) started BEFORE Oct 1, 2022
 * 2. During freeze period (Oct 1, 2022 to Sep 30, 2023):
 *    - A+/A/B/C: 100%, D: 50%, E/F/G/none: 0%
 * 3. After freeze (from Oct 1, 2023):
 *    - All labels can index again, BUT D/E/F/G/none contracts multiply the
 *      standard indexed rent by the official correction factor for the lease's
 *      anniversary month (FLANDERS_EPC_CORRECTION_FACTORS, column d for EPC D,
 *      efNone for E/F/G/none).
 *    - This correction is permanent for the contract's lifetime unless a better EPC is obtained.
 * 4. Announced, not law: no indexation for E and F from 2028
 *    (FLANDERS_FUTURE_RESTRICTIONS). Only enforced when banInForce is true
 *    (FLANDERS_FUTURE_BAN_IN_FORCE, false until a decree is published);
 *    until then the result carries a notice (getFlandersAnnouncedRestriction).
 */
export function applyFlandersEpcRestriction(
  baseRent: number,
  unrestrictedNewRent: number,
  epcLabel: string | null,
  leaseStartDate: string,
  indexationDate: string,
  leaseType: string,
  banInForce: boolean = FLANDERS_FUTURE_BAN_IN_FORCE,
): FlandersEpcResult {
  const label = epcLabel || "none";
  const leaseStart = new Date(leaseStartDate);
  const indexDate = new Date(indexationDate);
  const freezeStart = new Date(FLANDERS_EPC_FREEZE_START);
  const freezeEnd = new Date(FLANDERS_EPC_FREEZE_END);

  // Rule: does not apply to student leases
  if (leaseType === "student") {
    return { newRent: unrestrictedNewRent, factor: 1.0, restricted: false, correctionApplied: false, correctionMonth: null, note: undefined };
  }

  // Rule: only applies to contracts started BEFORE Oct 1, 2022
  if (leaseStart >= freezeStart) {
    return { newRent: unrestrictedNewRent, factor: 1.0, restricted: false, correctionApplied: false, correctionMonth: null, note: undefined };
  }

  // Announced bans: only once a decree makes them law.
  const indexYear = indexDate.getFullYear();
  for (const [yearStr, restriction] of banInForce ? Object.entries(FLANDERS_FUTURE_RESTRICTIONS) : []) {
    const year = Number(yearStr);
    if (indexYear >= year && restriction.bannedLabels.includes(label)) {
      return {
        newRent: baseRent,
        factor: 0.0,
        restricted: true,
        correctionApplied: false,
        correctionMonth: null,
        note: `Flanders: EPC label ${label} is banned from indexation from ${year} onwards`,
      };
    }
  }

  // During the freeze period
  if (indexDate >= freezeStart && indexDate <= freezeEnd) {
    const factor = FLANDERS_EPC_FREEZE_FACTOR[label] ?? 0.0;
    if (factor >= 1.0) {
      return { newRent: unrestrictedNewRent, factor: 1.0, restricted: false, correctionApplied: false, correctionMonth: null, note: undefined };
    }
    const increase = unrestrictedNewRent - baseRent;
    const newRent = Number((baseRent + increase * factor).toFixed(2));
    return {
      newRent,
      factor,
      restricted: true,
      correctionApplied: false,
      correctionMonth: null,
      note: `Flanders freeze period: ${factor === 0 ? "no" : `only ${factor * 100}% of`} indexation allowed for EPC label ${label}`,
    };
  }

  // After the freeze: multiply the standard indexed rent by the official
  // correction factor for the anniversary month.
  if (indexDate > freezeEnd && FLANDERS_EPC_NEEDS_CORRECTION[label]) {
    // Start dates are YYYY-MM-DD and parse as UTC; read the month in UTC so the
    // local timezone cannot shift it.
    const anniversaryMonth = leaseStart.getUTCMonth() + 1;
    const factor = getFlandersCorrectionFactor(epcLabel, anniversaryMonth);
    const corrected = Math.round(unrestrictedNewRent * factor * 100) / 100;
    return {
      // Indexation never takes the rent below the base rent (a falling index
      // combined with the factor could otherwise do so).
      newRent: Math.max(corrected, baseRent),
      factor,
      restricted: true,
      correctionApplied: true,
      correctionMonth: anniversaryMonth,
      note: `Flanders correction factor for anniversary month ${MONTH_NAMES_EN[anniversaryMonth - 1]} applied (EPC ${label}): x ${factor}`,
    };
  }

  return { newRent: unrestrictedNewRent, factor: 1.0, restricted: false, correctionApplied: false, correctionMonth: null, note: undefined };
}

export type IndexationCore = Awaited<ReturnType<typeof computeIndexationCore>>;

/** Labels accepted for the Walloon 2022-2023 PEB label ("none" = no certificate). */
export const WALLONIA_PEB_LABELS = ["A++", "A+", "A", "B", "C", "D", "E", "F", "G", "none"] as const;

/**
 * Walloon PEB fields of a lease row, as computeIndexationCore expects them.
 * Values stored as decimal strings become numbers; anything else is null.
 */
export function walloniaInputsFromLease(lease: {
  walloniaPebLabel2022?: string | null;
  walloniaAdaptedRent?: string | null;
  walloniaAdaptedIndex?: string | null;
  walloniaAdaptedIndexMonth?: string | null;
}): {
  walloniaPebLabel2022: string | null;
  walloniaAdaptedRent: number | null;
  walloniaAdaptedIndex: number | null;
  walloniaAdaptedIndexMonth: string | null;
} {
  const num = (v: string | null | undefined): number | null => {
    if (v == null || v === "") return null;
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  };
  return {
    walloniaPebLabel2022: lease.walloniaPebLabel2022 || null,
    walloniaAdaptedRent: num(lease.walloniaAdaptedRent),
    walloniaAdaptedIndex: num(lease.walloniaAdaptedIndex),
    walloniaAdaptedIndexMonth: lease.walloniaAdaptedIndexMonth || null,
  };
}

/**
 * Lease columns to store when an indexation is applied to a Walloon lease
 * whose 2022-2023 PEB base is not stored yet. From then on the base is fixed,
 * whatever certificate the property gets later. Empty when there is nothing to
 * store (rule not applicable, already stored, window not reached yet or an
 * index missing).
 */
export function walloniaColumnsToStore(info: WalloniaPebInfo | null): {
  walloniaPebLabel2022?: string;
  walloniaAdaptedRent?: string;
  walloniaAdaptedIndex?: string;
  walloniaAdaptedIndexMonth?: string;
} {
  if (!info || info.fromLease || info.phase === "before" || info.missingIndexMonth) return {};
  const label = { walloniaPebLabel2022: info.label.slice(0, 4) };
  if (info.adaptedRent === null || info.adaptedIndex === null) return label;
  return {
    ...label,
    walloniaAdaptedRent: info.adaptedRent.toFixed(2),
    walloniaAdaptedIndex: info.adaptedIndex.toFixed(2),
    walloniaAdaptedIndexMonth: info.adaptedIndexMonth,
  };
}
