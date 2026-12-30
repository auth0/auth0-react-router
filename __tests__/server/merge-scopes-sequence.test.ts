import { describe, it, expect, afterEach } from 'vitest';
import { Auth0Server } from '../../src/server/auth0-server.js';
import {
  getAccessToken,
  _setAuth0Instance,
  _initRequestCookieJar,
  _drainRequestCookieJar
} from '../../src/server/utils.js';
import type { GetAccessTokenCallOptions } from '../../src/server/utils.js';
import {
  API_1,
  baseConfig,
  requestWithSession,
  stubNetwork
} from '../fixtures/realServerClient.js';
import type { NetworkStub } from '../fixtures/realServerClient.js';

/**
 * Replays the tenant "group H" sequence (configured scope, mergeScopes,
 * refresh) across SEPARATE requests, with the session cookie carried from one
 * request to the next, against the real auth0-server-js. Two tenant behaviours
 * are emulated at the token endpoint:
 *
 *  - MRRT on : a refresh grants the requested scopes that the API policy allows
 *              (none requested = everything the policy allows).
 *  - MRRT off: a refresh only ever grants scopes inside the login grant, and
 *              grants nothing (no scope claim) when none of them were requested.
 */

const BASE = 'openid profile email offline_access';
const POLICY = ['read:users', 'write:users'];
const split = (s: string | null) => (s ? s.split(/\s+/).filter(Boolean) : []);

function mrrtOn(requested: string | null): string | undefined {
  const allowed = [...split(BASE), ...POLICY];
  const granted =
    requested === null
      ? allowed
      : split(requested).filter(s => allowed.includes(s));
  return granted.length ? granted.join(' ') : undefined;
}
function mrrtOff(requested: string | null): string | undefined {
  const loginGrant = split(BASE);
  const granted =
    requested === null
      ? loginGrant
      : split(requested).filter(s => loginGrant.includes(s));
  return granted.length ? granted.join(' ') : undefined;
}

function parseCookie(setCookie: string): {
  name: string;
  value: string;
  remove: boolean;
} {
  const [pair = '', ...attrs] = setCookie.split(';');
  const eq = pair.indexOf('=');
  const remove = attrs.some(
    a => /^\s*max-age=0\s*$/i.test(a) || /^\s*expires=.*1970/i.test(a)
  );
  return { name: pair.slice(0, eq), value: pair.slice(eq + 1), remove };
}

class Browser {
  private cookies = new Map<string, string>();
  private lastSeen = 0;
  constructor(
    private network: NetworkStub,
    seed: Request
  ) {
    for (const c of (seed.headers.get('Cookie') ?? '').split('; ')) {
      const eq = c.indexOf('=');
      if (eq > 0) this.cookies.set(c.slice(0, eq), c.slice(eq + 1));
    }
  }

  /** One HTTP request with the given getAccessToken options. */
  async request(options?: GetAccessTokenCallOptions) {
    const cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const request = new Request('http://localhost:3000/', {
      headers: { Cookie: cookie }
    });
    _initRequestCookieJar(request);
    const token = await getAccessToken(request, options);
    for (const sc of _drainRequestCookieJar(request)) {
      const c = parseCookie(sc);
      if (c.remove) this.cookies.delete(c.name);
      else this.cookies.set(c.name, c.value);
    }
    const sent = this.network.tokenRequests
      .slice(this.lastSeen)
      .map(r => r.get('scope'));
    this.lastSeen = this.network.tokenRequests.length;
    return { token, sent };
  }
}

describe.each([
  ['MRRT on', mrrtOn],
  ['MRRT off', mrrtOff]
] as const)(
  'group H sequence — %s (real auth0-server-js, emulated tenant)',
  (label, grant) => {
    let network: NetworkStub;
    afterEach(() => {
      network?.restore();
      _setAuth0Instance(undefined);
    });

    async function start() {
      network = stubNetwork({
        tokenResponse: (body, n) =>
          Response.json({
            access_token: `t${n}`,
            token_type: 'Bearer',
            expires_in: 3600,
            ...(grant(body.get('scope'))
              ? { scope: grant(body.get('scope')) }
              : {})
          })
      });
      const auth0 = new Auth0Server({
        ...baseConfig,
        audience: API_1,
        scope: BASE
      });
      _setAuth0Instance(auth0);
      return new Browser(
        network,
        await requestWithSession(auth0, { audience: API_1, scope: BASE })
      );
    }

    it('H1/H2/H3 send merged, merged, then the call scope alone', async () => {
      const b = await start();
      expect(
        (await b.request({ scope: 'read:users', refresh: true })).sent
      ).toEqual([`${BASE} read:users`]);
      expect(
        (
          await b.request({
            scope: 'read:users',
            mergeScopes: true,
            refresh: true
          })
        ).sent
      ).toEqual([`${BASE} read:users`]);
      expect(
        (
          await b.request({
            scope: 'read:users',
            mergeScopes: false,
            refresh: true
          })
        ).sent
      ).toEqual(['read:users']);
    });

    it('H5 sends openid alone', async () => {
      const b = await start();
      await b.request({ scope: 'read:users', refresh: true });
      await b.request({
        scope: 'read:users',
        mergeScopes: false,
        refresh: true
      });
      expect(
        (
          await b.request({
            scope: 'openid',
            mergeScopes: false,
            refresh: true
          })
        ).sent
      ).toEqual(['openid']);
    });

    it('H6 plain call after the narrow openid refresh refreshes once, with no scope sent', async () => {
      const b = await start();
      await b.request({ scope: 'read:users', refresh: true });
      await b.request({
        scope: 'read:users',
        mergeScopes: false,
        refresh: true
      });
      await b.request({ scope: 'openid', mergeScopes: false, refresh: true });
      expect((await b.request()).sent).toEqual([null]);
      // and it is served from the session afterwards
      expect((await b.request()).sent).toEqual([]);
    });

    it('H4 plain call after the narrower read:users refresh', async () => {
      const b = await start();
      await b.request({ scope: 'read:users', refresh: true });
      await b.request({
        scope: 'read:users',
        mergeScopes: false,
        refresh: true
      });
      const { sent } = await b.request();
      // MRRT on: the login token survives, so 0 calls. MRRT off: the H1/H2 refresh
      // was granted exactly the login scope, so it REPLACED the login token and the
      // narrow H3 token then replaced that one; nothing covers the configured scope,
      // so the plain call has to refresh (no scope sent).
      expect(sent).toEqual(label === 'MRRT on' ? [] : [null]);
    });
  }
);
