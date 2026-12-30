import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Auth0Server } from '../../src/server/auth0-server.js';
import { handleLogin } from '../../src/server/handlers.js';
import { baseConfig, stubNetwork } from '../fixtures/realServerClient.js';
import type { NetworkStub } from '../fixtures/realServerClient.js';

/**
 * These tests drive the REAL auth0-server-js ServerClient (only the network is
 * stubbed) to prove the SDK adds no scope/audience logic of its own: what ends
 * up on the /authorize URL is exactly what auth0-server-js would send if it
 * were used directly.
 */

async function authorizeParams(
  config: Record<string, unknown>,
  loginOptions: Parameters<typeof handleLogin>[2] = {}
): Promise<URLSearchParams> {
  const auth0 = new Auth0Server({ ...baseConfig, ...config });
  const response = await handleLogin(
    auth0,
    new Request('http://localhost:3000/auth/login'),
    loginOptions
  );
  expect(response.status).toBe(302);
  return new URL(response.headers.get('Location') as string).searchParams;
}

describe('scope & audience come from auth0-server-js', () => {
  const originalEnv = { ...process.env };
  let network: NetworkStub;

  beforeEach(() => {
    delete process.env['AUTH0_SCOPE'];
    delete process.env['AUTH0_AUDIENCE'];
    network = stubNetwork();
  });

  afterEach(() => {
    network.restore();
    process.env = { ...originalEnv };
  });

  it("uses auth0-server-js' default scope (incl. offline_access) when none is configured", async () => {
    const params = await authorizeParams({});
    expect(params.get('scope')).toBe('openid profile email offline_access');
    expect(params.has('audience')).toBe(false);
  });

  it('sends a configured scope as-is, plus the openid that auth0-server-js enforces', async () => {
    const params = await authorizeParams({ scope: 'profile read:data' });
    expect(params.get('scope')).toBe('openid profile read:data');
  });

  it('does not add offline_access when the developer configured their own scope', async () => {
    const params = await authorizeParams({ scope: 'openid profile email' });
    expect(params.get('scope')).toBe('openid profile email');
  });

  it('reads scope and audience from env vars', async () => {
    process.env['AUTH0_SCOPE'] = 'openid read:data';
    process.env['AUTH0_AUDIENCE'] = 'https://api.example.com';
    const params = await authorizeParams({});
    expect(params.get('scope')).toBe('openid read:data');
    expect(params.get('audience')).toBe('https://api.example.com');
  });

  it('treats an empty AUTH0_SCOPE like an unset one', async () => {
    process.env['AUTH0_SCOPE'] = '';
    const params = await authorizeParams({});
    expect(params.get('scope')).toBe('openid profile email offline_access');
  });

  it('lets a per-login authorizationParams override win, as in auth0-server-js', async () => {
    const params = await authorizeParams(
      { scope: 'openid profile', audience: 'https://api.example.com' },
      {
        authorizationParams: {
          scope: 'openid admin',
          audience: 'https://other'
        }
      }
    );
    expect(params.get('scope')).toBe('openid admin');
    expect(params.get('audience')).toBe('https://other');
  });
});
