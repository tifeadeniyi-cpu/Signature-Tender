import { z } from 'zod';
import { AppError } from '../errors';
import type { AiAction } from './catalog';

/**
 * AI document tools. The person starts each run explicitly (consent checkbox), only extracted text
 * is sent (capped), never the file, and results are labelled as AI output for review, never as
 * legal advice. Without OPENAI_API_KEY outside production a clearly labelled mock answers instead.
 */

export const AI_LANGUAGES = [
  'English',
  'Spanish',
  'French',
  'Portuguese',
  'German',
  'Italian',
  'Dutch',
  'Arabic',
  'Chinese (Simplified)',
  'Japanese',
  'Korean',
  'Hindi',
  'Yoruba',
  'Igbo',
  'Hausa',
  'Swahili',
] as const;

export const aiRunSchema = z.object({
  consent: z.literal(true, { message: 'Confirm that the text may be sent for AI processing.' }),
  question: z.string().trim().max(1000).optional(),
  instructions: z.string().trim().max(4000).optional(),
  tone: z.enum(['clearer', 'formal', 'friendly', 'concise']).optional(),
  language: z.enum(AI_LANGUAGES).optional(),
  documentType: z.string().trim().max(80).optional(),
});
export type AiRunParams = z.infer<typeof aiRunSchema>;

export const AI_DISCLAIMER =
  'AI-generated for your review. It may be incomplete or wrong and is not legal advice.';

const BASE_SYSTEM =
  'You help people understand and prepare business documents in Signature Tender. Answer only from the document text provided. If the text does not contain the answer, say so. Be concise and use plain language. Use "# " for section headings and "- " for list items. Never give legal advice; suggest consulting a qualified professional for legal questions.';

const TASK: Record<AiAction, string> = {
  summarize:
    'Summarize the document: purpose, parties, key terms, amounts, dates and anything unusual.',
  chat: 'Answer the question about the document.',
  compare:
    'Compare Document A and Document B. List what was added, removed and changed, grouped by section, and flag changes to amounts, dates, obligations or liability.',
  extract:
    'Extract key information as a list: parties, addresses, contacts, amounts and currencies, dates, terms, governing law, and reference numbers.',
  explain:
    'Explain this contract in plain language, section by section, for someone without legal training.',
  clauses:
    'Identify the key clauses (for example termination, renewal, payment, confidentiality, liability, indemnity, governing law, dispute resolution, assignment) and quote the section heading or number for each.',
  dates:
    'List every important date and deadline: effective date, term, renewals, notice periods, payment due dates and expirations, with what happens on each.',
  obligations: 'List each party’s obligations and responsibilities, with deadlines where stated.',
  generate: 'Draft the requested document as clean text with headings. Mark any blanks as [____].',
  rewrite: 'Rewrite the document text as requested, keeping its meaning and structure.',
  grammar:
    'List grammar and spelling corrections as "original → corrected" lines, then a short note.',
  translate: 'Translate the document text faithfully, keeping headings and lists.',
  fields:
    'Suggest fillable form fields. Answer ONLY with JSON: {"fields":[{"page":1,"label":"...","type":"text|date|checkbox|number|email","near":"label text it sits next to"}]}',
  signature_fields:
    'Suggest where signatures, initials and dates belong. Answer ONLY with JSON: {"fields":[{"page":1,"type":"signature|initials|date|name","party":"who signs","near":"text it sits next to"}]}',
};

