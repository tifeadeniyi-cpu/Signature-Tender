import Link from 'next/link';
import {
  activeServicePricing,
  allowanceProposal,
  creditPriceMinor,
  formatCreditMoney,
  listCreditRates,
  listServicePriceVersions,
  publishedRates,
  rateHeadline,
  servicePriceListSchema,
  signingRewardImpact,
  DOC_CREDIT_MARKETS,
  getTaxSettings,
} from '@st/core';
import { stripeTaxStatus } from '@/lib/stripe-tax';
import { withBillingSystem } from '@st/db';
import { Card, CardHeader } from '@/components/ui/card';
import { Alert, Badge } from '@/components/ui/feedback';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { cn } from '@/lib/cn';
import { ActionForm, ServicePriceEditor } from './forms';
import {
  approveAllowancesAction,
  approveRewardsAction,
  discardServiceDraftAction,
  previewServiceDraftAction,
  publishRateAction,
  publishServiceDraftAction,
  saveRateDraftAction,
  saveServiceDraftAction,
  saveTaxAction,
  startServiceDraftAction,
} from './actions';

export const metadata = { title: 'Global Pricing & Markets' };
export const dynamic = 'force-dynamic';

const TABS = [
  ['conversion', 'Credit Conversion'],
  ['packages', 'Credit Packages'],
  ['services', 'Service Pricing'],
  ['usage', 'Usage-Based Pricing'],
  ['markets', 'Market & Currency Pricing'],
  ['rewards', 'Promotional Rewards'],
  ['history', 'Pricing History'],
] as const;
type Tab = (typeof TABS)[number][0];

const when = (d: Date | string | null | undefined) =>
  d
    ? new Intl.DateTimeFormat('en-US', {
        dateStyle: 'medium',
        timeStyle: 'short',
        timeZone: 'UTC',
      }).format(new Date(d)) + ' UTC'
    : '—';
const input = 'h-9 w-full rounded-lg border border-border px-2 text-sm';
const fmt = (n: number) => n.toLocaleString('en-US');

