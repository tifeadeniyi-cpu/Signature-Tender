'use client';
import { useState, type ReactNode } from 'react';
import {
  Camera,
  Download,
  Eraser,
  FileSignature,
  Minus,
  PenLine,
  Plus,
  Redo2,
  Save,
  Type,
  Undo2,
  Upload,
} from 'lucide-react';
import {
  FONT_BY_ID,
  FONT_CATEGORIES,
  STUDIO_FONTS,
  STUDIO_INKS,
  type Design,
  type FontProvider,
  type PublicStudioSettings,
  type Rendered,
} from '@st/core/studio/index';
import { Button } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { cn } from '@/lib/cn';
import { ArtworkSvg, StudioCanvas, type CanvasMode } from './canvas';
import { ChipButton, PanelSection, Slider, Toggle } from './controls';
import { ElementInspector, ElementsPanel } from './element-panels';
import { cssFamily, useLazyFace } from './fonts';
import { DrawPanel, UploadPanel } from './ink-panels';
import type { DesignHistory } from './state';
import { FontLibrary, NameField, Personalize } from './type-panels';

export type CreationMode = 'type' | 'draw' | 'upload' | 'scan';
export type ExportFormat = 'png' | 'svg' | 'pdf' | 'jpeg';

const MODES: { id: CreationMode; label: string; icon: typeof Type }[] = [
  { id: 'type', label: 'Type Signature', icon: Type },
  { id: 'draw', label: 'Draw Signature', icon: PenLine },
  { id: 'upload', label: 'Upload Signature', icon: Upload },
  { id: 'scan', label: 'Scan Signature', icon: Camera },
];

/** The five named inks from the brief, then a custom colour. */
const SWATCHES = ['black', 'navy', 'blue', 'burgundy', 'green']
  .map((id) => STUDIO_INKS.find((i) => i.id === id)!)
  .filter(Boolean);

const FORMAT_LABEL: Record<ExportFormat, string> = {
  png: 'PNG — Transparent',
  svg: 'SVG — Vector',
  pdf: 'PDF — Signature artwork',
  jpeg: 'JPEG — Solid background',
};

export interface WorkspaceProps {
  settings: PublicStudioSettings;
  history: DesignHistory;
  kind: 'signature' | 'initials';
  rendered: Rendered;
  fonts: FontProvider;
  imageHref: (ref: string) => string | undefined;
  mode: CanvasMode;
  setMode: (m: CanvasMode) => void;
  creation: CreationMode;
  setCreation: (m: CreationMode) => void;
  selected: string | null;
  setSelected: (id: string | null) => void;
  anchor: number | null;
  setAnchor: (i: number | null) => void;
  track: (event: string, props?: Record<string, string>) => void;
  upload: (
    file: Blob,
  ) => Promise<{ ok: true; ref: string; w: number; h: number } | { ok: false; message: string }>;
  onUploaded: (ref: string, url: string) => void;
  name: string;
  setName: (v: string) => void;
  exportFormat: ExportFormat;
  setExportFormat: (f: ExportFormat) => void;
  formats: ExportFormat[];
  onSave: () => void;
  onDownload: () => void;
  onUseInSigning: (() => void) | null;
  onSaveStyle: (() => void) | null;
  saveState: 'unsaved' | 'saving' | 'saved' | 'failed';
  busy: boolean;
  price: string;
  content: boolean;
  banner: ReactNode;
  status: ReactNode;
  purchased: boolean;
}

/**
 * Signature Studio editor in the approved three-column layout: creation modes and appearance on
 * the left, the canvas in the middle (widest), styles and live preview on the right, and the
 * name, export and purchase actions below. The design engine, fonts and checkout are shared with
 * the public Studio; only the arrangement differs.
 */
