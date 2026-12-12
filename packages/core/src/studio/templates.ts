import type { ElementType, TextParams } from './families';
import { emptyDesign, newElement, type Design, type DesignElement } from './design';

/**
 * Signature Templates: curated starting styles. Each uses one of the listed, licence-checked
 * fonts and the Studio's own underline and flourish elements. Choosing a template keeps the
 * customer's own text; nothing here is a real person's signature.
 */
export type TemplateCategory =
  'executive' | 'elegant' | 'minimal' | 'formal' | 'modern' | 'expressive' | 'classic' | 'initials';

export const TEMPLATE_CATEGORIES: { id: TemplateCategory; label: string }[] = [
  { id: 'executive', label: 'Executive' },
  { id: 'elegant', label: 'Elegant' },
  { id: 'minimal', label: 'Minimal' },
  { id: 'formal', label: 'Formal' },
  { id: 'modern', label: 'Modern' },
  { id: 'expressive', label: 'Expressive' },
  { id: 'classic', label: 'Classic' },
  { id: 'initials', label: 'Initials' },
];

export interface SignatureTemplate {
  id: string;
  name: string;
  category: TemplateCategory;
  font: string;
  /** Character height multiplier (TextParams.height). */
  size: number;
  ink: string;
  /** Underline element, or null. */
  underline: ElementType | null;
  /** Flourish element, or null. */
  flourish: ElementType | null;
  spacing: number;
  slant: number;
  /** For the Initials category: use initials from the customer's text. */
  initials?: boolean;
  available: boolean;
  order: number;
}

const NAVY = '#0D1B33';
const BLACK = '#111111';
const BLUE = '#1D4ED8';
const BURGUNDY = '#7F1D3A';

const t = (
  id: string,
  name: string,
  category: TemplateCategory,
  font: string,
  o: Partial<Omit<SignatureTemplate, 'id' | 'name' | 'category' | 'font'>> = {},
): SignatureTemplate => ({
  id,
  name,
  category,
  font,
  size: 1,
  ink: NAVY,
  underline: null,
  flourish: null,
  spacing: 0,
  slant: 0,
  available: true,
  order: 0,
  ...o,
});

export const SIGNATURE_TEMPLATES: SignatureTemplate[] = [
  t('exec-statesman', 'Statesman', 'executive', 'mrs-saint-delafield', {
    underline: 'u-long-sweep',
    size: 1.05,
  }),
  t('exec-boardroom', 'Boardroom', 'executive', 'herr-von-muellerhoff', {
    underline: 'u-straight',
    ink: BLACK,
  }),
  t('exec-chairman', 'Chairman', 'executive', 'mr-dafoe', { flourish: 'f-closing', slant: 4 }),
  t('elegant-soiree', 'Soirée', 'elegant', 'great-vibes', { underline: 'u-thin-curve' }),
  t('elegant-ribbon', 'Ribbon', 'elegant', 'alex-brush', { flourish: 'f-swoosh', ink: BURGUNDY }),
  t('elegant-gala', 'Gala', 'elegant', 'allura', { underline: 'u-tail', spacing: 0.02 }),
  t('minimal-clean', 'Clean Line', 'minimal', 'sacramento', { size: 0.95 }),
  t('minimal-quiet', 'Quiet', 'minimal', 'whisper', { ink: BLACK }),
  t('minimal-mono', 'Monoline', 'minimal', 'marck-script', { spacing: 0.04 }),
  t('formal-notary', 'Notary', 'formal', 'pinyon-script', { underline: 'u-straight', ink: BLACK }),
  t('formal-counsel', 'Counsel', 'formal', 'monsieur-la-doulaise', { underline: 'u-thin-curve' }),
  t('formal-registry', 'Registry', 'formal', 'corinthia', { size: 1.1, underline: 'u-double' }),
  t('modern-studio', 'Studio', 'modern', 'dancing-script', { ink: BLUE }),
  t('modern-founder', 'Founder', 'modern', 'satisfy', { underline: 'u-rising' }),
  t('modern-weekend', 'Weekend', 'modern', 'caveat', { size: 1.05, ink: BLUE }),
  t('expr-flourish', 'Grand Flourish', 'expressive', 'montecarlo', {
    flourish: 'f-opening',
    underline: 'u-looping',
  }),
  t('expr-sweep', 'Sweep', 'expressive', 'arizonia', { underline: 'u-s-curve', slant: 6 }),
  t('expr-bold', 'Bold Hand', 'expressive', 'pacifico', { underline: 'u-wave', size: 0.95 }),
  t('classic-heritage', 'Heritage', 'classic', 'parisienne', { underline: 'u-straight' }),
  t('classic-ledger', 'Ledger', 'classic', 'italianno', { size: 1.1, ink: BLACK }),
  t('classic-letter', 'Letterhead', 'classic', 'tangerine', {
    underline: 'u-thin-curve',
    size: 1.1,
  }),
  t('ini-monogram', 'Monogram', 'initials', 'great-vibes', {
    initials: true,
    underline: 'u-straight',
  }),
  t('ini-crest', 'Crest', 'initials', 'pinyon-script', { initials: true, flourish: 'f-closing' }),
  t('ini-modern', 'Modern Initials', 'initials', 'yellowtail', { initials: true }),
].map((x, i) => ({ ...x, order: i }));

