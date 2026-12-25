/** Encryption worker. Zama's own worker, with its fetch replaced: every request goes back to the page, which routes it. */
import { door } from "./door";
self.fetch = door;
await import("../node_modules/@zama-fhe/sdk/dist/esm/encrypt.worker.js" as string);
