'use client';
import { useRef } from 'react';
import {
  ArrowDown,
  ArrowUp,
  CheckSquare,
  Circle,
  Highlighter,
  ImagePlus,
  PenTool,
  Redo2,
  RotateCw,
  Square,
  Trash2,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/cn';
import type { StepView } from './api';

export type Settings = Record<string, unknown>;

/** What clicking or dragging on the page does while Edit PDF or Redact PDF is active. */
export type Pen = 'text' | 'highlight' | 'ink' | 'rect' | 'ellipse' | 'check' | 'image' | 'redact';

export interface EditObject {
  type: string;
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
  [k: string]: unknown;
}

const label = 'text-xs font-semibold uppercase tracking-wide text-slate-500';
const input =
  'h-9 w-full rounded-lg border border-border bg-white px-3 text-sm text-heading focus:border-gold focus:outline-none focus:ring-2 focus:ring-gold/30';

function Field({
  title,
  children,
  hint,
}: {
  title: string;
  children: React.ReactNode;
  hint?: string;
}) {
  return (
    <label className="flex flex-col gap-1">
      <span className={label}>{title}</span>
      {children}
      {hint ? <span className="text-xs text-slate-500">{hint}</span> : null}
    </label>
  );
}

function Choice<T extends string>({
  value,
  options,
  onChange,
  name,
}: {
  value: T | undefined;
  options: { value: T; label: string; hint?: string }[];
  onChange: (v: T) => void;
  name: string;
}) {
  return (
    <div role="radiogroup" aria-label={name} className="flex flex-col gap-1.5">
      {options.map((o) => (
        <label
          key={o.value}
          className={cn(
            'flex cursor-pointer items-start gap-2 rounded-lg border px-3 py-2 text-sm',
            value === o.value ? 'border-gold bg-soft-gold/30' : 'border-border hover:bg-blush',
          )}
        >
          <input
            type="radio"
            name={name}
            className="mt-1 accent-[#D8AF68]"
            checked={value === o.value}
            onChange={() => onChange(o.value)}
          />
          <span>
            <span className="font-semibold text-heading">{o.label}</span>
            {o.hint ? <span className="block text-xs text-slate-500">{o.hint}</span> : null}
          </span>
        </label>
      ))}
    </div>
  );
}

function Check({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (v: boolean) => void;
  children: React.ReactNode;
}) {
  return (
    <label className="flex cursor-pointer items-start gap-2 text-sm">
      <input
        type="checkbox"
        className="mt-1 size-4 accent-[#D8AF68]"
        checked={checked}
        onChange={(e) => onChange(e.target.checked)}
      />
      <span>{children}</span>
    </label>
  );
}

function Scope({
  value,
  onChange,
}: {
  value: Settings | undefined;
  onChange: (v: Settings) => void;
}) {
  const mode = (value?.mode as string) ?? 'all';
  return (
    <div className="flex flex-col gap-2">
      <Field title="Pages">
        <select
          className={input}
          value={mode}
          onChange={(e) => onChange({ mode: e.target.value, range: value?.range })}
        >
          <option value="all">All pages</option>
          <option value="range">Some pages</option>
        </select>
      </Field>
      {mode === 'range' ? (
        <input
          className={input}
          placeholder="e.g. 1-3, 5"
          aria-label="Page range"
          value={(value?.range as string) ?? ''}
          onChange={(e) => onChange({ mode: 'range', range: e.target.value })}
        />
      ) : null}
    </div>
  );
}

const PAGE_DEFAULTS = { pageSize: 'letter', orientation: 'auto', margin: 36, fit: 'contain' };

function PageOptions({ s, set }: { s: Settings; set: (v: Settings) => void }) {
  const page = { ...PAGE_DEFAULTS, ...((s.page as Settings) ?? {}) };
  const up = (k: string, v: unknown) => set({ ...s, page: { ...page, [k]: v } });
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field title="Page size">
        <select
          className={input}
          value={page.pageSize as string}
          onChange={(e) => up('pageSize', e.target.value)}
        >
          <option value="letter">Letter</option>
          <option value="a4">A4</option>
          <option value="fit">Fit to content</option>
        </select>
      </Field>
      <Field title="Orientation">
        <select
          className={input}
          value={page.orientation as string}
          onChange={(e) => up('orientation', e.target.value)}
        >
          <option value="auto">Automatic</option>
          <option value="portrait">Portrait</option>
          <option value="landscape">Landscape</option>
        </select>
      </Field>
    </div>
  );
}

