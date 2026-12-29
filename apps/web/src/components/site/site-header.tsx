'use client';
import Image from 'next/image';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useRef, useState, useTransition } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, ChevronDown, Globe, Menu, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { BRAND_ASSETS } from '@/lib/brand-assets';
import { authClient } from '@/lib/auth-client';
import { setCountryAction } from '@/lib/market-actions';
import type { SelectableMarket } from '@/components/pricing/country-selector';

export interface ToolMenuItem {
  label: string;
  href: string;
  available: boolean;
}
export interface ToolMenuGroup {
  title: string;
  items: ToolMenuItem[];
}

const RESOURCES = [
  {
    label: 'FAQ',
    href: '/product#faq',
    description: 'Answers about signing, pricing and security',
  },
  {
    label: 'Solutions',
    href: '/solutions',
    description: 'E-signatures for small business, real estate, HR and more',
  },
  {
    label: 'Compare',
    href: '/compare',
    description: 'How we compare with other e-signature tools',
  },
  {
    label: 'Get your documents',
    href: '/retrieve',
    description: 'Find a completed copy sent to your email',
  },
  { label: 'Verify a certificate', href: '/verify', description: 'Check a completion certificate' },
];

/** Closes a popover on outside click or Escape. */
function useDismiss(open: boolean, close: () => void) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (!open) return;
    const onDown = (e: MouseEvent) => !ref.current?.contains(e.target as Node) && close();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
    };
  }, [open, close]);
  return ref;
}

function Availability({ available }: { available: boolean }) {
  return available ? null : (
    <span className="ml-2 rounded-full bg-cream px-2 py-0.5 text-[10px] font-semibold tracking-wide text-slate-600 uppercase">
      Soon
    </span>
  );
}

