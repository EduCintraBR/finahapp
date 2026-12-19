import type { Metadata } from 'next';
import Link from 'next/link';
import { AuthFrame } from '@/components/auth/auth-frame';
import { Button } from '@/components/ui/button';
import { currentUser } from '@/server/session';
import { InviteForm } from './invite-form';

export const metadata: Metadata = { title: 'Criar sua conta' };

/**
 * Cadastro por convite (EDU-104), rota pública. Abrir a página nunca usa o convite: o token fica no `#` do endereço, que
 * o navegador não manda ao servidor, e só vai no corpo do POST. A página não lê a consulta: `?token=` não vale.
 */
export default async function InvitePage() {
  // O proxy não confere a sessão em rota pública; `currentUser` confere no central.
  const user = await currentUser();
  if (user) return <AlreadySignedIn name={user.name} />;

  return (
    <AuthFrame label="Criar sua conta" privacyInNewTab>
      <InviteForm />
    </AuthFrame>
  );
}

function AlreadySignedIn({ name }: { name: string }) {
  return (
    <AuthFrame label="Você já está conectado">
      <h2 className="text-[1.1875rem] font-semibold tracking-[-0.01em]">Você já está conectado</h2>
      <p className="mt-2 text-sm leading-relaxed break-words text-muted-foreground">
        Esta sessão está aberta como <strong className="font-medium text-foreground">{name}</strong>. Para
        criar outra conta com um convite, saia desta conta e abra o link do convite de novo.
      </p>
      <div className="mt-5 space-y-2">
        <Button asChild className="w-full">
          <Link href="/" prefetch={false}>
            Voltar ao Finah
          </Link>
        </Button>
        <Button asChild variant="outline" className="w-full">
          {/* <a> comum: a rota encerra a sessão, e o <Link> poderia chamá-la antes do clique */}
          <a href="/sair">Sair desta conta</a>
        </Button>
      </div>
    </AuthFrame>
  );
}