/** Edit PDF: the pen, the placed objects, undo and redo. Objects are placed on the page view. */
function EditSettings({
  s,
  set,
  pen,
  setPen,
  undo,
  redo,
  canUndo,
  canRedo,
  selected,
  setSelected,
}: {
  s: Settings;
  set: (v: Settings) => void;
  pen: Pen | null;
  setPen: (p: Pen | null) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  selected: number | null;
  setSelected: (i: number | null) => void;
}) {
  const objects = (s.objects as EditObject[]) ?? [];
  const file = useRef<HTMLInputElement>(null);
  const sel = selected !== null ? objects[selected] : null;
  const update = (patch: Partial<EditObject>) => {
    if (selected === null) return;
    set({ ...s, objects: objects.map((o, i) => (i === selected ? { ...o, ...patch } : o)) });
  };
  const PENS: { pen: Pen; icon: typeof Type; text: string }[] = [
    { pen: 'text', icon: Type, text: 'Add Text' },
    { pen: 'highlight', icon: Highlighter, text: 'Highlight' },
    { pen: 'ink', icon: PenTool, text: 'Draw' },
    { pen: 'image', icon: ImagePlus, text: 'Insert Image' },
    { pen: 'rect', icon: Square, text: 'Rectangle' },
    { pen: 'ellipse', icon: Circle, text: 'Ellipse' },
    { pen: 'check', icon: CheckSquare, text: 'Checkmark' },
  ];
  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-4 gap-2">
        {PENS.map((p) => (
          <button
            key={p.pen}
            type="button"
            aria-pressed={pen === p.pen}
            onClick={() => {
              if (p.pen === 'image') file.current?.click();
              else setPen(pen === p.pen ? null : p.pen);
            }}
            className={cn(
              'flex flex-col items-center gap-1 rounded-lg border px-1 py-2 text-xs font-medium text-heading',
              pen === p.pen ? 'border-gold bg-soft-gold/30' : 'border-border hover:bg-blush',
            )}
          >
            <p.icon className="size-5" aria-hidden />
            {p.text}
          </button>
        ))}
        <input
          ref={file}
          type="file"
          accept="image/png,image/jpeg"
          className="sr-only"
          aria-label="Choose an image"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (!f) return;
            if (f.size > 2_500_000) {
              alertLater('Choose an image under 2.5 MB.');
              return;
            }
            const r = new FileReader();
            r.onload = () => {
              const b64 = String(r.result).split(',')[1] ?? '';
              set({ ...s, pendingImage: b64 });
              setPen('image');
            };
            r.readAsDataURL(f);
          }}
        />
      </div>
      <p className="text-xs text-slate-500">
        {pen
          ? pen === 'ink'
            ? 'Draw on the page with your mouse or finger.'
            : 'Click or drag on the page to place it.'
          : 'Choose a tool, then click on the page. Existing text in the PDF is not edited; your additions are placed on top.'}
      </p>
      <div className="flex gap-2">
        <Button type="button" size="sm" variant="secondary" onClick={undo} disabled={!canUndo}>
          <Undo2 className="size-4" aria-hidden /> Undo
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={redo} disabled={!canRedo}>
          <Redo2 className="size-4" aria-hidden /> Redo
        </Button>
      </div>
      {sel ? (
        <div className="flex flex-col gap-3 rounded-xl border border-border p-3">
          <p className="text-sm font-semibold text-heading">Selected: {sel.type}</p>
          {sel.type === 'text' ? (
            <>
              <Field title="Text">
                <textarea
                  className={cn(input, 'h-20 py-2')}
                  value={(sel.text as string) ?? ''}
                  onChange={(e) => update({ text: e.target.value })}
                />
              </Field>
              <div className="grid grid-cols-3 gap-2">
                <Field title="Size">
                  <input
                    type="number"
                    min={4}
                    max={144}
                    className={input}
                    value={(sel.size as number) ?? 12}
                    onChange={(e) => update({ size: Number(e.target.value) || 12 })}
                  />
                </Field>
                <Field title="Color">
                  <input
                    type="color"
                    className={cn(input, 'p-1')}
                    value={(sel.color as string) ?? '#0D1B33'}
                    onChange={(e) => update({ color: e.target.value.toUpperCase() })}
                  />
                </Field>
                <Field title="Align">
                  <select
                    className={input}
                    value={(sel.align as string) ?? 'left'}
                    onChange={(e) => update({ align: e.target.value })}
                  >
                    <option value="left">Left</option>
                    <option value="center">Center</option>
                    <option value="right">Right</option>
                  </select>
                </Field>
              </div>
              <div className="flex gap-4">
                <Check checked={Boolean(sel.bold)} onChange={(v) => update({ bold: v })}>
                  Bold
                </Check>
                <Check checked={Boolean(sel.italic)} onChange={(v) => update({ italic: v })}>
                  Italic
                </Check>
              </div>
            </>
          ) : null}
          <Button
            type="button"
            size="sm"
            variant="secondary"
            onClick={() => {
              set({ ...s, objects: objects.filter((_, i) => i !== selected) });
              setSelected(null);
            }}
          >
            <Trash2 className="size-4" aria-hidden /> Delete this item
          </Button>
        </div>
      ) : null}
      <p className="text-xs text-slate-500">
        {objects.length} item{objects.length === 1 ? '' : 's'} added. Nothing is applied or charged
        until you run the tool.
      </p>
    </div>
  );
}

