/**
 * The letters between a guardian and the page of its owner. They travel through the Nym mixnet from end to end: no exit, no
 * server of ours, no mail, no bot that would learn that this lender has a problem. Used by the page (letters.ts) and by the
 * guardian (scripts/src/guardian/post.ts). No network here, so that a test can run everything.
 *
 * The page says hello, with a few blocks that let the guardian answer without knowing its address (SURBs). The guardian answers
 * at once, then at every beat. All the letters have the same size, and none leaves because of what it says.
 *
 * Nym says who can open a letter, not who wrote it. A secret of 32 bytes, copied once by the owner, does: each direction has
 * its own AES-256-GCM key. A page draws a new session each time it opens, so a report of yesterday is worth nothing today.
 */
export const SIZE = 1_024;
const IV = 12, SEAL = 16, ROOM = SIZE - IV - SEAL - 2;
/** A page is forgotten when it has said nothing for this many beats, and a guardian is silent after the same time. */
export const PATIENCE = 2.5;
/** Seconds. A hello that waited longer at the gateway comes from a page that has gone. Large, since two computers may not agree on the time. */
const STALE = 3_600;
const MOST_PAGES = 4;

export interface Pairing { address: string; secret: string }
type Bytes = Uint8Array<ArrayBuffer>;
const toText = (b: Uint8Array) => btoa(String.fromCharCode(...b)).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
const toBytes = (s: string): Bytes => Uint8Array.from(atob(s.replaceAll("-", "+").replaceAll("_", "/")), (c) => c.charCodeAt(0));
const random = (n: number) => toText(crypto.getRandomValues(new Uint8Array(n)));
export const newSecret = () => random(32);

/** What the owner copies from the guardian to the page: where the guardian receives letters, and the secret. */
export const pairingCode = ({ address, secret }: Pairing) => `${address}#${secret}`;
export function readPairing(code: string): Pairing {
  const [, address, secret] = /^([1-9A-HJ-NP-Za-km-z]{40,50}\.[1-9A-HJ-NP-Za-km-z]{40,50}@[1-9A-HJ-NP-Za-km-z]{40,50})#([\w-]{43})$/.exec(code.trim()) ?? [];
  if (!address || !secret) throw new Error("This is not a pairing code. Copy the whole line that the program shows.");
  return { address, secret };
}

type Side = "page" | "guardian";
/** Seals and opens the letters of one pairing. */
export class Envelope {
  private readonly keys: Record<Side, Promise<CryptoKey>>;
  constructor(secret: string) {
    const from = (side: Side) => crypto.subtle.importKey("raw", toBytes(secret), "HKDF", false, ["deriveKey"]).then((k) => crypto.subtle.deriveKey({ name: "HKDF", hash: "SHA-256", salt: new Uint8Array(), info: new TextEncoder().encode(`filigrane letters 1, from the ${side}`) }, k, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]));
    this.keys = { page: from("page"), guardian: from("guardian") };
    for (const k of Object.values(this.keys)) k.catch(() => {});
  }
  async seal(side: Side, content: unknown): Promise<Bytes> {
    const text = new TextEncoder().encode(JSON.stringify(content));
    if (text.length > ROOM) throw new Error(`this letter takes ${text.length} bytes, more than the ${ROOM} of every letter`);
    const plain = new Uint8Array(ROOM + 2), out = new Uint8Array(SIZE), iv = crypto.getRandomValues(new Uint8Array(IV));
    plain.set([text.length >> 8, text.length & 255]); plain.set(text, 2);
    out.set(iv); out.set(new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await this.keys[side], plain)), IV);
    return out;
  }
  /** Null if nobody with the secret wrote it on that side. */
  async open(side: Side, letter: Uint8Array): Promise<any> {
    if (letter.length !== SIZE) return null;
    try {
      const bytes = new Uint8Array(letter), plain = new Uint8Array(await crypto.subtle.decrypt({ name: "AES-GCM", iv: bytes.subarray(0, IV) }, await this.keys[side], bytes.subarray(IV)));
      return JSON.parse(new TextDecoder().decode(plain.subarray(2, 2 + plain[0]! * 256 + plain[1]!)));
    } catch { return null; }
  }
}

