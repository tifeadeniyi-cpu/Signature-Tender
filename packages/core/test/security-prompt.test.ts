import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { sql } from 'drizzle-orm';
import { createDb } from '@st/db';
import {
  recordSignIn,
  shouldShowSecurityPrompt,
  snoozeSecurityPrompt,
  SECURITY_PROMPT_SNOOZE_DAYS,
} from '../src/index';
import { APP_URL, OWNER_URL } from './env';
import { makeUser } from './helpers';

const app = createDb(APP_URL, { max: 2 });
const owner = createDb(OWNER_URL, { max: 1 });
const db = app.db;

afterAll(async () => {
  await app.close();
  await owner.close();
});

describe('protect-your-account prompt', () => {
  let user: string;
  beforeAll(async () => {
    user = await makeUser('secprompt');
  });

  it('appears from the third sign-in, not before', async () => {
    await recordSignIn(db, user);
    await recordSignIn(db, user);
    expect(await shouldShowSecurityPrompt(db, user)).toBe(false);
    await recordSignIn(db, user);
    expect(await shouldShowSecurityPrompt(db, user)).toBe(true);
  });

  it('"Remind me later" hides it for a week, then it returns', async () => {
    const now = new Date();
    await snoozeSecurityPrompt(db, user, now);
    expect(await shouldShowSecurityPrompt(db, user, now)).toBe(false);
    const later = new Date(now.getTime() + (SECURITY_PROMPT_SNOOZE_DAYS * 24 + 1) * 3600_000);
    expect(await shouldShowSecurityPrompt(db, user, later)).toBe(true);
  });

  it('stops once two-factor sign-in is on', async () => {
    const later = new Date(Date.now() + 30 * 24 * 3600_000);
    await owner.db.execute(sql`update "user" set two_factor_enabled = true where id = ${user}`);
    expect(await shouldShowSecurityPrompt(db, user, later)).toBe(false);
    await owner.db.execute(sql`update "user" set two_factor_enabled = false where id = ${user}`);
  });

  it('is not shown for an unknown user', async () => {
    expect(await shouldShowSecurityPrompt(db, 'nobody')).toBe(false);
  });
});
