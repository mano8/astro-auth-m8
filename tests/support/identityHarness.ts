import { afterEach, beforeEach, vi } from "vitest";
import { resetAuthConfig } from "../../src/runtime/config.js";
import { onIdentityChange, resetIdentityCoordinator, type IdentityChange } from "../../src/runtime/tokenStore.js";

// Shared doubles for the identity-coordinator suites (`U0` (4), #50): a fetch
// double that can hold any response, a Web Locks double, a BroadcastChannel
// double and a Web Storage double. jsdom cannot share a cookie jar between
// contexts; `V2` (a) runs the real-browser matrix.

export const A = "aaaaaaaa-0000-4000-8000-00000000000a";
export const B = "bbbbbbbb-0000-4000-8000-00000000000b";
export const HINT_KEY = "fa-auth-m8:no-session";

export function jwt(sub: string, n = 0): string {
  const payload = Buffer.from(JSON.stringify({ sub, n })).toString("base64url");
  return `header.${payload}.sig${n}`;
}

export function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

export const tokenBody = (token: string) => ({ access_token: token, token_type: "bearer" });
export const BYE = { success: true, msg: "Logged out" };

export type Sent = { method: string; path: string; bearer: string | null };
export type Route = (sent: Sent) => Response | Promise<Response>;

export function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** A fetch double: per-path routes, a request log, and abort honoured unless told not to. */
export function installNetwork(routes: Record<string, Route>, { honourAbort = true } = {}) {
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

export function settle() {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

/** A Web Locks double: one exclusive lock per name, FIFO, like the browser's. */
export function fakeLocks() {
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

export class FakeChannel {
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

export function useStore() {
  const store = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    setItem: (k: string, v: string) => store.set(k, v),
    getItem: (k: string) => store.get(k) ?? null,
    removeItem: (k: string) => store.delete(k)
  });
  return store;
}

/** Every identity change this context announced, in order. */
export const changes: IdentityChange["reason"][] = [];

/** Fresh coordinator, doubles and change log around every test of the calling file. */
export function useIdentityHarness(): void {
  beforeEach(() => {
    resetIdentityCoordinator();
    resetAuthConfig();
    FakeChannel.instances = [];
    FakeChannel.posted = [];
    vi.stubGlobal("BroadcastChannel", FakeChannel);
    vi.stubGlobal("navigator", { locks: fakeLocks().locks });
    vi.spyOn(console, "debug").mockImplementation(() => {});
    changes.length = 0;
    onIdentityChange(({ reason }) => changes.push(reason));
  });

  afterEach(() => {
    resetIdentityCoordinator();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });
}
