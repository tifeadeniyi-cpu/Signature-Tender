import 'server-only';
import { stripe, stripeConfigured, stripeLiveMode } from './stripe';

export interface StripeTaxStatus {
  status: 'active' | 'pending' | 'not_connected' | 'error';
  mode: 'test' | 'live' | null;
  /** Settings Stripe still needs (for example head_office). */
  missing: string[];
  originCountry: string | null;
  registrations: { country: string; state: string | null; type: string }[];
  message?: string;
}

/** Reads Stripe Tax settings and active registrations for the configured key (read-only). */
export async function stripeTaxStatus(): Promise<StripeTaxStatus> {
  if (!stripeConfigured())
    return {
      status: 'not_connected',
      mode: null,
      missing: [],
      originCountry: null,
      registrations: [],
    };
  const mode = stripeLiveMode() ? 'live' : 'test';
  try {
    const [settings, regs] = await Promise.all([
      stripe().tax.settings.retrieve(),
      stripe().tax.registrations.list({ status: 'active', limit: 100 }),
    ]);
    return {
      status: settings.status === 'active' ? 'active' : 'pending',
      mode,
      missing: settings.status_details?.pending?.missing_fields ?? [],
      originCountry: settings.head_office?.address?.country ?? null,
      registrations: regs.data.map((r) => ({
        country: r.country,
        state:
          (r.country_options as Record<string, { state?: string } | undefined>)[
            r.country.toLowerCase()
          ]?.state ?? null,
        type: Object.values(r.country_options as Record<string, { type?: string } | undefined>)
          .map((o) => o?.type)
          .filter(Boolean)
          .join(', '),
      })),
    };
  } catch (err) {
    return {
      status: 'error',
      mode,
      missing: [],
      originCountry: null,
      registrations: [],
      message: err instanceof Error ? err.message : 'Stripe could not be reached.',
    };
  }
}
