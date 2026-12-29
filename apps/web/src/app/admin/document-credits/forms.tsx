'use client';
import { useActionState, type ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';

type State = { ok: boolean; message: string } | null;

/** A form for a server action with its result shown underneath. */
export function AdminForm({
  action,
  submit,
  children,
  className,
}: {
  action: (p: State, f: FormData) => Promise<State>;
  submit: string;
  children?: ReactNode;
  className?: string;
}) {
  const [state, act, pending] = useActionState(action, null);
  return (
    <form action={act} className={className}>
      {children}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button type="submit" size="sm" loading={pending}>
          {submit}
        </Button>
        {state ? <Alert tone={state.ok ? 'success' : 'error'}>{state.message}</Alert> : null}
      </div>
    </form>
  );
}

export function PublishButton({ action }: { action: (p: State) => Promise<State> }) {
  const [state, act, pending] = useActionState(action, null);
  return (
    <form
      action={act}
      onSubmit={(e) => {
        if (!window.confirm('Publish this rate? New purchases will use it immediately.'))
          e.preventDefault();
      }}
    >
      <Button type="submit" size="sm" variant="secondary" loading={pending}>
        Publish
      </Button>
      {state ? (
        <p className={state.ok ? 'text-xs text-success' : 'text-xs text-error'}>{state.message}</p>
      ) : null}
    </form>
  );
}
