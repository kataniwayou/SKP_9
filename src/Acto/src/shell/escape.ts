/**
 * Whether an Esc pressed at `target` is for something other than the open menu `menu`: a text field, another popup, or
 * an open picker outside it. The menus (the changes list, Show ▾) listen in the capture phase, so without this they
 * would take that Esc before its owner sees it.
 */
export function escapeBelongsElsewhere(target: EventTarget | null, menu: HTMLElement | null): boolean {
  if (!(target instanceof Element) || menu?.contains(target)) return false;
  const tag = target.tagName.toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || (target as HTMLElement).isContentEditable) return true;
  return target.closest('[role="dialog"], [role="listbox"], [role="menu"], [aria-expanded="true"]') !== null;
}
