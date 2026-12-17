import { z } from "zod";

// Declared from highest to lowest privilege: `runtime/authorization.ts` reads
// this order as the canonical role hierarchy. Do not reorder.
export const RoleTypeSchema = z.enum(["superadmin", "admin", "writer", "reader", "user"]);
export type RoleType = z.infer<typeof RoleTypeSchema>;

// Authentication provider ids are an OPEN set (fa-auth-m8 2.5.0, C4): the
// server decides which providers it has configured, and a user of any of
// them must parse here, so a new provider needs no plugin release. The
// pattern is auth-sdk-m8's `PROVIDER_ID_PATTERN`: a lower-case letter, then
// 1-31 lower-case letters, digits, `_` or `-`.
export const PROVIDER_ID_PATTERN = /^[a-z][a-z0-9_-]{1,31}$/;
export const ProviderIdSchema = z.string().regex(PROVIDER_ID_PATTERN);
/** The built-in provider ids; others (e.g. `github`) are valid too. */
export const BUILTIN_AUTH_PROVIDERS = ["password", "google"] as const;
export const AuthProviderTypeSchema = ProviderIdSchema;
// The built-in ids for autocompletion, and any other id.
export type AuthProviderType = (typeof BUILTIN_AUTH_PROVIDERS)[number] | (string & {});

const isoDate = z.string();
const nullableIsoDate = isoDate.nullable();

export const TokenSchema = z.object({
  access_token: z.string(),
  token_type: z.string().default("bearer")
}).strict();
export type Token = z.infer<typeof TokenSchema>;

export const MessageSchema = z.object({
  message: z.string()
}).strict();
export type Message = z.infer<typeof MessageSchema>;

export const ResponseMessageSchema = z.object({
  success: z.boolean(),
  msg: z.string()
}).strict();
export type ResponseMessage = z.infer<typeof ResponseMessageSchema>;

export const UserPublicSchema = z.object({
  id: z.string().uuid(),
  provider: AuthProviderTypeSchema.default("password"),
  email: z.string().email(),
  full_name: z.string().max(100).nullable().default(null),
  avatar: z.string().max(255).url().nullable().default(null),
  is_active: z.boolean().default(true),
  email_verified: z.boolean().default(false),
  is_superuser: z.boolean().default(false),
  role: RoleTypeSchema.default("user"),
  created_at: isoDate.optional(),
  updated_at: isoDate.optional()
}).strict();
export type UserPublic = z.infer<typeof UserPublicSchema>;

export const UserAuthorizationUpdateSchema = UserPublicSchema.extend({
  auth_generation: z.number().int(),
  revocation_enqueued: z.boolean()
}).strict();
export type UserAuthorizationUpdate = z.infer<typeof UserAuthorizationUpdateSchema>;

export const ResponseUserSchema = z.object({
  success: z.boolean(),
  user: UserPublicSchema
}).strict();
export type ResponseUser = z.infer<typeof ResponseUserSchema>;

export const UsersPublicSchema = z.object({
  data: z.array(UserPublicSchema),
  count: z.number().int().nonnegative()
}).strict();
export type UsersPublic = z.infer<typeof UsersPublicSchema>;

export const UserRegisterSchema = z.object({
  email: z.string().email().max(255),
  password: z.string().min(8).max(128),
  full_name: z.string().max(100).nullable().optional()
}).strict();
export type UserRegister = z.infer<typeof UserRegisterSchema>;

const userCreateBase = z.object({
  provider: AuthProviderTypeSchema.default("password"),
  email: z.string().email().max(255),
  full_name: z.string().max(100).nullable().optional(),
  avatar: z.string().max(255).url().nullable().optional(),
  is_active: z.boolean().optional(),
  email_verified: z.boolean().optional(),
  role: RoleTypeSchema.optional(),
  password: z.string().min(8).max(128).nullable().optional(),
  oauth_user_id: z.string().max(256).nullable().optional()
}).strict();

