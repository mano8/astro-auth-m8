import { request } from "../client.js";
import {
  GoogleExchangeResponseSchema,
  GoogleLoginUrlResponseSchema,
  OAuthExchangeResponseSchema,
  OAuthLoginUrlResponseSchema,
  ProviderIdSchema,
  type GoogleExchangeResponse,
  type GoogleLoginUrlResponse,
  type OAuthExchangeResponse,
  type OAuthLoginUrlResponse
} from "../schemas.js";
import { markSessionPresent } from "../sessionHint.js";

const VERIFIER_KEY = "fa-auth-m8:pkce-verifier";

function base64Url(bytes: ArrayBuffer): string {
  const values = String.fromCharCode(...new Uint8Array(bytes));
  return btoa(values).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
}

export function savePkceVerifier(verifier: string): void {
  sessionStorage.setItem(VERIFIER_KEY, verifier);
}

export function takePkceVerifier(): string | null {
  const verifier = sessionStorage.getItem(VERIFIER_KEY);
  sessionStorage.removeItem(VERIFIER_KEY);
  return verifier;
}

export async function createPkcePair(): Promise<{ verifier: string; challenge: string }> {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  const verifier = base64Url(bytes.buffer);
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier));
  return { verifier, challenge: base64Url(digest) };
}

export type OAuthLoginUrlParams = { redirect_target: string; code_challenge: string };
export type OAuthExchangeBody = { code: string; code_verifier: string; client_hint?: string };

/**
 * Start an OAuth sign-in with any provider the backend has enabled
 * (`GET /oauth/{provider}/login-url/`, fa-auth-m8 >= 2.5.0). The provider id
 * is checked before any request: a malformed one never reaches a URL path.
 * The ids a backend enables are listed by `GET /meta`
 * (`enabledOAuthProviders`); an id it does not enable answers `404`.
 */
export function getOAuthLoginUrl(provider: string, params: OAuthLoginUrlParams): Promise<OAuthLoginUrlResponse> {
  const id = ProviderIdSchema.parse(provider);
  return request({
    method: "GET",
    path: `/oauth/${id}/login-url/`,
    query: params,
    schema: OAuthLoginUrlResponseSchema,
    skipRefresh: true
  });
}

/**
 * Exchange the one-time code of any provider's callback for the session
 * (`POST /oauth/exchange/`, fa-auth-m8 >= 2.5.0). The response names the
 * provider in `auth_provider`.
 */
export async function exchangeOAuthCode(body: OAuthExchangeBody): Promise<OAuthExchangeResponse> {
  const exchanged = await request({
    method: "POST",
    path: "/oauth/exchange/",
    body,
    schema: OAuthExchangeResponseSchema,
    skipRefresh: true
  });
  markSessionPresent();
  return exchanged;
}

/**
 * Google's login URL. Kept on the `/google-api/login-url/` path, which every
 * supported backend serves (a deprecated alias of
 * `getOAuthLoginUrl("google", ...)` from fa-auth-m8 2.5.0 on).
 */
export function getGoogleLoginUrl(params: { redirect_target: string; code_challenge: string }): Promise<GoogleLoginUrlResponse> {
  return request({
    method: "GET",
    path: "/google-api/login-url/",
    query: params,
    schema: GoogleLoginUrlResponseSchema,
    skipRefresh: true
  });
}

/**
 * The one-time code exchange on the `/google-api/exchange/` path, which every
 * supported backend serves; from fa-auth-m8 2.5.0 on it accepts the code of
 * any provider (a deprecated alias of `exchangeOAuthCode`).
 */
export async function exchangeGoogleCode(body: OAuthExchangeBody): Promise<GoogleExchangeResponse> {
  const exchanged = await request({
    method: "POST",
    path: "/google-api/exchange/",
    body,
    schema: GoogleExchangeResponseSchema,
    skipRefresh: true
  });
  // A completed exchange establishes this browser's session. Recorded here
  // rather than in a callback view because a consumer may complete the flow
  // with its own UI on this wrapper (fa-ui-m8 does) and then hard-navigate,
  // never touching `AuthProvider.login`; without this, a hint left by an
  // earlier refused refresh would make the destination page skip its
  // bootstrap and render a freshly signed-in user as signed out.
  markSessionPresent();
  return exchanged;
}
