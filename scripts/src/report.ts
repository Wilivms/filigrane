/**
 * Makes docs/ROUTING-REPORT.md: what goes through Nym, what does not, what a server sees, and what it costs in time.
 *
 *   npm run report                  measures everything on the public site, about two hours and 0.02 tBNB of the site's test gas
 *   npm run report -- write         writes the text again from the raw data, sends nothing
 *   npm run report -- address leaks one or more parts: loads, uses, uses-nym, address, leaks, control, netlog
 *
 * The raw data go to docs/routing/. The real address of this computer is replaced by 203.0.113.7 before anything is written.
 * SITE=http://localhost:8123 measures another copy, RUNS=3 makes fewer runs. It needs Chrome, and `npm ci` in app.
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openNym } from "./guardian/nym.js";
import { path } from "./paths.js";

const SITE = process.env.SITE ?? "https://filigrane-nu.vercel.app", RUNS = process.env.RUNS ?? "10", EXAMPLE = "203.0.113.7";
const raw = (name: string) => path(`docs/routing/${name}.json`);
const save = (name: string, data: unknown) => writeFileSync(raw(name), `${JSON.stringify(data, null, 1)}\n`);
const load = <T>(file: string): T | null => (existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : null);
const run = (command: string, args: string[], cwd: string, env: Record<string, string> = {}) =>
  new Promise<{ code: number | null; said: string }>((done) => {
    let said = "";
    const child = spawn(command, args, { cwd: path(cwd), env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    for (const stream of [child.stdout, child.stderr]) stream.on("data", (d) => { said += d; for (const l of String(d).split("\n")) if (l && !/smolmix|ipr\]/.test(l)) console.log(`  ${l.slice(0, 180)}`); });
    child.once("exit", (code) => done({ code, said }));
  });
const browser = (route: string, part: string, runs = RUNS, file = raw(`${part}-${route}`)) => run(process.execPath, ["test/routes.mjs", SITE, route, part, file, runs], "app");
/** The same measures shared between two browsers at the same time, each with its own tunnel and its own accounts. */
async function shared(route: string, part: string) {
  const folder = mkdtempSync(join(tmpdir(), "filigrane-")), files = ["1", "2"].map((n) => join(folder, `${n}.json`)), half = Math.ceil(Number(RUNS) / 2);
  await Promise.all(files.map((f, i) => browser(route, part, String(i ? Number(RUNS) - half : half), f)));
  const [a, b] = files.map((f) => load<Measures>(f)!) as [Measures, Measures];
  for (const [what, list] of Object.entries(b.measures)) (a.measures[what] ??= []).push(...list);
  for (const [host, h] of Object.entries(b.hosts)) { const sum = (a.hosts[host] ??= { requests: 0, failed: 0 }); sum.requests += h.requests; sum.failed += h.failed; }
  save(`${part}-${route}`, { ...a, runs: a.runs + b.runs, browsers: 2, failures: [...a.failures, ...b.failures] });
  rmSync(folder, { recursive: true });
}

if (process.argv.includes("--address")) {
  const through = await openNym(), real = await (await fetch("https://api.ipify.org")).text(), seen = await (await through("https://api.ipify.org")).text();
  console.log(`ADDRESS ${JSON.stringify({ service: "api.ipify.org", direct: EXAMPLE, nym: seen.trim() === real.trim() ? EXAMPLE : seen.trim(), same: seen.trim() === real.trim() })}`);
  process.exit(0);
}

