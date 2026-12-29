import 'server-only';
import { z } from 'zod';

const schema = z.object({
  DATABASE_URL: z.string().min(1),
  BETTER_AUTH_SECRET: z.string().min(32, 'BETTER_AUTH_SECRET must be at least 32 characters'),
  BETTER_AUTH_URL: z.string().url(),
  RESEND_API_KEY: z.string().optional().default(''),
  EMAIL_FROM: z.string().default('Signature Tender <no-reply@example.com>'),
  // Transactional email content (all optional). Links that are not configured are left out.
  SUPPORT_EMAIL: z.string().optional(),
  SUPPORT_URL: z.string().optional(),
  PRIVACY_URL: z.string().optional(),
  TERMS_URL: z.string().optional(),
  COMPANY_NAME: z.string().default('Signature Tender'),
  SOCIAL_YOUTUBE_URL: z.string().optional(),
  SOCIAL_INSTAGRAM_URL: z.string().optional(),
  SOCIAL_LINKEDIN_URL: z.string().optional(),
  /** IANA time zone for dates in emails until recipients can set their own. */
  EMAIL_TIMEZONE: z.string().default('America/Chicago'),
  /** Comma-separated addresses told about every completed Stripe checkout. Unset: no alert. */
  CHECKOUT_ALERT_EMAILS: z.string().optional().default(''),
  /** Secret for emailed access links. Falls back to BETTER_AUTH_SECRET. */
  EMAIL_LINK_SECRET: z.string().min(32).optional(),
  /** Signing secret of the Resend webhook (delivery and bounce events). */
  RESEND_WEBHOOK_SECRET: z.string().optional().default(''),
  APP_ENV: z.enum(['development', 'test', 'staging', 'production']).default('development'),
  DEV_MAIL_DIR: z.string().optional(),
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_LOCAL_DIR: z.string().optional(),
  S3_ENDPOINT: z.string().optional(),
  S3_REGION: z.string().default('auto'),
  // Some S3-compatible stores (for example Neon object storage) only accept path-style URLs.
  S3_FORCE_PATH_STYLE: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
  // Stripe. sk_test_ for test mode, sk_live_ for real payments. Leave empty to keep payments unavailable.
  STRIPE_SECRET_KEY: z.string().optional().default(''),
  STRIPE_WEBHOOK_SECRET: z.string().optional().default(''),
  // Publishable key (pk_test_ / pk_live_, same mode as the secret key). Not a secret: it lets the
  // browser show Stripe's payment form in a pop-up. Leave empty to send buyers to Stripe's page.
  // A malformed value never breaks the site: stripePublishableKey() ignores it.
  STRIPE_PUBLISHABLE_KEY: z.string().optional().default(''),
  // Development and test only: point the Stripe client at a local stand-in (used by e2e tests).
  STRIPE_API_HOST: z.string().optional(),
  STRIPE_API_PORT: z.coerce.number().optional(),
  STRIPE_API_PROTOCOL: z.enum(['http', 'https']).optional(),
  // Encrypts webhook signing secrets at rest. Falls back to BETTER_AUTH_SECRET outside production;
  // required when APP_ENV is production (webhooks refuse to run without it).
  WEBHOOK_SECRETS_KEY: z.string().min(32).optional(),
  // Vercel Cron sends it as a bearer token to /api/cron/*. Without it, cron routes refuse to run.
  CRON_SECRET: z.string().min(16).optional(),
  // Sign in with Google (Google Cloud OAuth client). Leave empty to hide the button.
  GOOGLE_CLIENT_ID: z.string().optional(),
  GOOGLE_CLIENT_SECRET: z.string().optional(),
  // Sign in with Apple. APPLE_CLIENT_ID is the Services ID; the key is the .p8 file's contents.
  // The client secret JWT is generated from these at startup. Leave empty to hide the button.
  APPLE_CLIENT_ID: z.string().optional(),
  APPLE_TEAM_ID: z.string().optional(),
  APPLE_KEY_ID: z.string().optional(),
  APPLE_PRIVATE_KEY: z.string().optional(),
  // Mobile app universal links. The iOS app is matched by APPLE_TEAM_ID plus the bundle ID; the
  // Android app by the SHA-256 fingerprint(s) of its signing certificate (comma-separated, from
  // `eas credentials`). Leave empty and signing links keep opening in the browser.
  ANDROID_APP_CERT_SHA256: z.string().optional(),
  // Integrations marketplace OAuth apps. Leave empty to keep a connector unavailable.
  // Google Drive can reuse the Sign in with Google client (add the Drive API, scope and redirect).
  GOOGLE_DRIVE_CLIENT_ID: z.string().optional(),
  GOOGLE_DRIVE_CLIENT_SECRET: z.string().optional(),
  // Google Picker (choose files and folders in Drive): a browser API key restricted to this site
  // and the Picker API, and the Cloud project number. Without them the Drive import button is hidden.
  GOOGLE_PICKER_API_KEY: z.string().optional(),
  GOOGLE_CLOUD_PROJECT_NUMBER: z.string().regex(/^\d+$/).optional(),
  HUBSPOT_CLIENT_ID: z.string().optional(),
  HUBSPOT_CLIENT_SECRET: z.string().optional(),
  // Document Tools providers (server-side only; never sent to the browser). Leave empty to use the
  // labelled mock in development/staging; production then shows those tools as unavailable.
  // Adobe PDF Services (Office conversions, PDF to Word/Excel/PowerPoint, OCR).
  PDF_SERVICES_CLIENT_ID: z.string().optional(),
  PDF_SERVICES_CLIENT_SECRET: z.string().optional(),
  // OpenAI (AI document tools). Model is configurable; default gpt-5.4-mini.
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional().default('gpt-5.4-mini'),
});

let cached: z.infer<typeof schema> | undefined;

/**
 * Provider credentials for Document Tools. Each environment uses only its own variables: staging
 * never falls back to production credentials (there is no fallback at all).
 */
export function providerEnv() {
  const e = env();
  return {
    appEnv: e.APP_ENV,
    adobe:
      e.PDF_SERVICES_CLIENT_ID && e.PDF_SERVICES_CLIENT_SECRET
        ? { clientId: e.PDF_SERVICES_CLIENT_ID, clientSecret: e.PDF_SERVICES_CLIENT_SECRET }
        : null,
    openai: e.OPENAI_API_KEY ? { apiKey: e.OPENAI_API_KEY, model: e.OPENAI_MODEL } : null,
  };
}
export function env() {
  cached ??= schema.parse(process.env);
  return cached;
}
