import { describe, expect, it, vi } from "vitest";
import { login, logout, refreshToken } from "../src/runtime/api/auth.js";
import { exchangeOAuthCode } from "../src/runtime/api/oauth.js";
import { installFaAuthBrowserAdapter } from "../src/runtime/browserAdapter.js";
import { request } from "../src/runtime/client.js";
import { UnauthenticatedError } from "../src/runtime/errors.js";
import { MessageSchema } from "../src/runtime/schemas.js";
import { bumpEpoch, currentEpoch, getToken, identityScope, isAbortError, setToken } from "../src/runtime/tokenStore.js";
import { A, B, HINT_KEY, jwt, json, tokenBody, BYE, deferred, installNetwork, settle, FakeChannel, useStore, changes, useIdentityHarness } from "./support/identityHarness.js";

// `U0` (4): ordered transitions and the subject check, against the real
// coordinator, client and wrappers (doubles in `support/identityHarness.ts`).
useIdentityHarness();

describe("serialized identity transitions (U0 (4))", () => {
  it("drops A's held refresh after a logout and a login as B, and orders the cookie requests behind it", async () => {
    const store = useStore();
    const heldRefresh = deferred<Response>();
    const net = installNetwork({
      "/login/refresh-token/": () => heldRefresh.promise,
      "/login/access-token": () => json(tokenBody(jwt(B))),
      "/login/logout/": () => json(BYE)
    });
    setToken(jwt(A));

    const aRefresh = refreshToken();
    const signedOut = logout();
    const signedIn = login("b@example.com", "pw");
    await settle();
    // Nothing else is sent while A's refresh is held.
    expect(net.paths()).toEqual(["/login/refresh-token/"]);

    heldRefresh.resolve(json(tokenBody(jwt(A, 1))));
    await expect(aRefresh).rejects.toSatisfy(isAbortError);
    await signedOut;
    await signedIn;

    expect(net.paths()).toEqual(["/login/refresh-token/", "/login/logout/", "/login/access-token"]);
    expect(net.log[1].bearer).toBe(jwt(A));
    expect(getToken()).toBe(jwt(B));
    expect(identityScope()).toBe(B);
    expect(store.has(HINT_KEY)).toBe(false);
    expect(changes).toEqual(["logout", "login"]);
  });

  it("stays signed out when A's held refresh lands after a logout", async () => {
    const store = useStore();
    const heldRefresh = deferred<Response>();
    installNetwork({ "/login/refresh-token/": () => heldRefresh.promise });
    setToken(jwt(A));

    const aRefresh = refreshToken();
    const signedOut = logout();
    heldRefresh.resolve(json(tokenBody(jwt(A, 1))));
    await expect(aRefresh).rejects.toSatisfy(isAbortError);
    await signedOut;

    expect(getToken()).toBeNull();
    expect(store.get(HINT_KEY)).toBe("1");
  });

  it("aborts A's request held across B's login: no clear, no refresh, no retry as B", async () => {
    const heldProfile = deferred<Response>();
    const net = installNetwork(
      {
        "/profile/get/me/": () => heldProfile.promise,
        "/login/access-token": () => json(tokenBody(jwt(B)))
      },
      { honourAbort: false }
    );
    setToken(jwt(A));

    const aCall = request({ method: "GET", path: "/profile/get/me/", schema: MessageSchema, auth: true });
    await login("b@example.com", "pw");
    heldProfile.resolve(new Response("", { status: 401 }));

    await expect(aCall).rejects.toSatisfy(isAbortError);
    expect(getToken()).toBe(jwt(B));
    expect(net.paths()).toEqual(["/profile/get/me/", "/login/logout/", "/login/access-token"]);
  });

  it("aborts the fetch itself of a request of a superseded identity", async () => {
    installNetwork({ "/profile/get/me/": () => new Promise<Response>(() => {}) });
    setToken(jwt(A));
    const aCall = request({ method: "GET", path: "/profile/get/me/", schema: MessageSchema, auth: true });
    bumpEpoch();
    await expect(aCall).rejects.toSatisfy(isAbortError);
  });

  it("discards any answer, success or error, of a request whose identity moved", async () => {
    const heldOk = deferred<Response>();
    const heldError = deferred<Response>();
    installNetwork(
      { "/ok/": () => heldOk.promise, "/error/": () => heldError.promise },
      { honourAbort: false }
    );
    const ok = request({ method: "GET", path: "/ok/", schema: MessageSchema });
    const failed = request({ method: "GET", path: "/error/", schema: MessageSchema });
    bumpEpoch();
    heldOk.resolve(json({ message: "A's data" }));
    heldError.resolve(json({ detail: "boom" }, 500));
    await expect(ok).rejects.toSatisfy(isAbortError);
    await expect(failed).rejects.toSatisfy(isAbortError);
  });

  it("treats an answer whose body still loads when the identity moves as superseded", async () => {
    let release!: () => void;
    const body = new ReadableStream({
      start(controller) {
        release = () => {
          controller.enqueue(new TextEncoder().encode("plain"));
          controller.close();
        };
      }
    });
    installNetwork({ "/slow/": () => new Response(body, { status: 500 }) }, { honourAbort: false });
    const call = request({ method: "GET", path: "/slow/", schema: MessageSchema });
    await settle();
    bumpEpoch();
    release();
    await expect(call).rejects.toSatisfy(isAbortError);
  });

  it("aborts a 401 retry whose identity moved while the refresh ran", async () => {
    const heldRefresh = deferred<Response>();
    installNetwork(
      {
        "/me/": () => new Response("", { status: 401 }),
        "/login/refresh-token/": () => heldRefresh.promise
      },
      { honourAbort: false }
    );
    setToken(jwt(A));
    const call = request({ method: "GET", path: "/me/", schema: MessageSchema, auth: true });
    await settle();
    bumpEpoch();
    heldRefresh.resolve(json(tokenBody(jwt(A, 1))));
    await expect(call).rejects.toSatisfy(isAbortError);
  });

  it("signs the context out locally on a refused refresh, without broadcasting", async () => {
    installNetwork({
      "/me/": () => new Response("", { status: 401 }),
      "/login/refresh-token/": () => new Response("", { status: 401 })
    });
    setToken(jwt(A));
    await expect(request({ method: "GET", path: "/me/", schema: MessageSchema, auth: true })).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(getToken()).toBeNull();
    expect(changes).toEqual(["signed-out"]);
    expect(FakeChannel.posted).toEqual([]);
  });

  it("shares one network refresh between a client 401, refreshToken() and the browser adapter", async () => {
    const heldRefresh = deferred<Response>();
    const net = installNetwork({
      "/me/": (sent) => (sent.bearer === jwt(A, 1) ? json({ message: "ok" }) : new Response("", { status: 401 })),
      "/login/refresh-token/": () => heldRefresh.promise,
      "/meta": () => json({})
    });
    const adapter = installFaAuthBrowserAdapter();

    const call = request({ method: "GET", path: "/me/", schema: MessageSchema, auth: true });
    await settle();
    const direct = refreshToken();
    const viaAdapter = adapter.refresh();
    heldRefresh.resolve(json(tokenBody(jwt(A, 1))));

    await expect(call).resolves.toEqual({ message: "ok" });
    await expect(direct).resolves.toMatchObject({ access_token: jwt(A, 1) });
    await expect(viaAdapter).resolves.toBe(jwt(A, 1));
    expect(net.paths().filter((path) => path === "/login/refresh-token/")).toHaveLength(1);
  });

  it("never joins a superseded epoch's refresh", async () => {
    const first = deferred<Response>();
    let calls = 0;
    installNetwork({
      "/login/refresh-token/": () => {
        calls += 1;
        return calls === 1 ? first.promise : json(tokenBody(jwt(B)));
      }
    });
    const old = refreshToken();
    bumpEpoch();
    const fresh = refreshToken();
    first.resolve(json(tokenBody(jwt(A))));
    await expect(old).rejects.toSatisfy(isAbortError);
    await expect(fresh).resolves.toMatchObject({ access_token: jwt(B) });
    expect(calls).toBe(2);
  });

  it("ends A's session first, in the same lane hold, when B logs in over it (N99)", async () => {
    const net = installNetwork({
      "/login/logout/": () => json({ detail: "unavailable" }, 503),
      "/oauth/exchange/": () => json({ version: "2.5", auth_provider: "google", access_token: jwt(B), expires_at: 1, user: { email: "b@example.com" } })
    });
    const store = useStore();
    setToken(jwt(A));
    // A failed logout of A does not stop B's sign-in, and does not record "no session".
    await exchangeOAuthCode({ code: "code", code_verifier: "v".repeat(43) });
    expect(net.log.map((sent) => [sent.path, sent.bearer])).toEqual([
      ["/login/logout/", jwt(A)],
      ["/oauth/exchange/", null]
    ]);
    expect(getToken()).toBe(jwt(B));
    expect(store.has(HINT_KEY)).toBe(false);
    expect(changes).toEqual(["logout", "login"]);
  });

  it("drops a login superseded by a later transition", async () => {
    const heldLogin = deferred<Response>();
    installNetwork({ "/login/access-token": () => heldLogin.promise });
    const signingIn = login("a@example.com", "pw");
    await settle();
    bumpEpoch();
    heldLogin.resolve(json(tokenBody(jwt(A))));
    await expect(signingIn).rejects.toSatisfy(isAbortError);
    expect(getToken()).toBeNull();
  });
});