const parts: Record<string, () => Promise<unknown>> = {
  async address() {
    for (const route of ["direct", "nym"]) await browser(route, "address");
    for (let i = 0; i < 4; i++) { // some exits of the network do not answer
      const { said } = await run(process.execPath, [...process.execArgv, path("scripts/src/report.ts"), "--address"], "scripts"), line = said.match(/ADDRESS (\{.*\})/);
      if (line) return save("address-node", { date: new Date().toISOString(), ...JSON.parse(line[1]!) });
    }
    throw new Error("Nym did not answer in Node.");
  },
  async leaks() {
    const { said, code } = await run(process.execPath, ["test/leaks.mjs", SITE], "app");
    save("leaks", { date: new Date().toISOString(), site: SITE, passed: code === 0, lines: said.split("\n").filter((l) => /^(ok|FAIL|limit)/.test(l)) });
  },
  /** A leak on purpose in the guardian: it has to stop by itself. */
  async control() {
    for (let i = 0; i < 4; i++) {
      const { said, code } = await run(process.execPath, [...process.execArgv, path("scripts/src/guardian/main.ts"), "demo", "--beat"], "scripts", { LEAK_TEST: "1", BEATS: "1", ESBUILD_WORKER_THREADS: "0" });
      if (/was refused/.test(said)) { save("control-node", { date: new Date().toISOString(), exit: code, said: said.split("\n").filter((l) => /^\d{4}-/.test(l)) }); break; }
    }
    const { said, code } = await run("npx", ["tsx", "--test", "--test-name-pattern=goes around Nym|directly", "test/guardian.test.ts"], "scripts");
    if (code) throw new Error(said);
  },
  /** Chrome's own journal of the network, that the page cannot influence. */
  async netlog() {
    const folder = mkdtempSync(join(tmpdir(), "filigrane-")), out: Record<string, unknown> = { date: new Date().toISOString() };
    for (const route of ["nym", "direct"]) {
      const file = join(folder, `${route}.json`);
      await run(process.execPath, ["test/routes.mjs", SITE, route, "loads", join(folder, "loads.json"), "1"], "app", { NETLOG: file });
      out[route] = journal(file);
    }
    rmSync(folder, { recursive: true });
    save("netlog", out);
  },
  loads: async () => { for (const route of ["direct", "nym"]) await browser(route, "loads"); },
  uses: async () => { await browser("direct", "uses"); await shared("nym", "uses"); },
  "uses-nym": () => shared("nym", "uses"),
};

/** The servers that Chrome contacted, split between the page and Chrome itself. Names and ports only: the journal also holds local addresses. */
function journal(file: string) {
  // One event a line. When Chrome is stopped while it writes, the last line is cut and the end is missing.
  const text = readFileSync(file, "utf8").trimEnd(), lines = text.split("\n"), closed = (l: string[]) => `${l.join("\n").replace(/,\s*$/, "")}]}`;
  const read = () => { for (const t of [text, closed(lines), closed(lines.slice(0, -1))]) try { return JSON.parse(t); } catch { /* the next one */ } throw new Error("The journal of Chrome cannot be read."); };
  const { constants, events } = read(), types = Object.fromEntries(Object.entries(constants.logEventTypes).map(([k, v]) => [v, k]));
  const page: Record<string, number> = {}, chrome: Record<string, number> = {};
  for (const e of events) {
    const url = e.params?.url as string | undefined;
    if (types[e.type] !== "URL_REQUEST_START_JOB" || !url || !/^(https?|wss?):/.test(url)) continue;
    const { host, port, protocol } = new URL(url), to = `${protocol}//${host}${port ? "" : protocol === "https:" || protocol === "wss:" ? ":443" : ":80"}`, own = !/^https?:/.test(String(e.params.initiator ?? "")) && !url.startsWith(SITE);
    const list = own ? chrome : page;
    list[to] = (list[to] ?? 0) + 1;
  }
  return { page, chrome };
}

interface Measures { date: string; runs: number; measures: Record<string, number[]>; failures: { what: string; why: string }[]; hosts: Record<string, { requests: number; failed: number }>; tried?: number[]; address?: { sees: string; same: boolean } }
const seconds = (ms: number) => (ms < 9_950 ? (ms / 1000).toFixed(1) : String(Math.round(ms / 1000)));
const median = (l: number[]) => { const s = [...l].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2; };
const table = (head: string[], rows: (string | number)[][]) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)].join("\n");

