import type { MetadataRoute } from 'next';
import { PRIVATE_PATHS, absoluteUrl, siteUrl } from '@/lib/seo';

export const dynamic = 'force-dynamic';

/** robots.txt: public marketing pages are crawlable; the app, staff and recipient links are not. */
export default function robots(): MetadataRoute.Robots {
  // Staging and preview deployments (APP_ENV=staging) block all crawling so they never compete
  // with the live site. Development and test keep the real rules so they can be tested.
  if (process.env.APP_ENV === 'staging') {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: PRIVATE_PATHS }],
    sitemap: absoluteUrl('/sitemap.xml'),
    host: siteUrl(),
  };
}
