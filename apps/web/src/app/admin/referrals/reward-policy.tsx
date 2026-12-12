'use client';
import { useActionState } from 'react';
import { saveRewardPolicyAction } from './actions';

export interface RewardPolicyFormValue {
  enabled: boolean;
  version: string;
  requesterCredits: number;
  recipientCredits: number;
  eligibleRoles: string[];
  maxRecipientsPerRequest: number;
  maxRecipientRewardsPer30Days: number;
  maxRequesterCreditsPer30Days: number;
}

const ROLES = [
  ['signer', 'Signers'],
  ['approver', 'Approvers'],
  ['reviewer', 'Reviewers'],
] as const;

export function RewardPolicyForm({ policy }: { policy: RewardPolicyFormValue }) {
  const [state, action, pending] = useActionState(saveRewardPolicyAction, null);
  const field = 'flex flex-col gap-1 text-sm';
  const box = 'h-9 rounded-md border border-border bg-white px-2 text-sm';
  const num = (name: keyof RewardPolicyFormValue, label: string, min: number, max: number) => (
    <label className={field}>
      {label}
      <input
        name={name}
        type="number"
        min={min}
        max={max}
        defaultValue={policy[name] as number}
        className={box}
      />
    </label>
  );
  return (
    <form action={action} className="grid gap-4 sm:grid-cols-2" data-testid="reward-policy-form">
      <label className="flex items-center gap-2 text-sm sm:col-span-2">
        <input type="checkbox" name="enabled" defaultChecked={policy.enabled} className="size-4" />
        Reward recipients who sign in (and the sender) when a request is completed
      </label>
      {num('requesterCredits', 'Sender credits per eligible recipient', 0, 1000)}
      {num('recipientCredits', 'Credits per recipient', 0, 1000)}
      {num('maxRecipientsPerRequest', 'Most rewarded recipients per request', 1, 100)}
      {num('maxRecipientRewardsPer30Days', 'Most rewards per recipient in 30 days', 1, 1000)}
      {num('maxRequesterCreditsPer30Days', 'Most sender credits in 30 days', 1, 100000)}
      <label className={field}>
        Policy version (recorded on each reward)
        <input name="version" defaultValue={policy.version} maxLength={40} className={box} />
      </label>
      <fieldset className="flex flex-wrap gap-4 text-sm sm:col-span-2">
        <legend className="mb-1">Eligible roles</legend>
        {ROLES.map(([v, l]) => (
          <label key={v} className="flex items-center gap-2">
            <input
              type="checkbox"
              name="eligibleRoles"
              value={v}
              defaultChecked={policy.eligibleRoles.includes(v)}
              className="size-4"
            />
            {l}
          </label>
        ))}
      </fieldset>
      <div className="flex items-center gap-3 sm:col-span-2">
        <button
          type="submit"
          disabled={pending}
          className="h-9 rounded-md bg-primary px-4 text-sm font-semibold text-white disabled:opacity-60"
        >
          Save reward policy
        </button>
        {state ? (
          <span className={state.ok ? 'text-sm text-success' : 'text-sm text-error'}>
            {state.message}
          </span>
        ) : null}
      </div>
    </form>
  );
}
