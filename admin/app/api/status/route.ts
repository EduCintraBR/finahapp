import { hasAdminIdentity } from '../../../../src/db/admin-login';
import { adminDb } from '../../../server/db';

export const dynamic = 'force-dynamic';

/** Healthcheck do contêiner: repete a conferência da partida. Só responde a 127.0.0.1 (ver server/guard.ts). */
export async function GET() {
  const ok = await hasAdminIdentity(adminDb()).catch(() => false);
  return Response.json({ ok }, { status: ok ? 200 : 503, headers: { 'Cache-Control': 'no-store' } });
}
