import { describe, expect, it, vi } from 'vitest';

describe('googleTagAllowed', () => {
  it('is off without a tag id', async () => {
    vi.resetModules(); vi.stubEnv('NEXT_PUBLIC_GOOGLE_TAG_ID', '');
    const { googleTagAllowed } = await import('./google-tag');
    expect(googleTagAllowed('/')).toBe(false);
  });
  it('loads on marketing pages and the payment confirmation page only', async () => {
    vi.resetModules(); vi.stubEnv('NEXT_PUBLIC_GOOGLE_TAG_ID', 'AW-123');
    const { googleTagAllowed } = await import('./google-tag');
    for (const p of ['/', '/pricing', '/solutions/e-signature-without-subscription', '/compare/docusign-alternative', '/signature-studio', '/sign-up', '/app/billing/return'])
      expect(googleTagAllowed(p), p).toBe(true);
    for (const p of ['/sign/abc123token', '/app/documents/1', '/app/billing', '/admin', '/r/x', '/retrieve', '/my-documents', '/reset-password', '/invite/t', '/verify', '/api/stripe/webhook'])
      expect(googleTagAllowed(p), p).toBe(false);
    vi.unstubAllEnvs();
  });
});
