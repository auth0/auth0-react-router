import { describe, it, expect, vi } from 'vitest';
import {
  MissingTransactionError,
  BackchannelLogoutError
} from '@auth0/auth0-server-js';
import {
  handleLogin,
  handleCallback,
  handleLogout,
  handleBackchannelLogout,
  handleAuth,
  stripIdTokenClaims
} from '../../src/server/handlers.js';
import { Auth0Server } from '../../src/server/auth0-server.js';
import { CallbackError } from '../../src/errors/index.js';

const BASE_CONFIG = {
  domain: 'test.auth0.com',
  clientId: 'abc',
  clientSecret: 'secret',
  secret: 'a-secret-that-is-at-least-32-characters-long',
  appBaseUrl: 'http://localhost:3000'
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

function makeRequest(
  url: string,
  options: RequestInit & { formData?: Record<string, string> } = {}
): Request {
  if (options.formData) {
    const body = new URLSearchParams(options.formData).toString();
    return new Request(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    });
  }
  return new Request(url, options);
}

/**
 * Creates a mock Auth0Server. Pass overrides to replace specific serverClient methods.
 */
function makeAuth0(
  overrides: Partial<{
    startInteractiveLogin: ReturnType<typeof vi.fn>;
    completeInteractiveLogin: ReturnType<typeof vi.fn>;
    logout: ReturnType<typeof vi.fn>;
    handleBackchannelLogout: ReturnType<typeof vi.fn>;
    appBaseUrl: string | undefined;
    onCallback: ReturnType<typeof vi.fn>;
    capturedSession: object | null;
  }> = {}
): Auth0Server {
  return {
    serverClient: {
      startInteractiveLogin:
        overrides.startInteractiveLogin ??
        vi
          .fn()
          .mockResolvedValue(
            new URL('https://test.auth0.com/authorize?client_id=abc')
          ),
      completeInteractiveLogin:
        overrides.completeInteractiveLogin ??
        vi.fn().mockResolvedValue({ appState: { returnTo: '/dashboard' } }),
      logout:
        overrides.logout ??
        vi
          .fn()
          .mockResolvedValue(
            new URL('https://test.auth0.com/v2/logout?client_id=abc')
          ),
      handleBackchannelLogout:
        overrides.handleBackchannelLogout ??
        vi.fn().mockResolvedValue(undefined)
    },
    stateStore: {
      getCaptured: vi.fn().mockReturnValue(overrides.capturedSession ?? null)
    },
    onCallback: overrides.onCallback,
    config: {
      appBaseUrl: 'appBaseUrl' in overrides ? overrides.appBaseUrl : 'http://localhost:3000',
      domain: 'test.auth0.com',
      clientId: 'abc',
      clientSecret: 'secret',
      secret: 'a-32-char-secret-xxxxxxxxxxxxxxx',
      scope: 'openid profile email'
    }
  } as unknown as Auth0Server;
}

// ─── handleLogin ──────────────────────────────────────────────────────────────

