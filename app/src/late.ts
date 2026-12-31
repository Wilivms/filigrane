/**
 * A public node is several machines. One that is a block late, or that has just dropped one, answers a question with an error,
 * and every library takes it for a final no. The same question a moment later is answered. Used by net.ts for all the page.
 */
const LATE = /header not found|block height is|BlockOutOfRange|missing trie node|state is not available|(unknown|could not find) block|block not found/i;

/** Asks again, a few times, when the answer says that the node was late. Never for a transaction: send.ts takes care of those. */
export async function patient(ask: () => Promise<Response>, body: unknown, tries = 6, pause = 250): Promise<Response> {
  for (let n = 1; ; n++) {
    const answer = await ask();
    if (n === tries || typeof body !== "string" || !/"eth_/.test(body) || /"eth_send/.test(body)) return answer;
    const text = await answer.clone().text();
    // A long answer is an answer. An error is short, and names itself.
    if (text.length > 20_000 || !/"error"/.test(text) || !LATE.test(text)) return answer;
    await new Promise((r) => setTimeout(r, pause * n));
  }
}
