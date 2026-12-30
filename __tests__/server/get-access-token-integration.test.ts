import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Auth0Server } from '../../src/server/auth0-server.js';
import {
  getAccessToken,
  _setAuth0Instance,
  _initRequestCookieJar,
  _drainRequestCookieJar
} from '../../src/server/utils.js';
import { TokenError } from '../../src/errors/index.js';
import {
  API_1,
  API_2,
  baseConfig,
  oauthError,
  requestFromJar,
  requestWithSession,
  stubNetwork
} from '../fixtures/realServerClient.js';
import type { NetworkStub } from '../fixtures/realServerClient.js';

/**
 * Real auth0-server-js, only the network stubbed. Covers audience forwarding,
 * the per-request cache keys, reuse after a forced refresh, and error mapping.
 */

let auth0: Auth0Server;
let network: NetworkStub;

function setup(stubOptions: Parameters<typeof stubNetwork>[0] = {}): void {
  network = stubNetwork(stubOptions);
  auth0 = new Auth0Server(baseConfig);
  _setAuth0Instance(auth0);
}

afterEach(() => {
  network?.restore();
  _setAuth0Instance(undefined);
});

describe('audience', () => {
  beforeEach(() => setup());

  it('no options: the login audience is served from the session, no token call', async () => {
    const request = await requestWithSession(auth0, { audience: API_1 });
    expect(await getAccessToken(request)).toBe('cached-token');
    expect(network.tokenRequests).toHaveLength(0);
  });

  it('another audience is exchanged with that audience on the refresh', async () => {
    const request = await requestWithSession(auth0, { audience: API_1 });
    const token = await getAccessToken(request, { audience: API_2 });
    expect(token).toBe('refreshed-1');
    expect(network.tokenRequests).toHaveLength(1);
    expect(network.tokenRequests[0]?.get('grant_type')).toBe('refresh_token');
    expect(network.tokenRequests[0]?.get('audience')).toBe(API_2);
    expect(network.tokenRequests[0]?.has('scope')).toBe(false);
  });

  it('the token is stored under that audience: the next request needs no token call', async () => {
    const first = await requestWithSession(auth0, { audience: API_1 });
    _initRequestCookieJar(first);
    await getAccessToken(first, { audience: API_2 });
    const cookies = _drainRequestCookieJar(first);

    const jar = new Response();
    for (const c of cookies) jar.headers.append('Set-Cookie', c);
    const second = requestFromJar(jar);

    expect(await getAccessToken(second, { audience: API_2 })).toBe(
      'refreshed-1'
    );
    expect(network.tokenRequests).toHaveLength(1);
  });

  it('audience + scope + refresh are all sent on the exchange', async () => {
    const request = await requestWithSession(auth0, { audience: API_1 });
    await getAccessToken(request, {
      audience: API_2,
      scope: 'read:users write:users',
      refresh: true
    });
    expect(network.tokenRequests).toHaveLength(1);
    expect(network.tokenRequests[0]?.get('audience')).toBe(API_2);
    expect(network.tokenRequests[0]?.get('scope')).toBe(
      'read:users write:users'
    );
  });

  it('the login audience asked for explicitly is still served from the session', async () => {
    const request = await requestWithSession(auth0, { audience: API_1 });
    expect(await getAccessToken(request, { audience: API_1 })).toBe(
      'cached-token'
    );
    expect(network.tokenRequests).toHaveLength(0);
  });
});

