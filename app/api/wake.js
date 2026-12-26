/**
 * Tells the server of the demo that somebody visits the site: it then opens a vote and a round of the sale (scripts/src/wake.ts).
 * The page calls this address and not the server itself, so that opening the site tells no other company who is looking.
 * It gives no right and holds no key. The server keeps its limit of the day, whoever calls.
 */
const KEEP = () => process.env.KEEP_URL ?? "https://willingly-useful-crane.eur-1.aiven.app";

export default async function handler(request, response) {
  response.setHeader("cache-control", "no-store");
  if (request.method !== "POST") return response.status(405).json({ error: "POST only." });
  try {
    const answer = await fetch(`${KEEP()}/wake`, { signal: AbortSignal.timeout(6_000) });
    const { state } = await answer.json();
    if (answer.ok && ["awake", "resting"].includes(state)) return response.status(200).json({ state });
  } catch { /* the server does not answer: the page then offers its own buttons */ }
  return response.status(502).json({ state: "away" });
}
