import { describe, expect, it } from "vitest";
import { z } from "zod";
import { ApiKeyAdminPublicSchema, ApiKeyCreatedSchema, ApiKeyCreateSchema, ApiKeyPublicSchema, ApiKeysAdminPublicSchema, ClientSessionPublicSchema, PrivilegedActionAuditPublicSchema, PrivilegedActionAuditsPublicSchema, PurgeRequestSchema, PurgeResponseSchema, RetentionWindowSchema, UserAuthorizationUpdateSchema, UserCreateSchema, UserUpdateMeSchema, UserUpdateSchema, GoogleExchangeResponseSchema, emptyStringAsNull, AuthProviderTypeSchema, OAuthExchangeResponseSchema, ServiceMetaSchema, UserPublicSchema, enabledOAuthProviders } from "../src/runtime/schemas.js";

describe("contract schemas", () => {
  it("keeps secret session fields out of the public session schema", () => {
    const result = ClientSessionPublicSchema.safeParse({
      id: "4a9f083a-b23b-4823-9aa2-0d01875c4216",
      provider: "password",
      jwt_jti: "jwt-id-value",
      jwt_expires_at: "2026-06-15T00:00:00Z",
      refresh_expires_at: "2026-06-16T00:00:00Z",
      revoked: false,
      external_token_expires_at: null,
      refresh_token_hash: "secret",
      external_access_token: "secret",
      external_refresh_token: "secret"
    });

    expect(result.success).toBe(false);
  });

  it("defaults API key ttl and access_mode to the backend defaults", () => {
    const parsed = ApiKeyCreateSchema.parse({});
    expect(parsed.ttl_hours).toBe(24);
    expect(parsed.access_mode).toBe("read_only");
  });

  it("accepts an explicit read_write access_mode and audiences on create, rejects an unknown mode", () => {
    expect(ApiKeyCreateSchema.safeParse({ access_mode: "read_write", audiences: ["media-service-m8"] }).success).toBe(true);
    expect(ApiKeyCreateSchema.safeParse({ access_mode: "admin" }).success).toBe(false);
  });

  it("parses fa-auth-m8@2.0.0 ApiKeyPublic/ApiKeyCreated fixtures with access_mode + audiences", () => {
    const publicFixture = {
      id: "4a9f083a-b23b-4823-9aa2-0d01875c4216",
      name: "ci-deploy",
      expires_at: null,
      revoked: false,
      last_used_at: null,
      created_at: "2026-06-15T00:00:00Z",
      updated_at: "2026-06-15T00:00:00Z",
      access_mode: "read_write",
      audiences: ["media-service-m8"]
    };

    expect(ApiKeyPublicSchema.safeParse(publicFixture).success).toBe(true);
    expect(ApiKeyCreatedSchema.safeParse({ ...publicFixture, plaintext: "secret" }).success).toBe(true);
    expect(ApiKeyPublicSchema.safeParse({ ...publicFixture, access_mode: "admin" }).success).toBe(false);
  });

  it("rejects is_superuser in create schema", () => {
    expect(UserCreateSchema.safeParse({ provider: "password", email: "a@example.com", password: "password123", is_superuser: true }).success).toBe(false);
    expect(UserCreateSchema.safeParse({ provider: "password", email: "a@example.com", password: "password123", is_superuser: false }).success).toBe(false);
  });

  it("enforces password-provider create rules", () => {
    expect(UserCreateSchema.safeParse({ provider: "password", email: "a@example.com" }).success).toBe(false);
    expect(UserCreateSchema.safeParse({ provider: "password", email: "a@example.com", password: "password123" }).success).toBe(true);
    expect(UserCreateSchema.safeParse({ email: "a@example.com", password: "password123", oauth_user_id: "oauth" }).success).toBe(false);
  });

  it("enforces google-provider create rules", () => {
    expect(UserCreateSchema.safeParse({ provider: "google", email: "a@example.com", oauth_user_id: "google-1" }).success).toBe(true);
    expect(UserCreateSchema.safeParse({ provider: "google", email: "a@example.com", password: "password123", oauth_user_id: "google-1" }).success).toBe(false);
    expect(UserCreateSchema.safeParse({ provider: "google", email: "a@example.com" }).success).toBe(false);
  });

  it("enforces provider-specific update rules", () => {
    expect(UserUpdateSchema.safeParse({ provider: "password", oauth_user_id: "google-1" }).success).toBe(false);
    expect(UserUpdateSchema.safeParse({ provider: "google", password: "password123" }).success).toBe(false);
    expect(UserUpdateSchema.safeParse({ provider: "password", password: "password123", avatar: "https://example.com/avatar.png" }).success).toBe(true);
    expect(UserUpdateSchema.safeParse({ provider: "google", oauth_user_id: "google-1", role: "admin" }).success).toBe(true);
  });

  it("accepts is_active on update to make account activation reachable, rejects a non-boolean value", () => {
    expect(UserUpdateSchema.safeParse({ is_active: false }).success).toBe(true);
    expect(UserUpdateSchema.safeParse({ is_active: true }).success).toBe(true);
    expect(UserUpdateSchema.safeParse({ is_active: null }).success).toBe(true);
    expect(UserUpdateSchema.safeParse({ is_active: "false" }).success).toBe(false);
  });

  it("parses the fa-auth-m8@2.0.0 role-change response (auth_generation + revocation_enqueued)", () => {
    const result = UserAuthorizationUpdateSchema.safeParse({
      id: "4a9f083a-b23b-4823-9aa2-0d01875c4216",
      provider: "password",
      email: "a@example.com",
      full_name: null,
      avatar: null,
      is_active: true,
      email_verified: false,
      is_superuser: false,
      role: "admin",
      created_at: "2026-06-15T00:00:00Z",
      updated_at: "2026-06-15T00:00:00Z",
      auth_generation: 3,
      revocation_enqueued: true
    });

    expect(result.success).toBe(true);
  });

  it("rejects a role-change response missing the 2.0.0 contract fields", () => {
    expect(UserAuthorizationUpdateSchema.safeParse({
      id: "4a9f083a-b23b-4823-9aa2-0d01875c4216",
      provider: "password",
      email: "a@example.com",
      is_active: true,
      email_verified: false,
      is_superuser: false,
      role: "admin"
    }).success).toBe(false);
  });

  it("keeps self-service profile updates limited to backend-supported fields", () => {
    expect(UserUpdateMeSchema.safeParse({ email: "a@example.com", full_name: "Ada", avatar: "https://example.com/avatar.png" }).success).toBe(true);
    expect(UserUpdateMeSchema.safeParse({ role: "admin" }).success).toBe(false);
    expect(UserUpdateMeSchema.safeParse({ is_superuser: true }).success).toBe(false);
  });

  it("parses the fa-auth-m8@2.0.0 admin API-key listing (AA-17), a distinct shape from ApiKeyPublic", () => {
    const adminFixture = {
      id: "4a9f083a-b23b-4823-9aa2-0d01875c4216",
      name: "ci-deploy",
      user_id: "5b9f083a-b23b-4823-9aa2-0d01875c4217",
      revoked: false,
      expires_at: null,
      last_used_at: null,
      created_at: "2026-06-15T00:00:00Z",
      access_mode: "read_write",
      status: "active",
      audiences: ["media-service-m8"]
    };

    expect(ApiKeyAdminPublicSchema.safeParse(adminFixture).success).toBe(true);
    expect(ApiKeyAdminPublicSchema.safeParse({ ...adminFixture, status: "unknown" }).success).toBe(false);
    // Distinct from ApiKeyPublicSchema: no `updated_at`, but does carry `user_id` + `status`.
    expect(ApiKeyPublicSchema.safeParse(adminFixture).success).toBe(false);

    const listFixture = { data: [adminFixture], count: 1 };
    expect(ApiKeysAdminPublicSchema.safeParse(listFixture).success).toBe(true);
  });

  it("models the closed retention-window enum and purge request/response contract (AA-19)", () => {
    for (const window of ["1w", "1m", "3m", "6m", "1y"]) {
      expect(RetentionWindowSchema.safeParse(window).success).toBe(true);
    }
    expect(RetentionWindowSchema.safeParse("1d").success).toBe(false);
    expect(RetentionWindowSchema.safeParse("2026-01-01").success).toBe(false);

    expect(PurgeRequestSchema.safeParse({ window: "3m" }).success).toBe(true);
    expect(PurgeRequestSchema.safeParse({ window: "3m", extra: true }).success).toBe(false);

    expect(PurgeResponseSchema.safeParse({ window: "1y", removed: 42 }).success).toBe(true);
    expect(PurgeResponseSchema.safeParse({ window: "1y", removed: -1 }).success).toBe(false);
  });

  it("parses the privileged-action audit-log listing", () => {
    const auditFixture = {
      id: "4a9f083a-b23b-4823-9aa2-0d01875c4216",
      created_at: "2026-06-15T00:00:00Z",
      actor_user_id: "5b9f083a-b23b-4823-9aa2-0d01875c4217",
      actor_role: "superadmin",
      action: "delete",
      table_name: "m8_api_key",
      row_pk: "4a9f083a-b23b-4823-9aa2-0d01875c4218",
      target_owner_id: "6c9f083a-b23b-4823-9aa2-0d01875c4219"
    };

    expect(PrivilegedActionAuditPublicSchema.safeParse(auditFixture).success).toBe(true);
    expect(PrivilegedActionAuditPublicSchema.safeParse({ ...auditFixture, target_owner_id: null }).success).toBe(true);
    const { target_owner_id: _omit, ...withoutOwner } = auditFixture;
    expect(PrivilegedActionAuditPublicSchema.safeParse(withoutOwner).success).toBe(true);
    expect(PrivilegedActionAuditPublicSchema.safeParse({ ...auditFixture, action: "read" }).success).toBe(false);

    expect(PrivilegedActionAuditsPublicSchema.safeParse({ data: [auditFixture], count: 1 }).success).toBe(true);
  });
});

