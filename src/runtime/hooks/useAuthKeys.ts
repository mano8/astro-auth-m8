import { useMemo, useSyncExternalStore } from "react";
import { authKeysFor, type AuthKeys } from "../queryKeys.js";
import { identityScope, subscribeIdentityScope } from "../tokenStore.js";

const serverScope = () => "anonymous";

/**
 * The query keys of the identity this context holds now. A component
 * re-renders with new keys when the identity changes, so it never reads the
 * previous identity's cache entries.
 */
export function useAuthKeys(): AuthKeys {
  const scope = useSyncExternalStore(subscribeIdentityScope, identityScope, serverScope);
  return useMemo(() => authKeysFor(scope), [scope]);
}
