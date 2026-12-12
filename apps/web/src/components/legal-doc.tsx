import type { ReactNode } from 'react';

/** Renders the small markdown subset used by lib/legal/content.ts. Text only: no HTML is interpreted. */
export function LegalDocBody({ body }: { body: string }) {
  const blocks = body.trim().split(/\n{2,}/);
  return <div className="legal-doc space-y-4 text-[15px] leading-7 text-dark-text">{blocks.map((b, i) => <Block key={i} text={b} />)}</div>;
}

function inline(text: string): ReactNode[] {
  return text.split(/(\*\*[^*]+\*\*)/g).filter(Boolean).map((part, i) =>
    part.startsWith('**') && part.endsWith('**') ? <strong key={i}>{part.slice(2, -2)}</strong> : <span key={i}>{part}</span>);
}

function Block({ text }: { text: string }) {
  const lines = text.split('\n');
  if (text.startsWith('### ')) return <h2 className="pt-4 font-display text-xl">{inline(text.slice(4))}</h2>;
  if (text.startsWith('## ')) return <h2 className="pt-6 font-display text-2xl">{inline(text.slice(3))}</h2>;
  if (lines.every((l) => l.startsWith('- ')))
    return <ul className="list-disc space-y-1 pl-6">{lines.map((l, i) => <li key={i}>{inline(l.slice(2))}</li>)}</ul>;
  if (lines.every((l) => /^\d+\. /.test(l)))
    return <ol className="list-decimal space-y-2 pl-6">{lines.map((l, i) => <li key={i}>{inline(l.replace(/^\d+\. /, ''))}</li>)}</ol>;
  if (lines.every((l) => l.startsWith('|'))) {
    const rows = lines.filter((l) => !/^\|\s*-/.test(l)).map((l) => l.replace(/^\||\|$/g, '').split('|').map((c) => c.trim()));
    const [head = [], ...body] = rows;
    return (
      <div className="overflow-x-auto rounded-xl border border-border">
        <table className="w-full text-left text-sm">
          <thead className="bg-ivory"><tr>{head.map((h, i) => <th key={i} className="px-3 py-2 font-semibold">{inline(h)}</th>)}</tr></thead>
          <tbody>{body.map((r, i) => <tr key={i} className="border-t border-border align-top">{r.map((c, j) => <td key={j} className="px-3 py-2">{inline(c)}</td>)}</tr>)}</tbody>
        </table>
      </div>
    );
  }
  return <p>{inline(text)}</p>;
}
