import type { Metadata } from 'next';
import { clearVerificationTicketAction } from './actions';
import { loadVerification } from './data';
import { VerificationFlow } from './verification-flow';
import { resumeMode } from './resume-mode';

export const metadata: Metadata = { title: 'Verificação em duas etapas' };

export default async function VerificationPage({ searchParams }: PageProps<'/verificacao'>) {
  const [data, query] = await Promise.all([loadVerification(), searchParams]);
  // O POST troca os cookies e redesenha a página. Preserve o componente que recebeu os códigos.
  return (
    <VerificationFlow data={data} retomada={resumeMode(query)} clearTicket={clearVerificationTicketAction} />
  );
}
