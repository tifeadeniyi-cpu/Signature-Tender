import { sql } from 'drizzle-orm';
import type { Database } from '@st/db';

/**
 * The "Protect your account" prompt: once someone has signed in this many times and has neither
 * two-factor sign-in nor a passkey, the app asks them to set one up. They can skip it.
 * Auth tables are not workspace data and have no RLS.
 */
export const SECURITY_PROMPT_AFTER_SIGN_INS = 3;
/** How long "Remind me later" hides the prompt. */
export const SECURITY_PROMPT_SNOOZE_DAYS = 7;

/** Counts one new sign-in. Called when Better Auth creates a session. */
export async function recordSignIn(db: Database, userId: string): Promise<void> {
  await db.execute(sql`update "user" set sign_in_count = sign_in_count + 1 where id = ${userId}`);
}

/** Whether to show the prompt to this user now. */
export async function shouldShowSecurityPrompt(
  db: Database,
  userId: string,
  now: Date = new Date(),
): Promise<boolean> {
  const [r] = (await db.execute(
    sql`select u.sign_in_count >= ${SECURITY_PROMPT_AFTER_SIGN_INS}
          and not coalesce(u.two_factor_enabled, false)
          and not exists (select 1 from passkey p where p.user_id = u.id)
          and (u.security_prompt_snoozed_until is null
               or u.security_prompt_snoozed_until <= ${now.toISOString()}::timestamptz) as show
        from "user" u where u.id = ${userId}`,
  )) as unknown as { show: boolean }[];
  return Boolean(r?.show);
}

/** "Remind me later": hides the prompt for SECURITY_PROMPT_SNOOZE_DAYS. */
export async function snoozeSecurityPrompt(
  db: Database,
  userId: string,
  now: Date = new Date(),
): Promise<Date> {
  const until = new Date(now.getTime() + SECURITY_PROMPT_SNOOZE_DAYS * 24 * 60 * 60 * 1000);
  await db.execute(
    sql`update "user" set security_prompt_snoozed_until = ${until.toISOString()}::timestamptz
        where id = ${userId}`,
  );
  return until;
}
