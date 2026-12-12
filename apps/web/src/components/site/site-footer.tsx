import Image from 'next/image';
import Link from 'next/link';
import { Mail } from 'lucide-react';
import { BRAND_ASSETS } from '@/lib/brand-assets';

/** Footer columns. Only pages that exist are linked; nothing is invented. */
const COLUMNS: { title: string; links: [string, string][] }[] = [
  {
    title: 'Product',
    links: [
      ['Sign Documents', '/product'],
      ['Document Tools', '/app/tools'],
      ['Templates', '/product#templates'],
      ['Document Credits', '/pricing#credits'],
      ['Pricing', '/pricing'],
      ['Integrations', '/product#integrations'],
      ['Signature Studio', '/signature-studio'],
    ],
  },
  {
    title: 'Solutions',
    links: [
      ['Freelancers', '/solutions/electronic-signature-for-freelancers'],
      ['Small businesses', '/solutions/electronic-signature-for-small-business'],
      ['Teams', '/product#business'],
      ['Developers', '/developers'],
    ],
  },
  {
    title: 'Resources',
    links: [
      ['FAQ', '/product#faq'],
      ['Compare', '/compare'],
      ['Get your documents', '/retrieve'],
      ['Verify a certificate', '/verify'],
    ],
  },
  {
    title: 'Legal',
    links: [
      ['Terms of Service', '/legal/terms'],
      ['Privacy Policy', '/legal/privacy'],
      ['Electronic Signature Disclosure', '/legal/esign-disclosure'],
    ],
  },
];

/** Redesigned footer (staging). Contact details come from configuration. */
export function SiteFooter({ supportEmail }: { supportEmail: string }) {
  return (
    <footer className="bg-primary-dark text-white/80">
      <div className="mx-auto grid max-w-7xl gap-10 px-4 py-14 sm:px-6 md:grid-cols-3 lg:grid-cols-[1.5fr_repeat(4,1fr)_1.2fr]">
        <div>
          <Image
            {...BRAND_ASSETS.reversed}
            alt="Signature Tender"
            className="h-auto w-44"
            sizes="176px"
          />
          <p className="mt-4 max-w-xs text-sm">
            The all-in-one platform for preparing, signing, and managing documents with confidence.
          </p>
        </div>
        {COLUMNS.map((col) => (
          <nav key={col.title} aria-label={col.title}>
            <h2 className="text-sm font-semibold tracking-wider text-gold uppercase">
              {col.title}
            </h2>
            <ul className="mt-3 flex flex-col gap-2 text-sm">
              {col.links.map(([label, href]) => (
                <li key={label}>
                  <Link href={href} className="hover:text-white hover:underline">
                    {label}
                  </Link>
                </li>
              ))}
            </ul>
          </nav>
        ))}
        <div>
          <h2 className="text-sm font-semibold tracking-wider text-gold uppercase">Contact</h2>
          <a
            href={`mailto:${supportEmail}`}
            className="mt-3 inline-flex items-center gap-2 text-sm hover:text-white"
          >
            <Mail className="size-4 text-gold" aria-hidden /> {supportEmail}
          </a>
        </div>
      </div>
      <div className="border-t border-white/10">
        <p className="mx-auto max-w-7xl px-4 py-5 text-xs sm:px-6">
          © {new Date().getFullYear()} Signature Tender. All rights reserved.
        </p>
      </div>
    </footer>
  );
}
