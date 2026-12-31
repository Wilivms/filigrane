/**
 * Does the tunnel still work? One request without an answer says nothing: servers fail too. The tunnel is called dead when
 * requests kept missing for a while and nothing at all was answered meanwhile, and alive again with the next answer. A request
 * that waits is told as a miss when it leaves and then every TICK, because a dead tunnel does not refuse: it says nothing for a minute. Used by net.ts.
 */
export const MISSES = 3, SILENCE = 24_000, TICK = 5_000;
export function pulse(now: () => number) {
  let misses = 0, since = 0, dead = false;
  /** Tells an answer, or a miss. Returns "dead" or "alive" when that changed, otherwise null. */
  return (answered: boolean): "dead" | "alive" | null => {
    if (answered) { misses = 0; if (!dead) return null; dead = false; return "alive"; }
    if (!misses++) since = now(); // the silence is counted from the first miss: before it, maybe nobody asked
    if (dead || misses < MISSES || now() - since < SILENCE) return null;
    dead = true;
    return "dead";
  };
}
