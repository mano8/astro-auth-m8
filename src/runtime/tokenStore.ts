/**
 * The runtime's identity coordinator (`U0` (4)).
 *
 * The access token, the refresh cookie, the session hint and every provider's
 * profile used to be written by unordered async paths, so a refresh started
 * for user A could land after A's logout and B's login and put A's token (and
 * A's `Set-Cookie`) back. This module orders them:
 *
 * - an **identity epoch**, bumped by every identity transition (login, OAuth
 *   exchange, logout, a forced sign-out, another context's transition). A
 *   write carries the epoch read when its request started and is dropped once
 *   the epoch has moved; a request of an older epoch is aborted;
 * - one FIFO **cookie lane** for every request that changes the refresh
 *   cookie (refresh, password login, OAuth exchange, logout), held across
 *   tabs and windows with the Web Locks API when the browser has it, so no
 *   `Set-Cookie` can arrive after a later transition's;
 * - one **refresh single-flight** per epoch, shared by the client's `401`
 *   retry, `refreshToken()`, the provider bootstrap and the browser adapter;
 * - a `BroadcastChannel` (or a `storage` event) that tells the other contexts
 *   of this origin that a transition happened. The message is a random id
 *   only: no token, no user id.
 *
 * Nothing here is a public export: `./client` re-exports only `getToken`,
 * `setToken` and `clearToken`, whose behaviour is unchanged.
 */

export type IdentityChangeReason =
  /** A password login or an OAuth exchange in this context. */
  | "login"
  /** `logout()` in this context. */
  | "logout"
  /** The service refused this context's credentials (a `401` that a refresh could not cure). */
  | "signed-out"
  /** A refresh returned another subject: another context signed in as someone else. */
  | "subject"
  /** Another context of this origin announced a transition. */
  | "remote";

export type IdentityChange = { epoch: number; reason: IdentityChangeReason };

type IdentityListener = (change: IdentityChange) => void;

const COOKIE_LOCK = "fa-auth-m8:cookie";
const IDENTITY_CHANNEL = "fa-auth-m8:identity";
const IDENTITY_STORAGE_KEY = "fa-auth-m8:identity";
const ANONYMOUS_SCOPE = "anonymous";

let accessToken: string | null = null;
let epoch = 0;
const inflight = new Set<AbortController>();
const identityListeners = new Set<IdentityListener>();
const scopeListeners = new Set<() => void>();
let refreshSlot: { epoch: number; promise: Promise<unknown> } | null = null;
let laneTail: Promise<unknown> = Promise.resolve();
let channel: BroadcastChannel | null = null;
let receiving = false;
let modeLogged = false;

// --- token ------------------------------------------------------------------

export function getToken(): string | null {
  return accessToken;
}

function writeToken(token: string | null): void {
  const before = identityScope();
  accessToken = token;
  if (token) listenForRemoteTransitions();
  if (identityScope() !== before) for (const listener of scopeListeners) listener();
}

/** Set the access token unconditionally (the host's own writes; unchanged since 1.x). */
export function setToken(token: string | null): void {
  writeToken(token);
}

export function clearToken(): void {
  writeToken(null);
}

/** Set the token only while `at` is still the current epoch. */
export function setTokenAt(at: number, token: string | null): boolean {
  if (at !== epoch) return false;
  writeToken(token);
  return true;
}

/**
 * The `sub` claim of an access token, decoded **without** verification. It is
 * used for UI consistency only (which identity this context shows); the
 * service stays the authority on every request.
 */
export function tokenSubject(token: string | null): string | null {
  const payload = token?.split(".")[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    const sub = (JSON.parse(json) as { sub?: unknown }).sub;
    return typeof sub === "string" && sub ? sub : null;
  } catch {
    return null;
  }
}

/**
 * The identity this context's cached data belongs to: the held token's
 * subject (the user id), or `"anonymous"`. Query keys of private data carry it
 * (`U0` (3)), so a late answer for A is stored under A and never read as B's.
 */
export function identityScope(): string {
  return tokenSubject(accessToken) ?? ANONYMOUS_SCOPE;
}

/** Subscribe to `identityScope()` changes (for `useSyncExternalStore`). */
export function subscribeIdentityScope(listener: () => void): () => void {
  scopeListeners.add(listener);
  return () => {
    scopeListeners.delete(listener);
  };
}

// --- epoch ------------------------------------------------------------------

export function currentEpoch(): number {
  return epoch;
}

export function isCurrentEpoch(at: number): boolean {
  return at === epoch;
}

/** The rejection a request of a superseded identity ends with. TanStack Query and hosts already ignore it. */
export function identityAbortError(): DOMException {
  return new DOMException("The identity changed while this request was in flight.", "AbortError");
}

export function isAbortError(error: unknown): boolean {
  return error instanceof DOMException && error.name === "AbortError";
}

/** Start a new identity epoch: every request of the old one is aborted. */
export function bumpEpoch(): number {
  epoch += 1;
  const aborting = [...inflight];
  inflight.clear();
  for (const controller of aborting) controller.abort(identityAbortError());
  return epoch;
}

/**
 * Register a request of the current epoch. Its signal aborts when the epoch
 * moves. Cookie-lane requests never use this: they must run to their
 * response, so that their `Set-Cookie` lands before the next transition's.
 */
