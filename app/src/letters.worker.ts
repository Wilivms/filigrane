/** The Nym client that receives the letters of the guardian, in a worker of its own: it makes and opens packets all the time. */
import init, { NymClient, set_panic_hook } from "@nymproject/nym-client-wasm";

const scope = self as unknown as { postMessage(m: unknown, move?: Transferable[]): void; onmessage: ((e: MessageEvent) => void) | null };
const PREFIX = "filigrane-letters-", STORE = "wasm-client-storage-";
/** Ways to answer that go with each hello: one letter takes one or two, and Nym's library asks for more by itself below ten. */
const ANSWERS = 20;
let client: Promise<NymClient> | null = null;

async function start(wasm: string): Promise<NymClient> {
  // A new identity each time the page opens, so that a gateway cannot link two visits by it. The old ones are deleted.
  for (const { name } of (await indexedDB.databases?.()) ?? []) if (name?.startsWith(STORE + PREFIX)) indexedDB.deleteDatabase(name);
  await init({ module_or_path: await fetch(wasm) });
  set_panic_hook();
  const receive = (letter: Uint8Array) => { const copy = new Uint8Array(letter); scope.postMessage({ letter: copy }, [copy.buffer]); };
  // Cover traffic and random delays stay as the library sets them. Its statistics do not leave.
  return (await new NymClient(receive, { clientId: PREFIX + crypto.randomUUID(), forceTls: true, clientOverride: { statsReporting: { enabled: false } } })) as NymClient;
}
scope.onmessage = async ({ data }: MessageEvent<{ wasm: string; to: string; hello: Uint8Array }>) => {
  try {
    client ??= start(data.wasm);
    await (await client).send_anonymous_message(data.hello, data.to, ANSWERS);
    scope.postMessage({ sent: true });
  } catch (error) { client = null; scope.postMessage({ error: String((error as Error)?.message ?? error) }); }
};
