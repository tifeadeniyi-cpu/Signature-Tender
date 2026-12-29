'use client';
import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { ArrowRight } from 'lucide-react';

const NEXT: { slug: string; name: string }[] = [
  { slug: 'compress', name: 'Compress' },
  { slug: 'protect', name: 'Protect' },
  { slug: 'watermark', name: 'Add Watermark' },
  { slug: 'page-numbers', name: 'Page Numbers' },
  { slug: 'edit', name: 'Edit PDF' },
  { slug: 'redact', name: 'Redact' },
  { slug: 'organize', name: 'Reorder Pages' },
  { slug: 'split', name: 'Split' },
  { slug: 'ai-summarize', name: 'Summarize (AI)' },
];

/** Continue with another tool on this result, without uploading it again. */
export function NextTools({
  sessionId,
  current,
  part,
  pdf = true,
}: {
  sessionId: string;
  current: string;
  part?: number;
  pdf?: boolean;
}) {
  const router = useRouter();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  if (!pdf) return null;
  async function go(slug: string) {
    setBusy(slug);
    setError(null);
    try {
      const res = await fetch(`/api/tools/sessions/${sessionId}/continue`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ tool: slug, ...(part !== undefined ? { part } : {}) }),
      });
      const body = (await res.json().catch(() => ({}))) as { id?: string; error?: string };
      if (!res.ok || !body.id) throw new Error(body.error ?? 'Could not open that tool.');
      router.push(`/app/tools/${slug}?session=${body.id}`);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not open that tool.');
      setBusy(null);
    }
  }
  return (
    <div className="border-t border-border pt-4">
      <p className="text-sm font-semibold text-heading">Continue with another tool</p>
      <p className="text-xs text-slate-500">Uses this result. No need to upload again.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {NEXT.filter((t) => t.slug !== current).map((t) => (
          <button
            key={t.slug}
            type="button"
            disabled={Boolean(busy)}
            onClick={() => go(t.slug)}
            className="inline-flex items-center gap-1 rounded-full border border-border bg-white px-3 py-1 text-xs font-semibold text-heading hover:border-gold disabled:opacity-50"
          >
            {busy === t.slug ? 'Opening…' : t.name} <ArrowRight className="size-3" aria-hidden />
          </button>
        ))}
      </div>
      {error ? <p className="mt-2 text-xs text-error">{error}</p> : null}
    </div>
  );
}
