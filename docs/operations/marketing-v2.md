# Redesigned homepage and pricing page (staging only)

Flag `marketing_v2_enabled` (environments: development, staging). When it is off, which it is in
production and in the e2e test environment, the current header, footer, homepage and pricing page
render exactly as before. `e2e/marketing-v2.spec.ts` switches it on for its own tests.

## What it shows

- **Header:** Sign Documents, Document Tools menu (built from the tool catalog and feature flags;
  unbuilt tools are marked "Soon" and are not links), Pricing, For Business, Resources, country /
  currency picker (global pricing service), Log In, Get Started Free.
- **Homepage:** hero with a real app screenshot in a drawn laptop, value strip, 4 steps, tool
  catalog, payment models, business features, reviews, FAQ, final CTA, footer.
- **Pricing:** hero, section tabs, Pay Per Use vs Document Credits, how credits work, packages,
  typical credit usage, business plans, comparison, FAQ, final CTA.

## Where numbers come from

- Pay Per Use example: the live, active single-request price for the visitor's country.
- Document Credits, credit usage and business plans: `app_config` key `document_credits.proposal`
  (status `proposed`). While proposed, buy buttons are disabled and a staging notice explains why.
  The founder chose the mockup image values: Starter $14.99 / 100 credits, Team $29.99 / 300,
  Business $59.99 / 1,000; Protect PDF 10 credits, OCR 15, Send for Signature 20.
- No "save" or "best value" claims: every package has the same price per credit.
- Non-US visitors see a note that local Document Credit prices are not approved yet.

## Placeholders and examples

- The team photo is a labelled placeholder until a licensed photo is supplied.
- Reviews are fictional examples, visibly labelled, and only render outside production.
- Laptop screenshots are real captures of the app with a fictional demo account (Jordan Ellis,
  Northstar Consulting Demo). Regenerate with
  `npx playwright test -c playwright.local.config.ts scripts/capture-marketing-shots.spec.ts`
  (a local config whose `testDir` includes `scripts`), which writes `public/marketing/*.png`.

## Not done yet

Credit purchase and plan checkout, testimonial management in Founder Admin, editable homepage
content, and conversion tracking beyond `data-track` attributes.