let alertTimer: ReturnType<typeof setTimeout> | null = null;
function alertLater(msg: string) {
  if (alertTimer) clearTimeout(alertTimer);
  alertTimer = setTimeout(
    () => window.dispatchEvent(new CustomEvent('ws-notice', { detail: msg })),
    0,
  );
}

/** Pages list for Reorder Pages: move, rotate, remove. The page view updates as you go. */
function OrganizeSettings({
  s,
  set,
  pageCount,
}: {
  s: Settings;
  set: (v: Settings) => void;
  pageCount: number;
}) {
  const pages: { page: number; rotate?: number }[] =
    (s.pages as { page: number; rotate?: number }[] | undefined) ??
    Array.from({ length: pageCount }, (_, i) => ({ page: i }));
  const save = (next: typeof pages) => set({ ...s, pages: next });
  const move = (i: number, to: number) => {
    if (to < 0 || to >= pages.length) return;
    const next = [...pages];
    const [p] = next.splice(i, 1);
    next.splice(to, 0, p!);
    save(next);
  };
  if (!pageCount)
    return <p className="text-sm text-slate-500">The pages show once the file is ready.</p>;
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs text-slate-500">
        Drag pages in the page list, or use the buttons. Changes show on the left.
      </p>
      <ol className="flex max-h-72 flex-col gap-1 overflow-y-auto pr-1">
        {pages.map((p, i) => (
          <li
            key={`${p.page}-${i}`}
            className="flex items-center gap-2 rounded-lg border border-border px-2 py-1 text-sm"
          >
            <span className="w-16 font-medium text-heading">Page {p.page + 1}</span>
            {p.rotate ? <span className="text-xs text-slate-500">{p.rotate}°</span> : null}
            <span className="ml-auto flex gap-1">
              <IconBtn
                label={`Move page ${p.page + 1} up`}
                onClick={() => move(i, i - 1)}
                disabled={i === 0}
              >
                <ArrowUp className="size-4" />
              </IconBtn>
              <IconBtn
                label={`Move page ${p.page + 1} down`}
                onClick={() => move(i, i + 1)}
                disabled={i === pages.length - 1}
              >
                <ArrowDown className="size-4" />
              </IconBtn>
              <IconBtn
                label={`Rotate page ${p.page + 1}`}
                onClick={() =>
                  save(
                    pages.map((x, j) =>
                      j === i ? { ...x, rotate: ((x.rotate ?? 0) + 90) % 360 } : x,
                    ),
                  )
                }
              >
                <RotateCw className="size-4" />
              </IconBtn>
              <IconBtn
                label={`Remove page ${p.page + 1}`}
                onClick={() => save(pages.filter((_, j) => j !== i))}
                disabled={pages.length === 1}
              >
                <Trash2 className="size-4" />
              </IconBtn>
            </span>
          </li>
        ))}
      </ol>
      <div className="flex gap-2">
        <Button
          type="button"
          size="sm"
          variant="secondary"
          onClick={() => move(pages.length - 1, 0)}
        >
          Last to beginning
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={() => set({ ...s, pages: undefined })}
        >
          Reset order
        </Button>
      </div>
    </div>
  );
}

