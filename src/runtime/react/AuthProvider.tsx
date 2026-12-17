import { useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { configureAuth, type AuthRuntimeConfig } from "../config.js";
import { login as apiLogin, logout as apiLogout, refreshToken } from "../api/auth.js";
import { getProfile } from "../api/profile.js";
import { AUTH_REVOCATION_EVENT, type AuthRevocationDetail } from "../authEvents.js";
import { ApiError } from "../errors.js";
import { authKeys, authKeysFor } from "../queryKeys.js";
import type { UserPublic } from "../schemas.js";
import { isSessionKnownAbsent, markSessionAbsent, markSessionPresent } from "../sessionHint.js";
import { currentEpoch, identityAbortError, identityScope, isAbortError, isCurrentEpoch, onIdentityChange, type IdentityChange } from "../tokenStore.js";
import { AuthQueryProvider } from "./AuthQueryProvider.js";

export type AuthContextValue = {
  user: UserPublic | null;
  loading: boolean;
  error: unknown;
  login: (username: string, password: string) => Promise<UserPublic>;
  logout: () => Promise<void>;
  reload: () => Promise<UserPublic | null>;
};

const AuthContext = createContext<AuthContextValue | null>(null);
const AUTH_SESSION_EVENT = "fa-auth-m8:session";
const BOOTSTRAP_FAILURE_COOLDOWN_MS = 30_000;

// `epoch` is the identity epoch the profile belongs to: a provider ignores an
// event of an older one (`U0` (4)).
type AuthSessionEvent = CustomEvent<{ user: UserPublic | null; epoch: number }>;
type AuthRevocationEvent = CustomEvent<AuthRevocationDetail>;

let bootstrapSessionPromise: Promise<UserPublic | null> | null = null;
let bootstrapFailureUntil = 0;

function emitAuthSession(user: UserPublic | null, epoch: number) {
  /* v8 ignore next -- SSR guard: only reachable if this module runs outside a browser, which the jsdom test environment cannot simulate without corrupting the DOM globals it also depends on (see client.ts's analogous guard, tested via a separate non-jsdom file instead) */
  if (typeof window === "undefined") return;
  window.dispatchEvent(new CustomEvent(AUTH_SESSION_EVENT, { detail: { user, epoch } }));
}

/** Reject with an abort when the identity moved past `epoch` while `value` was loading. */
function currentOrAbort<T>(epoch: number, value: T): T {
  if (!isCurrentEpoch(epoch)) throw identityAbortError();
  return value;
}

function bootstrapSession(): Promise<UserPublic | null> {
  const now = Date.now();
  if (bootstrapFailureUntil > now) return Promise.resolve(null);
  // A prior bootstrap already confirmed this browser has no session: skip
  // the refresh call outright rather than making another one fa-auth-m8 has
  // no cookie to answer. See sessionHint.ts for why this is a negative-only
  // hint and not a read of the actual (HttpOnly) cookie.
  if (isSessionKnownAbsent()) return Promise.resolve(null);

  if (!bootstrapSessionPromise) {
    // `refreshToken()` is the runtime's one refresh single-flight, shared with
    // the client's own 401-triggered refresh and the browser adapter, so a
    // page mounting this bootstrap beside them issues one rotation, not two.
    const epoch = currentEpoch();
    bootstrapSessionPromise = refreshToken()
      .then(() => getProfile())
      .then((profile) => currentOrAbort(epoch, profile))
      .then((profile) => {
        bootstrapFailureUntil = 0;
        markSessionPresent();
        emitAuthSession(profile, epoch);
        return profile;
      })
      .catch((err) => {
        // A transition superseded this bootstrap; the transition itself
        // tells every provider what to show.
        if (isAbortError(err)) throw err;
        bootstrapFailureUntil = Date.now() + BOOTSTRAP_FAILURE_COOLDOWN_MS;
        // Only a 401 proves there is no session. A 500, a timeout or an
        // offline load says nothing about the cookie, and the hint has no
        // expiry - recording "no session" from one of those would make every
        // later load skip the refresh and leave a validly signed-in user
        // looking signed out until they logged in by hand. Those keep only
        // the short `bootstrapFailureUntil` cooldown above, which lapses and
        // retries on its own, exactly as before this hint existed.
        if (err instanceof ApiError && err.status === 401) markSessionAbsent();
        throw err;
      })
      .finally(() => {
        bootstrapSessionPromise = null;
      });
  }

  return bootstrapSessionPromise;
}

export function AuthProvider({ children, config, bootstrap = true }: { children: ReactNode; config?: Partial<AuthRuntimeConfig>; bootstrap?: boolean }) {
  if (config) configureAuth(config);

  return (
    <AuthQueryProvider>
      <AuthProviderInner bootstrap={bootstrap}>{children}</AuthProviderInner>
    </AuthQueryProvider>
  );
}

function AuthProviderInner({ children, bootstrap }: { children: ReactNode; bootstrap: boolean }) {
  const queryClient = useQueryClient();
  const [user, setUser] = useState<UserPublic | null>(null);
  const [loading, setLoading] = useState(bootstrap);
  const [error, setError] = useState<unknown>(null);

  // The identity lookup a screen's own `useProfile()` runs is a separate
  // react-query cache entry from this state; without seeding it here, a
  // screen mounting both ends up making two `me` requests for the one
  // answer this provider already has. Every place that learns the true
  // profile - bootstrap, login, reload, the cross-provider session event,
  // revocation - routes through this so `useProfile()` reads it as already
  // fresh instead of refetching. The entry is the held identity's own (`U0`
  // (3)), the same key `useProfile()` reads.
  const applyUser = useCallback(
    (profile: UserPublic | null) => {
      setUser(profile);
      queryClient.setQueryData(authKeysFor(identityScope()).profile(), profile);
    },
    [queryClient]
  );

  // One profile read per identity: `reload()`, `login()` and an identity
  // change share an in-flight fetch of the identity's profile entry.
  const fetchProfile = useCallback(
    () => queryClient.fetchQuery({ queryKey: authKeysFor(identityScope()).profile(), queryFn: getProfile }),
    [queryClient]
  );

  const reload = useCallback(async () => {
    const epoch = currentEpoch();
    try {
      const profile = currentOrAbort(epoch, await fetchProfile());
      applyUser(profile);
      setError(null);
      return profile;
    } catch (err) {
      if (isAbortError(err)) return null;
      applyUser(null);
      setError(err);
      return null;
    }
  }, [applyUser, fetchProfile]);

  useEffect(() => {
    const onSession = (event: Event) => {
      const detail = (event as AuthSessionEvent).detail;
      if (!detail || !isCurrentEpoch(detail.epoch)) return;
      applyUser(detail.user ?? null);
      setError(null);
      setLoading(false);
    };

    window.addEventListener(AUTH_SESSION_EVENT, onSession);
    return () => {
      window.removeEventListener(AUTH_SESSION_EVENT, onSession);
    };
  }, [applyUser]);

  // `U0` (3)/(4): on every identity transition, nothing of the previous
  // identity survives in this provider or its query cache. In-flight auth
  // queries are cancelled and every auth entry is removed before the new
  // identity's state is shown.
  useEffect(() => {
    const onChange = ({ reason }: IdentityChange) => {
      void queryClient.cancelQueries({ queryKey: authKeys.all() });
      queryClient.removeQueries({ queryKey: authKeys.all() });
      setError(null);
      if (reason === "logout" || reason === "signed-out") {
        setUser(null);
        setLoading(false);
        return;
      }
      setUser(null);
      setLoading(true);
      // A login or a refresh that returned another subject holds the new
      // token: read its profile. Another context's transition dropped this
      // context's token: resolve the identity again through the bootstrap's
      // coordinated refresh (the new user, or signed out).
      const resolve = reason === "remote" ? bootstrapSession().catch(() => null) : reload();
      void resolve.then((profile) => {
        if (reason === "remote" && profile) applyUser(profile);
        setLoading(false);
      });
    };
    return onIdentityChange(onChange);
  }, [applyUser, queryClient, reload]);

  useEffect(() => {
    if (!bootstrap) return;
    let cancelled = false;
    setLoading(true);
    bootstrapSession()
      .then((profile) => {
        if (!cancelled) {
          applyUser(profile);
          setError(null);
        }
      })
      .catch((err) => {
        if (!cancelled && !isAbortError(err)) {
          applyUser(null);
          setError(err);
        }
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [bootstrap, applyUser]);

  // AA-11: `revocation_enqueued: true` means the backend has already revoked the
  // target principal's sessions and is propagating an authorization-generation
  // bump. When that principal is the signed-in one, the claims held here are
  // stale the moment the response lands, so re-read the profile now instead of
  // waiting for whichever later call would incidentally refresh it. `loading`
  // is raised for the duration so `RequireRole`/`RequireAuth` fall back rather
  // than keep rendering privileged UI from the superseded claims.
  useEffect(() => {
    const currentUserId = user?.id;
    if (!currentUserId) return;

    const onRevocation = (event: Event) => {
      if ((event as AuthRevocationEvent).detail?.userId !== currentUserId) return;
      setLoading(true);
      void reload().finally(() => setLoading(false));
    };

    window.addEventListener(AUTH_REVOCATION_EVENT, onRevocation);
    return () => {
      window.removeEventListener(AUTH_REVOCATION_EVENT, onRevocation);
    };
  }, [reload, user?.id]);

  const login = useCallback(async (username: string, password: string) => {
    // `apiLogin` / `apiLogout` own the session hint and the identity
    // transition (see session.ts), so neither is repeated here.
    await apiLogin(username, password);
    const epoch = currentEpoch();
    const profile = currentOrAbort(epoch, await fetchProfile());
    bootstrapFailureUntil = 0;
    applyUser(profile);
    setError(null);
    setLoading(false);
    emitAuthSession(profile, epoch);
    return profile;
  }, [applyUser, fetchProfile]);

  const logout = useCallback(async () => {
    // The transition clears every provider of this window (and, through the
    // identity channel, of the other tabs).
    await apiLogout();
  }, []);

  const value = useMemo<AuthContextValue>(() => ({ user, loading, error, login, logout, reload }), [user, loading, error, login, logout, reload]);
  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error("useAuth must be used inside AuthProvider");
  return context;
}
