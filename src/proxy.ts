import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { storeDomain } from '@/lib/business/storeHosts'

const AUTH_COOKIE_NAME = 'auth_token'
const REFRESH_COOKIE_NAME = 'refresh_token'

const PUBLIC_PATHS = [
  '/login',
  '/beranda',
  '/register',
  '/forgot-password',
  '/reset-password',
  '/verify-email',
  '/api/trpc/auth.login',
  '/api/trpc/auth.register',
  '/api/trpc/auth.requestPasswordReset',
  '/api/trpc/auth.verifyResetToken',
  '/api/trpc/auth.resetPassword',
  '/api/trpc/',
  '/api/health',
  // Vercel Cron sends no session cookie; each cron route checks CRON_SECRET itself.
  // Without this the cron was redirected to /login and never ran.
  '/api/cron/',
  // Sentry's browser tunnel (next.config.ts tunnelRoute). Errors on the login page come from visitors without a
  // session; redirecting the envelope to /login answered 405 and lost them.
  '/monitoring',
]

function isPublicPath(pathname: string): boolean {
  if (pathname === '/') return true
  return PUBLIC_PATHS.some((p) => pathname.startsWith(p))
}

export default function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl

  if (
    pathname.startsWith('/_next') ||
    pathname.startsWith('/favicon') ||
    pathname.match(/\.(svg|png|jpg|jpeg|gif|webp|ico|js|json|css|woff2?|ttf|eot|mp3|mp4)$/)
  ) {
    return NextResponse.next()
  }

  const token = request.cookies.get(AUTH_COOKIE_NAME)?.value

  // A store's own domain opens its app, not the Laku POS landing page, and does not offer sign-up. Its root shows the
  // store's home page to visitors without a session; /beranda sends them to /login while that page is off (081).
  if (storeDomain(request.headers.get('x-forwarded-host') ?? request.headers.get('host'))) {
    if (pathname === '/')
      return token
        ? NextResponse.redirect(new URL('/dashboard', request.url))
        : NextResponse.rewrite(new URL('/beranda', request.url))
    if (pathname === '/register') return NextResponse.redirect(new URL('/login', request.url))
  }

  if (isPublicPath(pathname)) {
    if (token && (pathname === '/login' || pathname === '/register')) {
      return NextResponse.redirect(new URL('/dashboard', request.url))
    }
    return NextResponse.next()
  }

  // The access cookie lasts 30 minutes, the refresh cookie 30 days. With only the refresh cookie left (app closed for a
  // while) the page loads and its first API call renews the session (authFetch); if the refresh token is no longer
  // accepted, that call sends the user to /login. The API itself still requires a valid access token.
  if (!token && !request.cookies.get(REFRESH_COOKIE_NAME)?.value) {
    const loginUrl = new URL('/login', request.url)
    loginUrl.searchParams.set('redirect', pathname)
    return NextResponse.redirect(loginUrl)
  }

  return NextResponse.next()
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|js|json|css|woff2?|ttf|eot|mp3|mp4)$).*)',
  ],
}