export const UserCreateSchema = userCreateBase.superRefine((value, ctx) => {
  if (value.provider === "password") {
    if (!value.password) {
      ctx.addIssue({ code: "custom", path: ["password"], message: "Password required for password provider" });
    }
    if (value.oauth_user_id != null) {
      ctx.addIssue({ code: "custom", path: ["oauth_user_id"], message: "oauth_user_id is only supported for OAuth users" });
    }
  }
  // Every other provider is an OAuth provider (an open set).
  if (value.provider !== undefined && value.provider !== "password") {
    if (!value.oauth_user_id) {
      ctx.addIssue({ code: "custom", path: ["oauth_user_id"], message: "oauth_user_id required for an OAuth provider" });
    }
    if (value.password != null) {
      ctx.addIssue({ code: "custom", path: ["password"], message: "password is not supported for OAuth users" });
    }
  }
});
export type UserCreate = z.infer<typeof UserCreateSchema>;

export const UserUpdateSchema = z.object({
  email: z.string().email().max(255).nullable().optional(),
  full_name: z.string().max(100).nullable().optional(),
  avatar: z.string().max(255).url().nullable().optional(),
  password: z.string().min(8).max(128).nullable().optional(),
  oauth_user_id: z.string().max(256).nullable().optional(),
  role: RoleTypeSchema.nullable().optional(),
  is_active: z.boolean().nullable().optional(),
  provider: AuthProviderTypeSchema.nullable().optional()
}).strict().superRefine((value, ctx) => {
  if (value.provider === "password" && value.oauth_user_id != null) {
    ctx.addIssue({ code: "custom", path: ["oauth_user_id"], message: "oauth_user_id is not supported for password users" });
  }
  if (value.provider != null && value.provider !== "password" && value.password != null) {
    ctx.addIssue({ code: "custom", path: ["password"], message: "password is not supported for OAuth users" });
  }
});
export type UserUpdate = z.infer<typeof UserUpdateSchema>;

/**
 * `PATCH /profile/update/me/`. From `fa-auth-m8` `2.4.0` an email change needs
 * `current_password` for a password account and is refused for an OAuth one
 * (`EmailChangeError`); an applied change revokes every session, this one
 * included, so the user signs in again. Older backends ignore the field.
 */
export const UserUpdateMeSchema = z.object({
  email: z.string().email().max(255).nullable().optional(),
  current_password: z.string().min(8).max(128).optional(),
  full_name: z.string().max(100).nullable().optional(),
  avatar: z.string().max(255).url().nullable().optional()
}).strict();
export type UserUpdateMe = z.infer<typeof UserUpdateMeSchema>;

export const UpdatePasswordSchema = z.object({
  current_password: z.string().min(8).max(128),
  new_password: z.string().min(8).max(128)
}).strict();
export type UpdatePassword = z.infer<typeof UpdatePasswordSchema>;

// Immutable operation-category cap chosen at issuance (APIKEY-MODE-01); never
// changed afterward - issuing a replacement key is the only way to widen it.
export const ApiKeyAccessModeSchema = z.enum(["read_only", "read_write"]);
export type ApiKeyAccessMode = z.infer<typeof ApiKeyAccessModeSchema>;

export const ApiKeyPublicSchema = z.object({
  id: z.string().uuid(),
  name: z.string().min(3).max(100),
  expires_at: nullableIsoDate,
  revoked: z.boolean().default(false),
  last_used_at: nullableIsoDate.default(null),
  created_at: isoDate.optional(),
  updated_at: isoDate.optional(),
  access_mode: ApiKeyAccessModeSchema.default("read_only"),
  audiences: z.array(z.string()).default([])
}).strict();
export type ApiKeyPublic = z.infer<typeof ApiKeyPublicSchema>;

export const ApiKeyCreateSchema = z.object({
  name: z.string().min(3).max(100).nullable().optional(),
  ttl_hours: z.number().int().positive().default(24),
  access_mode: ApiKeyAccessModeSchema.default("read_only"),
  audiences: z.array(z.string()).nullable().optional()
}).strict();
export type ApiKeyCreate = z.infer<typeof ApiKeyCreateSchema>;

export const ApiKeyCreatedSchema = ApiKeyPublicSchema.extend({
  plaintext: z.string()
}).strict();
export type ApiKeyCreated = z.infer<typeof ApiKeyCreatedSchema>;

// Superadmin-only metadata view of another user's key (AA-17). Deliberately a
// distinct shape from ApiKeyPublicSchema — adds `user_id` + a server-derived
// `status`, omits `updated_at` — never reuse the owner schema here.
export const ApiKeyAdminStatusSchema = z.enum(["active", "revoked", "expired"]);
export type ApiKeyAdminStatus = z.infer<typeof ApiKeyAdminStatusSchema>;

