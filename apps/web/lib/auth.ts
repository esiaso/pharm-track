'use client';

import { User, UserManager, WebStorageStateStore } from 'oidc-client-ts';

/**
 * SynergyOne SSO sign-in (OpenID Connect, authorization code + PKCE).
 * Enabled when NEXT_PUBLIC_SSO_AUTHORITY and NEXT_PUBLIC_SSO_CLIENT_ID are set;
 * otherwise the app uses the development sign-in picker. Roles and facilities
 * are not read from the token here: the API's GET /me gives them.
 */
export const SSO = {
  authority: process.env.NEXT_PUBLIC_SSO_AUTHORITY ?? '',
  clientId: process.env.NEXT_PUBLIC_SSO_CLIENT_ID ?? '',
  scope: process.env.NEXT_PUBLIC_SSO_SCOPE ?? 'openid profile',
};
export const ssoEnabled = () => !!SSO.authority && !!SSO.clientId;

let manager: UserManager | undefined;
export function userManager(): UserManager {
  if (!manager) {
    manager = new UserManager({
      authority: SSO.authority,
      client_id: SSO.clientId,
      redirect_uri: `${window.location.origin}/auth/callback`,
      post_logout_redirect_uri: window.location.origin,
      response_type: 'code',
      scope: SSO.scope,
      automaticSilentRenew: true,
      userStore: new WebStorageStateStore({ store: window.sessionStorage }),
    });
  }
  return manager;
}
