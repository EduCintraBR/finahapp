'use server';

import { signOutAndForget } from '@/server/sign-out';

/**
 * "Sair" da tela "Em manutenção" (EDU-128): só a saída comum, sem puxar o resto das ações dos Ajustes
 * (qrcode, banco central, chaves).
 */
export async function maintenanceLogoutAction(): Promise<void> {
  await signOutAndForget();
}
