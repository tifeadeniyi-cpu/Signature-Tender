'use client';
import Link from 'next/link';
import { useState, useTransition } from 'react';
import { ShieldCheck } from 'lucide-react';
import { Button, buttonClass } from '@/components/ui/button';
import { remindMeLater } from '@/app/app/security-prompt-actions';

/**
 * Shown in the app once someone has signed in a few times without two-factor sign-in or a
 * passkey. "Remind me later" hides it for a week; it never blocks the app.
 */
export function ProtectAccountPrompt() {
  const [open, setOpen] = useState(true);
  const [pending, start] = useTransition();
  if (!open) return null;
  const later = () =>
    start(async () => {
      await remindMeLater().catch(() => undefined);
      setOpen(false);
    });
  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-heading/40 sm:items-center sm:p-4">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="protect-account-title"
        aria-describedby="protect-account-body"
        className="w-full max-w-md rounded-t-2xl bg-white p-6 shadow-card sm:rounded-2xl"
      >
        <div className="flex size-10 items-center justify-center rounded-full bg-primary-surface">
          <ShieldCheck className="size-5 text-primary" aria-hidden />
        </div>
        <h2 id="protect-account-title" className="mt-4 font-display text-xl text-heading">
          Protect your account
        </h2>
        <p id="protect-account-body" className="mt-2 text-sm">
          Your account holds signed agreements. Add two-factor sign-in or a passkey so a stolen
          password alone can&apos;t open it. It takes about a minute.
        </p>
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <Button variant="secondary" onClick={later} loading={pending}>
            Remind me later
          </Button>
          <Link
            href="/app/settings/security"
            className={buttonClass('primary')}
            onClick={() => setOpen(false)}
            autoFocus
          >
            Set it up now
          </Link>
        </div>
      </div>
    </div>
  );
}
