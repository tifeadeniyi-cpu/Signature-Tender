'use client';
import { useMemo, useState, useTransition } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Copy, Pencil, Star, Trash2 } from 'lucide-react';
import {
  FONT_BY_ID,
  SIGNATURE_TEMPLATES,
  STUDIO_INKS,
  TEMPLATE_CATEGORIES,
  ELEMENT_TYPES,
  type TemplateCategory,
} from '@st/core/studio/index';
import { Alert } from '@/components/ui/feedback';
import { Button, buttonClass } from '@/components/ui/button';
import { Modal } from '@/components/ui/modal';
import { cn } from '@/lib/cn';
import {
  defaultStyleAction,
  duplicateStyleAction,
  removeStyleAction,
  renameStyleAction,
} from '@/app/app/signature-studio/actions';
import { cssFamily, useLazyFace } from './fonts';

/** Studio tab bar: Create Signature, My Signatures, Signature Templates, Saved Styles. */
export function StudioTabNav({
  active,
}: {
  active: 'create' | 'library' | 'templates' | 'styles';
}) {
  const tabs = [
    ['create', 'Create Signature'],
    ['library', 'My Signatures'],
    ['templates', 'Signature Templates'],
    ['styles', 'Saved Styles'],
  ] as const;
  return (
    <nav aria-label="Signature Studio" className="overflow-x-auto border-b border-border">
      <ul className="flex min-w-max gap-1">
        {tabs.map(([id, label]) => (
          <li key={id}>
            <Link
              href={id === 'create' ? '/app/signature-studio' : `/app/signature-studio?tab=${id}`}
              aria-current={active === id ? 'page' : undefined}
              onClick={(e) => {
                // Unsaved work lives in this browser, but warn before leaving the editor anyway.
                if (
                  active === 'create' &&
                  id !== 'create' &&
                  document.querySelector('[data-unsaved="true"]')
                ) {
                  if (
                    !window.confirm(
                      'Leave the editor? Your design stays in this browser until you save it.',
                    )
                  )
                    e.preventDefault();
                }
              }}
              className={cn(
                'inline-block border-b-2 px-4 py-2.5 text-sm font-semibold',
                active === id
                  ? 'border-gold text-heading'
                  : 'border-transparent text-slate-text hover:text-heading',
              )}
            >
              {label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** Curated starting styles, shown with the customer's own name. Choosing one opens the editor. */
export function TemplateGallery({ name }: { name: string }) {
  const [cat, setCat] = useState<TemplateCategory | 'all'>('all');
  const list = useMemo(
    () => SIGNATURE_TEMPLATES.filter((t) => t.available && (cat === 'all' || t.category === cat)),
    [cat],
  );
  return (
    <div className="flex flex-col gap-4" data-testid="template-gallery">
      <div className="flex flex-wrap gap-1.5" role="group" aria-label="Template categories">
        {(['all', ...TEMPLATE_CATEGORIES.map((c) => c.id)] as const).map((id) => (
          <button
            key={id}
            type="button"
            aria-pressed={cat === id}
            onClick={() => setCat(id)}
            className={cn(
              'rounded-full border px-3 py-1 text-sm',
              cat === id
                ? 'border-gold bg-soft-gold/60 font-semibold text-heading'
                : 'border-border bg-white text-slate-text',
            )}
          >
            {id === 'all' ? 'All' : TEMPLATE_CATEGORIES.find((c) => c.id === id)!.label}
          </button>
        ))}
      </div>
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {list.map((t) => (
          <li key={t.id}>
            <TemplateCard
              id={t.id}
              label={t.name}
              font={t.font}
              ink={t.ink}
              detail={[
                FONT_BY_ID[t.font]?.name,
                t.underline ? ELEMENT_TYPES.find((e) => e.id === t.underline)?.label : null,
                t.flourish ? ELEMENT_TYPES.find((e) => e.id === t.flourish)?.label : null,
              ]
                .filter(Boolean)
                .join(' · ')}
              text={t.initials ? initials(name) : name}
            />
          </li>
        ))}
      </ul>
    </div>
  );
}

function initials(s: string) {
  return (
    s
      .split(/\s+/)
      .map((w) => w.charAt(0).toUpperCase())
      .filter(Boolean)
      .slice(0, 3)
      .join('') || 'JE'
  );
}

function TemplateCard({
  id,
  label,
  font,
  ink,
  detail,
  text,
}: {
  id: string;
  label: string;
  font: string;
  ink: string;
  detail: string;
  text: string;
}) {
  const { ref, loaded } = useLazyFace(font);
  return (
    <Link
      ref={ref}
      href={`/app/signature-studio?template=${id}`}
      className="flex h-36 flex-col justify-between rounded-2xl border border-border bg-white p-3 shadow-card hover:border-gold"
      aria-label={`Use the ${label} template`}
    >
      <span
        className={cn(
          'block truncate py-2 text-center leading-snug transition-opacity',
          loaded ? 'opacity-100' : 'opacity-0',
        )}
        style={{
          fontFamily: cssFamily(font),
          fontSize: `${2 * (FONT_BY_ID[font]?.scale ?? 1)}rem`,
          color: ink,
        }}
        aria-hidden
      >
        {text}
      </span>
      <span>
        <span className="block text-sm font-semibold text-heading">{label}</span>
        <span className="block truncate text-xs text-slate-text">{detail}</span>
      </span>
    </Link>
  );
}

export interface SavedStyleView {
  id: string;
  name: string;
  kind: 'font' | 'color' | 'underline' | 'flourish' | 'preset';
  isDefault: boolean;
  config: {
    font?: string;
    ink?: string;
    elements?: { type: string }[];
  };
}

const KIND_LABEL = {
  font: 'Favorite font',
  color: 'Favorite color',
  underline: 'Favorite underline',
  flourish: 'Saved flourish',
  preset: 'Custom preset',
} as const;

/** Saved Styles: settings to reuse. Not signatures, and not purchases. */
export function SavedStylesList({ styles, name }: { styles: SavedStyleView[]; name: string }) {
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [renaming, setRenaming] = useState<SavedStyleView | null>(null);
  const [pending, start] = useTransition();
  const run = (fn: () => Promise<{ ok: boolean; message?: string }>, done: string) =>
    start(async () => {
      const r = await fn();
      setMessage(
        r.ok ? { ok: true, text: done } : { ok: false, text: r.message ?? 'Something went wrong.' },
      );
    });
  if (!styles.length)
    return (
      <div
        className="flex flex-col items-center gap-3 rounded-2xl border border-dashed border-border bg-white px-6 py-14 text-center"
        data-testid="styles-empty"
      >
        <h2 className="font-display text-xl text-heading">No saved styles yet</h2>
        <p className="max-w-md text-sm text-slate-text">
          In the editor, choose Save style to keep a font, ink colour, underline or whole look for
          later. Saved styles are settings, not signatures.
        </p>
        <Link href="/app/signature-studio" className={buttonClass('primary', 'md')}>
          Create Signature
        </Link>
      </div>
    );
  return (
    <div className="flex flex-col gap-3" data-testid="saved-styles">
      <p className="text-sm text-slate-text">
        Saved styles are settings you can reuse. They are not signatures and are not purchases.
      </p>
      {message ? <Alert tone={message.ok ? 'success' : 'error'}>{message.text}</Alert> : null}
      <ul className="grid gap-3 sm:grid-cols-2 xl:grid-cols-3">
        {styles.map((s) => (
          <li
            key={s.id}
            className="flex flex-col gap-2 rounded-2xl border border-border bg-white p-4 shadow-card"
          >
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="truncate font-semibold text-heading">{s.name}</p>
                <p className="text-xs text-slate-text">{KIND_LABEL[s.kind]}</p>
              </div>
              {s.isDefault ? (
                <span className="rounded-full bg-soft-gold px-2 py-0.5 text-xs font-semibold text-primary">
                  Default
                </span>
              ) : null}
            </div>
            <StylePreview style={s} name={name} />
            <div className="flex flex-wrap gap-1.5">
              <Link
                href={`/app/signature-studio?style=${s.id}`}
                className={buttonClass('primary', 'sm')}
              >
                Apply
              </Link>
              <button
                type="button"
                className={buttonClass('secondary', 'sm')}
                onClick={() => setRenaming(s)}
                aria-label={`Rename ${s.name}`}
              >
                <Pencil className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                className={buttonClass('secondary', 'sm')}
                disabled={pending}
                onClick={() => run(() => duplicateStyleAction(s.id), 'Duplicated.')}
                aria-label={`Duplicate ${s.name}`}
              >
                <Copy className="size-4" aria-hidden />
              </button>
              <button
                type="button"
                className={buttonClass('secondary', 'sm')}
                disabled={pending}
                onClick={() =>
                  run(
                    () => defaultStyleAction(s.isDefault ? null : s.id),
                    s.isDefault ? 'Default cleared.' : 'Set as default.',
                  )
                }
                aria-label={
                  s.isDefault ? `Stop using ${s.name} as default` : `Set ${s.name} as default`
                }
              >
                <Star className={cn('size-4', s.isDefault && 'fill-current')} aria-hidden />
              </button>
              <button
                type="button"
                className={buttonClass('secondary', 'sm')}
                disabled={pending}
                onClick={() => run(() => removeStyleAction(s.id), 'Removed.')}
                aria-label={`Remove ${s.name}`}
              >
                <Trash2 className="size-4" aria-hidden />
              </button>
            </div>
          </li>
        ))}
      </ul>
      <Modal open={!!renaming} onClose={() => setRenaming(null)} title="Rename style" size="sm">
        {renaming ? (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              const v = String(new FormData(e.currentTarget).get('name'));
              const id = renaming.id;
              setRenaming(null);
              run(() => renameStyleAction(id, v), 'Renamed.');
            }}
          >
            <input
              name="name"
              defaultValue={renaming.name}
              maxLength={80}
              aria-label="Style name"
              autoFocus
              className="h-10 rounded-lg border border-border px-3"
            />
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" onClick={() => setRenaming(null)}>
                Cancel
              </Button>
              <Button type="submit">Save</Button>
            </div>
          </form>
        ) : null}
      </Modal>
    </div>
  );
}

function StylePreview({ style, name }: { style: SavedStyleView; name: string }) {
  const font = style.config.font && FONT_BY_ID[style.config.font] ? style.config.font : null;
  const { ref, loaded } = useLazyFace(font ?? 'great-vibes');
  const ink = style.config.ink ?? '#0D1B33';
  return (
    <div ref={ref} className="flex h-16 items-center justify-center rounded-lg bg-ivory/60 px-2">
      {font ? (
        <span
          className={cn('truncate', loaded ? 'opacity-100' : 'opacity-0')}
          style={{
            fontFamily: cssFamily(font),
            fontSize: `${1.6 * FONT_BY_ID[font]!.scale}rem`,
            color: ink,
          }}
        >
          {name}
        </span>
      ) : (
        <span className="flex items-center gap-2 text-xs text-slate-text">
          <span
            className="size-6 rounded-full border border-white shadow ring-1 ring-border"
            style={{ background: ink }}
            aria-hidden
          />
          {STUDIO_INKS.find((i) => i.color.toUpperCase() === ink.toUpperCase())?.label ?? ink}
        </span>
      )}
    </div>
  );
}
