/**
 * Document Tools registry: the one list that powers the Document Tools page, the All Products
 * launcher, the sidebar submenu, quick actions, service pricing and Founder Admin.
 *
 * A tool is usable only when it is built, its feature flag is on in this environment, and Founder
 * Admin has not switched it off. Everything else is shown honestly as coming soon.
 */
export type ToolCategory = 'create' | 'edit' | 'secure' | 'ai';

/** Processing workspaces (one per kind of processing; several catalog tools may share one). */
export const WORKSPACE_TOOLS = [
  'merge',
  'split',
  'organize',
  'compress',
  'create',
  'to_pdf',
  'from_pdf',
  'ocr',
  'edit',
  'protect',
  'watermark',
  'redact',
  'ai',
] as const;
export type WorkspaceTool = (typeof WORKSPACE_TOOLS)[number];

export type AiAction =
  | 'summarize'
  | 'chat'
  | 'compare'
  | 'extract'
  | 'explain'
  | 'clauses'
  | 'dates'
  | 'obligations'
  | 'generate'
  | 'rewrite'
  | 'grammar'
  | 'translate'
  | 'fields'
  | 'signature_fields';

/** Who does the processing. External providers are metered and can be switched off. */
export type ToolProvider = 'built_in' | 'adobe' | 'openai' | 'mixed';

export interface ToolDef {
  slug: string;
  name: string;
  description: string;
  category: ToolCategory;
  /** Feature flag that must be on, in addition to `document_tools_enabled`. */
  flag: string;
  /** Processing is implemented and tested. */
  built: boolean;
  workspace?: WorkspaceTool;
  mode?: 'reorder' | 'rotate' | 'delete' | 'extract' | 'page_numbers';
  aiAction?: AiAction;
  /** Link to an existing page instead of a workspace (Send for Signature). */
  href?: string;
  provider: ToolProvider;
  /** Lucide icon name and the icon's own color (icons are the only multi-colored element). */
  icon: string;
  iconColor: string;
  /** Accepted inputs, for the upload control and validation. */
  accepts: ('pdf' | 'image' | 'office')[];
  multiple?: boolean;
  /**
   * Staging baseline credits (proposed; Founder Admin's service costs override). The core tools
   * use the founder's workbook at 100 credits = $1.00 (2026-12-12); the published service price
   * version overrides these.
   */
  plannedCredits: number | null;
  beta?: boolean;
  featured?: boolean;
  keywords: string[];
}

export const TOOL_CATEGORIES: { key: ToolCategory; label: string }[] = [
  { key: 'create', label: 'Create & Convert' },
  { key: 'edit', label: 'Edit & Organize' },
  { key: 'secure', label: 'Secure & Optimize' },
  { key: 'ai', label: 'AI Tools' },
];
/** Category tabs on the Document Tools page (AI Tools appear under All Tools). */
export const TOOL_TABS = ['create', 'edit', 'secure'] as const;

const ai = (
  slug: string,
  aiAction: AiAction,
  name: string,
  description: string,
  keywords: string[],
): ToolDef => ({
  slug,
  name,
  description,
  category: 'ai',
  flag: 'ai_document_tools_enabled',
  built: true,
  workspace: 'ai',
  aiAction,
  provider: 'openai',
  icon: 'Sparkles',
  iconColor: '#7C3AED',
  accepts: aiAction === 'generate' ? [] : ['pdf'],
  multiple: aiAction === 'compare',
  plannedCredits: 100,
  beta: true,
  keywords: ['ai', ...keywords],
});

