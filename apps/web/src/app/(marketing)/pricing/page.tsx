import Link from 'next/link';
import { fromMinorUnits, productCode } from '@st/core';
import { Check } from 'lucide-react';
import { getLocalizedPricing, getSelectableMarkets } from '@/lib/localized-pricing';
import { CountrySelector } from '@/components/pricing/country-selector';
import { PricingStrip } from '@/components/pricing-strip';
import { JsonLd } from '@/components/json-ld';
import { absoluteUrl, faqJsonLd, pageMetadata } from '@/lib/seo';
import { COUNTRY_CURRENCY } from '@st/core';
import { PricingV2 } from '@/components/site/pricing-v2';
import { getCreditProposal, getPublicToolStates, marketingV2Enabled } from '@/lib/marketing-v2';

export const dynamic = 'force-dynamic';

const TITLE = 'E-Signature Pricing: Pay Per Document, No Subscription | Signature Tender';
const DESCRIPTION =
  'Simple electronic signature pricing. Pay per signing request, save with prepaid credit packs, or choose an optional monthly plan. Recipients always sign free.';

export async function generateMetadata() {
  if (await marketingV2Enabled())
    return pageMetadata({
      title: 'Pricing: Pay Per Use, Document Credits and Business Plans | Signature Tender',
      description:
        'Pay once for a single document task, use reusable Document Credits across tools and eSignatures, or choose a business plan. Recipients always sign free.',
      path: '/pricing',
    });
  return pageMetadata({ title: TITLE, description: DESCRIPTION, path: '/pricing' });
}

function pricingFaq(singlePrice: string | null, creditsExpire: boolean | null) {
  return [
    {
      q: "What's the difference between Pay Per Use and Document Credits?",
      a: 'Pay Per Use lets you pay for one eligible task at a time. Document Credits are a reusable balance you can apply to several supported services.',
    },
    {
      q: 'How much is one Document Credit worth?',
      a: 'One Document Credit has a $0.01 USD purchase value (100 credits = $1.00), or an approved local equivalent. It is a prepaid service unit, not cash, and cannot be redeemed for money.',
    },
    {
      q: 'Can I use credits for both document tools and eSignatures?',
      a: 'Yes, for eligible services. Signing credits you already have keep their original rules and stay separate from Document Credits.',
    },
    {
      q: 'How many credits does each tool require?',
      a: 'Each tool shows its credit cost before you confirm. Most tasks cost 100 to 300 credits ($1 to $3). OCR, translation and AI tools are priced by pages or words, and the exact cost is shown before you run them.',
    },
    {
      q: 'Do credits expire?',
      a:
        creditsExpire === false
          ? 'Purchased credits are planned not to expire, subject to final terms. Monthly plan credits follow the plan’s own terms.'
          : 'Validity follows the terms shown at purchase. Monthly plan credits follow the plan’s own terms.',
    },
    {
      q: 'Can I buy more credits later?',
      a: 'Yes. You will be able to buy more packages from Billing & Credits whenever you need them.',
    },
    {
      q: 'Do you offer plans for teams or organizations?',
      a: 'Yes. Business plans add monthly credits and team features such as shared templates, roles and reporting.',
    },
    {
      q: 'Can I upgrade my plan later?',
      a: 'Yes, under the plan change and billing rules shown in Billing & Credits.',
    },
    {
      q: 'Do people receiving my signing requests have to pay?',
      a: 'No. Recipients sign from a secure email link and are never charged.',
    },
    {
      q: 'Do I need a subscription to use Document Tools?',
      a: `No. You can pay per task${singlePrice ? ` (sending one document for signature is ${singlePrice})` : ''} or use prepaid credits.`,
    },
  ];
}

