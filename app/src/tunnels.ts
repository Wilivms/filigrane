/**
 * Which tunnel carries the requests of the page. Used by net.ts, which knows Nym; nothing here does, so a test can run it.
 *
 * About half of the exits of the mixnet never answer (4 tunnels out of 8 on 31 December 2026), and a tunnel says that it is open
 * before anybody knows. So several are opened, one after the other, and the first that brings a real answer wins. The others are
 * closed. When the one in use dies, or when the visitor changes account, the same race gives another one, without a new page.
 * Never a direct connection: while there is no tunnel, requests wait, then fail.
 */
export interface Tunnel { fetch: typeof fetch; close(): void; /** Resolves if the tunnel says itself that it is over. */ over: Promise<void> }
export type State = "connecting" | "ready" | "failed";

/** Milliseconds between the start of one try and the next, while none has answered. */
export const PACE = [0, 3_000, 9_000, 9_000], THEN = 20_000;
/** After this time without a tunnel the page says so, and what waits fails. It goes on trying behind. */
export const LIMIT = 35_000;
/** Tries that may be alive at the same time: each one keeps the processor and the network busy. */
const MOST = 3;
/** A network that refuses at once is not asked again and again: after this many refusals the page says it. */
const REFUSALS = 4;

export class Tunnels {
  private now: Tunnel | null = null;
  private waiting: { promise: Promise<Tunnel>; yes: (t: Tunnel) => void; no: (e: Error) => void } | null = null;
  private race = 0;
  /** What waited has already failed. */
  private lost = false;
  /** Tries made since the page opened. */
  tried = 0;
  /** `dig` opens a tunnel and resolves once a server has answered through it. `late` closes one that answers after the race. */
  private readonly dig: (late: () => boolean) => Promise<Tunnel>;
  private readonly say: (state: State, why: string) => void;
  constructor(dig: (late: () => boolean) => Promise<Tunnel>, say: (state: State, why: string) => void) { this.dig = dig; this.say = say; }

  /** The tunnel to use now. Waits for the race, and fails if there is none. */
  get(): Promise<Tunnel> {
    if (this.now) return Promise.resolve(this.now);
    if (!this.waiting) this.start("");
    return this.waiting!.promise;
  }
  /** Leaves this tunnel for another. Without an argument, whichever is in use, or the race for it. */
  leave(which: Tunnel | null = this.now, why = "") {
    if (which !== this.now) return; // already replaced
    this.now?.close();
    this.now = null;
    this.start(why);
  }

  private start(why: string) {
    const race = ++this.race, over = () => race !== this.race;
    if (!this.waiting || this.lost) {
      this.lost = false;
      let yes!: (t: Tunnel) => void, no!: (e: Error) => void;
      const promise = new Promise<Tunnel>((a, b) => { yes = a; no = b; });
      promise.catch(() => {});
      this.waiting = { promise, yes, no };
    }
    this.say("connecting", why);
    let alive = 0, refused = 0, begun = 0, failed = false, last = "", timer: ReturnType<typeof setTimeout>;
    const fail = () => { if (over() || failed) return; failed = this.lost = true; this.say("failed", why || last || "no answer"); this.waiting!.no(new Error("The private connection is not available. Nothing was sent.")); };
    const deadline = setTimeout(fail, LIMIT);
    const won = (t: Tunnel) => {
      if (over()) return t.close();
      this.race++; clearTimeout(timer); clearTimeout(deadline);
      this.now = t;
      if (!failed) this.waiting!.yes(t);
      this.waiting = null; this.lost = false;
      void t.over.then(() => this.leave(t, "stopped"));
      this.say("ready", "");
    };
    const next = () => {
      clearTimeout(timer);
      if (over()) return clearTimeout(deadline);
      timer = setTimeout(next, PACE[begun + 1] ?? THEN);
      if (alive >= MOST) return;
      begun++; alive++; this.tried++;
      this.dig(over).then(won, (e) => {
        alive--; last = String((e as Error)?.message ?? e);
        if (over()) return;
        if (++refused >= REFUSALS && !alive) fail();
        else if (!failed) { clearTimeout(timer); timer = setTimeout(next, 500); }
      });
    };
    timer = setTimeout(next, PACE[0]);
  }
}
