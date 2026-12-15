import { describe, expect, it } from 'vitest';
import {
  acceptsPerson,
  beneficiaryFilter,
  beneficiaryLabel,
  choosesPerson,
  filterPeople,
  hasCouple,
  type People,
  peopleSituation,
  personFieldMode,
  personFilter,
  personName,
} from './people';

const edu = { id: 'u-edu', name: 'Eduardo', color: null };
const ana = { id: 'u-ana', name: 'Ana', color: null };
const bia = { id: 'u-bia', name: 'Bia', color: null };

const dois: People = { active: [edu, ana], left: [] };
const so: People = { active: [edu], left: [] };
const ficouSo: People = { active: [edu], left: [ana] };
const doisSaiu: People = { active: [edu, bia], left: [ana] };
const pendente: People = { active: [edu], left: [], others: [bia] };

describe('situação', () => {
  it('classifica as quatro situações', () => {
    expect(peopleSituation(dois)).toBe('dois');
    expect(peopleSituation(so)).toBe('so');
    expect(peopleSituation(ficouSo)).toBe('ficou-so');
    expect(peopleSituation(doisSaiu)).toBe('dois-saiu');
  });

  it('quem espera confirmação não conta como pessoa', () => {
    expect(peopleSituation(pendente)).toBe('so');
    expect(hasCouple(pendente)).toBe(false);
    expect(choosesPerson(pendente)).toBe(false);
  });

  it('"Casal" volta com novo convite depois de uma saída', () => {
    expect(hasCouple(ficouSo)).toBe(false);
    expect(hasCouple(doisSaiu)).toBe(true);
    expect(beneficiaryLabel(doisSaiu, null)).toBe('Casal');
  });
});

describe('nomes', () => {
  it('quem saiu ganha o sufixo', () => {
    expect(personName(ficouSo, ana.id)).toBe('Ana (saiu da Família)');
    expect(personName(ficouSo, edu.id)).toBe('Eduardo');
    expect(personName(ficouSo, 'sumiu', 'Carla')).toBe('Carla');
  });

  it('"de quem é" por situação', () => {
    expect(beneficiaryLabel(dois, null)).toBe('Casal');
    expect(beneficiaryLabel(dois, ana.id)).toBe('Ana');
    expect(beneficiaryLabel(so, null)).toBeNull();
    expect(beneficiaryLabel(so, edu.id)).toBeNull();
    expect(beneficiaryLabel(ficouSo, null)).toBeNull();
    expect(beneficiaryLabel(ficouSo, edu.id)).toBeNull();
    expect(beneficiaryLabel(ficouSo, ana.id)).toBe('Ana (saiu da Família)');
    expect(beneficiaryLabel(doisSaiu, ana.id)).toBe('Ana (saiu da Família)');
  });
});

describe('campo "De quem é"', () => {
  it('seletor só com 2 ativos; quem saiu vira texto; com 1 pessoa some', () => {
    expect(personFieldMode(dois, null)).toBe('select');
    expect(personFieldMode(doisSaiu, ana.id)).toBe('readonly');
    expect(personFieldMode(ficouSo, ana.id)).toBe('readonly');
    expect(personFieldMode(ficouSo, null)).toBe('hidden');
    expect(personFieldMode(so, edu.id)).toBe('hidden');
  });

  it('servidor: nulo, o valor que já estava ou pessoa ativa', () => {
    const ativos = [edu.id];
    expect(acceptsPerson(ativos, null)).toBe(true);
    expect(acceptsPerson(ativos, edu.id)).toBe(true);
    expect(acceptsPerson(ativos, ana.id)).toBe(false); // quem saiu não é escolha nova
    expect(acceptsPerson(ativos, ana.id, ana.id)).toBe(true); // editar mantém
    expect(acceptsPerson(ativos, ana.id, null)).toBe(false);
    expect(acceptsPerson(ativos, 'outra-familia', edu.id)).toBe(false);
  });

  it('filtro "casal" é ignorado com 1 pessoa', () => {
    expect(beneficiaryFilter(dois, 'casal')).toBe('casal');
    expect(beneficiaryFilter(so, 'casal')).toBeUndefined();
    expect(beneficiaryFilter(ficouSo, ana.id)).toBe(ana.id);
    expect(beneficiaryFilter(so, undefined)).toBeUndefined();
  });

  it('opções do filtro: com 1 pessoa, só quem saiu; com 2, quem saiu por último', () => {
    expect(filterPeople(dois)).toEqual([edu, ana]);
    expect(filterPeople(so)).toEqual([]);
    expect(filterPeople(pendente)).toEqual([]);
    expect(filterPeople(ficouSo)).toEqual([ana]);
    expect(filterPeople(doisSaiu)).toEqual([edu, bia, ana]);
  });

  it('pessoa na URL que não está nas opções é ignorada (favorito antigo)', () => {
    expect(personFilter(dois, ana.id)).toBe(ana.id);
    expect(personFilter(ficouSo, ana.id)).toBe(ana.id);
    expect(personFilter(ficouSo, edu.id)).toBeUndefined();
    expect(personFilter(so, edu.id)).toBeUndefined();
    expect(personFilter(dois, 'outra-familia')).toBeUndefined();
    expect(beneficiaryFilter(ficouSo, edu.id)).toBeUndefined();
  });
});
