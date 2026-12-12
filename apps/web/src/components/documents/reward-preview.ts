import type { RewardPreview } from './sign-in-reward';

export interface RewardPolicyView {
  enabled: boolean;
  requesterCredits: number;
  recipientCredits: number;
  eligibleRoles: string[];
  maxRecipientsPerRequest: number;
}

/** Same rule as the server (potentialSigningRewards), for the live preview while editing. */
export function rewardFor(
  policy: RewardPolicyView,
  recipients: { role: string; email: string }[],
  senderEmail: string,
): RewardPreview {
  if (!policy.enabled) return { enabled: false, eligible: 0, requester: 0, perRecipient: 0 };
  const eligible = new Set(
    recipients
      .filter((r) => policy.eligibleRoles.includes(r.role))
      .map((r) => r.email.trim().toLowerCase())
      .filter((e) => e && e !== senderEmail.trim().toLowerCase()),
  ).size;
  const n = Math.min(eligible, policy.maxRecipientsPerRequest);
  return {
    enabled: true,
    eligible: n,
    requester: n * policy.requesterCredits,
    perRecipient: policy.recipientCredits,
  };
}