function write() {
  const of = (part: string, route: string) => load<Measures>(raw(`${part}-${route}`));
  const need = <T>(name: string) => { const d = load<T>(raw(name)); if (!d) throw new Error(`docs/routing/${name}.json is missing: npm run report`); return d; };
  const all = Object.fromEntries((["loads", "uses"] as const).flatMap((p) => ["direct", "nym"].map((r) => [`${p}-${r}`, of(p, r)!]))), address = { nym: of("address", "nym"), direct: of("address", "direct"), node: need<{ direct: string; nym: string; same: boolean }>("address-node") };
  const leaks = need<{ date: string; passed: boolean; lines: string[] }>("leaks"), control = need<{ exit: number; said: string[] }>("control-node"), journals = need<Record<"nym" | "direct", { page: Record<string, number>; chrome: Record<string, number> }>>("netlog");
  const relayer = need<{ date: string; lenders: string[]; visits: Record<string, { url: string; headers: unknown; body: string }[][]> }>("relayer");
  const words = (l: { url: string; headers: unknown; body: string }[]) => JSON.stringify([...new Set(l.map((r) => `${r.url} ${JSON.stringify(r.headers)} ${r.body}`))].sort());
  const guardian = load<{ every: number; vault: string; sockets: Record<string, number>; compared: { same: boolean; transactions: number; before: Beat; after: Beat }; steps: { step: string; by: string; hash?: string; at: number }[] }>(path("deployments/guardian-97.json"))!;
  type Beat = { beats: number; fixed: string[]; reading: [number, number] };
  const times = (part: "loads" | "uses") => { const d = all[`${part}-direct`]!, n = all[`${part}-nym`]!, names = [...new Set([...Object.keys(d.measures), ...Object.keys(n.measures)])], cell = (l?: number[]) => (l ? [seconds(median(l)), seconds(Math.max(...l)), l.length] : ["", "", ""]), bad = (m: Measures, w: string) => m.failures.filter((f) => f.what === w).length;
    return table(["", "Direct, median", "worst", "runs", "Nym, median", "worst", "runs", "Failures, direct / Nym"], names.map((w) => [w, ...cell(d.measures[w]), ...cell(n.measures[w]), `${bad(d, w)} / ${bad(n, w)}`])); };
  const failures = Object.entries(all).flatMap(([k, m]) => m.failures.map((f) => `- ${k.replace("-", ", ")}: ${f.what}, "${f.why}"`));
  const hosts = (r: string) => Object.entries([all[`loads-${r}`]!, all[`uses-${r}`]!].reduce<Record<string, [number, number]>>((sum, m) => { for (const [h, { requests, failed }] of Object.entries(m.hosts)) { const s = (sum[h] ??= [0, 0]); s[0] += requests; s[1] += failed; } return sum; }, {})).sort((a, b) => b[1][0] - a[1][0]).map(([h, [n, bad]]) => [h, n, bad]);
  const tried = leaks.lines.filter((l) => /private: /.test(l)), blocked = tried.filter((l) => l.startsWith("ok")), limits = leaks.lines.filter((l) => l.startsWith("limit")).map((l) => l.match(/limit: (.*?) (still|no longer)/)![1]!);
  const opened = (r: "nym" | "direct") => table(["Server", "Requests of the page"], Object.entries(journals[r].page).map(([h, n]) => [`\`${h}\``, n]));
  const gateway = (h: string) => (h.endsWith(":9001") ? "entry gateway of Nym" : "Nym's list of nodes"), tx = (h: string) => `[${h.slice(0, 10)}…](https://testnet.bscscan.com/tx/${h})`;
  const acted = guardian.steps.filter((s) => s.by.startsWith("guard key")), said = control.said.map((l) => l.slice(21));
  const day = all["uses-nym"]!.date.slice(0, 10), lately = all["loads-nym"]!.date.slice(0, 10), older = day !== lately; // the real uses cost test gas, so they are not always measured again with the rest
  // The demo of 31 December 2026 gave five minutes to a vote.
  const short = day < "2027-01-01";

  writeFileSync(path("docs/ROUTING-REPORT.md"), `# Routing report

Encryption hides how much. It does not hide where a question comes from: a node that receives a request about a loan also receives the internet address of the lender. **Zama hides how much, Nym hides from where.** Which account acts stays public onchain, and that an account looks at its position takes more than a mixnet to hide: [the page asks without naming anyone](../SECURITY.md#who-worries). This report shows what goes through the Nym mixnet, what does not and why, and what it costs in time.

Made by \`npm run report\` in \`scripts\`, on ${lately}, against ${SITE}, from one computer at home.${older ? ` **The real uses were not measured again that day**, for lack of test gas: [their times](#real-uses), their failures and their requests are those of ${day}, on the contracts that the site used then.` : ""} Raw data: [docs/routing](routing). The real address of that computer is replaced by \`${EXAMPLE}\`, an address kept for examples.

## Every connection

### The browser, with the private connection on

A passkey or a wallet always uses it. A visitor of the demo starts without it, as nobody is lending there, and can turn it on. Without it, the same requests go to the same servers directly: that is the "Direct" of the times below.

| Connection | Route | Why |
|---|---|---|
| Chain readings, to a node of BNB Chain | **Nym** | |
| Signed transactions, to the same node | **Nym** | passkey, post-quantum, throwaway accounts, and a wallet that only signs |
| Encryption and decryption, to Zama's relayer | **Nym** | |
| Signed transactions again, and old ones, to BNB Chain's own node | **Nym** | |
| Settings of the Zama Protocol, to a node of Ethereum's test network | **Nym** | Zama's library reads there which keys sign its answers |
| Test gas and the call that wakes the demo, to this site's functions | **Nym** | |
| Zama's public keys, 5 MB | copied on this site | the same file for everyone, checked against the chain by Zama's library |
| Nym's list of nodes, to \`validator.nymtech.net\` | direct | topology: the tunnel cannot open without it. The same for every user of Nym |
| Encrypted packets, to one entry gateway of Nym on port 9001 | direct | the door of the mixnet. It sees an address and a flow of packets of the same size, not what they ask |
| Files of the site, to its host | direct | the first time: the browser has nothing yet. They are then kept in the browser, which looks for a new version at most once a day. \`npm run local\` in \`app\` serves the site from your own computer instead |
| A link to BscScan or GitHub | direct | opens outside. The page says so and asks first |
| The servers of a wallet extension | direct | out of reach of a page, see [Wallets](#wallets) |

### The guardian

| Connection | Route | Why |
|---|---|---|
| Vault state, transactions, to a node of BNB Chain | **Nym** | |
| Decryptions, to Zama's relayer | **Nym** | |
| Nym's list of nodes, and one entry gateway on port 9001 | direct | topology, as above |

### Our servers

| Connection | Route | Why |
|---|---|---|
| The function that gives test gas, to a node | direct | it runs at the site's host, not at the visitor. It gets the address of an account and the exit of the mixnet, never the visitor's |
| The function that wakes the demo, to our server | direct | carries nothing about the visitor |
| The server that keeps the demo alive, to two nodes and Zama's relayer | direct | it plays the demo's own fund and lenders, whose addresses are published, and does public steps for every vault. There is nobody to hide |

## What a server sees

The same question to the same service, \`api.ipify.org\`:

${table(["", "Without Nym", "Through Nym"], [["The site, in Chrome", `\`${address.direct?.address?.sees}\``, `\`${address.nym?.address?.sees}\``], ["Node, as in the guardian", `\`${address.node.direct}\``, `\`${address.node.nym}\``]])}

