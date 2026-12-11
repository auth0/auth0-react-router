/**
 * End-to-end check of an app hosted under a sub-path, run through React
 * Router's real request handler rather than calling the SDK handlers directly.
 *
 * React Router rewrites some redirects on its own: it prepends `basename` to
 * relative redirects from loaders and actions, but not to relative redirects
 * thrown from middleware on document requests. Unit tests that call the
 * handlers directly cannot see that, so the double-prefix (/app/app/...) and
 * missing-prefix bugs only show up here.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { createRequestHandler, RouterContextProvider } from 'react-router';
import type { ServerBuild } from 'react-router';
import { handleAuth } from '../../src/server/handlers.js';
import { requireSession, _setAuth0Instance } from '../../src/server/utils.js';
import { defineRouteAuth } from '../../src/server/middleware.js';
import type { Auth0Server } from '../../src/server/auth0-server.js';

const AUTHORIZE_URL = 'https://test.auth0.com/authorize';

/**
 * Mock Auth0Server with no session. The appState passed to
 * startInteractiveLogin is handed back by completeInteractiveLogin, like the
 * real transaction cookie, so a test can walk the whole login round trip.
 */
function makeAuth0(appBaseUrl: string) {
  let appState: unknown;
  const startInteractiveLogin = vi.fn(async (opts: { appState: unknown }) => {
    appState = opts.appState;
    return new URL(AUTHORIZE_URL);
  });
  const completeInteractiveLogin = vi.fn(async () => ({ appState }));
  const logout = vi.fn(
    async () => new URL('https://test.auth0.com/v2/logout')
  );
  const auth0 = {
    serverClient: {
      getSession: vi.fn().mockResolvedValue(undefined),
      startInteractiveLogin,
      completeInteractiveLogin,
      logout
    },
    stateStore: { getCaptured: vi.fn().mockReturnValue(null) },
    config: {
      appBaseUrl,
      domain: 'test.auth0.com',
      clientId: 'abc',
      clientSecret: 'secret',
      secret: 'a-32-char-secret-xxxxxxxxxxxxxxx',
      scope: 'openid profile email'
    }
  } as unknown as Auth0Server;
  return { auth0, startInteractiveLogin, completeInteractiveLogin, logout };
}

/**
 * Minimal React Router server build with:
 *   /auth/*     resource route → handleAuth (as in the README)
 *   /dashboard  loader calls requireSession
 *   /admin      protected by defineRouteAuth middleware
 */
function makeApp({ basename, appBaseUrl }: { basename: string; appBaseUrl: string }) {
  const mocks = makeAuth0(appBaseUrl);
  _setAuth0Instance(mocks.auth0);

  const auth = ({ request }: { request: Request }) =>
    handleAuth(mocks.auth0, request);

  const build = {
    basename,
    publicPath: '/',
    assetsBuildDirectory: 'build',
    ssr: true,
    isSpaMode: false,
    prerender: [],
    routeDiscovery: { mode: 'initial' },
    future: {},
    assets: {
      url: '/manifest.js',
      version: '1',
      entry: { module: '/entry.js', imports: [] },
      routes: {}
    },
    entry: {
      module: {
        default: () =>
          new Response('<html></html>', {
            headers: { 'Content-Type': 'text/html' }
          })
      }
    },
    routes: {
      root: { id: 'root', path: '', module: { default: () => null } },
      auth: {
        id: 'auth',
        parentId: 'root',
        path: 'auth/*',
        module: { loader: auth, action: auth }
      },
      dashboard: {
        id: 'dashboard',
        parentId: 'root',
        path: 'dashboard',
        module: {
          default: () => null,
          loader: async ({ request }: { request: Request }) => {
            await requireSession(request);
            return null;
          }
        }
      },
      admin: {
        id: 'admin',
        parentId: 'root',
        path: 'admin',
        module: {
          default: () => null,
          middleware: defineRouteAuth().middleware,
          loader: () => null
        }
      }
    }
  } as unknown as ServerBuild;

  const handler = createRequestHandler(build, 'production');
  const request = (path: string, init?: RequestInit) =>
    handler(
      new Request(new URL(appBaseUrl).origin + path, init),
      new RouterContextProvider()
    );

  return { ...mocks, request };
}

