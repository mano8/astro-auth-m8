import { useEffect, useState } from "react";
import { exchangeGoogleCode, takePkceVerifier } from "../../api/oauth.js";
import { AuthErrorBoundary } from "../AuthErrorBoundary.js";
import { readOAuthCallback } from "../../oauthCallback.js";

type CallbackState = {
  message: string;
  role: "alert" | "status";
};

const REFUSED = "Sign in was refused. Try again, or use another sign-in method.";

export function CallbackView() {
  const [state, setState] = useState<CallbackState>({ message: "Completing sign in", role: "status" });

  useEffect(() => {
    // First statement: the code leaves the address bar (and so history and
    // `Referer`) before any request or render (`U0` (2)).
    const callback = readOAuthCallback(window);
    if (callback.error) {
      setState({ message: REFUSED, role: "alert" });
      return;
    }
    const verifier = takePkceVerifier();
    if (!callback.code || !verifier) {
      setState({ message: "OAuth callback is missing required state.", role: "alert" });
      return;
    }
    exchangeGoogleCode({ code: callback.code, code_verifier: verifier })
      .then(() => {
        window.location.assign("../user/account");
      })
      .catch(() => setState({ message: "Unable to complete OAuth sign in.", role: "alert" }));
  }, []);

  // Wrapped here rather than at the route, because this view *is* the island
  // root `callback.astro` mounts (`A-C3`). A headless consumer that renders it
  // directly gets the same protection.
  return (
    <AuthErrorBoundary>
    <section className="not-content fa-auth-panel mx-auto flex w-full max-w-md flex-col gap-4 rounded-2xl border border-border/70 bg-card/95 p-6 text-card-foreground shadow-sm backdrop-blur supports-[backdrop-filter]:bg-card/90">
      <p className={state.role === "alert" ? "text-sm text-destructive" : "text-sm text-muted-foreground"} role={state.role}>
        {state.message}
      </p>
    </section>
    </AuthErrorBoundary>
  );
}