function ToolsMenu({ groups, active }: { groups: ToolMenuGroup[]; active: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  return (
    <li ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="nav-tools"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'relative inline-flex items-center gap-1 py-2 whitespace-nowrap text-white/90 hover:text-white',
          active &&
            'text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:rounded after:bg-gold',
        )}
      >
        Document Tools
        <ChevronDown
          className={cn('size-4 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open ? (
        <div
          id="nav-tools"
          className="absolute top-full left-1/2 z-50 mt-3 w-[min(92vw,760px)] -translate-x-1/2 rounded-2xl border border-border bg-white p-5 text-heading shadow-card"
        >
          <div className="grid grid-cols-2 gap-5 md:grid-cols-4">
            {groups.map((g) => (
              <div key={g.title}>
                <p className="text-xs font-semibold tracking-wider text-gold uppercase">
                  {g.title}
                </p>
                <ul className="mt-2 flex flex-col gap-1">
                  {g.items.map((i) => (
                    <li key={i.label}>
                      {i.available ? (
                        <Link
                          href={i.href}
                          onClick={() => setOpen(false)}
                          className="block rounded-lg px-2 py-1.5 text-sm hover:bg-cream"
                        >
                          {i.label}
                        </Link>
                      ) : (
                        <span className="block px-2 py-1.5 text-sm text-slate-500">
                          {i.label}
                          <Availability available={false} />
                        </span>
                      )}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="mt-4 flex items-center justify-between border-t border-border pt-3 text-sm">
            <span className="text-slate-600">Tools marked Soon are still being built.</span>
            <Link
              href="/app/tools"
              onClick={() => setOpen(false)}
              className="font-semibold text-primary"
            >
              All Document Tools <ArrowRight className="inline size-4" aria-hidden />
            </Link>
          </div>
        </div>
      ) : null}
    </li>
  );
}

function ResourcesMenu({ active }: { active: boolean }) {
  const [open, setOpen] = useState(false);
  const ref = useDismiss(open, () => setOpen(false));
  return (
    <li ref={ref} className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls="nav-resources"
        onClick={() => setOpen((o) => !o)}
        className={cn(
          'relative inline-flex items-center gap-1 py-2 whitespace-nowrap text-white/90 hover:text-white',
          active &&
            'text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:rounded after:bg-gold',
        )}
      >
        Resources
        <ChevronDown
          className={cn('size-4 transition-transform', open && 'rotate-180')}
          aria-hidden
        />
      </button>
      {open ? (
        <ul
          id="nav-resources"
          className="absolute top-full left-1/2 z-50 mt-3 w-72 -translate-x-1/2 rounded-xl border border-border bg-white p-2 text-heading shadow-card"
        >
          {RESOURCES.map((i) => (
            <li key={i.href}>
              <Link
                href={i.href}
                onClick={() => setOpen(false)}
                className="block rounded-lg px-3 py-2 hover:bg-cream"
              >
                <span className="block text-sm font-semibold">{i.label}</span>
                <span className="block text-xs text-slate-600">{i.description}</span>
              </Link>
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** Compact country / currency picker for the header. Uses the global pricing service. */
function CurrencyPicker({
  markets,
  country,
  explicit,
  dark = true,
}: {
  markets: SelectableMarket[];
  country: string;
  explicit: boolean;
  dark?: boolean;
}) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const current = markets.find((m) => m.countryCode === country);
  const [value, setValue] = useState(explicit ? country : 'auto');
  if (markets.length === 0) return null;
  return (
    <label
      className={cn(
        'relative inline-flex items-center gap-1.5 text-sm',
        dark ? 'text-white/90' : 'text-heading',
      )}
    >
      <Globe className="size-4" aria-hidden />
      <span className="sr-only">Country and currency for prices</span>
      <select
        value={value}
        disabled={pending}
        onChange={(e) => {
          const next = e.target.value;
          setValue(next);
          start(async () => {
            await setCountryAction(next);
            router.refresh();
          });
        }}
        className={cn(
          'cursor-pointer appearance-none rounded-md bg-transparent py-1 pr-5 pl-0 text-sm font-medium focus:outline-2 focus:outline-gold disabled:opacity-60',
          dark ? 'text-white' : 'text-heading',
        )}
      >
        <option value="auto" className="text-heading">
          {current ? `${current.countryCode} (${current.currency})` : 'Automatic'}
        </option>
        {markets.map((m) => (
          <option key={m.countryCode} value={m.countryCode} className="text-heading">
            {m.name} ({m.currency})
          </option>
        ))}
      </select>
      <ChevronDown className="pointer-events-none absolute right-0 size-3.5" aria-hidden />
      <span aria-live="polite" className="sr-only">
        {pending ? 'Updating prices' : ''}
      </span>
    </label>
  );
}

/**
 * Redesigned public header (staging): Midnight Navy with gold accents, a Document Tools menu
 * driven by the feature registry, the country picker and sign-in actions. Phones get a
 * slide-out menu with expandable groups.
 */
export function SiteHeader({
  toolGroups,
  markets,
  country,
  explicit,
}: {
  toolGroups: ToolMenuGroup[];
  markets: SelectableMarket[];
  country: string;
  explicit: boolean;
}) {
  const pathname = usePathname();
  const [drawer, setDrawer] = useState(false);
  const [openGroup, setOpenGroup] = useState<string | null>(null);
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session?.user);
  useEffect(() => {
    document.body.style.overflow = drawer ? 'hidden' : '';
    if (!drawer) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && setDrawer(false);
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [drawer]);

  const link = (href: string, label: string, match?: string) => {
    const active = Boolean(match && pathname === match);
    return (
      <li>
        <Link
          href={href}
          aria-current={active ? 'page' : undefined}
          className={cn(
            'relative py-2 whitespace-nowrap text-white/90 hover:text-white',
            active &&
              'font-semibold text-white after:absolute after:inset-x-0 after:-bottom-0.5 after:h-0.5 after:rounded after:bg-gold',
          )}
        >
          {label}
        </Link>
      </li>
    );
  };

  const mobileGroups: {
    title: string;
    links: { label: string; href: string; available?: boolean }[];
  }[] = [
    {
      title: 'Document Tools',
      links: [
        ...toolGroups.flatMap((g) => g.items),
        { label: 'All Document Tools', href: '/app/tools', available: true },
      ],
    },
    { title: 'Resources', links: RESOURCES },
  ];

  return (
    <header className="sticky top-0 z-40 border-b border-gold/20 bg-primary text-white">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <Link href="/" aria-label="Signature Tender home" className="shrink-0">
          <Image
            {...BRAND_ASSETS.reversed}
            alt="Signature Tender"
            className="h-auto w-36 sm:w-40"
            priority
            sizes="160px"
          />
        </Link>
        <nav aria-label="Main" className="hidden lg:block">
          <ul className="flex items-center gap-5 text-sm font-medium xl:gap-7">
            {link('/product', 'Sign Documents', '/product')}
            <ToolsMenu groups={toolGroups} active={pathname.startsWith('/tools')} />
            {link('/pricing', 'Pricing', '/pricing')}
            {link('/product#business', 'For Business')}
            <ResourcesMenu
              active={['/solutions', '/compare', '/retrieve', '/verify'].includes(pathname)}
            />
          </ul>
        </nav>
        <div className="flex items-center gap-2 sm:gap-3">
          <div className="hidden xl:block">
            <CurrencyPicker markets={markets} country={country} explicit={explicit} />
          </div>
          {signedIn ? (
            <Link
              href="/app"
              className="inline-flex h-10 items-center rounded-lg bg-gold px-4 text-sm font-semibold text-primary hover:bg-soft-gold"
            >
              Go to Dashboard
            </Link>
          ) : (
            <>
              <Link
                href="/sign-in"
                className="hidden h-10 items-center rounded-lg border border-white/40 px-4 whitespace-nowrap text-sm font-semibold text-white hover:bg-white/10 sm:inline-flex"
              >
                Log In
              </Link>
              <Link
                href="/sign-up"
                className="inline-flex h-10 items-center gap-1 rounded-lg bg-gold px-4 whitespace-nowrap text-sm font-semibold text-primary hover:bg-soft-gold"
              >
                Get Started Free <ArrowRight className="hidden size-4 sm:inline" aria-hidden />
              </Link>
            </>
          )}
          <button
            type="button"
            className="inline-flex size-10 items-center justify-center rounded-lg hover:bg-white/10 lg:hidden"
            aria-label="Open menu"
            aria-expanded={drawer}
            aria-controls="site-menu"
            onClick={() => setDrawer(true)}
          >
            <Menu className="size-6" aria-hidden />
          </button>
        </div>
      </div>

      {drawer
        ? createPortal(
            <div className="fixed inset-0 z-50 lg:hidden">
              <button
                type="button"
                aria-label="Close menu"
                className="absolute inset-0 bg-black/40"
                onClick={() => setDrawer(false)}
              />
              <div
                id="site-menu"
                role="dialog"
                aria-modal="true"
                aria-label="Menu"
                className="absolute inset-y-0 right-0 flex w-[min(88vw,380px)] flex-col bg-primary-dark text-white shadow-2xl"
              >
                <div className="flex items-center justify-between px-4 py-3">
                  <Image
                    {...BRAND_ASSETS.reversed}
                    alt="Signature Tender"
                    className="h-auto w-36"
                    sizes="144px"
                  />
                  <button
                    type="button"
                    autoFocus
                    className="inline-flex size-10 items-center justify-center rounded-lg hover:bg-white/10"
                    aria-label="Close menu"
                    onClick={() => setDrawer(false)}
                  >
                    <X className="size-6" aria-hidden />
                  </button>
                </div>
                <nav aria-label="Mobile" className="flex-1 overflow-y-auto px-4 pb-6">
                  <ul className="flex flex-col divide-y divide-white/10 text-base">
                    <li>
                      <Link
                        href="/product"
                        onClick={() => setDrawer(false)}
                        className="block py-3.5"
                      >
                        Sign Documents
                      </Link>
                    </li>
                    {mobileGroups.map((g) => (
                      <li key={g.title}>
                        <button
                          type="button"
                          aria-expanded={openGroup === g.title}
                          onClick={() => setOpenGroup((o) => (o === g.title ? null : g.title))}
                          className="flex w-full items-center justify-between py-3.5"
                        >
                          {g.title}
                          <ChevronDown
                            className={cn(
                              'size-4 transition-transform',
                              openGroup === g.title && 'rotate-180',
                            )}
                            aria-hidden
                          />
                        </button>
                        {openGroup === g.title ? (
                          <ul className="mb-3 flex flex-col gap-1 pl-3 text-sm">
                            {g.links.map((l) =>
                              l.available === false ? (
                                <li key={l.label} className="py-1.5 text-white/50">
                                  {l.label} · Soon
                                </li>
                              ) : (
                                <li key={l.label}>
                                  <Link
                                    href={l.href}
                                    onClick={() => setDrawer(false)}
                                    className="block py-1.5 text-white/90"
                                  >
                                    {l.label}
                                  </Link>
                                </li>
                              ),
                            )}
                          </ul>
                        ) : null}
                      </li>
                    ))}
                    <li>
                      <Link
                        href="/pricing"
                        onClick={() => setDrawer(false)}
                        className="block py-3.5"
                      >
                        Pricing
                      </Link>
                    </li>
                    <li>
                      <Link
                        href="/product#business"
                        onClick={() => setDrawer(false)}
                        className="block py-3.5"
                      >
                        For Business
                      </Link>
                    </li>
                  </ul>
                  <div className="mt-4 rounded-lg bg-white/5 p-3">
                    <CurrencyPicker markets={markets} country={country} explicit={explicit} />
                  </div>
                  <div className="mt-5 grid gap-3">
                    {signedIn ? (
                      <Link
                        href="/app"
                        className="inline-flex h-12 items-center justify-center rounded-lg bg-gold font-semibold text-primary-dark"
                      >
                        Go to Dashboard
                      </Link>
                    ) : (
                      <>
                        <Link
                          href="/sign-up"
                          className="inline-flex h-12 items-center justify-center rounded-lg bg-gold font-semibold text-primary-dark"
                        >
                          Get Started Free
                        </Link>
                        <Link
                          href="/sign-in"
                          className="inline-flex h-12 items-center justify-center rounded-lg border border-white/40 font-semibold"
                        >
                          Log In
                        </Link>
                      </>
                    )}
                  </div>
                </nav>
              </div>
            </div>,
            document.body,
          )
        : null}
    </header>
  );
}
