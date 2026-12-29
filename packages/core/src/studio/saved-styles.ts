import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { schema, withActor, type ActorContext, type Database } from '@st/db';
import { AppError } from '../errors';
import { ELEMENT_IDS, FONT_BY_ID } from './families';

/**
 * Saved Styles: a customer's favourite settings (font, ink colour, underline, flourish, or a
 * whole preset). Owner-only (row-level security). Settings only: never artwork, never a purchase.
 */
const hex = z.string().regex(/^#[0-9A-Fa-f]{6}$/);
const n = (a: number, b: number) => z.number().finite().min(a).max(b);

export const savedStyleConfig = z
  .object({
    font: z
      .string()
      .refine((f) => f in FONT_BY_ID, 'Unknown font')
      .optional(),
    ink: hex.optional(),
    thickness: n(0.3, 4).optional(),
    params: z
      .object({
        slant: n(-15, 30),
        spacing: n(-0.15, 0.6),
        height: n(0.6, 1.5),
        width: n(0.6, 1.6),
        weight: n(0, 3),
      })
      .partial()
      .optional(),
    elements: z
      .array(z.object({ type: z.enum(ELEMENT_IDS), curve: n(0, 100), thickness: n(0.3, 4) }))
      .max(6)
      .optional(),
  })
  .strict();

export const savedStyleInput = z.object({
  name: z.string().trim().min(1, 'Name the style').max(80),
  kind: z.enum(['font', 'color', 'underline', 'flourish', 'preset']),
  config: savedStyleConfig,
});

export type SavedStyle = typeof schema.signatureSavedStyles.$inferSelect;

export async function listSavedStyles(db: Database, actor: ActorContext) {
  return withActor(db, actor, (tx) =>
    tx
      .select()
      .from(schema.signatureSavedStyles)
      .where(eq(schema.signatureSavedStyles.ownerUserId, actor.userId))
      .orderBy(
        desc(schema.signatureSavedStyles.isDefault),
        desc(schema.signatureSavedStyles.updatedAt),
      )
      .limit(200),
  );
}

export async function createSavedStyle(
  db: Database,
  actor: ActorContext,
  input: z.input<typeof savedStyleInput>,
) {
  const v = savedStyleInput.parse(input);
  return withActor(db, actor, async (tx) => {
    const existing = await tx
      .select({ id: schema.signatureSavedStyles.id })
      .from(schema.signatureSavedStyles)
      .where(eq(schema.signatureSavedStyles.ownerUserId, actor.userId))
      .limit(200);
    if (existing.length >= 200)
      throw new AppError('conflict', 'You have 200 saved styles. Remove one to save another.');
    const [row] = await tx
      .insert(schema.signatureSavedStyles)
      .values({ ownerUserId: actor.userId, name: v.name, kind: v.kind, config: v.config })
      .returning();
    return row!;
  });
}

async function own(
  tx: Parameters<Parameters<typeof withActor>[2]>[0],
  actor: ActorContext,
  id: string,
) {
  if (!z.string().uuid().safeParse(id).success) throw new AppError('not_found', 'Style not found');
  const [row] = await tx
    .select()
    .from(schema.signatureSavedStyles)
    .where(
      and(
        eq(schema.signatureSavedStyles.id, id),
        eq(schema.signatureSavedStyles.ownerUserId, actor.userId),
      ),
    );
  if (!row) throw new AppError('not_found', 'Style not found');
  return row;
}

export async function renameSavedStyle(
  db: Database,
  actor: ActorContext,
  id: string,
  name: string,
) {
  const v = savedStyleInput.shape.name.parse(name);
  return withActor(db, actor, async (tx) => {
    await own(tx, actor, id);
    await tx
      .update(schema.signatureSavedStyles)
      .set({ name: v, updatedAt: new Date() })
      .where(eq(schema.signatureSavedStyles.id, id));
  });
}

export async function duplicateSavedStyle(db: Database, actor: ActorContext, id: string) {
  return withActor(db, actor, async (tx) => {
    const s = await own(tx, actor, id);
    const [row] = await tx
      .insert(schema.signatureSavedStyles)
      .values({
        ownerUserId: actor.userId,
        name: `${s.name} (copy)`.slice(0, 80),
        kind: s.kind,
        config: s.config,
      })
      .returning();
    return row!;
  });
}

export async function removeSavedStyle(db: Database, actor: ActorContext, id: string) {
  return withActor(db, actor, async (tx) => {
    await own(tx, actor, id);
    await tx.delete(schema.signatureSavedStyles).where(eq(schema.signatureSavedStyles.id, id));
  });
}

/** One default per person; setting a new one clears the old. Pass null to clear. */
export async function setDefaultSavedStyle(db: Database, actor: ActorContext, id: string | null) {
  return withActor(db, actor, async (tx) => {
    if (id) await own(tx, actor, id);
    await tx
      .update(schema.signatureSavedStyles)
      .set({ isDefault: false })
      .where(
        and(
          eq(schema.signatureSavedStyles.ownerUserId, actor.userId),
          eq(schema.signatureSavedStyles.isDefault, true),
        ),
      );
    if (id)
      await tx
        .update(schema.signatureSavedStyles)
        .set({ isDefault: true, updatedAt: new Date() })
        .where(eq(schema.signatureSavedStyles.id, id));
  });
}

/** Founder Admin: purchases whose payment, entitlement and files disagree. Ids and states only. */
export async function studioReconciliation(db: Database, staffUserId: string) {
  return withActor(db, { userId: staffUserId }, async (tx) => {
    return (await tx.execute(
      sql`select * from st_studio_reconciliation() order by at desc nulls last limit 200`,
    )) as unknown as {
      issue: string;
      purchase_id: string;
      payment_status: string;
      amount_cents: number;
      currency: string;
      detail: string | null;
      at: string | null;
    }[];
  });
}
