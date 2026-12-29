'use client';
import { Gift, LockKeyhole } from 'lucide-react';
import { cn } from '@/lib/cn';

export interface RewardPreview {
  /** Recipients who could earn the reward (signers and approvers other than you). */
  eligible: number;
  /** Credits you could earn if every eligible recipient signs in and completes. */
  requester: number;
  /** Credits each eligible recipient could earn. */
  perRecipient: number;
  enabled: boolean;
}

/**
 * "Require recipients to sign in" with what it means and the possible credits. Shown in Step 1
 * and Step 3; both save the same stored setting. Rewards are described as possible, never
 * promised: they are paid only when the request is completed by signed-in recipients.
 */
export function SignInRequirement({
  checked,
  onChange,
  reward,
  disabled,
  compact = false,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  reward: RewardPreview | null;
  disabled?: boolean;
  compact?: boolean;
}) {
  const showReward = reward?.enabled && reward.eligible > 0;
  return (
    <div className="flex flex-col gap-3">
      <label className="flex items-start justify-between gap-4 text-sm text-heading">
        <span className="flex items-start gap-2">
          <LockKeyhole className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
          <span>
            <span className="block font-semibold">Require recipients to sign in</span>
            <span className="block text-xs text-slate-text">
              Recipients sign in to Signature Tender (or create a free account) with the email
              address you sent to before they can sign.
            </span>
          </span>
        </span>
        <input
          type="checkbox"
          role="switch"
          aria-label="Require recipients to sign in"
          checked={checked}
          disabled={disabled}
          onChange={(e) => onChange(e.target.checked)}
          className="mt-1 size-4 shrink-0"
        />
      </label>
      {reward?.enabled ? (
        <div
          className={cn(
            'rounded-xl border p-3 text-xs',
            checked ? 'border-gold bg-soft-gold/40' : 'border-border bg-white',
          )}
          data-testid="sign-in-reward"
        >
          <p className="flex items-center gap-1.5 font-semibold text-heading">
            <Gift className="size-4 text-gold" aria-hidden /> Sign-in reward
          </p>
          {showReward ? (
            <p className="mt-1">
              {checked ? 'You could earn' : 'Turn this on and you could earn'}{' '}
              <strong className="text-heading">{reward.requester} Document Credits</strong> and each
              eligible recipient could earn{' '}
              <strong className="text-heading">{reward.perRecipient}</strong>, once every one of
              them signs in and the request is completed.
            </p>
          ) : (
            <p className="mt-1">
              Add a signer or approver other than yourself to see the credits this request could
              earn.
            </p>
          )}
          {compact ? null : (
            <p className="mt-1 text-[11px] text-slate-text">
              Credits go to your Document Credits balance, not your signing credits. Test requests,
              unfinished requests and signing your own document do not earn credits, and monthly
              limits apply.
            </p>
          )}
        </div>
      ) : null}
    </div>
  );
}
