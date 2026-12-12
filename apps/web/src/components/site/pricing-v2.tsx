import Link from 'next/link';
import {
  ArrowRight,
  Building2,
  Check,
  CloudUpload,
  Coins,
  Combine,
  CreditCard,
  FileOutput,
  FormInput,
  Layers,
  LayoutGrid,
  Lock,
  Minimize2,
  PenLine,
  Repeat,
  ScanText,
  Scissors,
  ShieldCheck,
  Signature,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Laptop } from './laptop';
import { GoldRibbon } from './decor';
import { Faq } from './faq';
import { FinalCta } from './home-v2';
import { PricingSubnav } from './pricing-subnav';
import { CreditPackages } from './credit-packages';
import { PRICING_SHOT } from './assets';
import type { CreditProposal, ToolState } from '@/lib/marketing-v2';

const USAGE_ICONS: Record<string, LucideIcon> = {
  edit: PenLine,
  merge: Combine,
  split: Scissors,
  compress: Minimize2,
  'convert-to-pdf': Repeat,
  fill: FormInput,
  protect: Lock,
  ocr: ScanText,
  'send-for-signature': Signature,
};

function money(cents: number, currency: string) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency }).format(cents / 100);
}

export interface PricingV2Props {
  singlePrice: string | null;
  credits: CreditProposal | null;
  toolStates: Record<string, ToolState>;
  /** Shown when Document Credit prices are not approved for the visitor's currency. */
  currencyNote: string | null;
  countrySelector: React.ReactNode;
  faq: { q: string; a: string }[];
}