describe('handleLogin', () => {
  it('returns a 302 redirect to the Auth0 authorization URL', async () => {
    const auth0 = makeAuth0();
    const response = await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login')
    );
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(
      'https://test.auth0.com/authorize?client_id=abc'
    );
  });

  it('passes returnTo from options as appState', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(auth0, makeRequest('http://localhost:3000/auth/login'), {
      returnTo: '/profile'
    });

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/profile' } }),
      expect.any(Object)
    );
  });

  it('reads returnTo from the request URL query string', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=/settings')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/settings' } }),
      expect.any(Object)
    );
  });

  it('defaults returnTo to / when not provided anywhere', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(auth0, makeRequest('http://localhost:3000/auth/login'));

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('option returnTo takes precedence over query string returnTo', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=/from-query'),
      { returnTo: '/from-options' }
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/from-options' } }),
      expect.any(Object)
    );
  });

  it('passes authorizationParams through to startInteractiveLogin', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(auth0, makeRequest('http://localhost:3000/auth/login'), {
      authorizationParams: { prompt: 'login', screen_hint: 'signup' }
    });

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        authorizationParams: expect.objectContaining({ prompt: 'login', screen_hint: 'signup' })
      }),
      expect.any(Object)
    );
  });

  it('always passes redirect_uri derived from appBaseUrl to startInteractiveLogin', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(auth0, makeRequest('http://localhost:3000/auth/login'));

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        authorizationParams: expect.objectContaining({
          redirect_uri: 'http://localhost:3000/auth/callback'
        })
      }),
      expect.any(Object)
    );
  });

  it('infers redirect_uri from the request origin when appBaseUrl is not configured', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin, appBaseUrl: undefined });

    await handleLogin(auth0, makeRequest('https://myapp.com/auth/login'));

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({
        authorizationParams: expect.objectContaining({
          redirect_uri: 'https://myapp.com/auth/callback'
        })
      }),
      expect.any(Object)
    );
  });

  it('ignores an absolute returnTo from the query string and falls back to /', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=https://evil.com')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('ignores a protocol-relative returnTo from the query string and falls back to /', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=//evil.com')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('ignores a backslash-prefixed returnTo from the query string and falls back to /', async () => {
    // Browsers normalize /\evil.com to //evil.com (protocol-relative), enabling open redirect.
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=%2F%5Cevil.com')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('ignores a tab-character returnTo (control-character bypass) and falls back to /', async () => {
    // %09 is a TAB character. After URL-decoding, searchParams.get returns
    // "/<TAB>/evil.com". Browsers strip the TAB in Location headers producing
    // "//evil.com" — a protocol-relative open redirect.
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=/%09/evil.com')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('ignores an absolute options.returnTo and falls back to /', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(auth0, makeRequest('http://localhost:3000/auth/login'), {
      returnTo: 'https://evil.com'
    });

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('ignores a LF-character returnTo (control-character bypass) and falls back to /', async () => {
    // %0a is a LF character. After URL-decoding, searchParams.get returns
    // "/<LF>/evil.com". The WHATWG URL parser strips the raw LF, producing
    // "//evil.com" — a protocol-relative open redirect.
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=/%0a/evil.com')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('ignores a CR-character returnTo (control-character bypass) and falls back to /', async () => {
    // %0d is a CR character, stripped by the WHATWG URL parser in the same
    // way as TAB and LF.
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=/%0d/evil.com')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('ignores a tab-backslash returnTo variant and falls back to /', async () => {
    // %09 (TAB) followed by backslash (%5C): the URL parser strips the TAB
    // and normalises the backslash to /, producing //evil.com.
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login?returnTo=/%09%5Cevil.com')
    );

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/' } }),
      expect.any(Object)
    );
  });

  it('copies Set-Cookie headers from the transaction store onto the redirect', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockImplementation(async (_opts, storeOptions) => {
        storeOptions.response.headers.append(
          'Set-Cookie',
          '__a0_tx=txvalue; HttpOnly; Path=/'
        );
        return new URL('https://test.auth0.com/authorize');
      });
    const auth0 = makeAuth0({ startInteractiveLogin });

    const response = await handleLogin(
      auth0,
      makeRequest('http://localhost:3000/auth/login')
    );

    expect(response.headers.getSetCookie()).toContain(
      '__a0_tx=txvalue; HttpOnly; Path=/'
    );
  });
});

// ─── handleCallback ───────────────────────────────────────────────────────────

