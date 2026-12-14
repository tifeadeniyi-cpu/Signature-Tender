import 'server-only';
import { getSession } from '@/lib/session';

/** Money actions need a sign-in this recent (matches the auth server's freshAge). */
export const FRESH_SIGN_IN_MS = 15 * 60 * 1000;

/** Milliseconds left before the current sign-in is too old for money actions (0 when it is). */
export async function freshSignInLeft(): Promise<number> {
  const s = await getSession();
  const started = s?.session.createdAt ? new Date(s.session.createdAt).getTime() : 0;
  return Math.max(0, started + FRESH_SIGN_IN_MS - Date.now());
}

export async function isFreshSignIn() {
  return (await freshSignInLeft()) > 0;
}
