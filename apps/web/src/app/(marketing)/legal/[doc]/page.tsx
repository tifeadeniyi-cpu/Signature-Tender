import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { LEGAL_DOCS, LAST_UPDATED } from '@/lib/legal/content';
import { LegalDocBody } from '@/components/legal-doc';

export function generateStaticParams() {
  return Object.keys(LEGAL_DOCS).map((doc) => ({ doc }));
}

export async function generateMetadata({ params }: { params: Promise<{ doc: string }> }): Promise<Metadata> {
  const d = LEGAL_DOCS[(await params).doc];
  return d ? { title: d.title, description: d.description } : {};
}

export default async function LegalPage({ params }: { params: Promise<{ doc: string }> }) {
  const { doc } = await params;
  const d = LEGAL_DOCS[doc];
  if (!d) notFound();
  return (
    <div className="mx-auto max-w-3xl px-4 py-14 sm:px-6">
      <h1 className="font-display text-4xl">{d.title}</h1>
      <p className="mt-2 text-sm text-slate-text">Last updated: {LAST_UPDATED}</p>
      <div className="mt-8"><LegalDocBody body={d.body} /></div>
    </div>
  );
}
