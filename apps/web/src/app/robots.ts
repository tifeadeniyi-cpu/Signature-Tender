import type { MetadataRoute } from 'next';
import { PRIVATE_PATHS, absoluteUrl, siteUrl } from '@/lib/seo';

export const dynamic = 'force-dynamic';

/** robots.txt: public marketing pages are crawlable; the app, staff and recipient links are not. */
export default function robots(): MetadataRoute.Robots {
  // Staging and preview sites block all crawling so they never compete with the live site.
  if (process.env.APP_ENV !== 'production') {
    return { rules: [{ userAgent: '*', disallow: '/' }] };
  }
  return {
    rules: [{ userAgent: '*', allow: '/', disallow: PRIVATE_PATHS }],
    sitemap: absoluteUrl('/sitemap.xml'),
    host: siteUrl(),
  };
}