export default async function PricingPage() {
  if (await marketingV2Enabled()) {
    const [{ prices, country, explicit, note }, markets, credits, states] = await Promise.all([
      getLocalizedPricing(),
      getSelectableMarkets(),
      getCreditProposal(),
      getPublicToolStates(),
    ]);
    const single = prices.find((p) => p.code === 'single_request');
    const local = COUNTRY_CURRENCY[country] ?? 'USD';
    const faq = pricingFaq(
      single?.display ?? null,
      credits ? credits.purchasedCreditsExpire : null,
    );
    return (
      <>
        <JsonLd data={{ '@context': 'https://schema.org', ...faqJsonLd(faq) }} />
        <PricingV2
          singlePrice={single?.display ?? null}
          credits={credits}
          toolStates={states}
          currencyNote={
            credits && local !== credits.currency
              ? `Local ${local} prices for Document Credits are not approved yet, so ${credits.currency} reference prices are shown.`
              : null
          }
          countrySelector={
            <div>
              <CountrySelector markets={markets} country={country} explicit={explicit} />
              {note ? <p className="mt-2 text-center text-sm">{note}</p> : null}
            </div>
          }
          faq={faq}
        />
      </>
    );
  }
  const [{ plans, prices, country, explicit, note }, markets] = await Promise.all([
    getLocalizedPricing(),
    getSelectableMarkets(),
  ]);
  const single = prices.find((p) => p.code === 'single_request');
  const singleLabel = single ? single.display : null;
  const faq = [
    {
      q: 'Do I need a subscription to send documents for signature?',
      a: `No. Pay for each signing request${singleLabel ? ` (${singleLabel})` : ''} or buy a credit pack. Monthly plans are optional, for people who send often.`,
    },
    {
      q: 'What does one signing request include?',
      a: 'One document, up to five signers, email invitations and reminders, and the completed PDF with its audit certificate.',
    },
    {
      q: 'Do recipients pay to sign?',
      a: 'No. Recipients sign from a secure email link without an account and never pay.',
    },
    {
      q: 'Do prepaid credits expire?',
      a: 'Prepaid credits do not expire at launch, subject to final terms.',
    },
  ];
  const offers = [
    ...prices.map((p) => ({
      '@type': 'Offer',
      name: p.name,
      price: String(fromMinorUnits(p.amountCents, p.currency)),
      priceCurrency: p.currency.toUpperCase(),
      description: p.credits === 1 ? 'One signing request' : `${p.credits} signing requests`,
    })),
    ...plans
      .filter((p) => !p.isCustom && p.monthlyPriceCents !== null)
      .map((p) => ({
        '@type': 'Offer',
        name: p.name,
        price: (p.monthlyPriceCents! / 100).toFixed(2),
        priceCurrency: p.currency.toUpperCase(),
        description: p.description,
        priceSpecification: {
          '@type': 'UnitPriceSpecification',
          price: (p.monthlyPriceCents! / 100).toFixed(2),
          priceCurrency: p.currency.toUpperCase(),
          unitCode: 'MON',
        },
      })),
  ];
  const jsonLd = {
    '@context': 'https://schema.org',
    '@graph': [
      {
        '@type': 'SoftwareApplication',
        name: 'Signature Tender',
        applicationCategory: 'BusinessApplication',
        operatingSystem: 'Web browser',
        url: absoluteUrl('/pricing'),
        ...(offers.length ? { offers } : {}),
      },
      faqJsonLd(faq),
    ],
  };
  return (
    <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6">
      <JsonLd data={jsonLd} />
      <h1 className="text-center font-display text-4xl">Electronic Signature Pricing</h1>
      <p className="mx-auto mt-3 max-w-2xl text-center">
        One signing request includes one document, up to five signers, email invitations and
        reminders, and the completed document with its audit certificate. Recipients never pay to
        sign.
      </p>
      <div className="mt-6">
        <CountrySelector markets={markets} country={country} explicit={explicit} />
        {note ? <p className="mt-2 text-center text-sm">{note}</p> : null}
      </div>

      <section className="mt-12" aria-labelledby="payg">
        <h2 id="payg" className="mb-4 font-display text-2xl">
          Pay as you go
        </h2>
        <PricingStrip prices={prices} />
        <p className="mt-3 text-sm">
          Prepaid credits do not expire at launch, subject to final terms.
        </p>
      </section>

      <section className="mt-14" aria-labelledby="plans">
        <h2 id="plans" className="mb-4 font-display text-2xl">
          Monthly plans for frequent senders
        </h2>
        <ul className="grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
          {plans.map((p) => (
            <li
              key={p.code}
              data-track={productCode('plan', p.code)}
              className="flex flex-col rounded-2xl border border-border bg-white p-5 shadow-card"
            >
              <h3 className="font-display text-xl">{p.name}</h3>
              <p className="mt-2 text-2xl font-semibold text-heading">
                {p.isCustom || p.displayMonthly === null ? 'Custom' : p.displayMonthly}
                {!p.isCustom && p.displayMonthly !== null ? (
                  <span className="text-sm font-normal"> / month</span>
                ) : null}
              </p>
              <p className="mt-2 text-sm">{p.description}</p>
              <ul className="mt-4 flex flex-col gap-2 text-sm">
                <li className="flex gap-2">
                  <Check className="size-4 shrink-0 text-success" aria-hidden />
                  {p.includedRequests
                    ? `${p.includedRequests} requests per month`
                    : p.isCustom
                      ? 'Configurable volume'
                      : 'No monthly commitment'}
                </li>
                <li className="flex gap-2">
                  <Check className="size-4 shrink-0 text-success" aria-hidden />
                  {p.displayOverage !== null
                    ? `${p.displayOverage} per additional request`
                    : 'Negotiated rates'}
                </li>
              </ul>
            </li>
          ))}
        </ul>
      </section>

      <section className="mt-14" aria-labelledby="pricing-faq">
        <h2 id="pricing-faq" className="mb-6 font-display text-2xl">
          Pricing questions
        </h2>
        <dl className="grid gap-6 sm:grid-cols-2">
          {faq.map((f) => (
            <div key={f.q}>
              <dt className="font-semibold text-heading">{f.q}</dt>
              <dd className="mt-1 text-sm">{f.a}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-8 text-sm">
          Need a custom signature too?{' '}
          <Link
            href="/signature-studio"
            data-track="product:studio_start"
            className="font-semibold text-primary hover:underline"
          >
            Design one in Signature Studio
          </Link>
          .
        </p>
      </section>
    </div>
  );
}
