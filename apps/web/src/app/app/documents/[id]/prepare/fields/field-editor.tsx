'use client';
import { useCallback, useEffect, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  Signature,
  Type,
  CalendarDays,
  UserRound,
  Mail,
  TextCursorInput,
  SquareCheck,
  ChevronDown,
  CircleDot,
  Hash,
  Trash2,
  Copy,
  X,
} from 'lucide-react';
import type { FieldType } from '@st/core';
import {
  DEFAULT_SIGNATURE_DISPLAY,
  SIGNATURE_DISPLAY_LABELS,
  layoutSignatureBlock,
  recommendedFieldSize,
  roleLabel,
  type SignatureDisplayFormat,
} from '@st/core/signature-block/layout';
import type { ActionState } from '@/lib/action-result';
import { PdfPages } from '@/components/documents/pdf-pages';
import { Button, buttonClass } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { FormStatus } from '@/components/ui/form-status';
import { colorFor } from '@/components/documents/colors';
import { cn } from '@/lib/cn';

type Field = {
  id: string;
  recipientId: string;
  type: FieldType;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  required: boolean;
  label: string | null;
  options: string[] | null;
};
type Recipient = { id: string; name: string; colorIndex: number; role?: string };
export type FieldInput = Omit<Field, 'id'>;
export interface EditorNav {
  /** Saves the fields (a bound server action). */
  onSave: (fields: FieldInput[]) => Promise<ActionState>;
  fileSrc: string;
  backHref: string;
  nextHref: string;
  nextLabel: string;
}

/**
 * "Sign it yourself": replaces Save and continue. `saveThen` saves the fields and, if that worked,
 * runs `after` (for example, the action that opens checkout or signing).
 */
export type FinishRenderer = (args: {
  saveThen: (after: () => Promise<ActionState | void>) => void;
  pending: boolean;
  /** Set until at least one signature or initials field is on the page. */
  missingSignature: boolean;
}) => React.ReactNode;

/** The field types offered when you are the only signer. */
const SELF_SIGN_TYPES: FieldType[] = [
  'signature',
  'initials',
  'date_signed',
  'name',
  'email',
  'text',
  'checkbox',
];

/**
 * Default sizes, as a share of the page. They start small so they fit the tight signature lines
 * and blanks on ready-made forms (on a Letter page a signature is about 2.1 x 0.55 in and a line
 * field about 0.24 in tall); senders drag the corner to make a field larger.
 */
const PALETTE: { type: FieldType; label: string; Icon: typeof Type; w: number; h: number }[] = [
  { type: 'signature', label: 'Signature', Icon: Signature, w: 0.25, h: 0.05 },
  { type: 'initials', label: 'Initials', Icon: Type, w: 0.08, h: 0.035 },
  { type: 'date_signed', label: 'Date signed', Icon: CalendarDays, w: 0.14, h: 0.022 },
  { type: 'name', label: 'Name', Icon: UserRound, w: 0.2, h: 0.022 },
  { type: 'email', label: 'Email', Icon: Mail, w: 0.22, h: 0.022 },
  { type: 'text', label: 'Text', Icon: TextCursorInput, w: 0.2, h: 0.022 },
  { type: 'number', label: 'Number', Icon: Hash, w: 0.1, h: 0.022 },
  { type: 'checkbox', label: 'Checkbox', Icon: SquareCheck, w: 0.022, h: 0.017 },
  { type: 'dropdown', label: 'Dropdown', Icon: ChevronDown, w: 0.18, h: 0.022 },
  { type: 'radio', label: 'Radio group', Icon: CircleDot, w: 0.15, h: 0.045 },
];
const meta = (t: FieldType) => PALETTE.find((p) => p.type === t)!;
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v));
const round = (v: number) => Math.round(v * 10000) / 10000;
/** Finds the PDF page under a screen point (ignores pointer-events-none elements like the ghost). */
function pageAt(cx: number, cy: number) {
  for (const el of document.elementsFromPoint(cx, cy)) {
    const p = (el as HTMLElement).closest<HTMLElement>('[data-pdf-page]');
    if (p) return { page: Number(p.dataset.pdfPage), rect: p.getBoundingClientRect() };
  }
  return null;
}
const DRAG_THRESHOLD = 4;
const uid = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : String(Math.random());