export function StudioWorkspace(p: WorkspaceProps) {
  const { history, rendered } = p;
  const { design } = history;
  const [allFonts, setAllFonts] = useState(false);
  const [zoom, setZoom] = useState(1);
  const [confirmClear, setConfirmClear] = useState(false);
  const selectedEl = design.elements.find((e) => e.id === p.selected) ?? null;
  const typed = p.creation === 'type';
  const drawn = p.creation === 'draw';
  const image = p.creation === 'upload' || p.creation === 'scan';

  const setText = (patch: Partial<NonNullable<Design['text']>['params']>, commit = false) =>
    history.set(
      (d) => (d.text ? { ...d, text: { ...d.text, params: { ...d.text.params, ...patch } } } : d),
      commit,
    );
  const end = () => history.endDrag();

  function clear() {
    history.set((d) => ({
      ...d,
      text: d.text ? { ...d.text, value: '' } : d.text,
      strokes: [],
      upload: null,
      elements: [],
    }));
    p.setSelected(null);
    setConfirmClear(false);
  }

  const smoothOn = drawn
    ? design.smoothing >= 0.5
    : image
      ? design.penSettings.texture === 0
      : true;
  const enhanceOn = typed
    ? Boolean(
        design.text?.params.initForms ||
        design.text?.params.finaForms ||
        (design.text?.params.connect ?? 0) >= 0.4,
      )
    : design.pen === 'natural' && design.penSettings.taper >= 55;

  return (
    <div
      className="flex flex-col gap-4"
      data-testid="studio-workspace"
      data-unsaved={p.content && p.saveState !== 'saved' ? 'true' : 'false'}
    >
      {p.banner}
      <div className="grid gap-4 lg:grid-cols-[17rem_minmax(0,1fr)] 2xl:grid-cols-[18rem_minmax(0,1fr)_20rem]">
        {/* Column A: creation modes and appearance */}
        <aside aria-label="Create and appearance" className="flex min-w-0 flex-col gap-4">
          <section className="rounded-2xl border border-border bg-white p-3 shadow-card">
            <h2 className="sr-only">Creation mode</h2>
            <div role="tablist" aria-label="How to create" className="grid grid-cols-2 gap-2">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  role="tab"
                  aria-selected={p.creation === m.id}
                  onClick={() => p.setCreation(m.id)}
                  className={cn(
                    'flex flex-col items-center gap-1 rounded-xl border px-2 py-3 text-xs font-semibold',
                    p.creation === m.id
                      ? 'border-gold bg-soft-gold/60 text-heading'
                      : 'border-border bg-white text-slate-text hover:border-gold/60',
                  )}
                >
                  <m.icon className="size-5" aria-hidden /> {m.label}
                </button>
              ))}
            </div>
          </section>

          <section className="flex flex-col gap-4 rounded-2xl border border-border bg-white p-4 shadow-card">
            <h2 className="text-sm font-semibold uppercase tracking-wide text-heading">
              Appearance
            </h2>
            {typed ? (
              <>
                <label className="flex flex-col gap-1 text-sm font-medium text-heading">
                  Font style
                  <select
                    value={design.text?.font ?? ''}
                    onChange={(e) => {
                      const id = e.target.value;
                      history.set((d) => ({
                        ...d,
                        text: d.text ? { ...d.text, font: id, family: null } : d.text,
                      }));
                      p.track('font_selected', { font: id });
                    }}
                    className="h-10 rounded-lg border border-border bg-white px-2 text-sm"
                    style={{ fontFamily: design.text ? cssFamily(design.text.font) : undefined }}
                  >
                    {FONT_CATEGORIES.map((c) => (
                      <optgroup key={c.id} label={c.label}>
                        {STUDIO_FONTS.filter(
                          (f) =>
                            f.category === c.id &&
                            f.listed &&
                            !p.settings.disabledFonts.includes(f.id),
                        ).map((f) => (
                          <option key={f.id} value={f.id}>
                            {f.name}
                          </option>
                        ))}
                      </optgroup>
                    ))}
                    {design.text && !FONT_BY_ID[design.text.font]?.listed ? (
                      <option value={design.text.font}>{FONT_BY_ID[design.text.font]?.name}</option>
                    ) : null}
                  </select>
                </label>
                <NameField history={history} fonts={p.fonts} kind={p.kind} onTrack={p.track} />
                <Slider
                  label="Stroke thickness"
                  value={design.text?.params.weight ?? 0}
                  min={0}
                  max={3}
                  step={0.1}
                  format={(v) => `+${v.toFixed(1)} px`}
                  onChange={(v) => setText({ weight: v })}
                  onCommit={end}
                  hint="Adds an outline in the same ink around each letter."
                />
              </>
            ) : null}
            {drawn ? (
              <>
                <DrawPanel history={history} onUseDraw={() => p.setMode('draw')} />
                <Slider
                  label="Stroke thickness"
                  value={design.thickness}
                  min={0.3}
                  max={4}
                  step={0.05}
                  format={(v) => `${(v * 2.5).toFixed(1)} px`}
                  onChange={(v) => history.set((d) => ({ ...d, thickness: v }), false)}
                  onCommit={end}
                />
              </>
            ) : null}
            {image ? (
              <>
                <UploadPanel
                  history={history}
                  upload={p.upload}
                  onUploaded={p.onUploaded}
                  scan={p.creation === 'scan'}
                />
                {design.upload ? (
                  <Slider
                    label="Rotate"
                    value={design.upload.rotate}
                    min={-45}
                    max={45}
                    step={1}
                    format={(v) => `${v}°`}
                    onChange={(v) =>
                      history.set(
                        (d) => (d.upload ? { ...d, upload: { ...d.upload, rotate: v } } : d),
                        false,
                      )
                    }
                    onCommit={end}
                  />
                ) : null}
              </>
            ) : null}

            <div className="flex flex-col gap-2">
              <p className="text-sm font-medium text-heading">Ink color</p>
              <div
                className="flex flex-wrap items-center gap-2"
                role="radiogroup"
                aria-label="Ink color"
              >
                {SWATCHES.map((i) => (
                  <button
                    key={i.id}
                    type="button"
                    role="radio"
                    aria-checked={design.ink.toUpperCase() === i.color.toUpperCase()}
                    aria-label={i.label}
                    title={i.label}
                    onClick={() => history.set((d) => ({ ...d, ink: i.color.toUpperCase() }))}
                    className={cn(
                      'size-9 rounded-full border-2 border-white shadow ring-2',
                      design.ink.toUpperCase() === i.color.toUpperCase()
                        ? 'ring-gold'
                        : 'ring-border',
                    )}
                    style={{ background: i.color }}
                  />
                ))}
              </div>
              {p.settings.customInk ? (
                <div className="flex items-center gap-2">
                  <input
                    type="color"
                    value={design.ink}
                    onChange={(e) =>
                      history.set((d) => ({ ...d, ink: e.target.value.toUpperCase() }), false)
                    }
                    onBlur={end}
                    aria-label="Custom ink color"
                    className="size-9 cursor-pointer rounded-full border border-border bg-white p-0.5"
                  />
                  <input
                    aria-label="Custom ink hex value"
                    defaultValue={design.ink}
                    key={design.ink}
                    maxLength={7}
                    onBlur={(e) => {
                      const v = e.target.value.trim();
                      if (/^#[0-9A-Fa-f]{6}$/.test(v))
                        history.set((d) => ({ ...d, ink: v.toUpperCase() }));
                    }}
                    className="h-9 w-24 rounded-lg border border-border px-2 font-mono text-xs uppercase"
                  />
                </div>
              ) : null}
            </div>

            <Toggle
              label="Smooth edges"
              checked={smoothOn}
              onChange={(v) =>
                drawn
                  ? history.set((d) => ({ ...d, smoothing: v ? 0.6 : 0 }))
                  : image
                    ? history.set((d) => ({
                        ...d,
                        penSettings: { ...d.penSettings, texture: v ? 0 : 35 },
                      }))
                    : undefined
              }
              hint={
                typed
                  ? 'Typed signatures are drawn from vector letter outlines, so edges are always smooth.'
                  : drawn
                    ? 'Smooths the shake out of hand-drawn strokes.'
                    : 'Off adds a dry-ink grain to the edges.'
              }
              disabled={typed}
            />
            <Toggle
              label="Auto-enhance"
              checked={enhanceOn}
              onChange={(v) => {
                if (typed) {
                  const f = design.text ? FONT_BY_ID[design.text.font] : undefined;
                  setText(
                    {
                      initForms: v && !!f?.init,
                      finaForms: v && !!f?.fina,
                      connect: v ? 0.45 : 0.2,
                    },
                    true,
                  );
                } else
                  history.set((d) => ({
                    ...d,
                    pen: v ? 'natural' : 'gel',
                    penSettings: { ...d.penSettings, taper: v ? 60 : 30, pressure: v ? 60 : 40 },
                  }));
              }}
              hint={
                typed
                  ? 'Tightens cursive joins and uses the font’s real starting and ending letters where it has them.'
                  : 'Natural ink: gentle pressure and tapered stroke ends.'
              }
            />
          </section>

          <details className="rounded-2xl border border-border bg-white p-4 shadow-card">
            <summary className="cursor-pointer text-sm font-semibold uppercase tracking-wide text-heading">
              Advanced customization
            </summary>
            <div className="mt-4 flex flex-col gap-4">
              {design.text ? (
                <PanelSection title="Size and position" collapsible>
                  <Slider
                    label="Scale"
                    value={design.text.params.height}
                    min={0.6}
                    max={1.5}
                    step={0.02}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => setText({ height: v })}
                    onCommit={end}
                  />
                  <Slider
                    label="Overall width"
                    value={design.text.params.width}
                    min={0.6}
                    max={1.6}
                    step={0.02}
                    format={(v) => `${Math.round(v * 100)}%`}
                    onChange={(v) => setText({ width: v })}
                    onCommit={end}
                  />
                  <Slider
                    label="Horizontal position"
                    value={design.text.x}
                    min={-300}
                    max={300}
                    step={5}
                    onChange={(v) =>
                      history.set((d) => (d.text ? { ...d, text: { ...d.text, x: v } } : d), false)
                    }
                    onCommit={end}
                  />
                  <Slider
                    label="Vertical position"
                    value={design.text.y}
                    min={-150}
                    max={150}
                    step={5}
                    onChange={(v) =>
                      history.set((d) => (d.text ? { ...d, text: { ...d.text, y: v } } : d), false)
                    }
                    onCommit={end}
                  />
                </PanelSection>
              ) : null}
              {design.strokes.length ? (
                <PanelSection title="Drawing" collapsible>
                  <Slider
                    label="Rotation"
                    value={design.drawing.rotate}
                    min={-30}
                    max={30}
                    step={1}
                    format={(v) => `${v}°`}
                    onChange={(v) =>
                      history.set((d) => ({ ...d, drawing: { ...d.drawing, rotate: v } }), false)
                    }
                    onCommit={end}
                  />
                </PanelSection>
              ) : null}
              <Personalize history={history} fonts={p.fonts} />
              <ElementsPanel
                history={history}
                rendered={rendered}
                disabled={p.settings.disabledElements}
                onSelect={(id) => {
                  p.setSelected(id);
                  p.setMode('select');
                }}
                onDrawFreehand={() => {
                  p.setMode('freehand');
                  p.setSelected(null);
                }}
              />
              {selectedEl ? (
                <ElementInspector history={history} element={selectedEl} onSelect={p.setSelected} />
              ) : null}
            </div>
          </details>
        </aside>

        {/* Column B: canvas (takes the most room) */}
        <section
          aria-label="Signature canvas"
          className="flex min-w-0 flex-col gap-3 rounded-2xl border border-border bg-white p-3 shadow-card sm:p-4 2xl:order-none"
        >
          <div className="flex items-center justify-between text-xs text-slate-text">
            <span className="rounded-full bg-cream px-2.5 py-1 font-semibold text-heading">
              Transparent Background
            </span>
            {p.mode === 'draw' ? <span role="status">Draw your signature in the box.</span> : null}
            {p.mode === 'freehand' ? (
              <span role="status">Draw a line or flourish on or near the signature.</span>
            ) : null}
          </div>
          <div className="overflow-auto rounded-xl">
            <StudioCanvas
              history={history}
              rendered={rendered}
              imageHref={p.imageHref}
              mode={p.mode === 'select' && selectedEl?.anchors?.length ? 'curve' : p.mode}
              selected={p.selected}
              onSelect={(id) => {
                p.setSelected(id);
                p.setAnchor(null);
              }}
              anchorIndex={p.anchor}
              onAnchor={p.setAnchor}
              background="transparent"
              zoom={zoom}
              marker
              onStrokeAdded={() => {
                if (p.creation !== 'draw') p.setMode('select');
                p.track('custom_stroke_added');
              }}
            />
          </div>
          {!p.content ? (
            <p className="text-center text-sm text-slate-text">
              {drawn
                ? 'Draw your signature above with a mouse, finger or stylus.'
                : image
                  ? 'Choose an image of your signature on the left.'
                  : 'Type your name to see it in your chosen style.'}
            </p>
          ) : null}
          <div
            className="flex flex-wrap items-center justify-between gap-2"
            role="toolbar"
            aria-label="Canvas tools"
          >
            <div className="flex items-center gap-1">
              <ToolButton label="Undo" onClick={history.undo} disabled={!history.canUndo}>
                <Undo2 className="size-4" aria-hidden />
              </ToolButton>
              <ToolButton label="Redo" onClick={history.redo} disabled={!history.canRedo}>
                <Redo2 className="size-4" aria-hidden />
              </ToolButton>
              <ToolButton label="Clear" onClick={() => setConfirmClear(true)} disabled={!p.content}>
                <Eraser className="size-4" aria-hidden />
              </ToolButton>
            </div>
            <div className="flex items-center gap-1">
              <ToolButton
                label="Zoom out"
                onClick={() => setZoom((z) => Math.max(0.5, Math.round((z - 0.25) * 100) / 100))}
                disabled={zoom <= 0.5}
              >
                <Minus className="size-4" aria-hidden />
              </ToolButton>
              <button
                type="button"
                onClick={() => setZoom(1)}
                className="min-w-14 rounded-lg px-2 py-1 text-sm tabular-nums text-heading hover:bg-cream"
                aria-label={`Zoom ${Math.round(zoom * 100)} percent. Reset to 100 percent`}
              >
                {Math.round(zoom * 100)}%
              </button>
              <ToolButton
                label="Zoom in"
                onClick={() => setZoom((z) => Math.min(2, Math.round((z + 0.25) * 100) / 100))}
                disabled={zoom >= 2}
              >
                <Plus className="size-4" aria-hidden />
              </ToolButton>
            </div>
          </div>
          {p.status}
        </section>

        {/* Column C: styles and live preview */}
        <aside
          aria-label="Styles and preview"
          className="flex min-w-0 flex-col gap-4 lg:col-span-2 lg:grid lg:grid-cols-2 2xl:col-span-1 2xl:flex"
        >
          <section className="rounded-2xl border border-border bg-white p-4 shadow-card">
            <div className="mb-3 flex items-center justify-between">
              <h2 className="text-sm font-semibold uppercase tracking-wide text-heading">
                Signature Styles
              </h2>
              <button
                type="button"
                onClick={() => setAllFonts(true)}
                className="text-sm font-semibold text-primary hover:underline"
              >
                View All
              </button>
            </div>
            <StyleCards p={p} />
          </section>
          <LivePreview rendered={rendered} imageHref={p.imageHref} />
        </aside>
      </div>

      {/* Bottom bar: name, format and actions */}
      <section
        aria-label="Save and download"
        className="flex flex-col gap-3 rounded-2xl border border-border bg-white p-4 shadow-card lg:flex-row lg:items-end"
      >
        <label className="flex min-w-0 flex-1 flex-col gap-1 text-sm font-medium text-heading">
          Signature Name
          <input
            value={p.name}
            maxLength={60}
            onChange={(e) => p.setName(e.target.value)}
            placeholder="My Signature — Formal"
            className="h-10 rounded-lg border border-border px-3 font-normal"
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium text-heading lg:w-56">
          Export format
          <select
            value={p.exportFormat}
            onChange={(e) => p.setExportFormat(e.target.value as ExportFormat)}
            className="h-10 rounded-lg border border-border bg-white px-2 font-normal"
          >
            {p.formats.map((f) => (
              <option key={f} value={f}>
                {FORMAT_LABEL[f]}
              </option>
            ))}
          </select>
        </label>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="secondary"
            onClick={p.onSave}
            loading={p.saveState === 'saving'}
            disabled={!p.content}
          >
            <Save className="size-4" aria-hidden /> Save to My Signatures
          </Button>
          {p.onSaveStyle ? (
            <Button type="button" variant="ghost" onClick={p.onSaveStyle} disabled={!p.content}>
              Save style
            </Button>
          ) : null}
          <Button
            type="button"
            variant="gold"
            onClick={p.onDownload}
            loading={p.busy}
            disabled={!p.content || !p.settings.purchasesEnabled}
          >
            <Download className="size-4" aria-hidden />{' '}
            {p.purchased ? 'Download Signature' : `Download Signature — ${p.price}`}
          </Button>
          {p.onUseInSigning ? (
            <Button type="button" variant="secondary" onClick={p.onUseInSigning}>
              <FileSignature className="size-4" aria-hidden /> Use in Signature Tender
            </Button>
          ) : null}
        </div>
      </section>
      <p className="-mt-2 text-xs text-slate-text" role="status" aria-live="polite">
        {p.saveState === 'saving'
          ? 'Saving…'
          : p.saveState === 'saved'
            ? 'Saved to My Signatures.'
            : p.saveState === 'failed'
              ? 'Save failed. Your design is still here; try again.'
              : 'Not saved yet. Designing and previewing are free; you pay only to download.'}
      </p>

      <Modal
        open={allFonts}
        onClose={() => setAllFonts(false)}
        title="All signature fonts"
        size="lg"
      >
        <FontLibrary
          history={history}
          disabledFonts={p.settings.disabledFonts}
          featured={p.settings.featuredFonts}
          onTrack={p.track}
        />
      </Modal>
      <Modal
        open={confirmClear}
        onClose={() => setConfirmClear(false)}
        title="Clear the canvas?"
        size="sm"
      >
        <p className="text-sm">
          This removes the text, drawing, image and flourishes. You can undo it.
        </p>
        <div className="mt-4 flex justify-end gap-2">
          <Button type="button" variant="ghost" onClick={() => setConfirmClear(false)}>
            Cancel
          </Button>
          <Button type="button" onClick={clear}>
            Clear
          </Button>
        </div>
      </Modal>
    </div>
  );
}

function ToolButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string;
  onClick: () => void;
  disabled?: boolean;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-label={label}
      title={label}
      className="inline-flex size-9 items-center justify-center rounded-lg text-heading hover:bg-cream disabled:opacity-40"
    >
      {children}
    </button>
  );
}

/** Six suggested styles (featured fonts) in the customer's own words, two by three. */
function StyleCards({ p }: { p: WorkspaceProps }) {
  const { design } = p.history;
  const listed = STUDIO_FONTS.filter((f) => f.listed && !p.settings.disabledFonts.includes(f.id));
  const featured = [
    ...p.settings.featuredFonts.filter((id) => listed.some((f) => f.id === id)),
    ...listed.filter((f) => f.featured).map((f) => f.id),
  ];
  const ids = [...new Set(featured)].slice(0, 6);
  const text = design.text?.value.trim() || 'Your Name';
  return (
    <ul className="grid grid-cols-2 gap-2">
      {ids.map((id) => (
        <li key={id}>
          <StyleCard
            id={id}
            text={text}
            active={design.text?.font === id && p.creation === 'type'}
            onClick={() => {
              if (p.creation !== 'type') p.setCreation('type');
              p.history.set((d) => ({
                ...d,
                method: d.method === 'draw' || d.method === 'upload' ? 'type' : d.method,
                text: d.text ? { ...d.text, font: id, family: null } : d.text,
              }));
              p.track('font_selected', { font: id });
            }}
          />
        </li>
      ))}
    </ul>
  );
}