Anyone can do it again on the Attack page of the site, "Find out who is looking".

## A leak on purpose

**In the browser**, ${tried.length} ways out of the page were tried for real, from an image to a form ([leaks.mjs](../app/test/leaks.mjs)). First with the private connection off: every one of them reached our listening server. Then with it on: **${blocked.length} of ${tried.length} were stopped** by the content security policy of the page. ${limits.length} others cannot be forbidden by any page: ${limits.join(", ")}. The site uses neither.

**In Node**, there is no such policy. The guardian refuses every connection that is not for Nym before its first packet, and stops. With one line added that connects to \`example.com\`, it said:

\`\`\`
${said.join("\n")}
\`\`\`

and ended with code ${control.exit}. A second control listens to \`net.client.socket\`, where Node announces every connection. That one detects, it does not block. It was tested alone, with the first control off ([guardian.test.ts](../scripts/test/guardian.test.ts)).

## What Zama's relayer receives

Two lenders of one vault, with real passkey accounts, on ${relayer.date.slice(0, 10)}: each lends through Nym, closes the page, and comes back twice, each time after the vault has published a new answer on its coverage ([relayer.mjs](../app/test/relayer.mjs)). Every request to the relayer, word for word, is in [relayer.json](routing/relayer.json).

${table(["Visit", "Questions of lender 1", "Questions of lender 2", "Kinds", "Names an account, a key or a signature", "Same words for both"], Object.entries(relayer.visits).map(([visit, l]) => { const both = l.flat(), names = both.some((r) => /signature|publicKey|userAddress/i.test(r.body) || relayer.lenders.some((a) => JSON.stringify(r).toLowerCase().includes(a.slice(2).toLowerCase()))); return [visit, l[0]!.length, l[1]!.length, [...new Set(both.map((r) => `\`${r.url.split("/").at(-1)}\``))].join(", "), names ? "yes" : "no", words(l[0]!) === words(l[1]!) ? "yes" : "no"]; }))}

