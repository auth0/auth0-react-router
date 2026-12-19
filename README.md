# @auth0/auth0-react-router

Auth0 Authentication SDK for [React Router v7](https://reactrouter.com/) applications.

> **Beta release.** APIs may change before GA.

The SDK is built on Auth0's foundational
[`@auth0/auth0-server-js`](https://github.com/auth0/auth0-auth-js) package. It consumes the
foundation rather than re-implementing OIDC, session, and token logic, so behavior stays consistent
with the rest of the Auth0 ecosystem.

## Table of contents

- [Installation](#installation)
- [Package structure](#package-structure)
- [Features](#features)
- [Quick start](#quick-start)
- [Protecting routes](#protecting-routes)
- [Calling APIs with access tokens](#calling-apis-with-access-tokens)
- [SPA mode](#spa-mode)
- [Known limitations](#known-limitations)
- [Security considerations](#security-considerations)
- [Examples](./EXAMPLES.md)
- [Feedback](#feedback)

## Installation

```sh
npm install @auth0/auth0-react-router
```

This SDK relies on the following peer dependencies, which you install in your own app:

| Package               | Version                   |
| --------------------- | ------------------------- |
| `react`               | `>=18.0.0`                |
| `react-dom`           | `>=18.0.0`                |
| `react-router`        | `>=7.0.0`                 |
| `@auth0/auth0-spa-js` | `>=2.0.0` (SPA mode only) |

## Package structure

The SDK is one package with six entry points. Each entry point is tree-shakeable and the bundle
boundary is enforced by the `exports` map, so server code never enters the client bundle and client
code never enters the server bundle.

| Import path                          | Contents                                                             |
| ------------------------------------ | -------------------------------------------------------------------- |
| `@auth0/auth0-react-router` (root)   | Alias for `/client` — the safe default for browser imports          |
| `@auth0/auth0-react-router/client`   | Provider, hooks, UI components, route guards, `defineRouteHandle`   |
| `@auth0/auth0-react-router/server`   | `Auth0Server` class, handlers, session and token helpers, middleware |
| `@auth0/auth0-react-router/errors`   | Typed error classes                                                  |
| `@auth0/auth0-react-router/types`    | TypeScript types                                                     |
| `@auth0/auth0-react-router/testing`  | Test utilities, mock factories, test provider                        |

The root import resolves to `/client`, the browser-safe surface, so the convenient path is also the
safe one. Server-only APIs require the explicit `/server` import.

### API style: free functions, not instance methods

Auth route handlers take the `Auth0Server` instance as their first argument —
`handleLogin(auth0, request)`, `handleCallback(auth0, request)`. Session and token helpers that only
need to read the encrypted cookie — `getSession(request)`, `getAccessToken(request)` — work from
the request alone. This keeps each helper easy to use directly in a loader or action without
threading the instance through every call site.

## Features

**Authentication**

- Login, callback, and logout handled server-side with an encrypted JWE session cookie.
- Back-channel logout so Auth0 can end a user's session from the Dashboard or another app (requires a `sessionStore` — see [EXAMPLES.md](./EXAMPLES.md#back-channel-logout)).
- `handleAuth` on a splat route registers the full OIDC flow from a single file, or use the
  individual handlers (`handleLogin`, `handleCallback`, `handleLogout`) for custom paths.

**Route protection**

- `requireSession` and `requireUser` throw a `302` redirect from any loader when the user is not
  authenticated.
- `defineRouteAuth` middleware enforces role-based access at the route level and stores the
  authenticated user in React Router context for downstream loaders.
- API routes called by your own frontend are protected by the same session cookie, using
  `getUser` or `getSession`.

**React hooks and components**

- Hooks: `useAuth0`, `useUser`, `useSession`.
- Conditional rendering: `SignedIn`, `SignedOut`, `AuthLoading`.
- Guards: `RequireAuth`, `RequireRole`.
- Pre-built buttons: `LoginButton`, `LogoutButton`.

**Server-side tokens**

- `getSession`, `getAccessToken`, `updateSession`, `deleteSession`, and `createApiClient` are
  available in loaders and actions. Tokens stay on the server and are never sent to the browser.

**SPA mode**

- Optional client-side flow backed by `@auth0/auth0-spa-js`, auto-detected from
  `VITE_AUTH0_DOMAIN` and `VITE_AUTH0_CLIENT_ID`. No changes needed to `Auth0Provider`.

**Testing utilities**

- Mock factories (`createMockUser`, `createMockSession`, `createMockTokenSet`), a drop-in `WithAuth`
  test provider, and a loader helper (`createMockLoader`) so you can test authenticated flows
  without a real Auth0 tenant.

## Quick start

The minimal setup is three pieces.

**1. Create one `Auth0Server` instance per app** (not per request):

```ts
// app/auth0.server.ts
import { Auth0Server, registerAuth0Instance } from '@auth0/auth0-react-router/server';

export const auth0 = new Auth0Server();
registerAuth0Instance(auth0);
```

The instance reads configuration from environment variables. You can also pass values directly to
the constructor.

| Variable               | Description                                                     |
| ---------------------- | --------------------------------------------------------------- |
| `AUTH0_DOMAIN`         | Your Auth0 tenant domain, e.g. `example.us.auth0.com`           |
| `AUTH0_CLIENT_ID`      | Application client ID                                           |
| `AUTH0_CLIENT_SECRET`  | Application client secret                                       |
| `AUTH0_SESSION_SECRET` | Random string (min 32 chars) used to encrypt the session cookie |
| `AUTH0_APP_BASE_URL`   | Full URL of your app, e.g. `https://example.com` (optional — inferred from `request.url` at runtime, but should be set explicitly in production when running behind a reverse proxy) |
| `AUTH0_AUDIENCE`       | API audience for access tokens (optional). Without this, `getAccessToken` returns an opaque token that API servers cannot validate. Set it to the identifier of your registered API (e.g. `https://api.example.com`) to receive a signed RS256 JWT instead. |
| `AUTH0_SCOPE`          | OAuth scopes (optional). When unset, `auth0-server-js` applies its default, `openid profile email offline_access`. When set, it is used as-is (`openid` is always added). |

**2. Register the auth routes:**

Create a splat route file that handles all `/auth/*` paths:

```tsx
// app/routes/auth.$.tsx
import { handleAuth } from '@auth0/auth0-react-router/server';
import { auth0 } from '../auth0.server';

export const loader = ({ request }) => handleAuth(auth0, request);
export const action  = ({ request }) => handleAuth(auth0, request);
```

Register it in your route config:

```ts
// app/routes.ts
import { route } from '@react-router/dev/routes';

export default [
  route('auth/*', 'routes/auth.$.tsx'),
  // ...
];
```

`handleAuth` dispatches internally to `handleLogin`, `handleCallback`, `handleLogout`, and
`handleBackchannelLogout` based on the URL path and HTTP method.

Login and the callback are `GET`. **Logout is `POST` only** — a `GET` to `/auth/logout` returns
`405 Method Not Allowed`, so another site cannot end a user's session with a link or an image tag. Log
out with a form: `<form method="post" action="/auth/logout"><button>Log out</button></form>`.

**3. Add the provider to the root layout:**

```tsx
// app/root.tsx
import { Outlet } from 'react-router';
import { Auth0Provider } from '@auth0/auth0-react-router';
import { rootAuthLoader } from '@auth0/auth0-react-router/server';

export const loader = ({ request }) => rootAuthLoader(request);

export default function Root() {
  return (
    <html lang="en">
      <body>
        <Auth0Provider>
          <Outlet />
        </Auth0Provider>
      </body>
    </html>
  );
}
```

`rootAuthLoader` decrypts the session cookie and passes the auth state to `Auth0Provider` via
React Router's loader data. `Auth0Provider` reads it with `useRouteLoaderData('root')`, so your
root route must have the id `root`. With file-based routing React Router sets this automatically
from the filename. With a custom route config, set it explicitly:

```ts
// app/routes.ts
import { route, layout } from '@react-router/dev/routes';

export default [
  layout('root.tsx', { id: 'root' }, [
    route('auth/*', 'routes/auth.$.tsx'),
    // ...
  ]),
];
```

That is enough for working login, callback, and logout.

## Protecting routes

**Server-side** — call `requireSession` from a loader. It returns the session or throws a `302`
redirect to `/auth/login` with a `returnTo` parameter so the user lands back where they started:

```ts
import { requireSession } from '@auth0/auth0-react-router/server';

export const loader = async ({ request }) => {
  const session = await requireSession(request);
  return { user: session.user };
};
```

**API routes** — resource routes that your own frontend calls with `fetch` are protected by the
same session cookie, because the browser sends it with every same-origin request. Use `getUser`
and return a `401` yourself. `requireUser` redirects to the login page, and `fetch` follows that
redirect, so the call fails instead of returning a clear `401`:

```ts
// app/routes/api.orders.ts
import { getUser } from '@auth0/auth0-react-router/server';

export const loader = async ({ request }) => {
  const user = await getUser(request);
  if (!user) return Response.json({ error: 'unauthorized' }, { status: 401 });
  return Response.json(await getOrders(user.sub));
};
```

> **Note:** This SDK does not verify Bearer tokens. If other clients, such as a mobile app or
> another service, call your routes with an access token, verify it with
> [`@auth0/auth0-api-js`](https://www.npmjs.com/package/@auth0/auth0-api-js). See
> [Protecting API routes](./EXAMPLES.md#protecting-api-routes) for a copy-paste example.

**Client-side** — wrap UI in `RequireAuth` or use the conditional rendering components:

```tsx
import {
  RequireAuth,
  SignedIn,
  SignedOut,
  LoginButton,
  LogoutButton
} from '@auth0/auth0-react-router';

// redirect to login if not authenticated
function Dashboard() {
  return (
    <RequireAuth>
      <DashboardContent />
    </RequireAuth>
  );
}

// show/hide based on auth state
function Header() {
  return (
    <nav>
      <SignedIn>
        <LogoutButton />
      </SignedIn>
      <SignedOut>
        <LoginButton />
      </SignedOut>
    </nav>
  );
}
```

> **Note:** `RequireAuth`, `RequireRole`, `withAuthenticationRequired`, `SignedIn`, and `SignedOut`
> are client-only components. The server always renders HTTP 200 for the page — these components
> only control what is shown after hydration. For real server-side protection (blocking the response
> entirely) use `requireSession` or `requireUser` in the route loader, or `defineRouteAuth`
> middleware.

**Role-based access** — use `defineRouteAuth` to enforce a role at the route level.

Route files export both `handle` (read client-side by `useMatches`) and `middleware`
(server-only). Import them from separate paths to keep the client bundle free of server code:

```ts
import { defineRouteHandle } from '@auth0/auth0-react-router';
import { defineRouteAuth, auth0UserContext } from '@auth0/auth0-react-router/server';

// handle comes from the client bundle — safe in browser
export const handle = defineRouteHandle({ role: 'admin' });

// middleware comes from /server — stripped from the client bundle by React Router
export const middleware = defineRouteAuth({ role: 'admin' }).middleware;

export const loader = ({ context }) => {
  const user = context.get(auth0UserContext);
  return { user };
};
```

Both `auth0SessionContext` and `auth0UserContext` follow the same pattern — call
`context.get(key)`, not `key.get(context)`:

```ts
import {
  auth0SessionContext,
  auth0UserContext
} from '@auth0/auth0-react-router/server';

export const loader = ({ context }) => {
  const session = context.get(auth0SessionContext); // Auth0Session | null
  const user    = context.get(auth0UserContext);    // Auth0User | null
  return { user };
};
```

Requests without the required role receive a `403`. Roles are read from the
`https://auth0.com/claims/roles` claim by default; pass `rolesClaim` to override.

## Calling APIs with access tokens

Use `getAccessToken` in a loader or action to retrieve a valid access token for the current user.
If the token is expired it is silently refreshed using the refresh token before being returned.

```ts
import { getAccessToken, deleteSession } from '@auth0/auth0-react-router/server';
import { TokenError } from '@auth0/auth0-react-router/errors';

export const loader = async ({ request }) => {
  let token: string;
  try {
    token = await getAccessToken(request);
  } catch (err) {
    if (err instanceof TokenError) {
      // Refresh token missing or expired — clear the stale session and re-authenticate
      return deleteSession(request, { redirectTo: '/auth/login' });
    }
    throw err;
  }

  const data = await fetch('https://api.example.com/items', {
    headers: { Authorization: `Bearer ${token}` },
  }).then(r => r.json());

  return { data };
};
```

### Audience and scope

This SDK adds no audience or scope logic of its own. `AUTH0_AUDIENCE` and `AUTH0_SCOPE` go straight to
`@auth0/auth0-server-js`, which decides the defaults, finds the stored token and refreshes it. To get a
token for another API or scope than the session was created with, pass the options `auth0-server-js`
accepts. They are forwarded unchanged:

```ts
const token = await getAccessToken(request, {
  audience: 'https://other-api.example.com',
  scope: 'read:data',
  mergeScopes: false,
  refresh: true
});
```

| Option        | Description |
| ------------- | ----------- |
| `audience`    | Audience of the token. Defaults to the audience of the latest login. A different audience needs **Multi-Resource Refresh Token (MRRT)** enabled on the tenant, with the API in the application's MRRT policy. |
| `scope`       | Scope to request. It is **merged** with the configured `AUTH0_SCOPE`. When no scope is configured it is sent as is. |
| `mergeScopes` | Set to `false` to send **only** the scope passed in this call, without the configured scope, for a narrower token. Defaults to `true`. No effect without `scope`. |
| `refresh`     | Set to `true` to skip the stored token and exchange the refresh token. Defaults to `false`. |

A token that already covers the requested scope is served from the session, with no call to Auth0, unless
`refresh` is `true`.

> **Check what you got.** Auth0 can grant fewer scopes than requested without an error. With MRRT off it
> also ignores `audience` and returns a token for the login audience. Read the `scope` and `aud` claims of
> the returned token (or `tokenSets` from `getSession`) before relying on them. An audience that is not in
> the MRRT policy fails with `invalid_target`.

**Default scope.** The SDK does not default `AUTH0_SCOPE`. When it is unset, `auth0-server-js` requests
`openid profile email offline_access`. A scope you set is sent as is (`openid` is always added), so
include `offline_access` if you need refresh tokens.

**Errors.** Every failure is thrown as a `TokenError`. The original `auth0-server-js` error (for example
`invalid_grant`, `invalid_target`, `session_expired`) is kept as `error.cause`.

> **Upgrading.** Without `AUTH0_SCOPE`, login now requests `offline_access` (it used to request only
> `openid profile email`), so the user may see a new consent prompt and the session gets a refresh token.
> The application needs the **Refresh Token** grant, and your API needs **Allow Offline Access**.

### Token refresh prerequisites

Silent refresh only works when **all three** of the following are configured. If any are missing,
`getAccessToken` throws a `TokenError` with the message
`"The access token has expired and a refresh token was not provided"`.

1. **The requested scope includes `offline_access`** — this is already the case when `AUTH0_SCOPE`
   is unset (the `auth0-server-js` default is `openid profile email offline_access`). If you set
   your own `AUTH0_SCOPE`, include it:
   ```
   AUTH0_SCOPE=openid profile email offline_access
   ```
2. **Allow Offline Access is enabled on the API** — Auth0 Dashboard → Applications → APIs →
   select your API → Settings → enable **Allow Offline Access**.
3. **Refresh Token grant is enabled on the application** — Auth0 Dashboard → Applications →
   select your app → Settings → Advanced Settings → Grant Types → check **Refresh Token**.

### Auth0 Dashboard setup

**Registering the API** — create an API in the Auth0 Dashboard (Applications → APIs → Create API)
and use its identifier as `AUTH0_AUDIENCE`. The identifier cannot use an `.auth0.com` domain.

**Authorizing your app for user access** — when your app requests an access token with an
audience, Auth0 checks the API's access policy. In the Dashboard, open Applications → APIs → your
API → **Settings** → **Application Access Policy**. Under **User-Delegated Access**, keep **All
apps allowed** (the default for new APIs), or, with **Per-app authorization**, grant your app
access from the API's **Application Access** tab. Otherwise login fails with
`"Client is not authorized to access resource server"`. Machine-to-machine access
is set up separately and does not affect login. See
[API Access Policies for Applications](https://auth0.com/docs/get-started/apis/api-access-policies-for-applications).

You can also allow all apps for user access via the Management API:

```bash
PATCH /api/v2/resource-servers/{id}
{
  "subject_type_authorization": {
    "user": { "policy": "allow_all" }
  }
}
```

## SPA mode

SPA mode is activated automatically when `VITE_AUTH0_DOMAIN` and `VITE_AUTH0_CLIENT_ID` are both
set in your Vite environment. No `Auth0Server`, no loaders, no server session — the full OIDC flow
runs in the browser via `@auth0/auth0-spa-js`.

The same `Auth0Provider`, hooks, and components work in both modes. The provider detects the
`VITE_*` variables at render time and switches to the SPA-backed implementation internally.

**Environment variables:**

| Variable                                | Description                                                                   |
| --------------------------------------- | ----------------------------------------------------------------------------- |
| `VITE_AUTH0_DOMAIN`                     | Your Auth0 tenant domain — activates SPA mode when set alongside client ID   |
| `VITE_AUTH0_CLIENT_ID`                  | Application client ID                                                         |
| `VITE_AUTH0_REDIRECT_URI`               | Callback URL (optional — defaults to `window.location.origin`)               |
| `VITE_AUTH0_AUDIENCE`                   | API audience for RS256 access tokens (optional — see note below)             |
| `VITE_AUTH0_SCOPE`                      | OAuth scopes (optional — when unset, `auth0-spa-js` applies its default)     |
| `VITE_AUTH0_CACHE_LOCATION`             | Token cache: `memory` (default) or `localstorage`                            |
| `VITE_AUTH0_USE_REFRESH_TOKENS`         | Enable refresh tokens (optional — defaults to `true`)                        |
| `VITE_AUTH0_USE_REFRESH_TOKENS_FALLBACK`| Fall back to silent iframe SSO if refresh token is absent (optional)         |

> **API tokens** — without `VITE_AUTH0_AUDIENCE`, `getAccessToken()` returns an opaque token that
> cannot be validated by an API server. Set `VITE_AUTH0_AUDIENCE` to the identifier of your
> registered API and it returns a signed RS256 JWT instead.

### Handling the loading state

In SPA mode the SDK initialises asynchronously — `isLoading` is `true` until `auth0-spa-js`
finishes restoring the session. During this window `SignedIn`, `SignedOut`, and `RequireRole` all
render nothing to avoid a flash of incorrect UI.

Use `AuthLoading` to show a spinner or placeholder while auth state is being resolved:

```tsx
import { AuthLoading, SignedIn, SignedOut, LoginButton, LogoutButton } from '@auth0/auth0-react-router';

function Header() {
  return (
    <nav>
      <AuthLoading>
        <span>Loading...</span>
      </AuthLoading>
      <SignedIn>
        <LogoutButton />
      </SignedIn>
      <SignedOut>
        <LoginButton />
      </SignedOut>
    </nav>
  );
}
```

Without `AuthLoading`, the nav will be empty during init and then snap to the correct state once
loading completes. On fast connections the gap is imperceptible; on slow connections or cold loads
it is visible.

### Persistent sessions

By default tokens are stored in **memory** and lost on page refresh — the user has to log in again.
This is the secure default: in-memory tokens are not accessible to XSS attacks.

To persist sessions across page refreshes, three steps are required:

**1. Enable Offline Access on your Auth0 API**

Auth0 Dashboard → Applications → APIs → [your API] → Settings → **Allow Offline Access** → ON

**2. Enable the Refresh Token grant on your application**

Auth0 Dashboard → Applications → [your app] → Settings → Advanced Settings → Grant Types →
**Refresh Token** → checked

**3. Set these variables in your `.env`**

```sh
VITE_AUTH0_CACHE_LOCATION=localstorage
VITE_AUTH0_SCOPE=openid profile email offline_access
```

With this in place, `auth0-spa-js` stores the refresh token in `localStorage` and silently
exchanges it for a new access token on every page load — no login prompt needed.

> **Security note:** `localstorage` tokens are readable by any JavaScript on the page. Only use
> this if your application has strong XSS mitigations in place. When in doubt, keep the default
> `memory` cache and accept that sessions do not survive a hard refresh.

### `useUser()` returns profile fields only in SPA mode

`useUser()` works in both modes but the shape of the user object differs because the two providers
populate it from different sources.

In **RWA mode** the user comes from the server-side session, which stores the full decoded ID token.
In **SPA mode** it comes from `auth0-spa-js`'s `getUser()`, which returns UserInfo profile claims
only and strips JWT metadata automatically.

| Claim | RWA | SPA |
| ----- | --- | --- |
| `sub`, `email`, `name`, `picture` | ✅ | ✅ |
| Custom claims (e.g. roles) | ✅ | ✅ |
| `iss`, `aud`, `iat`, `exp`, `sid` | ✅ | ❌ |

If your code reads JWT metadata claims directly from `useUser()`, those fields will be `undefined`
in SPA mode. Use `useAuth0().getIdTokenClaims()` if you need the full ID token payload.

### Server helpers are not available in SPA mode

`getSession`, `requireSession`, `getUser`, `requireUser`, and `getAccessToken` are server-side
utilities that read the encrypted JWE session cookie. In a pure SPA there is no session cookie —
those helpers will always return `null` or redirect to login. Use the client-side hooks instead:

| Instead of (server) | Use (client) |
| ------------------- | ------------ |
| `getSession(request)` | `useSession()` |
| `getUser(request)` | `useUser()` |
| `getAccessToken(request)` | `useAuth0().getAccessToken()` |
| `requireSession(request)` | `RequireAuth` component |

### Auth0 Dashboard configuration notes

**Logout `returnTo`** — the URL passed to `logout({ returnTo: '...' })` must be registered in the
Auth0 Dashboard under Applications → [your app] → Settings → **Allowed Logout URLs**. Auth0
validates the URL before redirecting — an unregistered URL results in an error page after logout.

**Sign-up screen** — passing `screen_hint: "signup"` to `loginWithRedirect` shows the sign-up
form instead of the login form, but requires two things:

1. Your tenant must use **New Universal Login** (Auth0 Dashboard → Branding → Universal Login).
2. Sign-ups must be enabled on the application (Auth0 Dashboard → Applications → [your app] →
   Settings → scroll to "Application Login URI" section).

## Known limitations

- **React Router middleware** — `auth0Middleware` and `defineRouteAuth` require React Router
  ≥ 7.9.0, which introduced the middleware API. On earlier 7.x releases use the per-loader
  helpers (`getSession`, `requireSession`, etc.) instead.
- **DPoP** (sender-constrained tokens) is not supported. It is planned once the underlying
  `@auth0/auth0-server-js` foundation gains native support.
- **`AUTH0_AUDIENCE` restrictions** — the audience value cannot use an `.auth0.com` domain; Auth0
  reserves those. Use the identifier of an API you have registered in your tenant
  (Dashboard → Applications → APIs → Create API). If login fails with "Client is not authorized
  to access resource server", see [Auth0 Dashboard setup](#auth0-dashboard-setup).
- **Different `getAccessToken` options in one request, or in two tabs at once** — the session lives in
  the cookie and is only read from the incoming request, so each call starts from the same state and
  the last one to write wins. Without rotation, one call's new token set is silently lost and fetched
  again later. With refresh-token rotation enabled, every refresh returns a new refresh token, so two
  refreshes that start from the same one make the second fail with `invalid_grant`, which ends the
  session. Identical concurrent calls are de-duplicated and are safe.
- **Session cookie size** — the session holds one token set per audience and scope you request, so it
  grows with every distinct `getAccessToken` call. Browsers and servers limit the cookie header (Node
  rejects requests over 16 KB, proxies often over 8 KB), and the user then has to log in again. Request
  only the audiences and scopes you need, and trim the session in `beforeSessionSaved` if it grows.
- **Hybrid mode (both `AUTH0_*` and `VITE_*` set) is not supported** — when both sets of
  environment variables are present, `Auth0Provider` activates SPA mode but the server-side JWE
  session cookie is also present. SPA logout clears the in-browser token cache but does not clear
  the cookie, so routes guarded by `requireSession` continue to serve content after logout. Run the
  app in one mode only: set either `AUTH0_*` (SSR) or `VITE_*` (SPA) variables, not both.

## Security considerations

### Do not log session data

The SDK never writes PII or token values to any log output. Be careful not to introduce
logging in your own loaders or actions:

```ts
// ❌ avoid
export const loader = async ({ request }) => {
  const session = await getSession(request);
  console.log(session.user.email, session.tokenSets); // logs PII and credentials
};

// ✅ safe
export const loader = async ({ request }) => {
  const session = await getSession(request);
  return { user: session.user };
};
```

`AUTH0_CLIENT_SECRET` and `AUTH0_SESSION_SECRET` should never appear in logs. Treat
them like passwords — load them from environment variables and keep them out of any
debug or error output.

### Protect your secrets

- Never commit `AUTH0_CLIENT_SECRET` or `AUTH0_SESSION_SECRET` to version control. Add
  `.env` to `.gitignore` and use your deployment platform's secret management to inject
  them at runtime.
- **`AUTH0_SESSION_SECRET` rotation** — changing this value invalidates all existing
  session cookies immediately. Every logged-in user will be signed out on their next
  request. Rotate it deliberately (e.g. after a suspected compromise), not routinely.
- **`AUTH0_CLIENT_SECRET` rotation** — rotate via the Auth0 Dashboard (Applications →
  your app → Settings → Rotate Secret). Update the environment variable in your
  deployment before the old secret expires to avoid an outage.

## Feedback

### Contributing

We appreciate feedback and contribution to this repo! Before you get started, please read the following:

- [Auth0's general contribution guidelines](https://github.com/auth0/open-source-template/blob/master/GENERAL-CONTRIBUTING.md)
- [Auth0's code of conduct guidelines](https://github.com/auth0/open-source-template/blob/master/CODE-OF-CONDUCT.md)
- [This repo's contribution guide](./CONTRIBUTING.md)

### Raise an issue

To provide feedback or report a bug, please [raise an issue on our issue tracker](https://github.com/auth0/auth0-react-router/issues).

## Vulnerability Reporting

Please do not report security vulnerabilities on the public GitHub issue tracker. The [Responsible Disclosure Program](https://auth0.com/responsible-disclosure-policy) details the procedure for disclosing security issues.

## What is Auth0?

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://cdn.auth0.com/website/sdks/logos/auth0_dark_mode.png" width="150">
    <source media="(prefers-color-scheme: light)" srcset="https://cdn.auth0.com/website/sdks/logos/auth0_light_mode.png" width="150">
    <img alt="Auth0 Logo" src="https://cdn.auth0.com/website/sdks/logos/auth0_light_mode.png" width="150">
  </picture>
</p>
<p align="center">
  Auth0 is an easy to implement, adaptable authentication and authorization platform. To learn more checkout <a href="https://auth0.com/why-auth0">Why Auth0?</a>
</p>

## License

This project is licensed under the Apache License 2.0. See the [LICENSE](LICENSE) file for more info.
