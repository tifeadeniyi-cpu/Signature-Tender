import { test, expect } from '@playwright/test';
import { signUpWithWorkspace } from './auth';

const PASSWORD = 'correct-horse-battery-staple';

test('asks for two-factor sign-in from the third sign-in, and "Remind me later" skips it', async ({
  page,
  baseURL,
}) => {
  // Sign-up and verification is sign-in one: no prompt yet.
  const email = await signUpWithWorkspace(page);
  const prompt = page.getByRole('dialog', { name: 'Protect your account' });
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Dashboard');
  await expect(prompt).toHaveCount(0);

  // Two more sign-ins (they share the browser's cookies).
  for (let i = 0; i < 2; i++) {
    const res = await page.request.post('/api/auth/sign-in/email', {
      headers: { origin: baseURL!, 'content-type': 'application/json' },
      data: { email, password: PASSWORD },
    });
    expect(res.status()).toBe(200);
  }

  await page.goto('/app');
  await expect(prompt).toBeVisible();
  await expect(prompt.getByRole('link', { name: 'Set it up now' })).toHaveAttribute(
    'href',
    '/app/settings/security',
  );

  // Not shown on the security page itself.
  await page.goto('/app/settings/security');
  await expect(prompt).toHaveCount(0);

  await page.goto('/app');
  await prompt.getByRole('button', { name: 'Remind me later' }).click();
  await expect(prompt).toHaveCount(0);
  await page.reload();
  await expect(page.getByRole('main')).toBeVisible();
  await expect(prompt).toHaveCount(0);
});