describe("a refresh that returns another subject", () => {
  it("is adopted as an identity change when Web Locks order the contexts", async () => {
    installNetwork({ "/login/refresh-token/": () => json(tokenBody(jwt(B))) });
    setToken(jwt(A));
    const epoch = currentEpoch();
    await expect(refreshToken()).resolves.toMatchObject({ access_token: jwt(B) });
    expect(getToken()).toBe(jwt(B));
    expect(currentEpoch()).toBe(epoch + 1);
    expect(changes).toEqual(["subject"]);
  });

  it("is never adopted without Web Locks: both families are ended and the context signs out", async () => {
    vi.stubGlobal("navigator", {});
    const store = useStore();
    const net = installNetwork({ "/login/refresh-token/": () => json(tokenBody(jwt(B))) });
    setToken(jwt(A));
    await expect(refreshToken()).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(net.log.map((sent) => [sent.path, sent.bearer])).toEqual([
      ["/login/refresh-token/", null],
      ["/login/logout/", jwt(B)],
      ["/login/logout/", jwt(A)]
    ]);
    expect(getToken()).toBeNull();
    expect(store.get(HINT_KEY)).toBe("1");
    expect(changes).toEqual(["signed-out"]);
    expect(console.debug).toHaveBeenCalledWith(expect.stringContaining("fail-to-signed-out fallback"));
  });

  it("keeps signing out when those logouts fail", async () => {
    vi.stubGlobal("navigator", undefined);
    installNetwork({
      "/login/refresh-token/": () => json(tokenBody(jwt(B))),
      "/login/logout/": () => Promise.reject(new TypeError("offline"))
    });
    setToken(jwt(A));
    await expect(refreshToken()).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(getToken()).toBeNull();
  });

  it("is a plain refresh when either token carries no readable subject", async () => {
    installNetwork({ "/login/refresh-token/": () => json(tokenBody("opaque-token")) });
    setToken(jwt(A));
    await refreshToken();
    expect(getToken()).toBe("opaque-token");
    expect(changes).toEqual([]);
  });
});
