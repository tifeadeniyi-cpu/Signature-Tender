'use client';
import Link from 'next/link';
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowLeft,
  ArrowRight,
  ArrowUp,
  Plus,
  Trash2,
  UploadCloud,
  X,
} from 'lucide-react';
import { sendUpload } from '@/lib/upload-client';
import type { ToolSessionView } from '@/lib/document-tools';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { BuyCreditsModal, type BuyRate } from '@/components/billing-v2/buy-credits';
import { cn } from '@/lib/cn';
import { newRunId } from '../_components/tool-billing';

const NAMES: Record<string, string> = {
  edit: 'Edit PDF',
  watermark: 'Add Watermark',
  'page-numbers': 'Add Page Numbers',
  rotate: 'Rotate Pages',
  compress: 'Compress PDF',
  ocr: 'Make Searchable (OCR)',
  protect: 'Protect PDF',
};

type Step = { key: string; slug: string; config: Record<string, string | number | boolean> };
interface Quote {
  steps: {
    slug: string;
    name: string;
    credits: number;
    explanation: string;
    overLimit: string | null;
  }[];
  total: number;
  balance: number | null;
  charged: boolean;
  sufficient: boolean;
}

const defaults: Record<string, Step['config']> = {
  edit: { text: 'Approved', page: 1, position: 'top_right', size: 14 },
  watermark: { text: 'CONFIDENTIAL', opacity: 25, position: 'center' },
  'page-numbers': { position: 'bottom_center', format: 'page_n_of_total' },
  rotate: { angle: 90 },
  compress: { level: 'balanced' },
  ocr: { language: 'en-US' },
  protect: { password: '', confirm: '' },
};

const POS: Record<string, [number, number]> = {
  top_left: [0.06, 0.05],
  top_right: [0.54, 0.05],
  bottom_left: [0.06, 0.9],
  bottom_right: [0.54, 0.9],
  center: [0.3, 0.47],
};

/** The run parameters for one step (the same shapes as the single-tool pages send). */
function params(step: Step, pages: number): unknown {
  const c = step.config;
  switch (step.slug) {
    case 'edit': {
      const [x, y] = POS[String(c.position)] ?? POS.top_right!;
      return {
        objects: [
          {
            type: 'text',
            page: Math.min(Math.max(1, Number(c.page) || 1), Math.max(1, pages)),
            x,
            y,
            width: 0.4,
            height: 0.05,
            text: String(c.text),
            size: Number(c.size) || 14,
          },
        ],
      };
    }
    case 'watermark':
      return {
        op: 'watermark',
        kind: 'text',
        text: String(c.text),
        opacity: Number(c.opacity) / 100,
        position: c.position,
        scope: { mode: 'all' },
      };
    case 'page-numbers':
      return { op: 'page_numbers', position: c.position, format: c.format, scope: { mode: 'all' } };
    case 'rotate':
      return {
        pages: Array.from({ length: pages }, (_, i) => ({ page: i, rotate: Number(c.angle) })),
      };
    case 'compress':
      return { level: c.level };
    case 'ocr':
      return { language: c.language };
    case 'protect':
      return { mode: 'protect', password: String(c.password) };
  }
  return {};
}

async function json<T>(res: Response): Promise<T> {
  const body = (await res.json().catch(() => ({}))) as T & {
    error?: string;
    needCredits?: boolean;
  };
  if (!res.ok)
    throw Object.assign(new Error(body.error ?? 'Something went wrong.'), {
      needCredits: body.needCredits,
    });
  return body;
}

