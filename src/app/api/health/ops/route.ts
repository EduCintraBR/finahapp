import { handleOpsHealthRequest } from '@/server/ops-health';

export const dynamic = 'force-dynamic';

/**
 * Healthcheck operacional (PULL) protegido por `OPS_HEALTH_TOKEN` (Bearer).
 * Expõe apenas metadados de frescor do worker e do último backup — zero dados financeiros.
 */
export async function GET(req: Request) {
  return handleOpsHealthRequest(req);
}
