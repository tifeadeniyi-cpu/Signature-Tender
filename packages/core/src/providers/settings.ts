import { z } from 'zod';

/**
 * External provider settings (app_config `providers.settings`, edited in Founder Admin). Limits
 * are conservative by default. Costs are configurable estimates: provider prices change, so the
 * admin enters current rates; nothing here buys anything.
 */
export const providerSettingsSchema = z.object({
  adobe: z.object({
    enabled: z.boolean(),
    /** Free development tier: 500 document transactions per month. */
    freeMonthlyTransactions: z.number().int().min(0),
    /** Hard stop on live transactions per month (defaults to the free tier). */
    monthlyTransactionLimit: z.number().int().min(0),
    /** Estimated cost per transaction beyond the free tier, in millionths of a USD. */
    costPerTransactionMicros: z.number().int().min(0),
    dailySpendLimitMicros: z.number().int().min(0),
    monthlySpendLimitMicros: z.number().int().min(0),
    hardLimit: z.boolean(),
  }),
  openai: z.object({
    enabled: z.boolean(),
    model: z.string().min(1).max(80),
    /** Price per million tokens in millionths of a USD (enter current rates; 0 = not set). */
    inputPerMillionMicros: z.number().int().min(0),
    outputPerMillionMicros: z.number().int().min(0),
    dailySpendLimitMicros: z.number().int().min(0),
    monthlySpendLimitMicros: z.number().int().min(0),
    /** Most document text sent in one request (characters). */
    maxInputChars: z.number().int().min(1000).max(400_000),
    maxOutputTokens: z.number().int().min(100).max(16_000),
    hardLimit: z.boolean(),
  }),
});
export type ProviderSettings = z.infer<typeof providerSettingsSchema>;

export const DEFAULT_PROVIDER_SETTINGS: ProviderSettings = {
  adobe: {
    enabled: true,
    freeMonthlyTransactions: 500,
    monthlyTransactionLimit: 500,
    costPerTransactionMicros: 0,
    dailySpendLimitMicros: 0,
    monthlySpendLimitMicros: 0,
    hardLimit: true,
  },
  openai: {
    enabled: true,
    model: 'gpt-5.4-mini',
    inputPerMillionMicros: 0,
    outputPerMillionMicros: 0,
    dailySpendLimitMicros: 2_000_000,
    monthlySpendLimitMicros: 20_000_000,
    maxInputChars: 60_000,
    maxOutputTokens: 2_000,
    hardLimit: true,
  },
};

export function resolveProviderSettings(stored: unknown): ProviderSettings {
  const s = (stored && typeof stored === 'object' ? stored : {}) as Partial<ProviderSettings>;
  const merged = {
    adobe: { ...DEFAULT_PROVIDER_SETTINGS.adobe, ...(s.adobe ?? {}) },
    openai: { ...DEFAULT_PROVIDER_SETTINGS.openai, ...(s.openai ?? {}) },
  };
  const p = providerSettingsSchema.safeParse(merged);
  return p.success ? p.data : DEFAULT_PROVIDER_SETTINGS;
}

/** Credentials and environment, passed in by the web layer (never read from the browser). */
export interface ProviderEnv {
  appEnv: 'development' | 'test' | 'staging' | 'production';
  adobe?: { clientId: string; clientSecret: string } | null;
  openai?: { apiKey: string; model?: string | null } | null;
}

export type ProviderMode = 'live' | 'mock' | 'unavailable';

/** Live with credentials; a clearly labelled mock outside production; otherwise unavailable. */
export function providerMode(env: ProviderEnv, provider: 'adobe' | 'openai'): ProviderMode {
  const configured = provider === 'adobe' ? Boolean(env.adobe) : Boolean(env.openai);
  if (configured) return 'live';
  return env.appEnv === 'production' ? 'unavailable' : 'mock';
}

export const ALERT_THRESHOLDS = [50, 75, 90, 100] as const;