/** Text parameters a template sets; everything else the customer chose stays as it is. */
export function templateParams(tp: SignatureTemplate): Partial<TextParams> {
  return { height: tp.size, spacing: tp.spacing, slant: tp.slant };
}

function initialsOf(text: string) {
  return text
    .split(/\s+/)
    .map((w) =>
      w
        .replace(/[^\p{L}]/gu, '')
        .charAt(0)
        .toUpperCase(),
    )
    .filter(Boolean)
    .slice(0, 3)
    .join('');
}

/**
 * Loads a template's style into a design. The customer's own text is kept (for an Initials
 * template, their initials are taken from it); underlines and flourishes the template added
 * before are replaced, anything the customer drew stays.
 */
export function applyTemplate(d: Design, tp: SignatureTemplate): Design {
  const keep = d.elements.filter((e) => !e.id.startsWith('tp'));
  const added: DesignElement[] = [];
  if (tp.underline) added.push(newElement(tp.underline, 'tpu0', { x: 600, y: 300, scale: 0.85 }));
  if (tp.flourish) added.push(newElement(tp.flourish, 'tpf0', { x: 860, y: 240, scale: 0.55 }));
  const base = d.text ?? emptyDesign(d.kind).text!;
  const value = tp.initials ? initialsOf(base.value) || base.value : base.value;
  return {
    ...d,
    method: added.length ? 'design' : 'type',
    ink: tp.ink.toUpperCase(),
    text: {
      ...base,
      value,
      font: tp.font,
      family: null,
      params: { ...base.params, ...templateParams(tp) },
    },
    elements: [...keep, ...added].slice(0, 40),
  };
}

/** Applies a Saved Style's settings. Text and drawings stay as they are. */
export function applySavedStyle(
  d: Design,
  c: {
    font?: string;
    ink?: string;
    thickness?: number;
    params?: Partial<Pick<TextParams, 'slant' | 'spacing' | 'height' | 'width' | 'weight'>>;
    elements?: { type: ElementType; curve: number; thickness: number }[];
  },
): Design {
  let out: Design = { ...d };
  if (c.ink) out.ink = c.ink.toUpperCase();
  if (c.thickness) out.thickness = c.thickness;
  if (out.text && (c.font || c.params))
    out.text = {
      ...out.text,
      font: c.font ?? out.text.font,
      family: c.font ? null : out.text.family,
      params: { ...out.text.params, ...(c.params ?? {}) },
    };
  if (c.elements?.length) {
    const keep = out.elements.filter((e) => !e.id.startsWith('ss'));
    const added = c.elements.map((e, i) => ({
      ...newElement(e.type, `ss${i}e`, { x: 600, y: 300, scale: 0.85 }),
      curve: e.curve,
      thickness: e.thickness,
    }));
    out = { ...out, method: 'design', elements: [...keep, ...added].slice(0, 40) };
  }
  return out;
}

/** The settings worth keeping from a design as a Saved Style (no text, no artwork). */
export function styleFromDesign(d: Design) {
  return {
    font: d.text?.font,
    ink: d.ink,
    thickness: d.thickness,
    params: d.text
      ? {
          slant: d.text.params.slant,
          spacing: d.text.params.spacing,
          height: d.text.params.height,
          width: d.text.params.width,
          weight: d.text.params.weight,
        }
      : undefined,
    elements: d.elements
      .filter((e) => e.type !== 'freehand')
      .slice(0, 6)
      .map((e) => ({ type: e.type, curve: e.curve, thickness: e.thickness })),
  };
}
