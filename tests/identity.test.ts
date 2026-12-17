import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { login, logout, refreshToken } from "../src/runtime/api/auth.js";
import { exchangeOAuthCode } from "../src/runtime/api/oauth.js";
import { installFaAuthBrowserAdapter } from "../src/runtime/browserAdapter.js";
import { request } from "../src/runtime/client.js";
import { resetAuthConfig } from "../src/runtime/config.js";
import { UnauthenticatedError } from "../src/runtime/errors.js";
import { MessageSchema } from "../src/runtime/schemas.js";
import {
  announceIdentityChange,
  bumpEpoch,
  currentEpoch,
  getToken,
  hasCrossContextLock,
  identityScope,
  isAbortError,
  listenForRemoteTransitions,
  onIdentityChange,
  resetIdentityCoordinator,
  runInCookieLane,
  setToken,
  setTokenAt,
  signOutLocally,
  subscribeIdentityScope,
  tokenSubject,
  type IdentityChange
} from "../src/runtime/tokenStore.js";

// `U0` (4) and #50, against the real coordinator, client and wrappers. The
// network is a controlled fetch double that can hold any response, so a test
// decides exactly when each one lands. jsdom cannot share a cookie jar between
// contexts; the two-context cases use a shared fake jar instead, and `V2` (a)
// runs the real-browser matrix.

const A = "aaaaaaaa-0000-4000-8000-00000000000a";
const B = "bbbbbbbb-0000-4000-8000-00000000000b";
const HINT_KEY = "fa-auth-m8:no-session";

function jwt(sub: string, n = 0): string {
  const payload = Buffer.from(JSON.stringify({ sub, n })).toString("base64url");
  return `header.${payload}.sig${n}`;
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

const tokenBody = (token: string) => ({ access_token: token, token_type: "bearer" });
const BYE = { success: true, msg: "Logged out" };

type Sent = { method: string; path: string; bearer: string | null };
type Route = (sent: Sent) => Response | Promise<Response>;

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A fetch double: per-path routes, a request log, and abort honoured unless told not to. */
function installNetwork(routes: Record<string, Route>, { honourAbort = true } = {}) {
  const log: Sent[] = [];
  const fetchMock = vi.fn((input: RequestInfo | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    const headers = new Headers(init.headers);
    const sent: Sent = {
      method: init.method ?? "GET",
      path: url.pathname.replace(/^\/user/, ""),
      bearer: headers.get("Authorization")?.replace(/^Bearer /, "") ?? null
    };
    log.push(sent);
    const route = routes[sent.path];
    const fallback = sent.path === "/login/logout/" ? json(BYE) : json(tokenBody(jwt(A)));
    const answer = Promise.resolve(route ? route(sent) : fallback);
    const signal = init.signal;
    if (!honourAbort || !signal) return answer;
    return new Promise<Response>((resolve, reject) => {
      if (signal.aborted) reject(signal.reason);
      signal.addEventListener("abort", () => reject(signal.reason));
      void answer.then(resolve, reject);
    });
  });
  vi.stubGlobal("fetch", fetchMock);
  return { log, paths: () => log.map((sent) => sent.path) };
}

function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A Web Locks double: one exclusive lock per name, FIFO, like the browser's. */
function fakeLocks() {
  const tails = new Map<string, Promise<unknown>>();
  const names: string[] = [];
  return {
    names,
    locks: {
      request: <T>(name: string, callback: () => Promise<T>): Promise<T> => {
        names.push(name);
        const tail = tails.get(name) ?? Promise.resolve();
        const run = tail.then(callback, callback);
        tails.set(name, run.catch(() => undefined));
        return run;
      }
    }
  };
}

class FakeChannel {
  static instances: FakeChannel[] = [];
  static posted: unknown[] = [];
  onmessage: ((event: MessageEvent) => void) | null = null;
  closed = false;
  constructor(readonly name: string) {
    FakeChannel.instances.push(this);
  }
  postMessage(message: unknown) {
    FakeChannel.posted.push(message);
  }
  close() {
    this.closed = true;
  }
}

function useStore() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (k: string, v: string) => store.set(k, v),
    getItem: (k: string) => store.get(k) ?? null,
    removeItem: (k: string) => store.delete(k)
  });
  return store;
}

let changes: IdentityChange["reason"][];

