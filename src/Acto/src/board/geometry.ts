export const STEP_W = 210;
export const STEP_H = 92;
/**
 * Screen pixels a pressed pointer may travel and still be a click (React Flow's own is 1): a hand on a mouse wobbles a few
 * when it clicks, and an item it picks must not move by them (2026-11-18).
 */
export const CLICK_SLOP = 6;

export const CACHE_W = 160;
export const CACHE_H = 56;
/**
 * The workflow circle: its diameter (12 connection points lie on its edge). 120 px, big enough to hold its icon, name and run
 * state: a name under a small circle read as the next circle's when workflows were stacked [user, 2026-12-25, mock
 * P8RwnWsNsE8VprAK3bEpTU].
 */
export const CIRCLE_D = 120;
/** A workflow node: just its circle. Placement and overlap use the same sizes. */
export const WORKFLOW_W = CIRCLE_D;
export const WORKFLOW_H = CIRCLE_D;
/** The circle's left edge in the node (its top is the node's top). */
export const CIRCLE_X = (WORKFLOW_W - CIRCLE_D) / 2;
