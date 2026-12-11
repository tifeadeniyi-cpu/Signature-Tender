'use server';
import { cookies } from 'next/headers';
import { revalidatePath } from 'next/cache';
import { COUNTRY_CURRENCY, saveBillingCountry } from '@st/core';
import { db } from './db';
import { getSession, WORKSPACE_COOKIE } from './session';
import { COUNTRY_COOKIE, COUNTRY_COOKIE_MAX_AGE } from './market';

/**
 * Saves the visitor's country choice for displaying prices. "auto" goes back to detection.
 * Signed-in billing managers also save it as the workspace's billing country; anyone else just
 * gets the first-party cookie. This only changes what is displayed: checkout prices on the server.
 */
export async function setCountryAction(code: string): Promise<{ ok: boolean }> {
  const value = code === 'auto' ? 'auto' : code.trim().toUpperCase();
  if (value !== 'auto' && !(value in COUNTRY_CURRENCY)) return { ok: false };
  const c = await cookies();
  c.set(COUNTRY_COOKIE, value, {
    maxAge: COUNTRY_COOKIE_MAX_AGE,
    path: '/',
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    httpOnly: true,
  });
  if (value !== 'auto') {
    const session = await getSession().catch(() => null);
    const ws = c.get(WORKSPACE_COOKIE)?.value;
    if (session && ws)
      // Members who can't manage billing keep the cookie only.
      await saveBillingCountry(db(), { userId: session.user.id }, ws, value).catch(() => null);
  }
  revalidatePath('/pricing');
  return { ok: true };
}
