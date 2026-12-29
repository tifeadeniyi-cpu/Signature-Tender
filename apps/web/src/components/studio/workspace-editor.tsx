'use client';
import { useState, type ComponentProps } from 'react';
import { useRouter } from 'next/navigation';
import { styleFromDesign, type Design } from '@st/core/studio/index';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { Modal } from '@/components/ui/modal';
import { saveStyleAction } from '@/app/app/signature-studio/actions';
import { StudioEditor } from './editor';

/** The in-app Studio editor, with "Save style" (keeps settings, never artwork). */
export function WorkspaceEditor(
  props: Omit<ComponentProps<typeof StudioEditor>, 'layout' | 'onSaveStyle'>,
) {
  const router = useRouter();
  const [pending, setPending] = useState<Design | null>(null);
  const [name, setName] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  return (
    <>
      <StudioEditor {...props} layout="workspace" onSaveStyle={(d) => setPending(d)} />
      <Modal open={!!pending} onClose={() => setPending(null)} title="Save this style" size="sm">
        <form
          className="flex flex-col gap-3"
          onSubmit={async (e) => {
            e.preventDefault();
            if (!pending) return;
            setBusy(true);
            const r = await saveStyleAction({
              name,
              kind: 'preset',
              config: styleFromDesign(pending),
            });
            setBusy(false);
            if (!r.ok) return setMsg({ ok: false, text: r.message });
            setPending(null);
            setName('');
            setMsg({ ok: true, text: 'Saved to Saved Styles.' });
            router.refresh();
          }}
        >
          <p className="text-sm text-slate-text">
            Keeps the font, ink colour, size and underlines to reuse. Your text and artwork are not
            saved here.
          </p>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={80}
            required
            placeholder="Formal navy"
            aria-label="Style name"
            autoFocus
            className="h-10 rounded-lg border border-border px-3"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="ghost" onClick={() => setPending(null)}>
              Cancel
            </Button>
            <Button type="submit" loading={busy}>
              Save style
            </Button>
          </div>
        </form>
      </Modal>
      {msg ? (
        <div className="mt-3">
          <Alert tone={msg.ok ? 'success' : 'error'}>{msg.text}</Alert>
        </div>
      ) : null}
    </>
  );
}
