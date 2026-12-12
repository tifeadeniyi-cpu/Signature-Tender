import Link from 'next/link';
import { Check, CircleAlert } from 'lucide-react';
import { cn } from '@/lib/cn';

export type StepState = 'not_started' | 'current' | 'completed' | 'attention';
export const STEP_LABELS = [
  'Upload Document',
  'Add Signature',
  'Review & Sign',
  'Complete',
] as const;
const STEP_SLUGS = ['upload', 'signature', 'review', 'complete'] as const;

/** Title, mode selector and the four-step progress shared by every Sign for Yourself page. */
export function SignHeader({
  documentId,
  states,
}: {
  documentId?: string;
  states: [StepState, StepState, StepState, StepState];
}) {
  return (
    <header className="mb-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-3xl leading-tight text-heading">Sign Documents</h1>
          <p className="mt-1 text-sm">
            Electronically sign your own documents quickly and securely.
          </p>
        </div>
        <nav
          aria-label="Signing mode"
          className="flex rounded-xl border border-border bg-white p-1 shadow-card"
        >
          <span
            aria-current="page"
            className="rounded-lg bg-navy px-4 py-2 text-sm font-semibold text-white"
          >
            Sign for Yourself
          </span>
          <Link
            href="/app/documents/new"
            className="rounded-lg px-4 py-2 text-sm font-semibold text-slate-text hover:text-heading"
          >
            Request Signatures
          </Link>
        </nav>
      </div>
      <ol className="mt-6 flex flex-wrap items-center gap-2 sm:gap-0" aria-label="Signing steps">
        {STEP_LABELS.map((label, i) => {
          const st = states[i]!;
          const clickable = documentId && (st === 'completed' || st === 'attention') && i < 3;
          const circle = (
            <span
              className={cn(
                'grid size-8 shrink-0 place-items-center rounded-full border-2 text-sm font-bold',
                st === 'current' && 'border-gold bg-gold text-navy',
                st === 'completed' && 'border-success bg-success text-white',
                st === 'attention' && 'border-amber-500 bg-amber-50 text-amber-700',
                st === 'not_started' && 'border-border bg-white text-slate-text',
              )}
              aria-hidden
            >
              {st === 'completed' ? (
                <Check className="size-4" />
              ) : st === 'attention' ? (
                <CircleAlert className="size-4" />
              ) : (
                i + 1
              )}
            </span>
          );
          const text = (
            <span className="flex flex-col">
              <span
                className={cn(
                  'text-sm font-semibold',
                  st === 'current' ? 'text-heading' : 'text-slate-text',
                )}
              >
                {label}
              </span>
              <span className="sr-only">
                {st === 'completed'
                  ? '(completed)'
                  : st === 'current'
                    ? '(current step)'
                    : st === 'attention'
                      ? '(needs attention)'
                      : '(not started)'}
              </span>
            </span>
          );
          return (
            <li
              key={label}
              className="flex items-center gap-2 sm:flex-1"
              aria-current={st === 'current' ? 'step' : undefined}
            >
              {clickable ? (
                <Link
                  href={`/app/sign/self/${documentId}/${STEP_SLUGS[i]}`}
                  className="flex items-center gap-2 rounded hover:underline"
                >
                  {circle}
                  {text}
                </Link>
              ) : (
                <span className="flex items-center gap-2">
                  {circle}
                  {text}
                </span>
              )}
              {i < 3 ? (
                <span className="mx-3 hidden h-px flex-1 bg-border sm:block" aria-hidden />
              ) : null}
            </li>
          );
        })}
      </ol>
    </header>
  );
}

/** Step states from the persisted draft (never from which page was visited). */
export function stepStates(
  current: 0 | 1 | 2 | 3,
  w: {
    hasFile: boolean;
    signatureReady: boolean;
    signatureAttention: boolean;
    completed: boolean;
  },
): [StepState, StepState, StepState, StepState] {
  const done = [w.hasFile, w.signatureReady, w.completed, w.completed];
  return [0, 1, 2, 3].map((i) => {
    if (i === current) return w.completed && i === 3 ? 'completed' : 'current';
    if (i === 1 && w.signatureAttention && w.hasFile) return 'attention';
    return done[i] ? 'completed' : 'not_started';
  }) as [StepState, StepState, StepState, StepState];
}