describe('handleCallback', () => {
  it('returns a 302 redirect to appState.returnTo on success', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '/dashboard' } })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/dashboard');
  });

  it('falls back to options.returnTo when appState has no returnTo', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: undefined })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz'),
      { returnTo: '/fallback' }
    );

    expect(response.headers.get('Location')).toBe('/fallback');
  });

  it('falls back to / when neither appState nor options provide returnTo', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: undefined })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.headers.get('Location')).toBe('/');
  });

  it('accepts a valid relative appState.returnTo and redirects to it', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '/dashboard' } })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.headers.get('Location')).toBe('/dashboard');
  });

  it('ignores an absolute options.returnTo and falls back to /', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: undefined })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz'),
      { returnTo: 'https://evil.com' }
    );

    expect(response.headers.get('Location')).toBe('/');
  });

  it('ignores a tab-character appState.returnTo (control-character bypass) and falls back to /', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '/\x09/evil.com' } })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.headers.get('Location')).toBe('/');
  });

  it('ignores a LF-character appState.returnTo (control-character bypass) and falls back to /', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '/\x0a/evil.com' } })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.headers.get('Location')).toBe('/');
  });

  it('ignores a CR-character appState.returnTo and falls back to /', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '/\x0d/evil.com' } })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.headers.get('Location')).toBe('/');
  });

  it('ignores a tab-backslash appState.returnTo variant and falls back to /', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '/\x09\\evil.com' } })
    });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.headers.get('Location')).toBe('/');
  });

  it('copies Set-Cookie headers from the session store onto the redirect', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockImplementation(async (_url, storeOptions) => {
        storeOptions.response.headers.append(
          'Set-Cookie',
          '__a0_session=s1; HttpOnly; Path=/'
        );
        return { appState: { returnTo: '/' } };
      });
    const auth0 = makeAuth0({ completeInteractiveLogin });

    const response = await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(response.headers.getSetCookie()).toContain(
      '__a0_session=s1; HttpOnly; Path=/'
    );
  });

  it('calls onCallback with the captured session after a successful callback', async () => {
    const onCallback = vi.fn().mockResolvedValue(undefined);
    const capturedSession = { user: { sub: 'auth0|1' }, tokenSets: [], domain: 'test.auth0.com' };
    const auth0 = makeAuth0({ onCallback, capturedSession });

    await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(onCallback).toHaveBeenCalledWith(capturedSession);
  });

  it('does not call onCallback when no hook is configured', async () => {
    const auth0 = makeAuth0({ capturedSession: { user: { sub: 'auth0|1' }, tokenSets: [], domain: 'test.auth0.com' } });

    await expect(
      handleCallback(auth0, makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz'))
    ).resolves.not.toThrow();
  });

  it('throws CallbackError when the transaction is missing', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockRejectedValue(new MissingTransactionError())
    });

    await expect(
      handleCallback(
        auth0,
        makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
      )
    ).rejects.toThrow(CallbackError);
  });

  it('CallbackError for missing transaction has an actionable message', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockRejectedValue(new MissingTransactionError())
    });

    await expect(
      handleCallback(
        auth0,
        makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
      )
    ).rejects.toThrow('/auth/login');
  });

  it('throws CallbackError for other completeInteractiveLogin errors', async () => {
    const auth0 = makeAuth0({
      completeInteractiveLogin: vi
        .fn()
        .mockRejectedValue(new Error('token exchange failed'))
    });

    await expect(
      handleCallback(
        auth0,
        makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
      )
    ).rejects.toThrow(CallbackError);
  });

  it('upgrades http to https when appBaseUrl is https and request arrives over http (TLS-terminating proxy)', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: { returnTo: '/' } });
    const auth0 = makeAuth0({
      completeInteractiveLogin,
      appBaseUrl: 'https://myapp.com'
    });

    await handleCallback(
      auth0,
      makeRequest('http://myapp.com/auth/callback?code=abc&state=xyz')
    );

    const receivedUrl: URL = completeInteractiveLogin.mock.calls[0][0];
    expect(receivedUrl.protocol).toBe('https:');
    expect(receivedUrl.pathname).toBe('/auth/callback');
    expect(receivedUrl.searchParams.get('code')).toBe('abc');
    expect(receivedUrl.searchParams.get('state')).toBe('xyz');
  });

  // https://github.com/auth0/auth0-react-router/issues/123
  it('uses the appBaseUrl host when a proxy rewrites the Host header', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: { returnTo: '/' } });
    const auth0 = makeAuth0({
      completeInteractiveLogin,
      appBaseUrl: 'https://public.example.azurefd.net'
    });

    await handleCallback(
      auth0,
      makeRequest(
        'https://internal.example.azurecontainerapps.io/auth/callback?code=abc&state=xyz'
      )
    );

    const receivedUrl: URL = completeInteractiveLogin.mock.calls[0][0];
    expect(receivedUrl.href).toBe(
      'https://public.example.azurefd.net/auth/callback?code=abc&state=xyz'
    );
  });

  it('uses the appBaseUrl port when the request arrives on a different port', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: { returnTo: '/' } });
    const auth0 = makeAuth0({
      completeInteractiveLogin,
      appBaseUrl: 'https://myapp.com'
    });

    await handleCallback(
      auth0,
      makeRequest('http://myapp.com:3000/auth/callback?code=abc&state=xyz')
    );

    const receivedUrl: URL = completeInteractiveLogin.mock.calls[0][0];
    expect(receivedUrl.href).toBe(
      'https://myapp.com/auth/callback?code=abc&state=xyz'
    );
  });

  it('matches the redirect_uri that handleLogin sent to /authorize', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: { returnTo: '/' } });
    const auth0 = makeAuth0({
      startInteractiveLogin,
      completeInteractiveLogin,
      appBaseUrl: 'https://public.example.azurefd.net'
    });

    await handleLogin(
      auth0,
      makeRequest('http://internal.example.azurecontainerapps.io:8080/auth/login')
    );
    await handleCallback(
      auth0,
      makeRequest(
        'http://internal.example.azurecontainerapps.io:8080/auth/callback?code=abc'
      )
    );

    const authorizeRedirectUri =
      startInteractiveLogin.mock.calls[0][0].authorizationParams.redirect_uri;
    const receivedUrl: URL = completeInteractiveLogin.mock.calls[0][0];
    receivedUrl.search = '';
    expect(receivedUrl.href).toBe(authorizeRedirectUri);
  });

  it('keeps the appBaseUrl host when the request path starts with //', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: { returnTo: '/' } });
    const auth0 = makeAuth0({
      completeInteractiveLogin,
      appBaseUrl: 'https://myapp.com'
    });

    await handleCallback(
      auth0,
      makeRequest('https://myapp.com//evil.com/auth/callback?code=abc')
    );

    const receivedUrl: URL = completeInteractiveLogin.mock.calls[0][0];
    expect(receivedUrl.host).toBe('myapp.com');
  });

  it('does not alter the callback URL when appBaseUrl is not configured', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: { returnTo: '/' } });
    const auth0 = makeAuth0({
      completeInteractiveLogin,
      appBaseUrl: undefined
    });

    await handleCallback(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    const receivedUrl: URL = completeInteractiveLogin.mock.calls[0][0];
    expect(receivedUrl.protocol).toBe('http:');
    expect(receivedUrl.href).toBe(
      'http://localhost:3000/auth/callback?code=abc&state=xyz'
    );
  });
});

