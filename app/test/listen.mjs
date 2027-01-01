/**
 * Writes down every request of the page to Zama's relayer, word for word, at the last place where the page can still read it: where it
 * gives it to the browser, or to the program of the mixnet, which encrypts it. Code that runs before the page.
 */
export const LISTEN = `{
  const said = window.__relayer = [], at = () => Math.round(performance.now());
  const note = (way, url, method, headers, body) => { if (/zama/.test(new URL(url, location.href).host)) said.push({ at: at(), way, method, url, headers, body: typeof body === 'string' ? body : body ? new TextDecoder().decode(body) : '' }); };
  const real = window.fetch.bind(window);
  window.fetch = async (i, o) => { const r = new Request(i, o), copy = r.clone(); note('direct', r.url, r.method, [...r.headers], await copy.text()); return real(i, o); };
  const bytes = (v) => v instanceof Uint8Array || v instanceof ArrayBuffer;
  // A request to the mixnet is a message with its address, its method and its body.
  const look = (v, found, deep = 0) => { if (!v || deep > 6) return; if (typeof v === 'string') { if (/^https:[^ ]*zama[^ ]*$/.test(v)) found.url = v; else if (/^(GET|POST|DELETE)$/.test(v)) found.method = v; else if (/^\\{"/.test(v)) found.body = v; return; }
    if (bytes(v)) { if (v.byteLength > 1 && v.byteLength < 1e6) { const t = new TextDecoder().decode(v); if (/^\\{"/.test(t)) found.body = t; } return; }
    if (v.headers) found.headers = JSON.parse(JSON.stringify(v.headers)); if (typeof v === 'object') for (const x of Object.values(v)) look(x, found, deep + 1); };
  for (const kind of [Worker, MessagePort]) { const post = kind.prototype.postMessage; kind.prototype.postMessage = function (m, ...rest) { try { const found = {}; look(m, found); if (found.url && !m.filigraneDoor) note('nym', found.url, found.method ?? 'GET', found.headers ?? [], found.body); } catch (e) { said.push({ error: String(e) }); } return post.call(this, m, ...rest); }; }
}`;
