import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Sparkles } from 'lucide-react';
import { formatMoney } from '@st/core';
import {
  getDesign,
  listLibrary,
  listSavedStyles,
  isComplimentaryUser,
  normalizeDesign,
  publicStudioSettings,
  studioPriceFor,
  savedStyleConfig,
  availableFormats,
  type Design,
} from '@st/core/studio/server';
import { PageHeader } from '@/components/ui/page-header';
import { StudioEditor } from '@/components/studio/editor';
import { WorkspaceEditor } from '@/components/studio/workspace-editor';
import { MySignatures } from '@/components/studio/my-signatures';
import { SavedStylesList, StudioTabNav, TemplateGallery } from '@/components/studio/studio-tabs';
import { appV2Enabled } from '@/lib/app-v2';
import { db } from '@/lib/db';
import { getVisitorCountry } from '@/lib/market';
import { requireWorkspace } from '@/lib/session';
import { studioSettings } from '@/lib/studio';
import { libraryItems } from '@/lib/studio-library';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Signature Studio' };

type Tab = 'create' | 'library' | 'templates' | 'styles';

export default async function AppStudioPage({
  searchParams,
}: {
  searchParams: Promise<{ design?: string; tab?: string; template?: string; style?: string }>;
}) {
  const { user } = await requireWorkspace();
  const settings = await studioSettings();
  if (!settings.enabled) notFound();
  const sp = await searchParams;
  const v2 = await appV2Enabled();
  const complimentary = await isComplimentaryUser(db(), user.id);

  let resume: {
    id: string | null;
    design: Design;
    name?: string;
    purchasedId?: string | null;
  } | null = null;
  if (sp.design) {
    const row = await getDesign(db(), { userId: user.id }, sp.design);
    if (row)
      resume = {
        id: row.status === 'draft' ? row.id : null,
        design: normalizeDesign(row.design),
        name: row.displayName,
        purchasedId: row.status === 'purchased' ? row.id : null,
      };
  }

  if (!v2) {
    const saved = (await listLibrary(db(), user.id)).slice(0, 30).map((d) => ({
      id: d.id,
      name: d.name,
      status: d.status,
      style: d.style,
      kind: d.kind,
      design: d.design,
    }));
    return (
      <div className="flex flex-col gap-6">
        <PageHeader
          title="Signature Studio"
          description={
            complimentary
              ? 'Design your own handwritten signature. Downloads are free on your account.'
              : `Design your own handwritten signature. Preview free, download for ${formatMoney(settings.priceCents, settings.currency)}.`
          }
          actions={
            <Link
              href="/app/signature-studio/library"
              className="text-sm font-semibold text-primary hover:underline"
            >
              My Signatures
            </Link>
          }
        />
        <div id="studio">
          <StudioEditor
            settings={publicStudioSettings(settings)}
            signedIn
            saved={saved}
            resume={resume}
            context="app"
            complimentary={complimentary}
          />
        </div>
      </div>
    );
  }

  const tab: Tab =
    (['library', 'templates', 'styles'] as const).find((t) => t === sp.tab) ?? 'create';
  const { country } = await getVisitorCountry();
  const price = await studioPriceFor(db(), settings, country).catch(() => ({
    amountCents: settings.priceCents,
    currency: settings.currency,
    local: false,
  }));
  const priceLabel = formatMoney(price.amountCents, price.currency);
  const sampleName = user.name?.trim() || 'Jordan Ellis';

  let body: React.ReactNode;
  if (tab === 'library') {
    body = <MySignatures items={await libraryItems(user.id)} editHref="/app/signature-studio" />;
  } else if (tab === 'templates') {
    body = <TemplateGallery name={sampleName} />;
  } else if (tab === 'styles') {
    const styles = await listSavedStyles(db(), { userId: user.id });
    body = (
      <SavedStylesList
        name={sampleName}
        styles={styles.map((s) => ({
          id: s.id,
          name: s.name,
          kind: s.kind,
          isDefault: s.isDefault,
          config: s.config as { font?: string; ink?: string; elements?: { type: string }[] },
        }))}
      />
    );
  } else {
    let style: ReturnType<typeof savedStyleConfig.parse> | undefined;
    const styles = await listSavedStyles(db(), { userId: user.id });
    const chosen = sp.style
      ? styles.find((s) => s.id === sp.style)
      : !sp.template && !resume
        ? styles.find((s) => s.isDefault)
        : undefined;
    if (chosen) style = savedStyleConfig.safeParse(chosen.config).data;
    body = (
      <WorkspaceEditor
        settings={publicStudioSettings(settings)}
        signedIn
        resume={resume ? { ...resume, formats: availableFormats(resume.design) } : null}
        context="app"
        priceLabel={priceLabel}
        complimentary={complimentary}
        applyOnOpen={sp.template || style ? { template: sp.template, style } : null}
      />
    );
  }

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h1 className="font-display text-3xl text-heading">Signature Studio</h1>
          <p className="mt-1 text-sm text-slate-text">
            Design, customize, and save a professional signature for your documents.
          </p>
        </div>
        <span className="inline-flex items-center gap-1.5 rounded-full bg-soft-gold px-3 py-1 text-xs font-semibold text-primary">
          <Sparkles className="size-3.5 text-gold" aria-hidden /> Create Your Custom Signature
        </span>
      </div>
      <StudioTabNav active={tab} />
      {body}
      <p className="text-xs text-slate-text">
        Designing and previewing are free. Downloading a design costs {priceLabel} once
        {price.local ? ' (your local price)' : ''}, with repeat downloads included. People you send
        documents to always sign for free.
      </p>
    </div>
  );
}