export function PricingV2({
  singlePrice,
  credits,
  toolStates,
  currencyNote,
  countrySelector,
  faq,
}: PricingV2Props) {
  const cur = credits?.currency ?? 'USD';
  const ref = credits ? money(Math.round(credits.referenceCents * 100), cur) : null;
  const proposed = credits?.status !== 'approved';
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden bg-primary text-white">
        <GoldRibbon className="inset-x-0 bottom-0 h-44 w-full" />
        <div className="relative mx-auto grid max-w-7xl items-center gap-10 px-4 pt-10 pb-16 sm:px-6 lg:grid-cols-[1.05fr_1fr] lg:pt-14">
          <div>
            <p className="inline-block rounded-full border border-gold/70 px-4 py-1 text-xs font-semibold tracking-[0.2em] text-gold">
              PRICING
            </p>
            <h1 className="mt-5 font-display text-4xl leading-tight text-white sm:text-6xl">
              Flexible Ways to Pay
            </h1>
            <p className="mt-4 max-w-xl text-lg text-white/85">
              Pay for a single task when you need it, or use Document Credits for more flexibility
              across eligible tools.
            </p>
            <ul className="mt-7 grid max-w-xl grid-cols-2 gap-x-5 gap-y-3 text-sm text-white/90 sm:flex sm:flex-wrap">
              {(
                [
                  [Zap, 'No subscription required'],
                  [Layers, 'Two payment options'],
                  [LayoutGrid, 'Use credits across eligible tools'],
                  [ShieldCheck, 'Secure document workflows'],
                ] as [LucideIcon, string][]
              ).map(([I, t]) => (
                <li key={t} className="inline-flex items-center gap-2">
                  <I className="size-5 text-gold" strokeWidth={1.5} aria-hidden /> {t}
                </li>
              ))}
            </ul>
          </div>
          <Laptop {...PRICING_SHOT} priority />
        </div>
      </section>

      <PricingSubnav />

      <div className="bg-ivory">
        <div className="mx-auto max-w-7xl px-4 pt-6 sm:px-6">
          {countrySelector}
          {proposed ? (
            <p className="mx-auto mt-3 max-w-3xl rounded-lg bg-warning-bg px-3 py-2 text-center text-xs text-warning">
              Staging preview: Document Credit packages, credit costs and business plans below are
              proposals and can&apos;t be bought yet. Pay Per Use shows the live price.
            </p>
          ) : null}
        </div>

        {/* Payment models */}
        <section
          id="overview"
          className="scroll-mt-36 px-4 pt-10 sm:px-6"
          aria-labelledby="models-heading"
        >
          <div className="mx-auto max-w-7xl">
            <h2
              id="models-heading"
              className="text-center font-display text-3xl text-heading sm:text-4xl"
            >
              Choose the Payment Model That Fits You
            </h2>
            <p className="mt-2 text-center text-sm">
              Use Signature Tender your way, for a single task or with reusable Document Credits
              across more services.
            </p>
            <div className="mt-8 grid gap-6 lg:grid-cols-2">
              <article
                id="pay-per-use"
                className="flex scroll-mt-36 flex-col rounded-2xl border border-border bg-white p-6 shadow-card sm:p-7"
              >
                <div className="flex items-start gap-4">
                  <CreditCard
                    className="size-10 shrink-0 text-gold"
                    strokeWidth={1.4}
                    aria-hidden
                  />
                  <div>
                    <h3 className="font-display text-2xl text-heading">Pay Per Use (One-Time)</h3>
                    <p className="mt-1 text-sm">
                      A simple, one-time payment for the specific task you need.
                    </p>
                  </div>
                </div>
                <div className="mt-5 grid flex-1 gap-5 sm:grid-cols-[1fr_auto]">
                  <ul className="flex flex-col gap-2 text-sm">
                    {[
                      'Pay only for what you use',
                      'No credit purchase required',
                      'No subscription required',
                      'Great for occasional or one-off needs',
                    ].map((t) => (
                      <li key={t} className="flex items-start gap-2">
                        <Check className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden /> {t}
                      </li>
                    ))}
                  </ul>
                  {singlePrice ? (
                    <div className="self-start rounded-xl bg-soft-gold/40 px-5 py-4 text-center">
                      <p className="text-xs font-semibold text-heading">Example:</p>
                      <p className="font-display text-4xl text-heading">{singlePrice}</p>
                      <p className="text-xs">Send one document for signature</p>
                    </div>
                  ) : null}
                </div>
                <Link
                  href="/app/tools"
                  data-track="pricing_ppu_cta"
                  className="mt-6 inline-flex h-11 items-center justify-center gap-2 rounded-lg border border-primary/30 font-semibold text-primary hover:bg-cream"
                >
                  Use a Tool &amp; Pay As You Go <ArrowRight className="size-4" aria-hidden />
                </Link>
              </article>

              <article className="flex flex-col rounded-2xl border-2 border-gold/70 bg-gradient-to-br from-white to-soft-gold/30 p-6 shadow-card sm:p-7">
                <div className="flex items-start gap-4">
                  <Coins className="size-10 shrink-0 text-gold" strokeWidth={1.4} aria-hidden />
                  <div>
                    <h3 className="font-display text-2xl text-heading">
                      Document Credits (More Use, More Flexibility)
                    </h3>
                    <p className="mt-1 text-sm">
                      Reusable credits that give you flexibility across more document services.
                    </p>
                  </div>
                </div>
                <div className="mt-5 grid flex-1 gap-5 sm:grid-cols-[1fr_auto]">
                  <ul className="flex flex-col gap-2 text-sm">
                    {[
                      'Use credits across eligible document tools and eSignature services',
                      ref
                        ? `100 credits equal ${ref} ${cur} (or country equivalent)`
                        : 'One balance for many tasks',
                      'Handle a wide range of document tasks from one balance',
                      ...(credits && !credits.purchasedCreditsExpire
                        ? ['Purchased credits don’t expire (subject to final terms)']
                        : []),
                      'Ideal for individuals, teams, and businesses',
                    ].map((t) => (
                      <li key={t} className="flex items-start gap-2">
                        <Check className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden /> {t}
                      </li>
                    ))}
                  </ul>
                  {ref ? (
                    <div className="self-start rounded-xl bg-white px-5 py-4 text-center shadow-sm">
                      <p className="text-xs font-semibold text-heading">100 Credits =</p>
                      <p className="font-display text-4xl text-heading">{ref}</p>
                      <p className="text-xs">({cur} reference value)</p>
                    </div>
                  ) : null}
                </div>
                <a
                  href="#credits"
                  data-track="pricing_credits_cta"
                  className="mt-6 inline-flex h-11 items-center justify-center gap-2 rounded-lg bg-gold font-semibold text-primary hover:bg-soft-gold"
                >
                  Buy Document Credits <ArrowRight className="size-4" aria-hidden />
                </a>
              </article>
            </div>
          </div>
        </section>

        {/* How credits work */}
        <section className="px-4 pt-10 sm:px-6" aria-labelledby="how-credits">
          <div className="mx-auto max-w-7xl rounded-2xl border border-border bg-white p-6 shadow-card sm:p-8">
            <div className="flex items-start gap-4">
              <Coins className="size-10 shrink-0 text-gold" strokeWidth={1.4} aria-hidden />
              <div>
                <h2 id="how-credits" className="font-display text-2xl text-heading sm:text-3xl">
                  How Document Credits Work
                </h2>
                <p className="mt-1 text-sm">
                  A simple, flexible system that gives you reusable credits for supported document
                  tools and eSignature services.
                </p>
              </div>
            </div>
            <ol className="mt-6 grid gap-4 md:grid-cols-3">
              {(
                [
                  [
                    CloudUpload,
                    'Choose a Tool or Service',
                    'Select the document task you need, such as merging, compressing, or sending for signature.',
                  ],
                  [
                    Layers,
                    'See the Credit Cost',
                    'Each tool shows the number of credits required before you proceed.',
                  ],
                  [
                    ShieldCheck,
                    'Use Your Credits',
                    'Confirm the task and the credits are applied from your balance. Opening a tool or previewing is never charged.',
                  ],
                ] as [LucideIcon, string, string][]
              ).map(([I, t, b], i) => (
                <li
                  key={t}
                  className="relative rounded-xl border border-border bg-ivory p-5 text-center"
                >
                  <span className="absolute -top-3 left-4 flex size-7 items-center justify-center rounded-full bg-gold text-sm font-semibold text-primary">
                    {i + 1}
                  </span>
                  <I className="mx-auto size-8 text-primary" strokeWidth={1.4} aria-hidden />
                  <h3 className="mt-2 font-display text-lg text-heading">{t}</h3>
                  <p className="mt-1 text-sm">{b}</p>
                </li>
              ))}
            </ol>
          </div>
        </section>

        {/* Packages + usage */}
        {credits ? (
          <section
            id="credits"
            className="scroll-mt-36 px-4 pt-10 sm:px-6"
            aria-labelledby="packages-heading"
          >
            <div className="mx-auto grid max-w-7xl gap-6 lg:grid-cols-[1.1fr_1fr]">
              <div className="rounded-2xl border border-border bg-white p-6 shadow-card sm:p-7">
                <div className="flex items-start gap-4">
                  <Layers className="size-10 shrink-0 text-gold" strokeWidth={1.4} aria-hidden />
                  <div>
                    <h2
                      id="packages-heading"
                      className="font-display text-2xl text-heading sm:text-3xl"
                    >
                      Document Credit Packages
                    </h2>
                    <p className="mt-1 text-sm">
                      A flexible credit model for broader use across document tools and eSignature
                      services. Every package has the same price per credit.
                    </p>
                  </div>
                </div>
                {currencyNote ? (
                  <p className="mt-3 text-xs text-slate-600">{currencyNote}</p>
                ) : null}
                <div className="mt-5">
                  <CreditPackages
                    purchasable={false}
                    packages={credits.packages.map((p) => ({
                      credits: p.credits,
                      price: money(p.amountCents, cur),
                      unit: money(Math.round(p.amountCents / p.credits), cur),
                      use: p.use,
                    }))}
                  />
                </div>
              </div>
              <div className="rounded-2xl border border-border bg-white p-6 shadow-card sm:p-7">
                <h2 className="font-display text-2xl text-heading sm:text-3xl">
                  Typical Credit Usage
                </h2>
                <p className="mt-1 text-sm">
                  Examples of common tasks and the credits required per standard task.
                </p>
                <table className="mt-4 w-full text-sm">
                  <caption className="sr-only">Credits required per tool</caption>
                  <thead>
                    <tr className="border-b border-border text-left text-xs text-slate-600">
                      <th scope="col" className="py-2 font-semibold">
                        Tool / Service
                      </th>
                      <th scope="col" className="py-2 text-right font-semibold">
                        Credits ({cur} ref.)
                      </th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {credits.usage.map((u) => {
                      const I = USAGE_ICONS[u.tool] ?? FileOutput;
                      const available =
                        u.tool === 'send-for-signature' || toolStates[u.tool] === 'available';
                      return (
                        <tr key={u.tool}>
                          <td className="py-2 pr-2">
                            <span className="flex items-center gap-2">
                              <I className="size-4 shrink-0 text-primary" aria-hidden />
                              <span>
                                {available ? (
                                  <Link
                                    href={
                                      u.tool === 'send-for-signature'
                                        ? '/app/documents/new'
                                        : `/app/tools/${u.tool}`
                                    }
                                    className="font-medium text-heading hover:underline"
                                  >
                                    {u.label}
                                  </Link>
                                ) : (
                                  <span className="font-medium text-heading">{u.label}</span>
                                )}
                                {u.detail ? (
                                  <span className="text-slate-500"> ({u.detail})</span>
                                ) : null}
                                {!available ? (
                                  <span className="ml-1 text-[11px] text-slate-500">· soon</span>
                                ) : null}
                              </span>
                            </span>
                          </td>
                          <td className="py-2 text-right whitespace-nowrap">
                            <span className="rounded-md bg-soft-gold/50 px-2 py-0.5 font-semibold text-heading">
                              {u.credits} credits
                            </span>{' '}
                            <span className="text-slate-500">
                              ({money(Math.round(u.credits * credits.referenceCents), cur)})
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                <p className="mt-3 text-xs text-slate-600">
                  Paying once and paying with credits can differ: a signing request is{' '}
                  {singlePrice ?? 'priced'} as Pay Per Use. Credits are about flexibility, not a
                  guaranteed discount. Page or size limits are shown before you confirm.
                </p>
              </div>
            </div>
          </section>
        ) : null}

        {/* Business plans */}
        {credits ? (
          <section
            id="plans"
            className="scroll-mt-36 px-4 pt-10 sm:px-6"
            aria-labelledby="plans-heading"
          >
            <div className="mx-auto grid max-w-7xl gap-6 rounded-2xl border border-border bg-white p-6 shadow-card sm:p-8 lg:grid-cols-[0.9fr_2.4fr]">
              <div>
                <Building2 className="size-10 text-gold" strokeWidth={1.4} aria-hidden />
                <h2 id="plans-heading" className="mt-2 font-display text-3xl text-heading">
                  Business Plans
                </h2>
                <p className="mt-2 text-sm">
                  For teams, departments, and organizations that need more capacity, collaboration,
                  and administration. Monthly credits come with team features; they are not a
                  discount on credits.
                </p>
              </div>
              <ul className="grid gap-4 md:grid-cols-3">
                {credits.plans.map((p) => (
                  <li
                    key={p.code}
                    className={`relative flex flex-col rounded-2xl border p-5 text-center ${p.recommended ? 'border-2 border-gold bg-ivory' : 'border-border'}`}
                  >
                    {p.recommended ? (
                      <span className="absolute -top-3 left-1/2 -translate-x-1/2 rounded-full bg-gold px-3 py-0.5 text-xs font-semibold text-primary">
                        Recommended
                      </span>
                    ) : null}
                    <h3 className="font-display text-xl text-heading">{p.name}</h3>
                    <p className="mt-1">
                      <span className="font-display text-3xl text-heading">
                        {money(p.monthlyCents, cur)}
                      </span>
                      <span className="text-sm">/month</span>
                    </p>
                    <ul className="mt-4 flex flex-1 flex-col gap-1.5 text-left text-sm">
                      {[
                        `Includes ${p.credits.toLocaleString('en-US')} credits/month`,
                        ...p.features,
                      ].map((f) => (
                        <li key={f} className="flex items-start gap-2">
                          <Check className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden /> {f}
                        </li>
                      ))}
                    </ul>
                    <button
                      type="button"
                      disabled
                      className={`mt-5 h-11 rounded-lg font-semibold disabled:cursor-not-allowed disabled:opacity-70 ${p.recommended ? 'bg-gold text-primary' : 'border border-primary/30 text-primary'}`}
                    >
                      Choose {p.name}
                    </button>
                    <p className="mt-1 text-[11px] text-slate-500">
                      Proposed plan · not yet available
                    </p>
                  </li>
                ))}
              </ul>
            </div>
          </section>
        ) : null}

        {/* Compare */}
        <section
          id="compare"
          className="scroll-mt-36 px-4 pt-10 sm:px-6"
          aria-labelledby="compare-heading"
        >
          <div className="mx-auto max-w-7xl overflow-x-auto rounded-2xl border border-border bg-white p-6 shadow-card sm:p-8">
            <h2 id="compare-heading" className="font-display text-2xl text-heading sm:text-3xl">
              Compare the options
            </h2>
            <table className="mt-4 w-full min-w-[620px] text-left text-sm">
              <thead>
                <tr className="border-b border-border text-xs text-slate-600">
                  <th scope="col" className="py-2 font-semibold">
                    {' '}
                  </th>
                  <th scope="col" className="py-2 font-semibold">
                    Pay Per Use
                  </th>
                  <th scope="col" className="py-2 font-semibold">
                    Document Credits
                  </th>
                  <th scope="col" className="py-2 font-semibold">
                    Business Plans
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {[
                  ['How you pay', 'Once per task', 'Prepaid package', 'Monthly subscription'],
                  ['Commitment', 'None', 'None', 'Monthly, cancel per plan terms'],
                  [
                    'Works across tools',
                    'The task you pay for',
                    'Eligible tools and eSignatures',
                    'Eligible tools and eSignatures',
                  ],
                  ['Team features', 'No', 'No', 'Yes'],
                  [
                    'Best for',
                    'Occasional tasks',
                    'Repeat and varied tasks',
                    'Teams and organizations',
                  ],
                ].map(([k, ...v]) => (
                  <tr key={k}>
                    <th scope="row" className="py-2.5 pr-3 font-semibold text-heading">
                      {k}
                    </th>
                    {v.map((x, i) => (
                      <td key={i} className="py-2.5 pr-3">
                        {x}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>

        {/* FAQ */}
        <section className="px-4 py-12 sm:px-6" aria-labelledby="pricing-faq">
          <div className="mx-auto max-w-7xl">
            <h2 id="pricing-faq" className="font-display text-3xl text-heading">
              Frequently Asked Questions
            </h2>
            <div className="mt-6">
              <Faq items={faq} columns={2} />
            </div>
          </div>
        </section>
      </div>

      <FinalCta
        title="Ready to Edit, Prepare, and Sign?"
        body="Create your account for free, then choose the payment option that works for you."
      />
    </>
  );
}
