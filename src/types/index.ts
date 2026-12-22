import type { TokenSet } from '@auth0/auth0-server-js';

// ─── User ─────────────────────────────────────────────────────────────────────

export interface Auth0User {
  sub: string;
  name?: string;
  email?: string;
  email_verified?: boolean;
  picture?: string;
  [claim: string]: unknown;
}

// ─── Token ────────────────────────────────────────────────────────────────────

/**
 * Re-exported from auth0-server-js so the SDK never narrows it. The upstream
 * type carries fields that drive its audience/scope logic (`requestedScope`,
 * `tokenType`, ...); redefining it here would hide them from `beforeSessionSaved`
 * hooks and make it easy to drop them by accident.
 */
export type { TokenSet };

// ─── Sessions ─────────────────────────────────────────────────────────────────

/**
 * Safe for the browser. Only the user profile — no tokens.
 * This is what rootAuthLoader returns to React components.
 */
export interface BrowserSession {
  user: Auth0User;
}

/**
 * Server-side only. Contains tokens.
 * Never serialized into loader data or sent to the browser.
 */
export interface Auth0Session {
  user: Auth0User;
  idToken?: string;
  refreshToken?: string;
  tokenSets: TokenSet[];
  domain?: string;
}

// ─── Context ──────────────────────────────────────────────────────────────────

/**
 * What useAuth0() returns in React components.
 * getAccessToken is SPA mode only — not available in SSR mode (Phase 2).
 * isLoading is always false in SSR mode.
 */
export interface Auth0ContextValue {
  user: Auth0User | null;
  session: BrowserSession | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  loginWithRedirect: (opts?: { returnTo?: string }) => void;
  logout: (opts?: { returnTo?: string }) => void;
  getAccessToken: () => Promise<string>;
}
