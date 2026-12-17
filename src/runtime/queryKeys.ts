const authKeyRoot = ["auth"] as const;

/**
 * Query keys of one identity (`U0` (3)). Every key of an identity's data
 * carries `scope`, the user id (`identityScope()`), so a late answer for user
 * A is stored under A's key and never read by a screen of user B. The scope
 * comes right after the `"auth"` root: `authKeys.all()` still matches every
 * identity's keys, which is what the provider removes on a transition.
 */
export function authKeysFor(scope: string) {
  const root = [...authKeyRoot, scope] as const;
  return {
    all: () => root,
    profile: () => [...root, "profile"] as const,
    dashboard: (kind: "me" | "global" = "me") => [...root, "dashboard", kind] as const,
    users: (params?: Record<string, unknown>) => [...root, "users", params ?? {}] as const,
    user: (id: string) => [...root, "users", id] as const,
    sessions: () => [...root, "sessions"] as const,
    apiKeys: () => [...root, "apiKeys"] as const,
    adminApiKeys: (userId: string) => [...root, "adminApiKeys", userId] as const,
    auditLog: (params?: Record<string, unknown>) => [...root, "auditLog", params ?? {}] as const
  } as const;
}

export type AuthKeys = ReturnType<typeof authKeysFor>;

export const authKeys = {
  /** Every auth query of every identity. */
  all: () => authKeyRoot
} as const;
