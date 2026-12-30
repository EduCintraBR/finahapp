import { type ISODate, toMonthParam } from '@/domain/dates';
import { resolveMonth } from '@/lib/month';
import type { SearchParams } from '@/lib/report-filters';
import { type ServiceCtx, UserError } from '@/server/context';
import { errorCode } from '@/server/error-code';
import { getServiceCtx } from '@/server/session';

const jsonError = (status: number, error: string) =>
  Response.json({ ok: false, error }, { status, headers: { 'Cache-Control': 'private, no-store' } });

/** No log só o código: nem filtro, nem descrição, nem a mensagem do banco. */
const failed = (err: unknown) => {
  console.error(`[exportar] erro inesperado: ${errorCode(err)}`);
  return jsonError(500, 'Não foi possível gerar o arquivo. Tente de novo.');
};

/** Os parâmetros como a página os recebe: repetido vira lista (e o filtro o ignora). */
const toSearchParams = (q: URLSearchParams): SearchParams =>
  Object.fromEntries(
    [...new Set(q.keys())].map((k) => [k, q.getAll(k).length > 1 ? q.getAll(k) : q.get(k)!]),
  );

/**
 * Rota de arquivo CSV (EDU-30): só leitura, gerado na hora e sem cópia no servidor. Fica em `/api` para a sessão
 * vencida voltar 401 (src/proxy.ts), nunca a tela de login com nome de `.csv`. "Ocultar valores" não muda o arquivo:
 * o aviso é da tela.
 */
export async function csvRoute(
  req: Request,
  type: string,
  build: (ctx: ServiceCtx, sp: SearchParams, month: ISODate) => Promise<string>,
): Promise<Response> {
  let ctx: ServiceCtx;
  try {
    ctx = await getServiceCtx();
  } catch (err) {
    return err instanceof UserError ? jsonError(401, 'Sessão expirada.') : failed(err);
  }
  try {
    const sp = toSearchParams(new URL(req.url).searchParams);
    const month = await resolveMonth(Promise.resolve(sp));
    const csv = await build(ctx, sp, month);
    return new Response(csv, {
      headers: {
        'Content-Type': 'text/csv; charset=utf-8',
        'Content-Disposition': `attachment; filename="finah-${type}-${toMonthParam(month)}.csv"`,
        'Cache-Control': 'private, no-store',
      },
    });
  } catch (err) {
    return failed(err);
  }
}
