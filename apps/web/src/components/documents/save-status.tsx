'use client';
import { CircleCheck, CircleAlert, CloudUpload, LoaderCircle, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { cn } from '@/lib/cn';
import type { Autosave, SaveState } from './use-autosave';

/** The parts of an autosave the indicators read, whatever the content type. */
type AutoView = {
  state: SaveState;
  message: string | null;
  retry: () => unknown;
  reload: () => void;
};

const when = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short' });

/** Small autosave indicator: Saving… / All changes saved / Unsaved changes / Save failed. */
export function SaveStatus({ auto, className }: { auto: AutoView; className?: string }) {
  const { state } = auto;
  const view = {
    saved: { Icon: CircleCheck, text: 'All changes saved', cls: 'text-success' },
    saving: { Icon: LoaderCircle, text: 'Saving…', cls: 'text-slate-600' },
    unsaved: { Icon: CloudUpload, text: 'Unsaved changes', cls: 'text-slate-600' },
    blocked: { Icon: CircleAlert, text: 'Not saved yet', cls: 'text-warning' },
    error: { Icon: CircleAlert, text: 'Save failed', cls: 'text-error' },
    stale: { Icon: CircleAlert, text: 'Changed in another session', cls: 'text-error' },
  }[state];
  return (
    <p
      role="status"
      aria-live="polite"
      data-save-state={state}
      className={cn('flex items-center gap-1.5 text-sm font-medium', view.cls, className)}
    >
      <view.Icon
        className={cn('size-4 shrink-0', state === 'saving' && 'animate-spin')}
        aria-hidden
      />
      {view.text}
    </p>
  );
}

/** Explains a save that did not go through, with the way out. Renders nothing while all is well. */
export function SaveProblem({ auto }: { auto: AutoView }) {
  if (auto.state === 'blocked' && auto.message)
    return (
      <Alert tone="warning">
        {auto.message} Your changes are kept and will save as soon as this is fixed.
      </Alert>
    );
  if (auto.state === 'error')
    return (
      <Alert tone="error">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>{auto.message ?? 'Your latest changes have not been saved.'}</span>
          <Button type="button" size="sm" variant="secondary" onClick={() => void auto.retry()}>
            <RefreshCw className="size-3.5" aria-hidden /> Try again
          </Button>
        </span>
      </Alert>
    );
  if (auto.state === 'stale')
    return (
      <Alert tone="error">
        <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span>
            {auto.message ??
              'This draft was updated in another session. Review the latest changes before continuing.'}{' '}
            Your edits on this page are kept on this device and can be restored after loading.
          </span>
          <Button type="button" size="sm" variant="secondary" onClick={auto.reload}>
            Load the latest version
          </Button>
        </span>
      </Alert>
    );
  return null;
}

/** Offers back edits that were never confirmed by the server (closed tab, crash, lost connection). */
export function RestoreBackup<T>({
  auto,
  onRestore,
}: {
  auto: Autosave<T>;
  onRestore: (value: T) => void;
}) {
  const b = auto.backup;
  if (!b) return null;
  const older = b.base !== auto.version();
  return (
    <Alert tone="info">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span>
          You have changes on this step from {when.format(new Date(b.at))} that were not saved.
          {older ? ' They were made on an older copy, so restoring replaces what is shown now.' : ''}
        </span>
        <span className="flex gap-2">
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              onRestore(b.value);
              auto.clearBackup();
            }}
          >
            Restore my changes
          </Button>
          <Button type="button" size="sm" variant="ghost" onClick={auto.clearBackup}>
            Discard
          </Button>
        </span>
      </span>
    </Alert>
  );
}