afterEach(() => {
  _setAuth0Instance(undefined);
});

describe('app hosted under a sub-path (basename /app)', () => {
  const app = () =>
    makeApp({ basename: '/app', appBaseUrl: 'https://x.com/app' });

  it('requireSession in a loader redirects to /app/auth/login', async () => {
    const res = await app().request('/app/dashboard?tab=1');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(
      'https://x.com/app/auth/login?returnTo=%2Fdashboard%3Ftab%3D1'
    );
  });

  it('defineRouteAuth middleware redirects to /app/auth/login', async () => {
    const res = await app().request('/app/admin');
    expect(res.status).toBe(302);
    expect(res.headers.get('Location')).toBe(
      'https://x.com/app/auth/login?returnTo=%2Fadmin'
    );
  });

  it('defineRouteAuth middleware redirects to /app/auth/login on client navigation (.data)', async () => {
    const res = await app().request('/app/admin.data');
    const body = await res.text();
    expect(body).toContain('SingleFetchRedirect');
    expect(body).toContain('https://x.com/app/auth/login?returnTo=%2Fadmin');
  });

  it('completes the login round trip and lands on /app/dashboard, not /app/app/dashboard', async () => {
    const { request, startInteractiveLogin, completeInteractiveLogin } = app();

    // 1. Protected page → login route
    const protectedRes = await request('/app/dashboard');
    const loginUrl = new URL(protectedRes.headers.get('Location')!);

    // 2. Login route → Auth0, with a redirect_uri under the prefix
    const loginRes = await request(loginUrl.pathname + loginUrl.search);
    expect(loginRes.headers.get('Location')).toBe(AUTHORIZE_URL);
    const redirectUri =
      startInteractiveLogin.mock.calls[0][0].authorizationParams.redirect_uri;
    expect(redirectUri).toBe('https://x.com/app/auth/callback');

    // 3. Auth0 → callback; the code exchange URL must match redirect_uri
    const callbackRes = await request(
      `${new URL(redirectUri).pathname}?code=c&state=s`
    );
    const exchangeUrl = completeInteractiveLogin.mock.calls[0][0] as URL;
    expect(exchangeUrl.origin + exchangeUrl.pathname).toBe(redirectUri);
    expect(callbackRes.headers.get('Location')).toBe(
      'https://x.com/app/dashboard'
    );
  });

  it('logout returns the user to the app base URL', async () => {
    const { request, logout } = app();
    await request('/app/auth/logout', {
      method: 'POST',
      headers: { Origin: 'https://x.com' }
    });
    expect(logout).toHaveBeenCalledWith(
      { returnTo: 'https://x.com/app' },
      expect.any(Object)
    );
  });
});

describe('app hosted at the root (no basename)', () => {
  const app = () => makeApp({ basename: '/', appBaseUrl: 'https://x.com' });

  it('requireSession keeps the relative login redirect', async () => {
    const res = await app().request('/dashboard');
    expect(res.headers.get('Location')).toBe('/auth/login?returnTo=%2Fdashboard');
  });

  it('defineRouteAuth middleware keeps the relative login redirect', async () => {
    const res = await app().request('/admin');
    expect(res.headers.get('Location')).toBe('/auth/login?returnTo=%2Fadmin');
  });

  it('completes the login round trip with relative redirects', async () => {
    const { request, startInteractiveLogin } = app();
    await request('/auth/login?returnTo=%2Fdashboard');
    expect(
      startInteractiveLogin.mock.calls[0][0].authorizationParams.redirect_uri
    ).toBe('https://x.com/auth/callback');

    const callbackRes = await request('/auth/callback?code=c&state=s');
    expect(callbackRes.headers.get('Location')).toBe('/dashboard');
  });

  it('logout returns the user to the origin', async () => {
    const { request, logout } = app();
    await request('/auth/logout', {
      method: 'POST',
      headers: { Origin: 'https://x.com' }
    });
    expect(logout).toHaveBeenCalledWith(
      { returnTo: 'https://x.com' },
      expect.any(Object)
    );
  });
});
