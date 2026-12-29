import { z } from 'zod';
import { PDFDocument } from 'pdf-lib';
import { AppError } from '../errors';
import {
  AdobePdfServices,
  OpenAiClient,
  ProviderError,
  providerMode,
  tokenCostMicros,
  type ProviderEnv,
  type ProviderMode,
  type ProviderName,
  type ProviderSettings,
} from '../providers';
import {
  AI_DISCLAIMER,
  aiPrompt,
  aiRunSchema,
  fieldsToText,
  mockAi,
  parseFieldSuggestions,
} from './ai';
import type { AiAction, ToolDef } from './catalog';
import {
  DEFAULT_PAGE_OPTIONS,
  KIND_MIME,
  imagesToPdf,
  officeText,
  pdfToImages,
  pdfToText,
  textToDocx,
  textToPdf,
  textToXlsx,
  type FileKind,
} from './convert';
import {
  addPageNumbers,
  applyEdits,
  applyWatermark,
  editSchema,
  pageNumberSchema,
  watermarkSchema,
} from './overlay';
import { protectPdf, protectSchema } from './protect';
import { redactPdf, redactSchema } from './redact';
import { extractText } from './render';
import { zipFiles } from './zip';

/**
 * Processing for the tools added in the Document Tools expansion (create, convert, OCR, edit,
 * protect, watermark/page numbers, redact, AI). Pure with respect to storage and billing: takes
 * input bytes, returns output files plus provider usage, so the service layer decides charging.
 */

export interface ToolEngineInput {
  name: string;
  kind: FileKind;
  bytes: Uint8Array;
  pageCount: number;
}

export interface EngineFile {
  name: string;
  bytes: Uint8Array;
  contentType: string;
  pageCount: number;
}

export interface ProviderCall {
  provider: ProviderName;
  mode: 'live' | 'mock';
  operation: string;
  status: 'succeeded' | 'failed';
  inputTokens?: number;
  outputTokens?: number;
  costMicros: number;
  durationMs: number;
  errorCode?: string;
}

export interface EngineResult {
  files: EngineFile[];
  /** Safe-to-store run summary (no document content). */
  summary: Record<string, unknown>;
  operation: string;
  /** Output produced by a mock provider (shown as a sample, not charged). */
  mock: boolean;
  calls: ProviderCall[];
  /** For AI tools: the answer text shown on screen (also inside the files). */
  text?: string;
}

export interface EngineContext {
  env: ProviderEnv;
  settings: ProviderSettings;
  /** Called before every live provider call; throws to block (limits, switched off). */
  guard: (provider: ProviderName, operation: string) => Promise<void>;
  fetch?: typeof fetch;
}

const pageOptsSchema = z.object({
  pageSize: z.enum(['fit', 'letter', 'a4']).default('letter'),
  orientation: z.enum(['auto', 'portrait', 'landscape']).default('auto'),
  margin: z.number().min(0).max(144).default(36),
  fit: z.enum(['contain', 'cover', 'actual']).default('contain'),
});

export const engineSchemas = {
  create: z.object({ page: pageOptsSchema.default(DEFAULT_PAGE_OPTIONS) }),
  to_pdf: z.object({ page: pageOptsSchema.default(DEFAULT_PAGE_OPTIONS) }),
  from_pdf: z.object({
    format: z.enum(['docx', 'xlsx', 'pptx', 'png', 'jpeg', 'txt']),
    dpi: z.number().int().min(72).max(300).default(150),
    pages: z.array(z.number().int().min(1)).max(5000).optional(),
  }),
  ocr: z.object({
    language: z
      .string()
      .regex(/^[a-z]{2}-[A-Z]{2}$/)
      .default('en-US'),
  }),
  edit: editSchema,
  protect: protectSchema,
  watermark: z.union([
    watermarkSchema.extend({ op: z.literal('watermark') }),
    pageNumberSchema.extend({ op: z.literal('page_numbers') }),
  ]),
  redact: redactSchema,
  ai: aiRunSchema,
};
export type EngineTool = keyof typeof engineSchemas;
export const ENGINE_TOOLS = Object.keys(engineSchemas) as EngineTool[];

