'use client';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { CircleAlert, CircleCheck, Lock } from 'lucide-react';
import { PdfPageView, usePdf } from '@/app/sign/[token]/workspace/pdf';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';
import { signDocumentAction } from '../actions';
import type { WField, WMark } from './signature-workspace';

/** Read-only review of every page with the prepared marks and values in place. */
export function ReviewDocument({
  documentId,
  fields,
  signature,
  initials,
}: {
  documentId: string;
  fields: WField[];
  signature: WMark | null;
  initials: WMark | null;
}) {
  const { pdf, sizes, error, retry } = usePdf(`/api/documents/${documentId}/file`);
  const [zoom, setZoom] = useState(1);
  const img = (m: WMark | null) => (m ? `data:image/png;base64,${m.pngBase64}` : null);
  if (error)
    return (
      <div className="flex flex-col items-start gap-2">
        <Alert tone="error">{error}</Alert>
        <Button type="button" variant="secondary" onClick={retry}>
          Try again
        </Button>
      </div>
    );
  return (
    <section
      aria-label="Document review"
      className="rounded-2xl border border-border bg-slate-100 p-3"
    >
      <div className="mb-2 flex items-center justify-end gap-2 text-sm">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
        >
          Zoom out
        </Button>
        <span className="tabular-nums">{Math.round(zoom * 100)}%</span>
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => setZoom((z) => Math.min(2.5, z + 0.25))}
        >
          Zoom in
        </Button>
      </div>
      <div
        className="flex max-h-[78vh] flex-col items-center gap-4 overflow-auto"
        data-testid="review-pages"
      >
        {pdf ? (
          sizes.map((b, i) => (
            <PdfPageView
              key={i}
              pdf={pdf}
              pageNumber={i + 1}
              box={b}
              scale={(Math.min(760, b.width * 1.25) / b.width) * zoom}
            >
              {fields
                .filter((f) => f.page === i + 1)
                .map((f) => {
                  const src =
                    f.type === 'signature'
                      ? img(signature)
                      : f.type === 'initials'
                        ? img(initials)
                        : null;
                  return (
                    <div
                      key={f.key}
                      id={`field-${f.key}`}
                      className="absolute flex items-center overflow-hidden text-[11px] text-heading"
                      style={{
                        left: `${f.x * 100}%`,
                        top: `${f.y * 100}%`,
                        width: `${f.width * 100}%`,
                        height: `${f.height * 100}%`,
                      }}
                    >
                      {src ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={src}
                          alt={`Your ${f.type}`}
                          className="size-full object-contain"
                        />
                      ) : f.type === 'date_signed' ? (
                        <span className="rounded bg-soft-gold/50 px-1">Date of signing</span>
                      ) : f.type === 'checkbox' ? (
                        <span aria-label={f.value === 'true' ? 'Checked' : 'Not checked'}>
                          {f.value === 'true' ? '✓' : '☐'}
                        </span>
                      ) : (
                        <span className="truncate">{f.value}</span>
                      )}
                    </div>
                  );
                })}
            </PdfPageView>
          ))
        ) : (
          <div className="h-[60vh] w-full max-w-2xl animate-pulse rounded bg-white" />
        )}
      </div>
    </section>
  );
}

export interface ReviewData {
  documentId: string;
  revision: number;
  ready: boolean;
  issues: { key: string; message: string; href: string }[];
  summary: {
    name: string;
    type: string;
    size: string;
    pages: number;
    prepared: string;
    version: number;
    workspace: string;
  };
  signer: {
    name: string;
    email: string;
    verified: boolean;
    signature: string | null;
    initials: string | null;
    marks: number;
  };
  completion: { label: string; done: boolean; href?: string }[];
  disclosure: { version: string; text: string };
  specialized: { intro: string; categories: string[]; confirm: string } | null;
  payment: {
    options: {
      value: 'complimentary' | 'credits' | 'card' | 'test';
      label: string;
      detail: string;
      disabled?: string;
    }[];
    paid: boolean;
  };
}

