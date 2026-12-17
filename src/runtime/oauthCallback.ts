/**
 * Read an OAuth callback's result from the URL, then scrub it (`U0` (2)).
 *
 * `fa-auth-m8` redirects to `<redirect_target>#auth_code=<code>` on success
 * and `#auth_error=<reason>` on a refusal: every recorded version uses the
 * fragment. The query forms (`?code=`, `?auth_code=`) are a **deprecated**
 * fallback for custom proxies and hosts, kept until a release that announces
 * their removal.
 *
 * Whichever form is present, the fragment and those query keys are removed
 * with `history.replaceState` before the caller sends any request, so the
 * one-time code is in neither history nor a later `Referer`. The code is
 * single-use and PKCE-bound, so this is defence in depth.
 */

export type OAuthCallbackResult = {
  code: string | null;
  /** The refusal reason the service sent; shown to the user as one generic message. */
  error: string | null;
};

const CALLBACK_QUERY_KEYS = ["code", "auth_code", "auth_error"] as const;

type CallbackWindow = Pick<Window, "location" | "history">;

export function readOAuthCallback(target: CallbackWindow): OAuthCallbackResult {
  const url = new URL(target.location.href);
  const fragment = new URLSearchParams(url.hash.replace(/^#/, ""));
  const code = fragment.get("auth_code") ?? url.searchParams.get("code") ?? url.searchParams.get("auth_code");
  const error = fragment.get("auth_error") ?? url.searchParams.get("auth_error");

  const carriesCallback = url.hash !== "" || CALLBACK_QUERY_KEYS.some((key) => url.searchParams.has(key));
  if (carriesCallback) {
    url.hash = "";
    for (const key of CALLBACK_QUERY_KEYS) url.searchParams.delete(key);
    target.history.replaceState(target.history.state, "", `${url.pathname}${url.search}`);
  }

  return { code: code || null, error: error || null };
}
