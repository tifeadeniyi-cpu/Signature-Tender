/**
 * Seeds the fictional Billing & Credits demonstration data (Jordan Ellis, Reed Consulting) into STAGING.
 *   APP_ENV=staging DATABASE_URL_OWNER=<staging owner url> pnpm --filter @st/core billing:demo
 * Refuses to run for any other APP_ENV.
 */
import { createDb } from '@st/db';
import { seedBillingDemo } from '../src/credits/demo-seed';

const url = process.env.DATABASE_URL_OWNER;
if (!url) throw new Error('Set DATABASE_URL_OWNER to the staging owner connection.');
const { db, close } = createDb(url, { max: 1 });
seedBillingDemo(db, { APP_ENV: process.env.APP_ENV })
  .then((r) =>
    console.log(
      `Billing demo data ready: individual ${r.individual}, organization ${r.organization}.`,
    ),
  )
  .finally(() => close());
