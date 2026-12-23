// How many properties a Smovin import may still create.
//
// The free plan allows 3 active properties and the import is the second path
// that inserts property rows, next to POST /properties. The decision is a pure
// function here rather than arithmetic inside the worker loop so it can be
// tested: importWriteWorker.ts starts a BullMQ worker the moment it is
// imported, so the loop itself is not loadable in a test.
//
// A remaining of null means no limit applies at all: billing is off, the
// account is exempt, or it pays for Onbeperkt (see canAddProperty).

export interface SlotState {
  /** Property slots left, or null when no limit applies. */
  remaining: number | null;
}

export interface SlotDecision {
  allowed: boolean;
  remaining: number | null;
}

/** Message shown for a property the free plan had no slot for. */
export const PLAN_LIMIT_SKIP_MESSAGE =
  "Not imported: the free plan is limited to 3 properties";

/**
 * Whether this property may be imported, and the slots left afterwards.
 *
 * A duplicate costs no slot: the import reuses the property row that is
 * already there, so nothing is created. Refusing those would stop a landlord
 * on Gratis from re-running an import to pick up new tenants or leases for
 * properties already in the account.
 */
export function decidePropertySlot(state: SlotState, isDuplicate: boolean): SlotDecision {
  if (state.remaining === null) return { allowed: true, remaining: null };
  if (isDuplicate) return { allowed: true, remaining: state.remaining };
  if (state.remaining <= 0) return { allowed: false, remaining: 0 };
  return { allowed: true, remaining: state.remaining - 1 };
}

/**
 * The same decision over a whole selection, in the order the worker walks it.
 * Returns one verdict per property plus the number of properties that had to
 * be skipped for lack of a slot.
 */
export function planImportSlots(
  isDuplicateFlags: boolean[],
  remaining: number | null
): { allowed: boolean[]; skippedPlanLimit: number } {
  let state: SlotState = { remaining };
  const allowed: boolean[] = [];
  let skippedPlanLimit = 0;

  for (const isDuplicate of isDuplicateFlags) {
    const decision = decidePropertySlot(state, isDuplicate);
    state = { remaining: decision.remaining };
    allowed.push(decision.allowed);
    if (!decision.allowed) skippedPlanLimit++;
  }

  return { allowed, skippedPlanLimit };
}
