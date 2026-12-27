/** Applies the changes of app/zama-v2.mjs to Zama's library when it is loaded. Import this before anything that decrypts. */
import { readFileSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";
import { throughV2 } from "../../app/zama-v2.mjs";

registerHooks({
  load(url, context, next) {
    if (!url.includes("/@fhevm/sdk/_esm/")) return next(url, context);
    const file = fileURLToPath(url.split("?")[0]!);
    const source = throughV2(file, readFileSync(file, "utf8"));
    return source === null ? next(url, context) : { format: "module", source, shortCircuit: true };
  },
});