export function trackRequest(): { epoch: number; signal: AbortSignal; release: () => void } {
  const controller = new AbortController();
  inflight.add(controller);
  return {
    epoch,
    signal: controller.signal,
    release: () => {
      inflight.delete(controller);
    }
  };
}

// --- identity changes -------------------------------------------------------

/** Subscribe to identity transitions (the provider clears its query cache on each). */
export function onIdentityChange(listener: IdentityListener): () => void {
  listenForRemoteTransitions();
  identityListeners.add(listener);
  return () => {
    identityListeners.delete(listener);
  };
}

function notify(reason: IdentityChangeReason): void {
  const change = { epoch, reason };
  for (const listener of [...identityListeners]) listener(change);
}

/**
 * Tell this context's listeners that the identity changed and, when this
 * context changed the shared cookie (`broadcast`), the other contexts of this
 * origin too.
 */
export function announceIdentityChange(reason: IdentityChangeReason, broadcast = true): void {
  notify(reason);
  if (broadcast) broadcastTransition();
}

/**
 * Sign this context out locally after the service refused its credentials.
 * Only a context that held a token changes identity: an anonymous page whose
 * request got a `401` was already signed out. Not broadcast: this context did
 * not change the cookie, and a refusal seen here says nothing certain about
 * the other contexts, which learn it from their own next request.
 */
export function signOutLocally(at: number): void {
  if (at !== epoch || accessToken === null) return;
  bumpEpoch();
  writeToken(null);
  announceIdentityChange("signed-out", false);
}

function randomTransitionId(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

function broadcastTransition(): void {
  listenForRemoteTransitions();
  const id = randomTransitionId();
  if (channel) {
    channel.postMessage({ transition: id });
    return;
  }
  try {
    globalThis.localStorage?.setItem(IDENTITY_STORAGE_KEY, id);
  } catch {
    // No channel and no storage: this context still ordered its own requests.
  }
}

function onRemoteTransition(): void {
  bumpEpoch();
  writeToken(null);
  notify("remote");
}

function onStorage(event: StorageEvent): void {
  if (event.key === IDENTITY_STORAGE_KEY) onRemoteTransition();
}

/**
 * Start receiving the other contexts' transitions. Lazy, so that importing the
 * runtime has no side effect: a context listens once it holds a token or a
 * listener subscribes.
 */
export function listenForRemoteTransitions(): void {
  if (receiving) return;
  receiving = true;
  if (typeof BroadcastChannel === "function") {
    channel = new BroadcastChannel(IDENTITY_CHANNEL);
    channel.onmessage = onRemoteTransition;
    // Node's channel keeps its process alive; a browser's has no `unref`.
    (channel as BroadcastChannel & { unref?: () => void }).unref?.();
    return;
  }
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("storage", onStorage);
  }
}

// --- cookie lane ------------------------------------------------------------

type WebLocks = { request: <T>(name: string, callback: () => Promise<T>) => Promise<T> };

function webLocks(): WebLocks | null {
  const locks = (globalThis.navigator as (Navigator & { locks?: WebLocks }) | undefined)?.locks;
  return locks && typeof locks.request === "function" ? locks : null;
}

/**
 * Whether cookie-changing requests are serialized across tabs and windows.
 * Without Web Locks the runtime falls back to failing signed-out: a refresh
 * that returns another subject is never adopted (`N99`).
 */
export function hasCrossContextLock(): boolean {
  const available = webLocks() !== null;
  if (!modeLogged) {
    modeLogged = true;
    console.debug(
      `[@mano8/astro-auth-m8] identity transitions: ${available ? "cross-context lock (Web Locks)" : "per-context lane, fail-to-signed-out fallback"}`
    );
  }
  return available;
}

/**
 * Run `task` in the cookie lane: after every earlier cookie-changing request
 * of this context has settled, and, with Web Locks, while holding the
 * origin-wide cookie lock until its response has arrived.
 */
export function runInCookieLane<T>(task: () => Promise<T>): Promise<T> {
  const run = (): Promise<T> => {
    const locks = hasCrossContextLock() ? webLocks() : null;
    return locks ? locks.request(COOKIE_LOCK, task) : task();
  };
  const result = laneTail.then(run, run);
  laneTail = result.catch(() => undefined);
  return result;
}

// --- refresh single-flight --------------------------------------------------

/**
 * Share one refresh between every caller of the same epoch. A caller of a
 * newer epoch never joins an older epoch's refresh, whose result is dropped.
 */
export function runRefresh<T>(refresher: () => Promise<T>): Promise<T> {
  if (refreshSlot && refreshSlot.epoch === epoch) return refreshSlot.promise as Promise<T>;
  const slot: { epoch: number; promise: Promise<unknown> } = { epoch, promise: Promise.resolve() };
  slot.promise = refresher().finally(() => {
    if (refreshSlot === slot) refreshSlot = null;
  });
  refreshSlot = slot;
  return slot.promise as Promise<T>;
}

/** Test seam: forget every coordinator state. Not exported from any package subpath. */
export function resetIdentityCoordinator(): void {
  accessToken = null;
  epoch = 0;
  inflight.clear();
  identityListeners.clear();
  scopeListeners.clear();
  refreshSlot = null;
  laneTail = Promise.resolve();
  channel?.close();
  channel = null;
  if (receiving && typeof window !== "undefined" && typeof window.removeEventListener === "function") {
    window.removeEventListener("storage", onStorage);
  }
  receiving = false;
  modeLogged = false;
}