export function aiPrompt(
  action: AiAction,
  docs: { a?: string; b?: string },
  p: AiRunParams,
  maxChars: number,
): { system: string; user: string; truncated: boolean } {
  let truncated = false;
  const cap = (t = '', n = maxChars) => {
    if (t.length > n) truncated = true;
    return t.slice(0, n);
  };
  const extra: string[] = [];
  if (action === 'chat') {
    if (!p.question) throw new AppError('invalid', 'Type a question.');
    extra.push(`Question: ${p.question}`);
  }
  if (action === 'generate') {
    if (!p.instructions) throw new AppError('invalid', 'Describe the document you need.');
    extra.push(`Document type: ${p.documentType || 'general'}`, `Instructions: ${p.instructions}`);
  }
  if (action === 'rewrite') extra.push(`Make it: ${p.tone ?? 'clearer'}.`);
  if (action === 'translate') {
    if (!p.language) throw new AppError('invalid', 'Choose a language.');
    extra.push(`Translate into: ${p.language}.`);
  }
  if (p.instructions && action !== 'generate') extra.push(`Extra instructions: ${p.instructions}`);
  const body =
    action === 'compare'
      ? `Document A:\n"""\n${cap(docs.a, maxChars / 2)}\n"""\n\nDocument B:\n"""\n${cap(docs.b, maxChars / 2)}\n"""`
      : action === 'generate'
        ? ''
        : `Document:\n"""\n${cap(docs.a)}\n"""`;
  return {
    system: `${BASE_SYSTEM}\n\nTask: ${TASK[action]}`,
    user: [extra.join('\n'), body].filter(Boolean).join('\n\n'),
    truncated,
  };
}

