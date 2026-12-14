import { isSitePage, pageGroup, PAGE_LABEL } from './measurement';

/**
 * Founder admin, Website Analytics: page views, daily unique visitors, clicks and product clicks
 * on signaturetender.com. Same privacy rules as the rest of measurement: no cookies or device
 * storage, nothing sent when the browser asks not to be tracked, only coarse categories stored.
 *
 * Unique visitors are counted per day with a key the server derives from the request (a hash of
 * the network address and browser) mixed with a random salt that changes every day. The
 * database keeps only the salted hash, and only for the current day, so a visitor can't be
 * recognised from one day to the next and nothing identifies a person.
 */

/** Pages where clicks are recorded: the public site plus two signed-in groups. */
export function clickPage(pathname: string): string {
  const p = pathname.toLowerCase();
  if (p.startsWith('/app/billing')) return 'app_billing';
  if (p === '/app' || p.startsWith('/app/')) return 'app';
  return pageGroup(p);
}

export function isClickPage(v: unknown): v is string {
  return v === 'app_billing' || v === 'app' || isSitePage(v);
}

/**
 * What was clicked, as a short code. Named buttons carry a `data-track` code
 * (`cta:…`, `nav:…` or `product:…`); other links on the public site are recorded only as the
 * page group they lead to (`link:pricing`), `outbound` or `email`. Never a URL or text.
 */
const TARGET = /^(?:(?:cta|nav|product):[a-z0-9_]{1,40}|link:[a-z_]{1,24}|outbound|email)$/;
export function isClickTarget(v: unknown): v is string {
  return typeof v === 'string' && TARGET.test(v);
}

/** The click code for a link on the public site, from where it points. */
export function linkTarget(href: string, ownHost: string): string | null {
  if (href.startsWith('mailto:')) return 'email';
  if (href.startsWith('#') || href.startsWith('javascript:') || href.startsWith('tel:'))
    return null;
  let u: URL;
  try {
    u = new URL(href, `https://${ownHost}`);
  } catch {
    return null;
  }
  if (u.host !== ownHost) return 'outbound';
  return `link:${clickPage(u.pathname)}`;
}

const PRODUCT_LABEL: Record<string, string> = {
  price_single_request: 'Pay per request',
  studio_start: 'Signature Studio: start designing',
  studio_buy: 'Signature Studio: buy design',
  api_docs: 'Developer API docs',
  buy_credits: 'Buy credits (document page)',
  pay_request: 'Pay for this request',
};

const CTA_LABEL: Record<string, string> = {
  hero_cta_clicked: 'Top banner button',
  pricing_cta_clicked: 'See pricing button',
  api_docs_clicked: 'API docs link',
  create_free_account_clicked: 'Create free account',
  document_download_clicked: 'Download signed document',
  signature_studio_demo_opened: 'Signature Studio demo',
};

const words = (s: string) => s.replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase());

/** A readable name for a click code. */
export function clickLabel(target: string): string {
  if (target === 'outbound') return 'Links to other websites';
  if (target === 'email') return 'Email links';
  const [kind, code = ''] = target.split(':');
  if (kind === 'link') return `Link to ${PAGE_LABEL[code] ?? words(code)}`;
  if (kind === 'product') {
    if (PRODUCT_LABEL[code]) return PRODUCT_LABEL[code];
    const bundle = /^price_bundle_(\d+)$/.exec(code);
    if (bundle) return `${bundle[1]}-credit pack`;
    if (code.startsWith('plan_')) return `${words(code.slice(5))} plan`;
    if (code.startsWith('price_')) return words(code.slice(6));
    return words(code);
  }
  return CTA_LABEL[code] ?? words(code.replace(/_clicked$/, ''));
}

/** Which product a product-click code is about, for grouping. */
export function productFamily(target: string): string {
  const code = target.replace(/^product:/, '');
  if (code === 'price_single_request' || code === 'pay_request') return 'Pay per request';
  if (code.startsWith('price_bundle_') || code === 'buy_credits') return 'Credit packs';
  if (code.startsWith('plan_')) return 'Monthly plans';
  if (code.startsWith('studio_')) return 'Signature Studio';
  if (code === 'api_docs') return 'Developer API';
  return 'Other';
}

export const DEVICE_LABEL: Record<string, string> = {
  desktop: 'Desktop',
  mobile: 'Mobile',
  tablet: 'Tablet',
  unknown: 'Unknown',
};

/** A coarse device type from the browser's user agent. The user agent itself is never kept. */
export function deviceType(userAgent: string | null | undefined): string {
  const ua = userAgent ?? '';
  if (!ua) return 'unknown';
  if (/iPad|Tablet|PlayBook|Silk|(Android(?!.*Mobile))/i.test(ua)) return 'tablet';
  if (/Mobi|iPhone|iPod|Android|Windows Phone|Opera Mini/i.test(ua)) return 'mobile';
  return 'desktop';
}

/** A two-letter country code from the hosting provider's header, or 'unknown'. */
export function countryCode(v: string | null | undefined): string {
  return v && /^[A-Za-z]{2}$/.test(v) ? v.toUpperCase() : 'unknown';
}

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(['en'], { type: 'region' });
  } catch {
    return null;
  }
})();
export function countryLabel(code: string): string {
  if (code === 'unknown') return 'Unknown';
  if (code === 'other') return 'Other (small groups)';
  try {
    return regionNames?.of(code) ?? code;
  } catch {
    return code;
  }
}

/** The click code for a product card or button . */
export const productCode = (kind: 'price' | 'plan', code: string) =>
  `product:${kind}_${code.toLowerCase().replace(/[^a-z0-9_]/g, '_')}`.slice(0, 48);
