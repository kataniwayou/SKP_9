import { createContext, useContext } from 'react';
import type { Id } from '../../model/graph';
import type { Point } from '../../model/geometry';
import type { Pick } from '../selection';

/** One button of an item's toolbar. */
export interface ToolbarItem {
  label: string;
  onClick: () => void;
  /** `go` / `stop` are the green and red run buttons; `danger` is Delete. */
  tone?: 'go' | 'stop' | 'danger' | 'primary';
  disabled?: boolean;
  /** A run is in flight: the button shows a spinner (aria-busy). */
  busy?: boolean;
  /** A line of text in the bar (a confirm's question), not a button. */
  note?: boolean;
  /** The button's tooltip (why a Remove is disabled, say). */
  title?: string;
}

/**
 * What the toolbar over a lone pick holds (Task 12 provides it: triangle Start/Stop · Delete, step Copy · Delete, the rest
 * Delete). null or an empty list shows no toolbar; without a provider no node or edge draws one.
 */
export type ToolbarActions = (p: Pick) => ToolbarItem[] | null;
export const ToolbarContext = createContext<ToolbarActions | null>(null);
export const useToolbarActions = () => useContext(ToolbarContext);

/**
 * Bends the wire `from` → `to` (its middle pulled by `bend`; null straightens it): one drag, one undo step. Without a
 * provider (a read-only board) wires do not bend.
 */
export type WireBend = (from: Id, to: Id, bend: Point | null) => void;
export const WireBendContext = createContext<WireBend | null>(null);
export const useWireBend = () => useContext(WireBendContext);

/**
 * Opens a step's assignment for a workflow, from the key label under the step [user, 2026-12-13]: as the Workflow tab's
 * Assignments link, but every picked workflow stays picked. Without a provider the labels are plain text.
 */
export type KeyChipOpen = (stepId: Id, workflowId: Id) => void;
export const KeyChipContext = createContext<KeyChipOpen | null>(null);
export const useKeyChipOpen = () => useContext(KeyChipContext);

/** Bends the workflow's line to a cache, as {@link WireBend} does a wire [user, 2026-11-30]. Without a provider lines do not bend. */
export type CacheBend = (workflowId: Id, cacheId: Id, bend: Point | null) => void;
export const CacheBendContext = createContext<CacheBend | null>(null);
export const useCacheBend = () => useContext(CacheBendContext);

/** Bends (or with null straightens) a workflow's entry arrow into a step; null context: a read-only board, nothing bends. */
export type EntryBend = (workflowId: Id, stepId: Id, bend: Point | null) => void;
export const EntryBendContext = createContext<EntryBend | null>(null);
export const useEntryBend = () => useContext(EntryBendContext);

/** Says why a line was refused before it was drawn (a drag out of an input point): to the Output pane. Read-only board: none. */
export type PointRefuse = (reason: string) => void;
export const PointRefuseContext = createContext<PointRefuse | null>(null);
export const usePointRefuse = () => useContext(PointRefuseContext);