function StyleCard({
  id,
  text,
  active,
  onClick,
}: {
  id: string;
  text: string;
  active: boolean;
  onClick: () => void;
}) {
  const { ref, loaded } = useLazyFace(id);
  const meta = FONT_BY_ID[id]!;
  return (
    <button
      ref={ref}
      type="button"
      aria-pressed={active}
      aria-label={`${meta.name} style`}
      onClick={onClick}
      className={cn(
        'flex h-20 w-full flex-col justify-between overflow-hidden rounded-xl border bg-white px-2 py-1.5 text-left',
        active
          ? 'border-gold bg-soft-gold/30 ring-2 ring-gold/40'
          : 'border-border hover:border-gold/60',
      )}
    >
      <span
        className={cn(
          'block truncate leading-snug text-primary transition-opacity',
          loaded ? 'opacity-100' : 'opacity-0',
        )}
        style={{ fontFamily: cssFamily(id), fontSize: `${1.45 * meta.scale}rem` }}
        aria-hidden
      >
        {text}
      </span>
      <span className="truncate text-[11px] font-semibold text-slate-text">{meta.name}</span>
    </button>
  );
}

type PreviewMode = 'document' | 'white' | 'dark' | 'email';

/** The current artwork on a fictional document, on white, on dark, and in an email footer. */
export function LivePreview({
  rendered,
  imageHref,
}: {
  rendered: Rendered;
  imageHref: (r: string) => string | undefined;
}) {
  const [mode, setMode] = useState<PreviewMode>('document');
  const art = (cls: string, extra?: string) => (
    <ArtworkSvg
      rendered={rendered}
      imageHref={imageHref}
      className={cn(cls, extra)}
      label="Signature preview"
    />
  );
  return (
    <section
      className="rounded-2xl border border-border bg-white p-4 shadow-card"
      data-testid="live-preview"
    >
      <h2 className="mb-3 text-sm font-semibold uppercase tracking-wide text-heading">
        Live Preview
      </h2>
      <div className="mb-3 flex flex-wrap gap-1" role="tablist" aria-label="Preview mode">
        {(['document', 'white', 'dark', 'email'] as const).map((m) => (
          <ChipButton
            key={m}
            active={mode === m}
            onClick={() => setMode(m)}
            className="min-h-8 px-2.5 py-1 text-xs capitalize"
            role="tab"
            aria-selected={mode === m}
          >
            {m}
          </ChipButton>
        ))}
      </div>
      {mode === 'document' ? (
        <div className="rounded-xl bg-[#f4f1ea] p-3">
          <div className="rounded bg-white p-4 shadow-sm">
            <p className="text-[9px] uppercase tracking-wider text-slate-400">
              Sample agreement (fictional)
            </p>
            <div className="mt-2 space-y-1" aria-hidden>
              {[92, 100, 80].map((w, i) => (
                <div key={i} className="h-1 rounded bg-slate-200" style={{ width: `${w}%` }} />
              ))}
            </div>
            <div className="mt-4 w-40">
              {art('[&>svg]:h-10 [&>svg]:w-auto')}
              <div className="border-t border-slate-500 pt-0.5 text-[9px] text-slate-500">
                Signature — Jordan Ellis (sample)
              </div>
            </div>
          </div>
        </div>
      ) : mode === 'white' ? (
        <div className="flex h-28 items-center justify-center rounded-xl border border-border bg-white p-3">
          {art('[&>svg]:max-h-20 [&>svg]:w-auto')}
        </div>
      ) : mode === 'dark' ? (
        <div className="flex h-28 items-center justify-center rounded-xl bg-primary p-3">
          {art('[&>svg]:max-h-20 [&>svg]:w-auto')}
        </div>
      ) : (
        <div className="rounded-xl border border-border bg-white p-3 text-xs text-slate-text">
          <p>Kind regards,</p>
          <div className="my-1 w-36">{art('[&>svg]:h-9 [&>svg]:w-auto')}</div>
          <p className="font-semibold text-heading">Jordan Ellis</p>
          <p>Example Company · jordan@example.com</p>
        </div>
      )}
      <p className="mt-2 text-[11px] text-slate-text">
        A preview of the artwork only. Placing an image of a signature does not by itself sign a
        document.
      </p>
    </section>
  );
}
