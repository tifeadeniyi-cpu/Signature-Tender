import postgres from 'postgres';

const OWNER =
  process.env.E2E_OWNER_DATABASE_URL ??
  'postgres://st_owner:st_owner@localhost:5432/signature_tender_test';

/** Adds promotional Document Credits to the newest workspace with this name (test database only). */
export async function grantCredits(workspaceName: string, credits: number) {
  const sql = postgres(OWNER, { max: 1, onnotice: () => {} });
  try {
    const [ws] = await sql<{ id: string }[]>`
      select id from workspaces where name = ${workspaceName} order by created_at desc limit 1`;
    if (!ws) throw new Error(`No workspace named ${workspaceName}`);
    await sql`insert into document_credit_ledger (workspace_id, pool, delta, entry_type, idempotency_key, note)
      values (${ws.id}, 'promotional', ${credits}, 'promotional_grant', ${`e2e:${ws.id}:${Date.now()}`}, 'e2e')`;
    return ws.id;
  } finally {
    await sql.end();
  }
}
