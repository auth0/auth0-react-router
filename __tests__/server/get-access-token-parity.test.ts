import { describe, it, expect, afterEach } from 'vitest';
import {
  ServerClient,
  CookieTransactionStore,
  StatelessStateStore
} from '@auth0/auth0-server-js';
import type { GetAccessTokenOptions } from '@auth0/auth0-server-js';
import { Auth0Server } from '../../src/server/auth0-server.js';
import { ReactRouterCookieHandler } from '../../src/server/cookie-handler.js';
import type { StoreOptions } from '../../src/server/cookie-handler.js';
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
 * Parity: for the same session and the same options, our getAccessToken must
 * cause exactly the same requests to Auth0, return the same token / fail the
 * same way, and leave the same session as a RAW auth0-server-js ServerClient.
 * Anything else means the SDK is adding logic of its own.
 */

const STATE_ID = '__a0_session';

function rawClient(scope?: string) {
  const handler = new ReactRouterCookieHandler();
  return new ServerClient<StoreOptions>({
    domain: baseConfig.domain,
    clientId: baseConfig.clientId,
    clientSecret: baseConfig.clientSecret,
    authorizationParams: {
      audience: API_1,
      ...(scope ? { scope } : {})
    },
    transactionStore: new CookieTransactionStore(
      { secret: baseConfig.secret },
      handler
    ),
    stateStore: new StatelessStateStore({ secret: baseConfig.secret }, handler),
    stateIdentifier: STATE_ID
  });
}

interface Outcome {
  token?: string;
  errorClass?: string;
  causeClass?: string;
  tokenRequests: Record<string, string>[];
  /** The session left behind (expiry stripped: it depends on the clock). */
  session: unknown;
}

async function readSession(
  auth0: Auth0Server,
  jar: Response,
  fallback: Request
) {
  const cookies = jar.headers.getSetCookie();
  const request = cookies.length ? requestFromJar(jar) : fallback;
  const data = await auth0.stateStore.get(STATE_ID, {
    request,
    response: new Response()
  });
  return data
    ? {
        refreshToken: data.refreshToken,
        tokenSets: data.tokenSets.map(({ expiresAt: _e, ...rest }) => rest)
      }
    : null;
}

async function runRaw(
  auth0: Auth0Server,
  scope: string | undefined,
  options: GetAccessTokenOptions | undefined,
  network: NetworkStub,
  request: Request
): Promise<Outcome> {
  const jar = new Response();
  const store = { request, response: jar };
  const client = rawClient(scope);
  const out: Outcome = { tokenRequests: [], session: null };
  try {
    const ts = options
      ? await client.getAccessToken(options, store)
      : await client.getAccessToken(store);
    out.token = ts.accessToken;
  } catch (err) {
    out.errorClass = (err as Error).constructor.name;
  }
  out.tokenRequests = network.tokenRequests.map(r => Object.fromEntries(r));
  out.session = await readSession(auth0, jar, request);
  return out;
}

async function runSdk(
  auth0: Auth0Server,
  options: GetAccessTokenOptions | undefined,
  network: NetworkStub,
  request: Request
): Promise<Outcome> {
  _initRequestCookieJar(request);
  const out: Outcome = { tokenRequests: [], session: null };
  try {
    out.token = await getAccessToken(request, options);
  } catch (err) {
    expect(err).toBeInstanceOf(TokenError);
    // our error wraps exactly the error raw server-js throws
    out.errorClass = ((err as TokenError).cause as Error).constructor.name;
  }
  out.tokenRequests = network.tokenRequests.map(r => Object.fromEntries(r));
  const jar = new Response();
  for (const c of _drainRequestCookieJar(request))
    jar.headers.append('Set-Cookie', c);
  out.session = await readSession(auth0, jar, request);
  return out;
}

const OPTION_SETS: Array<[string, GetAccessTokenOptions | undefined]> = [
  ['no options', undefined],
  ['scope already covered', { scope: 'profile' }],
  ['scope', { scope: 'read:users' }],
  ['scope + mergeScopes:true', { scope: 'read:users', mergeScopes: true }],
  ['scope + mergeScopes:false', { scope: 'read:users', mergeScopes: false }],
  ['mergeScopes:false without scope', { mergeScopes: false }],
  ['refresh', { refresh: true }],
  ['scope + refresh', { scope: 'read:users write:users', refresh: true }],
  [
    'narrow scope + mergeScopes:false + refresh',
    { scope: 'openid', mergeScopes: false, refresh: true }
  ],
  ['login audience', { audience: API_1 }],
  ['other audience', { audience: API_2 }],
  ['other audience + scope', { audience: API_2, scope: 'read:users' }],
  [
    'other audience + scope + refresh',
    { audience: API_2, scope: 'read:users write:users', refresh: true }
  ],
  ['unknown scope + refresh', { scope: 'delete:users', refresh: true }]
];

describe.each([
  ['no configured scope', undefined],
  ['configured scope', 'openid profile email offline_access']
])('parity with raw auth0-server-js — %s', (_label, configured) => {
  let network: NetworkStub;

  afterEach(() => {
    network?.restore();
    _setAuth0Instance(undefined);
  });

  async function compare(
    options: GetAccessTokenOptions | undefined,
    stub: Parameters<typeof stubNetwork>[0] = {},
    seed: Parameters<typeof requestWithSession>[1] = { audience: API_1 }
  ) {
    const auth0 = new Auth0Server({
      ...baseConfig,
      audience: API_1,
      ...(configured ? { scope: configured } : {})
    });
    _setAuth0Instance(auth0);

    network = stubNetwork(stub);
    const raw = await runRaw(
      auth0,
      configured,
      options,
      network,
      await requestWithSession(auth0, seed)
    );
    network.restore();

    network = stubNetwork(stub);
    const sdk = await runSdk(
      auth0,
      options,
      network,
      await requestWithSession(auth0, seed)
    );
    network.restore();
    return { raw, sdk };
  }

  it.each(OPTION_SETS)('%s', async (_name, options) => {
    const { raw, sdk } = await compare(options);
    expect(sdk.tokenRequests).toEqual(raw.tokenRequests);
    expect(sdk.token).toBe(raw.token);
    expect(sdk.errorClass).toBe(raw.errorClass);
    expect(sdk.session).toEqual(raw.session);
  });

  it('expired access token, no options', async () => {
    const { raw, sdk } = await compare(
      undefined,
      {},
      { audience: API_1, expiresIn: -10 }
    );
    expect(raw.tokenRequests).toHaveLength(1); // it really refreshed
    expect(sdk.tokenRequests).toEqual(raw.tokenRequests);
    expect(sdk.token).toBe(raw.token);
    expect(sdk.session).toEqual(raw.session);
  });

  it('Auth0 rejects the refresh (invalid_grant): same request, same failure', async () => {
    const stub = { tokenResponse: () => oauthError(403, 'invalid_grant') };
    const { raw, sdk } = await compare({ refresh: true }, stub);
    expect(raw.errorClass).toBe('TokenByRefreshTokenError');
    expect(sdk.errorClass).toBe(raw.errorClass);
    expect(sdk.tokenRequests).toEqual(raw.tokenRequests);
  });

  it('no refresh token and an expired token: same failure, no request', async () => {
    const { raw, sdk } = await compare(
      undefined,
      {},
      { audience: API_1, expiresIn: -10, refreshToken: null }
    );
    expect(raw.errorClass).toBe('TokenByRefreshTokenError');
    expect(sdk.errorClass).toBe(raw.errorClass);
    expect(sdk.tokenRequests).toEqual([]);
  });
});