const stem = (n: string) =>
  n
    .replace(/\.[a-z0-9]{2,5}$/i, '')
    .replace(/[\\/:*?"<>|]/g, '_')
    .slice(0, 100) || 'document';

async function pageCountOf(bytes: Uint8Array) {
  return (await PDFDocument.load(bytes, { updateMetadata: false })).getPageCount();
}

/** Which provider a run of this tool needs for these inputs (null = in-house only). */
export function providerFor(
  tool: EngineTool,
  inputs: { kind: FileKind }[],
  params: unknown,
): ProviderName | null {
  if (tool === 'ai') return 'openai';
  if (tool === 'ocr') return 'adobe';
  if (tool === 'create' || tool === 'to_pdf')
    return inputs.some((i) => i.kind !== 'png' && i.kind !== 'jpeg' && i.kind !== 'pdf')
      ? 'adobe'
      : null;
  if (tool === 'from_pdf') {
    const f = (params as { format?: string } | null)?.format;
    return f === 'docx' || f === 'xlsx' || f === 'pptx' ? 'adobe' : null;
  }
  return null;
}

export function providerModeFor(
  ctx: Pick<EngineContext, 'env'>,
  provider: ProviderName | null,
): ProviderMode | null {
  return provider ? providerMode(ctx.env, provider) : null;
}

export async function runEngine(
  tool: EngineTool,
  def: ToolDef,
  inputs: ToolEngineInput[],
  rawParams: unknown,
  ctx: EngineContext,
): Promise<EngineResult> {
  const parsed = engineSchemas[tool].safeParse(rawParams);
  if (!parsed.success)
    throw new AppError('invalid', parsed.error.issues[0]?.message ?? 'Check the settings.');
  const params = parsed.data;
  const calls: ProviderCall[] = [];
  let mock = false;
  const title = stem(inputs[0]?.name ?? def.name);

  /** Runs a provider call (live, guarded and metered) or its mock. */
  const call = async <T>(
    provider: ProviderName,
    operation: string,
    live: () => Promise<{
      value: T;
      inputTokens?: number;
      outputTokens?: number;
      costMicros?: number;
    }>,
    fallback: () => Promise<T>,
  ): Promise<T> => {
    const mode = providerMode(ctx.env, provider);
    const started = Date.now();
    if (mode === 'unavailable')
      throw new AppError('invalid', 'This tool is not available yet. Nothing was charged.');
    if (mode === 'mock') {
      mock = true;
      const value = await fallback();
      calls.push({
        provider,
        mode: 'mock',
        operation,
        status: 'succeeded',
        costMicros: 0,
        durationMs: Date.now() - started,
      });
      return value;
    }
    await ctx.guard(provider, operation);
    try {
      const r = await live();
      calls.push({
        provider,
        mode: 'live',
        operation,
        status: 'succeeded',
        inputTokens: r.inputTokens,
        outputTokens: r.outputTokens,
        costMicros: r.costMicros ?? 0,
        durationMs: Date.now() - started,
      });
      return r.value;
    } catch (err) {
      calls.push({
        provider,
        mode: 'live',
        operation,
        status: 'failed',
        costMicros: 0,
        durationMs: Date.now() - started,
        errorCode: err instanceof ProviderError ? err.code : 'error',
      });
      throw err instanceof AppError
        ? err
        : new AppError(
            'invalid',
            'The processing service could not handle this file. Nothing was charged.',
          );
    }
  };

  const adobe = () => new AdobePdfServices(ctx.env.adobe!, ctx.fetch);
  const adobeCost = () => ctx.settings.adobe.costPerTransactionMicros;
  const mockBanner = 'SAMPLE OUTPUT (development mock, not a real conversion)';

  /** Office file to PDF through Adobe, or a labelled text-only sample. */
  const officeToPdf = (f: ToolEngineInput) =>
    call(
      'adobe',
      'createpdf',
      async () => ({
        value: await adobe().createPdf(f.bytes, KIND_MIME[f.kind]),
        costMicros: adobeCost(),
      }),
      async () =>
        (
          await textToPdf(stem(f.name), (await officeText(f.bytes, f.kind)) || '(No text found.)', {
            banner: mockBanner,
          })
        ).bytes,
    );

  switch (tool) {
    case 'create':
    case 'to_pdf': {
      const p = params as z.infer<(typeof engineSchemas)['create']>;
      if (!inputs.length) throw new AppError('invalid', 'Add a file first.');
      if (tool === 'to_pdf' && inputs.length > 1)
        throw new AppError('invalid', 'Convert one file at a time.');
      // Consecutive images become pages of one PDF; Office files are converted, then all merged.
      const pieces: Uint8Array[] = [];
      let run: ToolEngineInput[] = [];
      const flush = async () => {
        if (!run.length) return;
        pieces.push(
          (
            await imagesToPdf(
              run.map((r) => ({ bytes: r.bytes, kind: r.kind as 'png' | 'jpeg' })),
              p.page,
              { title },
            )
          ).bytes,
        );
        run = [];
      };
      for (const f of inputs) {
        if (f.kind === 'png' || f.kind === 'jpeg') run.push(f);
        else {
          await flush();
          pieces.push(f.kind === 'pdf' ? f.bytes : await officeToPdf(f));
        }
      }
      await flush();
      let bytes = pieces[0]!;
      if (pieces.length > 1) {
        const out = await PDFDocument.create();
        out.setTitle(title);
        for (const pc of pieces) {
          const src = await PDFDocument.load(pc);
          for (const pg of await out.copyPages(src, src.getPageIndices())) out.addPage(pg);
        }
        bytes = await out.save();
      }
      return {
        files: [
          {
            name: `${title}.pdf`,
            bytes,
            contentType: 'application/pdf',
            pageCount: await pageCountOf(bytes),
          },
        ],
        summary: {
          files: inputs.length,
          kinds: [...new Set(inputs.map((i) => i.kind))],
          pageSize: p.page.pageSize,
        },
        operation: tool === 'create' ? 'create_pdf' : `${inputs[0]!.kind}_to_pdf`,
        mock,
        calls,
      };
    }
    case 'from_pdf': {
      const p = params as z.infer<(typeof engineSchemas)['from_pdf']>;
      const f = inputs[0]!;
      if (p.format === 'png' || p.format === 'jpeg') {
        const imgs = await pdfToImages(f.bytes, { format: p.format, dpi: p.dpi, pages: p.pages });
        const ext = p.format === 'png' ? 'png' : 'jpg';
        const files = imgs.map((im) => ({
          name: `${title} (page ${im.page}).${ext}`,
          bytes: im.bytes,
          contentType: KIND_MIME[p.format as 'png' | 'jpeg'],
          pageCount: 1,
        }));
        return {
          files,
          summary: { format: p.format, dpi: p.dpi, images: files.length },
          operation: 'pdf_to_image',
          mock,
          calls,
        };
      }
      if (p.format === 'txt') {
        const t = await pdfToText(f.bytes);
        return {
          files: [
            {
              name: `${title}.txt`,
              bytes: new TextEncoder().encode(t.text),
              contentType: 'text/plain; charset=utf-8',
              pageCount: t.pages,
            },
          ],
          summary: { format: 'txt', pages: t.pages, pagesWithoutText: t.emptyPages },
          operation: 'pdf_to_text',
          mock,
          calls,
        };
      }
      const fmt = p.format;
      const bytes = await call(
        'adobe',
        `exportpdf_${fmt}`,
        async () => ({ value: await adobe().exportPdf(f.bytes, fmt), costMicros: adobeCost() }),
        async () => {
          const t = await extractText(f.bytes);
          const lines = [mockBanner, ...t.pages.flatMap((pg) => pg.text.split('\n'))];
          if (fmt === 'xlsx') return textToXlsx(lines);
          return textToDocx(lines); // pptx mock falls back to a document
        },
      );
      const ext = mock && fmt === 'pptx' ? 'docx' : fmt;
      return {
        files: [
          {
            name: `${title}.${ext}`,
            bytes,
            contentType: KIND_MIME[ext as FileKind],
            pageCount: f.pageCount,
          },
        ],
        summary: { format: fmt },
        operation: `pdf_to_${fmt}`,
        mock,
        calls,
      };
    }
    case 'ocr': {
      const p = params as z.infer<(typeof engineSchemas)['ocr']>;
      const f = inputs[0]!;
      const bytes = await call(
        'adobe',
        'ocr',
        async () => ({ value: await adobe().ocr(f.bytes, p.language), costMicros: adobeCost() }),
        // Mock: returns the file unchanged (no text layer is added). Labelled in the UI.
        async () => f.bytes,
      );
      return {
        files: [
          {
            name: `${title} (searchable).pdf`,
            bytes,
            contentType: 'application/pdf',
            pageCount: await pageCountOf(bytes),
          },
        ],
        summary: { language: p.language },
        operation: 'ocr',
        mock,
        calls,
      };
    }
    case 'edit': {
      const r = await applyEdits(inputs[0]!.bytes, params as z.input<typeof editSchema>);
      return {
        files: [
          {
            name: `${title} (edited).pdf`,
            bytes: r.bytes,
            contentType: 'application/pdf',
            pageCount: r.pageCount,
          },
        ],
        summary: { objects: r.objects },
        operation: 'edit',
        mock,
        calls,
      };
    }
    case 'protect': {
      const p = params as z.infer<typeof protectSchema>;
      const r = await protectPdf(inputs[0]!.bytes, p);
      return {
        files: [
          {
            name: `${title} (${p.mode === 'protect' ? 'protected' : 'unlocked'}).pdf`,
            bytes: r.bytes,
            contentType: 'application/pdf',
            pageCount: r.pageCount,
          },
        ],
        // Never store passwords; only which permissions were chosen.
        summary:
          p.mode === 'protect'
            ? {
                mode: 'protect',
                print: p.allowPrint,
                copy: p.allowCopy,
                modify: p.allowModify,
                annotate: p.allowAnnotate,
              }
            : { mode: 'unlock' },
        operation: p.mode === 'protect' ? 'protect' : 'unlock',
        mock,
        calls,
      };
    }
    case 'watermark': {
      const p = params as z.infer<(typeof engineSchemas)['watermark']>;
      const f = inputs[0]!;
      if (p.op === 'page_numbers') {
        const r = await addPageNumbers(f.bytes, p);
        return {
          files: [
            {
              name: `${title} (numbered).pdf`,
              bytes: r.bytes,
              contentType: 'application/pdf',
              pageCount: r.pageCount,
            },
          ],
          summary: { position: p.position, format: p.format, pages: r.pagesMarked },
          operation: 'page_numbers',
          mock,
          calls,
        };
      }
      const r = await applyWatermark(f.bytes, p);
      return {
        files: [
          {
            name: `${title} (watermarked).pdf`,
            bytes: r.bytes,
            contentType: 'application/pdf',
            pageCount: r.pageCount,
          },
        ],
        summary: { kind: p.kind, position: p.position, pages: r.pagesMarked, opacity: p.opacity },
        operation: 'watermark',
        mock,
        calls,
      };
    }
    case 'redact': {
      const r = await redactPdf(inputs[0]!.bytes, params as z.input<typeof redactSchema>);
      return {
        files: [
          {
            name: `${title} (redacted).pdf`,
            bytes: r.bytes,
            contentType: 'application/pdf',
            pageCount: r.pageCount,
          },
        ],
        summary: { areas: r.areas, pages: r.redactedPages.length },
        operation: 'redact',
        mock,
        calls,
      };
    }
    case 'ai': {
      const p = params as z.infer<typeof aiRunSchema>;
      const action = def.aiAction as AiAction;
      if (action === 'compare' && inputs.length !== 2)
        throw new AppError('invalid', 'Add exactly two PDFs to compare.');
      if (action !== 'generate' && !inputs.length)
        throw new AppError('invalid', 'Add a PDF first.');
      const texts = await Promise.all(
        inputs.slice(0, 2).map(async (f) => (await pdfToText(f.bytes)).text),
      );
      if (action !== 'generate' && !texts.some((t) => t.replace(/--- Page \d+ ---/g, '').trim()))
        throw new AppError(
          'invalid',
          'No text was found in this PDF. Run Make Searchable (OCR) first.',
        );
      const s = ctx.settings.openai;
      const prompt = aiPrompt(action, { a: texts[0], b: texts[1] }, p, s.maxInputChars);
      const raw = await call(
        'openai',
        `ai_${action}`,
        async () => {
          const model = ctx.env.openai?.model || s.model;
          const r = await new OpenAiClient(ctx.env.openai!.apiKey, model, ctx.fetch).complete(
            prompt.system,
            prompt.user,
            s.maxOutputTokens,
          );
          return {
            value: r.text,
            inputTokens: r.inputTokens,
            outputTokens: r.outputTokens,
            costMicros: tokenCostMicros(r.inputTokens, r.outputTokens, s),
          };
        },
        async () => mockAi(action, { a: texts[0], b: texts[1] }, p),
      );
      const isFields = action === 'fields' || action === 'signature_fields';
      const fields = isFields ? parseFieldSuggestions(raw) : [];
      const text = isFields ? fieldsToText(fields) : raw.trim();
      const heading = def.name;
      const banner = mock ? `${mockBanner}. ${AI_DISCLAIMER}` : AI_DISCLAIMER;
      const body = `${prompt.truncated ? 'Only the first part of a long document was analyzed.\n' : ''}${action === 'chat' ? `# Question\n${p.question}\n# Answer\n` : ''}${text}`;
      const pdf = await textToPdf(`${heading}: ${title}`, body, { banner });
      const files: EngineFile[] = [
        {
          name: `${title} (${heading}).pdf`,
          bytes: pdf.bytes,
          contentType: 'application/pdf',
          pageCount: pdf.pageCount,
        },
      ];
      if (isFields)
        files.push({
          name: `${title} (fields).json`,
          bytes: new TextEncoder().encode(JSON.stringify({ fields }, null, 2)),
          contentType: 'application/json',
          pageCount: 0,
        });
      return {
        files,
        summary: {
          action,
          truncated: prompt.truncated,
          ...(isFields ? { fields: fields.length } : {}),
        },
        operation: `ai_${action}`,
        mock,
        calls,
        text: body,
      };
    }
  }
}

/** All files as one ZIP (for multi-file results such as PDF to images). */
export function zipEngineFiles(files: EngineFile[]) {
  return zipFiles(files.map((f) => ({ name: f.name, bytes: f.bytes })));
}