/** Parses JSON field suggestions, tolerating code fences. */
export function parseFieldSuggestions(text: string) {
  const m = text.match(/\{[\s\S]*\}/);
  try {
    const j = JSON.parse(m?.[0] ?? '{}') as { fields?: Record<string, unknown>[] };
    return (j.fields ?? [])
      .filter((f) => f && typeof f === 'object')
      .slice(0, 200)
      .map((f) => ({
        page: Number.isInteger(f.page) ? (f.page as number) : 1,
        type: String(f.type ?? 'text').slice(0, 20),
        label: String(f.label ?? f.party ?? '').slice(0, 120),
        near: String(f.near ?? '').slice(0, 200),
      }));
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------------------------------------
// Mock (development and staging without a key). Simple text heuristics, always labelled.

const DATE_RE =
  /\b(?:\d{1,2}[/-]\d{1,2}[/-]\d{2,4}|\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.? \d{1,2},? \d{4}|\d{1,2} (?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]* \d{4})\b/gi;
const MONEY_RE =
  /(?:[$£€₦]\s?\d[\d,]*(?:\.\d{2})?|\b\d[\d,]*(?:\.\d{2})?\s?(?:USD|GBP|EUR|NGN|CAD)\b)/g;
const EMAIL_RE = /[\w.+-]+@[\w-]+\.[\w.]+/g;
const CLAUSE_WORDS = [
  'termination',
  'renewal',
  'payment',
  'confidential',
  'liability',
  'indemn',
  'governing law',
  'dispute',
  'assignment',
  'warrant',
  'notice',
  'force majeure',
];

const uniq = (a: string[]) => [...new Set(a.map((s) => s.trim()))].filter(Boolean);
const sentences = (t: string) =>
  t
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+/)
    .filter((s) => s.length > 30);

export function mockAi(action: AiAction, docs: { a?: string; b?: string }, p: AiRunParams): string {
  const a = docs.a ?? '';
  const lines = a
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean);
  const list = (xs: string[], empty: string) =>
    xs.length ? xs.map((x) => `- ${x}`).join('\n') : empty;
  switch (action) {
    case 'summarize':
    case 'explain':
      return `# Overview\n${sentences(a).slice(0, 5).join(' ') || 'No readable text was found.'}\n# Amounts\n${list(uniq(a.match(MONEY_RE) ?? []).slice(0, 10), 'None found.')}\n# Dates\n${list(uniq(a.match(DATE_RE) ?? []).slice(0, 10), 'None found.')}`;
    case 'chat': {
      const words = (p.question ?? '')
        .toLowerCase()
        .split(/\W+/)
        .filter((w) => w.length > 3);
      const hits = sentences(a)
        .map((s) => ({ s, n: words.filter((w) => s.toLowerCase().includes(w)).length }))
        .filter((x) => x.n > 0)
        .sort((x, y) => y.n - x.n)
        .slice(0, 3)
        .map((x) => x.s);
      return hits.length
        ? `# Relevant passages\n${list(hits, '')}`
        : 'The document text does not appear to answer that question.';
    }
    case 'compare': {
      const la = new Set(
        (docs.a ?? '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
      );
      const lb = new Set(
        (docs.b ?? '')
          .split('\n')
          .map((l) => l.trim())
          .filter(Boolean),
      );
      const removed = [...la].filter((l) => !lb.has(l)).slice(0, 40);
      const added = [...lb].filter((l) => !la.has(l)).slice(0, 40);
      return `# Only in Document A\n${list(removed, 'Nothing.')}\n# Only in Document B\n${list(added, 'Nothing.')}`;
    }
    case 'extract':
      return `# Amounts\n${list(uniq(a.match(MONEY_RE) ?? []).slice(0, 20), 'None found.')}\n# Dates\n${list(uniq(a.match(DATE_RE) ?? []).slice(0, 20), 'None found.')}\n# Email addresses\n${list(uniq(a.match(EMAIL_RE) ?? []).slice(0, 20), 'None found.')}`;
    case 'dates':
      return `# Dates found\n${list(uniq(a.match(DATE_RE) ?? []).slice(0, 40), 'No dates were found.')}`;
    case 'clauses':
    case 'obligations': {
      const words =
        action === 'clauses'
          ? CLAUSE_WORDS
          : ['shall', 'must', 'agrees to', 'will provide', 'responsible'];
      const found = sentences(a).filter((s) => words.some((w) => s.toLowerCase().includes(w)));
      return `# ${action === 'clauses' ? 'Possible clauses' : 'Possible obligations'}\n${list(found.slice(0, 25), 'None found.')}`;
    }
    case 'generate':
      return `# ${p.documentType || 'Document'}\nThis is a sample draft generated without an AI provider.\n# Instructions received\n${p.instructions ?? ''}\n# Body\n[____]`;
    case 'rewrite':
      return lines.slice(0, 200).join('\n');
    case 'grammar': {
      const fixes = lines
        .filter((l) => /\s{2,}| ,|\bi\b|\bteh\b|\brecieve\b/.test(l))
        .slice(0, 30)
        .map(
          (l) =>
            `${l} → ${l
              .replace(/\s{2,}/g, ' ')
              .replace(/ ,/g, ',')
              .replace(/\bi\b/g, 'I')
              .replace(/\bteh\b/g, 'the')
              .replace(/\brecieve\b/g, 'receive')}`,
        );
      return `# Suggested corrections\n${list(fixes, 'No obvious issues found by the sample checker.')}`;
    }
    case 'translate':
      return `# Sample translation (${p.language ?? ''})\nA real translation needs the AI provider. The original text follows.\n\n${lines.slice(0, 200).join('\n')}`;
    case 'fields': {
      const fields = lines
        .filter((l) => /:\s*_{2,}|:\s*$|\[\s*\]/.test(l))
        .slice(0, 40)
        .map((l) => ({
          page: 1,
          label: l
            .replace(/[:_[\]]+/g, ' ')
            .trim()
            .slice(0, 60),
          type: /date/i.test(l) ? 'date' : /\[\s*\]/.test(l) ? 'checkbox' : 'text',
          near: l.slice(0, 80),
        }));
      return JSON.stringify({ fields });
    }
    case 'signature_fields': {
      const fields = lines
        .filter((l) => /signature|signed|by:|initial|date:/i.test(l))
        .slice(0, 40)
        .map((l) => ({
          page: 1,
          type: /initial/i.test(l) ? 'initials' : /date/i.test(l) ? 'date' : 'signature',
          party: '',
          near: l.slice(0, 80),
        }));
      return JSON.stringify({ fields });
    }
  }
}

/** Renders field suggestions as a readable list. */
export function fieldsToText(fields: ReturnType<typeof parseFieldSuggestions>) {
  if (!fields.length) return 'No fields were suggested.';
  return fields
    .map(
      (f) =>
        `- Page ${f.page}: ${f.type}${f.label ? ` — ${f.label}` : ''}${f.near ? ` (near “${f.near}”)` : ''}`,
    )
    .join('\n');
}
