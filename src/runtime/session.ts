import { getAuthConfig } from "./config.js";
import { ApiError, UnauthenticatedError } from "./errors.js";
import { call } from "./http.js";
import { ResponseMessageSchema, TokenSchema, type ResponseMessage, type Token } from "./schemas.js";
import { markSessionAbsent, markSessionPresent } from "./sessionHint.js";
import {
  announceIdentityChange,
  bumpEpoch,
  clearToken,
  currentEpoch,
  getToken,
  hasCrossContextLock,
  identityAbortError,
  isCurrentEpoch,
  runInCookieLane,
  runRefresh,
  setTokenAt,
  signOutLocally,
  tokenSubject
} from "./tokenStore.js";

/**
 * Every request that changes the refresh cookie, run in the cookie lane
 * (`tokenStore.ts`). Internal: `api/auth.ts` and `api/oauth.ts` expose them
 * under their existing names.
 */

function refreshCall(): Promise<Token> {
  return call({ method: "POST", path: getAuthConfig().refreshPath, schema: TokenSchema }, null);
}

function logoutCall(bearer: string | null): Promise<ResponseMessage> {
  return call({ method: "POST", path: getAuthConfig().logoutPath, schema: ResponseMessageSchema }, bearer);
}

/** Best effort: a refused or failed logout never stops what follows it. */
async function endFamily(bearer: string | null): Promise<boolean> {
  try {
    await logoutCall(bearer);
    return true;
  } catch {
    return false;
  }
}

/**
 * The refresh returned another subject than the one this context holds:
 * another context of this browser signed in as someone else through the
 * shared cookie.
 *
 * - With Web Locks, the cookie lane is ordered across contexts, so the answer
 *   is the newest identity: adopt it as an identity change.
 * - Without them, this context cannot tell a newer login elsewhere from a
 *   stale response, so it never adopts it (`N99`). It ends the family the
 *   answer belongs to (its access token and the cookie name the same one),
 *   then its own, and shows signed out.
 */
async function onSubjectChange(token: Token, held: string): Promise<Token> {
  if (hasCrossContextLock()) {
    const at = bumpEpoch();
    setTokenAt(at, token.access_token);
    markSessionPresent();
    announceIdentityChange("subject", false);
    return token;
  }
  await endFamily(token.access_token);
  await endFamily(held);
  bumpEpoch();
  clearToken();
  markSessionAbsent();
  announceIdentityChange("signed-out");
  throw new UnauthenticatedError("Another account signed in in this browser. Please sign in again.");
}

/**
 * The one refresh of the runtime: `refreshToken()`, the client's `401` retry,
 * the provider bootstrap and the browser adapter all share it. Its result is
 * dropped (an abort) once a transition started after it.
 */
export function refreshSession(): Promise<Token> {
  const at = currentEpoch();
  return runRefresh(() =>
    runInCookieLane(async () => {
      let token: Token;
      try {
        token = await refreshCall();
      } catch (error) {
        if (error instanceof UnauthenticatedError) signOutLocally(at);
        throw error;
      }
      if (!isCurrentEpoch(at)) throw identityAbortError();
      const held = getToken();
      const heldSubject = tokenSubject(held);
      const nextSubject = tokenSubject(token.access_token);
      if (held && heldSubject && nextSubject && heldSubject !== nextSubject) {
        return onSubjectChange(token, held);
      }
      setTokenAt(at, token.access_token);
      // A refresh the service honoured proves the cookie is still good -
      // including one issued by a sibling plugin through
      // `installFaAuthBrowserAdapter`, which is the only auth call some of
      // them ever make. Only the success path records it: see sessionHint.ts.
      markSessionPresent();
      return token;
    })
  );
}

/**
 * A login (password or OAuth exchange) replaces whatever session this context
 * holds, and ends it at the server first, in the same lane hold (`N99`): a
 * direct login as B never leaves A's family live behind the cookie. A failed
 * logout does not stop the login.
 */
async function endPresentSession(): Promise<void> {
  const held = getToken();
  if (!held) return;
  const ended = await endFamily(held);
  clearToken();
  if (ended) markSessionAbsent();
  announceIdentityChange("logout", false);
}

/**
 * Run a sign-in request as an identity transition: the epoch moves when it
 * starts (in-flight requests of the old identity abort), it waits for every
 * earlier cookie-changing request to settle, and its token is applied only if
 * no later transition started meanwhile.
 */
export function signIn<T>(send: () => Promise<T>, accessTokenOf: (result: T) => string): Promise<T> {
  const at = bumpEpoch();
  return runInCookieLane(async () => {
    await endPresentSession();
    const result = await send();
    if (!isCurrentEpoch(at)) throw identityAbortError();
    setTokenAt(at, accessTokenOf(result));
    // This is where a session starts existing for this browser, whoever
    // called it: a host with its own sign-in UI on these wrappers gets the
    // same bookkeeping as `AuthProvider.login`.
    markSessionPresent();
    announceIdentityChange("login");
    return result;
  });
}

/**
 * Logout with a bearer the service accepts (`#50`). `fa-auth-m8` ends a
 * session family only for a caller that proves it with its access token, so a
 * logout sent with no token (a page that just loaded) or an expired one was
 * answered `401` and revoked nothing. Here the held token is tried first; on
 * no token or a `401`, the cookie is refreshed in the same lane hold and the
 * logout is sent with the fresh token.
 */
async function logoutWithBearer(at: number): Promise<ResponseMessage> {
  const held = getToken();
  if (held) {
    try {
      return await logoutCall(held);
    } catch (error) {
      if (!(error instanceof UnauthenticatedError)) throw error;
    }
  }
  let fresh: Token;
  try {
    fresh = await refreshCall();
  } catch (error) {
    if (error instanceof ApiError && error.status === 401) {
      // No session at the server either: this browser is signed out. Said
      // loudly, as a `401` logout always was, after the local state follows.
      clearToken();
      markSessionAbsent();
      announceIdentityChange("logout", false);
    }
    throw error;
  }
  setTokenAt(at, fresh.access_token);
  return logoutCall(fresh.access_token);
}

/** End this context's session at the server, then locally, as an identity transition. */
export function signOut(): Promise<ResponseMessage> {
  const at = bumpEpoch();
  return runInCookieLane(async () => {
    const message = await logoutWithBearer(at);
    clearToken();
    markSessionAbsent();
    announceIdentityChange("logout");
    return message;
  });
}
