import { eq, sql } from 'drizzle-orm';
import { schema, type Database } from '@st/db';
import { emptyDesign, type Design } from './design';
import { sha256Hex } from '../signing-crypto';

/**
 * Staging-only Signature Studio demonstration data: three fictional people, typed and drawn
 * designs, saved styles, one purchase with its entitlement and a download record. Every record
 * is marked synthetic (example.test addresses, "(demo)" names, provider "demo"). Never real
 * people or real signatures. Idempotent: running it again changes nothing.
 *
 * Refuses to run unless explicitly told the target is staging (`APP_ENV=staging`).
 */
export async function seedStudioDemo(owner: Database, env: { APP_ENV?: string }) {
  if (env.APP_ENV !== 'staging' && env.APP_ENV !== 'test')
    throw new Error('Studio demo data is for staging only. Set APP_ENV=staging to run it.');
  const people = [
    { id: 'demo-jordan-ellis', name: 'Jordan Ellis (demo)', email: 'jordan.ellis@example.test' },
    { id: 'demo-taylor-brooks', name: 'Taylor Brooks (demo)', email: 'taylor.brooks@example.test' },
    { id: 'demo-morgan-reed', name: 'Morgan Reed (demo)', email: 'morgan.reed@example.test' },
  ];
  for (const p of people)
    await owner
      .insert(schema.user)
      .values({ ...p, emailVerified: true })
      .onConflictDoNothing();

  const typed = (text: string, font: string, ink: string): Design => {
    const d = emptyDesign('signature');
    return { ...d, method: 'type', ink, text: { ...d.text!, value: text, font, family: null } };
  };
  const drawn = (): Design => {
    const d = emptyDesign('signature');
    // A simple synthetic wave, not anyone's handwriting.
    const pts = Array.from({ length: 40 }, (_, i) => [300 + i * 15, 200 + Math.sin(i / 3) * 30, 0.5] as [number, number, number]);
    return { ...d, method: 'draw', text: null, strokes: [{ points: pts, smooth: 0 }] };
  };
  const designs: { owner: string; name: string; design: Design; purchased?: boolean }[] = [
    { owner: people[0]!.id, name: 'Formal (demo)', design: typed('Jordan Ellis', 'mrs-saint-delafield', '#0D1B33'), purchased: true },
    { owner: people[0]!.id, name: 'Casual (demo)', design: typed('Jordan Ellis', 'dancing-script', '#1D4ED8') },
    { owner: people[1]!.id, name: 'Elegant (demo)', design: typed('Taylor Brooks', 'great-vibes', '#7F1D3A') },
    { owner: people[2]!.id, name: 'Drawn (demo)', design: drawn() },
  ];
  for (const d of designs) {
    const [exists] = await owner
      .select({ id: schema.signatureDesigns.id })
      .from(schema.signatureDesigns)
      .where(eq(schema.signatureDesigns.displayName, d.name));
    if (exists) continue;
    const hash = sha256Hex(Buffer.from(JSON.stringify(d.design)));
    const [row] = await owner
      .insert(schema.signatureDesigns)
      .values({
        ownerUserId: d.owner,
        displayName: d.name,
        creationMethod: d.design.method,
        design: d.design as unknown as Record<string, unknown>,
        canonicalDesignHash: hash,
        status: 'draft',
      })
      .returning({ id: schema.signatureDesigns.id });
    if (!d.purchased) continue;
    const [purchase] = await owner
      .insert(schema.signaturePurchases)
      .values({
        signatureDesignId: row!.id,
        designSnapshot: d.design as unknown as Record<string, unknown>,
        designHash: hash,
        ownerUserId: d.owner,
        customerEmail: people.find((p) => p.id === d.owner)!.email,
        paymentProvider: 'demo',
        amountCents: 99,
        currency: 'USD',
        paymentStatus: 'paid',
        purchasedAt: new Date(),
        failureReason: 'Synthetic staging demonstration record. No payment was taken.',
      })
      .returning({ id: schema.signaturePurchases.id });
    // Only the payment system may finalize a design; the seed acts as it, inside its transaction.
    await owner.transaction(async (tx) => {
      await tx.execute(sql`select set_config('app.system_actor', 'studio', true)`);
      await tx
        .update(schema.signatureDesigns)
        .set({ status: 'purchased', purchasedAt: new Date() })
        .where(eq(schema.signatureDesigns.id, row!.id));
    });
    const [ent] = await owner
      .insert(schema.signatureEntitlements)
      .values({ signatureDesignId: row!.id, purchaseId: purchase!.id, ownerUserId: d.owner })
      .returning({ id: schema.signatureEntitlements.id });
    await owner.insert(schema.signatureDownloads).values({ entitlementId: ent!.id, format: 'png', via: 'demo', result: 'ok' });
  }
  for (const p of people.slice(0, 2))
    await owner
      .insert(schema.signatureSavedStyles)
      .values({
        ownerUserId: p.id,
        name: 'Formal navy (demo)',
        kind: 'preset',
        config: { font: 'pinyon-script', ink: '#0D1B33', params: { slant: 4 } },
      })
      .onConflictDoNothing();
  return { people: people.length, designs: designs.length };
}