export function ReviewPanel({ data }: { data: ReviewData }) {
  const [reviewed, setReviewed] = useState(false);
  const [agree, setAgree] = useState(false);
  const [ack, setAck] = useState(false);
  const first = data.payment.options.find((o) => !o.disabled)?.value ?? null;
  const [payWith, setPayWith] = useState(first);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const done = data.completion.filter((c) => c.done).length;
  const canSign =
    data.ready && reviewed && agree && (!data.specialized || ack) && payWith && !pending;

  function sign() {
    if (!payWith) return;
    setError(null);
    start(async () => {
      const r = await signDocumentAction(data.documentId, {
        revision: data.revision,
        agree: true,
        reviewed: true,
        disclosureVersion: data.disclosure.version,
        payWith,
        specializedAck: data.specialized ? ack : undefined,
        timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      });
      if (r && !r.ok) setError(r.message);
    });
  }

  return (
    <aside className="flex flex-col gap-4" aria-label="Review and sign">
      {data.ready ? (
        <section className="flex items-start gap-3 rounded-2xl border border-success/40 bg-green-50 p-4">
          <CircleCheck className="size-6 shrink-0 text-success" aria-hidden />
          <div>
            <h2 className="font-semibold text-heading">Ready to Sign</h2>
            <p className="text-sm">
              Everything required is in place. Review the document, then sign.
            </p>
          </div>
        </section>
      ) : (
        <section className="rounded-2xl border border-amber-400 bg-amber-50 p-4" role="alert">
          <h2 className="flex items-center gap-2 font-semibold text-heading">
            <CircleAlert className="size-5 text-amber-600" aria-hidden /> Action Required
          </h2>
          <ul className="mt-2 flex flex-col gap-1 text-sm">
            {data.issues.map((i) => (
              <li key={i.key}>
                <Link href={i.href} className="text-primary underline">
                  {i.message}
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-heading">Document Summary</h2>
          <Link
            href={`/app/sign/self/${data.documentId}/upload`}
            className="text-sm text-primary underline"
          >
            Edit
          </Link>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-y-1 text-sm">
          <dt className="text-slate-text">Document</dt>
          <dd className="truncate">{data.summary.name}</dd>
          <dt className="text-slate-text">File type</dt>
          <dd>{data.summary.type}</dd>
          <dt className="text-slate-text">File size</dt>
          <dd>{data.summary.size}</dd>
          <dt className="text-slate-text">Pages</dt>
          <dd>{data.summary.pages}</dd>
          <dt className="text-slate-text">Prepared</dt>
          <dd>{data.summary.prepared}</dd>
          <dt className="text-slate-text">Version</dt>
          <dd>{data.summary.version}</dd>
          <dt className="text-slate-text">Workspace</dt>
          <dd className="truncate">{data.summary.workspace}</dd>
        </dl>
      </section>

      <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
        <div className="flex items-center justify-between">
          <h2 className="font-semibold text-heading">Signature Details</h2>
          <Link
            href={`/app/sign/self/${data.documentId}/signature`}
            className="text-sm text-primary underline"
          >
            Edit
          </Link>
        </div>
        <dl className="mt-2 grid grid-cols-2 gap-y-1 text-sm">
          <dt className="text-slate-text">Signing as</dt>
          <dd>Yourself</dd>
          <dt className="text-slate-text">Full name</dt>
          <dd>{data.signer.name}</dd>
          <dt className="text-slate-text">Email</dt>
          <dd className="truncate">{data.signer.email}</dd>
          <dt className="text-slate-text">Account</dt>
          <dd>{data.signer.verified ? 'Signed in, email verified' : 'Email not verified'}</dd>
          <dt className="text-slate-text">Signature/initial fields</dt>
          <dd>{data.signer.marks}</dd>
        </dl>
        {data.signer.signature ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img
            src={data.signer.signature}
            alt="Your signature"
            className="mt-2 h-14 rounded border border-border bg-white object-contain p-1"
          />
        ) : null}
        <p className="mt-2 text-xs text-slate-text">
          Your account details are recorded with the signature. Signing in alone does not prove
          legal identity.
        </p>
      </section>

      <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
        <h2 className="font-semibold text-heading">
          Fields Completed{' '}
          <span className="tabular-nums">
            {done} of {data.completion.length}
          </span>
        </h2>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          {data.completion.map((c, i) => (
            <li key={i} className="flex items-center gap-2">
              {c.done ? (
                <CircleCheck className="size-4 text-success" aria-hidden />
              ) : (
                <CircleAlert className="size-4 text-amber-600" aria-hidden />
              )}
              {c.href && !c.done ? (
                <Link href={c.href} className="text-primary underline">
                  {c.label}
                </Link>
              ) : (
                <span>{c.label}</span>
              )}
              <span className="sr-only">{c.done ? 'complete' : 'incomplete'}</span>
            </li>
          ))}
        </ul>
      </section>

      <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
        <h2 className="font-semibold text-heading">Confirmation</h2>
        <ul className="mt-2 flex flex-col gap-1 text-sm">
          <li className="flex items-center gap-2">
            {data.ready ? (
              <CircleCheck className="size-4 text-success" aria-hidden />
            ) : (
              <CircleAlert className="size-4 text-amber-600" aria-hidden />
            )}
            Required fields are complete
          </li>
          <li className="flex items-center gap-2">
            {data.ready ? (
              <CircleCheck className="size-4 text-success" aria-hidden />
            ) : (
              <CircleAlert className="size-4 text-amber-600" aria-hidden />
            )}
            Signature placement is set
          </li>
        </ul>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={reviewed}
            onChange={(e) => setReviewed(e.target.checked)}
          />
          <span>I have reviewed this document and the signature placement is correct.</span>
        </label>
      </section>

      <section
        className="rounded-2xl border border-border bg-white p-4 shadow-card"
        aria-labelledby="esign-title"
      >
        <h2 id="esign-title" className="font-semibold text-heading">
          Electronic Signature Acknowledgment
        </h2>
        <div
          className="mt-2 max-h-40 overflow-y-auto whitespace-pre-line rounded-lg bg-slate-50 p-3 text-xs"
          tabIndex={0}
        >
          {data.disclosure.text}
        </div>
        <label className="mt-3 flex items-start gap-2 text-sm">
          <input
            type="checkbox"
            className="mt-1"
            checked={agree}
            onChange={(e) => setAgree(e.target.checked)}
          />
          <span>
            I agree to use electronic records and signatures for this document, I intend to sign “
            {data.summary.name}” electronically, and I understand that Sign Document applies my
            electronic signature.
          </span>
        </label>
        {data.specialized ? (
          <div className="mt-3 rounded-lg border border-border p-3 text-xs">
            <p>{data.specialized.intro}</p>
            <ul className="mt-1 list-disc pl-4">
              {data.specialized.categories.map((c) => (
                <li key={c}>{c}</li>
              ))}
            </ul>
            <label className="mt-2 flex items-start gap-2 text-sm">
              <input
                type="checkbox"
                className="mt-1"
                checked={ack}
                onChange={(e) => setAck(e.target.checked)}
              />
              <span>{data.specialized.confirm}</span>
            </label>
          </div>
        ) : null}
      </section>

      <section
        className="rounded-2xl border border-border bg-white p-4 shadow-card"
        aria-labelledby="pay-title"
      >
        <h2 id="pay-title" className="font-semibold text-heading">
          Cost
        </h2>
        {data.payment.paid ? (
          <p className="mt-2 text-sm text-success">Payment confirmed for this document.</p>
        ) : null}
        <fieldset className="mt-2 flex flex-col gap-2">
          <legend className="sr-only">How to pay</legend>
          {data.payment.options.map((o) => (
            <label
              key={o.value}
              className={cn(
                'flex cursor-pointer items-start gap-2 rounded-xl border p-3 text-sm',
                payWith === o.value ? 'border-gold bg-soft-gold/20' : 'border-border',
                o.disabled && 'cursor-not-allowed opacity-60',
              )}
            >
              <input
                type="radio"
                name="payWith"
                className="mt-1"
                checked={payWith === o.value}
                disabled={Boolean(o.disabled)}
                onChange={() => setPayWith(o.value)}
              />
              <span>
                <span className="font-semibold text-heading">{o.label}</span>
                <span className="block text-xs">{o.disabled ?? o.detail}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </section>

      {error ? <Alert tone="error">{error}</Alert> : null}
      <Button
        type="button"
        variant="gold"
        size="lg"
        disabled={!canSign}
        loading={pending}
        onClick={sign}
      >
        <Lock className="size-4" aria-hidden />{' '}
        {payWith === 'card' && !data.payment.paid ? 'Pay and Sign Document' : 'Sign Document'}
      </Button>
      <p className="text-xs text-slate-text">
        Signing is final: the signed PDF cannot be edited. To change it later, make a new copy.
      </p>
      <Link
        href={`/app/sign/self/${data.documentId}/signature`}
        className="text-center text-sm text-primary underline"
      >
        Back to Add Signature
      </Link>
    </aside>
  );
}