The first visit names the account, as [SECURITY.md](../SECURITY.md#who-worries) says: it lends, then reads its own amounts and its masks. The next ones ask only for published answers.

## What Chrome wrote down

An independent control: Chrome's own network journal (\`--log-net-log\`) while the page opens and reads every vault. The page cannot change it. Requests that Chrome makes for itself are left out here and listed in [netlog.json](routing/netlog.json).

With the private connection:

${opened("nym")}

Without it:

${opened("direct")}

## Time

Seconds. Each run opens a new browser with nothing kept. The uses are real operations on BSC testnet, sent by throwaway accounts of the page, each until its confirmation onchain. With Nym, two browsers shared these runs, each with its own tunnel. "Decrypt my loan" asks Zama's network again each time.

### Opening the site

${times("loads")}

The tunnel is counted apart on the first line, with the first contact of each server, made in parallel. ${all["loads-nym"]!.tried ? `Many exits do not answer, so the page tries several, a few seconds apart, and keeps the first that brings an answer: ${all["loads-nym"]!.tried!.join(", ")} tunnels tried in the openings measured here. That time is included.` : ""}

### Real uses
${older ? `\nMeasured on ${day}.\n` : ""}
${times("uses")}

${failures.length ? `Failures. A step that is not in the table prepares the next ones, and is not timed. The measure stops waiting for a step after five minutes, but the page goes on:\n\n${failures.join("\n")}\n\n${short ? "On the demo vaults of this measure a vote was open for five minutes." : "On the demo vaults a vote is open for ten minutes, or until everyone has voted."} One page that plays four lenders one after the other through Nym can be too late, and a lender who did not vote counts as a no.${short ? " Since then a demo vote lasts ten minutes, and still ends as soon as everyone has voted." : ""} The standard vaults leave a full day.` : "No use failed."}

### Requests that the page counted

With the private connection:

${table(["Server and route", "Requests", "Failed"], hosts("nym"))}

Without it:

${table(["Server and route", "Requests", "Failed"], hosts("direct"))}

## The guardian does not show that it worries

A program that asks more questions when prices fall says so to whoever counts its packets. The guardian sends the same messages at the same moments, whatever it reads ([how](GUARDIAN.md#one-beat)). From the record of [a real run](../deployments/guardian-97.json), one beat every ${guardian.every} seconds:

${table(["", "Beats", "Messages of fixed size, per beat", "Messages to decrypt, per beat"], [["Loan covered", guardian.compared.before], ["After prices fell by 55%", guardian.compared.after]].map(([what, b]) => [what as string, (b as Beat).beats, (b as Beat).fixed.join("; "), (b as Beat).reading.join(" to ")]))}

${guardian.compared.same ? "The fixed messages are the same before and after." : "**The fixed messages differ between the two.**"} The number of messages to decrypt follows the number of checks that everyone can see on the chain, not what they say.

It opened connections to ${Object.keys(guardian.sockets).map((h) => `\`${h}\` (${gateway(h)})`).join(" and ")}, and to nothing else. It sent ${acted.length} transactions with its own key: ${acted.map((s) => tx(s.hash!)).join(", ")}.

## Wallets

A page cannot route what a wallet extension does. We watched MetaMask 13.61.1 on 31 December 2026, in a new Chrome with a public test phrase. It connected to a copy of the site on this computer and showed one of our orders, with test values. Nobody signed it, and no loan was made with MetaMask:

- After the creation of a wallet, it contacts about 38 servers by itself, among them its own (\`cx.metamask.io\`), Infura, Segment and Sentry.
- When a site connects, it sends the name of that site to \`dapp-scanning.api.cx.metamask.io\`.
- When a signature is asked, it sends the address of the contract in the message to \`security-alerts.api.cx.metamask.io\`. For our accounts, that is **the address of the account**.

So with a wallet that only signs, the nodes and the relayer do not see the internet address, but MetaMask can link an internet address to that account. A passkey or a post-quantum account has no such third party.

## Limits

- The entry gateway sees the visitor's address and that it uses Nym. The exit sees which server is called, not the content (HTTPS), and not who calls.
- The nodes and the relayer still read each request: which vault, which account. All the requests of one session leave by the same exit, so a server can link two accounts used in that session.
- Accounts, dates and kinds of operation stay public onchain. This report is about the network, not about addresses onchain.
- A mixnet protects better when many people use it. It does not resist someone who watches the whole network for a long time.
- Some exits do not answer. The page and the guardian then open another tunnel. Nothing ever falls back to a direct connection: if Nym is down, the page waits and says so.
- A socket to port 9001 of any server passes the policy of the page, because the gateways change all the time.
- The times come from one computer and one connection, ${older ? "on two days" : "on one day"}. Zama's network and the chain take a part of them, the same with and without Nym.

## Do it again

\`\`\`bash
cd app && npm ci && cd ../scripts && npm ci
npm run report                 # everything, about two hours, with test gas given by the site
npm run report -- write        # only this text, from the raw data
\`\`\`
`);
  console.log("docs/ROUTING-REPORT.md is written.");
}

const asked = process.argv.slice(2);
for (const part of asked.length ? asked.filter((p) => p !== "write") : Object.keys(parts)) {
  if (!parts[part]) throw new Error(`No part called ${part}.`);
  console.log(part);
  await parts[part]();
}
write();
process.exit(0);
