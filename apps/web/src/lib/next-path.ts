/**
 * Where to go after signing in or verifying an email. Only invitation links, document-claim
 * links, Signature Studio pages, the signed-in API documentation and the staff portal are accepted,
 * so the `next` parameter can never be used to send people to another site or an arbitrary page.
 */
export function safeNextPath(next: string | null | undefined): string | null {
  if (!next) return null;
  if (/^\/invite\/[A-Za-z0-9_-]{43}$/.test(next)) return next;
  if (/^\/claim\/[A-Za-z0-9_-]{20,400}\.[A-Za-z0-9_-]{43}$/.test(next)) return next;
  if (next === '/signature-studio/continue') return next;
  if (next === '/app/api-docs') return next;
  // Signature Studio pages that need an account: payment confirmation, the purchased design and
  // its receipt. Each is still checked against the signed-in owner when it loads.
  const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
  if (new RegExp(`^/signature-studio/return\\?p=${UUID}$`, 'i').test(next)) return next;
  if (new RegExp(`^/signature-studio/(design|receipt|checkout)/${UUID}$`, 'i').test(next))
    return next;
  if (next === '/admin') return next;
  // A signing link whose sender requires recipients to sign in first.
  if (/^\/sign\/[A-Za-z0-9_-]{43}$/.test(next)) return next;
  // Transactions & Revenue money actions ask for a fresh sign-in, then return to the same form.
  if (
    new RegExp(
      `^/admin/revenue/(refund\\?txn=${UUID}|subscription\\?sid=sub_[A-Za-z0-9_]{3,250}|credit-adjustment(\\?org=ORG-[0-9A-F]{8,32})?|dispute\\?id=(dp|du)_[A-Za-z0-9_]{3,250})$`,
      'i',
    ).test(next)
  )
    return next;
  return null;
}

/** True when `next` is a completed-document claim (post-signing registration). */
export function isClaimNext(next: string | null | undefined): boolean {
  return Boolean(next && next.startsWith('/claim/') && safeNextPath(next));
}

/** Reads `next` from the current URL in the browser. */
export function nextFromLocation(): string | null {
  if (typeof window === 'undefined') return null;
  return safeNextPath(new URLSearchParams(window.location.search).get('next'));
}
