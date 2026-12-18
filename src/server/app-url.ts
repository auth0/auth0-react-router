// Helpers for apps hosted under a sub-path, e.g. appBaseUrl `https://x.com/app`
// with React Router `basename: '/app'`.
//
// Convention: every path the SDK stores or redirects to (returnTo, the login
// path) is relative to the app root, the same form React Router uses for
// <Link to> and redirect(). The base path is added only when building a URL.
//
// Internal module, not exported from the package.

/**
 * Returns the path prefix of appBaseUrl without a trailing slash, e.g. '/app'.
 * Returns '' when appBaseUrl is unset or has no path.
 */
export function getBasePath(appBaseUrl: string | undefined): string {
  if (!appBaseUrl) return '';
  return new URL(appBaseUrl).pathname.replace(/\/+$/, '');
}

/**
 * Removes the base path from a request pathname so it is relative to the app
 * root. Pathnames outside the base path are returned unchanged.
 *
 * Matches React Router's stripBasename: case-insensitive, and only on a
 * segment boundary ('/app' does not match '/application').
 */
export function stripBasePath(pathname: string, basePath: string): string {
  if (!basePath) return pathname;
  if (!pathname.toLowerCase().startsWith(basePath.toLowerCase())) return pathname;
  const rest = pathname.slice(basePath.length);
  if (rest === '') return '/';
  return rest.startsWith('/') ? rest : pathname;
}

/**
 * Builds the absolute URL for an app-relative path:
 * appBaseUrl origin + base path + path.
 *
 * `path` must start with '/'. String concatenation, not new URL(path, base),
 * so the result always stays on the appBaseUrl origin. The app root '/' maps to
 * the base path itself ('https://x.com/app'), like React Router's basename.
 */
export function toAppUrl(path: string, appBaseUrl: string): string {
  const basePath = getBasePath(appBaseUrl);
  const suffix = basePath && path === '/' ? '' : path;
  return new URL(appBaseUrl).origin + basePath + suffix;
}

/**
 * Returns the Location value for a redirect to an app-relative path.
 *
 * Without a base path the path is returned unchanged, so apps hosted at the
 * root see no change.
 *
 * With a base path an absolute URL is returned. React Router prepends basename
 * to relative redirects from loaders and actions, but not to relative
 * redirects thrown from middleware on document requests, so no relative value
 * is correct in every case. React Router leaves absolute URLs alone.
 */
export function toAppRedirect(
  path: string,
  appBaseUrl: string | undefined
): string {
  return appBaseUrl && getBasePath(appBaseUrl) ? toAppUrl(path, appBaseUrl) : path;
}

/**
 * Builds the 302 Response that sends an unauthenticated visitor to the login
 * route, with `?returnTo=` set to the page they asked for.
 *
 * `returnTo` defaults to the request path with the base path removed, so the
 * callback can redirect back to it without adding the prefix twice.
 */
export function buildLoginRedirect(
  request: Request,
  appBaseUrl: string | undefined,
  returnTo?: string
): Response {
  const { pathname, search } = new URL(request.url);
  const target = returnTo ?? stripBasePath(pathname, getBasePath(appBaseUrl)) + search;
  const loginPath = process.env['AUTH0_LOGIN_PATH'] ?? '/auth/login';
  // Use a dummy base so URL can parse relative loginPath values.
  // searchParams.set handles the case where loginPath already has a query string.
  const loginUrl = new URL(loginPath, 'http://x');
  loginUrl.searchParams.set('returnTo', target);
  return new Response(null, {
    status: 302,
    headers: {
      Location: toAppRedirect(loginUrl.pathname + loginUrl.search, appBaseUrl)
    }
  });
}
