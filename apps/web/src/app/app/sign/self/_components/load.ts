import 'server-only';
import { notFound, redirect } from 'next/navigation';
import { AppError, getSelfSignWizard } from '@st/core';
import { db } from '@/lib/db';
import { appV2Enabled } from '@/lib/app-v2';
import { requireWorkspace } from '@/lib/session';
import { stepStates } from './header';

/** Loads the wizard for a page; the wizard is a staging (app v2) feature. */
export async function loadWizard(documentId: string, current: 0 | 1 | 2 | 3) {
  if (!(await appV2Enabled())) redirect('/app/documents/new?self=1');
  const { user, membership } = await requireWorkspace();
  try {
    const w = await getSelfSignWizard(db(), { userId: user.id }, documentId);
    const signatureIssues = w.readiness.filter((r) => r.step === 'signature');
    const completed = w.session.status === 'completed';
    const states = stepStates(current, {
      hasFile: Boolean(w.file),
      signatureReady:
        (w.session.step === 'review' || w.session.step === 'complete') && !signatureIssues.length,
      signatureAttention:
        w.session.step !== 'signature' && signatureIssues.length > 0 && !completed,
      completed,
    });
    return { w, states, user, membership };
  } catch (err) {
    if (err instanceof AppError && (err.code === 'not_found' || err.code === 'forbidden'))
      notFound();
    throw err;
  }
}
