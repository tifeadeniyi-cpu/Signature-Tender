import { NextResponse, type NextRequest } from 'next/server';
import { googleTagAllowed } from '@/lib/google-tag';

/**
 * Per-request Content Security Policy with a script nonce. Next.js reads the nonce from the
 * request's CSP header and adds it to its own scripts, so inline scripts without it never run.
 * Styles keep 'unsafe-inline' because React style attributes (for example brand colours) need it.
 */
export function proxy(request: NextRequest) {
  const nonce = Buffer.from(crypto.randomUUID()).toString('base64');
  const isDev = process.env.NODE_ENV === 'development';
  // The signed-in app embeds the Google Drive Picker (Google's own iframe and scripts).
  const google = request.nextUrl.pathname.startsWith('/app/');
  // Signature Studio shows Stripe's payment form in a pop-up (embedded Checkout). Stripe.js is
  // loaded by our own (nonce-trusted) code, so 'strict-dynamic' allows it; the host is listed for
  // browsers without 'strict-dynamic'. The browser keeps the policy of the first page it loaded
  // while moving around the site, so every page that can link to the Studio needs these sources.
  // Recipient signing pages (/sign/...) never take payments and stay without them.
  const stripe = !request.nextUrl.pathname.startsWith('/sign/');
  // Google Ads tag: public marketing pages and the payment confirmation page only.
  const gtag = googleTagAllowed(request.nextUrl.pathname);
  const frames = [
    ...(google
      ? ['https://docs.google.com', 'https://drive.google.com', 'https://accounts.google.com', 'https://content.googleapis.com']
      : []),
    ...(stripe ? ['https://js.stripe.com', 'https://*.js.stripe.com', 'https://checkout.stripe.com', 'https://hooks.stripe.com'] : []),
    ...(gtag ? ['https://td.doubleclick.net', 'https://www.googletagmanager.com'] : []),
  ];
  const G_SCRIPT = gtag ? ' https://www.googletagmanager.com' : '';
  const G_IMG = gtag ? ' https://www.googletagmanager.com https://www.google.com https://*.google.com https://googleads.g.doubleclick.net https://*.doubleclick.net https://www.googleadservices.com' : '';
  const G_CONNECT = gtag ? ' https://www.google.com https://*.google.com https://*.google-analytics.com https://*.analytics.google.com https://googleads.g.doubleclick.net https://*.doubleclick.net https://www.googleadservices.com https://www.googletagmanager.com' : '';
  const csp = [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${stripe ? ' https://js.stripe.com' : ''}${G_SCRIPT}${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    `img-src 'self' data: blob:${google ? ' https://*.googleusercontent.com https://ssl.gstatic.com https://www.gstatic.com' : ''}${stripe ? ' https://*.stripe.com' : ''}${G_IMG}`,
    "font-src 'self'",
    `connect-src 'self'${google ? ' https://apis.google.com https://content.googleapis.com https://www.googleapis.com' : ''}${stripe ? ' https://api.stripe.com https://checkout.stripe.com https://merchant-ui-api.stripe.com https://m.stripe.network https://q.stripe.com https://errors.stripe.com' : ''}`,
    ...(frames.length ? [`frame-src ${frames.join(' ')}`] : []),
    "worker-src 'self' blob:",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "object-src 'none'",
    ...(isDev ? [] : ['upgrade-insecure-requests']),
  ].join('; ');
  const requestHeaders = new Headers(request.headers);
  requestHeaders.set('x-nonce', nonce);
  requestHeaders.set('x-pathname', request.nextUrl.pathname);
  requestHeaders.set('Content-Security-Policy', csp);
  const response = NextResponse.next({ request: { headers: requestHeaders } });
  response.headers.set('Content-Security-Policy', csp);
  // Only the canonical domain belongs in search results. The vercel.app address and preview
  // deployments serve the same pages, so tell crawlers to skip them.
  if (isDuplicateHost(request.headers.get('host'))) {
    response.headers.set('X-Robots-Tag', 'noindex, nofollow');
  }
  return response;
}

function isDuplicateHost(host: string | null): boolean {
  if (!host) return false;
  const name = host.split(':')[0]!.toLowerCase();
  if (name === 'localhost' || name === '127.0.0.1') return false;
  const canonical = process.env.SITE_URL || process.env.BETTER_AUTH_URL;
  if (!canonical) return false;
  try {
    return name !== new URL(canonical).hostname.toLowerCase();
  } catch {
    return false;
  }
}

export const config = {
  matcher: [
    {
      source: '/((?!api|_next/static|_next/image|brand|favicon.ico).*)',
      missing: [
        { type: 'header', key: 'next-router-prefetch' },
        { type: 'header', key: 'purpose', value: 'prefetch' },
      ],
    },
  ],
};