export function FieldEditor({
  nav,
  disabled,
  pageCount,
  recipients,
  initial,
  signatureBlock,
  selfSign = false,
  finish,
}: {
  nav: EditorNav;
  disabled: boolean;
  pageCount: number;
  recipients: Recipient[];
  initial: Field[];
  /** The document's signature block format, so the panel can say what a small field shows. */
  signatureBlock?: { format: SignatureDisplayFormat; timeZone: string | null };
  /** "Sign it yourself": one signer (you), a shorter list of field types, simpler wording. */
  selfSign?: boolean;
  /** Replaces the Save buttons with a finishing action (see FinishRenderer). */
  finish?: FinishRenderer;
}) {
  const palette = selfSign ? PALETTE.filter((p) => SELF_SIGN_TYPES.includes(p.type)) : PALETTE;
  const blockFormat = signatureBlock?.format ?? DEFAULT_SIGNATURE_DISPLAY;
  const blockZone = signatureBlock?.timeZone ?? null;
  const router = useRouter();
  const [fields, setFields] = useState<Field[]>(initial);
  const [recipientId, setRecipientId] = useState(recipients[0]!.id);
  const [tool, setTool] = useState<FieldType | null>('signature');
  const [selected, setSelected] = useState<string | null>(null);
  const [dirty, setDirty] = useState(false);
  const [state, setState] = useState<ActionState>(null);
  const [pending, start] = useTransition();
  /** Page sizes in PDF points, reported by the viewer, for the signature block note. */
  const [pagePoints, setPagePoints] = useState<Record<number, { width: number; height: number }>>(
    {},
  );
  const onPageSize = useCallback((page: number, pts: { width: number; height: number }) => {
    setPagePoints((all) =>
      all[page]?.width === pts.width && all[page]?.height === pts.height
        ? all
        : { ...all, [page]: pts },
    );
  }, []);
  const drag = useRef<{
    id: string;
    mode: 'move' | 'resize';
    startX: number;
    startY: number;
    orig: Field;
    w: number;
    h: number;
    /** Pointer offset inside the field, in px, so a drop on another page keeps the grab point. */
    offX: number;
    offY: number;
  } | null>(null);
  const paletteDrag = useRef<{
    type: FieldType;
    startX: number;
    startY: number;
    moved: boolean;
  } | null>(null);
  const [ghost, setGhost] = useState<{
    type: FieldType;
    x: number;
    y: number;
    w: number;
    h: number;
    over: boolean;
  } | null>(null);

  const rIndex = useCallback(
    (id: string) => recipients.find((r) => r.id === id)?.colorIndex ?? 0,
    [recipients],
  );
  const rName = useCallback(
    (id: string) => recipients.find((r) => r.id === id)?.name ?? 'Unknown',
    [recipients],
  );

  const change = useCallback((id: string, patch: Partial<Field>) => {
    setFields((fs) => fs.map((f) => (f.id === id ? { ...f, ...patch } : f)));
    setDirty(true);
  }, []);

  // Scroll the window while a drag is held near the top or bottom edge, so fields can reach
  // pages that are off screen.
  const pointer = useRef<{ x: number; y: number } | null>(null);
  const scrolling = useRef(false);
  const applyRef = useRef<(cx: number, cy: number) => void>(() => {});
  function trackPointer(x: number, y: number) {
    pointer.current = { x, y };
    if (scrolling.current) return;
    scrolling.current = true;
    const tick = () => {
      const p = pointer.current;
      if (!p) {
        scrolling.current = false;
        return;
      }
      const edge = 72;
      const top = 64 + edge; // below the sticky top bar
      let dy = 0;
      if (p.y < top) dy = -Math.ceil((top - p.y) / 6);
      else if (p.y > window.innerHeight - edge)
        dy = Math.ceil((p.y - (window.innerHeight - edge)) / 6);
      if (dy) {
        window.scrollBy(0, dy);
        applyRef.current(p.x, p.y);
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  function place(page: number, px: number, py: number, type: FieldType | null = tool) {
    if (disabled || !type) return;
    const m = meta(type);
    const f: Field = {
      id: uid(),
      recipientId,
      type,
      page,
      x: round(clamp(px - m.w / 2, 0, 1 - m.w)),
      y: round(clamp(py - m.h / 2, 0, 1 - m.h)),
      width: m.w,
      height: m.h,
      required: type !== 'checkbox',
      label: null,
      options: type === 'dropdown' || type === 'radio' ? ['Option 1', 'Option 2'] : null,
    };
    setFields((fs) => [...fs, f]);
    setSelected(f.id);
    setDirty(true);
  }

  function onPointerDown(
    e: React.PointerEvent,
    f: Field,
    mode: 'move' | 'resize',
    size: { width: number; height: number },
  ) {
    if (disabled) return;
    e.stopPropagation();
    (e.target as HTMLElement).setPointerCapture(e.pointerId);
    setSelected(f.id);
    const box = (e.currentTarget as HTMLElement).getBoundingClientRect();
    drag.current = {
      offX: e.clientX - box.left,
      offY: e.clientY - box.top,
      id: f.id,
      mode,
      startX: e.clientX + window.scrollX,
      startY: e.clientY + window.scrollY,
      orig: f,
      w: size.width,
      h: size.height,
    };
  }
  function onPointerMove(e: React.PointerEvent) {
    if (!drag.current) return;
    trackPointer(e.clientX, e.clientY);
    applyFieldDrag(e.clientX, e.clientY);
  }
  // Uses document coordinates so the field keeps up when the page auto-scrolls mid-drag.
  function applyFieldDrag(cx: number, cy: number) {
    const d = drag.current;
    if (!d) return;
    const dx = (cx + window.scrollX - d.startX) / d.w;
    const dy = (cy + window.scrollY - d.startY) / d.h;
    if (d.mode === 'move') {
      change(d.id, {
        x: round(clamp(d.orig.x + dx, 0, 1 - d.orig.width)),
        y: round(clamp(d.orig.y + dy, 0, 1 - d.orig.height)),
      });
    } else {
      change(d.id, {
        width: round(clamp(d.orig.width + dx, 0.02, 1 - d.orig.x)),
        height: round(clamp(d.orig.height + dy, 0.015, 1 - d.orig.y)),
      });
    }
  }
  function onPointerUp(e: React.PointerEvent) {
    const d = drag.current;
    drag.current = null;
    pointer.current = null;
    if (!d || d.mode !== 'move') return;
    // Dropped over a different page: move the field there, keeping the grab point.
    const hit = pageAt(e.clientX, e.clientY);
    if (!hit || hit.page === d.orig.page) return;
    change(d.id, {
      page: hit.page,
      x: round(clamp((e.clientX - d.offX - hit.rect.left) / hit.rect.width, 0, 1 - d.orig.width)),
      y: round(clamp((e.clientY - d.offY - hit.rect.top) / hit.rect.height, 0, 1 - d.orig.height)),
    });
  }

  // Dragging a field type from the palette onto a page.
  function ghostFor(type: FieldType, cx: number, cy: number) {
    const m = meta(type);
    const hit = pageAt(cx, cy);
    const ref =
      hit?.rect ?? document.querySelector('[data-pdf-page]')?.getBoundingClientRect() ?? null;
    const w = ref ? m.w * ref.width : 120;
    const h = ref ? m.h * ref.height : 28;
    return { type, x: cx - w / 2, y: cy - h / 2, w, h, over: !!hit };
  }
  function onPalettePointerDown(e: React.PointerEvent, type: FieldType) {
    if (disabled || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    paletteDrag.current = { type, startX: e.clientX, startY: e.clientY, moved: false };
  }
  function onPalettePointerMove(e: React.PointerEvent) {
    const d = paletteDrag.current;
    if (!d) return;
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) < DRAG_THRESHOLD) return;
    d.moved = true;
    trackPointer(e.clientX, e.clientY);
    setGhost(ghostFor(d.type, e.clientX, e.clientY));
  }
  function onPalettePointerUp(e: React.PointerEvent) {
    const d = paletteDrag.current;
    paletteDrag.current = null;
    pointer.current = null;
    setGhost(null);
    if (!d?.moved) return;
    setTool(d.type);
    const hit = pageAt(e.clientX, e.clientY);
    if (!hit) return;
    place(
      hit.page,
      (e.clientX - hit.rect.left) / hit.rect.width,
      (e.clientY - hit.rect.top) / hit.rect.height,
      d.type,
    );
  }
  function cancelPaletteDrag() {
    paletteDrag.current = null;
    pointer.current = null;
    setGhost(null);
  }
  useEffect(() => {
    if (!ghost) return;
    const esc = (e: KeyboardEvent) => e.key === 'Escape' && cancelPaletteDrag();
    window.addEventListener('keydown', esc);
    return () => window.removeEventListener('keydown', esc);
  }, [ghost]);

  function onKey(e: React.KeyboardEvent, f: Field) {
    if (disabled) return;
    const step = e.shiftKey ? 0.02 : 0.005;
    const moves: Record<string, [number, number]> = {
      ArrowLeft: [-step, 0],
      ArrowRight: [step, 0],
      ArrowUp: [0, -step],
      ArrowDown: [0, step],
    };
    const m = moves[e.key];
    if (m) {
      e.preventDefault();
      change(f.id, {
        x: round(clamp(f.x + m[0], 0, 1 - f.width)),
        y: round(clamp(f.y + m[1], 0, 1 - f.height)),
      });
    } else if (e.key === 'Delete' || e.key === 'Backspace') {
      e.preventDefault();
      remove(f.id);
    } else if (e.key === 'Escape') {
      setSelected(null);
    }
  }

  function remove(id: string) {
    setFields((fs) => fs.filter((f) => f.id !== id));
    setSelected(null);
    setDirty(true);
  }
  function duplicate(f: Field) {
    const copy = { ...f, id: uid(), y: round(clamp(f.y + f.height + 0.01, 0, 1 - f.height)) };
    setFields((fs) => [...fs, copy]);
    setSelected(copy.id);
    setDirty(true);
  }

  function save(next?: string, after?: () => Promise<ActionState | void>) {
    for (const f of fields) {
      if (
        (f.type === 'dropdown' || f.type === 'radio') &&
        (f.options?.filter((o) => o.trim()).length ?? 0) < 2
      ) {
        setSelected(f.id);
        return setState({
          ok: false,
          message: `Add at least two options to the ${meta(f.type).label.toLowerCase()} field.`,
        });
      }
    }
    start(async () => {
      const res = await nav.onSave(
        fields.map(({ options, label, ...rest }) => ({
          recipientId: rest.recipientId,
          type: rest.type,
          page: rest.page,
          x: rest.x,
          y: rest.y,
          width: rest.width,
          height: rest.height,
          required: rest.required,
          label: label?.trim() || null,
          options: options ? options.map((o) => o.trim()).filter(Boolean) : null,
        })),
      );
      setState(after && res?.ok ? null : res);
      if (res?.ok) {
        setDirty(false);
        if (after) {
          const r = await after();
          if (r && !r.ok) setState(r);
        } else if (next) router.push(next);
        else router.refresh();
      }
    });
  }

  applyRef.current = (cx, cy) => {
    if (drag.current) applyFieldDrag(cx, cy);
    else if (paletteDrag.current) setGhost(ghostFor(paletteDrag.current.type, cx, cy));
  };

  const sel = fields.find((f) => f.id === selected) ?? null;
  // A small signature field still works: it shows a shorter block and the full signing details
  // stay in the certificate. Say so calmly in the panel and offer a one-click enlarge.
  const selPts = sel ? pagePoints[sel.page] : undefined;
  const blockFor = (f: Field) => {
    const signer = recipients.find((r) => r.id === f.recipientId);
    return { name: signer?.name ?? 'Signer', role: roleLabel(signer?.role ?? 'signer') };
  };
  const selBlock =
    sel && sel.type === 'signature' && selPts
      ? layoutSignatureBlock({
          width: sel.width * selPts.width,
          height: sel.height * selPts.height,
          format: blockFormat,
          name: blockFor(sel).name,
          role: blockFor(sel).role,
          timestamp: { state: 'pending', timeZone: blockZone },
        })
      : null;
  function enlargeToFit(f: Field) {
    const pts = pagePoints[f.page];
    if (!pts) return;
    const b = blockFor(f);
    const want = recommendedFieldSize({
      format: blockFormat,
      name: b.name,
      role: b.role,
      timeZone: blockZone,
    });
    const width = round(clamp(Math.max(f.width, want.width / pts.width), 0.02, 1));
    const height = round(clamp(Math.max(f.height, want.height / pts.height), 0.015, 1));
    change(f.id, {
      width,
      height,
      x: round(clamp(f.x, 0, 1 - width)),
      y: round(clamp(f.y, 0, 1 - height)),
    });
  }
  const missingSignature = recipients.filter(
    (r) =>
      !fields.some(
        (f) => f.recipientId === r.id && (f.type === 'signature' || f.type === 'initials'),
      ),
  );

  return (
    <div className="grid gap-6 lg:grid-cols-[260px_1fr]">
      <aside className="flex flex-col gap-4 lg:sticky lg:top-4 lg:h-fit">
        <div className="rounded-2xl border border-border bg-white p-4 shadow-card">
          {selfSign ? (
            <>
              <p className="font-display text-lg" id="palette-label">
                Add to your document
              </p>
              <p className="text-xs">
                Your signature is selected. Click on the page where it goes. Add a date, your name
                or text the same way.
              </p>
            </>
          ) : null}
          <label
            className={cn(
              'flex flex-col gap-1 text-sm font-medium text-heading',
              selfSign && 'hidden',
            )}
          >
            Placing fields for
            <select
              value={recipientId}
              onChange={(e) => setRecipientId(e.target.value)}
              disabled={disabled}
              className="h-10 rounded-lg border border-border bg-white px-2 font-normal"
            >
              {recipients.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.name}
                </option>
              ))}
            </select>
          </label>
          {selfSign ? null : (
            <>
              <span
                className="mt-2 block h-1.5 rounded-full"
                style={{ background: colorFor(rIndex(recipientId)).border }}
                aria-hidden
              />
              <p className="mt-4 text-sm font-medium text-heading" id="palette-label">
                Field type
              </p>
              <p className="text-xs">
                Drag a field onto the page, or choose a type and click where it should go.
              </p>
            </>
          )}
          <div
            role="radiogroup"
            aria-labelledby="palette-label"
            className="mt-2 grid grid-cols-2 gap-2"
          >
            {palette.map((p) => (
              <button
                key={p.type}
                type="button"
                role="radio"
                aria-checked={tool === p.type}
                disabled={disabled}
                onClick={() => setTool(p.type)}
                onPointerDown={(e) => onPalettePointerDown(e, p.type)}
                onPointerMove={onPalettePointerMove}
                onPointerUp={onPalettePointerUp}
                onPointerCancel={cancelPaletteDrag}
                className={cn(
                  'flex touch-none items-center gap-2 rounded-lg border px-2 py-2 text-left text-xs font-medium',
                  !disabled && 'cursor-grab active:cursor-grabbing',
                  tool === p.type
                    ? 'border-primary bg-primary-surface text-primary'
                    : 'border-border bg-white text-heading hover:bg-blush',
                )}
              >
                <p.Icon className="size-4 shrink-0" aria-hidden />
                {p.label}
              </button>
            ))}
          </div>
        </div>

        {selfSign && finish && !disabled ? (
          <div className="rounded-2xl border border-border bg-white p-4 shadow-card">
            {finish({
              saveThen: (after) => save(undefined, after),
              pending,
              missingSignature: missingSignature.length > 0,
            })}
            <FormStatus state={state} />
          </div>
        ) : null}
        {sel ? (
          <div className="rounded-2xl border border-border bg-white p-4 shadow-card">
            <p className="font-display text-lg">{meta(sel.type).label}</p>
            <p className="text-xs">
              Page {sel.page}. Use arrow keys to nudge (Shift for larger steps).
            </p>
            <fieldset disabled={disabled} className="mt-3 flex flex-col gap-3 text-sm">
              <label
                className={cn('flex flex-col gap-1 font-medium text-heading', selfSign && 'hidden')}
              >
                Assigned to
                <select
                  value={sel.recipientId}
                  onChange={(e) => change(sel.id, { recipientId: e.target.value })}
                  className="h-9 rounded-lg border border-border bg-white px-2 font-normal"
                >
                  {recipients.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name}
                    </option>
                  ))}
                </select>
              </label>
              {sel.type !== 'signature' && sel.type !== 'initials' && sel.type !== 'date_signed' ? (
                <label className="flex flex-col gap-1 font-medium text-heading">
                  Label
                  <input
                    value={sel.label ?? ''}
                    maxLength={120}
                    onChange={(e) => change(sel.id, { label: e.target.value })}
                    className="h-9 rounded-lg border border-border px-2 font-normal"
                  />
                </label>
              ) : null}
              {sel.type === 'dropdown' || sel.type === 'radio' ? (
                <label className="flex flex-col gap-1 font-medium text-heading">
                  Options (one per line)
                  <textarea
                    rows={4}
                    value={(sel.options ?? []).join('\n')}
                    onChange={(e) =>
                      change(sel.id, { options: e.target.value.split('\n').slice(0, 50) })
                    }
                    className="rounded-lg border border-border px-2 py-1 font-normal"
                  />
                </label>
              ) : null}
              <label className="flex items-center gap-2 text-heading">
                <input
                  type="checkbox"
                  checked={sel.required}
                  onChange={(e) => change(sel.id, { required: e.target.checked })}
                  className="size-4"
                />
                Required
              </label>
              {selBlock && !selBlock.fits ? (
                <div
                  role="note"
                  aria-label="Signature block size"
                  className="flex flex-col gap-1.5 rounded-lg bg-primary-surface p-2 text-xs text-slate-text"
                >
                  <span>
                    This box shows the{' '}
                    {selBlock.format === 'signature' ? 'signature only' : 'signature and name'}. The
                    full signing details are always in the certificate.
                  </span>
                  <span>
                    For &ldquo;{SIGNATURE_DISPLAY_LABELS[blockFormat]}&rdquo; on the page, make the
                    field larger.
                  </span>
                  <Button
                    type="button"
                    size="sm"
                    variant="secondary"
                    onClick={() => enlargeToFit(sel)}
                  >
                    Make field larger
                  </Button>
                </div>
              ) : null}
              <div className="flex gap-2">
                <Button type="button" size="sm" variant="secondary" onClick={() => duplicate(sel)}>
                  <Copy className="size-4" aria-hidden /> Duplicate
                </Button>
                <Button type="button" size="sm" variant="danger" onClick={() => remove(sel.id)}>
                  <Trash2 className="size-4" aria-hidden /> Delete
                </Button>
              </div>
            </fieldset>
          </div>
        ) : null}

        <div className="rounded-2xl border border-border bg-white p-4 text-sm shadow-card">
          <p className="font-medium text-heading">
            {fields.length} {fields.length === 1 ? 'field' : 'fields'} placed
          </p>
          <ul className={cn('mt-2 flex flex-col gap-1', selfSign && 'hidden')}>
            {recipients.map((r) => (
              <li key={r.id} className="flex items-center gap-2">
                <span
                  className="size-2.5 rounded-full"
                  style={{ background: colorFor(r.colorIndex).border }}
                  aria-hidden
                />
                <span className="truncate">{r.name}</span>
                <span className="ml-auto text-xs">
                  {fields.filter((f) => f.recipientId === r.id).length}
                </span>
              </li>
            ))}
          </ul>
        </div>
      </aside>

      <div className="min-w-0">
        {missingSignature.length ? (
          <Alert tone="warning" className="mb-4">
            {selfSign
              ? 'Click on the page where your signature goes.'
              : `Add a signature field for ${missingSignature.map((r) => r.name).join(', ')}.`}
          </Alert>
        ) : null}
        {pageCount === 0 ? (
          <Alert tone="error">This document has no pages to place fields on.</Alert>
        ) : null}
        <div
          className="rounded-2xl bg-primary-surface/50 p-4 pb-8"
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerUp}
        >
          <PdfPages
            src={nav.fileSrc}
            onPageClick={(page, x, y) => place(page, x, y)}
            onPageSize={onPageSize}
            overlay={(page, size) =>
              fields
                .filter((f) => f.page === page)
                .map((f) => {
                  const c = colorFor(rIndex(f.recipientId));
                  const m = meta(f.type);
                  const active = f.id === selected;
                  return (
                    <div
                      key={f.id}
                      role="button"
                      tabIndex={0}
                      aria-label={`${m.label} field for ${rName(f.recipientId)}, page ${page}${f.required ? ', required' : ''}`}
                      aria-pressed={active}
                      onFocus={() => setSelected(f.id)}
                      onKeyDown={(e) => onKey(e, f)}
                      onPointerDown={(e) => onPointerDown(e, f, 'move', size)}
                      onClick={(e) => e.stopPropagation()}
                      className={cn(
                        'absolute flex select-none items-center gap-1 rounded px-1 text-[11px] font-semibold touch-none',
                        disabled ? 'cursor-default' : 'cursor-move',
                        active && 'ring-2 ring-offset-1',
                      )}
                      style={{
                        left: f.x * size.width,
                        top: f.y * size.height,
                        width: f.width * size.width,
                        height: f.height * size.height,
                        background: c.bg,
                        border: `1.5px solid ${c.border}`,
                        color: c.text,
                        ['--tw-ring-color' as string]: c.border,
                      }}
                    >
                      <m.Icon className="size-3 shrink-0" aria-hidden />
                      <span className="min-w-0 truncate">{f.label || m.label}</span>
                      {f.required ? <span aria-hidden>*</span> : null}
                      {active && !disabled ? (
                        <button
                          type="button"
                          aria-label={`Delete ${m.label.toLowerCase()} field`}
                          title="Delete field"
                          onPointerDown={(e) => e.stopPropagation()}
                          onClick={(e) => {
                            e.stopPropagation();
                            remove(f.id);
                          }}
                          className="absolute -right-2.5 -top-2.5 z-10 grid size-5 place-items-center rounded-full text-white shadow hover:opacity-80"
                          style={{ background: c.border }}
                        >
                          <X className="size-3" aria-hidden />
                        </button>
                      ) : null}
                      {active && !disabled ? (
                        <span
                          onPointerDown={(e) => onPointerDown(e, f, 'resize', size)}
                          className="absolute bottom-0 right-0 size-2.5 cursor-se-resize"
                          style={{ background: c.border }}
                          aria-hidden
                        />
                      ) : null}
                    </div>
                  );
                })
            }
          />
        </div>
        <div className="mt-4 flex flex-col gap-3">
          {selfSign && finish && !disabled ? null : <FormStatus state={state} />}
          <div className="flex flex-wrap justify-between gap-2">
            <Link href={nav.backHref} className={buttonClass('ghost')}>
              Back
            </Link>
            {disabled ? (
              <Link href={nav.nextHref} className={buttonClass('primary')}>
                {nav.nextLabel}
              </Link>
            ) : finish ? (
              <Button type="button" variant="secondary" onClick={() => save()} loading={pending}>
                Save for later
              </Button>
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
      </div>
      {ghost ? (
        <div
          aria-hidden
          className="pointer-events-none fixed z-50 flex items-center gap-1 overflow-hidden rounded px-1 text-[11px] font-semibold shadow-lg"
          style={{
            left: ghost.x,
            top: ghost.y,
            width: ghost.w,
            height: ghost.h,
            opacity: ghost.over ? 0.9 : 0.6,
            background: colorFor(rIndex(recipientId)).bg,
            border: `1.5px dashed ${colorFor(rIndex(recipientId)).border}`,
            color: colorFor(rIndex(recipientId)).text,
          }}
        >
          {(() => {
            const GIcon = meta(ghost.type).Icon;
            return <GIcon className="size-3 shrink-0" />;
          })()}
          <span className="truncate">{meta(ghost.type).label}</span>
        </div>
      ) : null}
    </div>
  );
}
