import Link from 'next/link';
import {
  ArrowRight,
  Briefcase,
  Check,
  Coins,
  Combine,
  Download,
  FileStack,
  FormInput,
  ImageIcon,
  Layers,
  Lock,
  Minimize2,
  PenLine,
  Repeat,
  ScanText,
  Scissors,
  Send,
  Settings2,
  ShieldCheck,
  Signature,
  Star,
  Upload,
  Users,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { Laptop } from './laptop';
import { Eyebrow, GoldRibbon } from './decor';
import { Faq } from './faq';
import type { CreditProposal, ToolState } from '@/lib/marketing-v2';
import { DEMO_REVIEWS } from '@/lib/marketing-v2';
import { HERO_SHOT } from './assets';

const VALUES: { icon: LucideIcon; title: string; body: string }[] = [
  { icon: Coins, title: 'Pay Per Use', body: 'Pay for the document service you need.' },
  {
    icon: Layers,
    title: 'Document Credits',
    body: 'Reusable credits for a wider range of services.',
  },
  {
    icon: ShieldCheck,
    title: 'Secure Workflows',
    body: 'Private document handling and data protection.',
  },
  { icon: Zap, title: 'Fast Results', body: 'Go from upload to completed document.' },
  {
    icon: Briefcase,
    title: 'Business-Ready Tools',
    body: 'Tools for individuals and growing teams.',
  },
];

const STEPS: { icon: LucideIcon; title: string; body: string; href: string }[] = [
  {
    icon: Upload,
    title: 'Upload',
    body: 'Add your PDF. More file types are coming as conversion tools launch.',
    href: '/sign-up',
  },
  {
    icon: PenLine,
    title: 'Edit or Prepare',
    body: 'Use document tools to organize, compress or prepare the document.',
    href: '/app/tools',
  },
  {
    icon: Send,
    title: 'Send for Signature',
    body: 'If signatures are needed, add recipients and signing fields.',
    href: '/app/documents/new',
  },
  {
    icon: Download,
    title: 'Complete & Download',
    body: 'Download the processed result or the completed signed agreement.',
    href: '/app/documents',
  },
];

const CARDS: {
  slug: string;
  icon: LucideIcon;
  name: string;
  body: string;
  href: string;
  always?: boolean;
}[] = [
  {
    slug: 'send-for-signature',
    icon: Signature,
    name: 'eSignature Requests',
    body: 'Send documents to others for legally binding electronic signatures.',
    href: '/app/documents/new',
    always: true,
  },
  {
    slug: 'edit',
    icon: PenLine,
    name: 'PDF Editing',
    body: 'Add text, images and annotations to your PDFs.',
    href: '/app/tools/edit',
  },
  {
    slug: 'merge',
    icon: Combine,
    name: 'Merge PDF',
    body: 'Combine several PDFs into one document.',
    href: '/app/tools/merge',
  },
  {
    slug: 'split',
    icon: Scissors,
    name: 'Split PDF',
    body: 'Separate a PDF into multiple files.',
    href: '/app/tools/split',
  },
  {
    slug: 'compress',
    icon: Minimize2,
    name: 'Compress PDF',
    body: 'Reduce file size while keeping text sharp.',
    href: '/app/tools/compress',
  },
  {
    slug: 'convert-to-pdf',
    icon: Repeat,
    name: 'Convert PDF',
    body: 'Convert Word files and images to and from PDF.',
    href: '/app/tools/convert-to-pdf',
  },
  {
    slug: 'fill',
    icon: FormInput,
    name: 'Fill Forms',
    body: 'Complete and fill out PDF forms online.',
    href: '/app/tools/fill',
  },
  {
    slug: 'ocr',
    icon: ScanText,
    name: 'OCR & Scan',
    body: 'Make scanned documents searchable.',
    href: '/app/tools/ocr',
  },
  {
    slug: 'protect',
    icon: Lock,
    name: 'Protect PDF',
    body: 'Add a password to open your document.',
    href: '/app/tools/protect',
  },
  {
    slug: 'studio',
    icon: PenLine,
    name: 'Signature Studio',
    body: 'Design a custom signature to use when you sign.',
    href: '/signature-studio',
    always: true,
  },
];

const BUSINESS: { icon: LucideIcon; title: string; body: string; status?: string }[] = [
  {
    icon: Users,
    title: 'Collaboration',
    body: 'Work together on documents with your team in one place.',
  },
  {
    icon: Coins,
    title: 'Credits Included Monthly',
    body: "Get monthly document credits for your team's ongoing needs.",
    status: 'Coming soon',
  },
  {
    icon: FileStack,
    title: 'Shared Templates',
    body: 'Create reusable document templates for consistent, faster workflows.',
  },
  {
    icon: Settings2,
    title: 'Admin Controls',
    body: 'Manage users, access, and workspace activity.',
  },
];

export function HomeV2({
  toolStates,
  singlePrice,
  credits,
  localCurrency,
  showDemo,
  faq,
}: {
  toolStates: Record<string, ToolState>;
  singlePrice: string | null;
  credits: CreditProposal | null;
  localCurrency: string;
  showDemo: boolean;
  faq: { q: string; a: string }[];
}) {
  const creditValue = credits
    ? new Intl.NumberFormat('en-US', { style: 'currency', currency: credits.currency }).format(
        // Value of 100 credits: referenceCents is the price of one credit in cents.
        credits.referenceCents,
      )
    : null;
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden bg-primary text-white">
        <GoldRibbon className="inset-x-0 bottom-0 h-56 w-full" />
        <div
          className="absolute -top-40 -right-40 size-[520px] rounded-full bg-[radial-gradient(circle,rgba(216,175,104,0.18),transparent_65%)]"
          aria-hidden
        />
        <div className="relative mx-auto grid max-w-7xl items-center gap-12 px-4 pt-12 pb-20 sm:px-6 lg:grid-cols-[1fr_1.05fr] lg:pt-16 lg:pb-24">
          <div>
            <h1 className="font-display text-4xl leading-[1.08] text-white sm:text-5xl lg:text-[3.6rem]">
              Edit, Prepare, Sign, and Send Documents in{' '}
              <span className="relative inline-block text-gold italic">
                One Place
                <svg
                  aria-hidden
                  viewBox="0 0 200 12"
                  className="absolute -bottom-2 left-0 w-full"
                  fill="none"
                >
                  <path
                    d="M2 9 C 60 2, 140 2, 198 7"
                    stroke="#D8AF68"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
            </h1>
            <p className="mt-6 max-w-xl text-lg text-white/85">
              A complete document platform with eSignatures and practical document tools: organize,
              prepare, sign, and send your documents securely.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link
                href="/sign-up"
                data-track="home_primary_cta"
                className="inline-flex h-12 items-center gap-2 rounded-lg bg-gold px-6 font-semibold text-primary hover:bg-soft-gold"
              >
                Start Free <ArrowRight className="size-4" aria-hidden />
              </Link>
              <Link
                href="/pricing"
                data-track="home_pricing_cta"
                className="inline-flex h-12 items-center rounded-lg border border-white/50 px-6 font-semibold text-white hover:bg-white/10"
              >
                See Pricing
              </Link>
            </div>
            <ul className="mt-7 flex flex-wrap gap-x-6 gap-y-2 text-sm text-white/80">
              {[
                'No credit card required to create an account',
                'Pay per use or buy credits',
                'Document tools and eSignatures together',
              ].map((t) => (
                <li key={t} className="inline-flex items-center gap-2">
                  <Check className="size-4 text-gold" aria-hidden /> {t}
                </li>
              ))}
            </ul>
          </div>
          <Laptop {...HERO_SHOT} priority />
        </div>
      </section>

      {/* Value highlights */}
      <section aria-label="Highlights" className="border-b border-border bg-cream">
        <ul className="mx-auto grid max-w-7xl grid-cols-2 gap-y-6 px-4 py-7 sm:px-6 md:grid-cols-3 lg:grid-cols-5 lg:divide-x lg:divide-gold/30">
          {VALUES.map((v) => (
            <li key={v.title} className="flex items-start gap-3 lg:px-5">
              <v.icon className="mt-0.5 size-7 shrink-0 text-gold" strokeWidth={1.5} aria-hidden />
              <div>
                <p className="text-sm font-semibold text-heading">{v.title}</p>
                <p className="text-xs text-slate-600">{v.body}</p>
              </div>
            </li>
          ))}
        </ul>
      </section>

      {/* How it works */}
      <section className="bg-ivory py-16" aria-labelledby="how-heading">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Eyebrow>How it works</Eyebrow>
          <h2
            id="how-heading"
            className="mt-3 text-center font-display text-3xl text-heading sm:text-4xl"
          >
            Get Your Documents Done in 4 Simple Steps
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-center text-sm">
            An example of a complete workflow. Use only the steps you need: compressing a PDF never
            requires sending it for signature.
          </p>
          <ol className="mt-10 grid gap-5 md:grid-cols-2 lg:grid-cols-4">
            {STEPS.map((s, i) => (
              <li key={s.title} className="relative">
                <Link
                  href={s.href}
                  className="flex h-full flex-col rounded-2xl border border-border bg-white p-6 shadow-card transition hover:border-gold focus-visible:outline-2 focus-visible:outline-primary"
                >
                  <div className="flex items-center gap-3">
                    <span className="flex size-8 items-center justify-center rounded-full bg-soft-gold font-semibold text-primary">
                      {i + 1}
                    </span>
                    <s.icon className="size-7 text-gold" strokeWidth={1.5} aria-hidden />
                  </div>
                  <h3 className="mt-4 font-semibold text-heading">{s.title}</h3>
                  <p className="mt-1 text-sm">{s.body}</p>
                </Link>
              </li>
            ))}
          </ol>
        </div>
      </section>

      {/* Tools catalog */}
      <section className="bg-cream py-16" aria-labelledby="tools-heading" id="tools">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Eyebrow>All-in-one document tools</Eyebrow>
          <h2
            id="tools-heading"
            className="mt-3 text-center font-display text-3xl text-heading sm:text-4xl"
          >
            Everything You Need for Document Workflows
          </h2>
          <p className="mx-auto mt-3 max-w-2xl text-center text-sm">
            From eSignatures to practical PDF tools, Signature Tender gives you the essentials to
            prepare and complete your documents.
          </p>
          <ul className="mt-10 grid gap-4 sm:grid-cols-2 lg:grid-cols-5">
            {CARDS.map((c) => {
              const available = c.always || toolStates[c.slug] === 'available';
              const inner = (
                <>
                  <div className="flex items-start justify-between gap-2">
                    <span
                      className={`flex size-11 items-center justify-center rounded-xl ${available ? 'bg-soft-gold/60 text-primary' : 'bg-cream text-slate-400'}`}
                      aria-hidden
                    >
                      <c.icon className="size-5" strokeWidth={1.6} />
                    </span>
                    {!available ? (
                      <span className="rounded-full bg-cream px-2 py-0.5 text-[10px] font-semibold tracking-wide text-slate-600 uppercase">
                        Coming soon
                      </span>
                    ) : null}
                  </div>
                  <h3 className="mt-3 font-semibold text-heading">{c.name}</h3>
                  <p className="mt-1 flex-1 text-sm">{c.body}</p>
                  <span
                    className={`mt-3 text-sm font-semibold ${available ? 'text-primary' : 'text-slate-400'}`}
                  >
                    {available ? 'Open Tool →' : 'Not available yet'}
                  </span>
                </>
              );
              return (
                <li key={c.slug}>
                  {available ? (
                    <Link
                      href={c.href}
                      data-track="home_tool_card"
                      className="flex h-full flex-col rounded-2xl border border-border bg-white p-5 shadow-card transition hover:-translate-y-0.5 hover:border-gold focus-visible:outline-2 focus-visible:outline-primary motion-reduce:transition-none"
                    >
                      {inner}
                    </Link>
                  ) : (
                    <div
                      aria-disabled
                      className="flex h-full flex-col rounded-2xl border border-dashed border-border bg-white/70 p-5"
                    >
                      {inner}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      </section>

      {/* Payment model */}
      <section className="bg-ivory py-16" aria-labelledby="pay-heading">
        <div className="mx-auto grid max-w-7xl items-stretch gap-6 px-4 sm:px-6 lg:grid-cols-[1fr_1fr_1.05fr]">
          <div className="flex flex-col justify-center rounded-2xl bg-gradient-to-br from-soft-gold/40 to-cream p-7">
            <p className="text-xs font-semibold tracking-[0.2em] text-[#a27c3a] uppercase">
              Flexible payment model
            </p>
            <h2 id="pay-heading" className="mt-3 font-display text-3xl text-heading">
              A Payment Model That Fits Your Needs
            </h2>
            <p className="mt-3 text-sm">
              Pay once for a specific document task, or purchase reusable credits for more
              flexibility across our services.
            </p>
          </div>
          <div className="flex flex-col rounded-2xl border border-border bg-white p-7 shadow-card">
            <div className="flex items-center gap-3">
              <Coins className="size-8 text-gold" strokeWidth={1.5} aria-hidden />
              <h3 className="font-display text-2xl text-heading">Pay Per Use</h3>
            </div>
            <p className="mt-3 text-sm">
              Only pay when you need a document service. No subscription required.
            </p>
            <ul className="mt-4 flex flex-1 flex-col gap-2 text-sm">
              {[
                'One-time payment for an eligible task',
                'No need to buy credits in advance',
                'Clear price before checkout',
                singlePrice
                  ? `Send one document for signature: ${singlePrice}`
                  : 'Ideal for occasional document work',
              ].map((t) => (
                <li key={t} className="flex items-start gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden /> {t}
                </li>
              ))}
            </ul>
            <Link
              href="/pricing#pay-per-use"
              className="mt-6 inline-flex h-11 items-center justify-center rounded-lg border border-primary/30 font-semibold text-primary hover:bg-cream"
            >
              Explore Pay Per Use
            </Link>
          </div>
          <div className="relative flex flex-col overflow-hidden rounded-2xl bg-primary p-7 text-white shadow-card">
            <GoldRibbon className="inset-x-0 bottom-0 h-24 w-full opacity-60" />
            <div className="relative flex items-center gap-3">
              <Layers className="size-8 text-gold" strokeWidth={1.5} aria-hidden />
              <h3 className="font-display text-2xl text-white">Document Credits</h3>
            </div>
            <p className="relative mt-3 text-sm text-white/85">
              Purchase reusable credits and apply them across supported document tools and
              eSignature services.
            </p>
            <ul className="relative mt-4 flex flex-1 flex-col gap-2 text-sm text-white/90">
              {[
                creditValue
                  ? `100 credits = ${creditValue} ${credits!.currency}${localCurrency !== credits!.currency ? ' reference value' : ''} (or country equivalent)`
                  : 'One balance for many services',
                'Use credits across eligible document tools and eSignatures',
                'See the credit cost before processing',
                'Buy more credits whenever you need them',
              ].map((t) => (
                <li key={t} className="flex items-start gap-2">
                  <Check className="mt-0.5 size-4 shrink-0 text-gold" aria-hidden /> {t}
                </li>
              ))}
            </ul>
            <Link
              href="/pricing#credits"
              className="relative mt-6 inline-flex h-11 items-center justify-center rounded-lg bg-gold font-semibold text-primary hover:bg-soft-gold"
            >
              Buy Document Credits
            </Link>
          </div>
        </div>
      </section>

      {/* Business */}
      <section className="bg-cream py-16" aria-labelledby="biz-heading" id="business">
        <div className="mx-auto max-w-7xl px-4 sm:px-6">
          <Eyebrow>For teams &amp; businesses</Eyebrow>
          <h2
            id="biz-heading"
            className="mt-3 text-center font-display text-3xl text-heading sm:text-4xl"
          >
            Built for Teams and Growing Businesses
          </h2>
          <div className="mt-10 grid items-stretch gap-6 lg:grid-cols-[1fr_1.6fr]">
            <PhotoSlot label="Team collaboration photo" note="Licensed office photo goes here" />
            <ul className="grid gap-4 sm:grid-cols-2">
              {BUSINESS.map((b) => (
                <li
                  key={b.title}
                  className="flex flex-col rounded-2xl border border-border bg-white p-5 shadow-card"
                >
                  <div className="flex items-start justify-between">
                    <b.icon className="size-7 text-gold" strokeWidth={1.5} aria-hidden />
                    {b.status ? (
                      <span className="rounded-full bg-cream px-2 py-0.5 text-[10px] font-semibold tracking-wide text-slate-600 uppercase">
                        {b.status}
                      </span>
                    ) : null}
                  </div>
                  <h3 className="mt-3 font-semibold text-heading">{b.title}</h3>
                  <p className="mt-1 text-sm">{b.body}</p>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </section>

      {/* Reviews: fictional examples on staging only; hidden in production until real, consented reviews exist. */}
      {showDemo ? (
        <section className="bg-ivory py-16" aria-labelledby="reviews-heading">
          <div className="mx-auto grid max-w-7xl gap-8 px-4 sm:px-6 lg:grid-cols-[0.9fr_2fr]">
            <div>
              <p className="text-xs font-semibold tracking-[0.2em] text-[#a27c3a] uppercase">
                What our users say
              </p>
              <h2 id="reviews-heading" className="mt-3 font-display text-3xl text-heading">
                Trusted by Individuals and Businesses Alike
              </h2>
              <p className="mt-3 inline-block rounded-md bg-warning-bg px-2 py-1 text-xs font-semibold text-warning">
                Example reviews for the staging preview. Not real customers.
              </p>
            </div>
            <ul className="grid gap-4 md:grid-cols-3">
              {DEMO_REVIEWS.map((r) => (
                <li
                  key={r.name}
                  className="flex flex-col rounded-2xl border border-border bg-white p-5 shadow-card"
                >
                  <p className="sr-only">Rated {r.rating} out of 5</p>
                  <div className="flex gap-0.5 text-gold" aria-hidden>
                    {Array.from({ length: r.rating }, (_, i) => (
                      <Star key={i} className="size-4 fill-current" />
                    ))}
                  </div>
                  <blockquote className="mt-3 flex-1 text-sm">“{r.text}”</blockquote>
                  <div className="mt-4 flex items-center gap-3">
                    <span
                      className="flex size-10 items-center justify-center rounded-full bg-primary text-sm font-semibold text-gold"
                      aria-hidden
                    >
                      {r.initials}
                    </span>
                    <div>
                      <p className="text-sm font-semibold text-heading">{r.name}</p>
                      <p className="text-xs text-slate-600">{r.role} · Example</p>
                    </div>
                  </div>
                </li>
              ))}
            </ul>
          </div>
        </section>
      ) : null}

      {/* FAQ */}
      <section className="bg-cream py-16" aria-labelledby="faq-heading" id="faq">
        <div className="mx-auto grid max-w-7xl gap-8 px-4 sm:px-6 lg:grid-cols-[0.9fr_2fr]">
          <div>
            <p className="text-xs font-semibold tracking-[0.2em] text-[#a27c3a] uppercase">
              Frequently asked questions
            </p>
            <h2 id="faq-heading" className="mt-3 font-display text-3xl text-heading">
              Have Questions? We&apos;ve Got Answers.
            </h2>
            <p className="mt-3 text-sm">
              Quick answers about Signature Tender, our tools, credits, and more.
            </p>
          </div>
          <Faq items={faq} />
        </div>
      </section>

      <FinalCta
        title="Ready to Simplify Your Document Workflow?"
        body="Edit, prepare, sign, and send your documents, all in one convenient platform."
      />
    </>
  );
}

/** Placeholder until a licensed photo is supplied. Clearly labelled, never a fake image. */
export function PhotoSlot({ label, note }: { label: string; note: string }) {
  return (
    <div
      role="img"
      aria-label={label}
      className="relative flex min-h-[260px] items-center justify-center overflow-hidden rounded-2xl border border-dashed border-gold/60 bg-gradient-to-br from-white to-soft-gold/30"
    >
      <div className="text-center">
        <ImageIcon className="mx-auto size-10 text-gold" strokeWidth={1.3} aria-hidden />
        <p className="mt-2 text-sm font-semibold text-heading">{label}</p>
        <p className="text-xs text-slate-600">{note}</p>
      </div>
    </div>
  );
}

export function FinalCta({ title, body }: { title: string; body: string }) {
  return (
    <section className="bg-cream px-4 pb-16 sm:px-6">
      <div className="relative mx-auto flex max-w-7xl flex-col items-center gap-5 overflow-hidden rounded-3xl bg-primary px-6 py-12 text-center text-white sm:flex-row sm:justify-between sm:px-12 sm:text-left">
        <GoldRibbon className="inset-0 h-full w-full opacity-70" />
        <div className="relative">
          <h2 className="font-display text-3xl text-white">{title}</h2>
          <p className="mt-2 text-white/85">{body}</p>
        </div>
        <Link
          href="/sign-up"
          data-track="final_cta"
          className="relative inline-flex h-12 shrink-0 items-center gap-2 rounded-lg bg-gold px-7 font-semibold text-primary hover:bg-soft-gold"
        >
          Get Started Free <ArrowRight className="size-4" aria-hidden />
        </Link>
      </div>
    </section>
  );
}
