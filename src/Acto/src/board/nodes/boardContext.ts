import { createContext, useContext } from 'react';
import type { Id } from '../../model/graph';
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
  /** A Copy button: a ✓ for two seconds once it has copied (CopyButton) [user, 2026-12-25]. */
  copy?: boolean;
}

/**
 * What the toolbar over a lone pick holds (Task 12 provides it: triangle Start/Stop · Delete, step Copy · Delete, the rest
 * Delete). null or an empty list shows no toolbar; without a provider no node or edge draws one.
 */
export type ToolbarActions = (p: Pick) => ToolbarItem[] | null;
export const ToolbarContext = createContext<ToolbarActions | null>(null);
export const useToolbarActions = () => useContext(ToolbarContext);

/**
 * Opens a step's assignment for a workflow, from the key label under the step [user, 2026-12-13]: as the Workflow tab's
 * Assignments link, but every picked workflow stays picked. Without a provider the labels are plain text.
 */
export type KeyChipOpen = (stepId: Id, workflowId: Id) => void;
export const KeyChipContext = createContext<KeyChipOpen | null>(null);
export const useKeyChipOpen = () => useContext(KeyChipContext);

/** Says why a line was refused before it was drawn (a drag out of an input point): to the Output pane. Read-only board: none. */
export type PointRefuse = (reason: string) => void;
export const PointRefuseContext = createContext<PointRefuse | null>(null);
export const usePointRefuse = () => useContext(PointRefuseContext);