// ─── handleLogout ─────────────────────────────────────────────────────────────

describe('handleLogout', () => {
  it('returns a 302 redirect to the Auth0 logout URL on POST', async () => {
    const auth0 = makeAuth0();
    const request = makeRequest('http://localhost:3000/auth/logout', {
      method: 'POST'
    });

    const response = await handleLogout(auth0, request);

    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe(
      'https://test.auth0.com/v2/logout?client_id=abc'
    );
  });

  it('returns 405 for a GET request', async () => {
    const auth0 = makeAuth0();
    const request = makeRequest('http://localhost:3000/auth/logout', {
      method: 'GET'
    });

    const response = await handleLogout(auth0, request);

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
  });

  it('returns 405 for methods other than POST', async () => {
    const auth0 = makeAuth0();

    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      const response = await handleLogout(
        auth0,
        makeRequest('http://localhost:3000/auth/logout', { method })
      );
      expect(response.status).toBe(405);
    }
  });

  it('does not call serverClient.logout for non-POST requests', async () => {
    const logoutFn = vi.fn();
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout', { method: 'GET' })
    );

    expect(logoutFn).not.toHaveBeenCalled();
  });

  it('passes options.returnTo to serverClient.logout', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout', { method: 'POST' }),
      { returnTo: 'https://myapp.com/goodbye' }
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'https://myapp.com/goodbye' },
      expect.any(Object)
    );
  });

  it('reads a relative returnTo from the request query string and resolves it against the app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=%2Fsigned-out', {
        method: 'POST'
      })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000/signed-out' },
      expect.any(Object)
    );
  });

  it('options.returnTo takes precedence over the query string', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=%2Ffrom-query', {
        method: 'POST'
      }),
      { returnTo: 'https://myapp.com/explicit' }
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'https://myapp.com/explicit' },
      expect.any(Object)
    );
  });

  it('defaults returnTo to the app base URL origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout', { method: 'POST' })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('infers returnTo from the request origin when appBaseUrl is not configured', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn, appBaseUrl: undefined });

    await handleLogout(
      auth0,
      makeRequest('https://myapp.com/auth/logout', { method: 'POST' })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'https://myapp.com' },
      expect.any(Object)
    );
  });

  it('copies Set-Cookie headers (cleared session) onto the redirect', async () => {
    const logoutFn = vi.fn().mockImplementation(async (_opts, storeOptions) => {
      storeOptions.response.headers.append(
        'Set-Cookie',
        '__a0_session=; Max-Age=0; Path=/'
      );
      return new URL('https://test.auth0.com/v2/logout');
    });
    const auth0 = makeAuth0({ logout: logoutFn });

    const response = await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout', { method: 'POST' })
    );

    expect(response.headers.getSetCookie()).toContain(
      '__a0_session=; Max-Age=0; Path=/'
    );
  });

  it('ignores an absolute returnTo query param (e.g. https://evil.com) and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest(
        'http://localhost:3000/auth/logout?returnTo=https%3A%2F%2Fevil.com',
        { method: 'POST' }
      )
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('ignores a javascript: returnTo query param and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest(
        'http://localhost:3000/auth/logout?returnTo=javascript%3Aalert(1)',
        { method: 'POST' }
      )
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('ignores a backslash-prefixed returnTo query param and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=%2F%5Cevil.com', {
        method: 'POST'
      })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('ignores a malformed returnTo query param and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=not-a-url', {
        method: 'POST'
      })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('ignores a tab-character returnTo query param (control-character bypass) and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=/%09/evil.com', {
        method: 'POST'
      })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('ignores a LF-character returnTo query param (control-character bypass) and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=/%0a/evil.com', {
        method: 'POST'
      })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('ignores a CR-character returnTo query param (control-character bypass) and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=/%0d/evil.com', {
        method: 'POST'
      })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });

  it('ignores a tab-backslash returnTo query param variant and falls back to app origin', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/logout?returnTo=/%09%5Cevil.com', {
        method: 'POST'
      })
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'http://localhost:3000' },
      expect.any(Object)
    );
  });
});

