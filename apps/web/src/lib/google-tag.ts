/** Google tag id (AW-… for Google Ads). Public by design; empty turns tracking off. */
export const GOOGLE_TAG_ID = (process.env.NEXT_PUBLIC_GOOGLE_TAG_ID ?? '').trim();
/** Conversion label of the Google Ads "Purchase" conversion action. */
export const GOOGLE_ADS_PURCHASE_LABEL = (process.env.NEXT_PUBLIC_GOOGLE_ADS_PURCHASE_LABEL ?? '').trim();

/** Pages where the tag may load: public marketing pages and the payment confirmation page. */
export function googleTagAllowed(pathname: string): boolean {
  if (!GOOGLE_TAG_ID) return false;
  if (pathname === '/app/billing/return') return true;
  const PRIVATE = ['/app', '/admin', '/admin-reauth', '/api', '/sign/', '/r/', '/claim', '/invite', '/invited', '/retrieve', '/my-documents', '/onboarding', '/reset-password', '/forgot-password', '/two-factor', '/verify-email', '/verify'];
  return !PRIVATE.some((p) => pathname === p || pathname.startsWith(p.endsWith('/') ? p : `${p}/`));
}
