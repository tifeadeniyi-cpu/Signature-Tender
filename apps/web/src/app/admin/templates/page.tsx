import { adminLibrary } from '@st/core';
import { Card, CardHeader } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';
import { saveLibraryCategoryAction, updateLibraryEntryAction } from './actions';

export const metadata = { title: 'Templates' };
const fmt = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' });

export default async function AdminTemplatesPage() {
  const { user } = await requireAdmin('settings.manage', 'templates');
  const lib = await adminLibrary(db(), user.id).catch(() => null);
  if (!lib) return <Alert tone="info">Only platform admins can manage the template library.</Alert>;
  const tops = lib.categories.filter((c) => !c.parentName);
  const totals = lib.entries.reduce(
    (a, e) => ({
      views: a.views + e.usage.views,
      uses: a.uses + e.usage.uses,
      customizes: a.customizes + e.usage.customizes,
      favorites: a.favorites + e.usage.favorites,
    }),
    { views: 0, uses: 0, customizes: 0, favorites: 0 },
  );
  const byCategory = tops
    .map((c) => ({
      name: c.name,
      uses: lib.entries.filter((e) => e.category === c.name).reduce((a, e) => a + e.usage.uses, 0),
    }))
    .sort((a, b) => b.uses - a.uses);
  return (
    <div className="flex flex-col gap-6">
      <div>
        <h1 className="font-display text-3xl text-heading">Templates</h1>
        <p className="text-sm">
          The curated Signature Tender Library. Customer and workspace templates are private and are
          not shown here.
        </p>
      </div>
      <div className="grid gap-4 sm:grid-cols-4">
        {[
          ['Library templates', String(lib.entries.length)],
          ['Template views', String(totals.views)],
          ['Documents created', String(totals.uses)],
          ['Customized copies', String(totals.customizes)],
        ].map(([k, v]) => (
          <Card key={k}>
            <p className="text-xs uppercase tracking-wide text-slate-500">{k}</p>
            <p className="mt-1 font-display text-2xl text-heading">{v}</p>
          </Card>
        ))}
      </div>
      <Card>
        <CardHeader
          title="Popular categories"
          description="Documents created from library templates, by category."
        />
        <ul className="grid gap-2 text-sm sm:grid-cols-3 lg:grid-cols-5">
          {byCategory.map((c) => (
            <li key={c.name} className="rounded-lg bg-ivory p-2">
              <span className="block text-xs text-slate-text">{c.name}</span>
              <span className="font-display text-lg text-heading">{c.uses}</span>
            </li>
          ))}
        </ul>
      </Card>
      <Card>
        <CardHeader
          title="Curated library"
          description="Publish, hide or archive templates, mark quality review and set the jurisdiction note customers see. Content changes ship as a new library version in code."
        />
        <div className="overflow-x-auto" tabIndex={0} role="region" aria-label="Library templates">
          <table className="w-full min-w-[980px] text-left text-sm">
            <thead className="text-xs uppercase text-slate-500">
              <tr>
                <th className="py-2">Template</th>
                <th>Category</th>
                <th>Usage</th>
                <th>Availability · jurisdiction · review</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border">
              {lib.entries.map((e) => (
                <tr key={e.slug}>
                  <td className="py-2 align-top">
                    <span className="font-semibold text-heading">{e.title}</span>
                    <span className="block text-xs text-slate-text">{e.roles.join(', ')}</span>
                  </td>
                  <td className="align-top text-xs">
                    {e.category}
                    {e.subcategory ? ` · ${e.subcategory}` : ''}
                  </td>
                  <td className="align-top text-xs">
                    {e.usage.views} views · {e.usage.uses} used · {e.usage.customizes} customized ·{' '}
                    {e.usage.favorites} favorites
                  </td>
                  <td className="py-2">
                    <form
                      action={updateLibraryEntryAction.bind(null, e.slug)}
                      className="flex flex-wrap items-center gap-2"
                    >
                      <select
                        name="status"
                        defaultValue={e.status}
                        aria-label={`Availability of ${e.title}`}
                        className="h-8 rounded border border-border px-1 text-xs"
                      >
                        <option value="published">Published</option>
                        <option value="draft">Hidden (draft)</option>
                        <option value="archived">Archived</option>
                      </select>
                      <input
                        name="jurisdiction"
                        defaultValue={e.jurisdiction}
                        aria-label={`Jurisdiction note for ${e.title}`}
                        className="h-8 w-72 rounded border border-border px-2 text-xs"
                      />
                      <label className="flex items-center gap-1 text-xs">
                        <input type="checkbox" name="featured" defaultChecked={e.featured} />{' '}
                        Featured
                      </label>
                      <label
                        className="flex items-center gap-1 text-xs"
                        title={
                          e.qualityReviewedAt
                            ? `Reviewed ${fmt.format(e.qualityReviewedAt)}`
                            : undefined
                        }
                      >
                        <input
                          type="checkbox"
                          name="reviewed"
                          defaultChecked={Boolean(e.qualityReviewedAt)}
                        />{' '}
                        Quality reviewed
                      </label>
                      <Button type="submit" size="sm" variant="secondary">
                        Save
                      </Button>
                    </form>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Card>
      <Card>
        <CardHeader
          title="Categories"
          description="Shown in the Templates page. Hidden categories disappear for customers."
        />
        <ul className="mb-4 grid gap-1 text-sm sm:grid-cols-2 lg:grid-cols-3">
          {tops.map((c) => (
            <li key={c.id}>
              <span className="font-semibold text-heading">{c.name}</span>
              {c.status === 'hidden' ? (
                <span className="text-xs text-warning"> (hidden)</span>
              ) : null}
              <span className="block text-xs text-slate-text">
                {lib.categories
                  .filter((s) => s.parentName === c.name)
                  .map((s) => s.name)
                  .join(', ') || 'No subcategories'}
              </span>
            </li>
          ))}
        </ul>
        <form action={saveLibraryCategoryAction} className="flex flex-wrap items-end gap-2 text-sm">
          <label className="flex flex-col gap-1">
            Name
            <input
              name="name"
              required
              maxLength={60}
              className="h-9 rounded border border-border px-2"
            />
          </label>
          <label className="flex flex-col gap-1">
            Parent (for a subcategory)
            <select name="parent" className="h-9 rounded border border-border px-2" defaultValue="">
              <option value="">None (top level)</option>
              {tops.map((c) => (
                <option key={c.id}>{c.name}</option>
              ))}
            </select>
          </label>
          <label className="flex flex-col gap-1">
            Order
            <input
              name="order"
              type="number"
              min={0}
              max={999}
              defaultValue={100}
              className="h-9 w-20 rounded border border-border px-2"
            />
          </label>
          <label className="flex items-center gap-1 pb-2">
            <input type="checkbox" name="hidden" /> Hidden
          </label>
          <Button type="submit" size="sm">
            Save category
          </Button>
        </form>
      </Card>
    </div>
  );
}