// ─── handleBackchannelLogout ──────────────────────────────────────────────────

describe('handleBackchannelLogout', () => {
  it('returns 405 for non-POST requests', async () => {
    const auth0 = makeAuth0();
    const request = makeRequest(
      'http://localhost:3000/auth/logout/backchannel',
      { method: 'GET' }
    );

    const response = await handleBackchannelLogout(auth0, request);

    expect(response.status).toBe(405);
    expect(response.headers.get('Allow')).toBe('POST');
  });

  it('returns 204 when the logout token is valid', async () => {
    const auth0 = makeAuth0();
    const request = makeRequest(
      'http://localhost:3000/auth/logout/backchannel',
      {
        formData: { logout_token: 'valid.jwt.token' }
      }
    );

    const response = await handleBackchannelLogout(auth0, request);

    expect(response.status).toBe(204);
  });

  it('passes the logout_token to serverClient.handleBackchannelLogout', async () => {
    const handleBackchannelLogoutFn = vi.fn().mockResolvedValue(undefined);
    const auth0 = makeAuth0({
      handleBackchannelLogout: handleBackchannelLogoutFn
    });

    const request = makeRequest(
      'http://localhost:3000/auth/logout/backchannel',
      {
        formData: { logout_token: 'my.jwt.token' }
      }
    );

    await handleBackchannelLogout(auth0, request);

    expect(handleBackchannelLogoutFn).toHaveBeenCalledWith(
      'my.jwt.token',
      expect.any(Object)
    );
  });

  it('returns 400 when logout_token is missing from the body', async () => {
    const auth0 = makeAuth0();
    const request = makeRequest(
      'http://localhost:3000/auth/logout/backchannel',
      {
        formData: {}
      }
    );

    const response = await handleBackchannelLogout(auth0, request);

    expect(response.status).toBe(400);
  });

  it('returns 400 when BackchannelLogoutError is thrown', async () => {
    const auth0 = makeAuth0({
      handleBackchannelLogout: vi
        .fn()
        .mockRejectedValue(new BackchannelLogoutError('invalid token'))
    });

    const request = makeRequest(
      'http://localhost:3000/auth/logout/backchannel',
      {
        formData: { logout_token: 'bad.token' }
      }
    );

    const response = await handleBackchannelLogout(auth0, request);

    expect(response.status).toBe(400);
  });

  it('returns 400 when token verification fails with a generic error', async () => {
    const auth0 = makeAuth0({
      handleBackchannelLogout: vi
        .fn()
        .mockRejectedValue(new Error('JWT verification failed'))
    });

    const request = makeRequest(
      'http://localhost:3000/auth/logout/backchannel',
      {
        formData: { logout_token: 'bad.token' }
      }
    );

    const response = await handleBackchannelLogout(auth0, request);

    expect(response.status).toBe(400);
  });

  it('returns 204 end-to-end when Auth0Server is configured with a sessionStore', async () => {
    const sessionStore = {
      get: vi.fn().mockResolvedValue(undefined),
      set: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      deleteByLogoutToken: vi.fn().mockResolvedValue(undefined)
    };
    const auth0 = new Auth0Server({ ...BASE_CONFIG, sessionStore });
    vi.spyOn(auth0.serverClient, 'handleBackchannelLogout').mockImplementation(
      async (_token, storeOptions) => {
        await auth0.stateStore.deleteByLogoutToken({ sub: 'auth0|1' }, storeOptions);
      }
    );

    const response = await handleBackchannelLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/backchannel-logout', {
        formData: { logout_token: 'valid.jwt.token' }
      })
    );

    expect(response.status).toBe(204);
  });

  it('returns 400 end-to-end when Auth0Server has no sessionStore (stateless)', async () => {
    const auth0 = new Auth0Server(BASE_CONFIG);
    vi.spyOn(auth0.serverClient, 'handleBackchannelLogout').mockImplementation(
      async (_token, storeOptions) => {
        await auth0.stateStore.deleteByLogoutToken({ sub: 'auth0|1' }, storeOptions);
      }
    );

    const response = await handleBackchannelLogout(
      auth0,
      makeRequest('http://localhost:3000/auth/backchannel-logout', {
        formData: { logout_token: 'valid.jwt.token' }
      })
    );

    expect(response.status).toBe(400);
  });
});