function IconBtn({
  label: l,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={l}
      title={l}
      onClick={onClick}
      disabled={disabled}
      className="rounded-md p-1 text-heading hover:bg-blush disabled:opacity-30"
    >
      {children}
    </button>
  );
}

export interface SettingsProps {
  step: StepView;
  settings: Settings;
  set: (v: Settings) => void;
  pageCount: number;
  pen: Pen | null;
  setPen: (p: Pen | null) => void;
  undo: () => void;
  redo: () => void;
  canUndo: boolean;
  canRedo: boolean;
  selected: number | null;
  setSelected: (i: number | null) => void;
  /** Merge: add another PDF from the device or Documents. */
  onAddFile: (file: File) => void;
  onAddDocument: () => void;
  onRemoveFile: (fileId: string) => void;
  secrets: Record<string, string>;
  setSecret: (k: string, v: string) => void;
}

/** The controls for the selected tool only (never one generic panel). */
export function ToolSettings(p: SettingsProps) {
  const { step, settings: s, set } = p;
  const upload = useRef<HTMLInputElement>(null);
  switch (step.tool) {
    case 'compress':
      return (
        <Choice
          name="Compression"
          value={s.level as 'low' | 'balanced' | 'high'}
          onChange={(level) => set({ ...s, level })}
          options={[
            { value: 'low', label: 'Low compression', hint: 'Highest quality, smaller savings.' },
            { value: 'balanced', label: 'Balanced', hint: 'Good quality and a smaller file.' },
            {
              value: 'high',
              label: 'High compression',
              hint: 'Smallest file; photos lose detail.',
            },
          ]}
        />
      );
    case 'watermark':
      return (
        <div className="flex flex-col gap-3">
          <Field title="Watermark text">
            <input
              className={input}
              value={(s.text as string) ?? ''}
              placeholder="CONFIDENTIAL"
              onChange={(e) => set({ ...s, kind: 'text', text: e.target.value })}
            />
          </Field>
          <div className="grid grid-cols-3 gap-2">
            <Field title="Size">
              <input
                type="number"
                min={6}
                max={200}
                className={input}
                value={(s.size as number) ?? 48}
                onChange={(e) => set({ ...s, size: Number(e.target.value) || 48 })}
              />
            </Field>
            <Field title="Color">
              <input
                type="color"
                className={cn(input, 'p-1')}
                value={(s.color as string) ?? '#0D1B33'}
                onChange={(e) => set({ ...s, color: e.target.value.toUpperCase() })}
              />
            </Field>
            <Field title="Rotation">
              <input
                type="number"
                min={-180}
                max={180}
                className={input}
                value={(s.rotation as number) ?? -45}
                onChange={(e) => set({ ...s, rotation: Number(e.target.value) })}
              />
            </Field>
          </div>
          <Field title={`Opacity: ${Math.round(((s.opacity as number) ?? 0.25) * 100)}%`}>
            <input
              type="range"
              min={5}
              max={100}
              value={Math.round(((s.opacity as number) ?? 0.25) * 100)}
              onChange={(e) => set({ ...s, opacity: Number(e.target.value) / 100 })}
            />
          </Field>
          <Field title="Position">
            <select
              className={input}
              value={(s.position as string) ?? 'center'}
              onChange={(e) => set({ ...s, position: e.target.value })}
            >
              <option value="center">Center</option>
              <option value="top_left">Top left</option>
              <option value="top_right">Top right</option>
              <option value="bottom_left">Bottom left</option>
              <option value="bottom_right">Bottom right</option>
            </select>
          </Field>
          <Scope value={s.scope as Settings} onChange={(scope) => set({ ...s, scope })} />
        </div>
      );
    case 'page-numbers':
      return (
        <div className="flex flex-col gap-3">
          <Field title="Format">
            <select
              className={input}
              value={(s.format as string) ?? 'page_n_of_total'}
              onChange={(e) => set({ ...s, format: e.target.value })}
            >
              <option value="n">1</option>
              <option value="page_n">Page 1</option>
              <option value="n_of_total">1 of 5</option>
              <option value="page_n_of_total">Page 1 of 5</option>
            </select>
          </Field>
          <Field title="Position">
            <select
              className={input}
              value={(s.position as string) ?? 'bottom_center'}
              onChange={(e) => set({ ...s, position: e.target.value })}
            >
              <option value="bottom_center">Bottom center</option>
              <option value="bottom_right">Bottom right</option>
              <option value="bottom_left">Bottom left</option>
              <option value="top_center">Top center</option>
              <option value="top_right">Top right</option>
              <option value="top_left">Top left</option>
            </select>
          </Field>
          <Scope value={s.scope as Settings} onChange={(scope) => set({ ...s, scope })} />
        </div>
      );
    case 'protect':
      return (
        <div className="flex flex-col gap-3">
          <Field
            title="Open password"
            hint="Asked for when you run this step. It is never saved with your workflow."
          >
            <input
              type="password"
              autoComplete="new-password"
              className={input}
              value={p.secrets.password ?? ''}
              onChange={(e) => p.setSecret('password', e.target.value)}
            />
          </Field>
          <span className={label}>Permissions</span>
          <Check
            checked={s.allowPrint !== false}
            onChange={(v) => set({ ...s, mode: 'protect', allowPrint: v })}
          >
            Allow printing
          </Check>
          <Check
            checked={Boolean(s.allowCopy)}
            onChange={(v) => set({ ...s, mode: 'protect', allowCopy: v })}
          >
            Allow copying text
          </Check>
          <Check
            checked={Boolean(s.allowModify)}
            onChange={(v) => set({ ...s, mode: 'protect', allowModify: v })}
          >
            Allow editing
          </Check>
          <p className="rounded-lg bg-blush p-2 text-xs text-slate-600">
            The file is encrypted with AES-256. Permission settings are honored by most PDF readers
            but are not a substitute for the password. Add this step after tools that need to read
            the content.
          </p>
        </div>
      );
    case 'split':
      return (
        <div className="flex flex-col gap-3">
          <Choice
            name="Split mode"
            value={s.mode as 'ranges' | 'every' | 'every_n' | 'select'}
            onChange={(mode) => set({ ...s, mode })}
            options={[
              { value: 'ranges', label: 'By page range', hint: 'One file per range.' },
              { value: 'every', label: 'Every page', hint: 'One file per page.' },
              { value: 'every_n', label: 'Equal parts', hint: 'A new file every few pages.' },
              {
                value: 'select',
                label: 'Extract pages',
                hint: 'One file with the pages you pick.',
              },
            ]}
          />
          {s.mode === 'ranges' ? (
            <Field title="Ranges" hint="Each range becomes its own file.">
              <input
                className={input}
                placeholder="1-2, 3-5"
                value={(s.ranges as string) ?? ''}
                onChange={(e) => set({ ...s, ranges: e.target.value })}
              />
            </Field>
          ) : null}
          {s.mode === 'every_n' ? (
            <Field title="Pages per file">
              <input
                type="number"
                min={1}
                className={input}
                value={(s.n as number) ?? 2}
                onChange={(e) => set({ ...s, n: Math.max(1, Number(e.target.value) || 1) })}
              />
            </Field>
          ) : null}
          {s.mode === 'select' ? (
            <p className="text-xs text-slate-500">
              Tick pages in the page list on the left. {((s.pages as number[]) ?? []).length}{' '}
              selected.
            </p>
          ) : null}
          <p className="text-xs text-slate-500">
            Splitting is one job, priced once however many files it makes.
          </p>
        </div>
      );
    case 'organize':
      return <OrganizeSettings s={s} set={set} pageCount={p.pageCount} />;
    case 'merge':
      return (
        <div className="flex flex-col gap-3">
          <span className={label}>Files to merge</span>
          <ol className="flex flex-col gap-1 text-sm">
            <li className="rounded-lg border border-gold bg-soft-gold/30 px-2 py-1">
              This document (position {Number(s.mainPosition ?? 0) + 1})
            </li>
            {step.extraFiles.map((f) => (
              <li
                key={f.id}
                className="flex items-center gap-2 rounded-lg border border-border px-2 py-1"
              >
                <span className="truncate">{f.name}</span>
                <span className="ml-auto text-xs text-slate-500">{f.pageCount} pp</span>
                <IconBtn label={`Remove ${f.name}`} onClick={() => p.onRemoveFile(f.id)}>
                  <Trash2 className="size-4" />
                </IconBtn>
              </li>
            ))}
          </ol>
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              size="sm"
              variant="secondary"
              onClick={() => upload.current?.click()}
            >
              <Upload className="size-4" aria-hidden /> Add from device
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={p.onAddDocument}>
              Add from Documents
            </Button>
            <input
              ref={upload}
              type="file"
              accept="application/pdf"
              className="sr-only"
              aria-label="Add a PDF to merge"
              onChange={(e) => {
                const f = e.target.files?.[0];
                e.target.value = '';
                if (f) p.onAddFile(f);
              }}
            />
          </div>
          {step.extraFiles.length ? (
            <Field title="Where this document goes">
              <select
                className={input}
                value={Number(s.mainPosition ?? 0)}
                onChange={(e) => set({ ...s, mainPosition: Number(e.target.value) })}
              >
                {Array.from({ length: step.extraFiles.length + 1 }, (_, i) => (
                  <option key={i} value={i}>
                    {i === 0
                      ? 'First'
                      : i === step.extraFiles.length
                        ? 'Last'
                        : `Position ${i + 1}`}
                  </option>
                ))}
              </select>
            </Field>
          ) : null}
        </div>
      );
    case 'edit':
      return (
        <EditSettings
          s={s}
          set={set}
          pen={p.pen}
          setPen={p.setPen}
          undo={p.undo}
          redo={p.redo}
          canUndo={p.canUndo}
          canRedo={p.canRedo}
          selected={p.selected}
          setSelected={p.setSelected}
        />
      );
    case 'redact': {
      const areas = (s.areas as EditObject[]) ?? [];
      return (
        <div className="flex flex-col gap-3">
          <Button
            type="button"
            size="sm"
            variant={p.pen === 'redact' ? 'primary' : 'secondary'}
            aria-pressed={p.pen === 'redact'}
            onClick={() => p.setPen(p.pen === 'redact' ? null : 'redact')}
          >
            <Square className="size-4" aria-hidden /> Select redaction area
          </Button>
          <p className="text-xs text-slate-500">
            Drag over the page to mark each area. {areas.length} area
            {areas.length === 1 ? '' : 's'} marked.
          </p>
          {areas.length ? (
            <Button
              type="button"
              size="sm"
              variant="ghost"
              onClick={() => set({ ...s, areas: [] })}
            >
              Clear all areas
            </Button>
          ) : null}
          <div className="rounded-lg border border-error/40 bg-error/5 p-3 text-xs text-heading">
            <Check
              checked={s.confirm === true}
              onChange={(v) => set({ ...s, confirm: v || undefined })}
            >
              Redacted information will be permanently removed from the generated output and cannot
              be restored from that output.
            </Check>
          </div>
          <p className="text-xs text-slate-500">
            Marked pages are rebuilt without the hidden text and checked by text extraction. Your
            original stays as uploaded.
          </p>
        </div>
      );
    }
    case 'ocr':
      return (
        <Field title="Document language">
          <select
            className={input}
            value={(s.language as string) ?? 'en-US'}
            onChange={(e) => set({ ...s, language: e.target.value })}
          >
            <option value="en-US">English</option>
            <option value="fr-FR">French</option>
            <option value="es-ES">Spanish</option>
            <option value="de-DE">German</option>
            <option value="pt-BR">Portuguese</option>
          </select>
        </Field>
      );
    case 'convert-from-pdf':
      return (
        <div className="flex flex-col gap-3">
          <Choice
            name="Convert to"
            value={s.format as 'docx'}
            onChange={(format) => set({ ...s, format })}
            options={[
              { value: 'docx', label: 'Word (.docx)' },
              { value: 'xlsx', label: 'Excel (.xlsx)' },
              { value: 'pptx', label: 'PowerPoint (.pptx)' },
              { value: 'png', label: 'Images (PNG)' },
              { value: 'jpeg', label: 'Images (JPG)' },
              { value: 'txt', label: 'Extracted text' },
            ]}
          />
          <p className="text-xs text-slate-500">
            Layout is kept as closely as possible; scanned or complex pages may convert differently.
            The result is a {String(s.format ?? 'docx').toUpperCase()} file, so PDF tools after this
            step need Convert to PDF first.
          </p>
        </div>
      );
    case 'convert-to-pdf':
    case 'create-pdf':
      return <PageOptions s={s} set={set} />;
    case 'send-for-signature':
      return (
        <p className="text-sm text-heading">
          When the steps before it are done, this opens the usual Send for Signature steps with your
          final PDF: recipients, fields, message, review and send. The request is charged there,
          once, only when it is sent.
        </p>
      );
    default:
      return <p className="text-sm text-slate-500">This tool has no settings.</p>;
  }
}

/** Defaults a newly added step starts with (all editable; never a password). */
export function defaultSettings(tool: string): Settings {
  switch (tool) {
    case 'compress':
      return { level: 'balanced' };
    case 'watermark':
      return { kind: 'text', text: 'CONFIDENTIAL', position: 'center', scope: { mode: 'all' } };
    case 'page-numbers':
      return { format: 'page_n_of_total', position: 'bottom_center', scope: { mode: 'all' } };
    case 'protect':
      return { mode: 'protect', allowPrint: true };
    case 'split':
      return { mode: 'every' };
    case 'edit':
      return { objects: [] };
    case 'redact':
      return { areas: [] };
    case 'ocr':
      return { language: 'en-US' };
    case 'convert-from-pdf':
      return { format: 'docx' };
    default:
      return {};
  }
}
