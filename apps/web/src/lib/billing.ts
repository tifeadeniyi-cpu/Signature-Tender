import 'server-only';
import { headers } from 'next/headers';
import { isFeatureEnabled } from '@st/core';
import { db } from './db';
import { env } from './env';
import { stripeConfigured } from './stripe';

/** Whether customers can pay: the payments flag is on and Stripe keys are present. */
export async function paymentsAvailable(): Promise<boolean> {
  return stripeConfigured() && (await isFeatureEnabled(db(), 'payments', env().APP_ENV));
}

/** Real (non-test) requests need both release flags: production signing and payments. */
/**
 * Document Credits are switched on in this environment. Sign-in signing rewards (paid in
 * Document Credits) are issued only then, so production issues none until credits launch.
 */
export async function documentCreditsOn(): Promise<boolean> {
  return isFeatureEnabled(db(), 'universal_document_credits_enabled', env().APP_ENV).catch(
    () => false,
  );
}

export async function liveSendingEnabled(): Promise<boolean> {
  const appEnv = env().APP_ENV;
  const [signing, payments] = await Promise.all([
    isFeatureEnabled(db(), 'production_signing', appEnv),
    paymentsAvailable(),
  ]);
  return signing && payments;
}

export function appUrl(path: string): string {
  return new URL(path, env().BETTER_AUTH_URL).toString();
}

/**
 * An address on the site the person is using right now, for Stripe to send them back to.
 *
 * Sign-in cookies belong to one web address. appUrl() always points at BETTER_AUTH_URL (the
 * public site), so someone paying on staging, a preview deployment or the vercel.app address
 * used to come back to a different site where they were not signed in. Returning to the same
 * host keeps their session. Vercel routes each request by its host, so the host is one of our
 * own domains; outside a request this falls back to appUrl().
 */
export async function returnUrl(path: string): Promise<string> {
  try {
    const h = await headers();
    const host = (h.get('x-forwarded-host') ?? h.get('host'))?.split(',')[0]?.trim();
    if (host && /^[a-z0-9.-]+(:\d{1,5})?$/i.test(host)) {
      const local = /^(localhost|127\.0\.0\.1)(:|$)/.test(host);
      const fwd = h.get('x-forwarded-proto')?.split(',')[0]?.trim();
      const proto = fwd === 'http' || fwd === 'https' ? fwd : local ? 'http' : 'https';
      return new URL(path, `${proto}://${host}`).toString();
    }
  } catch {
    // Not inside a request (for example a script): use the configured site address.
  }
  return appUrl(path);
}
