import { describe, expect, it, vi } from "vitest";
import { readOAuthCallback } from "../src/runtime/oauthCallback.js";

// `U0` (2): fragment first, the deprecated query forms as a fallback, and the
// URL scrubbed before the caller sends anything.
function at(href: string) {
  const replaceState = vi.fn();
  const target = { location: { href } as Location, history: { state: { kept: true }, replaceState } as unknown as History };
  return { target, replaceState };
}

describe("readOAuthCallback", () => {
  it("reads the fragment's code and scrubs it, keeping unrelated query keys", () => {
    const { target, replaceState } = at("https://app.test/auth/callback?lang=fr#auth_code=frag-code");
    expect(readOAuthCallback(target)).toEqual({ code: "frag-code", error: null });
    expect(replaceState).toHaveBeenCalledWith({ kept: true }, "", "/auth/callback?lang=fr");
  });

  it("reads a refusal from the fragment", () => {
    const { target, replaceState } = at("https://app.test/auth/callback#auth_error=google_signin_failed");
    expect(readOAuthCallback(target)).toEqual({ code: null, error: "google_signin_failed" });
    expect(replaceState).toHaveBeenCalledWith({ kept: true }, "", "/auth/callback");
  });

  it("prefers the fragment over the deprecated query forms", () => {
    const { target } = at("https://app.test/cb?code=query-code#auth_code=frag-code");
    expect(readOAuthCallback(target).code).toBe("frag-code");
  });

  it("falls back to ?code=, then ?auth_code=, and to a query refusal", () => {
    expect(readOAuthCallback(at("https://app.test/cb?code=legacy").target)).toEqual({ code: "legacy", error: null });
    const authCode = at("https://app.test/cb?auth_code=legacy2&x=1");
    expect(readOAuthCallback(authCode.target)).toEqual({ code: "legacy2", error: null });
    expect(authCode.replaceState).toHaveBeenCalledWith({ kept: true }, "", "/cb?x=1");
    expect(readOAuthCallback(at("https://app.test/cb?auth_error=denied").target)).toEqual({ code: null, error: "denied" });
  });

  it("treats empty values as missing", () => {
    expect(readOAuthCallback(at("https://app.test/cb#auth_code=&auth_error=").target)).toEqual({ code: null, error: null });
  });

  it("leaves a URL that carries no callback untouched", () => {
    const { target, replaceState } = at("https://app.test/cb?lang=fr");
    expect(readOAuthCallback(target)).toEqual({ code: null, error: null });
    expect(replaceState).not.toHaveBeenCalled();
  });
});
