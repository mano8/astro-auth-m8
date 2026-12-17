import { describe, expect, it, vi } from "vitest";
import { login, logout } from "../src/runtime/api/auth.js";
import { request } from "../src/runtime/client.js";
import { UnauthenticatedError } from "../src/runtime/errors.js";
import { MessageSchema } from "../src/runtime/schemas.js";
import { announceIdentityChange, bumpEpoch, currentEpoch, getToken, hasCrossContextLock, identityScope, isAbortError, listenForRemoteTransitions, onIdentityChange, resetIdentityCoordinator, runInCookieLane, setToken, setTokenAt, signOutLocally, subscribeIdentityScope, tokenSubject } from "../src/runtime/tokenStore.js";
import { A, B, HINT_KEY, jwt, json, tokenBody, BYE, deferred, installNetwork, fakeLocks, FakeChannel, useStore, changes, useIdentityHarness } from "./support/identityHarness.js";

// #50's logout bearer, the cross-context lock and identity channel (`N91`),
// and the coordinator's primitives.
useIdentityHarness();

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
    changes.length = 0;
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
