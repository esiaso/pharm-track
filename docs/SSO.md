# Single sign-on with SynergyOne ID

PharmTrack signs staff in through **SynergyOne ID**, the suite's Keycloak (realm
`synergyone`), the same account they use for SupplyTrack, CliniTrack and
PeopleTrack. The web app uses OpenID Connect (authorization code with PKCE) as a
public client, `pharmtrack-web`, and sends the access token to the API, which
checks its signature, issuer, audience (`pharmtrack`) and expiry.

SynergyOne ID says **who** signed in. PharmTrack's own staff list
(**Administration → Staff**) says **what they may do and where**: their roles and
the facilities they may work at. This is how SupplyTrack and CliniTrack work too;
the realm carries no app roles.

| | Local (Docker on a Mac) | Production |
|---|---|---|
| Issuer | `http://localhost:8180/realms/synergyone` | `https://<id host>/realms/synergyone` |
| Redirect URI | `http://localhost:3001/auth/callback` | `https://<pharmtrack host>/auth/callback` |

## 1. The Keycloak client

Realm **synergyone → Clients → Create client** (the suite setup script creates it):

* Client ID `pharmtrack-web`, OpenID Connect, **Client authentication off** (public),
  **Standard flow** only.
* Valid redirect URIs: the redirect URI above. Web origins and post logout redirect
  URIs: the PharmTrack web address (`http://localhost:3001`, or `+` and `/*`).
* Advanced: PKCE method **S256**.
* **Client scopes → pharmtrack-web-dedicated → Add mapper → By configuration**:
  * **Audience**: included custom audience `pharmtrack`, add to access token on.
  * **User Attribute** `employee_number` → claim `employee_number` (String), add to
    access token on. (Also `department_code` and `branch_code` if you want them, as on
    the other suite clients.)

## 2. PharmTrack settings

API (`.env`):

```
AUTH_MODE=oidc
SSO_ISSUER=http://localhost:8180/realms/synergyone
SSO_AUDIENCE=pharmtrack
# API in Docker, Keycloak on the host: how the API reaches it (tokens still name SSO_ISSUER)
SSO_INTERNAL_URL=http://host.docker.internal:8180/realms/synergyone
# The first administrator's SynergyOne ID username, used only while the staff list is empty
PHARMTRACK_FIRST_ADMIN=sysadmin
```

Web (build arguments, fixed into the build):

```
NEXT_PUBLIC_SSO_AUTHORITY=http://localhost:8180/realms/synergyone
NEXT_PUBLIC_SSO_CLIENT_ID=pharmtrack-web
```

With `docker compose`, put all of these in the root `.env` and rebuild the web
image: `docker compose up -d --build`.

## 3. Add the staff

Sign in as the first administrator, open **Administration → Staff** and add each
person with their **employee number** (from PeopleTrack) and/or **SynergyOne ID
username**, their roles and, if they are limited to some facilities, those
facility codes. At the first sign-in PharmTrack records the SynergyOne account it
matched, so a later change of username keeps the link; *Unlink* on the staff
record clears it.

Someone who signs in but is not on the list, or is switched off, sees *"Your
SynergyOne ID account is not linked to a PharmTrack staff member"* and can only
sign out.

Sibling systems keep their fixed tokens (`CLINITRACK_MESSAGES_TOKEN`,
`SUPPLYTRACK_EVENTS_TOKEN`). A SynergyOne service account can be given the
`SYSTEM` role by adding it to the staff list under its username
(`service-account-<client>`).

## Other identity providers

`SSO_ROLES_FROM=token` reads roles from the token instead: `SSO_ROLES_CLAIM`
(a dotted path such as `realm_access.roles`), renamed with `SSO_ROLE_MAP`. The
local stand-in (`npm run stubs -w apps/api`, issuer `http://localhost:4400`) works
this way.
