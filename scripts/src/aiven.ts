/**
 * Runs keep.ts on Aiven Runtime. It only ever touches one service, filigrane-keep: the project also holds the
 * services of another application.
 *
 *   npm run aiven -- status
 *   npm run aiven -- create             creates the service at the pushed HEAD commit
 *   npm run aiven -- deploy             moves it to the pushed HEAD commit and sends the variables again
 *   npm run aiven -- power on|off
 *
 * Needs AIVEN_TOKEN, AIVEN_PROJECT and AIVEN_ORG_ID in the environment or in .env, next to the two testnet keys.
 * The keys travel in the request body as secret variables. Nothing secret is printed.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { ENV_FILE, path } from "./paths.js";

if (existsSync(ENV_FILE)) process.loadEnvFile(ENV_FILE);
const need = (name: string) => {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is missing`);
  return value;
};
const project = need("AIVEN_PROJECT");
const SERVICE = "filigrane-keep";
const REPOSITORY = "Wilivms/filigrane";
/** Given to one `deploy`, it renews the loans of the demo that end within this number of days. */
const renew = process.env.RENEW_BEFORE_DAYS;
const PLAN = "startup-20-512";
const CLOUD = "google-europe-west1";
const service = `/project/${project}/service/${SERVICE}`;

async function api(method: string, route: string, body?: unknown): Promise<any> {
  const response = await fetch(`https://api.aiven.io/v1${route}`, {
    method,
    headers: { authorization: `aivenv1 ${need("AIVEN_TOKEN")}`, "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    signal: AbortSignal.timeout(60_000),
  });
  const answer: any = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(`${method} failed with ${response.status}: ${answer.message ?? "no message"}`);
  return answer;
}

/** The commit that runs is always one that is on GitHub. */
function pushedCommit() {
  const git = (...args: string[]) => spawnSync("git", args, { cwd: path("."), encoding: "utf8" }).stdout.trim();
  const head = git("rev-parse", "HEAD");
  if (head !== git("rev-parse", "@{upstream}")) throw new Error("push first: the server builds from GitHub");
  return head;
}

async function config() {
  const org = need("AIVEN_ORG_ID");
  const { vcs_integrations } = await api("GET", `/organization/${org}/application/vcs-integrations`);
  for (const { vcs_integration_id } of vcs_integrations) {
    const { repositories } = await api("GET", `/organization/${org}/application/vcs-integrations/${vcs_integration_id}/repositories`);
    const found = repositories.find((r: any) => r.full_name.toLowerCase() === REPOSITORY.toLowerCase());
    if (!found) continue;
    return {
      application: {
        source: {
          vcs_integration_id,
          remote_repository_id: found.remote_repository_id,
          branch: "main",
          build_path: ".",
          containerfile_path: "containers/keep.Containerfile",
          commit_sha: pushedCommit(),
        },
        ports: [{ name: "http", port: 8080, protocol: "HTTP" }],
        environment_variables: [
          ...["TESTNET_MNEMONIC", "CRANK_KEY"].map((key) => ({ key, value: need(key), kind: "secret" })),
          ...(renew ? [{ key: "RENEW_BEFORE_DAYS", value: renew, kind: "variable" }] : []),
        ],
        restart_policy: { condition: "any" },
      },
    };
  }
  throw new Error(`${REPOSITORY} is not visible from Aiven: give its GitHub application access to this repository`);
}

const [command, argument] = process.argv.slice(2);
if (command === "status") {
  const { service: s } = await api("GET", service);
  const host = (s.components ?? []).find((c: any) => c.host)?.host;
  console.log(s.state, s.plan, s.user_config?.application?.source?.commit_sha, host ? `https://${host}/status` : "");
} else if (command === "create") {
  const body = { service_name: SERVICE, service_type: "application", plan: PLAN, cloud: CLOUD, user_config: await config() };
  await api("POST", `/project/${project}/service`, body);
  console.log(`${SERVICE} created`);
} else if (command === "deploy") {
  // The project has no room for a second node, so the old one stops before the new one starts: about two minutes.
  const user_config = await config();
  await api("PUT", service, { powered: false });
  for (let n = 0; (await api("GET", service)).service.state !== "POWEROFF"; n++) {
    if (n === 60) throw new Error("the service does not stop");
    await new Promise((done) => setTimeout(done, 3_000));
  }
  try {
    await api("PUT", service, { user_config });
  } finally {
    await api("PUT", service, { powered: true }); // never left off because of a refused change
  }
  console.log(`${SERVICE} is moving to ${pushedCommit()}`);
} else if (command === "power" && (argument === "on" || argument === "off")) {
  await api("PUT", service, { powered: argument === "on" });
  console.log(`${SERVICE} powered ${argument}`);
} else {
  console.log("status | create | deploy | power on|off");
}
