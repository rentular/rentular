/**
 * The clause wording, combined from the three region modules.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds no sentence of its own. Each region's wording lives in its own
 * module because the three regions are three statutes, and a sentence drafted
 * for one of them is not a translation away from the next.
 */

import type { LetterLanguage } from "../lib/belgianFormat";
import type { ClauseId } from "./leaseClauses";

/** One clause as it prints: a heading and the paragraphs under it. */
export type ClauseTextEntry = { title: string; paragraphs: string[] };

/** Every clause of one region, in four languages. A gap is a compile error. */
export type RegionClauseText = Record<
  ClauseId,
  Record<LetterLanguage, ClauseTextEntry>
>;
