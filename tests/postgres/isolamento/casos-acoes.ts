import type { CasoAcao } from './arnes';
import { ACOES_DE_CARTOES } from './casos-cartoes';
import { ACOES_DA_CASA } from './casos-casa';
import { ACOES_DE_CONTAS } from './casos-contas';
import { ACOES_DE_IMPORTACAO } from './casos-importacao';
import { ACOES_DE_SEGURANCA } from './casos-seguranca';

/** Todas as Server Actions do app, um caso ou mais para cada. */
export const ACOES: CasoAcao[] = [
  ...ACOES_DE_CONTAS,
  ...ACOES_DE_CARTOES,
  ...ACOES_DA_CASA,
  ...ACOES_DE_IMPORTACAO,
  ...ACOES_DE_SEGURANCA,
];

/** Ação sem caso → motivo. */
export const ACOES_DISPENSADAS: Record<string, string> = {
  'src/app/(app)/ajustes/security-actions.ts#logoutAction':
    'botão "Sair": não recebe nada e não abre banco de Família nenhuma',
  'src/app/sair/actions.ts#maintenanceLogoutAction':
    'o mesmo botão "Sair", na tela "Em manutenção": não recebe nada e não abre banco de Família nenhuma',
};
