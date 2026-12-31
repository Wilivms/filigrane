/**
 * The guardian: a program that a lender runs at home. It watches one vault day and night, entirely through the Nym network,
 * and acts with a key that can ask for three things only.
 *
 *   npm run guardian -- init <vault> <account>   writes the settings and two keys, and says what to authorize on the site
 *   npm run guardian                             watches. It starts in trial mode: it says what it would do, and sends nothing
 *   npm run guardian -- demo                     looks at the demo vault with the public key of Lender A. Nothing to set up
 *
 * FOLDER is where the settings, the keys and the log are kept: ~/.filigrane-guardian by default.
 * See docs/GUARDIAN.md.
 */
import { execFile, spawn } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Address } from "viem";
import { generatePrivateKey, privateKeyToAccount } from "viem/accounts";
import { path } from "../paths.js";
import { afterExit, install, LEAK, nodeIsRecentEnough, openNym, sockets, traffic, watchSockets } from "./nym.js";
import { decide, Patience, settingsFrom, type Action, type Decision, type Settings } from "./rules.js";

const [command = "run", ...rest] = process.argv.slice(2), demo = command === "demo";
const FOLDER = process.env.FOLDER ?? join(homedir(), ".filigrane-guardian"), at = (name: string) => join(FOLDER, name);
const chainId = Number(process.env.CHAIN_ID ?? 97), local = chainId === 31337;
/** Exit code when the private connection is lost. */
const LOST = 4, rpcUrl = process.env.RPC_URL ?? (local ? "http://127.0.0.1:8545" : "https://bsc-testnet-rpc.publicnode.com");
const json = (file: string) => JSON.parse(readFileSync(file, "utf8"));
const fail = (text: string): never => { console.error(text); process.exit(1); };
if (!nodeIsRecentEnough()) fail(`The guardian needs Node 22.17 or later, or 24.2 or later. This is ${process.versions.node}: it could miss a connection that goes around Nym.`);

