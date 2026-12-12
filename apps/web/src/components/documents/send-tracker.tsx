'use client';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { Check } from 'lucide-react';
import { cn } from '@/lib/cn';

export const SEND_STEPS = [
  { n: 1, label: 'Prepare Document', path: 'document', matches: ['document', 'signers'] },
  { n: 2, label: 'Add Signing Fields', path: 'fields', matches: ['fields'] },
  { n: 3, label: 'Message & Settings', path: 'settings', matches: ['settings'] },
  { n: 4, label: 'Review & Send', path: 'review', matches: ['review'] },
] as const;

/** The four-step tracker of the Send for Signature pop-up. Any step can be revisited. */
export function SendTracker({ documentId }: { documentId: string }) {
  const seg = usePathname().split('/').pop() ?? 'document';
  const idx = Math.max(
    0,
    SEND_STEPS.findIndex((s) => (s.matches as readonly string[]).includes(seg)),
  );
  return (
    <nav aria-label="Send for Signature steps" className="overflow-x-auto">
      <ol className="flex min-w-max items-center gap-2">
        {SEND_STEPS.map((s, i) => {
          const active = i === idx;
          const done = i < idx;
          return (
            <li key={s.n} className="flex items-center gap-2">
              <Link
                href={`/app/documents/${documentId}/prepare/${s.path}`}
                aria-current={active ? 'step' : undefined}
                className="flex items-center gap-2 rounded-lg px-1 py-1 hover:bg-cream"
              >
                <span
                  aria-hidden
                  className={cn(
                    'flex size-7 items-center justify-center rounded-full text-xs font-bold',
                    active
                      ? 'bg-primary text-gold'
                      : done
                        ? 'bg-gold text-primary'
                        : 'border border-border bg-white text-slate-text',
                  )}
                >
                  {done ? <Check className="size-4" /> : s.n}
                </span>
                <span
                  className={cn(
                    'text-sm',
                    active ? 'font-semibold text-heading' : 'text-slate-text',
                  )}
                >
                  {s.label}
                </span>
              </Link>
              {i < SEND_STEPS.length - 1 ? (
                <span
                  className={cn('h-px w-8 sm:w-14', done ? 'bg-gold' : 'bg-border')}
                  aria-hidden
                />
              ) : null}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}
