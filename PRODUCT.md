# Product

<!-- impeccable:product-schema 1 -->

> Fonte: briefing do redesign v1.2 (PM + CTO), direção "Concreto" aprovada pelo usuário em 05/12/2026, `CLAUDE.md`, `docs/SPEC.md` e `docs/PLANO-UI.md`. O visual está em `DESIGN.md`.

## Platform

web (PWA instalável; Safari iOS/iPadOS e Chrome Android em primeiro lugar)

## Users

Um casal brasileiro que divide uma conta principal e alguns cartões. Os dois usam o Finah todos os dias, principalmente no celular (iPhone e outros, PWA, 375–430px), depois no iPad (retrato e paisagem) e por último no notebook/desktop (1280–1440px+), onde conferem, importam extratos e leem relatórios. O trabalho: lançar um gasto em segundos, saber quanto há agora e quanto haverá no fim do mês, ver para onde foi o dinheiro e não esquecer de pagar nada.

## Product Purpose

Controle financeiro do casal, self-hosted. Sucesso = nenhum centavo errado e uma leitura instantânea do mês: Saldo atual, Previsto no fim do mês, Entrou / Saiu, A receber / A pagar (com atrasados) e os Gastos do mês por categoria.

## Positioning

Não é um banco nem um agregador: é o caderno de contas da casa, com fatura de cartão, crediário e parcelas calculados com precisão contábil (centavos inteiros, nada armazenado que possa ser derivado).

## Operating Context

- Uso rápido em pé (mercado, padaria, fila), com uma mão, muitas vezes à noite; conferência sentada no iPad ou no notebook, com teclado (atalhos `N`, `/`, `[` `]`, `Esc`).
- Documentos reais que o app espelha: extrato do banco (OFX/CSV), fatura do cartão (fecha / vence), boleto, carnê do crediário, contas fixas do mês.
- Ritual: "Paguei" ao dar baixa numa conta; adiantar a fatura aberta; conferir o saldo com o banco.

## Capabilities and Constraints

- Jornadas críticas, na ordem: lançar em 2 toques (+); Início sem rolar; "Paguei" (com aporte quando falta saldo); fatura atual (Adiantar fatura, Lançar compra, Pagar fatura, Desfazer); Lançamentos/Fixos/Orçamentos/Categorias; Importação, Relatórios/Projeção, Casa, Empréstimos, Benefícios.
- Início: o painel "Gastos do mês" fica perto do topo (pedido e decisão do usuário): abaixo de 768px, logo depois dos Pendentes; em 820px, ao lado dos Pendentes; em 1180/1440px, abaixo da régua, na coluna principal.
- Vocabulário canônico que não muda: "Adiantar fatura" / "Adiantado" / "Falta pagar (até agora)" (nunca "Antecipação" para isso; "Antecipar" é de parcelas), "Paguei", "Previsto", "Saiu" × "Saídas", "A pagar" / "A receber", "Família" (espaço do casal na tela; no código, `household`; "Casa" continua sendo o estoque). UX-12: "Lançar compra" no cartão e na fatura, "Falta pagar R$ X", "Desfazer" com rótulo, "Registrar parcelamento antigo".
- Baseline U1–U4a: barra inferior Início · Lançamentos · (+) · Relatórios · Mais.
- Só front-end no redesign: contratos de formulário, `<Amount>`, helpers de data, CSP `font-src 'self'` (fontes self-hosted via `next/font/local`, OFL), Tailwind 4 + radix-ui + cva + lucide-react + recharts.
- Temas escuro (padrão) e claro, ambos AA.

## Brand Commitments

- Nome: Finah. Ícone atual: "F" branco num quadrado verde-azulado (`public/icon.svg`); o ícone não muda na fundação.
- Identidade "Concreto": Archivo, carvão quente e papel, um amarelo concreto só como preenchimento (`DESIGN.md`).
- Interface e mensagens em pt-BR.

## Evidence on Hand

- Dados fictícios do `ui:shots`/seed. Nunca dados reais do casal.
- Ausentes e não inventáveis: métricas, depoimentos, logos de bancos.

## Product Principles

1. Precisão antes de tudo: um número na tela é a fonte da verdade, nunca uma decoração.
2. O mês em um olhar: o que já aconteceu e o que ainda vai acontecer, sem rolar.
3. Duas mãos, um caderno: os dois lançam, e sempre se sabe quem lançou e de quem é o gasto.
4. Calmo e diário: uma ferramenta que se usa todo dia, não uma vitrine.

## Accessibility & Inclusion

WCAG AA nos dois temas, foco visível, alvos ≥ 44px, inputs ≥ 16px em todas as larguras, `prefers-reduced-motion`, safe-area do iPhone/iPad, hover nunca como único meio.
