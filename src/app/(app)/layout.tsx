import { headers } from 'next/headers';
import { redirect } from 'next/navigation';
import { AppShell } from '@/components/layout/app-shell';
import { MaintenanceScreen } from '@/components/layout/maintenance-screen';
import { HideValuesProvider } from '@/components/money/hide-values';
import { householdNeedsMaintenance } from '@/db/schema-version';
import { monthStart, today } from '@/domain/dates';
import { readHideValues } from '@/lib/hide-values';
import { currentUser } from '@/server/session';

// Tudo aqui depende da sessão e do banco: nunca pré-renderizar no build.
export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: LayoutProps<'/'>) {
  // O proxy já barra quem não tem sessão; aqui também cai a sessão que não vale mais (senha trocada,
  // "sair de todos os aparelhos", sessão de antes do 2FA): /sair limpa o cookie e volta para o login.
  const user = await currentUser();
  if (!user) redirect('/sair');
  // Família atrasada: só a tela "Em manutenção" e o Sair (EDU-128). As consultas no banco dela já são recusadas
  // pelo resolvedor (`HouseholdMaintenanceError`), mesmo que a página renderize em paralelo.
  if (user.householdStatus === 'active' && householdNeedsMaintenance(user)) return <MaintenanceScreen />;

  return (
    <HideValuesProvider initialHidden={readHideValues((await headers()).get('cookie'))}>
      <AppShell user={{ name: user.name }} currentMonth={monthStart(today())}>
        {children}
      </AppShell>
    </HideValuesProvider>
  );
}