/** What the guardian has seen. Dates in seconds, on the clock of the guardian. Amounts in dollars, null when they are not read. */
export interface News {
  account: string;
  vault: string;
  /** Date of the last beat that got its answers. 0: none yet. */
  seen: number;
  trial: boolean;
  /** State of the vault, as the contract numbers them. */
  state: number | null;
  covered: boolean | null;
  checked: number;
  /** Encrypted values that the guardian has decrypted for its owner, by handle. The page then has nothing to ask. */
  values: [handle: string, value: string][];
  /** What it says, the newest first. */
  events: [at: number, text: string][];
}
interface Report extends News { session: string; n: number; every: number }

/** The page's side. */
export class Reader {
  readonly session = random(16);
  private n = 0;
  private last = 0;
  /** Letters that this guardian did not write for this visit. */
  refused = 0;
  /** Its own letters, twice or after a newer one: the mixnet delays each packet by chance, so two of them can cross. */
  late = 0;
  news: News | null = null;
  every = 300;
  /** When the last letter came, and when the first hello left, on the clock of this page. */
  heardAt = 0;
  private startedAt = 0;
  private readonly envelope: Envelope;
  constructor(secret: string) { this.envelope = new Envelope(secret); }
  hello(now: number): Promise<Bytes> {
    this.startedAt ||= now;
    return this.envelope.seal("page", { session: this.session, n: ++this.n, at: Math.floor(now), last: this.last });
  }
  async receive(letter: Uint8Array, now: number): Promise<News | null> {
    const r = (await this.envelope.open("guardian", letter)) as Report | null;
    if (!r || r.session !== this.session) { this.refused++; return null; }
    if (!(r.n > this.last)) { this.late++; return null; }
    this.last = r.n;
    this.every = Math.min(3_600, Math.max(1, r.every));
    this.heardAt = now;
    const { session: _s, n: _n, every: _e, ...news } = r;
    return (this.news = news);
  }
  /** "waiting" for the first letter, "heard", or "silent": the guardian writes at every beat, so its silence is a message too. */
  state(now: number): "waiting" | "heard" | "silent" {
    if (this.heardAt) return now - this.heardAt > this.every * PATIENCE ? "silent" : "heard";
    return this.startedAt && now - this.startedAt > 90 ? "silent" : "waiting";
  }
}

/** The guardian's side. `Tag` is what Nym gives to answer a page without knowing where it is. */
export class Writer<Tag> {
  private readonly pages = new Map<string, { tag: Tag; n: number; sent: number; at: number }>();
  refused = 0;
  news: News;
  readonly every: number;
  private readonly envelope: Envelope;
  constructor(secret: string, every: number, news: News) { this.envelope = new Envelope(secret); this.every = every; this.news = news; }
  /** The answer to a hello, or null if nobody with the secret wrote it, or if it came before. */
  async receive(letter: Uint8Array, tag: Tag, now: number): Promise<{ tag: Tag; letter: Bytes } | null> {
    const h = (await this.envelope.open("page", letter)) as { session: string; n: number; at: number; last: number } | null, page = h && this.pages.get(h.session);
    if (!h || Math.abs(now - h.at) > STALE || (page && !(h.n > page.n))) { this.refused++; return null; }
    // The page says the last number it accepted: a guardian that has started again goes on from there.
    this.pages.delete(h.session); // the last to speak is the last to be forgotten
    this.pages.set(h.session, { tag, n: h.n, sent: Math.max(page?.sent ?? 0, h.last), at: now });
    while (this.pages.size > MOST_PAGES) this.pages.delete(this.pages.keys().next().value!);
    return { tag, letter: await this.report(h.session) };
  }
  /** One letter to each page that is open. */
  async round(now: number): Promise<{ tag: Tag; letter: Bytes }[]> {
    for (const [session, p] of this.pages) if (now - p.at > this.every * PATIENCE) this.pages.delete(session);
    return Promise.all([...this.pages].map(async ([session, { tag }]) => ({ tag, letter: await this.report(session) })));
  }
  private report(session: string) {
    const page = this.pages.get(session)!, whole: Report = { ...this.news, session, n: ++page.sent, every: this.every, events: [...this.news.events] };
    // The oldest events leave first, so that everything fits.
    while (whole.events.length && new TextEncoder().encode(JSON.stringify(whole)).length > ROOM) whole.events.pop();
    return this.envelope.seal("guardian", whole);
  }
}
