import { listEntries } from '@/db/queries/entries';
import { entryListQuery, parseEntryFilters } from '@/lib/entry-filters';
import { entriesCsv } from '@/lib/export-csv';
import { getPeople } from '@/server/session';
import { csvRoute } from '../csv-route';

export const dynamic = 'force-dynamic';

/** Lançamentos do mês, com os filtros da tela. A geração de fixos (`ensureOccurrences`) grava e é da tela. */
export const GET = (req: Request) =>
  csvRoute(req, 'lancamentos', async (ctx, sp, month) => {
    const people = await getPeople(ctx);
    const query = entryListQuery(parseEntryFilters(sp, people), month, ctx.today);
    return entriesCsv(await listEntries(ctx.db, query), { people, month, today: ctx.today });
  });
