import { sql } from 'drizzle-orm';
import { getCentralDb } from '@/db/central-client';

export const dynamic = 'force-dynamic';

/** Healthcheck do container: app no ar e banco central respondendo. */
export async function GET() {
  try {
    await getCentralDb().execute(sql`select 1`);
    return Response.json({ ok: true });
  } catch {
    return Response.json({ ok: false, error: 'Banco indisponível.' }, { status: 503 });
  }
}
