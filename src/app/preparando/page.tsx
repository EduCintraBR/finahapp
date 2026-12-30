import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { currentUser } from '@/server/session';
import { PreparationFlow } from './preparation-flow';

export const metadata: Metadata = { title: 'Finah' };

export default async function PreparationPage() {
  if (await currentUser()) redirect('/');
  return <PreparationFlow />;
}
