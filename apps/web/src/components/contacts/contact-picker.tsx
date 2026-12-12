'use client';
import { useEffect, useId, useRef, useState } from 'react';
import { BookUser, Mail, Search, UserPlus } from 'lucide-react';
import { cn } from '@/lib/cn';
import { pickContactsAction } from '@/app/app/contacts/_v2/actions';

export interface PickedContact {
  id: string;
  name: string;
  email: string;
  emails: string[];
  organization: string | null;
}

/**
 * "Search contacts or enter an email..." — a lightweight combobox that searches the directory on
 * demand (never loads the whole list). Picking a contact hands it back; typing an address offers
 * to use it without saving, or to add it as a new contact.
 */
export function ContactPicker({
  onPick,
  onUseEmail,
  onAddNew,
  label = 'Find a saved contact',
  placeholder = 'Search contacts or enter an email...',
  disabled,
}: {
  onPick: (c: PickedContact) => void;
  onUseEmail?: (email: string) => void;
  onAddNew?: (seed: string) => void;
  label?: string;
  placeholder?: string;
  disabled?: boolean;
}) {
  const id = useId();
  const [term, setTerm] = useState('');
  const [open, setOpen] = useState(false);
  const [hits, setHits] = useState<{
    term: string;
    rows: (PickedContact & { exact: boolean })[];
  } | null>(null);
  const [active, setActive] = useState(0);
  const wrap = useRef<HTMLDivElement>(null);
  const t = term.trim();
  const isEmail = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(t);

  useEffect(() => {
    if (t.length < 2) return;
    const h = setTimeout(() => {
      void pickContactsAction(t).then((r) => setHits({ term: t, rows: r.ok ? r.data : [] }));
    }, 220);
    return () => clearTimeout(h);
  }, [t]);
  useEffect(() => {
    const close = (e: MouseEvent) => {
      if (!wrap.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const rows = hits && hits.term === t ? hits.rows : [];
  const options: { key: string; run: () => void; node: React.ReactNode }[] = [
    ...rows.map((c) => ({
      key: c.id,
      run: () => onPick(c),
      node: (
        <span className="flex items-center gap-2">
          <BookUser className="size-4 shrink-0 text-gold" aria-hidden />
          <span className="min-w-0">
            <span className="block truncate font-semibold text-heading">
              {c.name}
              {c.exact ? (
                <span className="ml-2 rounded bg-soft-gold px-1.5 text-[10px] font-bold uppercase">
                  Exact match
                </span>
              ) : null}
            </span>
            <span className="block truncate text-xs text-slate-500">
              {c.email}
              {c.organization ? ` · ${c.organization}` : ''} · Saved contact
            </span>
          </span>
        </span>
      ),
    })),
    ...(isEmail && onUseEmail && !rows.some((r) => r.exact)
      ? [
          {
            key: 'use',
            run: () => onUseEmail(t.toLowerCase()),
            node: (
              <span className="flex items-center gap-2">
                <Mail className="size-4" aria-hidden />
                Use {t} without saving
              </span>
            ),
          },
        ]
      : []),
    ...(onAddNew && t
      ? [
          {
            key: 'add',
            run: () => onAddNew(t),
            node: (
              <span className="flex items-center gap-2 font-semibold text-primary">
                <UserPlus className="size-4" aria-hidden />
                Add New Contact
              </span>
            ),
          },
        ]
      : []),
  ];
  const choose = (i: number) => {
    const o = options[i];
    if (!o) return;
    o.run();
    setTerm('');
    setOpen(false);
  };

  return (
    <div ref={wrap} className="relative">
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <Search
        className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-slate-400"
        aria-hidden
      />
      <input
        id={id}
        role="combobox"
        aria-expanded={open && options.length > 0}
        aria-controls={`${id}-list`}
        aria-autocomplete="list"
        aria-activedescendant={
          open && options[active] ? `${id}-${options[active]!.key}` : undefined
        }
        disabled={disabled}
        value={term}
        placeholder={placeholder}
        autoComplete="off"
        onChange={(e) => {
          setTerm(e.target.value);
          setOpen(true);
          setActive(0);
        }}
        onFocus={() => setOpen(true)}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') {
            e.preventDefault();
            setActive((a) => Math.min(a + 1, options.length - 1));
          } else if (e.key === 'ArrowUp') {
            e.preventDefault();
            setActive((a) => Math.max(a - 1, 0));
          } else if (e.key === 'Enter' && open && options.length) {
            e.preventDefault();
            choose(active);
          } else if (e.key === 'Escape') setOpen(false);
        }}
        className="h-10 w-full rounded-lg border border-border bg-white pl-9 pr-3 text-sm focus:outline-none focus:ring-2 focus:ring-gold/60"
      />
      {open && t && options.length ? (
        <ul
          id={`${id}-list`}
          role="listbox"
          className="absolute z-30 mt-1 max-h-72 w-full overflow-auto rounded-xl border border-border bg-white p-1 shadow-lg"
        >
          {options.map((o, i) => (
            <li
              key={o.key}
              id={`${id}-${o.key}`}
              role="option"
              aria-selected={i === active}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => choose(i)}
              onMouseEnter={() => setActive(i)}
              className={cn(
                'cursor-pointer rounded-lg px-3 py-2 text-sm',
                i === active && 'bg-cream',
              )}
            >
              {o.node}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
