'use client';
import { PageThumb, usePdf } from '@/app/app/tools/_components/pdf-thumbs';

/** A preview of a document's first page, rendered from the authorized file route. */
export function FirstPagePreview({
  src,
  title,
  width = 220,
}: {
  src: string;
  title: string;
  width?: number;
}) {
  const { pdf, error } = usePdf(src);
  if (error) return <p className="text-sm text-error">{error}</p>;
  if (!pdf)
    return (
      <div
        className="animate-pulse rounded-lg bg-slate-100"
        style={{ width, height: width * 1.3 }}
      />
    );
  return <PageThumb pdf={pdf} page={0} width={width} label={`First page of ${title}`} />;
}
