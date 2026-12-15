// The top bar's stroke icons and count pill [top bar strip, 2026-12-15]: one look for every button in the strip.

export const I_LAYERS = 'M8 2 2 5l6 3 6-3-6-3ZM2 8l6 3 6-3M2 11l6 3 6-3';
export const I_CHEVRON = 'm4 6 4 4 4-4';
export const I_DISCARD = 'M4 6h6a3.5 3.5 0 0 1 0 7H6M4 6l2.5-2.5M4 6l2.5 2.5';
export const I_PULL = 'M8 2v8M5 7l3 3 3-3M3 13.5h10';
export const I_PUSH = 'M8 13V5M5 8l3-3 3 3M3 2.5h10';
export const I_MOON = 'M13 9.5A5.5 5.5 0 1 1 6.5 3a4.5 4.5 0 0 0 6.5 6.5Z';
export const I_SUN = 'M8 5a3 3 0 1 0 0 6 3 3 0 0 0 0-6ZM8 1v1.5M8 13.5V15M1 8h1.5M13.5 8H15M3 3l1 1M12 12l1 1M3 13l1-1M12 4l1-1';

/** A 14px stroke icon (10px when small), hidden from screen readers: the button's word names it. */
export function Icon({ d, small = false }: { d: string; small?: boolean }) {
  return (
    <svg className={small ? 'tb-car' : 'tb-i'} viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5"
      strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={d} /></svg>
  );
}

/** A count pill. A button that carries one sets its own aria-label ("Push · 5", "Layers · 1"), as its words were before. */
export function Count({ n, className = '', title }: { n: number | string; className?: string; title?: string }) {
  return <span className={`n${className ? ` ${className}` : ''}`} title={title}>{n}</span>;
}
