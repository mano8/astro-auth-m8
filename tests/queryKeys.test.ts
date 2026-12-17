import { describe, expect, it } from "vitest";
import { authKeys, authKeysFor } from "../src/runtime/queryKeys.js";

describe("authKeys", () => {
  const keys = authKeysFor("user-a");

  it("keeps one root that matches every identity's keys", () => {
    expect(authKeys.all()).toEqual(["auth"]);
    for (const key of [keys.all(), keys.profile(), authKeysFor("anonymous").sessions()]) {
      expect(key.slice(0, 1)).toEqual(authKeys.all());
    }
  });

  it("puts the identity right after the root (U0 (3))", () => {
    expect(keys.all()).toEqual(["auth", "user-a"]);
    expect(keys.profile()).toEqual(["auth", "user-a", "profile"]);
    expect(keys.sessions()).toEqual(["auth", "user-a", "sessions"]);
    expect(keys.apiKeys()).toEqual(["auth", "user-a", "apiKeys"]);
    expect(authKeysFor("user-b").sessions()).not.toEqual(keys.sessions());
  });

  it("builds dashboard keys for each kind", () => {
    expect(keys.dashboard()).toEqual(["auth", "user-a", "dashboard", "me"]);
    expect(keys.dashboard("global")).toEqual(["auth", "user-a", "dashboard", "global"]);
  });

  it("builds stable list and detail keys", () => {
    const params = { page: 2, q: "ada", active: true };

    expect(keys.users()).toEqual(["auth", "user-a", "users", {}]);
    expect(keys.users(params)).toEqual(["auth", "user-a", "users", params]);
    expect(keys.users({ ...params })).toEqual(["auth", "user-a", "users", params]);
    expect(keys.user("user-1")).toEqual(["auth", "user-a", "users", "user-1"]);
  });

  it("builds admin API-key and audit-log keys", () => {
    expect(keys.adminApiKeys("user-1")).toEqual(["auth", "user-a", "adminApiKeys", "user-1"]);
    const params = { skip: 0, limit: 100 };
    expect(keys.auditLog()).toEqual(["auth", "user-a", "auditLog", {}]);
    expect(keys.auditLog(params)).toEqual(["auth", "user-a", "auditLog", params]);
  });
});
