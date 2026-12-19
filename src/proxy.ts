import createIntlMiddleware from 'next-intl/middleware';
import { routing } from './i18n/routing';

/* Locale routing only (/ → /en). Auth is checked by the (app) layout and the API routes. */
export const proxy = createIntlMiddleware(routing);

export const config = {
  // Skip /api, Next internals and files with an extension.
  matcher: ['/((?!api|_next|_vercel|.*\\..*).*)'],
};
