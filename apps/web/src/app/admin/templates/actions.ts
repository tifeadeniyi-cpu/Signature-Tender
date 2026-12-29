'use server';
import { revalidatePath } from 'next/cache';
import { updateLibraryEntry, saveLibraryCategory } from '@st/core';
import { db } from '@/lib/db';
import { requireAdmin } from '@/lib/session';

export async function updateLibraryEntryAction(slug: string, form: FormData) {
  const { user } = await requireAdmin('settings.manage', 'templates');
  await updateLibraryEntry(db(), user.id, slug, {
    status: String(form.get('status')) as 'published',
    jurisdiction: String(form.get('jurisdiction') ?? ''),
    featured: form.get('featured') === 'on',
    qualityReviewed: form.get('reviewed') === 'on',
  });
  revalidatePath('/admin/templates');
}

export async function saveLibraryCategoryAction(form: FormData) {
  const { user } = await requireAdmin('settings.manage', 'templates');
  await saveLibraryCategory(db(), user.id, {
    name: String(form.get('name') ?? ''),
    parentName: String(form.get('parent') ?? '') || null,
    status: form.get('hidden') === 'on' ? 'hidden' : 'active',
    displayOrder: Number(form.get('order') ?? 100),
  });
  revalidatePath('/admin/templates');
}