export function WorkflowBuilder({
  available,
  buyRate,
}: {
  available: string[];
  buyRate: BuyRate | null;
}) {
  const [session, setSession] = useState<ToolSessionView | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<{ session: ToolSessionView; creditsCharged: number } | null>(
    null,
  );
  const [buy, setBuy] = useState(false);
  const counter = useRef(0);
  const pages = session?.inputs[0]?.pageCount ?? 0;

  const payload = useMemo(
    () => steps.map((s) => ({ slug: s.slug, params: params(s, pages) })),
    [steps, pages],
  );
  const shape = steps.map((s) => s.slug).join(',');

  // Quote again whenever the tools or their order change (configuration never changes the price).
  useEffect(() => {
    if (!session || !steps.length) return;
    let cancelled = false;
    const t = setTimeout(() => {
      void fetch('/api/tools/workflow', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          sessionId: session.id,
          steps: steps.map((s) => ({ slug: s.slug, params: {} })),
        }),
      })
        .then((r) => json<Quote>(r))
        .then((q) => !cancelled && setQuote(q))
        .catch((e: Error) => !cancelled && setError(e.message));
    }, 200);
    return () => {
      cancelled = true;
      clearTimeout(t);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [session?.id, shape]);

  async function upload(file: File | undefined) {
    if (!file) return;
    setError(null);
    setBusy('Uploading…');
    try {
      const s = await json<ToolSessionView>(
        await fetch('/api/tools/sessions', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ tool: 'compress', title: file.name.replace(/\.pdf$/i, '') }),
        }),
      );
      setSession(
        await json<ToolSessionView>(
          await sendUpload(`/api/tools/sessions/${s.id}/inputs`, file, {}),
        ),
      );
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Upload failed.');
    } finally {
      setBusy(null);
    }
  }

  function add(slug: string) {
    counter.current += 1;
    const key = `step-${counter.current}`;
    const next = [
      ...steps.filter((s) => s.slug !== 'protect'),
      { key, slug, config: { ...defaults[slug]! } },
    ];
    const prot = steps.find((s) => s.slug === 'protect');
    setSteps(prot && slug !== 'protect' ? [...next, prot] : next);
    setSelected(key);
  }
  const move = (i: number, d: -1 | 1) => {
    const n = [...steps];
    const [s] = n.splice(i, 1);
    n.splice(i + d, 0, s!);
    setSteps(n);
  };
  const sel = steps.find((s) => s.key === selected) ?? null;
  const setCfg = (k: string, v: string | number | boolean) =>
    sel &&
    setSteps(steps.map((s) => (s.key === sel.key ? { ...s, config: { ...s.config, [k]: v } } : s)));

  const protectIdx = steps.findIndex((s) => s.slug === 'protect');
  const protectOk =
    protectIdx === -1 ||
    (String(steps[protectIdx]!.config.password).length >= 6 &&
      steps[protectIdx]!.config.password === steps[protectIdx]!.config.confirm);
  const canRun = Boolean(
    session && steps.length && quote && !busy && protectOk && !quote.steps.some((s) => s.overLimit),
  );

  async function run() {
    if (!session) return;
    setError(null);
    setBusy('Running your tools…');
    try {
      const res = await json<{ session: ToolSessionView; creditsCharged: number }>(
        await fetch('/api/tools/workflow', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ sessionId: session.id, steps: payload, runId: newRunId() }),
        }),
      );
      setDone(res);
    } catch (e) {
      if ((e as { needCredits?: boolean }).needCredits && buyRate) setBuy(true);
      setError(e instanceof Error ? e.message : 'The workflow failed.');
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-border bg-white px-4 py-3 shadow-card">
        <div className="flex items-center gap-3">
          <Link
            href="/app/tools"
            className="inline-flex items-center gap-1 text-sm font-semibold text-primary"
          >
            <ArrowLeft className="size-4" aria-hidden /> Document Tools
          </Link>
          <span className="text-slate-300" aria-hidden>
            /
          </span>
          <h1 className="font-display text-xl">Multi-tool workflow</h1>
        </div>
        {session ? <p className="text-sm text-slate-500">{session.title}</p> : null}
      </div>
      {error ? <Alert tone="error">{error}</Alert> : null}
      {busy ? <Alert tone="info">{busy}</Alert> : null}

      {done ? (
        <div className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-6 shadow-card">
          <h2 className="font-display text-xl">Your document is ready</h2>
          <p className="text-sm">
            {steps.length} tools applied.{' '}
            {done.creditsCharged ? `${done.creditsCharged} credits used.` : 'Nothing was charged.'}
          </p>
          <div className="flex flex-wrap gap-2">
            <a
              className="inline-flex h-10 items-center rounded-lg border border-border px-4 text-sm font-semibold"
              href={`/api/tools/sessions/${done.session.id}/output?download=1`}
            >
              Download
            </a>
            <Link
              className="inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-white"
              href={`/app/tools/${done.session.slug}?session=${done.session.id}`}
            >
              Open result <ArrowRight className="ml-1 size-4" aria-hidden />
            </Link>
          </div>
        </div>
      ) : !session ? (
        <label className="flex cursor-pointer flex-col items-center gap-3 rounded-2xl border-2 border-dashed border-border bg-white px-6 py-14 text-center">
          <UploadCloud className="size-10 text-primary" aria-hidden />
          <span className="text-sm">Upload a PDF, then choose the tools to apply in order.</span>
          <span
            className={cn(
              'inline-flex h-10 items-center rounded-lg bg-primary px-4 text-sm font-semibold text-white',
            )}
          >
            Choose a PDF
          </span>
          <input
            type="file"
            accept="application/pdf,.pdf"
            className="sr-only"
            data-testid="workflow-file"
            onChange={(e) => upload(e.target.files?.[0])}
          />
        </label>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_320px]">
          <section className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-5 shadow-card">
            <div>
              <h2 className="font-semibold text-heading">Tools, in order</h2>
              <p className="text-xs text-slate-500">
                Choosing or configuring a tool never uses credits. Each tool is charged only when it
                succeeds.
              </p>
            </div>
            <ol className="flex flex-col gap-2" aria-label="Workflow steps">
              {steps.map((s, i) => {
                const q = quote?.steps[i];
                return (
                  <li
                    key={s.key}
                    className={cn(
                      'flex items-center gap-2 rounded-xl border p-3 text-sm',
                      selected === s.key ? 'border-gold bg-ivory' : 'border-border',
                    )}
                  >
                    <span className="flex size-6 items-center justify-center rounded-full bg-cream text-xs font-semibold">
                      {i + 1}
                    </span>
                    <button
                      type="button"
                      className="min-w-0 flex-1 truncate text-left font-medium text-heading"
                      onClick={() => setSelected(s.key)}
                    >
                      {NAMES[s.slug]}
                    </button>
                    <span className="text-xs tabular-nums" data-testid={`step-cost-${s.slug}`}>
                      {q ? `${q.credits} credit${q.credits === 1 ? '' : 's'}` : '…'}
                    </span>
                    <button
                      type="button"
                      aria-label="Move up"
                      disabled={i === 0 || s.slug === 'protect'}
                      onClick={() => move(i, -1)}
                      className="rounded p-1 disabled:opacity-30"
                    >
                      <ArrowUp className="size-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label="Move down"
                      disabled={i === steps.length - 1 || steps[i + 1]?.slug === 'protect'}
                      onClick={() => move(i, 1)}
                      className="rounded p-1 disabled:opacity-30"
                    >
                      <ArrowDown className="size-4" aria-hidden />
                    </button>
                    <button
                      type="button"
                      aria-label={`Remove ${NAMES[s.slug]}`}
                      onClick={() => setSteps(steps.filter((x) => x.key !== s.key))}
                      className="rounded p-1"
                    >
                      <Trash2 className="size-4" aria-hidden />
                    </button>
                  </li>
                );
              })}
            </ol>
            <div className="flex flex-wrap gap-2">
              {available
                .filter((slug) => !steps.some((s) => s.slug === slug))
                .map((slug) => (
                  <button
                    key={slug}
                    type="button"
                    onClick={() => add(slug)}
                    className="inline-flex items-center gap-1 rounded-full border border-border px-3 py-1 text-xs font-semibold hover:border-gold"
                  >
                    <Plus className="size-3" aria-hidden /> {NAMES[slug]}
                  </button>
                ))}
            </div>
            {sel ? (
              <fieldset className="flex flex-col gap-2 rounded-xl border border-border p-3 text-sm">
                <legend className="px-1 font-semibold text-heading">
                  {NAMES[sel.slug]} settings
                </legend>
                {'text' in sel.config ? (
                  <label className="flex flex-col gap-1">
                    Text
                    <input
                      value={String(sel.config.text)}
                      maxLength={120}
                      onChange={(e) => setCfg('text', e.target.value)}
                      className="h-9 rounded-lg border border-border px-2"
                    />
                  </label>
                ) : null}
                {sel.slug === 'edit' ? (
                  <>
                    <label className="flex items-center justify-between">
                      Page
                      <input
                        type="number"
                        min={1}
                        max={Math.max(1, pages)}
                        value={Number(sel.config.page)}
                        onChange={(e) => setCfg('page', Number(e.target.value))}
                        className="h-9 w-20 rounded-lg border border-border px-2"
                      />
                    </label>
                    <p className="text-xs text-slate-500">
                      Adds text on the page. Existing text is not changed. For shapes, images or
                      drawing, use Edit PDF on its own page.
                    </p>
                  </>
                ) : null}
                {'position' in sel.config ? (
                  <label className="flex items-center justify-between">
                    Position
                    <select
                      value={String(sel.config.position)}
                      onChange={(e) => setCfg('position', e.target.value)}
                      className="h-9 rounded-lg border border-border px-2"
                    >
                      {(sel.slug === 'page-numbers'
                        ? [
                            'bottom_center',
                            'bottom_right',
                            'bottom_left',
                            'top_center',
                            'top_right',
                            'top_left',
                          ]
                        : sel.slug === 'edit'
                          ? ['top_left', 'top_right', 'bottom_left', 'bottom_right', 'center']
                          : ['center', 'top_left', 'top_right', 'bottom_left', 'bottom_right']
                      ).map((p) => (
                        <option key={p} value={p}>
                          {p.replace('_', ' ')}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}
                {sel.slug === 'watermark' ? (
                  <label className="flex items-center gap-2">
                    Opacity
                    <input
                      type="range"
                      min={5}
                      max={100}
                      value={Number(sel.config.opacity)}
                      onChange={(e) => setCfg('opacity', Number(e.target.value))}
                      className="flex-1 accent-primary"
                    />
                    <span className="w-10 text-right text-xs">{Number(sel.config.opacity)}%</span>
                  </label>
                ) : null}
                {sel.slug === 'page-numbers' ? (
                  <label className="flex items-center justify-between">
                    Format
                    <select
                      value={String(sel.config.format)}
                      onChange={(e) => setCfg('format', e.target.value)}
                      className="h-9 rounded-lg border border-border px-2"
                    >
                      <option value="n">1</option>
                      <option value="page_n">Page 1</option>
                      <option value="n_of_total">1 of 10</option>
                      <option value="page_n_of_total">Page 1 of 10</option>
                    </select>
                  </label>
                ) : null}
                {sel.slug === 'rotate' ? (
                  <label className="flex items-center justify-between">
                    Rotate every page
                    <select
                      value={Number(sel.config.angle)}
                      onChange={(e) => setCfg('angle', Number(e.target.value))}
                      className="h-9 rounded-lg border border-border px-2"
                    >
                      <option value={90}>90° right</option>
                      <option value={180}>180°</option>
                      <option value={270}>90° left</option>
                    </select>
                  </label>
                ) : null}
                {sel.slug === 'compress' ? (
                  <label className="flex items-center justify-between">
                    Level
                    <select
                      value={String(sel.config.level)}
                      onChange={(e) => setCfg('level', e.target.value)}
                      className="h-9 rounded-lg border border-border px-2"
                    >
                      <option value="low">Light</option>
                      <option value="balanced">Balanced</option>
                      <option value="high">Strong</option>
                    </select>
                  </label>
                ) : null}
                {sel.slug === 'protect' ? (
                  <>
                    <label className="flex flex-col gap-1">
                      Password (at least 6 characters)
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={String(sel.config.password)}
                        onChange={(e) => setCfg('password', e.target.value)}
                        className="h-9 rounded-lg border border-border px-2"
                      />
                    </label>
                    <label className="flex flex-col gap-1">
                      Confirm password
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={String(sel.config.confirm)}
                        onChange={(e) => setCfg('confirm', e.target.value)}
                        className="h-9 rounded-lg border border-border px-2"
                      />
                    </label>
                    <p className="text-xs text-slate-500">
                      Protect runs last. The password is never stored.
                    </p>
                  </>
                ) : null}
              </fieldset>
            ) : null}
          </section>
          <aside
            className="flex flex-col gap-3 rounded-2xl border border-border bg-ivory p-5 shadow-card"
            aria-label="Workflow cost"
          >
            <h2 className="font-semibold text-heading">Workflow cost</h2>
            <p className="text-xs text-slate-500">
              {session.inputs[0]?.name} · {pages} page{pages === 1 ? '' : 's'}
            </p>
            {steps.length ? (
              <dl className="grid grid-cols-[1fr_auto] gap-y-1 text-sm">
                {(quote?.steps ?? []).map((q, i) => (
                  <div key={i} className="contents">
                    <dt>{q.name}</dt>
                    <dd className="text-right tabular-nums">{q.credits}</dd>
                  </div>
                ))}
                <dt className="border-t border-border pt-1 font-semibold text-heading">Total</dt>
                <dd
                  className="border-t border-border pt-1 text-right font-semibold tabular-nums"
                  data-testid="workflow-total"
                >
                  {quote ? `${quote.total} credits` : '…'}
                </dd>
                {quote?.balance !== null && quote?.balance !== undefined ? (
                  <>
                    <dt className="text-slate-500">Balance after</dt>
                    <dd className="text-right tabular-nums text-slate-500">
                      {quote.balance - quote.total}
                    </dd>
                  </>
                ) : null}
              </dl>
            ) : (
              <p className="text-sm">Add tools to see the cost.</p>
            )}
            {quote && !quote.charged ? (
              <p className="text-xs text-slate-500">Credits are not charged in this preview.</p>
            ) : null}
            {quote?.steps.find((s) => s.overLimit) ? (
              <p className="text-xs text-error">
                {quote.steps.find((s) => s.overLimit)!.overLimit}
              </p>
            ) : null}
            {quote && quote.charged && !quote.sufficient ? (
              <Alert tone="warning">
                You need {quote.total - (quote.balance ?? 0)} more credits.
              </Alert>
            ) : null}
            {quote && quote.charged && !quote.sufficient && buyRate ? (
              <Button variant="gold" onClick={() => setBuy(true)}>
                Buy credits
              </Button>
            ) : (
              <Button onClick={run} disabled={!canRun}>
                Run {steps.length || ''} tool{steps.length === 1 ? '' : 's'}{' '}
                <ArrowRight className="size-4" aria-hidden />
              </Button>
            )}
            <button
              type="button"
              className="inline-flex items-center gap-1 self-start text-xs text-slate-500 underline"
              onClick={() => {
                setSession(null);
                setSteps([]);
                setQuote(null);
              }}
            >
              <X className="size-3" aria-hidden /> Start over
            </button>
          </aside>
        </div>
      )}
      {buy && buyRate && session ? (
        <BuyCreditsModal
          open
          onClose={() => setBuy(false)}
          rate={buyRate}
          accountName="This account"
          available={quote?.balance ?? 0}
          returnPath="/app/tools/workflow"
        />
      ) : null}
    </div>
  );
}
