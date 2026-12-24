export const STEP_W = 210;
export const STEP_H = 92;
/**
 * Screen pixels a pressed pointer may travel and still be a click (React Flow's own is 1): a hand on a mouse wobbles a few
 * when it clicks, and an item it picks must not move by them (2026-11-18).
 */
export const CLICK_SLOP = 6;

export const CACHE_W = 160;
export const CACHE_H = 56;
/** The workflow circle: its diameter (12 connection points lie on its edge). */
export const CIRCLE_D = 72;
/** A workflow node: the circle, centred at the top, over its name and run pill. Placement and overlap use the same sizes. */
export const WORKFLOW_W = 120;
export const WORKFLOW_H = CIRCLE_D + 44;
/** The circle's left edge in the node (its top is the node's top). */
export const CIRCLE_X = (WORKFLOW_W - CIRCLE_D) / 2;
