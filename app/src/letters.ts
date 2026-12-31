/** The page's side of the letters of the guardian: who sends them, and what they may contain, is in letter.ts. */
import { realNow } from "./clock";
import { Reader, type News, type Pairing } from "./letter";

export interface Mailbox { reader: Reader; error: string; close(): void }
/** Opens a mailbox at Nym and says hello, now and then at every beat. It has its own client, beside the tunnel of net.ts. */
export function openMailbox(pairing: Pairing, onnews: (news: News) => void): Mailbox {
  const reader = new Reader(pairing.secret), seconds = () => realNow() / 1_000;
  // Made from a blob, it obeys the content security policy of the page. A worker loaded from a file would not (see net.ts).
  const code = `import ${JSON.stringify(new URL("letters.worker.js", location.href).href)};`;
  let worker: Worker, born = 0, timer = 0, open = true;
  const box: Mailbox = { reader, error: "", close() { open = false; clearTimeout(timer); worker.terminate(); } };
  const start = () => {
    born = seconds();
    worker = new Worker(URL.createObjectURL(new Blob([code], { type: "text/javascript" })), { type: "module", name: "filigrane-letters" });
    worker.onmessage = async ({ data }) => {
      if (data.error) box.error = data.error;
      if (data.sent) box.error = "";
      if (!data.letter) return;
      const news = await reader.receive(data.letter, seconds());
      if (news && open) onnews(news);
    };
    worker.onerror = (e) => { box.error = e.message || "the mailbox stopped"; };
  };
  const hello = async () => {
    clearTimeout(timer);
    const letter = await reader.hello(seconds());
    if (!open) return;
    // Its connection can die, for example while the computer sleeps. Silence for a while means another client.
    if (reader.state(seconds()) === "silent" && seconds() - born > 120) { worker.terminate(); start(); }
    worker.postMessage({ wasm: new URL("lib/nym_client_wasm_bg.wasm", location.href).href, to: pairing.address, hello: letter });
    // Until the first answer it asks more often: the guardian may be starting, or the hello lost.
    timer = window.setTimeout(hello, (reader.heardAt ? reader.every : 45) * 1_000);
  };
  start();
  void hello();
  return box;
}