export const TOOLS: ToolDef[] = [
  // Create & Convert
  {
    slug: 'create-pdf',
    name: 'Create PDF',
    description: 'Combine images or Office files into one new PDF, with page and margin options.',
    category: 'create',
    flag: 'pdf_conversion_enabled',
    built: true,
    workspace: 'create',
    provider: 'mixed',
    icon: 'FilePlus2',
    iconColor: '#EA7A2C',
    accepts: ['image', 'office'],
    multiple: true,
    plannedCredits: 100,
    featured: true,
    keywords: ['new', 'images', 'jpg', 'png', 'combine', 'create'],
  },
  {
    slug: 'convert-to-pdf',
    name: 'Convert to PDF',
    description: 'Turn a Word, Excel, PowerPoint or image file into a PDF.',
    category: 'create',
    flag: 'pdf_conversion_enabled',
    built: true,
    workspace: 'to_pdf',
    provider: 'mixed',
    icon: 'FileInput',
    iconColor: '#2563EB',
    accepts: ['office', 'image'],
    plannedCredits: 100,
    featured: true,
    keywords: ['word', 'docx', 'excel', 'xlsx', 'powerpoint', 'pptx', 'jpg', 'png', 'office'],
  },
  {
    slug: 'convert-from-pdf',
    name: 'Convert from PDF',
    description: 'Save a PDF as images, text, Word, Excel or PowerPoint.',
    category: 'create',
    flag: 'pdf_conversion_enabled',
    built: true,
    workspace: 'from_pdf',
    provider: 'mixed',
    icon: 'FileOutput',
    iconColor: '#7C3AED',
    accepts: ['pdf'],
    plannedCredits: 200,
    featured: true,
    keywords: ['pdf to word', 'docx', 'excel', 'images', 'jpg', 'png', 'text', 'export'],
  },
  {
    slug: 'ocr',
    name: 'OCR & Scan',
    description: 'Make a scanned PDF searchable with text recognition.',
    category: 'create',
    flag: 'pdf_ocr_enabled',
    built: true,
    workspace: 'ocr',
    provider: 'adobe',
    icon: 'ScanText',
    iconColor: '#0891B2',
    accepts: ['pdf'],
    plannedCredits: 300,
    beta: true,
    keywords: ['scan', 'searchable', 'text recognition'],
  },
  // Edit & Organize
  {
    slug: 'edit',
    name: 'Edit PDF',
    description:
      'Add text, images, shapes, highlights and drawings. Existing text is not rewritten.',
    category: 'edit',
    flag: 'pdf_editor_enabled',
    built: true,
    workspace: 'edit',
    provider: 'built_in',
    icon: 'PenLine',
    iconColor: '#B8862F',
    accepts: ['pdf'],
    plannedCredits: 200,
    featured: true,
    keywords: ['text', 'annotate', 'draw', 'highlight', 'image', 'shape'],
  },
  {
    slug: 'merge',
    name: 'Merge PDF',
    description: 'Combine several PDFs into one file in the order you choose.',
    category: 'edit',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'merge',
    provider: 'built_in',
    icon: 'Combine',
    iconColor: '#2563EB',
    accepts: ['pdf'],
    multiple: true,
    plannedCredits: 100,
    featured: true,
    keywords: ['combine', 'join', 'append'],
  },
  {
    slug: 'split',
    name: 'Split PDF',
    description: 'Split by page ranges, every page, every N pages, or the pages you select.',
    category: 'edit',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'split',
    provider: 'built_in',
    icon: 'Scissors',
    iconColor: '#8B5CF6',
    accepts: ['pdf'],
    plannedCredits: 100,
    featured: true,
    keywords: ['separate', 'ranges', 'divide', 'extract'],
  },
  {
    slug: 'organize',
    name: 'Reorder Pages',
    description: 'Drag pages into a new order; rotate, remove or extract them too.',
    category: 'edit',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'reorder',
    provider: 'built_in',
    icon: 'ArrowDownUp',
    iconColor: '#16A34A',
    accepts: ['pdf'],
    plannedCredits: 100,
    featured: true,
    keywords: ['reorder', 'sort', 'arrange', 'move pages', 'organize'],
  },
  {
    slug: 'rotate',
    name: 'Rotate Pages',
    description: 'Turn selected pages or the whole document.',
    category: 'edit',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'rotate',
    provider: 'built_in',
    icon: 'RotateCw',
    iconColor: '#16A34A',
    accepts: ['pdf'],
    plannedCredits: 100,
    keywords: ['turn', 'landscape', 'portrait'],
  },
  {
    slug: 'delete-pages',
    name: 'Delete Pages',
    description: 'Remove pages you do not need, with undo before you save.',
    category: 'edit',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'delete',
    provider: 'built_in',
    icon: 'FileMinus2',
    iconColor: '#16A34A',
    accepts: ['pdf'],
    plannedCredits: 100,
    keywords: ['remove pages'],
  },
  {
    slug: 'extract-pages',
    name: 'Extract Pages',
    description: 'Make a new PDF from the pages you select.',
    category: 'edit',
    flag: 'pdf_organizer_enabled',
    built: true,
    workspace: 'organize',
    mode: 'extract',
    provider: 'built_in',
    icon: 'FileStack',
    iconColor: '#16A34A',
    accepts: ['pdf'],
    plannedCredits: 100,
    keywords: ['select pages', 'pull out'],
  },
  {
    slug: 'fill',
    name: 'Fill PDF Forms',
    description: 'Fill in existing form fields.',
    category: 'edit',
    flag: 'pdf_editor_enabled',
    built: false,
    provider: 'built_in',
    icon: 'FormInput',
    iconColor: '#B8862F',
    accepts: ['pdf'],
    plannedCredits: 100,
    keywords: ['form', 'fields', 'fillable'],
  },
  {
    slug: 'send-for-signature',
    name: 'Send for Signature',
    description: 'Upload a PDF, add signers and fields, and send it.',
    category: 'edit',
    flag: 'document_tools_enabled',
    built: true,
    href: '/app/documents/new',
    provider: 'built_in',
    icon: 'Signature',
    iconColor: '#0D1B33',
    accepts: ['pdf'],
    plannedCredits: null,
    keywords: ['sign', 'esign', 'signature', 'request'],
  },
  // Secure & Optimize
  {
    slug: 'compress',
    name: 'Compress PDF',
    description: 'Make a PDF smaller. Results depend on what the file contains.',
    category: 'secure',
    flag: 'pdf_compression_enabled',
    built: true,
    workspace: 'compress',
    provider: 'built_in',
    icon: 'Minimize2',
    iconColor: '#2563EB',
    accepts: ['pdf'],
    plannedCredits: 100,
    featured: true,
    keywords: ['reduce', 'shrink', 'smaller', 'size'],
  },
  {
    slug: 'protect',
    name: 'Protect PDF',
    description:
      'Add a password (AES-256) and permissions, or unlock a file you have the password for.',
    category: 'secure',
    flag: 'pdf_redaction_enabled',
    built: true,
    workspace: 'protect',
    provider: 'built_in',
    icon: 'LockKeyhole',
    iconColor: '#EA7A2C',
    accepts: ['pdf'],
    plannedCredits: 100,
    featured: true,
    keywords: ['password', 'encrypt', 'lock', 'unlock', 'permissions'],
  },
  {
    slug: 'watermark',
    name: 'Add Watermark',
    description: 'Stamp text or an image on all or some pages, with a live preview.',
    category: 'secure',
    flag: 'pdf_editor_enabled',
    built: true,
    workspace: 'watermark',
    provider: 'built_in',
    icon: 'Stamp',
    iconColor: '#0D9488',
    accepts: ['pdf'],
    plannedCredits: 100,
    featured: true,
    keywords: ['stamp', 'draft', 'confidential', 'logo'],
  },
  {
    slug: 'page-numbers',
    name: 'Add Page Numbers',
    description: 'Number your pages in the position and style you choose.',
    category: 'secure',
    flag: 'pdf_editor_enabled',
    built: true,
    workspace: 'watermark',
    mode: 'page_numbers',
    provider: 'built_in',
    icon: 'Hash',
    iconColor: '#0D9488',
    accepts: ['pdf'],
    plannedCredits: 100,
    keywords: ['numbering', 'footer'],
  },
  {
    slug: 'redact',
    name: 'Redact PDF',
    description: 'Permanently remove selected text and areas. The content is removed, not covered.',
    category: 'secure',
    flag: 'pdf_redaction_enabled',
    built: true,
    workspace: 'redact',
    provider: 'built_in',
    icon: 'EyeOff',
    iconColor: '#F25C54',
    accepts: ['pdf'],
    plannedCredits: 100,
    featured: true,
    keywords: ['black out', 'remove', 'privacy', 'confidential'],
  },
  // AI Tools (beta; OpenAI, mock until a key is configured)
  ai('ai-summarize', 'summarize', 'Summarize PDF', 'A plain-language summary for your review.', [
    'summary',
  ]),
  ai('ai-chat', 'chat', 'Chat with PDF', 'Ask questions about a document.', ['ask', 'question']),
  ai('ai-compare', 'compare', 'Compare Documents', 'Differences between two versions.', [
    'diff',
    'versions',
  ]),
  ai('ai-extract', 'extract', 'Extract Key Information', 'Parties, amounts, terms and contacts.', [
    'parties',
    'amounts',
  ]),
  ai('ai-explain', 'explain', 'Explain a Contract', 'What a contract says, in plain language.', [
    'contract',
    'plain english',
  ]),
  ai(
    'ai-clauses',
    'clauses',
    'Identify Clauses',
    'Find key clauses such as termination or liability.',
    ['clause', 'termination'],
  ),
  ai('ai-dates', 'dates', 'Important Dates', 'Deadlines, renewals and notice periods.', [
    'deadlines',
    'renewal',
  ]),
  ai(
    'ai-obligations',
    'obligations',
    'Obligations & Responsibilities',
    'Who must do what, and when.',
    ['duties', 'responsibilities'],
  ),
  ai(
    'ai-generate',
    'generate',
    'Generate a Document',
    'Draft a new document from your instructions.',
    ['draft', 'write'],
  ),
  ai('ai-rewrite', 'rewrite', 'Rewrite Document', 'Rewrite for clarity or a different tone.', [
    'rewrite',
    'tone',
  ]),
  ai('ai-grammar', 'grammar', 'Grammar & Spelling', 'Corrections for grammar and spelling.', [
    'proofread',
    'spelling',
  ]),
  ai(
    'ai-translate',
    'translate',
    'Translate Document',
    'Translate the text into another language.',
    ['translation', 'language'],
  ),
  ai('ai-fields', 'fields', 'Suggest Form Fields', 'Suggested fillable fields for a form.', [
    'form',
    'fields',
  ]),
  ai(
    'ai-signature-fields',
    'signature_fields',
    'Suggest Signature Fields',
    'Where signatures, initials and dates likely belong.',
    ['signature', 'placement'],
  ),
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
  'document_workspace_enabled',
] as const;
export type DocumentToolFlag = (typeof DOCUMENT_TOOL_FLAGS)[number];
export type ToolFlags = Record<string, boolean>;

