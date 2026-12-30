import { listCategories } from '@/db/queries/lookups';
import { grossSpend, monthlySpend } from '@/db/queries/reports';
import { monthEnd } from '@/domain/dates';
import { categoriesCsv } from '@/lib/export-csv';
import { parseReportFilters } from '@/lib/report-filters';
import { bothViewsRows, categoryNamer, parseReportView } from '@/lib/report-view';
import { getPeople } from '@/server/session';
import { csvRoute } from '../csv-route';

export const dynamic = 'force-dynamic';

/** Gasto por categoria do mês, nas duas visões, com os filtros de Relatórios. */
export const GET = (req: Request) =>
  csvRoute(req, 'gasto-por-categoria', async (ctx, sp, month) => {
    const filters = parseReportFilters(sp, await getPeople(ctx));
    const { db } = ctx;
    const view = parseReportView(sp);
    const end = monthEnd(month);
    const [monthly, gross, categories] = await Promise.all([
      monthlySpend(db, month, end, 'category', filters),
      grossSpend(db, month, end, 'category', filters),
      listCategories(db, { includeArchived: true }),
    ]);
    return categoriesCsv(view, bothViewsRows(view, monthly, gross, categoryNamer(categories)));
  });