beforeEach(() => {
  resetIdentityCoordinator();
  resetAuthConfig();
  FakeChannel.instances = [];
  FakeChannel.posted = [];
  vi.stubGlobal("BroadcastChannel", FakeChannel);
  vi.stubGlobal("navigator", { locks: fakeLocks().locks });
  vi.spyOn(console, "debug").mockImplementation(() => {});
  changes = [];
  onIdentityChange(({ reason }) => changes.push(reason));
});

afterEach(() => {
  resetIdentityCoordinator();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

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

describe("logout always sends a bearer the service accepts (#50)", () => {
  it("refreshes first when no access token is in memory", async () => {
    const store = useStore();
    const net = installNetwork({ "/login/refresh-token/": () => json(tokenBody(jwt(A))) });
    await expect(logout()).resolves.toEqual(BYE);
    expect(net.log.map((sent) => [sent.path, sent.bearer])).toEqual([
      ["/login/refresh-token/", null],
      ["/login/logout/", jwt(A)]
    ]);
    expect(getToken()).toBeNull();
    expect(store.get(HINT_KEY)).toBe("1");
    expect(changes).toEqual(["logout"]);
    expect(FakeChannel.posted).toHaveLength(1);
  });

  it("refreshes and retries once when the held token has expired", async () => {
    const net = installNetwork({
      "/login/logout/": (sent) => (sent.bearer === jwt(A) ? new Response("", { status: 401 }) : json(BYE)),
      "/login/refresh-token/": () => json(tokenBody(jwt(A, 1)))
    });
    setToken(jwt(A));
    await expect(logout()).resolves.toEqual(BYE);
    expect(net.log.map((sent) => [sent.path, sent.bearer])).toEqual([
      ["/login/logout/", jwt(A)],
      ["/login/refresh-token/", null],
      ["/login/logout/", jwt(A, 1)]
    ]);
    expect(getToken()).toBeNull();
  });

  it("clears the local state and fails loudly when the service has no session either", async () => {
    const store = useStore();
    installNetwork({ "/login/refresh-token/": () => new Response("", { status: 401 }) });
    await expect(logout()).rejects.toBeInstanceOf(UnauthenticatedError);
    expect(getToken()).toBeNull();
    expect(store.get(HINT_KEY)).toBe("1");
    expect(changes).toEqual(["logout"]);
  });

  it("records nothing when the refresh fails for another reason", async () => {
    const store = useStore();
    installNetwork({ "/login/refresh-token/": () => json({ detail: "down" }, 500) });
    await expect(logout()).rejects.toMatchObject({ status: 500 });
    expect(store.has(HINT_KEY)).toBe(false);
    expect(changes).toEqual([]);
  });

  it("keeps the session when the service could not end it", async () => {
    installNetwork({ "/login/logout/": () => json({ detail: "Logout failed" }, 503) });
    setToken(jwt(A));
    await expect(logout()).rejects.toMatchObject({ status: 503 });
    expect(getToken()).toBe(jwt(A));
    expect(changes).toEqual([]);
  });
});

describe("across tabs and windows (N91)", () => {
  it("holds the origin-wide cookie lock for each cookie-changing request", async () => {
    const locks = fakeLocks();
    vi.stubGlobal("navigator", { locks: locks.locks });
    installNetwork({});
    setToken(jwt(A));
    await logout();
    await login("a@example.com", "pw");
    expect(locks.names).toEqual(["fa-auth-m8:cookie", "fa-auth-m8:cookie"]);
    expect(hasCrossContextLock()).toBe(true);
    expect(console.debug).toHaveBeenCalledTimes(1);
  });

  it("broadcasts a random transition id, and nothing else", async () => {
    installNetwork({ "/login/access-token": () => json(tokenBody(jwt(B))) });
    await login("b@example.com", "pw");
    expect(FakeChannel.instances.map((channel) => channel.name)).toEqual(["fa-auth-m8:identity"]);
    expect(FakeChannel.posted).toEqual([{ transition: expect.stringMatching(/^[0-9a-f]{32}$/) }]);
    expect(JSON.stringify(FakeChannel.posted)).not.toContain(B);
  });

  it("drops this context's identity when another context announces a transition", async () => {
    const heldProfile = deferred<Response>();
    installNetwork({ "/profile/get/me/": () => heldProfile.promise });
    setToken(jwt(A));
    const aCall = request({ method: "GET", path: "/profile/get/me/", schema: MessageSchema, auth: true });

    FakeChannel.instances[0].onmessage?.(new MessageEvent("message", { data: { transition: "x" } }));

    await expect(aCall).rejects.toSatisfy(isAbortError);
    expect(getToken()).toBeNull();
    expect(changes).toEqual(["remote"]);
  });

  it("falls back to a storage event without BroadcastChannel", () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    const listeners = new Map<string, (event: unknown) => void>();
    vi.stubGlobal("window", {
      addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener),
      removeEventListener: (type: string) => listeners.delete(type),
      location: { origin: "https://app.test" }
    });
    const store = useStore();
    resetIdentityCoordinator();
    changes = [];
    onIdentityChange(({ reason }) => changes.push(reason));
    setToken(jwt(A));

    announceIdentityChange("logout");
    expect(store.get("fa-auth-m8:identity")).toMatch(/^[0-9a-f]{32}$/);

    listeners.get("storage")?.({ key: "fa-auth-m8:no-session" });
    expect(getToken()).toBe(jwt(A));
    listeners.get("storage")?.({ key: "fa-auth-m8:identity" });
    expect(getToken()).toBeNull();
    expect(changes).toEqual(["logout", "remote"]);

    resetIdentityCoordinator();
    expect(listeners.has("storage")).toBe(false);
  });

  it("orders its own requests when it can neither broadcast nor listen", () => {
    vi.stubGlobal("BroadcastChannel", undefined);
    vi.stubGlobal("localStorage", {
      setItem: () => {
        throw new Error("denied");
      }
    });
    resetIdentityCoordinator();
    listenForRemoteTransitions();
    expect(() => announceIdentityChange("logout")).not.toThrow();
  });
});