export default async function PricingMarketsPage({
  searchParams,
}: {
  searchParams: Promise<{ tab?: string; currency?: string }>;
}) {
  const { user } = await requireAdmin('settings.manage', 'pricing-markets');
  const actor = { userId: user.id };
  const sp = await searchParams;
  const tab: Tab = (TABS.find(([k]) => k === sp.tab)?.[0] ?? 'conversion') as Tab;
  const [rates, active, versions, pricing] = await Promise.all([
    listCreditRates(db(), actor).catch(() => null),
    withBillingSystem(db(), (tx) => publishedRates(tx)),
    listServicePriceVersions(db(), actor).catch(() => []),
    activeServicePricing(db()),
  ]);
  if (!rates) return <Alert tone="info">Only platform admins can manage pricing.</Alert>;
  const usd = active.find((r) => r.currency === 'USD') ?? null;
  const centsPerCredit = usd ? creditPriceMinor(usd) : 100;
  const draft = versions.find((v) => v.status === 'draft') ?? null;
  const draftPrices = draft ? servicePriceListSchema.safeParse(draft.prices) : null;
  const currency = (
    ['USD', 'CAD', 'GBP', 'AUD'].includes(sp.currency ?? '') ? sp.currency : 'USD'
  ) as string;
  const cur = active.find((r) => r.currency === currency) ?? usd;
  const rateDrafts = rates.filter((r) => r.status === 'draft');
  const scheduled = rates.filter(
    (r) => r.status === 'published' && r.effectiveAt && new Date(r.effectiveAt) > new Date(),
  );

  return (
    <div className="flex flex-col gap-6">
      <div>
        <p className="text-xs font-semibold tracking-wide text-slate-text uppercase">
          Billing &amp; Revenue
        </p>
        <h1 className="font-display text-3xl text-heading">Global Pricing &amp; Markets</h1>
        <p className="text-sm">
          Credit rates, packages and service prices are versioned. Drafts change nothing; a
          published version applies to new purchases and new quotes from its effective date. Past
          purchases and charges keep the version they used.
        </p>
      </div>
      <nav aria-label="Pricing sections" className="flex flex-wrap gap-2">
        {TABS.map(([k, label]) => (
          <Link
            key={k}
            href={`/admin/pricing-markets?tab=${k}`}
            aria-current={tab === k ? 'page' : undefined}
            className={cn(
              'rounded-lg px-3 py-2 text-sm font-semibold',
              tab === k
                ? 'border-b-2 border-gold bg-primary text-white'
                : 'border border-border bg-white text-heading hover:border-gold',
            )}
          >
            {label}
          </Link>
        ))}
      </nav>

      {tab === 'conversion' || tab === 'packages' ? (
        <>
          <Card>
            <CardHeader
              title={
                tab === 'conversion' ? 'Credit conversion in force' : 'Purchase options in force'
              }
            />
            <table className="w-full text-sm">
              <thead className="text-left text-xs text-slate-text">
                <tr>
                  <th className="py-2">Currency</th>
                  <th>Rate</th>
                  <th>Presets (display order)</th>
                  <th>Custom amount</th>
                  <th>Minimum</th>
                  <th>Maximum</th>
                  <th>Needs approval above</th>
                  <th>Effective</th>
                </tr>
              </thead>
              <tbody>
                {active.map((r) => (
                  <tr key={r.id} className="border-t border-border">
                    <td className="py-2 font-semibold">{r.currency}</td>
                    <td>{rateHeadline(r)}</td>
                    <td>
                      {r.packages
                        .map((c) =>
                          formatCreditMoney(Math.round(c * creditPriceMinor(r)), r.currency),
                        )
                        .join(' · ')}
                    </td>
                    <td>{r.allowCustom ? 'Yes' : 'No'}</td>
                    <td>
                      {formatCreditMoney(
                        Math.round(r.minCredits * creditPriceMinor(r)),
                        r.currency,
                      )}
                    </td>
                    <td>
                      {formatCreditMoney(
                        Math.round(r.maxCredits * creditPriceMinor(r)),
                        r.currency,
                      )}
                    </td>
                    <td>
                      {r.reviewAboveCredits
                        ? formatCreditMoney(
                            Math.round(r.reviewAboveCredits * creditPriceMinor(r)),
                            r.currency,
                          )
                        : '—'}
                    </td>
                    <td className="text-xs">{when(r.effectiveAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {scheduled.length ? (
              <Alert tone="info" className="mt-3">
                Scheduled:{' '}
                {scheduled
                  .map(
                    (s) =>
                      `${s.currency} ${rateHeadline({ per100Minor: s.per100Minor, currency: s.currency })} from ${when(s.effectiveAt)}`,
                  )
                  .join('; ')}
                .
              </Alert>
            ) : null}
          </Card>

          <Card>
            <CardHeader title={`New ${currency} version`} />
            <p className="mb-3 text-sm">
              Start from the version in force and change what you need.{' '}
              {tab === 'conversion'
                ? 'The price of one credit sets the conversion for every package.'
                : 'Presets are purchase amounts; each must buy whole credits.'}
            </p>
            <div className="mb-3 flex gap-2 text-sm">
              {['USD', 'CAD', 'GBP', 'AUD'].map((c) => (
                <Link
                  key={c}
                  href={`/admin/pricing-markets?tab=${tab}&currency=${c}`}
                  className={cn(
                    'rounded-md border px-2 py-1',
                    c === currency ? 'border-gold bg-ivory font-semibold' : 'border-border',
                  )}
                >
                  {c}
                </Link>
              ))}
            </div>
            {cur ? (
              <ActionForm action={saveRateDraftAction} submit="Save draft">
                <input type="hidden" name="currency" value={currency} />
                <div className="grid gap-3 text-sm sm:grid-cols-3">
                  <label className="flex flex-col gap-1">
                    Price of 100 credits ({currency})
                    <input
                      name="pricePer100"
                      defaultValue={(cur.per100Minor / 100).toFixed(2)}
                      className={input}
                      readOnly={tab === 'packages'}
                    />
                  </label>
                  <label className="flex flex-col gap-1 sm:col-span-2">
                    Preset amounts, in display order ({currency})
                    <input
                      name="presets"
                      defaultValue={cur.packages
                        .map((c) => ((c * creditPriceMinor(cur)) / 100).toFixed(2))
                        .join(', ')}
                      className={input}
                      readOnly={tab === 'conversion'}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    Minimum purchase
                    <input
                      name="minimum"
                      defaultValue={((cur.minCredits * creditPriceMinor(cur)) / 100).toFixed(2)}
                      className={input}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    Maximum purchase
                    <input
                      name="maximum"
                      defaultValue={((cur.maxCredits * creditPriceMinor(cur)) / 100).toFixed(2)}
                      className={input}
                    />
                  </label>
                  <label className="flex flex-col gap-1">
                    Founder approval above
                    <input
                      name="reviewAbove"
                      defaultValue={
                        cur.reviewAboveCredits
                          ? ((cur.reviewAboveCredits * creditPriceMinor(cur)) / 100).toFixed(2)
                          : ''
                      }
                      placeholder="No review step"
                      className={input}
                    />
                  </label>
                  <label className="flex items-center gap-2">
                    <input type="checkbox" name="allowCustom" defaultChecked={cur.allowCustom} />{' '}
                    Custom Amount enabled
                  </label>
                  <label className="flex flex-col gap-1 sm:col-span-2">
                    Why it is changing
                    <input name="note" required minLength={3} className={input} />
                  </label>
                </div>
              </ActionForm>
            ) : null}
          </Card>

          {rateDrafts.length ? (
            <Card>
              <CardHeader title="Drafts waiting to be published" />
              <ul className="flex flex-col gap-3">
                {rateDrafts.map((d) => (
                  <li key={d.id} className="rounded-xl border border-border p-3 text-sm">
                    <p className="font-semibold text-heading">
                      {d.currency} · {rateHeadline(d)} · presets{' '}
                      {d.packages
                        .map((c) =>
                          formatCreditMoney(Math.round((c * d.per100Minor) / 100), d.currency),
                        )
                        .join(', ')}
                    </p>
                    <p className="text-xs text-slate-text">
                      {d.note} · created {when(d.createdAt)}
                    </p>
                    <ActionForm
                      action={publishRateAction.bind(null, d.id)}
                      submit="Publish"
                      confirm="Publish this version? New purchases use it from its effective date."
                      variant="gold"
                    >
                      <label className="mt-2 flex flex-col gap-1 text-xs">
                        Effective (leave empty for now)
                        <input
                          type="datetime-local"
                          name="effectiveAt"
                          className="h-8 w-60 rounded border border-border px-2"
                        />
                      </label>
                    </ActionForm>
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </>
      ) : null}

      {tab === 'services' || tab === 'usage' ? (
        <Card>
          <CardHeader
            title={tab === 'services' ? 'Service pricing' : 'Usage-based pricing'}
            action={
              draft ? (
                <Badge tone="warning">Draft open</Badge>
              ) : (
                <Badge tone="success">Version in force since {when(pricing.effectiveAt)}</Badge>
              )
            }
          />
          <p className="mb-3 text-sm">
            {tab === 'services'
              ? `Credits per billable operation. 100 credits = ${formatCreditMoney(Math.round(centsPerCredit * 100))}; every chargeable service costs at least the minimum charge, once per operation.`
              : 'Billing unit, included usage and the extra credits for each started block above it. Customers see the unit and the exact quote before running.'}
          </p>
          {!draft ? (
            <>
              <table className="mb-3 w-full text-sm">
                <thead className="text-left text-xs text-slate-text">
                  <tr>
                    <th className="py-2">Service</th>
                    <th>Credits</th>
                    <th>Unit</th>
                    <th>Included</th>
                    <th>Extra</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {pricing.prices.map((p) => (
                    <tr key={p.service} className="border-t border-border">
                      <td className="py-1.5">{p.label}</td>
                      <td>{p.credits}</td>
                      <td>per {p.unit}</td>
                      <td>{p.includedUnits ? fmt(p.includedUnits) : '—'}</td>
                      <td>
                        {p.additionalCredits
                          ? `${p.additionalCredits} per ${fmt(p.blockUnits)}`
                          : '—'}
                      </td>
                      <td>
                        {p.active
                          ? p.status === 'approved'
                            ? 'Approved'
                            : 'Proposed'
                          : 'Inactive'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <ActionForm action={startServiceDraftAction} submit="Edit prices (start a draft)" />
            </>
          ) : draftPrices?.success ? (
            <>
              <ServicePriceEditor
                draftId={draft.id}
                prices={draftPrices.data}
                minChargeUSD={(draft.minChargeMinor as Record<string, number>).USD ?? 100}
                note={draft.note}
                view={tab === 'services' ? 'pricing' : 'usage'}
                creditPriceCents={centsPerCredit}
                save={saveServiceDraftAction.bind(null, draft.id)}
              />
              <div className="mt-4 flex flex-wrap items-start gap-6 border-t border-border pt-4">
                <ActionForm
                  action={previewServiceDraftAction.bind(null, draft.id)}
                  submit="Preview changes"
                  variant="secondary"
                />
                <ActionForm
                  action={publishServiceDraftAction.bind(null, draft.id)}
                  submit="Publish pricing"
                  variant="gold"
                  confirm="Publish these service prices? Quotes use them from the effective date."
                >
                  <label className="flex flex-col gap-1 text-xs">
                    Schedule effective date (empty = now)
                    <input
                      type="datetime-local"
                      name="effectiveAt"
                      className="h-8 w-60 rounded border border-border px-2"
                    />
                  </label>
                </ActionForm>
                <ActionForm
                  action={discardServiceDraftAction.bind(null, draft.id)}
                  submit="Discard draft"
                  variant="secondary"
                  confirm="Discard this draft? Nothing is published."
                />
              </div>
            </>
          ) : (
            <Alert tone="error">This draft could not be read.</Alert>
          )}
        </Card>
      ) : null}

      {tab === 'markets' ? (
        <>
          <Markets active={active} minCharge={pricing.minChargeMinor} />
          <TaxCard />
        </>
      ) : null}
      {tab === 'rewards' ? <Rewards actor={actor} /> : null}
      {tab === 'history' ? <History rates={rates} versions={versions} /> : null}
    </div>
  );
}

function Markets({
  active,
  minCharge,
}: {
  active: Awaited<ReturnType<typeof publishedRates>>;
  minCharge: Record<string, number>;
}) {
  return (
    <Card>
      <CardHeader title="Markets" />
      <p className="mb-3 text-sm">
        The account&apos;s billing country chooses the currency (the shopper&apos;s country is used
        until one is saved). Countries without a local schedule pay in USD. Amounts are kept in the
        currency they were charged in.
      </p>
      <table className="w-full text-sm">
        <thead className="text-left text-xs text-slate-text">
          <tr>
            <th className="py-2">Country</th>
            <th>Currency</th>
            <th>100 credits</th>
            <th>Presets</th>
            <th>Minimum purchase</th>
            <th>Minimum service charge</th>
          </tr>
        </thead>
        <tbody>
          {Object.entries(DOC_CREDIT_MARKETS).map(([country, currency]) => {
            const r = active.find((x) => x.currency === currency);
            return (
              <tr key={country} className="border-t border-border">
                <td className="py-2">{country}</td>
                <td>{currency}</td>
                <td>{r ? formatCreditMoney(r.per100Minor, currency) : 'USD fallback'}</td>
                <td>
                  {r
                    ? r.packages
                        .map((c) =>
                          formatCreditMoney(Math.round(c * creditPriceMinor(r)), currency),
                        )
                        .join(' · ')
                    : '—'}
                </td>
                <td>
                  {r
                    ? formatCreditMoney(Math.round(r.minCredits * creditPriceMinor(r)), currency)
                    : '—'}
                </td>
                <td>
                  {r
                    ? (() => {
                        const usdRate = active.find((x) => x.currency === 'USD') ?? r;
                        const n = Math.max(
                          1,
                          Math.ceil((minCharge.USD ?? 100) / creditPriceMinor(usdRate)),
                        );
                        return `${n.toLocaleString('en-US')} credits (${formatCreditMoney(Math.round(n * creditPriceMinor(r)), currency)})`;
                      })()
                    : '—'}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Card>
  );
}

async function Rewards({ actor }: { actor: { userId: string } }) {
  const [impact, allowances] = await Promise.all([
    signingRewardImpact(db(), actor),
    allowanceProposal(db(), actor),
  ]);
  const m = (minor: number) => formatCreditMoney(minor);
  return (
    <>
      <Card>
        <CardHeader
          title="Sign-in signing rewards"
          action={
            impact.approvedForRate ? (
              <Badge tone="success">Approved at this rate</Badge>
            ) : (
              <Badge tone="warning">Issuance paused</Badge>
            )
          }
        />
        <p className="text-sm">
          When “Require recipients to sign in to sign” is on, the requester and each eligible signer
          earn {impact.policy.requesterCredits} + {impact.policy.recipientCredits} credits per
          signer (promotional credits). Policy: {impact.policy.enabled ? 'on' : 'off'} (edit amounts
          and caps in Referrals).
        </p>
        <dl className="mt-3 grid gap-3 text-sm sm:grid-cols-4">
          <div>
            <dt className="text-slate-text">Rewards per signer</dt>
            <dd className="font-display text-2xl">{m(impact.perSignerValueMinor)}</dd>
            <dd className="text-xs">
              {impact.perSignerCredits} credits at {m(impact.creditPriceMinor)}
            </dd>
          </div>
          <div>
            <dt className="text-slate-text">Send for Signature price</dt>
            <dd className="font-display text-2xl">{m(impact.sendValueMinor)}</dd>
            <dd className="text-xs">{impact.sendCredits} credits</dd>
          </div>
          <div>
            <dt className="text-slate-text">Most per request</dt>
            <dd className="font-display text-2xl">{m(impact.maxPerRequestValueMinor)}</dd>
            <dd className="text-xs">{impact.policy.maxRecipientsPerRequest} signers cap</dd>
          </div>
          <div>
            <dt className="text-slate-text">Issued, last 90 days</dt>
            <dd className="font-display text-2xl">{fmt(impact.last90Days.credits)}</dd>
            <dd className="text-xs">
              {impact.last90Days.issued} rewards · {m(impact.last90Days.valueMinor)}
            </dd>
          </div>
        </dl>
        {impact.perSignerValueMinor > impact.sendValueMinor ? (
          <Alert tone="warning" className="mt-3">
            At this rate one completed signer earns {m(impact.perSignerValueMinor)} in credits
            against a {m(impact.sendValueMinor)} signing request. Lower the reward amounts or caps
            before approving.
          </Alert>
        ) : null}
        <div className="mt-3 flex gap-3">
          {impact.approvedForRate ? (
            <ActionForm
              action={approveRewardsAction.bind(null, false)}
              submit="Withdraw approval"
              variant="secondary"
            />
          ) : (
            <ActionForm
              action={approveRewardsAction.bind(null, true)}
              submit="Approve rewards at this rate"
              variant="gold"
              confirm="Approve issuing signing rewards at the current credit rate? The impact is shown above."
            />
          )}
        </div>
      </Card>

      <Card>
        <CardHeader
          title="Credits included with plans"
          action={
            allowances.approvedForRate ? (
              <Badge tone="success">Approved at this rate</Badge>
            ) : (
              <Badge tone="warning">Paused until approved</Badge>
            )
          }
        />
        <p className="text-sm">
          Plan credits were set for an earlier credit rate and are not recalculated automatically.
          Until you confirm amounts for the rate in force, paid invoices grant no plan credits.
          Subscription prices are unchanged.
        </p>
        <ActionForm
          action={approveAllowancesAction}
          submit="Approve these plan credits"
          variant="gold"
          confirm="Grant these monthly credits from each plan's next paid invoice?"
        >
          <table className="mt-3 w-full text-sm">
            <thead className="text-left text-xs text-slate-text">
              <tr>
                <th className="py-2">Plan</th>
                <th>Monthly price</th>
                <th>Current setting</th>
                <th>Its value now</th>
                <th>Proposed</th>
                <th>Credits per month</th>
              </tr>
            </thead>
            <tbody>
              {allowances.plans.map((p) => (
                <tr key={p.code} className="border-t border-border">
                  <td className="py-2">{p.name}</td>
                  <td>{m(p.monthlyCents)}</td>
                  <td>{fmt(p.current)}</td>
                  <td>{m(p.currentValueCents)}</td>
                  <td>{fmt(p.proposed)}</td>
                  <td>
                    <input
                      name={`plan:${p.code}`}
                      defaultValue={p.proposed}
                      aria-label={`${p.name} credits per month`}
                      className="h-8 w-24 rounded border border-border px-2"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </ActionForm>
      </Card>
    </>
  );
}

function History({
  rates,
  versions,
}: {
  rates: NonNullable<Awaited<ReturnType<typeof listCreditRates>>>;
  versions: Awaited<ReturnType<typeof listServicePriceVersions>>;
}) {
  return (
    <>
      <Card>
        <CardHeader title="Credit rate versions" />
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-text">
            <tr>
              <th className="py-2">Currency</th>
              <th>Rate</th>
              <th>Minimum</th>
              <th>Status</th>
              <th>Effective</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {rates.map((r) => (
              <tr key={r.id} className="border-t border-border">
                <td className="py-1.5">{r.currency}</td>
                <td>{rateHeadline(r)}</td>
                <td>{fmt(r.minCredits)} credits</td>
                <td className="capitalize">{r.status}</td>
                <td className="text-xs">{when(r.effectiveAt ?? r.publishedAt)}</td>
                <td className="text-xs">{r.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      <Card>
        <CardHeader title="Service price versions" />
        <table className="w-full text-sm">
          <thead className="text-left text-xs text-slate-text">
            <tr>
              <th className="py-2">Version</th>
              <th>Status</th>
              <th>Services</th>
              <th>Effective</th>
              <th>Retired</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {versions.map((v) => (
              <tr key={v.id} className="border-t border-border">
                <td className="py-1.5 font-mono text-xs">{v.id.slice(0, 8)}</td>
                <td className="capitalize">{v.status}</td>
                <td>{(v.prices as unknown[]).length}</td>
                <td className="text-xs">{when(v.effectiveAt)}</td>
                <td className="text-xs">{when(v.retiredAt)}</td>
                <td className="text-xs">{v.note}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
    </>
  );
}

async function TaxCard() {
  const [t, st] = await Promise.all([getTaxSettings(db()), stripeTaxStatus()]);
  const steps = [
    'In the Stripe Dashboard (test mode for staging), open Settings → Tax and add the head office address (Myllenn LLC).',
    'Set the default tax behavior and product tax code; this page sends both with every checkout.',
    'Add a registration for each place you are registered to collect tax (Texas first; others when you register there).',
    'Come back here and switch on tax at checkout.',
  ];
  return (
    <Card>
      <CardHeader
        title="Tax at checkout (Stripe Tax)"
        action={t.enabled ? <Badge tone="success">On</Badge> : <Badge tone="warning">Off</Badge>}
      />
      <dl className="grid gap-2 text-sm sm:grid-cols-3">
        <div>
          <dt className="text-slate-text">Stripe Tax</dt>
          <dd className="font-semibold" data-testid="stripe-tax-status">
            {st.status === 'active'
              ? 'Active'
              : st.status === 'pending'
                ? `Not finished${st.missing.length ? ` (needs ${st.missing.join(', ')})` : ''}`
                : st.status === 'not_connected'
                  ? 'Stripe not connected'
                  : 'Could not check'}
            {st.mode ? ` · ${st.mode} mode` : ''}
          </dd>
        </div>
        <div>
          <dt className="text-slate-text">Origin</dt>
          <dd>{st.originCountry ?? '—'}</dd>
        </div>
        <div>
          <dt className="text-slate-text">Registrations</dt>
          <dd>
            {st.registrations.length
              ? st.registrations
                  .map((r) => [r.country, r.state].filter(Boolean).join('-'))
                  .join(', ')
              : 'None yet: no tax is collected anywhere'}
          </dd>
        </div>
      </dl>
      {st.status !== 'active' ? (
        <ol className="mt-3 list-decimal pl-5 text-sm">
          {steps.map((x) => (
            <li key={x}>{x}</li>
          ))}
        </ol>
      ) : null}
      <ActionForm action={saveTaxAction} submit="Save tax settings" className="mt-4">
        <div className="grid gap-3 text-sm sm:grid-cols-2">
          <label className="flex items-center gap-2">
            <input type="checkbox" name="enabled" defaultChecked={t.enabled} /> Calculate tax at
            checkout
          </label>
          <label className="flex items-center gap-2">
            <input type="checkbox" name="collectTaxIds" defaultChecked={t.collectTaxIds} /> Ask
            businesses for their tax ID
          </label>
          <label className="flex flex-col gap-1">
            Product tax code
            <input name="productTaxCode" defaultValue={t.productTaxCode} className={input} />
          </label>
          <label className="flex flex-col gap-1">
            Prices that include tax (currencies)
            <input
              name="inclusiveCurrencies"
              defaultValue={t.inclusiveCurrencies.join(', ')}
              className={input}
            />
          </label>
        </div>
        <p className="mt-2 text-xs text-slate-text">
          USD and CAD prices are before tax (tax is added at checkout). GBP and AUD prices include
          VAT/GST. Tax is collected only where you have a registration in Stripe.
        </p>
      </ActionForm>
    </Card>
  );
}
