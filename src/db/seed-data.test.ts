import { describe, expect, it } from 'vitest';
import { seedCategories } from './seed-data';

const names = (kind: keyof typeof seedCategories) => seedCategories[kind].map((c) => c.name);

/** A lista vai para toda Família nova (EDU-106): mudar aqui é decisão, não efeito colateral. */
describe('categorias padrão', () => {
  it('é a mesma lista neutra para todas as Famílias', () => {
    expect(names('EXPENSE')).toEqual([
      'Moradia',
      'Contas da casa',
      'Mercado',
      'Alimentação fora',
      'Transporte',
      'Saúde',
      'Filhos',
      'Educação',
      'Lazer',
      'Assinaturas',
      'Compras',
      'Casa e manutenção',
      'Cuidados pessoais',
      'Presentes',
      'Viagens',
      'Tarifas e juros',
      'Outros',
      'A classificar',
    ]);
    expect(names('INCOME')).toEqual(['Salário CLT', 'Renda PJ', 'Renda extra', 'Outras receitas']);
  });

  it('não repete nome nem termo de importação no mesmo tipo', () => {
    for (const kind of ['EXPENSE', 'INCOME'] as const) {
      const aliases = seedCategories[kind].flatMap((c): string[] => [...c.aliases]);
      expect(new Set(names(kind)).size).toBe(names(kind).length);
      expect(new Set(aliases).size).toBe(aliases.length);
    }
  });
});
