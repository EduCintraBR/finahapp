import { describe, expect, it } from 'vitest';
import type { People } from '@/domain/people';
import { parseReportFilters } from './report-filters';

const edu = { id: '00000000-0000-4000-8000-000000000001', name: 'Eduardo', color: null };
const ana = { id: '00000000-0000-4000-8000-000000000002', name: 'Ana', color: null };
const dois: People = { active: [edu, ana], left: [] };
const ficouSo: People = { active: [edu], left: [ana] };

describe('filtros de pessoa em Relatórios (EDU-107)', () => {
  it('com 2 pessoas, valem "casal" e qualquer uma delas', () => {
    expect(parseReportFilters({ dequem: 'casal', lancou: ana.id }, dois)).toMatchObject({
      beneficiary: 'casal',
      createdBy: ana.id,
    });
  });

  it('com 1 pessoa, só vale quem saiu; o resto da URL segue valendo', () => {
    expect(parseReportFilters({ dequem: 'casal', lancou: edu.id, meio: 'PIX' }, ficouSo)).toMatchObject({
      beneficiary: undefined,
      createdBy: undefined,
      paymentMethod: 'PIX',
    });
    expect(parseReportFilters({ dequem: ana.id, lancou: ana.id }, ficouSo)).toMatchObject({
      beneficiary: ana.id,
      createdBy: ana.id,
    });
  });
});
