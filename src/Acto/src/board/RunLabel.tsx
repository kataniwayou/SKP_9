/**
 * A button's label with its icon (▶, ■, or the busy ◌) drawn as a shape at the middle of the text (board.css .run-ic, .spin)
 * [user, 2026-12-25: "the stop square icon is align to bottom and not center … the spinner isn't in center"]. A font puts these
 * characters where it likes; they stay as unpainted text, so the button's name is unchanged. A label without an icon is as given.
 */
export function RunLabel({ label, busy = false }: { label: string; busy?: boolean }) {
  if (busy) return <span className="run-lab"><span className="spin" aria-hidden="true">◌</span> {label}</span>;
  const icon = label.startsWith('▶ ') ? 'go' : label.startsWith('■ ') ? 'stop' : null;
  if (!icon) return <>{label}</>;
  return <span className="run-lab"><span className={`run-ic ${icon}`}>{label[0]}</span>{label.slice(1)}</span>;
}