describe("GoogleExchangeResponseSchema (S1FA, N131)", () => {
  const body = (user: Record<string, unknown>) => ({
    version: 1,
    auth_provider: "google",
    access_token: "tok",
    expires_at: 1700000000000,
    user: { email: "user@example.com", ...user }
  });
  const parse = (user: Record<string, unknown>) => GoogleExchangeResponseSchema.safeParse(body(user));
  const avatarUrl = "https://lh3.googleusercontent.com/a/abc=s96-c";

  it("accepts a null avatar and name", () => {
    const result = parse({ name: null, avatar: null });
    expect(result.success).toBe(true);
    expect(result.data?.user).toEqual({ email: "user@example.com", name: null, avatar: null });
  });

  it("reads an empty avatar and name, as fa-auth-m8 <= 2.4.0 sends them, as null", () => {
    const result = parse({ name: "", avatar: "" });
    expect(result.success).toBe(true);
    expect(result.data?.user.avatar).toBeNull();
    expect(result.data?.user.name).toBeNull();
  });

  it("reads a whitespace-only avatar and name as null", () => {
    const result = parse({ name: "  ", avatar: " " });
    expect(result.success).toBe(true);
    expect(result.data?.user.avatar).toBeNull();
    expect(result.data?.user.name).toBeNull();
  });

  it("accepts an absent avatar and name", () => {
    const result = parse({});
    expect(result.success).toBe(true);
    expect(result.data?.user.avatar).toBeUndefined();
    expect(result.data?.user.name).toBeUndefined();
  });

  it("accepts an https avatar and a name unchanged", () => {
    const result = parse({ name: "Ada", avatar: avatarUrl });
    expect(result.success).toBe(true);
    expect(result.data?.user).toEqual({ email: "user@example.com", name: "Ada", avatar: avatarUrl });
  });

  it("still refuses a non-empty avatar that is not a URL", () => {
    expect(parse({ avatar: "not-a-url" }).success).toBe(false);
  });

  it("refuses an avatar longer than 255 characters, like the user schemas", () => {
    expect(parse({ avatar: `https://example.com/${"a".repeat(236)}` }).success).toBe(false);
    expect(parse({ avatar: `https://example.com/${"a".repeat(235)}` }).success).toBe(true);
  });

  it("still requires a valid email", () => {
    expect(GoogleExchangeResponseSchema.safeParse({ ...body({}), user: { email: "" } }).success).toBe(false);
  });
});

