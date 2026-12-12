/**
 * Seeds the fictional Signature Studio demonstration data into STAGING.
 *   APP_ENV=staging DATABASE_URL_OWNER=<staging owner url> pnpm --filter @st/core studio:demo
 * Refuses to run for any other APP_ENV.
 */
import { createDb } from '@st/db';
import { seedStudioDemo } from '../src/studio/demo-seed';

const url = process.env.DATABASE_URL_OWNER;
if (!url) throw new Error('Set DATABASE_URL_OWNER to the staging owner connection.');
const { db, close } = createDb(url, { max: 1 });
seedStudioDemo(db, { APP_ENV: process.env.APP_ENV })
  .then((r) => console.log(`Studio demo data ready: ${r.people} fictional people, ${r.designs} designs.`))
  .finally(() => close());
