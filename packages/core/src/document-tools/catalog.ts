/**
 * Document Tools catalog. A tool is shown as usable only when it is built (`built: true`) and its
 * feature flag is on in the current environment. Everything else is listed as coming soon and
 * cannot be opened. Planned credit prices are proposals for staging, not live prices.
 */
export type ToolCategory = 'edit' | 'organize' | 'convert' | 'compress' | 'protect' | 'ocr' | 'ai';

/** Tools with their own processing workspace. */
export const WORKSPACE_TOOLS = ['merge', 'split', 'organize', 'compress'] as const;
export type WorkspaceTool = (typeof WORKSPACE_TOOLS)[number];

export interface ToolDef {
  slug: string;
  name: string;
  description: string;
  category: ToolCategory;
  /** Feature flag that must be on, in addition to `document_tools_enabled`. */
  flag: string;
  /** Processing is implemented and tested. */
  built: boolean;
  /** Workspace that runs it, and the mode it opens in. */
  workspace?: WorkspaceTool;
  mode?: 'reorder' | 'rotate' | 'delete' | 'extract';
  /** Link to an existing page instead of a workspace (Send for Signature). */
  href?: string;
  /** Proposed Document Credits once credits are switched on. Null = variable. */
  plannedCredits: number | null;
  featured?: boolean;
  keywords: string[];
}

export const TOOL_CATEGORIES: { key: ToolCategory; label: string }[] = [
  { key: 'edit', label: 'Edit PDF' },
  { key: 'organize', label: 'Organize PDF' },
  { key: 'convert', label: 'Convert PDF' },
  { key: 'compress', label: 'Compress PDF' },
  { key: 'protect', label: 'Protect PDF' },
  { key: 'ocr', label: 'OCR & Scan' },
  { key: 'ai', label: 'AI Tools' },
];

