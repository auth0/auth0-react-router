import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { Auth0Server } from '../../src/server/auth0-server.js';
import { getAccessToken, _setAuth0Instance } from '../../src/server/utils.js';
import {
  baseConfig,
  requestWithSession,
  stubNetwork
} from '../fixtures/realServerClient.js';
import type { NetworkStub } from '../fixtures/realServerClient.js';

/**
 * Drives the REAL auth0-server-js ServerClient end to end (only the network is
 * stubbed) to show how `mergeScopes` / `scope` passed to our getAccessToken
 * change (a) the cache lookup and (b) the scope sent to Auth0 on refresh.
 */

const CONFIGURED_SCOPE = 'openid profile email';
const config = { ...baseConfig, scope: CONFIGURED_SCOPE };

describe('getAccessToken — scope / mergeScopes behaviour (real auth0-server-js)', () => {
  let auth0: Auth0Server;
  let network: NetworkStub;
  let tokenRequests: URLSearchParams[];

  beforeEach(() => {
    network = stubNetwork({ grantedScope: CONFIGURED_SCOPE });
    tokenRequests = network.tokenRequests;
    auth0 = new Auth0Server(config);
    _setAuth0Instance(auth0);
  });

  afterEach(() => {
    network.restore();
    _setAuth0Instance(undefined);
  });

  it('no options: serves the cached token, no call to Auth0', async () => {
    const token = await getAccessToken(await requestWithSession(auth0));
    expect(token).toBe('cached-token');
    expect(tokenRequests).toHaveLength(0);
  });

  it('scope already covered by the cached token: served from cache', async () => {
    const token = await getAccessToken(await requestWithSession(auth0), {
      scope: 'profile'
    });
    expect(token).toBe('cached-token');
    expect(tokenRequests).toHaveLength(0);
  });

  it('new scope, mergeScopes omitted (default true): refresh sends configured + call scope', async () => {
    const token = await getAccessToken(await requestWithSession(auth0), {
      scope: 'read:data'
    });
    expect(token).toBe('refreshed-1');
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]?.get('grant_type')).toBe('refresh_token');
    expect(tokenRequests[0]?.get('scope')).toBe(
      `${CONFIGURED_SCOPE} read:data`
    );
  });

  it('new scope, mergeScopes: true: same as the default', async () => {
    await getAccessToken(await requestWithSession(auth0), {
      scope: 'read:data',
      mergeScopes: true
    });
    expect(tokenRequests[0]?.get('scope')).toBe(
      `${CONFIGURED_SCOPE} read:data`
    );
  });

  it('new scope, mergeScopes: false: refresh sends ONLY the call scope', async () => {
    const token = await getAccessToken(await requestWithSession(auth0), {
      scope: 'read:data',
      mergeScopes: false
    });
    expect(token).toBe('refreshed-1');
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]?.get('scope')).toBe('read:data');
  });

  it('mergeScopes: false without a scope has no effect (configured scope used, cache hit)', async () => {
    const token = await getAccessToken(await requestWithSession(auth0), {
      mergeScopes: false
    });
    expect(token).toBe('cached-token');
    expect(tokenRequests).toHaveLength(0);
  });

  it('refresh: true without a scope refreshes and sends no scope', async () => {
    const token = await getAccessToken(await requestWithSession(auth0), {
      refresh: true
    });
    expect(token).toBe('refreshed-1');
    expect(tokenRequests).toHaveLength(1);
    expect(tokenRequests[0]?.has('scope')).toBe(false);
  });

  it('merge and non-merge calls on one request are separate token requests', async () => {
    const request = await requestWithSession(auth0);
    await Promise.all([
      getAccessToken(request, { scope: 'read:data' }),
      getAccessToken(request, { scope: 'read:data', mergeScopes: false })
    ]);
    const sent = tokenRequests.map(r => r.get('scope')).sort();
    expect(sent).toEqual(['read:data', `${CONFIGURED_SCOPE} read:data`].sort());
  });
});
