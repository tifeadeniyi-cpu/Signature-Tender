import { CalendarClock, FolderLock, ShieldCheck, Smartphone } from 'lucide-react';

/** Right-hand panel on Upload Document: what Sign for Yourself is and how it works. */
export function SelfSignGuide({ priceNote }: { priceNote: string }) {
  return (
    <aside aria-labelledby="guide-title" className="flex flex-col gap-4">
      <section className="rounded-2xl bg-navy p-5 text-white shadow-card">
        <h2 id="guide-title" className="font-display text-xl">
          Sign for Yourself
        </h2>
        <p className="mt-1 text-sm text-white/85">
          Add your own electronic signature to a document, then download a signed copy with a
          Certificate of Completion. Nobody else is involved.
        </p>
        <p className="mt-2 text-xs text-soft-gold">{priceNote}</p>
      </section>
      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        <h3 className="font-display text-lg text-heading">How It Works</h3>
        <ol className="mt-3 flex flex-col gap-3 text-sm">
          {[
            'Upload your document.',
            'Add your signature and any other details.',
            'Review and sign.',
            'Download or save your signed document.',
          ].map((t, i) => (
            <li key={t} className="flex gap-3">
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-soft-gold text-xs font-bold text-navy">
                {i + 1}
              </span>
              {t}
            </li>
          ))}
        </ol>
      </section>
      <section className="rounded-2xl border border-border bg-white p-5 shadow-card">
        <h3 className="font-display text-lg text-heading">Key Benefits</h3>
        <ul className="mt-3 flex flex-col gap-2 text-sm">
          <li className="flex gap-2">
            <ShieldCheck className="size-4 shrink-0 text-success" aria-hidden /> Secure, private
            document handling
          </li>
          <li className="flex gap-2">
            <CalendarClock className="size-4 shrink-0 text-success" aria-hidden /> Timestamped
            signing activity and audit trail
          </li>
          <li className="flex gap-2">
            <Smartphone className="size-4 shrink-0 text-success" aria-hidden /> Works on computers,
            tablets and phones
          </li>
          <li className="flex gap-2">
            <FolderLock className="size-4 shrink-0 text-success" aria-hidden /> Signed copies stored
            in your Documents
          </li>
        </ul>
        <p className="mt-3 text-xs text-slate-text">
          Whether an electronic signature is enforceable depends on the law that applies and the
          type of document.
        </p>
      </section>
    </aside>
  );
}
