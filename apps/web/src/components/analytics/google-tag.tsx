import Script from 'next/script';
import { headers } from 'next/headers';
import { GOOGLE_TAG_ID } from '@/lib/google-tag';

/**
 * Google tag (Google Ads conversion tracking), loaded only on public marketing pages and the
 * payment confirmation page. Never on signing links, documents or the signed-in app: their URLs
 * carry private tokens and document ids. Off until NEXT_PUBLIC_GOOGLE_TAG_ID is set.
 * Consent mode: ad storage is denied by default in the UK and EEA (no cookie banner yet), so Google
 * models conversions there instead of setting ad cookies; elsewhere it is granted.
 */
export async function GoogleTag() {
  if (!GOOGLE_TAG_ID) return null;
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  const init = `window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments);}window.gtag=gtag;
gtag('consent','default',{ad_storage:'denied',ad_user_data:'denied',ad_personalization:'denied',analytics_storage:'denied',region:${JSON.stringify(CONSENT_REQUIRED)}});
gtag('consent','default',{ad_storage:'granted',ad_user_data:'granted',ad_personalization:'denied',analytics_storage:'granted'});
gtag('set','url_passthrough',true);gtag('js',new Date());gtag('config',${JSON.stringify(GOOGLE_TAG_ID)},{send_page_view:true});`;
  return (
    <>
      <Script src={`https://www.googletagmanager.com/gtag/js?id=${encodeURIComponent(GOOGLE_TAG_ID)}`} strategy="afterInteractive" nonce={nonce} />
      <Script id="google-tag-init" strategy="afterInteractive" nonce={nonce}>{init}</Script>
    </>
  );
}

/** UK and EEA: ad cookies need consent, which we do not ask for yet. */
const CONSENT_REQUIRED = ['GB', 'AT', 'BE', 'BG', 'HR', 'CY', 'CZ', 'DK', 'EE', 'FI', 'FR', 'DE', 'GR', 'HU', 'IE', 'IT', 'LV', 'LT', 'LU', 'MT', 'NL', 'PL', 'PT', 'RO', 'SK', 'SI', 'ES', 'SE', 'IS', 'LI', 'NO', 'CH'];
