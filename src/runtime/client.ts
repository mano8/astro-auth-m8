import { UnauthenticatedError } from "./errors.js";
import { parseResponse, responseError, send, type HttpOptions } from "./http.js";
import { refreshSession } from "./session.js";
import { getToken, identityAbortError, isAbortError, isCurrentEpoch, signOutLocally, trackRequest } from "./tokenStore.js";

export * from "./api/index.js";
export { clearToken, getToken, setToken } from "./tokenStore.js";
export { configureAuth, getAuthConfig, type AuthRuntimeConfig } from "./config.js";
export { authUrl } from "./http.js";

export type RequestOptions<T> = HttpOptions<T> & {
  auth?: boolean;
  skipRefresh?: boolean;
};

function ensureCurrent(epoch: number): void {
  if (!isCurrentEpoch(epoch)) throw identityAbortError();
}

async function refreshedToken(): Promise<string | null> {
  try {
    return (await refreshSession()).access_token;
  } catch (error) {
    if (isAbortError(error)) throw error;
    return null;
  }
}

async function requestInEpoch<T>(options: RequestOptions<T>, epoch: number, signal: AbortSignal): Promise<T> {
  let response = await send(options, options.auth ? getToken() : null, signal);
  if (response.status === 401 && !options.skipRefresh) {
    // A `401` for a request of a superseded identity says nothing about the
    // current one: no clear, no refresh, no retry as the new identity.
    ensureCurrent(epoch);
    const refreshed = await refreshedToken();
    if (!refreshed) {
      // A refused refresh has already signed this context out (moving the
      // epoch): the caller's answer is that sign-out, not an abort.
      signOutLocally(epoch);
      throw new UnauthenticatedError("Session expired. Please log in again.");
    }
    ensureCurrent(epoch);
    response = await send(options, refreshed, signal);
  }

  if (!response.ok) {
    ensureCurrent(epoch);
    if (response.status === 401) signOutLocally(epoch);
    throw await responseError(response);
  }

  const result = await parseResponse(response, options.schema);
  ensureCurrent(epoch);
  return result;
}

/**
 * Send one request to `fa-auth-m8`. The token and the identity epoch are read
 * together: when the identity changes while it is in flight (a logout, a login
 * as someone else, another tab's transition), it is aborted and rejects with a
 * `DOMException` named `AbortError`, the cancellation TanStack Query and hosts
 * already ignore. Its answer is never applied to, or retried as, the new
 * identity.
 */
export async function request<T>(options: RequestOptions<T>): Promise<T> {
  const tracked = trackRequest();
  try {
    return await requestInEpoch(options, tracked.epoch, tracked.signal);
  } catch (error) {
    // This request's own sign-out moved the epoch after checking it: its
    // `UnauthenticatedError` is the answer, not a superseded one.
    if (!isCurrentEpoch(tracked.epoch) && !isAbortError(error) && !(error instanceof UnauthenticatedError)) {
      throw identityAbortError();
    }
    throw error;
  } finally {
    tracked.release();
  }
}
