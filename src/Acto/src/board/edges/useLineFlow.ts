import { useLayoutEffect, useRef, useSyncExternalStore, type RefObject } from 'react';
import type { Id } from '../../model/graph';
import { ringMotion } from '../ringMotion';

/** Which workflows fire a line, and which of them are live now (toFlow). */
export interface LineMovers { movers?: readonly Id[]; liveMovers?: readonly Id[] }
const NONE: readonly Id[] = [];

/**
 * A line's moving dashes, exactly as its workflow's ring [user, 2026-12-26: "the wire behave exactly the same as the spinner"]:
 * they begin with the ring's first turn, take its speed every frame, slow to rest with it, and while the ring fades their gaps
 * close to the solid line. A line several workflows fire keeps the fastest ring's speed. True while the dashes show
 * (board.css .running: the wire-flow animation, whose playback rate is set here).
 */
export function useLineFlow({ movers = NONE, liveMovers = NONE }: LineMovers): { flowing: boolean; line: RefObject<SVGPathElement | null> } {
  const line = useRef<SVGPathElement>(null);
  const flowing = useSyncExternalStore(ringMotion.subscribe, () => ringMotion.line(movers, liveMovers) !== null);
  const key = `${movers.join()}|${liveMovers.join()}`;
  useLayoutEffect(() => {
    const el = line.current;
    if (!flowing || !el) return;
    let flow: Animation | undefined;
    const follow = () => {
      const t = ringMotion.line(movers, liveMovers);
      if (!t) return;
      if (!flow || flow.playState === 'idle') flow = el.getAnimations?.().find((a) => (a as CSSAnimation).animationName === 'wire-flow');
      if (flow && flow.playbackRate !== t.rate) flow.playbackRate = t.rate;
      if (t.gone > 0) el.style.setProperty('--flow-dash', `${7 + 4 * t.gone} ${4 - 4 * t.gone}`);
      else el.style.removeProperty('--flow-dash');
    };
    follow();
    const off = ringMotion.onTurn(follow);
    return () => { off(); el.style.removeProperty('--flow-dash'); };
    // the ids are compared by value: toFlow makes new lists for every render
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [flowing, key]);
  return { flowing, line };
}
