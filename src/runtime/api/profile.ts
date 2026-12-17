import { request } from "../client.js";
import { emailChangeError } from "../errors.js";
import {
  MessageSchema,
  ResponseUserSchema,
  UserPublicSchema,
  type Message,
  type ResponseUser,
  type UpdatePassword,
  type UserPublic,
  type UserUpdateMe
} from "../schemas.js";

export function getProfile(): Promise<UserPublic> {
  return request({ method: "GET", path: "/profile/get/me/", schema: UserPublicSchema, auth: true });
}

/**
 * Update the signed-in user's own profile. An email change sends
 * `current_password` (password accounts, `fa-auth-m8` >= 2.4.0); a refusal
 * rejects with an `EmailChangeError`. A successful email change revokes every
 * session at the server, this one included: the next request signs this
 * browser out, and the user signs in again with the new email.
 */
export async function updateProfile(body: UserUpdateMe): Promise<ResponseUser> {
  try {
    return await request({ method: "PATCH", path: "/profile/update/me/", body, schema: ResponseUserSchema, auth: true });
  } catch (error) {
    throw body.email == null ? error : emailChangeError(error);
  }
}

export function updatePassword(body: UpdatePassword): Promise<Message> {
  return request({ method: "PATCH", path: "/profile/me/password/", body, schema: MessageSchema, auth: true });
}

export function deleteProfile(): Promise<Message> {
  return request({ method: "DELETE", path: "/profile/delete/me/", schema: MessageSchema, auth: true });
}