export const ApiKeyAdminPublicSchema = z.object({
  id: z.string().uuid(),
  name: z.string().nullable(),
  user_id: z.string().uuid(),
  revoked: z.boolean(),
  expires_at: nullableIsoDate,
  last_used_at: nullableIsoDate,
  created_at: isoDate,
  access_mode: ApiKeyAccessModeSchema,
  status: ApiKeyAdminStatusSchema,
  audiences: z.array(z.string()).default([])
}).strict();
export type ApiKeyAdminPublic = z.infer<typeof ApiKeyAdminPublicSchema>;

export const ApiKeysAdminPublicSchema = z.object({
  data: z.array(ApiKeyAdminPublicSchema),
  count: z.number().int().nonnegative()
}).strict();
export type ApiKeysAdminPublic = z.infer<typeof ApiKeysAdminPublicSchema>;

// Closed retention-window enum shared by both purge maintenance actions
// (AA-19) — never free text or a date.
export const RetentionWindowSchema = z.enum(["1w", "1m", "3m", "6m", "1y"]);
export type RetentionWindow = z.infer<typeof RetentionWindowSchema>;

export const PurgeRequestSchema = z.object({
  window: RetentionWindowSchema
}).strict();
export type PurgeRequest = z.infer<typeof PurgeRequestSchema>;

export const PurgeResponseSchema = z.object({
  window: RetentionWindowSchema,
  removed: z.number().int().nonnegative()
}).strict();
export type PurgeResponse = z.infer<typeof PurgeResponseSchema>;

export const AuditActionSchema = z.enum(["add", "edit", "delete"]);
export type AuditAction = z.infer<typeof AuditActionSchema>;

export const PrivilegedActionAuditPublicSchema = z.object({
  id: z.string().uuid(),
  created_at: isoDate,
  actor_user_id: z.string().uuid(),
  actor_role: RoleTypeSchema,
  action: AuditActionSchema,
  table_name: z.string(),
  row_pk: z.string(),
  target_owner_id: z.string().nullable().optional()
}).strict();
export type PrivilegedActionAuditPublic = z.infer<typeof PrivilegedActionAuditPublicSchema>;

export const PrivilegedActionAuditsPublicSchema = z.object({
  data: z.array(PrivilegedActionAuditPublicSchema),
  count: z.number().int().nonnegative()
}).strict();
export type PrivilegedActionAuditsPublic = z.infer<typeof PrivilegedActionAuditsPublicSchema>;

export const ClientSessionPublicSchema = z.object({
  id: z.string(),
  provider: AuthProviderTypeSchema,
  jwt_jti: z.string(),
  jwt_expires_at: isoDate,
  refresh_expires_at: isoDate,
  revoked: z.boolean(),
  external_token_expires_at: nullableIsoDate.default(null),
  created_at: isoDate.optional(),
  updated_at: isoDate.optional()
}).strict();
export type ClientSessionPublic = z.infer<typeof ClientSessionPublicSchema>;

export const ClientSessionsPublicSchema = z.object({
  data: z.array(ClientSessionPublicSchema),
  count: z.number().int().nonnegative()
}).strict();
export type ClientSessionsPublic = z.infer<typeof ClientSessionsPublicSchema>;

export const ClientSessionUpdateExternalSchema = z.object({
  external_access_token: z.string().max(2048).optional(),
  external_refresh_token: z.string().max(2048).optional(),
  external_token_expires_at: isoDate.optional()
}).strict();
export type ClientSessionUpdateExternal = z.infer<typeof ClientSessionUpdateExternalSchema>;

export const ActivityCounterSchema = z.object({
  model: z.string(),
  updated: z.number(),
  added: z.number()
}).strict();
export type ActivityCounter = z.infer<typeof ActivityCounterSchema>;

export const ActivityStatsSchema = z.object({
  min: z.number(),
  max: z.number(),
  activity: z.array(ActivityCounterSchema)
}).strict();
export type ActivityStats = z.infer<typeof ActivityStatsSchema>;

export const UsersActivitySchema = z.object({
  nb_users: z.number(),
  activity: ActivityStatsSchema
}).strict();
export type UsersActivity = z.infer<typeof UsersActivitySchema>;

