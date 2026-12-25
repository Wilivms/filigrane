const native = self.fetch.bind(self);
let give: (port: MessagePort) => void;
const port = new Promise<MessagePort>((r) => (give = r));
self.addEventListener("message", (e: MessageEvent) => { if (e.data?.filigraneDoor) { e.stopImmediatePropagation(); listen(e.data.filigraneDoor); } });
const waiting = new Map<number, { resolve: (r: Response) => void; reject: (e: Error) => void }>();
let last = 0;
function listen(p: MessagePort) {
  p.onmessage = ({ data }) => {
    const w = waiting.get(data.id);
    waiting.delete(data.id);
    if (data.error) w?.reject(new TypeError(data.error));
    else w?.resolve(new Response([204, 304].includes(data.status) ? null : data.body, { status: data.status, statusText: data.statusText, headers: data.headers }));
  };
  give(p);
}
export async function door(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const request = new Request(input, init);
  if (!/^https?:/.test(request.url)) return native(request);
  const body = request.method === "GET" || request.method === "HEAD" ? null : await request.arrayBuffer(), p = await port, id = ++last;
  return new Promise((resolve, reject) => { waiting.set(id, { resolve, reject }); p.postMessage({ id, url: request.url, method: request.method, headers: [...request.headers], body }); });
}
