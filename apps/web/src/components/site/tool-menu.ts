import { findTool } from '@st/core';
import type { ToolMenuGroup } from './site-header';
import type { ToolState } from '@/lib/marketing-v2';

const GROUPS: { title: string; slugs: [string, string?][] }[] = [
  { title: 'Edit & Prepare', slugs: [['edit'], ['fill'], ['watermark'], ['organize']] },
  {
    title: 'Convert',
    slugs: [['create-pdf'], ['convert-to-pdf'], ['convert-from-pdf'], ['page-numbers']],
  },
  { title: 'Organize', slugs: [['merge'], ['split'], ['compress'], ['rotate']] },
  {
    title: 'Protect & Intelligent',
    slugs: [
      ['protect'],
      ['ocr', 'OCR & Scan'],
      ['redact', 'Redaction'],
      ['ai-summarize', 'AI Document Tools'],
    ],
  },
];

/** Document Tools menu from the catalog and the feature registry. Unbuilt tools are marked. */
export function toolMenuGroups(states: Record<string, ToolState>): ToolMenuGroup[] {
  return GROUPS.map((g) => ({
    title: g.title,
    items: g.slugs.map(([slug, label]) => ({
      label: label ?? findTool(slug)?.name ?? slug,
      href: `/app/tools/${slug}`,
      available: states[slug] === 'available',
    })),
  }));
}