export const HealthSchema = z.object({
  status: z.string(),
  token_mode: z.string(),
  effective_mode: z.string(),
  redis: z.unknown(),
  circuit_breaker: z.unknown(),
  database: z.unknown(),
  revocation_available: z.boolean(),
  rate_limiting_available: z.boolean(),
  degraded_since: z.string().nullable(),
  degradation_modes: z.record(z.string(), z.string())
}).passthrough();
export type Health = z.infer<typeof HealthSchema>;

// GET /meta (public, in OpenAPI). Mirrors auth_sdk_m8's ServiceMeta — the
// nested `contract` object is what compatibility.ts's getFaAuthM8Compatibility
// reads. `passthrough` so an added backend field never breaks the preflight.
export const ServiceMetaSchema = z.object({
  service: z.string(),
  version: z.string(),
  api_version: z.string(),
  contract: z.object({
    name: z.string(),
    version: z.string(),
    range: z.string()
  }).passthrough(),
  // The enabled OAuth provider ids (fa-auth-m8 >= 2.5.0; absent before).
  // Loosely typed so one odd entry never breaks the compatibility preflight;
  // read it through `enabledOAuthProviders`, which keeps only valid ids.
  oauth_providers: z.array(z.string()).optional()
}).passthrough();
export type ServiceMeta = z.infer<typeof ServiceMetaSchema>;

/**
 * The OAuth provider ids a backend has enabled, from its `GET /meta`.
 *
 * Only well-formed ids, deduplicated, in the server's order. An older backend
 * (before fa-auth-m8 2.5.0) lists none: `[]`.
 */
export function enabledOAuthProviders(meta: Pick<ServiceMeta, "oauth_providers">): string[] {
  const ids = (meta.oauth_providers ?? []).filter((id) => ProviderIdSchema.safeParse(id).success);
  return [...new Set(ids)];
}

export const JwkSchema = z.object({
  kty: z.string()
}).passthrough();

export const JwksSchema = z.object({
  keys: z.array(JwkSchema)
}).passthrough();
export type Jwks = z.infer<typeof JwksSchema>;

export const OAuthLoginUrlResponseSchema = z.object({
  url: z.string().url()
}).strict();
export type OAuthLoginUrlResponse = z.infer<typeof OAuthLoginUrlResponseSchema>;
/** Google's login-URL response: the provider-neutral schema. */
export const GoogleLoginUrlResponseSchema = OAuthLoginUrlResponseSchema;
export type GoogleLoginUrlResponse = OAuthLoginUrlResponse;

/**
 * Accept `schema`'s values or `null`, reading an empty (or whitespace-only)
 * string as `null` before `schema` validates.
 *
 * `fa-auth-m8` up to `2.4.0` sends `""` for an OAuth account's missing name
 * or avatar, and `""` is not a URL: without this, the host refused every
 * Google sign-in of an account without an avatar (N131). A non-empty value
 * still has to pass `schema`, so a non-URL avatar is still refused. Every
 * OAuth exchange schema uses this one helper for its optional profile fields.
 * Add `.optional()` at the call site when the key may be absent.
 */
export function emptyStringAsNull<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (value) => (typeof value === "string" && value.trim() === "" ? null : value),
    schema.nullable()
  );
}

/**
 * The one-time code exchange of any OAuth provider (`POST /oauth/exchange/`,
 * and its alias `POST /google-api/exchange/`). `auth_provider` names the
 * provider; each optional user field is a value or `null`, and an empty
 * string reads as `null` (`emptyStringAsNull`).
 */
export const OAuthExchangeResponseSchema = z.object({
  version: z.union([z.string(), z.number()]),
  auth_provider: ProviderIdSchema,
  access_token: z.string(),
  expires_at: z.number(),
  user: z.object({
    name: emptyStringAsNull(z.string()).optional(),
    email: z.string().email(),
    avatar: emptyStringAsNull(z.string().max(255).url()).optional()
  }).strict()
}).strict();
export type OAuthExchangeResponse = z.infer<typeof OAuthExchangeResponseSchema>;
/** Google's exchange response: the provider-neutral schema. */
export const GoogleExchangeResponseSchema = OAuthExchangeResponseSchema;
export type GoogleExchangeResponse = OAuthExchangeResponse;

export const LoginFormSchema = z.object({
  username: z.string().email(),
  password: z.string().min(1)
}).strict();
export type LoginForm = z.infer<typeof LoginFormSchema>;
