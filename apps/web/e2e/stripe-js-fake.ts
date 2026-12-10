import type { Page } from '@playwright/test';

const STUB = `http://localhost:${12111}`;

/**
 * Stands in for Stripe.js in the browser (the test machine cannot reach js.stripe.com). Its
 * "embedded checkout" draws a Pay button inside the pop-up. Paying asks the local Stripe stand-in
 * to send the signed webhook, exactly like the hosted test page, then reports completion, as
 * Stripe's onComplete does. The app's own code path is unchanged.
 */
export async function fakeStripeJs(page: Page) {
  await page.route(/^https:\/\/js\.stripe\.com\/.*stripe\.js/, (route) =>
    route.fulfill({
      contentType: 'application/javascript',
      body: `window.Stripe = function () {
        return {
          createEmbeddedCheckoutPage: async function (opts) {
            var id = opts.clientSecret.split('_secret_')[0];
            var root;
            return {
              mount: function (el) {
                root = el;
                el.innerHTML = '<p>Test card form (Stripe.js stand-in)</p><button type="button">Pay with test card</button>';
                el.querySelector('button').addEventListener('click', async function () {
                  await fetch('https://api.stripe.com/__stub_pay/' + id, { method: 'POST' });
                  opts.onComplete && opts.onComplete();
                });
              },
              destroy: function () { if (root) root.innerHTML = ''; },
              unmount: function () {},
            };
          },
        };
      };`,
    }),
  );
  await page.route(/^https:\/\/api\.stripe\.com\/__stub_pay\//, async (route) => {
    const id = route.request().url().split('/').pop()!;
    const r = await fetch(`${STUB}/pay/${id}`, { method: 'POST', redirect: 'manual' });
    await route.fulfill({ status: r.status === 303 ? 200 : 500, body: 'ok' });
  });
}