export const TOOLS: ToolDef[] = [
  {
    slug: 'merge',
    name: 'Merge PDF',
    description: 'Combine several PDFs into one file in the order you choose.',
    category: 'organize',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'merge',
    plannedCredits: 3,
    featured: true,
    keywords: ['combine', 'join', 'append'],
  },
  {
    slug: 'split',
    name: 'Split PDF',
    description: 'Split by page ranges or into single pages.',
    category: 'organize',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'split',
    plannedCredits: 3,
    featured: true,
    keywords: ['separate', 'ranges', 'divide'],
  },
  {
    slug: 'organize',
    name: 'Organize Pages',
    description: 'Reorder, rotate, delete and extract pages from page thumbnails.',
    category: 'organize',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'reorder',
    plannedCredits: 3,
    featured: true,
    keywords: ['reorder', 'sort', 'arrange', 'move pages'],
  },
  {
    slug: 'rotate',
    name: 'Rotate Pages',
    description: 'Turn selected pages or the whole document.',
    category: 'organize',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'rotate',
    plannedCredits: 3,
    keywords: ['turn', 'landscape', 'portrait'],
  },
  {
    slug: 'delete-pages',
    name: 'Delete Pages',
    description: 'Remove pages you do not need, with undo before you save.',
    category: 'organize',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'delete',
    plannedCredits: 3,
    keywords: ['remove pages'],
  },
  {
    slug: 'extract-pages',
    name: 'Extract Pages',
    description: 'Make a new PDF from the pages you select.',
    category: 'organize',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'extract',
    plannedCredits: 3,
    keywords: ['select pages', 'pull out'],
  },
  {
    slug: 'compress',
    name: 'Compress PDF',
    description: 'Make a PDF smaller. Results depend on what the file contains.',
    category: 'compress',
    flag: 'pdf_compression_enabled',
    built: true,
    workspace: 'compress',
    plannedCredits: 4,
    featured: true,
    keywords: ['reduce', 'shrink', 'smaller', 'size'],
  },
  {
    slug: 'send-for-signature',
    name: 'Send for Signature',
    description: 'Upload a PDF, add signers and fields, and send it.',
    category: 'edit',
    flag: 'document_tools_enabled',
    built: true,
    href: '/app/documents/new',
    plannedCredits: null,
    featured: true,
    keywords: ['sign', 'esign', 'signature', 'request'],
  },
  {
    slug: 'edit',
    name: 'Edit PDF',
    description: 'Add text, images, shapes and annotations.',
    category: 'edit',
    flag: 'pdf_editor_enabled',
    built: false,
    plannedCredits: 10,
    featured: true,
    keywords: ['text', 'annotate', 'draw', 'highlight'],
  },
  {
    slug: 'fill',
    name: 'Fill PDF Forms',
    description: 'Fill in text fields, checkboxes and dropdowns.',
    category: 'edit',
    flag: 'pdf_editor_enabled',
    built: false,
    plannedCredits: 8,
    featured: true,
    keywords: ['form', 'fields', 'fillable'],
  },
  {
    slug: 'watermark',
    name: 'Add Watermark',
    description: 'Stamp text or an image across your pages.',
    category: 'edit',
    flag: 'pdf_editor_enabled',
    built: false,
    plannedCredits: 10,
    featured: true,
    keywords: ['stamp', 'draft', 'confidential'],
  },
  {
    slug: 'page-numbers',
    name: 'Add Page Numbers',
    description: 'Number your pages in the position you choose.',
    category: 'edit',
    flag: 'pdf_editor_enabled',
    built: false,
    plannedCredits: 10,
    keywords: ['numbering', 'footer'],
  },
  {
    slug: 'word-to-pdf',
    name: 'Word to PDF',
    description: 'Turn .docx files into PDF.',
    category: 'convert',
    flag: 'pdf_conversion_enabled',
    built: false,
    plannedCredits: 5,
    featured: true,
    keywords: ['docx', 'doc', 'office', 'convert'],
  },
  {
    slug: 'images-to-pdf',
    name: 'Images to PDF',
    description: 'Turn JPG and PNG images into a PDF.',
    category: 'convert',
    flag: 'pdf_conversion_enabled',
    built: false,
    plannedCredits: 5,
    keywords: ['jpg', 'png', 'photo', 'scan'],
  },
  {
    slug: 'pdf-to-images',
    name: 'PDF to Images',
    description: 'Save each page as an image.',
    category: 'convert',
    flag: 'pdf_conversion_enabled',
    built: false,
    plannedCredits: 5,
    keywords: ['jpg', 'png', 'export'],
  },
  {
    slug: 'pdf-to-word',
    name: 'PDF to Word',
    description: 'Turn a PDF into an editable Word document.',
    category: 'convert',
    flag: 'pdf_conversion_enabled',
    built: false,
    plannedCredits: null,
    featured: true,
    keywords: ['docx', 'editable', 'convert'],
  },
  {
    slug: 'protect',
    name: 'Protect PDF',
    description: 'Add a password to open the file.',
    category: 'protect',
    flag: 'pdf_editor_enabled',
    built: false,
    plannedCredits: null,
    featured: true,
    keywords: ['password', 'encrypt', 'lock'],
  },
  {
    slug: 'redact',
    name: 'Redact PDF',
    description: 'Permanently remove sensitive text and images.',
    category: 'protect',
    flag: 'pdf_redaction_enabled',
    built: false,
    plannedCredits: null,
    keywords: ['black out', 'remove', 'privacy'],
  },
  {
    slug: 'ocr',
    name: 'OCR PDF',
    description: 'Make scanned PDFs searchable.',
    category: 'ocr',
    flag: 'pdf_ocr_enabled',
    built: false,
    plannedCredits: null,
    featured: true,
    keywords: ['scan', 'searchable', 'text recognition'],
  },
  {
    slug: 'ai-summary',
    name: 'Summarize PDF',
    description: 'AI summary of a document, for your review.',
    category: 'ai',
    flag: 'ai_document_tools_enabled',
    built: false,
    plannedCredits: null,
    keywords: ['ai', 'summary'],
  },
  {
    slug: 'ai-extract',
    name: 'Extract Key Information',
    description: 'AI extraction of dates, parties and amounts, for your review.',
    category: 'ai',
    flag: 'ai_document_tools_enabled',
    built: false,
    plannedCredits: null,
    keywords: ['ai', 'dates', 'deadlines', 'tables'],
  },
];

export const DOCUMENT_TOOL_FLAGS = [
  'document_tools_enabled',
  'pdf_organizer_enabled',
  'pdf_compression_enabled',
  'pdf_editor_enabled',
  'pdf_conversion_enabled',
  'pdf_ocr_enabled',
  'pdf_redaction_enabled',
  'ai_document_tools_enabled',
  'universal_document_credits_enabled',
  'document_tools_checkout_enabled',
] as const;
export type DocumentToolFlag = (typeof DOCUMENT_TOOL_FLAGS)[number];
export type ToolFlags = Record<string, boolean>;

/** Whether a tool can be opened: module on, its own flag on, and built. */
export function toolAvailable(tool: ToolDef, flags: ToolFlags): boolean {
  return Boolean(flags.document_tools_enabled && flags[tool.flag] && tool.built);
}

export function findTool(slug: string): ToolDef | undefined {
  return TOOLS.find((t) => t.slug === slug);
}

/** Flag a workspace needs. */
export function workspaceFlag(tool: WorkspaceTool): string {
  return tool === 'compress' ? 'pdf_compression_enabled' : 'pdf_organizer_enabled';
}

/** Case-insensitive match on name, description and keywords. */
export function searchTools(query: string, tools = TOOLS): ToolDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return tools;
  return tools.filter((t) =>
    [t.name, t.description, ...t.keywords].some((s) => s.toLowerCase().includes(q)),
  );
}
