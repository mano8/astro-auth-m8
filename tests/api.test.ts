import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const requestMock = vi.hoisted(() => vi.fn());
const callMock = vi.hoisted(() => vi.fn());

vi.mock("../src/runtime/client.js", () => ({
  request: requestMock
}));

// The cookie-lane calls (login, refresh, logout, OAuth exchange) send through
// `http.call`; the identity coordinator itself is the real one.
vi.mock("../src/runtime/http.js", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../src/runtime/http.js")>()),
  call: callMock
}));

import * as apiKeys from "../src/runtime/api/apiKeys.js";
import * as auth from "../src/runtime/api/auth.js";
import * as dashboard from "../src/runtime/api/dashboard.js";
import * as oauth from "../src/runtime/api/oauth.js";
import * as ops from "../src/runtime/api/ops.js";
import * as profile from "../src/runtime/api/profile.js";
import * as security from "../src/runtime/api/security.js";
import * as sessions from "../src/runtime/api/sessions.js";
import * as users from "../src/runtime/api/users.js";
import { ApiError, EmailChangeError, UnauthenticatedError } from "../src/runtime/errors.js";
import { getToken, resetIdentityCoordinator } from "../src/runtime/tokenStore.js";

beforeEach(() => {
  resetIdentityCoordinator();
  requestMock.mockReset();
  requestMock.mockResolvedValue({ access_token: "t", token_type: "bearer", message: "ok" });
  callMock.mockReset();
  callMock.mockResolvedValue({ access_token: "t", token_type: "bearer", message: "ok" });
});

describe("auth API", () => {
  it("logs in, refreshes, logs out, and tests tokens", async () => {
    await auth.login("a@example.com", "pw");
    expect(callMock).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST", path: "/login/access-token", form: { username: "a@example.com", password: "pw" } }), null);
    expect(getToken()).toBe("t");
    await auth.refreshToken();
    expect(callMock).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST", path: "/login/refresh-token/" }), null);
    await auth.logout();
    expect(callMock).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST", path: "/login/logout/" }), "t");
    expect(getToken()).toBeNull();
    await auth.testToken();
    expect(requestMock).toHaveBeenLastCalledWith(expect.objectContaining({ path: "/login/test-token/", auth: true }));
  });

  it("reuses the in-flight refresh request", async () => {
    let resolveRefresh: ((value: { access_token: string; token_type: string }) => void) | undefined;
    callMock.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRefresh = resolve;
    }));

    const first = auth.refreshToken();
    const second = auth.refreshToken();
    await vi.waitFor(() => expect(callMock).toHaveBeenCalledTimes(1));
    resolveRefresh?.({ access_token: "shared", token_type: "bearer" });

    await expect(first).resolves.toMatchObject({ access_token: "shared" });
    await expect(second).resolves.toMatchObject({ access_token: "shared" });
    expect(callMock).toHaveBeenCalledTimes(1);
    expect(getToken()).toBe("shared");
  });
});

