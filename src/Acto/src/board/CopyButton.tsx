import { useEffect, useRef, useState, type ReactNode } from 'react';

/** How long a Copy button shows its ✓ after the copy [user, 2026-12-25: "after 2 sec back to former"]. */
export const COPIED_MS = 2000;

/**
 * A Copy button: once the copy has run it shows a ✓ for two seconds, then its label again [user, 2026-12-25: "click on copy
 * and after operation copy ended shows V mark and after 2 sec back to former. apply to all copy buttons"]. The label stays,
 * faded to a ghost under the ✓ [user, 2026-12-25], so the button keeps its width and the bar does not jump; screen readers hear "Copied".
 */
export function CopyButton({ onCopy, className, children = 'Copy' }: { onCopy: () => void; className?: string; children?: ReactNode }) {
  const [done, setDone] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const click = () => {
    onCopy();
    setDone(true);
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setDone(false), COPIED_MS);
  };
  return (
    <button type="button" className={`copy-btn${done ? ' copied' : ''}${className ? ` ${className}` : ''}`} aria-label={done ? 'Copied' : undefined} onClick={click}>
      <span className="copy-label">{children}</span>
      {done && <span className="copy-ok" aria-hidden="true">✓</span>}
    </button>
  );
}