// ─── handleAuth ───────────────────────────────────────────────────────────────

describe('handleAuth', () => {
  it('dispatches GET /auth/login to handleLogin', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    const response = await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/login')
    );

    expect(startInteractiveLogin).toHaveBeenCalled();
    expect(response.status).toBe(302);
  });

  it('dispatches GET /auth/callback to handleCallback', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: { returnTo: '/dashboard' } });
    const auth0 = makeAuth0({ completeInteractiveLogin });

    const response = await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz')
    );

    expect(completeInteractiveLogin).toHaveBeenCalled();
    expect(response.status).toBe(302);
    expect(response.headers.get('Location')).toBe('/dashboard');
  });

  it('dispatches POST /auth/logout to handleLogout', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(
        new URL('https://test.auth0.com/v2/logout?client_id=abc')
      );
    const auth0 = makeAuth0({ logout: logoutFn });

    const response = await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/logout', { method: 'POST' })
    );

    expect(logoutFn).toHaveBeenCalled();
    expect(response.status).toBe(302);
  });

  it('dispatches POST /auth/backchannel-logout to handleBackchannelLogout', async () => {
    const handleBackchannelLogoutFn = vi.fn().mockResolvedValue(undefined);
    const auth0 = makeAuth0({
      handleBackchannelLogout: handleBackchannelLogoutFn
    });

    const response = await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/backchannel-logout', {
        formData: { logout_token: 'valid.jwt.token' }
      })
    );

    expect(handleBackchannelLogoutFn).toHaveBeenCalled();
    expect(response.status).toBe(204);
  });

  it('/auth/backchannel-logout is not swallowed by the /logout branch', async () => {
    const logoutFn = vi.fn();
    const handleBackchannelLogoutFn = vi.fn().mockResolvedValue(undefined);
    const auth0 = makeAuth0({
      logout: logoutFn,
      handleBackchannelLogout: handleBackchannelLogoutFn
    });

    await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/backchannel-logout', {
        formData: { logout_token: 'valid.jwt.token' }
      })
    );

    expect(logoutFn).not.toHaveBeenCalled();
    expect(handleBackchannelLogoutFn).toHaveBeenCalled();
  });

  it('returns 404 for an unrecognised path', async () => {
    const auth0 = makeAuth0();

    const response = await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/unknown')
    );

    expect(response.status).toBe(404);
  });

  it('forwards login options to handleLogin', async () => {
    const startInteractiveLogin = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
    const auth0 = makeAuth0({ startInteractiveLogin });

    await handleAuth(auth0, makeRequest('http://localhost:3000/auth/login'), {
      login: { returnTo: '/after-login' }
    });

    expect(startInteractiveLogin).toHaveBeenCalledWith(
      expect.objectContaining({ appState: { returnTo: '/after-login' } }),
      expect.any(Object)
    );
  });

  it('forwards callback options to handleCallback', async () => {
    const completeInteractiveLogin = vi
      .fn()
      .mockResolvedValue({ appState: undefined });
    const auth0 = makeAuth0({ completeInteractiveLogin });

    const response = await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/callback?code=abc&state=xyz'),
      { callback: { returnTo: '/after-callback' } }
    );

    expect(response.headers.get('Location')).toBe('/after-callback');
  });

  it('forwards logout options to handleLogout', async () => {
    const logoutFn = vi
      .fn()
      .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
    const auth0 = makeAuth0({ logout: logoutFn });

    await handleAuth(
      auth0,
      makeRequest('http://localhost:3000/auth/logout', { method: 'POST' }),
      { logout: { returnTo: 'https://myapp.com/bye' } }
    );

    expect(logoutFn).toHaveBeenCalledWith(
      { returnTo: 'https://myapp.com/bye' },
      expect.any(Object)
    );
  });
});

