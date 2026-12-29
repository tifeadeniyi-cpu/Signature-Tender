'use client';
import { useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { DocumentSettings } from '@st/core';
import type { ActionState } from '@/lib/action-result';
import { Card, CardHeader } from '@/components/ui/card';
import { Button, buttonClass } from '@/components/ui/button';
import { FormStatus } from '@/components/ui/form-status';
import { SignatureDisplayCard } from '@/components/signature-block/display-options';
import { SignInRequirement, type RewardPreview } from '@/components/documents/sign-in-reward';

const METHODS: { value: DocumentSettings['signingMethod']; label: string; hint: string }[] = [
  {
    value: 'electronic_signature',
    label: 'Electronic signature',
    hint: 'Signers draw, type or upload a signature.',
  },
  { value: 'initials_only', label: 'Initials only', hint: 'Signers add their initials.' },
  {
    value: 'acknowledge',
    label: 'Acknowledge',
    hint: 'Signers confirm they have read the document.',
  },
];

export interface SettingsNav {
  onSave: (input: { settings: DocumentSettings; emailMessage: string }) => Promise<ActionState>;
  backHref: string;
  nextHref: string;
  nextLabel: string;
  /** Templates have no fixed expiry date; it is set when a document is created. */
  hideExpiry?: boolean;
}

export function SettingsForm({
  nav,
  disabled,
  initial,
  initialMessage,
  sendPopup,
}: {
  /** Send for Signature pop-up (staging): subject, sign-in requirement and completion delivery. */
  sendPopup?: { reward: RewardPreview; defaultSubject: string };
  nav: SettingsNav;
  disabled: boolean;
  initial: DocumentSettings;
  initialMessage: string;
}) {
  const router = useRouter();
  const [s, setS] = useState(initial);
  const [message, setMessage] = useState(initialMessage);
  const [state, setState] = useState<ActionState>(null);
  const [pending, start] = useTransition();
  const set = <K extends keyof DocumentSettings>(k: K, v: DocumentSettings[K]) =>
    setS((p) => ({ ...p, [k]: v }));
  const today = new Date().toISOString().slice(0, 10);

  function save(next?: string) {
    start(async () => {
      const res = await nav.onSave({ settings: s, emailMessage: message });
      setState(res);
      if (res?.ok) {
        if (next) router.push(next);
        else router.refresh();
      }
    });
  }

  return (
    <fieldset disabled={disabled || pending} className="grid gap-6 lg:grid-cols-2">
      <Card>
        <CardHeader title="Signing method" />
        <div role="radiogroup" aria-label="Signing method" className="flex flex-col gap-2">
          {METHODS.map((m) => (
            <label
              key={m.value}
              className="flex cursor-pointer items-start gap-3 rounded-xl border border-border p-3 has-[:checked]:border-primary has-[:checked]:bg-primary-surface"
            >
              <input
                type="radio"
                name="signingMethod"
                className="mt-1 size-4"
                checked={s.signingMethod === m.value}
                onChange={() => set('signingMethod', m.value)}
              />
              <span>
                <span className="block text-sm font-semibold text-heading">{m.label}</span>
                <span className="block text-xs">{m.hint}</span>
              </span>
            </label>
          ))}
        </div>
        <h3 className="mt-6 text-sm font-semibold text-heading">Signer access</h3>
        <div className="mt-2 flex flex-col gap-2">
          <Toggle
            label="Allow signers to download the document"
            checked={s.allowDownload}
            onChange={(v) => set('allowDownload', v)}
          />
          <Toggle
            label="Allow signers to print the document"
            checked={s.allowPrint}
            onChange={(v) => set('allowPrint', v)}
          />
          <Toggle
            label={
              sendPopup
                ? 'Two-step verification: recipients enter a code we email them before signing'
                : 'Require an emailed code before signing'
            }
            checked={s.requireSignerAuth}
            onChange={(v) => set('requireSignerAuth', v)}
          />
          <Toggle
            label="Show the signing date on the document"
            checked={s.showSigningDate}
            onChange={(v) => set('showSigningDate', v)}
          />
        </div>
      </Card>
      <Card>
        <CardHeader title={sendPopup ? 'Message & delivery' : 'Delivery'} />
        <div className="flex flex-col gap-4">
          {sendPopup ? (
            <label className="flex flex-col gap-1 text-sm font-medium text-heading">
              Email subject
              <input
                value={s.emailSubject ?? ''}
                maxLength={200}
                placeholder={sendPopup.defaultSubject}
                onChange={(e) => set('emailSubject', e.target.value || null)}
                className="h-10 rounded-lg border border-border px-3 font-normal"
              />
            </label>
          ) : null}
          <Toggle
            label="Send reminders to people who have not signed"
            checked={s.reminderEnabled}
            onChange={(v) => set('reminderEnabled', v)}
          />
          {s.reminderEnabled ? (
            <label className="flex flex-col gap-1 text-sm font-medium text-heading">
              Remind every
              <span className="flex items-center gap-2 font-normal">
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={s.reminderEveryDays}
                  onChange={(e) =>
                    set('reminderEveryDays', Math.max(1, Math.min(30, Number(e.target.value) || 1)))
                  }
                  className="h-10 w-20 rounded-lg border border-border px-2"
                />
                days
              </span>
            </label>
          ) : null}
          {nav.hideExpiry ? null : (
            <label className="flex flex-col gap-1 text-sm font-medium text-heading">
              Expiration date (optional)
              <input
                type="date"
                min={today}
                value={s.expiresAt ?? ''}
                onChange={(e) => set('expiresAt', e.target.value || null)}
                className="h-10 w-48 rounded-lg border border-border px-2 font-normal"
              />
            </label>
          )}
          <label className="flex flex-col gap-1 text-sm font-medium text-heading">
            Message to recipients (optional)
            <textarea
              rows={4}
              maxLength={2000}
              value={message}
              onChange={(e) => setMessage(e.target.value)}
              placeholder="Please review and sign at your convenience."
              className="rounded-lg border border-border px-3 py-2 font-normal"
            />
            <span className="text-xs font-normal">{message.length} / 2000</span>
          </label>
          {sendPopup ? (
            <div
              role="radiogroup"
              aria-label="When it is completed"
              className="flex flex-col gap-2"
            >
              <p className="text-sm font-medium text-heading">When everyone has signed</p>
              {(
                [
                  ['all_parties', 'Email the signed copy to everyone'],
                  ['sender_only', 'Email the signed copy to me only'],
                ] as const
              ).map(([v, label]) => (
                <label key={v} className="flex items-center gap-2 text-sm text-heading">
                  <input
                    type="radio"
                    name="completionDelivery"
                    className="size-4"
                    checked={s.completionDelivery === v}
                    onChange={() => set('completionDelivery', v)}
                  />
                  {label}
                </label>
              ))}
            </div>
          ) : null}
        </div>
      </Card>
      {sendPopup ? (
        <Card className="lg:col-span-2">
          <CardHeader title="Recipient sign-in" />
          <SignInRequirement
            checked={s.requireAccountSignIn}
            onChange={(v) => set('requireAccountSignIn', v)}
            reward={sendPopup.reward}
          />
        </Card>
      ) : null}
      <SignatureDisplayCard
        className="lg:col-span-2"
        format={s.signatureDisplay}
        timeZone={s.timeZone}
        onFormat={(f) => set('signatureDisplay', f)}
        onTimeZone={(tz) => set('timeZone', tz)}
      />
      <div className="flex flex-col gap-3 lg:col-span-2">
        <FormStatus state={state} />
        <div className="flex flex-wrap justify-between gap-2">
          <Link href={nav.backHref} className={buttonClass('ghost')}>
            Back
          </Link>
          {disabled ? (
            <Link href={nav.nextHref} className={buttonClass('primary')}>
              {nav.nextLabel}
            </Link>
          ) : (
            <span className="flex gap-2">
              <Button type="button" variant="secondary" onClick={() => save()} loading={pending}>
                Save
              </Button>
              <Button type="button" onClick={() => save(nav.nextHref)} disabled={pending}>
                Save and continue
              </Button>
            </span>
          )}
        </div>
      </div>
    </fieldset>
  );
}

function Toggle({
  label,
  checked,
  onChange,
}: {
  label: string;
  checked: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="flex items-center justify-between gap-4 rounded-lg px-1 py-1 text-sm text-heading">
      {label}
      <input
        type="checkbox"
        role="switch"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
        className="size-4 shrink-0"
      />
    </label>
  );
}
