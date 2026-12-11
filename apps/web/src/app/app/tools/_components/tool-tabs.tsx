import Link from 'next/link';
import { TOOL_CATEGORIES } from '@st/core';
import { cn } from '@/lib/cn';

/** Document Tools subtabs: categories filter the catalog; Recent Activity is its own page. */
export function ToolTabs({ active }: { active: string }) {
  const tabs = [
    { key: 'all', label: 'All Tools', href: '/app/tools' },
    ...TOOL_CATEGORIES.map((c) => ({
      key: c.key,
      label: c.label,
      href: `/app/tools?tab=${c.key}`,
    })),
    { key: 'activity', label: 'Recent Activity', href: '/app/tools/activity' },
  ];
  return (
    <nav aria-label="Document Tools sections" className="-mx-1 overflow-x-auto">
      <ul className="flex min-w-max gap-1 border-b border-border px-1">
        {tabs.map((t) => (
          <li key={t.key}>
            <Link
              href={t.href}
              aria-current={active === t.key ? 'page' : undefined}
              className={cn(
                'inline-block border-b-2 px-3 py-2 text-sm font-medium',
                active === t.key
                  ? 'border-gold text-heading'
                  : 'border-transparent text-slate-600 hover:text-heading',
              )}
            >
              {t.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}