// W3.2: the session hint is written beside `setToken`/`clearToken`, at the
// points that actually establish or destroy a session, rather than in any one
// UI. That is what makes it correct for a consumer with its own sign-in
// screens built on these wrappers (fa-ui-m8's Google callback is exactly
// that) and for a sibling plugin whose only auth call is a refresh through
// `installFaAuthBrowserAdapter`.
describe("session hint at the API boundary", () => {
  const HINT_KEY = "fa-auth-m8:no-session";
  let store: Map<string, string>;

  beforeEach(() => {
    store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      setItem: (k: string, v: string) => store.set(k, v),
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => store.delete(k)
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("clears the hint on login and records it on logout", async () => {
    store.set(HINT_KEY, "1");
    await auth.login("a@example.com", "pw");
    expect(store.get(HINT_KEY)).toBeUndefined();

    await auth.logout();
    expect(store.get(HINT_KEY)).toBe("1");
  });

  it("clears the hint on a refresh the service honoured", async () => {
    store.set(HINT_KEY, "1");
    await auth.refreshToken();
    expect(store.get(HINT_KEY)).toBeUndefined();
  });

  it("clears the hint on a completed OAuth exchange", async () => {
    // The gap this closes: a host that completes the exchange with its own UI
    // and hard-navigates never reaches `AuthProvider.login`, so without this
    // the destination page would skip its bootstrap refresh and render a
    // freshly signed-in user as signed out.
    store.set(HINT_KEY, "1");
    await oauth.exchangeGoogleCode({ code: "code", code_verifier: "verifier" });
    expect(store.get(HINT_KEY)).toBeUndefined();
  });

  it("leaves the hint alone when the call fails", async () => {
    store.set(HINT_KEY, "1");
    callMock.mockRejectedValueOnce(new Error("network down"));
    await expect(oauth.exchangeGoogleCode({ code: "code", code_verifier: "v" })).rejects.toThrow("network down");
    expect(store.get(HINT_KEY)).toBe("1");

    callMock.mockRejectedValueOnce(new Error("network down"));
    await expect(auth.login("a@example.com", "pw")).rejects.toThrow("network down");
    expect(store.get(HINT_KEY)).toBe("1");
  });
});

describe("feature API wrappers", () => {
  it("covers profile endpoints", async () => {
    await profile.getProfile();
    await profile.updateProfile({ full_name: "Ada" });
    await profile.updatePassword({ current_password: "password1", new_password: "password2" });
    await profile.deleteProfile();
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/profile/get/me/", "/profile/update/me/", "/profile/me/password/", "/profile/delete/me/"]);
  });

  it("types the refusals of an email change (U0 (1))", async () => {
    const cases: Array<[ApiError, string | null]> = [
      [new ApiError(400, "current_password is required to change the email"), "current_password_required"],
      [new ApiError(400, "Incorrect password"), "incorrect_password"],
      [new ApiError(403, "The email of a Google account cannot be changed"), "not_allowed"],
      [new ApiError(400, "value is not a valid email address"), null],
      [new ApiError(409, "User with this email already exists"), null]
    ];
    for (const [refusal, reason] of cases) {
      requestMock.mockRejectedValueOnce(refusal);
      const error = await profile.updateProfile({ email: "new@example.com", current_password: "password1" }).catch((err: unknown) => err);
      if (reason) {
        expect(error).toBeInstanceOf(EmailChangeError);
        expect(error).toBeInstanceOf(ApiError);
        expect(error).toMatchObject({ reason, status: refusal.status, detail: refusal.detail, name: "EmailChangeError" });
      } else {
        expect(error).toBe(refusal);
      }
    }
    expect(requestMock).toHaveBeenLastCalledWith(expect.objectContaining({ body: { email: "new@example.com", current_password: "password1" } }));

    // Not an email change, or not an API refusal: passed through as it came.
    const forbidden = new ApiError(403, "nope");
    requestMock.mockRejectedValueOnce(forbidden);
    await expect(profile.updateProfile({ full_name: "Ada" })).rejects.toBe(forbidden);
    const expired = new UnauthenticatedError();
    requestMock.mockRejectedValueOnce(expired);
    await expect(profile.updateProfile({ email: "new@example.com" })).rejects.toBe(expired);
    const offline = new TypeError("fetch failed");
    requestMock.mockRejectedValueOnce(offline);
    await expect(profile.updateProfile({ email: "new@example.com" })).rejects.toBe(offline);
    const odd = new ApiError(400, { detail: "structured" });
    requestMock.mockRejectedValueOnce(odd);
    await expect(profile.updateProfile({ email: "new@example.com" })).rejects.toBe(odd);
  });

  it("covers API key endpoints", async () => {
    await apiKeys.listApiKeys();
    await apiKeys.createApiKey({ ttl_hours: 24 });
    await apiKeys.getApiKey("key id");
    await apiKeys.revokeApiKey("key id");
    await apiKeys.verifyApiKey("secret");
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/profile/api-keys/", "/profile/api-keys/", "/profile/api-keys/key%20id", "/profile/api-keys/key%20id", "/profile/api-keys/verify"]);
    expect(requestMock).toHaveBeenLastCalledWith(expect.objectContaining({ headers: { "X-API-Key": "secret" }, skipRefresh: true }));
  });

  it("covers the admin API-key surface", async () => {
    await apiKeys.adminListUserApiKeys("user id");
    await apiKeys.adminRevokeApiKey("key id");
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/api-keys/by-user/user%20id/", "/api-keys/revoke/key%20id/"]);
    expect(requestMock.mock.calls.map(([arg]) => arg.method)).toEqual(["GET", "POST"]);
    expect(requestMock.mock.calls.every(([arg]) => arg.auth === true)).toBe(true);
  });

  it("covers the security audit-log and purge surface", async () => {
    await security.getAuditLog();
    await security.getAuditLog({ skip: 5, limit: 10 });
    await security.purgeAuditLog({ window: "1m" });
    await security.purgeApiKeys({ window: "1y" });
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/security/audit-log", "/security/audit-log", "/security/audit-log/purge", "/security/api-keys/purge"]);
    expect(requestMock.mock.calls[0][0].query).toEqual({ skip: 0, limit: 100 });
    expect(requestMock.mock.calls[1][0].query).toEqual({ skip: 5, limit: 10 });
    expect(requestMock.mock.calls[2][0].body).toEqual({ window: "1m" });
    expect(requestMock.mock.calls[3][0].body).toEqual({ window: "1y" });
  });

  it("covers user endpoints", async () => {
    await users.listUsers(1, 2);
    await users.createUser({ provider: "password", email: "a@example.com", password: "password1" });
    await users.signupUser({ email: "a@example.com", password: "password1" });
    await users.getUser("u id");
    await users.updateUser("u id", { full_name: "Ada" });
    await users.deleteUser("u id");
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/users/", "/users/new_user/", "/users/signup/", "/users/get/u%20id/", "/users/update/u%20id/", "/users/delete/u%20id/"]);
  });

  it("covers session endpoints", async () => {
    await sessions.getCurrentSession();
    await sessions.updateCurrentExternalSession({ external_access_token: "a" });
    await sessions.listSessions(1, 2);
    await sessions.getSession("s id");
    await sessions.getSessionByUser("u id");
    await sessions.revokeSession("s id");
    await sessions.revokeSessionsByUser("u id");
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/sessions/get-current/", "/sessions/refresh-google-tokens/", "/sessions/", "/sessions/get/s%20id/", "/sessions/get-by-user/u%20id/", "/sessions/delete/s%20id/", "/sessions/delete-by-user/u%20id/"]);
  });

  it("covers dashboard and ops endpoints", async () => {
    await dashboard.getUserActivity();
    await dashboard.getGlobalActivity();
    await ops.getAuthHealth();
    await ops.getJwks();
    await ops.getServiceMeta();
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/dashboard/users/activity/current/", "/dashboard/users/activity/", "/health/", "/.well-known/jwks.json", "/meta"]);
    expect(requestMock).toHaveBeenLastCalledWith(expect.objectContaining({ method: "GET", path: "/meta", skipRefresh: true }));
    expect(requestMock.mock.calls.at(-1)?.[0]).not.toHaveProperty("auth");
  });
});

describe("oauth helpers", () => {
  it("stores and consumes the PKCE verifier", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      setItem: (k: string, v: string) => store.set(k, v),
      getItem: (k: string) => store.get(k) ?? null,
      removeItem: (k: string) => store.delete(k)
    });
    oauth.savePkceVerifier("verifier");
    expect(oauth.takePkceVerifier()).toBe("verifier");
    expect(oauth.takePkceVerifier()).toBeNull();
    vi.unstubAllGlobals();
  });

  it("creates a PKCE pair and calls Google endpoints", async () => {
    vi.stubGlobal("crypto", {
      getRandomValues: (bytes: Uint8Array) => bytes.fill(1),
      subtle: { digest: vi.fn(async () => new Uint8Array(32).fill(2).buffer) }
    });
    vi.stubGlobal("btoa", (value: string) => Buffer.from(value, "binary").toString("base64"));
    const pair = await oauth.createPkcePair();
    expect(pair.verifier).toMatch(/^[A-Za-z0-9_-]+$/);
    await oauth.getGoogleLoginUrl({ redirect_target: "https://app.test/callback", code_challenge: pair.challenge });
    await oauth.exchangeGoogleCode({ code: "code", code_verifier: pair.verifier, client_hint: "web" });
    expect(requestMock.mock.calls.map(([arg]) => arg.path)).toEqual(["/google-api/login-url/"]);
    expect(callMock).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST", path: "/google-api/exchange/", body: { code: "code", code_verifier: pair.verifier, client_hint: "web" } }), null);
    expect(getToken()).toBe("t");
    vi.unstubAllGlobals();
  });

  it("calls the provider-neutral endpoints (C4)", async () => {
    await oauth.getOAuthLoginUrl("github", { redirect_target: "https://app.test/callback", code_challenge: "c".repeat(43) });
    await oauth.exchangeOAuthCode({ code: "code", code_verifier: "v".repeat(43) });
    expect(requestMock.mock.calls.map(([arg]) => [arg.method, arg.path])).toEqual([["GET", "/oauth/github/login-url/"]]);
    expect(callMock).toHaveBeenLastCalledWith(expect.objectContaining({ method: "POST", path: "/oauth/exchange/" }), null);
  });

  it("never puts a malformed provider id in a path", () => {
    expect(() => oauth.getOAuthLoginUrl("../users", { redirect_target: "https://app.test/cb", code_challenge: "c".repeat(43) })).toThrow();
    expect(requestMock).not.toHaveBeenCalled();
  });
});
