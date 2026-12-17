import { request } from "../client.js";
import { refreshSession, signIn, signOut } from "../session.js";
import { TokenSchema, UserPublicSchema, type ResponseMessage, type Token, type UserPublic } from "../schemas.js";
import { call } from "../http.js";

/**
 * Password login, as an identity transition (`U0` (4)): it ends the session
 * this context holds first, waits for every earlier cookie-changing request,
 * and its token is applied only if no later transition started meanwhile.
 */
export function login(username: string, password: string): Promise<Token> {
  return signIn(
    () =>
      call(
        {
          method: "POST",
          path: "/login/access-token",
          form: { username, password },
          schema: TokenSchema
        },
        null
      ),
    (token) => token.access_token
  );
}

/**
 * Rotate the refresh cookie for a new access token. One refresh is shared by
 * every caller of the same identity: this, the client's `401` retry, the
 * provider bootstrap and the browser adapter.
 */
export function refreshToken(): Promise<Token> {
  return refreshSession();
}

/**
 * End this browser's session at the server, then locally. It always sends a
 * bearer the service accepts: with no access token in memory (a page that has
 * just loaded) or an expired one, the cookie is refreshed first (`#50`). When
 * the service has no session either, it rejects with an
 * `UnauthenticatedError` after clearing the local state.
 */
export function logout(): Promise<ResponseMessage> {
  return signOut();
}

export function testToken(): Promise<UserPublic> {
  return request({
    method: "POST",
    path: "/login/test-token/",
    schema: UserPublicSchema,
    auth: true
  });
}
