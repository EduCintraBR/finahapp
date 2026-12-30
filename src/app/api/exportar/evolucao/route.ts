import { grossSpend, monthlySpend } from '@/db/queries/reports';
import { addMonths, monthEnd } from '@/domain/dates';
import { evolutionCsv } from '@/lib/export-csv';
import { parseReportFilters } from '@/lib/report-filters';
import { evolutionSeries } from '@/lib/report-view';
import { getPeople } from '@/server/session';
import { csvRoute } from '../csv-route';

export const dynamic = 'force-dynamic';

/** Evolução dos 12 meses até o mês da tela, com os filtros de Relatórios. */
export const GET = (req: Request) =>
  csvRoute(req, 'evolucao', async (ctx, sp, month) => {
    const filters = parseReportFilters(sp, await getPeople(ctx));
    const range = [addMonths(month, -11), monthEnd(month)] as const;
    const [monthly, gross] = await Promise.all([
      monthlySpend(ctx.db, ...range, 'month', filters),
      grossSpend(ctx.db, ...range, 'month', filters),
    ]);
    return evolutionCsv(evolutionSeries(month, monthly, gross).points);
  });