describe("emptyStringAsNull", () => {
  it("maps empty strings to null and leaves other values to the schema", () => {
    const schema = emptyStringAsNull(z.string().url());
    expect(schema.parse("")).toBeNull();
    expect(schema.parse(null)).toBeNull();
    expect(schema.parse("https://example.com/")).toBe("https://example.com/");
    expect(schema.safeParse("nope").success).toBe(false);
    expect(schema.safeParse(42).success).toBe(false);
  });
});

describe("provider ids are an open set (C4)", () => {
  it("accepts any well-formed provider id and refuses malformed ones", () => {
    for (const id of ["password", "google", "github", "microsoft", "x_y-z", "a".repeat(32)]) {
      expect(AuthProviderTypeSchema.safeParse(id).success).toBe(true);
    }
    for (const id of ["GitHub", "", "a", "1github", "git hub", "a".repeat(33)]) {
      expect(AuthProviderTypeSchema.safeParse(id).success).toBe(false);
    }
  });

  it("parses a user of a provider this plugin has never heard of", () => {
    const user = { id: "4a9f083a-b23b-4823-9aa2-0d01875c4216", email: "a@example.com", provider: "github" };
    expect(UserPublicSchema.safeParse(user).success).toBe(true);
  });

  it("treats every non-password provider as an OAuth provider", () => {
    expect(UserCreateSchema.safeParse({ provider: "github", email: "a@example.com", oauth_user_id: "1" }).success).toBe(true);
    expect(UserCreateSchema.safeParse({ provider: "github", email: "a@example.com" }).success).toBe(false);
    expect(UserCreateSchema.safeParse({ provider: "github", email: "a@example.com", oauth_user_id: "1", password: "password123" }).success).toBe(false);
    expect(UserUpdateSchema.safeParse({ provider: "github", password: "password123" }).success).toBe(false);
    expect(UserUpdateSchema.safeParse({ provider: "github", oauth_user_id: "1" }).success).toBe(true);
  });
});