describe('per-request cache keys', () => {
  beforeEach(() => setup());

  it('does not collide when a join of the values would ("https://api"+"read:data" vs "https://api:read"+"data")', async () => {
    const request = await requestWithSession(auth0, { audience: API_1 });
    await Promise.all([
      getAccessToken(request, { audience: 'https://api', scope: 'read:data' }),
      getAccessToken(request, { audience: 'https://api:read', scope: 'data' })
    ]);
    expect(network.tokenRequests).toHaveLength(2);
  });

  it('is independent of the order the option keys were written in', async () => {
    const request = await requestWithSession(auth0);
    await Promise.all([
      getAccessToken(request, { scope: 'read:users', refresh: true }),
      getAccessToken(request, { refresh: true, scope: 'read:users' })
    ]);
    expect(network.tokenRequests).toHaveLength(1);
  });

  it('mergeScopes omitted and mergeScopes:true share one exchange; mergeScopes:false does not', async () => {
    const request = await requestWithSession(auth0);
    await Promise.all([
      getAccessToken(request, { scope: 'read:users' }),
      getAccessToken(request, { scope: 'read:users', mergeScopes: true }),
      getAccessToken(request, { scope: 'read:users', mergeScopes: false })
    ]);
    expect(network.tokenRequests).toHaveLength(2);
  });

  it('concurrent refresh:true calls with the same options share ONE exchange', async () => {
    const request = await requestWithSession(auth0);
    const tokens = await Promise.all([
      getAccessToken(request, { refresh: true }),
      getAccessToken(request, { refresh: true }),
      getAccessToken(request, { refresh: true })
    ]);
    expect(network.tokenRequests).toHaveLength(1);
    expect(new Set(tokens)).toEqual(new Set(['refreshed-1']));
  });

  it('a plain call after a forced refresh in the same request reuses the fresh token', async () => {
    const request = await requestWithSession(auth0);
    expect(await getAccessToken(request, { refresh: true })).toBe(
      'refreshed-1'
    );
    // The cookie on the request still holds the old token; the cache must not.
    expect(await getAccessToken(request)).toBe('refreshed-1');
    expect(network.tokenRequests).toHaveLength(1);
  });

  it('a forced refresh supersedes a plain result already cached in the same request', async () => {
    const request = await requestWithSession(auth0);
    expect(await getAccessToken(request)).toBe('cached-token');
    expect(await getAccessToken(request, { refresh: true })).toBe(
      'refreshed-1'
    );
    expect(await getAccessToken(request)).toBe('refreshed-1');
    expect(network.tokenRequests).toHaveLength(1);
  });

  it('a different audience after a forced refresh is not served the refreshed token', async () => {
    const request = await requestWithSession(auth0, { audience: API_1 });
    await getAccessToken(request, { refresh: true });
    await getAccessToken(request, { audience: API_2 });
    expect(network.tokenRequests).toHaveLength(2);
  });
});

describe('error mapping', () => {
  it('invalid_grant → TokenError, upstream error kept as cause', async () => {
    setup({
      tokenResponse: () =>
        oauthError(403, 'invalid_grant', 'Unknown or invalid refresh token.')
    });
    const request = await requestWithSession(auth0);
    const err = await getAccessToken(request, { refresh: true }).catch(e => e);
    expect(err).toBeInstanceOf(TokenError);
    expect(err.statusCode).toBe(401);
    // cause = the auth0-server-js error, whose own cause is the OAuth response body
    expect(err.cause).toMatchObject({
      code: 'token_by_refresh_token_error',
      statusCode: 403,
      cause: { error: 'invalid_grant' }
    });
  });

  it('invalid_target (audience not in the MRRT policy) → TokenError with the reason in cause', async () => {
    setup({
      tokenResponse: () =>
        oauthError(400, 'invalid_target', 'The audience is not allowed.')
    });
    const request = await requestWithSession(auth0, { audience: API_1 });
    const err = await getAccessToken(request, {
      audience: 'https://no-such-api.invalid.example/'
    }).catch(e => e);
    expect(err).toBeInstanceOf(TokenError);
    expect(err.cause).toMatchObject({
      code: 'token_by_refresh_token_error',
      statusCode: 400,
      cause: { error: 'invalid_target' }
    });
  });

  it('no session → TokenError, no token call', async () => {
    setup();
    const err = await getAccessToken(new Request('http://localhost:3000/'), {
      refresh: true
    }).catch(e => e);
    expect(err).toBeInstanceOf(TokenError);
    expect(err.cause).toBeInstanceOf(Error);
    expect(network.tokenRequests).toHaveLength(0);
  });

  it('expired token and no refresh token → TokenError, no token call', async () => {
    setup();
    const request = await requestWithSession(auth0, {
      expiresIn: -10,
      refreshToken: null
    });
    const err = await getAccessToken(request).catch(e => e);
    expect(err).toBeInstanceOf(TokenError);
    expect(network.tokenRequests).toHaveLength(0);
  });

  it('a failed call is not cached: the next identical call in the request tries again', async () => {
    setup({
      tokenResponse: (_b, n) =>
        n === 1 ? oauthError(500, 'server_error') : undefined
    });
    const request = await requestWithSession(auth0);
    await expect(
      getAccessToken(request, { refresh: true })
    ).rejects.toBeInstanceOf(TokenError);
    expect(await getAccessToken(request, { refresh: true })).toBe(
      'refreshed-2'
    );
    expect(network.tokenRequests).toHaveLength(2);
  });
});
