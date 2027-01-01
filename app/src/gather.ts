/**
 * Fewer questions to the chain. Zama's library asks one thing at a time and waits for each answer: the rights on each amount, the
 * signers of its network, again for each account and again in its worker. Through the mixnet each answer takes over a second.
 *
 * Here, questions that leave together travel in one request, two equal ones that are on their way are asked once, and what does
 * not change is remembered for as long as the page is open, ten minutes at most. Only for questions that read. Used by net.ts.
 */
export interface Question { jsonrpc: "2.0"; id: number; method: string; params?: any[] }
type Reply = { result?: unknown; error?: unknown };
/** The questions of these nodes are gathered. `steady` tells which answers do not change. */
export interface Rules { hosts: string[]; steady(host: string, q: Question, result: unknown): "for good" | "for a while" | false }

export const WINDOW = 5, WHILE = 600_000, MOST = 40;
const READS = /^eth_(call|chainId|getCode)$/;

export function gather(ask: (url: string, body: string) => Promise<Response>, rules: Rules, now: () => number = () => performance.now()) {
  const known = new Map<string, { reply: Promise<Reply>; until: number }>(), lines = new Map<string, { q: Question; yes: (r: Reply) => void; no: (e: unknown) => void }[]>();
  /** A whole request failed: whoever waited gets what the node said. */
  class Refused extends Error { readonly answer: Response; constructor(answer: Response) { super(`HTTP ${answer.status}`); this.answer = answer; } }

  async function leave(url: string) {
    const all = lines.get(url)!;
    lines.delete(url);
    for (let i = 0; i < all.length; i += MOST) void (async (line) => {
      try {
        const alone = line.length === 1, asked = line.map(({ q }, id) => ({ ...q, id })), answer = await ask(url, JSON.stringify(alone ? asked[0] : asked));
        if (!answer.ok) throw new Refused(answer);
        const got = await answer.json(), replies = new Map((Array.isArray(got) ? got : [got]).map((r) => [r.id, r]));
        // One error for the whole line, for example too many questions, belongs to each of them.
        line.forEach(({ yes }, id) => yes(replies.get(id) ?? (Array.isArray(got) ? { error: { code: -32603, message: "the node left this question out" } } : got)));
      } catch (e) { line.forEach(({ no }) => no(e)); }
    })(all.slice(i, i + MOST));
  }

  function reply(url: string, host: string, q: Question): Promise<Reply> {
    const key = `${url} ${q.method} ${JSON.stringify(q.params ?? [])}`.toLowerCase(), old = known.get(key);
    if (old && old.until > now()) return old.reply;
    const answer = new Promise<Reply>((yes, no) => {
      const line = lines.get(url);
      if (line) line.push({ q, yes, no }); else { lines.set(url, [{ q, yes, no }]); setTimeout(() => void leave(url), WINDOW); }
    });
    const entry = { reply: answer, until: Infinity }; // while it is on its way
    known.set(key, entry);
    void answer.then((r) => { const keeps = !r.error && r.result !== undefined && rules.steady(host, q, r.result); if (!keeps) known.delete(key); else if (keeps === "for a while") entry.until = now() + WHILE; }, () => known.delete(key));
    return answer;
  }

  /** The answer to this request, or null if it is not one to gather. The worker of the library sends its questions as bytes, viem puts its own in a list. */
  return (url: URL, body: unknown): Promise<Response> | null => {
    if (!rules.hosts.includes(url.host)) return null;
    const text = typeof body === "string" ? body : body instanceof ArrayBuffer || ArrayBuffer.isView(body) ? new TextDecoder().decode(body) : "";
    if (text.length > 2_000) return null; // a long question leaves alone
    let asked: Question | Question[];
    try { asked = JSON.parse(text); } catch { return null; }
    const list = Array.isArray(asked) ? asked : [asked];
    // So does one about a pretended code.
    const fits = (q: Question) => READS.test(q?.method) && (q.params?.length ?? 0) <= 2, others = list.filter((q) => !fits(q));
    if (others.length === list.length) return null;
    // The rest of a list leaves as it came, at once. The ones gathered here do not wait for it, nor it for them, until both are back.
    const rest = others.length ? ask(url.href, JSON.stringify(others)).then(async (answer) => { if (!answer.ok) throw new Refused(answer); const got = await answer.json(); return new Map<number, object>((Array.isArray(got) ? got : []).map((r: any) => [r.id, r])); }) : null;
    return Promise.all(list.map(async (q) => { if (!fits(q)) return (await rest!).get(q.id) ?? { jsonrpc: "2.0", id: q.id, error: { code: -32603, message: "the node left this question out" } }; const r = await reply(url.href, url.host, q); return { jsonrpc: "2.0", id: q.id, ...(r.error ? { error: r.error } : { result: r.result }) }; }))
      .then((all) => new Response(JSON.stringify(Array.isArray(asked) ? all : all[0]), { status: 200, headers: { "content-type": "application/json" } }), (e) => { if (e instanceof Refused) return e.answer.clone(); throw e; });
  };
}