// ─── stripIdTokenClaims ───────────────────────────────────────────────────────

describe('stripIdTokenClaims', () => {
  it('removes iss, aud, exp, iat, nonce, and at_hash', () => {
    const user = {
      sub: 'auth0|1',
      name: 'Test User',
      email: 'test@example.com',
      iss: 'https://tenant.auth0.com/',
      aud: 'client-id',
      exp: 9999999999,
      iat: 1000000000,
      nonce: 'abc123',
      at_hash: 'hashvalue'
    };

    const stripped = stripIdTokenClaims(user);

    expect(stripped).not.toHaveProperty('iss');
    expect(stripped).not.toHaveProperty('aud');
    expect(stripped).not.toHaveProperty('exp');
    expect(stripped).not.toHaveProperty('iat');
    expect(stripped).not.toHaveProperty('nonce');
    expect(stripped).not.toHaveProperty('at_hash');
  });

  it('preserves sub, name, email and custom claims', () => {
    const user = {
      sub: 'auth0|1',
      name: 'Test User',
      email: 'test@example.com',
      'https://myapp.com/roles': ['admin'],
      iss: 'https://tenant.auth0.com/',
      exp: 9999999999
    };

    const stripped = stripIdTokenClaims(user);

    expect(stripped.sub).toBe('auth0|1');
    expect(stripped.name).toBe('Test User');
    expect(stripped.email).toBe('test@example.com');
    expect(stripped['https://myapp.com/roles']).toEqual(['admin']);
  });

  it('is a no-op when no OIDC metadata fields are present', () => {
    const user = { sub: 'auth0|1', name: 'Test User' };
    const stripped = stripIdTokenClaims(user);
    expect(stripped).toEqual(user);
  });

  it('does not mutate the original user object', () => {
    const user = {
      sub: 'auth0|1',
      iss: 'https://tenant.auth0.com/',
      exp: 9999
    };
    const original = { ...user };

    stripIdTokenClaims(user);

    expect(user).toEqual(original);
  });
});

// ─── appBaseUrl with a path prefix ────────────────────────────────────────────
//
// App hosted under a sub-path: appBaseUrl https://x.com/app, React Router
// basename '/app'. Paths the SDK stores (returnTo) are relative to the app
// root; the prefix is added only when building URLs.