/** Founder Admin overrides (app_config `document_tools.admin`). */
export interface ToolsAdminSettings {
  /** Tools switched off by an admin. */
  disabled: string[];
  /** One-time ("Pay Once") price per tool in USD cents. Missing = Pay Once not offered. */
  oneTimeCents: Record<string, number>;
  /** Extra credits per started block of pages above the included pages (provider tools). */
  pageSurcharge: { includedPages: number; perBlock: number; blockPages: number };
}
export const DEFAULT_TOOLS_ADMIN: ToolsAdminSettings = {
  disabled: [],
  oneTimeCents: {},
  pageSurcharge: { includedPages: 20, perBlock: 5, blockPages: 20 },
};

/** Whether a tool can be opened: module on, its own flag on, built, and not switched off. */
export function toolAvailable(tool: ToolDef, flags: ToolFlags, disabled: string[] = []): boolean {
  return Boolean(
    flags.document_tools_enabled && flags[tool.flag] && tool.built && !disabled.includes(tool.slug),
  );
}

export function findTool(slug: string): ToolDef | undefined {
  return TOOLS.find((t) => t.slug === slug);
}

/** Flag a workspace needs. */
export function workspaceFlag(tool: WorkspaceTool): string {
  switch (tool) {
    case 'compress':
      return 'pdf_compression_enabled';
    case 'create':
    case 'to_pdf':
    case 'from_pdf':
      return 'pdf_conversion_enabled';
    case 'ocr':
      return 'pdf_ocr_enabled';
    case 'edit':
    case 'watermark':
      return 'pdf_editor_enabled';
    case 'protect':
    case 'redact':
      return 'pdf_redaction_enabled';
    case 'ai':
      return 'ai_document_tools_enabled';
    default:
      return 'pdf_organizer_enabled';
  }
}

/** Case-insensitive match on name, description and keywords. */
export function searchTools(query: string, tools = TOOLS): ToolDef[] {
  const q = query.trim().toLowerCase();
  if (!q) return tools;
  return tools.filter((t) =>
    [t.name, t.description, ...t.keywords].some((s) => s.toLowerCase().includes(q)),
  );
}
