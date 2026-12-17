import { z } from "zod";
import { getAuthConfig } from "./config.js";
import { ApiError, normalizeFastApiError, UnauthenticatedError } from "./errors.js";

/**
 * The one HTTP sender of the runtime: `request()` (epoch-aware, abortable,
 * refresh on `401`) and the cookie-lane calls (`session.ts`) both build their
 * requests here. Internal: no package subpath exports it.
 */

export type HttpOptions<T> = {
  method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE";
  path: string;
  body?: unknown;
  form?: Record<string, string>;
  query?: Record<string, string | number | boolean | undefined | null>;
  headers?: Record<string, string>;
  schema: z.ZodType<T>;
};

export function authUrl(path: string): string {
  const { apiBase } = getAuthConfig();
  const origin = typeof window === "undefined" ? "http://localhost" : window.location.origin;
  const url = new URL(`${apiBase}${path}`, origin);
  if (!["http:", "https:"].includes(url.protocol)) {
    throw new Error("Unsupported auth API protocol");
  }
  return url.toString();
}

async function errorDetailFromResponse(response: Response): Promise<unknown> {
  try {
    return normalizeFastApiError(await response.clone().json());
  } catch {
    const detail = await response.text();
    const contentType = response.headers.get("content-type") ?? "";
    const normalized = detail.trim().toLowerCase();
    if (contentType.includes("text/html") || normalized.startsWith("<!doctype html") || normalized.startsWith("<html")) {
      return `Auth API returned HTML for ${response.status}. Check PUBLIC_AUTH_API_BASE and backend routing.`;
    }
    return detail;
  }
}

/** Send one request with `bearer` (if any). Never refreshes, never retries. */
export function send<T>(options: HttpOptions<T>, bearer: string | null, signal?: AbortSignal): Promise<Response> {
  const config = getAuthConfig();
  const url = new URL(authUrl(options.path));
  for (const [key, value] of Object.entries(options.query ?? {})) {
    if (value != null) url.searchParams.set(key, String(value));
  }

  const headers = new Headers({
    [config.csrfHeader]: "XMLHttpRequest",
    ...options.headers
  });
  if (bearer) headers.set("Authorization", `Bearer ${bearer}`);

  let body: BodyInit | undefined;
  if (options.form) {
    headers.set("Content-Type", "application/x-www-form-urlencoded");
    body = new URLSearchParams(options.form).toString();
  } else if (options.body !== undefined) {
    headers.set("Content-Type", "application/json");
    body = JSON.stringify(options.body);
  }

  return fetch(url.toString(), {
    method: options.method,
    headers,
    body,
    credentials: "include",
    signal
  });
}

/** The error a non-ok response stands for: a `401` is an `UnauthenticatedError`, as it always was. */
export async function responseError(response: Response): Promise<ApiError> {
  if (response.status === 401) return new UnauthenticatedError();
  return new ApiError(response.status, await errorDetailFromResponse(response));
}

/** Parse an ok response with the call's schema; `204` has no body. */
export async function parseResponse<T>(response: Response, schema: z.ZodType<T>): Promise<T> {
  if (response.status === 204) return undefined as T;
  return schema.parse(await response.json());
}

/** Send once, then parse or throw. For the cookie lane, whose calls never refresh themselves. */
export async function call<T>(options: HttpOptions<T>, bearer: string | null): Promise<T> {
  const response = await send(options, bearer);
  if (!response.ok) throw await responseError(response);
  return parseResponse(response, options.schema);
}