describe('appBaseUrl with a path prefix', () => {
  const APP = 'https://x.com/app';

  describe('handleLogin', () => {
    it.each([APP, `${APP}/`])(
      'keeps the prefix in redirect_uri (appBaseUrl %s)',
      async appBaseUrl => {
        const startInteractiveLogin = vi
          .fn()
          .mockResolvedValue(new URL('https://test.auth0.com/authorize'));
        const auth0 = makeAuth0({ startInteractiveLogin, appBaseUrl });

        await handleLogin(auth0, makeRequest(`${APP}/auth/login`));

        expect(startInteractiveLogin).toHaveBeenCalledWith(
          expect.objectContaining({
            authorizationParams: expect.objectContaining({
              redirect_uri: 'https://x.com/app/auth/callback'
            })
          }),
          expect.any(Object)
        );
      }
    );
  });

  describe('handleCallback', () => {
    it('exchanges the code with the same URL handleLogin sent as redirect_uri', async () => {
      const completeInteractiveLogin = vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '/dashboard' } });
      const auth0 = makeAuth0({ completeInteractiveLogin, appBaseUrl: APP });

      await handleCallback(
        auth0,
        makeRequest(`${APP}/auth/callback?code=c&state=s`)
      );

      const url = completeInteractiveLogin.mock.calls[0][0] as URL;
      expect(url.href).toBe('https://x.com/app/auth/callback?code=c&state=s');
    });

    it('redirects to returnTo under the prefix, as an absolute URL', async () => {
      const auth0 = makeAuth0({ appBaseUrl: APP });

      const res = await handleCallback(
        auth0,
        makeRequest(`${APP}/auth/callback?code=c&state=s`)
      );

      // Absolute, so React Router does not prepend basename a second time.
      expect(res.headers.get('Location')).toBe('https://x.com/app/dashboard');
    });

    it('redirects to the app root when there is no returnTo', async () => {
      const completeInteractiveLogin = vi.fn().mockResolvedValue({ appState: {} });
      const auth0 = makeAuth0({ completeInteractiveLogin, appBaseUrl: APP });

      const res = await handleCallback(
        auth0,
        makeRequest(`${APP}/auth/callback?code=c&state=s`)
      );

      expect(res.headers.get('Location')).toBe('https://x.com/app');
    });

    it('falls back to the app root for an unsafe returnTo', async () => {
      const completeInteractiveLogin = vi
        .fn()
        .mockResolvedValue({ appState: { returnTo: '//evil.com' } });
      const auth0 = makeAuth0({ completeInteractiveLogin, appBaseUrl: APP });

      const res = await handleCallback(
        auth0,
        makeRequest(`${APP}/auth/callback?code=c&state=s`)
      );

      expect(res.headers.get('Location')).toBe('https://x.com/app');
    });
  });

  describe('handleLogout', () => {
    async function logoutReturnTo(url: string, options = {}) {
      const logout = vi
        .fn()
        .mockResolvedValue(new URL('https://test.auth0.com/v2/logout'));
      const auth0 = makeAuth0({ logout, appBaseUrl: APP });
      await handleLogout(auth0, makeRequest(url, { method: 'POST' }), options);
      return logout.mock.calls[0][0].returnTo as string;
    }

    it('defaults returnTo to the app base URL, keeping the prefix', async () => {
      expect(await logoutReturnTo(`${APP}/auth/logout`)).toBe('https://x.com/app');
    });

    it('resolves a query-string returnTo under the prefix', async () => {
      expect(await logoutReturnTo(`${APP}/auth/logout?returnTo=/goodbye`)).toBe(
        'https://x.com/app/goodbye'
      );
    });

    it('falls back to the app base URL for an unsafe query-string returnTo', async () => {
      expect(
        await logoutReturnTo(`${APP}/auth/logout?returnTo=//evil.com`)
      ).toBe('https://x.com/app');
    });

    it('passes an explicit options.returnTo through unchanged', async () => {
      expect(
        await logoutReturnTo(`${APP}/auth/logout`, {
          returnTo: 'https://x.com/elsewhere'
        })
      ).toBe('https://x.com/elsewhere');
    });
  });
});
