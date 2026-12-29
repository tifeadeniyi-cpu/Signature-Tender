/** Display names for workspace tools and recorded operations. */
export const TOOL_NAMES: Record<string, string> = {
  merge: 'Merge PDF',
  split: 'Split PDF',
  organize: 'Organize Pages',
  compress: 'Compress PDF',
  create: 'Create PDF',
  to_pdf: 'Convert to PDF',
  from_pdf: 'Convert from PDF',
  ocr: 'Make Searchable (OCR)',
  edit: 'Edit PDF',
  protect: 'Protect PDF',
  watermark: 'Watermark & Page Numbers',
  redact: 'Redact PDF',
  ai: 'AI Tools',
};

const OPERATION_LABELS: Record<string, string> = {
  merge: 'Merged',
  split: 'Split',
  organize: 'Pages organized',
  rotate: 'Pages rotated',
  delete_pages: 'Pages deleted',
  extract_pages: 'Pages extracted',
  compress: 'Compressed',
  create_pdf: 'PDF created',
  pdf_to_image: 'Converted to images',
  pdf_to_text: 'Converted to text',
  pdf_to_docx: 'Converted to Word',
  pdf_to_xlsx: 'Converted to Excel',
  pdf_to_pptx: 'Converted to PowerPoint',
  ocr: 'Made searchable',
  edit: 'Edited',
  protect: 'Protected',
  unlock: 'Unlocked',
  watermark: 'Watermarked',
  page_numbers: 'Page numbers added',
  redact: 'Redacted',
};

export function activityLabel(operation: string) {
  if (OPERATION_LABELS[operation]) return OPERATION_LABELS[operation];
  if (operation.startsWith('ai_')) return `AI: ${operation.slice(3).replace(/_/g, ' ')}`;
  if (/_to_pdf$/.test(operation)) return 'Converted to PDF';
  return operation;
}

/** Workspace URL for a tool or catalog slug. */
export function toolHref(slug: string) {
  return `/app/tools/${slug}`;
}