describe("OAuthExchangeResponseSchema (C4)", () => {
  // The exchange body fa-auth-m8 2.5.0 returns for its test-only provider
  // (tests/routes/test_oauth_provider_neutral.py): the adapter's "" avatar is
  // already null, the name stripped.
  const testProviderBody = {
    version: 1,
    auth_provider: "testprov",
    access_token: "tok",
    expires_at: 1700000000000,
    user: { name: "Fake User", email: "fake.user@example.com", avatar: null }
  };

  it("accepts the exchange body of a provider other than Google", () => {
    const result = OAuthExchangeResponseSchema.safeParse(testProviderBody);
    expect(result.success).toBe(true);
    expect(result.data?.auth_provider).toBe("testprov");
  });

  it("reuses the empty-to-null helper for name and avatar", () => {
    const result = OAuthExchangeResponseSchema.safeParse({ ...testProviderBody, user: { email: "a@example.com", name: "", avatar: "" } });
    expect(result.success).toBe(true);
    expect(result.data?.user).toEqual({ email: "a@example.com", name: null, avatar: null });
  });

  it("refuses a malformed provider id and is the Google schema", () => {
    expect(OAuthExchangeResponseSchema.safeParse({ ...testProviderBody, auth_provider: "Bad Id" }).success).toBe(false);
    expect(GoogleExchangeResponseSchema).toBe(OAuthExchangeResponseSchema);
  });
});

describe("enabledOAuthProviders (C4)", () => {
  const meta = { service: "fa-auth-m8", version: "2.5.0", api_version: "v1", contract: { name: "fa-auth-m8", version: "2.0", range: ">=2.0.0 <3.0.0" } };

  it("reads the enabled ids from /meta, keeping only valid ones", () => {
    const parsed = ServiceMetaSchema.parse({ ...meta, oauth_providers: ["google", "github", "Bad", "google"] });
    expect(enabledOAuthProviders(parsed)).toEqual(["google", "github"]);
  });

  it("is empty for a backend older than 2.5.0", () => {
    expect(enabledOAuthProviders(ServiceMetaSchema.parse(meta))).toEqual([]);
  });
});
