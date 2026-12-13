import { useCallback, useState } from "react";
import { createPkcePair, getOAuthLoginUrl, savePkceVerifier } from "../api/oauth.js";

/**
 * Start a sign-in with any OAuth provider the backend enables
 * (fa-auth-m8 >= 2.5.0). `useGoogleLogin` is the Google-only form.
 */
export function useOAuthLogin(provider: string, redirectUri: string) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<unknown>(null);

  const start = useCallback(async () => {
    setLoading(true);
    try {
      const { verifier, challenge } = await createPkcePair();
      savePkceVerifier(verifier);
      const { url } = await getOAuthLoginUrl(provider, { redirect_target: redirectUri, code_challenge: challenge });
      window.location.assign(url);
    } catch (err) {
      setError(err);
      throw err;
    } finally {
      setLoading(false);
    }
  }, [provider, redirectUri]);

  return { start, loading, error };
}
