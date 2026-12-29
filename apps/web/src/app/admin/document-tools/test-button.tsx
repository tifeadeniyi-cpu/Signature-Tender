'use client';
import { useActionState } from 'react';
import { Button } from '@/components/ui/button';

type State = { ok: boolean; message: string } | null;

/** Checks provider credentials (no document is processed). */
export function TestConnectionButton({ action }: { action: (p: State) => Promise<State> }) {
  const [state, act, pending] = useActionState(action, null);
  return (
    <form action={act} className="flex items-center gap-2">
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Test connection
      </Button>
      {state ? (
        <span className={state.ok ? 'text-xs text-success' : 'text-xs text-error'}>
          {state.message}
        </span>
      ) : null}
    </form>
  );
}