function init() {
  const [vault, account] = rest as Address[], file = at("settings.json");
  if (existsSync(file)) fail(`${file} exists already. Delete it to start again, or edit it.`);
  const settings = settingsFrom({ vault, account });
  mkdirSync(FOLDER, { recursive: true, mode: 0o700 });
  const keys = { reader: generatePrivateKey(), guard: generatePrivateKey() };
  writeFileSync(at("keys.json"), `${JSON.stringify(keys, null, 2)}\n`, { mode: 0o600, flag: "wx" });
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`, { mode: 0o600 });
  console.log(`Written in ${FOLDER}. It starts in trial mode.

On the site, open Positions, choose your loan, then Guard, and copy these two lines:
  reading key   ${privateKeyToAccount(keys.reader).address}
  guard key     ${privateKeyToAccount(keys.guard).address}

The guard key pays the gas of what it asks: send it a little test BNB. Then: npm run guardian`);
}

const stamp = () => new Date().toLocaleString("sv-SE");
function log(text: string) {
  console.log(`${stamp()}  ${text}`);
  if (!demo) try { appendFileSync(at("guardian.log"), `${stamp()}  ${text}\n`, { mode: 0o600 }); } catch { /* the screen still shows it */ }
}
/** A message of the computer, without any request. */
function tell(text: string, s: Settings) {
  if (!s.notify || demo || local) return;
  const quiet = () => {};
  if (process.platform === "darwin") execFile("osascript", ["-e", "on run argv", "-e", 'display notification (item 1 of argv) with title "Filigrane guardian"', "-e", "end run", text], quiet);
  else if (process.platform === "linux") execFile("notify-send", ["Filigrane guardian", text], quiet);
}

const settings = (): Settings => {
  if (demo) return settingsFrom({ vault: json(path("deployments/demo-97.json")).open, account: demoAccount(), every: 60, trial: true });
  if (!existsSync(at("settings.json"))) fail("Nothing is set up yet: npm run guardian -- init <vault> <account>");
  const s = settingsFrom(json(at("settings.json")));
  return local && process.env.EVERY ? { ...s, every: Number(process.env.EVERY) } : s; // the tests do not wait for a minute
};
/** The demo publishes who its Lender A is, and a key that can only read. */
const demoAccount = () => json(path("deployments/demo-97.json")).readers.lenderA as Address;

/** The program that watches the watcher. A tunnel can be opened once per process, so another try needs another process. */
function supervise(s: Settings) {
  log(`Watching ${s.vault}, one beat every ${s.every} seconds${s.trial ? ", in trial mode: nothing is sent" : ""}.`);
  let failures = 0;
  const start = () => {
    const child = spawn(process.execPath, [...process.execArgv, process.argv[1]!, command, "--beat"], { stdio: ["ignore", "inherit", "inherit", "ipc"], env: { ...process.env, FOLDER, ESBUILD_WORKER_THREADS: "0" /* what reads TypeScript here starts a worker otherwise */ } });
    let beats = 0;
    child.on("message", (m) => { if (m === "beat") { beats++; failures = 0; } });
    child.on("exit", (code) => {
      if (code === LEAK) { log("STOPPED. A connection tried to go around Nym. The guardian does not start again by itself."); tell("Stopped: a connection tried to go around Nym.", s); process.exit(LEAK); }
      if (afterExit(code) === "stop") process.exit(0);
      failures++;
      const wait = Math.min(600, 10 * 2 ** Math.min(failures, 6));
      log(`The private connection was lost${beats ? "" : ", or did not open"}. Nothing goes out. Next try in ${wait} seconds.`);
      if (failures === 3) tell("Nym does not answer. Your loan is not watched for now.", s);
      setTimeout(start, wait * 1_000);
    });
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.once(signal, () => { child.kill(); process.exit(0); });
  };
  start();
}

async function watch(s: Settings) {
  // An error inside Nym's library reaches nobody: this process ends, and the next one opens a new tunnel.
  for (const event of ["uncaughtException", "unhandledRejection"] as const) process.on(event, (e: unknown) => { log(`The program met an error: ${String((e as Error)?.message ?? e).split("\n")[0]}.`); process.exit(LOST); });
  watchSockets((what) => { log(`A connection to ${what} was refused: it does not go through Nym.`); process.exit(LEAK); }, (host, port) => local && `${host}:${port}` === new URL(rpcUrl).host);
  if (local) install(globalThis.fetch.bind(globalThis)); // a node on the same computer
  else {
    const from = Date.now(), dead = setTimeout(() => process.exit(LOST), 60_000);
    install(await openNym().catch(() => process.exit(LOST)));
    clearTimeout(dead);
    log(`The private connection is open, in ${((Date.now() - from) / 1000).toFixed(1)} s.`);
  }
  if (process.env.LEAK_TEST) await import("node:net").then(({ connect }) => connect(443, "example.com")); // the negative control of the report
  const { Watcher } = await import("./beat.js"), { place } = await import("./place.js");
  const secret = demo ? { reader: json(path("deployments/viewers-97.json")).keys.lenderA, guard: generatePrivateKey() } : json(at("keys.json"));
  const watcher = new Watcher(s, { reader: privateKeyToAccount(secret.reader), guard: privateKeyToAccount(secret.guard) }, await place(chainId, rpcUrl, s.every));
  if (!demo && existsSync(at("memory.json"))) try { watcher.memory = json(at("memory.json")); } catch { log("The memory of the last run could not be read. It starts afresh."); }
  const { read, act } = watcher.place.moments, wait = (until: number) => new Promise((r) => setTimeout(r, Math.max(0, until - performance.now())));
  const patience = new Patience();
  let lost = 0, planned: Action | null = null, said = "", sentAt = -Infinity, before: { hash: string; nonce: number } | null = null;
  const began = performance.now();
  for (let beat = 0; ; beat++) {
    const start = began + beat * s.every * 1_000, todo = planned;
    planned = null;
    await wait(start);
    let problem = "", decision: Decision | null = null, answered = false;
    // Each part leaves at its time, even if the one before has failed or is still waiting.
    const seen = watcher.look().then((v) => { answered = true; return v; });
    seen.catch(() => {});
    await wait(start + read * 1_000);
    const known = seen.then(() => watcher.read());
    known.then((v) => { decision = decide(v, s); }, (e) => { problem = String((e as Error).message).split("\n")[0]!; });
    await wait(start + act * 1_000);
    try {
      const transaction = todo && !s.trial && watcher.last && beat - sentAt > 1 ? await watcher.prepare(todo) : null, hash = await watcher.send(transaction);
      if (hash) { sentAt = beat; before = { hash, nonce: watcher.last!.nonce }; log(`Sent: ${name(todo!)}, because ${todo!.why}. Transaction ${hash}`); tell(`${name(todo!)}, because ${todo!.why}`, s); }
    } catch (e) { problem ||= String((e as Error).message).split("\n")[0]!; if (todo && !s.trial) log(`Could not ask to ${name(todo)}: ${problem}`); }
    await Promise.race([known.catch(() => {}), wait(start + s.every * 1_000 - 2_000)]);
    if (before && watcher.last!.nonce > before.nonce) { log(`Confirmed: ${before.hash}`); before = null; }
    if (answered && !demo) writeFileSync(at("memory.json"), JSON.stringify(watcher.memory), { mode: 0o600 });
    process.send?.("beat");
    if (decision) {
      const { action, notes } = decision as Decision, v = watcher.last!;
      const line = [summary(v.state, watcher), ...notes].join(" ");
      if (line !== said) log((said = line));
      if (patience.ready(action, s.beatsInARow)) { planned = action; if (s.trial) log(`Trial: it would ${name(action!)} now, because ${action!.why}.`); }
    } else {
      const line = `This beat did not get its answers: ${problem || "too slow"}.`;
      if (line !== said) log((said = line));
    }
    lost = answered ? 0 : lost + 1;
    if (process.env.TRAFFIC) writeFileSync(process.env.TRAFFIC, JSON.stringify({ every: s.every, sockets: Object.fromEntries(sockets), traffic }, null, 1));
    if (lost >= 2 && !local) process.exit(LOST); // a dead exit of the network: another tunnel, through another one
    if (process.env.BEATS && beat + 1 >= Number(process.env.BEATS)) process.exit(0);
  }
}
const name = (a: Action) => (a.kind === "check" ? "ask for a private check" : a.kind === "finish" ? "bring the proof of the verdict" : ["ask for the verdict on a shortfall", "ask for the verdict on a late loan", "collect what the sale paid"][a.power]!);
function summary(state: number, w: InstanceType<typeof import("./beat.js").Watcher>) {
  const v = w.view(), claim = [0, 2].map((r) => v.claims[r]).reduce((a: number | null, b) => (a === null || b === null || b === undefined ? a ?? b ?? null : a + b), 0), last = v.answers.at(-1);
  return `Loan ${claim === null ? "not read" : `$${Math.round(claim!).toLocaleString("en-US")}`}. ${state !== 0 ? "" : last?.covered === true ? "Covered at the last check." : last ? "" : "No check yet."}`.trim();
}

if (command === "init") init();
else if (command !== "run" && command !== "demo") fail("npm run guardian -- [init <vault> <account> | demo]");
else if (process.argv.includes("--beat")) await watch(settings());
else supervise(settings());