describe("coordinator primitives", () => {
  it("decodes the subject without verifying, and refuses anything unreadable", () => {
    expect(tokenSubject(jwt(A))).toBe(A);
    expect(tokenSubject(null)).toBeNull();
    expect(tokenSubject("no-payload")).toBeNull();
    expect(tokenSubject("h.%%%.s")).toBeNull();
    expect(tokenSubject(`h.${Buffer.from(JSON.stringify({ sub: 7 })).toString("base64url")}.s`)).toBeNull();
    expect(tokenSubject(`h.${Buffer.from(JSON.stringify({ sub: "" })).toString("base64url")}.s`)).toBeNull();
  });

  it("notifies scope subscribers only when the identity actually changes", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeIdentityScope(listener);
    expect(identityScope()).toBe("anonymous");
    setToken(jwt(A));
    setToken(jwt(A, 1));
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    setToken(jwt(B));
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("writes a token for the current epoch only", () => {
    const epoch = currentEpoch();
    expect(setTokenAt(epoch, "now")).toBe(true);
    bumpEpoch();
    expect(setTokenAt(epoch, "late")).toBe(false);
    expect(getToken()).toBe("now");
  });

  it("signs out locally only a context that held a token, in the current epoch", () => {
    signOutLocally(currentEpoch());
    expect(changes).toEqual([]);
    setToken(jwt(A));
    signOutLocally(currentEpoch() - 1);
    expect(getToken()).toBe(jwt(A));
    signOutLocally(currentEpoch());
    expect(getToken()).toBeNull();
    expect(changes).toEqual(["signed-out"]);
  });

  it("stops notifying an unsubscribed listener", () => {
    const listener = vi.fn();
    const unsubscribe = onIdentityChange(listener);
    unsubscribe();
    announceIdentityChange("logout", false);
    expect(listener).not.toHaveBeenCalled();
  });

  it("runs the lane FIFO even after a task fails", async () => {
    const order: string[] = [];
    const failing = runInCookieLane(async () => {
      order.push("first");
      throw new Error("first failed");
    });
    const next = runInCookieLane(async () => {
      order.push("second");
      return "ok";
    });
    await expect(failing).rejects.toThrow("first failed");
    await expect(next).resolves.toBe("ok");
    expect(order).toEqual(["first", "second"]);
  });

  it("only treats a DOMException named AbortError as an abort", () => {
    expect(isAbortError(new DOMException("x", "AbortError"))).toBe(true);
    expect(isAbortError(new DOMException("x", "NetworkError"))).toBe(false);
    expect(isAbortError(new Error("AbortError"))).toBe(false);
  });
});
