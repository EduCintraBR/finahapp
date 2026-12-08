'use client';

import { useMoney } from '@/components/money/hide-values';
import type { Cents } from '@/domain/money';

/** Carteira de um cartão de benefícios num seletor; `label` é só o nome ("Cartão Contas, Multibenefícios"). */
export type WalletOption = { id: string; label: string; balanceCents: Cents };

/** As `<option>` das carteiras, com o saldo de cada uma. Com os valores ocultos, só o nome. */
export function WalletOptions({ wallets }: { wallets: WalletOption[] }) {
  const { hidden, brl } = useMoney();
  return wallets.map((w) => (
    <option key={w.id} value={w.id}>
      {hidden ? w.label : `${w.label}, saldo ${brl(w.balanceCents)}`}
    </option>
  ));
}
