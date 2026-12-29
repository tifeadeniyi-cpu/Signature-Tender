import type { ReactNode } from 'react';
import Image from 'next/image';
import Link from 'next/link';
import { X } from 'lucide-react';
import { appV2Enabled } from '@/lib/app-v2';
import { SendTracker } from '@/components/documents/send-tracker';

export default async function PrepareLayout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ id: string }>;
}) {
  if (!(await appV2Enabled())) return <div className="mx-auto max-w-6xl">{children}</div>;
  const { id } = await params;
  // The Send for Signature pop-up: a full-height panel over the app, closed back to the library.
  return (
    <div
      className="fixed inset-0 z-40 overflow-y-auto bg-primary/40 p-2 sm:p-6"
      data-testid="send-popup"
    >
      <section
        aria-label="Send for Signature"
        className="mx-auto flex min-h-full max-w-[1400px] flex-col rounded-2xl bg-white shadow-2xl"
      >
        <header className="flex flex-wrap items-center gap-4 border-b border-border px-6 py-4">
          <Image
            src="/branding/signature-tender/mark/signature-tender-nib-gold.png"
            alt=""
            width={32}
            height={32}
            className="size-8"
          />
          <h1 className="font-display text-xl text-heading">Send for Signature</h1>
          <div className="order-last w-full lg:order-none lg:ml-6 lg:w-auto">
            <SendTracker documentId={id} />
          </div>
          <Link
            href={`/app/documents?doc=${id}`}
            aria-label="Close"
            className="ml-auto rounded-full p-2 text-slate-text hover:bg-cream"
          >
            <X className="size-5" aria-hidden />
          </Link>
        </header>
        <div className="flex-1 px-4 py-6 sm:px-6">{children}</div>
      </section>
    </div>
  );
}
