import type { Metadata } from 'next';
import { Fragment } from 'react';
import { LogOut } from 'lucide-react';
import { eq } from 'drizzle-orm';
import { Button } from '@/components/ui/button';
import { HideValuesSetting } from '@/components/settings/hide-values-setting';
import { OpeningBalanceForm } from '@/components/settings/opening-balance-form';
import { TourReplayButton } from '@/components/settings/tour-replay-button';
import { ThemeSwitch } from '@/components/theme/theme-controls';
import { MaintenanceNotice } from '@/components/layout/maintenance-screen';
import { PageHeader } from '@/components/layout/page-header';
import { SheetAction } from '@/components/ui/sheet-action';
import { getCentralDb } from '@/db/central-client';
import { getHouseholdDb, HouseholdUnavailableError } from '@/db/household-db';
import { bankAccounts } from '@/db/schema';
import { householdNeedsMaintenance } from '@/db/schema-version';
import { today } from '@/domain/dates';
import { recoveryCodesSummary } from '@/server/auth/mfa';
import { currentUser } from '@/server/session';
import {
  ChangeAuthenticatorForm,
  ChangePasswordForm,
  LogoutEverywhereButton,
  RecoveryCodesForm,
} from '@/components/settings/security-forms';
import { cn } from '@/lib/utils';
import { logoutAction } from './security-actions';
import { securitySummary } from './security-summary';

export const metadata: Metadata = { title: 'Ajustes' };

export const dynamic = 'force-dynamic';

export default async function SettingsPage() {
  const user = await currentUser();
  // Na navegação pelo menu o layout não roda de novo: a Família que ficou atrasada vê o aviso aqui também (EDU-128).
  if (user?.householdStatus === 'active' && householdNeedsMaintenance(user)) return <MaintenanceNotice />;
  // Família fora de active segue podendo sair e trocar senha/2FA nos Ajustes (sem consultar o banco da Família).
  const db = user
    ? await getHouseholdDb(user).catch((err) => {
        if (err instanceof HouseholdUnavailableError) return null;
        throw err;
      })
    : null;
  const [account] = db ? await db.select().from(bankAccounts).where(eq(bankAccounts.isPrimary, true)) : [];
  const mfa = user ? await recoveryCodesSummary(getCentralDb(), user.id) : null;

  const codes = mfa?.count ?? 0;
  return (
    <div className="mx-auto max-w-3xl space-y-5">
      <PageHeader title="Ajustes" />

      <Section title={user?.name ?? 'Você'} description={user?.email ?? undefined}>
        <form action={logoutAction}>
          <Button type="submit" variant="outline" className="h-11 w-full sm:w-auto">
            <LogOut aria-hidden /> Sair
          </Button>
        </form>
      </Section>

      <Section
        title="Segurança"
        description={securitySummary(codes, mfa?.enabledAt)}
        // sem códigos é aviso (tinta 1, sem vermelho: não é erro)
        emphasis={codes === 0}
      >
        {mfa?.legacy && (
          <p
            className="rounded-md border border-rule-strong p-3 text-sm break-words"
            data-testid="recovery-codes-notice"
          >
            {RECOVERY_CODES_NOTICE}
          </p>
        )}
        {/* cada ação abre um painel (antes: blocos <details> com triângulo) */}
        <div className="grid gap-3">
          <SheetAction label="Trocar senha" className="sm:w-full">
            <ChangePasswordForm />
          </SheetAction>
          <SheetAction
            label="Novos códigos de recuperação"
            variant={codes === 0 ? 'default' : 'outline'}
            className="sm:w-full"
          >
            <RecoveryCodesForm />
          </SheetAction>
          <SheetAction label="Trocar de app autenticador" className="sm:w-full">
            <ChangeAuthenticatorForm />
          </SheetAction>
          <LogoutEverywhereButton />
        </div>
      </Section>

      <Section title="Aparência" description="Vale só para este aparelho. O padrão é o tema escuro.">
        <ThemeSwitch />
        <HideValuesSetting />
      </Section>

      {account && (
        <Section id="saldo-inicial" title="Conta principal" description={account.name}>
          <OpeningBalanceForm
            amountCents={account.openingBalanceCents}
            date={account.openingBalanceDate}
            today={today()}
          />
        </Section>
      )}

      {user && (
        <Section
          title="Tour do Finah"
          description="Mostra onde fica cada coisa. Não muda nada nos seus dados."
        >
          <TourReplayButton personKey={user.id} />
        </Section>
      )}

      {/* atalhos do teclado (DESIGN.md §10): só fazem sentido com teclado físico, então somem no celular */}
      <Section
        title="Atalhos de teclado"
        description="Com teclado físico (computador ou iPad). Não valem dentro de um campo de texto."
        className="hidden md:block"
      >
        <dl className="grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2.5 text-sm">
          {SHORTCUTS.map(([keys, what]) => (
            <Fragment key={what}>
              <dt className="flex gap-1">
                {keys.map((k) => (
                  <kbd
                    key={k}
                    className="inline-flex h-6 min-w-6 items-center justify-center rounded-sm border border-rule-strong px-1.5 font-mono text-meta"
                  >
                    {k}
                  </kbd>
                ))}
              </dt>
              <dd className="text-muted-foreground">{what}</dd>
            </Fragment>
          ))}
        </dl>
      </Section>
    </div>
  );
}

/** Enquanto houver código de recuperação no formato anterior (texto revisado pela UX). */
const RECOVERY_CODES_NOTICE =
  'Para ter mais proteção, gere novos códigos de recuperação e guarde-os. Os atuais funcionam até lá; depois, deixam de valer.';

const SHORTCUTS: [string[], string][] = [
  [['N'], 'Novo lançamento (na Casa, entrada de estoque)'],
  [['/'], 'Buscar em Lançamentos'],
  [['[', ']'], 'Mês anterior e próximo mês'],
  [['V'], 'Ocultar ou mostrar os valores'],
  [['Esc'], 'Fecha o painel ou a janela aberta'],
];

/**
 * Folha de uma seção dos Ajustes: título em frase, descrição curta e o conteúdo (sem sombra, fio de 1px).
 * `emphasis` põe a descrição em tinta 1 quando ela é um aviso.
 */
function Section({
  id,
  title,
  description,
  emphasis = false,
  className,
  children,
}: {
  /** âncora (ex.: /ajustes#saldo-inicial) */
  id?: string;
  title: string;
  description?: string;
  emphasis?: boolean;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <section
      id={id}
      aria-label={title}
      className={cn('scroll-mt-20 space-y-4 rounded-lg border bg-card p-4 sm:p-5', className)}
    >
      <div className="space-y-1">
        <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em] break-words">{title}</h2>
        {description && (
          <p className={cn('text-sm break-words', emphasis ? 'text-foreground' : 'text-muted-foreground')}>
            {description}
          </p>
        )}
      </div>
      {children}
    </section>
  );
}
