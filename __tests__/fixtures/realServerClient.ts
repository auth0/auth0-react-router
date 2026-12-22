import { vi } from 'vitest';
import type { StateData } from '@auth0/auth0-server-js';
import { Auth0Server } from '../../src/server/auth0-server.js';

/**
 * Shared harness: the REAL auth0-server-js ServerClient with the SDK's own
 * cookie stores. Only the network is stubbed (OIDC discovery + /oauth/token),
 * and every token request is recorded.
 */

export const DOMAIN = 'test.auth0.com';
export const API_1 = 'https://api.example.com';
export const API_2 = 'https://sample-api.example.com';

export const baseConfig = {
  domain: DOMAIN,
  clientId: 'test-client-id',
  clientSecret: 'test-client-secret',
  secret: 'a-secret-that-is-at-least-32-characters-long',
  appBaseUrl: 'http://localhost:3000'
};

const discovery = {
  issuer: `https://${DOMAIN}/`,
  authorization_endpoint: `https://${DOMAIN}/authorize`,
  token_endpoint: `https://${DOMAIN}/oauth/token`,
  jwks_uri: `https://${DOMAIN}/.well-known/jwks.json`,
  end_session_endpoint: `https://${DOMAIN}/v2/logout`,
  response_types_supported: ['code'],
  subject_types_supported: ['public'],
  id_token_signing_alg_values_supported: ['RS256']
};

export interface NetworkStub {
  /** Form bodies of every /oauth/token request, in order. */
  tokenRequests: URLSearchParams[];
  restore: () => void;
}

export interface NetworkStubOptions {
  /** Scope of the session's existing grant; echoed when no scope is requested. */
  grantedScope?: string;
  /** Return a Response to override the default successful token response. */
  tokenResponse?: (body: URLSearchParams, n: number) => Response | undefined;
  /** Delay (ms) before the token endpoint answers; widens concurrency windows. */
  delayMs?: number;
}

export function stubNetwork(options: NetworkStubOptions = {}): NetworkStub {
  const original = globalThis.fetch;
  const tokenRequests: URLSearchParams[] = [];
  globalThis.fetch = vi.fn(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input instanceof Request ? input.url : input);
      if (url.endsWith('/.well-known/openid-configuration')) {
        return Response.json(discovery);
      }
      if (url.endsWith('/oauth/token')) {
        const body = new URLSearchParams(String(init?.body ?? ''));
        tokenRequests.push(body);
        const n = tokenRequests.length;
        if (options.delayMs) {
          await new Promise(resolve => setTimeout(resolve, options.delayMs));
        }
        const custom = options.tokenResponse?.(body, n);
        if (custom) return custom;
        return Response.json({
          access_token: `refreshed-${n}`,
          token_type: 'Bearer',
          expires_in: 3600,
          // Auth0 answers with what was asked, or the grant's scope when none was sent.
          scope:
            body.get('scope') ?? options.grantedScope ?? 'openid profile email'
        });
      }
      throw new Error(`Unexpected fetch: ${url}`);
    }
  ) as typeof fetch;
  return { tokenRequests, restore: () => (globalThis.fetch = original) };
}

export interface SeedOptions {
  audience?: string;
  scope?: string;
  /** Seconds until the cached access token expires. */
  expiresIn?: number;
  refreshToken?: string | null;
}

/** A request carrying a real encrypted session cookie written by the SDK's own state store. */
export async function requestWithSession(
  auth0: Auth0Server,
  seed: SeedOptions = {}
): Promise<Request> {
  const jar = new Response();
  const now = Math.floor(Date.now() / 1000);
  // `as StateData`: a session without a refresh token is a case we want to build.
  const state = {
    user: { sub: 'auth0|123' },
    idToken: 'id-token',
    ...(seed.refreshToken === null
      ? {}
      : { refreshToken: seed.refreshToken ?? 'refresh-token' }),
    domain: DOMAIN,
    tokenSets: [
      {
        audience: seed.audience ?? 'default',
        accessToken: 'cached-token',
        scope: seed.scope ?? 'openid profile email',
        expiresAt: now + (seed.expiresIn ?? 3600)
      }
    ],
    internal: { sid: 'sid-1', createdAt: now }
  } as StateData;
  await auth0.stateStore.set(auth0.stateIdentifier, state, true, {
    request: new Request('http://localhost:3000/'),
    response: jar
  });
  return requestFromJar(jar);
}

export function requestFromJar(jar: Response): Request {
  const cookie = jar.headers
    .getSetCookie()
    .map(c => c.split(';')[0])
    .join('; ');
  return new Request('http://localhost:3000/', { headers: { Cookie: cookie } });
}

export function oauthError(
  status: number,
  error: string,
  description = error
): Response {
  return Response.json({ error, error_description: description }, { status });
}
