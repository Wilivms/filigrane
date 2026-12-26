/**
 * What counts as a refusal to decrypt. A service that is down, a wrong clock or a lost connection also ends with an error,
 * and proves nothing: only the answers below come from a check of the access list.
 */

/** Label of Zama's relayer when the access list of the chain does not name the reader. */
export const RELAYER_REFUSAL = "not_allowed_on_host_acl";

/** Is this error, or one of its causes, a refusal by the access list? */
export function isRefusal(error: unknown): boolean {
  for (let e = error as { name?: string; message?: string; cause?: unknown } | undefined, n = 0; e && n < 8; e = e.cause as typeof e, n++)
    if (e.name === "NotEntitledError" || e.name === "AclUserDecryptionError" || String(e.message).includes(RELAYER_REFUSAL)) return true;
  return false;
}

export class Untested extends Error {}

/**
 * Asks for the loan of a rival, and trusts a refusal only if the same key has just read its own loan.
 * `own` reads the loan of this key and `rival` asks for the other one. Any doubt throws: the test could not be done.
 */
export async function tryRival<T>(own: () => Promise<T | null | undefined>, rival: () => Promise<{ said: string | null }>) {
  let mine: T | null | undefined;
  try {
    mine = await own();
  } catch (error) {
    throw new Untested("The test could not be done: this reader could not open its own loan. Try again in a minute.", { cause: error });
  }
  if (mine === null || mine === undefined) throw new Untested("The test could not be done: this reader has no loan of its own right now.");
  try {
    return { ...(await rival()), own: mine };
  } catch (error) {
    if (isRefusal(error)) return { said: "AccessRefused", own: mine };
    throw new Untested("The test could not be done: no clear answer came back. Try again in a minute.", { cause: error });
  }
}

/** Reads the answer of Zama's relayer to a finished request. */
export function relayerSaid(status: number, body: unknown): { said: string | null } {
  const { status: state, error } = (body ?? {}) as { status?: string; error?: { label?: string } };
  if (status === 200 && state === "succeeded") return { said: null }; // the amount came out
  if (error?.label === RELAYER_REFUSAL) return { said: RELAYER_REFUSAL };
  throw new Error(`the relayer answered ${status} ${error?.label ?? state ?? ""}`);
}
