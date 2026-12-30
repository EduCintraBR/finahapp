# Finah: sistema visual "Concreto"

Fonte da verdade do visual do Finah. Aprovado pelo usuário em 05/12/2026 (direção "Concreto"), com as decisões fechadas pelo PM e pelo CTO. Os tokens vivem em `src/app/globals.css`; a fonte em `src/app/fonts/`. O produto (quem usa, para quê, vocabulário) está em `PRODUCT.md`.

## 1. Sistema

- **Gênero:** editorial. **Forma:** telas de app. **Tema:** próprio, "Concreto" (carvão quente, grotesca expandida, amarelo concreto).
- **Postura:** ferramenta diária, calma e precisa. O número é o herói; nada compete com ele.
- **Selo do Hallmark** (primeira linha do `globals.css`, antes dos `@import`; comentário pode vir antes do `@import`, e o sloplint só aceita o selo na linha 1):
  `/* Hallmark · shape: app screen · genre: editorial · theme: custom (Concreto) · redesign: full · signature: a régua do mês */`

## 2. Princípios visuais

1. **O número manda.** Os valores usam a maior escala e o maior contraste da tela. Rótulos ficam um passo menores, em tinta 2.
2. **Fio, não caixa.** Grupos são separados por fio de 1px e espaço. Uma folha (`bg-card`, borda de 1px, raio de 8px) só aparece para agrupar linhas de lista. Nunca card dentro de card.
3. **Cheio = aconteceu, contorno = previsto.** Vale para tags, barras, a régua, gráficos e valores (o pendente fica em tinta 2). O estado vai também em texto ou `aria-label`, nunca só na cor.
4. **Uma cor de ação.** O amarelo aparece em, no máximo, três lugares por tela: o `+`, o fio de 3px do item atual da navegação e o "agora" (hoje na régua, tag "Vence hoje"). **Amarelo é sempre preenchimento com texto em tinta, nunca texto amarelo.**
5. **Forma de concreto.** Raio de 4px nos controles e 8px nas folhas. O `+` é um quadrado. Nada de pílula, exceto o avatar.

## 3. Tipografia

- **Família:** Archivo (Omnibus-Type), licença **SIL OFL 1.1** (`src/app/fonts/OFL.txt`). Arquivo variável `wght 100–900`, `wdth 62–125`.
- **Self-host** via `next/font/local` em `src/app/fonts.ts`: CSP `font-src 'self'`, nada de rede no build nem em tempo de execução, preload só desse arquivo. A classe `archivo.variable` fica no `<html>` e alimenta `--font-sans`. `font-synthesis: none` no `html`.
- **Arquivo:** `src/app/fonts/Archivo-Variable.woff2`, **114.708 bytes** (o TTF variável completo tem 658.596). Teto: 120 KB.

### Como refazer o recorte

Fonte de origem: o TTF variável da Archivo (Omnibus-Type, "Version 2.001", eixos `wdth` e `wght`), o mesmo do protótipo do redesign: 658.596 bytes, SHA-256 `0e094a7d3c7c4c25cf1310c4b30014f1dae9332220b1c2c88f4fa996f0b05053`. Com `fonttools` 4.69 e `brotli` (`pip install fonttools brotli`):

```sh
pyftsubset Archivo-wdth-wght.ttf \
  --output-file=src/app/fonts/Archivo-Variable.woff2 --flavor=woff2 \
  --unicodes='U+0000-00FF,U+0100-017F,U+0131,U+0152-0153,U+0218-021B,U+0237,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+1E9E,U+2000-206F,U+20AC,U+20B9,U+20BA,U+20BD,U+20BF,U+2074,U+2113,U+2116,U+2122,U+2190-2193,U+2212,U+2215,U+FEFF,U+FFFD' \
  --layout-features='ccmp,locl,mark,mkmk,kern,liga,tnum,lnum,rvrn' \
  --desubroutinize
```

- **Não use `--no-hinting`:** sem a tabela `prep` o Chrome no Linux/Android arredonda o avanço das letras e abre buracos no texto ("at ual", "Atras ada"), visto nas capturas a 1,6x; com o hinting o arquivo fica até menor.
- Sem instanciar: os eixos `wght 100–900` e `wdth 62–125` continuam inteiros (`fvar` conferido).
- Cobertura: latin (Basic + Latin-1) e latin-ext A, mais ș/ț, ẞ, aspas e travessões, `−` (U+2212), setas e moedas comuns (€, ₹, ₺, ₽, ₿). Ficaram de fora o latin-ext B e o vietnamita (U+1E00–1EFF): com eles o arquivo passa de 120 KB.
- `tnum` fica no arquivo. Os algarismos padrão da Archivo já são de forma (lining); o `lnum` original só desfaz o `onum` (estilo antigo), que não entra no recorte, então pedir `lining-nums` não muda nada e o resultado é o mesmo.

### Escala

| Papel                  | Token / utilitário        | Tamanho                        | Peso / largura          | Uso                                                                                   |
| ---------------------- | ------------------------- | ------------------------------ | ----------------------- | ------------------------------------------------------------------------------------- |
| Saldo, total da fatura | `text-figure-xl`          | 40px (48px a partir de 1024px) | 650 / `wdth 112%`       | um por tela                                                                           |
| Total compacto         | `text-figure-l`           | 28px                           | 650 / `wdth 112%`       | total da fatura, saldo no tablet compacto                                             |
| Números do mês         | `text-figure-m`           | 20px                           | 600 / `wdth 105%`       | Entrou, Saiu, A receber, A pagar, Previsto, Adiantado, Falta pagar                    |
| Título de tela         | `text-[1.4375rem]` (23px) | 23px                           | 600                     | `h1`                                                                                  |
| Título de seção        | `text-[1.1875rem]` (19px) | 19px                           | 600                     | `h2`                                                                                  |
| Corpo, campos          | `text-base`               | **16px**                       | 400–550                 | **mínimo em input, select e textarea, em todas as larguras** (sem zoom no iOS/iPadOS) |
| Rótulo, célula         | `text-sm`                 | 14px                           | 400–600                 | rótulos de número, colunas                                                            |
| Metadado               | `text-meta` (13px)        | 13px                           | 400–600                 | linha de detalhe, legenda                                                             |
| Barra inferior, trilho | `text-xs`                 | 12px                           | 500–600 / `wdth 88–90%` | "Lançamentos" cabe em 75px                                                            |

Regras:

- `font-variant-numeric: tabular-nums lining-nums` em todo valor (vem do `<Amount>`).
- "R$" num corpo menor, em tinta 2, só no número herói.
- Nunca caixa alta espaçada, nunca itálico numa palavra do título.
- Títulos com `letter-spacing: -0.01em`; números heróis com `-0.025em`.
- A largura (`font-stretch`) expandida é só dos números grandes e da marca.

## 4. Cor

Tokens nos dois temas, nos nomes atuais do shadcn/Tailwind (a R0a trocou os valores, não os nomes). Contraste WCAG medido; texto ≥ 4.5:1. O chão claro é cinza neutro (v1.2), não creme: o detector do Impeccable marca creme (`cream-palette`) como superfície de IA.

| Papel                                                 | Variável (utilitário)                           | Escuro (padrão) | Claro           | Contraste no chão (esc. / claro)                             |
| ----------------------------------------------------- | ----------------------------------------------- | --------------- | --------------- | ------------------------------------------------------------ |
| Chão                                                  | `--background` (`bg-background`)                | `#141411`       | `#ebebe7`       | —                                                            |
| Folha (grupos de lista), popover                      | `--card`, `--popover`                           | `#1c1b18`       | `#f8f8f5`       | —                                                            |
| Trilho, barra, sidebar                                | `--sidebar`                                     | `#0e0e0c`       | `#e0e0da`       | —                                                            |
| Realce (hover, skeleton, chip)                        | `--muted`, `--secondary`, `--accent`            | `#262521`       | `#e0e0da`       | —                                                            |
| Tinta                                                 | `--foreground`                                  | `#efebe1`       | `#1a1915`       | 15.5 / 15.5                                                  |
| Tinta 2 (rótulos)                                     | `--muted-foreground`                            | `#aaa597`       | `#5c584f`       | 7.5 / 5.9                                                    |
| Mudo (borda de campo, placeholder, contorno da régua) | `--input`                                       | `#8b877c`       | `#625e55`       | ≥ 4.5 nos dois temas                                         |
| Fio                                                   | `--border`                                      | `#302e29`       | `#d3d2cb`       | decorativo                                                   |
| Fio forte (detalhe, moldura de ícone)                 | `--rule-strong` (`border-rule-strong`)          | `#4a4740`       | `#aeaca3`       | decorativo; controles usam `--input`                         |
| Amarelo concreto                                      | `--accent-fill` (`bg-accent-fill`), `--warning` | `#f2c230`       | `#f2c230`       | só preenchimento, com `--accent-fill-foreground` (11:1)      |
| Fio do item atual da navegação                        | `--nav-indicator` (`bg-nav-indicator`)          | `#f2c230`       | `#8a6500`       | 11.0 / 4.5 (trilho 11.5 / 4.0; amarelo puro: 1.26)           |
| Receita                                               | `--income`                                      | `#6cc489`       | `#1a6c3e`       | 8.7 / 5.4                                                    |
| Despesa (`<Amount direction="out">`)                  | `text-foreground`                               | tinta           | tinta           | 15.5 (vai com o "−")                                         |
| `--expense` (apelido temporário do perigo, até R1–R6) | `--expense`                                     | `#f2735a`       | `#b0341b`       | 6.5 / 5.2; sai quando as telas trocarem para `--destructive` |
| Atraso, negativo, destrutivo                          | `--destructive`                                 | `#f2735a`       | `#b0341b`       | 6.5 / 5.2                                                    |
| Botão principal                                       | `--primary` / `--primary-foreground`            | tinta invertida | tinta invertida | 15.5                                                         |
| Foco                                                  | `--ring`                                        | amarelo         | tinta           | ≥ 3:1                                                        |

Semântica do dinheiro:

- **Receita:** "+" e `text-income`.
- **Despesa:** "−" (o caractere U+2212) em tinta, pelo `<Amount>`. Antes era vermelha.
- **Pendente / previsto:** tinta 2 + sublinhado tracejado, com o "−" na despesa (prop `pending` do `<Amount>`, R0b).
- **Atrasado e saldo negativo:** `text-destructive`.
- **"Vence hoje":** tag amarela cheia (`bg-accent-fill text-accent-fill-foreground`).
- **Aviso** (`--warning-text`) é tinta: o alerta vem do texto e da tag, não de texto amarelo.
- **Valores ocultos** (o olho do topo): todo valor vira `R$ ••••` (espaço sem quebra, 4 × U+2022), igual para zero, negativo e bilhão; sem sinal, verde, vermelho ou tracejado, com a cor do texto ao redor e o tamanho e o peso do valor. O leitor de tela ouve "valor oculto". Dinheiro só vai à tela por `<Amount>` ou `useMoney()` (`src/components/money`); o ESLint e `tests/acceptance/hide-values.test.ts` cobram, com a lista do que ainda falta migrar.
- `text-expense` / `bg-expense` ainda marcam perigo em cerca de 30 lugares (atraso, orçamento estourado, saldo negativo). Por isso `--expense` segue igual ao perigo até cada tela trocar para `--destructive`; a despesa em tinta vem só do `<Amount>`.
- Receita no claro (`#1a6c3e`): 5.4 no chão, 6.1 na folha, 4.9 na superfície de realce `#e0e0da`.

Gráficos: no Início **não há cor por categoria** (seção 6, Início): barras em tinta 2, "Outras" em mudo, mês escolhido em tinta. As séries `--color-series-1…5` + `--color-series-other` (os `--chart-*` apontam para elas) ficam para os gráficos do Relatórios (R4) que comparam categorias; a série 1 usa ocre quente (`#d49b38` no escuro, `#9c7300` no claro) para não repetir o amarelo de destaque `#f2c230`, com CVD e ≥ 3:1 nos dois temas. O previsto é contorno ou tracejado, nunca degradê.

| Série  | Escuro    | Claro     |
| ------ | --------- | --------- |
| 1      | `#d49b38` | `#9c7300` |
| 2      | `#6aa6e8` | `#2f6fb8` |
| 3      | `#aa6896` | `#7a345a` |
| 4      | `#8fcf9f` | `#2f8a52` |
| 5      | `#c9a0dc` | `#8a5aa6` |
| Outras | `#76726a` | `#7f796c` |

A cor da barra do navegador/PWA acompanha o chão: `THEME_COLOR` em `src/lib/theme.ts` e o `manifest.ts`.

## 5. Superfícies, forma e camadas

- **Três camadas:**
  1. chão;
  2. folha (borda de 1px, sem sombra);
  3. sobreposição (sheet, dialog, menu, toast), a única com sombra (`shadow-overlay`).
- **Raios** (tokens no `@theme`): `rounded-sm` 3px (tags), `rounded-md` 4px (controles, chips), `rounded-lg` em diante 8px (folhas, sheet, dialog); `rounded-full` só no avatar.
- **Topo e barra opacos** (sem `backdrop-blur`), separados por fio.
- **Espaçamento:** base 4 (2, 4, 8, 12, 16, 24, 32, 48, 64). Linha de lista com 56–64px de altura no toque e 52px com ponteiro fino.

## 6. Layout por dispositivo

Prioridade: celular 1, iPad 2, desktop 3.

| Breakpoint | Valor                        | Faixa                       | Navegação                                                                                | Colunas                                                                            | Gutter | Largura máx. |
| ---------- | ---------------------------- | --------------------------- | ---------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------- | ------ | ------------ |
| (base)     | < 640                        | iPhone 375–430              | topo com o mês + **barra inferior**, `+` quadrado no centro                              | 1                                                                                  | 16     | 100%         |
| `sm`       | **40rem (640), sem mudança** | celular grande, paisagem    | igual                                                                                    | 1                                                                                  | 16     | 100%         |
| `md`       | 48rem (768)                  | **iPad retrato** 768/820    | **trilho de 80px** à esquerda com o `+` no topo; a barra inferior some                   | 1 + grade de 2 nas seções de baixo; 4 números numa linha                           | 24     | 1216px       |
| `lg`       | 64rem (1024)                 | **iPad paisagem** 1024/1180 | trilho de 80px                                                                           | **2 colunas**: o mês (1fr) e os compromissos (22rem); tabelas com todas as colunas | 24     | 1216px       |
| `xl`       | 80rem (1280)                 | notebook                    | **sidebar de 240px** com grupos e botão "Lançar" (atalho N); recolhe para o trilho (D96) | 2 colunas (1fr + 24rem)                                                            | 32     | 1216px       |
| `2xl`      | **90rem (1440)**             | desktop                     | sidebar                                                                                  | igual; as margens crescem, o conteúdo não                                          | 32     | 1216px       |

- **`sm` fica em 640px** (decisão PM + CTO: 179 usos no `src`). Se uma tela precisar de 480px, cria-se `--breakpoint-xs: 30rem` no `@theme`, sem redefinir o `sm`. Até agora nenhuma precisou, então o token não existe.
- **Giro do iPad:** retrato e paisagem usam o mesmo trilho; só a grade de conteúdo muda (1 → 2 colunas). Nenhuma tela trava a orientação.
- **Tabelas:** de 768px para cima, a lista de lançamentos vira tabela (Descrição, Meio, Situação, Valor), com a descrição como a coluna flexível mais larga. A partir de 1024px entra "De quem". Texto corrido fica em 65ch.
- **Lista + detalhe lado a lado** (D-UI-8): PR próprio depois do R2, com revisão do Arquiteto.
- **Sem rolagem lateral** em nenhuma faixa: `overflow-x: clip` no `html`/`body` (não quebra o `position: sticky`). Itens de grade com `min-width: 0`.

### Início

Ordem por faixa (U3 preservado; "Gastos do mês" volta para perto do topo a pedido do usuário, v1.2). **Decidido pelo usuário:** abaixo de 768px o painel vem logo depois dos Pendentes; não há alternativa em aberto. O HTML segue sempre a ordem do celular (leitura e Tab, WCAG 2.4.3); as colunas vêm da posição na grade, nunca de `order-*`.

| Faixa                   | Ordem                                                                                                                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| < 768 (375 / 390 / 430) | Saldo → Previsto → **Lembretes** → 4 números → régua → Pendentes (3, com "Paguei") → **Gastos do mês** → Cartões → Orçamentos → Últimos lançamentos                                      |
| 820 (iPad retrato)      | Saldo, **Lembretes**, 4 números e régua na largura toda; abaixo, **Pendentes e Gastos lado a lado** (Cartões e Orçamentos sob os Pendentes); Últimos lançamentos no fim, na largura toda |
| 1180 e 1440             | Coluna principal: Saldo → **Lembretes** → 4 números → régua → **Gastos do mês** → Últimos lançamentos. Coluna lateral: Pendentes → Cartões → Orçamentos → Benefícios → Empréstimos       |

**Lembretes (EDU-61).** Só no mês atual e só quando há o que avisar; sem nada, não ocupa espaço. Fica logo abaixo de "Previsto no fim do mês" (8px) e acima dos 4 números (16px). Uma `Sheet` com no máximo 3 linhas, nesta ordem: atrasadas (`Tag` `late`), vencem hoje (`today`) e faturas que vencem em até 3 dias (`neutral`). Título "Lembretes" só para leitor de tela; sem ícone, "Paguei", botão de fechar, toast, janela ou selo. Linhas de 56px (`min-h-14 py-1`), nome em 1 linha com reticências, valor como pendente (`<Amount direction="out" pending>`). Um item: a linha é o link, com `ChevronRight`. Vários: `<details>` nativo com a contagem ("2 contas e 1 fatura"), a soma e `ChevronDown`, que gira ao abrir; aberto, os itens ficam recuados com fio à esquerda, o vencimento mais antigo primeiro, com "venceu dd/mm" ou "vence dd/mm". Valores ocultos: `R$ ••••` em todo valor, inclusive a soma. Com 3 linhas em 375×667, os 4 números continuam na primeira tela.

### Painel "Gastos do mês"

Dados: só o que o Início já carrega (`monthlySpend` e `grossSpend` por categoria, `monthlySpend` dos 6 meses, `buildSlices`, `<Amount>`). Nenhuma chamada nova, nenhuma conta nova. A rosca e o Recharts saem do Início.

- **Seletor Mensal | Bruto (`ViewSwitch`):** os dois totais à vista, como duas abas-número (rótulo, total em `<Amount>` e a dica "saiu da conta" / "comprado no mês"). A escolhida tem fio de 3px em tinta embaixo e total em peso 600; na outra, rótulo em tinta 2 e total em tinta, peso 400 (tinta 2 em valor quer dizer previsto). `radiogroup`, alvo ≥ 72px, padrão **Mensal** (bate com o "Saiu"). Os `data-testid` `spend-monthly` e `spend-gross` ficam, um em cada aba. A troca é no cliente.
- **Por categoria (`BarList`):** as 5 maiores + "Outras", na ordem do ranking. Cada linha mostra nome, % e valor em texto, com barra de 6px proporcional à maior categoria, em tinta 2 ("Outras" em mudo). Linha inteira é link ≥ 48px para `/relatorios/categoria/<id>?mes=&visao=mensal|bruto&de=inicio`. `aria-live="polite"` na lista.
- **Saídas por mês (`ColumnChart`):** 6 colunas com base no zero; mês e valor curto ("4,4 mil") embaixo de cada uma. Escolhido em tinta cheia; os outros em mudo; mês futuro em contorno tracejado. A **média** é fio **contínuo** em tinta (tracejado quer dizer previsto), com o valor no cabeçalho. Desenho `aria-hidden`; alternativa em `<table>` e botão visível "Ver em tabela" (36px, alvo 46px).
- **Rodapé:** "Ver relatório do mês" (48px). "Economia com antecipação" continua como linha de texto sob os totais quando houver.
- **Vazio:** "Nenhum gasto lançado em dezembro." + "Lançar despesa", que abre o painel do `+`.
- **Largura:** quando o painel passa de 36rem (container query, não media query), lista e colunas ficam lado a lado, com um fio entre elas; abaixo disso, empilhadas. O mesmo componente serve na coluna estreita de 820, na principal de 1180/1440 e no Relatórios.

## 7. Navegação e shell

- **Um componente, três formas** (barra, trilho, sidebar), lendo os mesmos `NAV_ITEMS`.
  - Barra inferior: Início · Lançamentos · (+) · Relatórios · Mais.
  - Trilho: + · Início · Lançamentos · Relatórios · Cartões · Mais.
  - Sidebar: Lançar · Início · Lançamentos · Relatórios · Cartões · grupos Planejamento e Conta · Ajustes.
- **Item atual:** fio amarelo de 3px junto ao ícone (`--nav-indicator`, amarelo escurecido no claro) + rótulo em tinta e peso 600 + `aria-current="page"`. No trilho também ganha o fundo da folha; na sidebar, um bloco amarelo atrás do ícone. Na barra inferior, nada amarelo cheio além do `+`. No celular, as telas do "Mais" acendem o "Mais".
- **Trilho:** rótulo visível sob cada ícone (12px, `wdth 88%`), itens e `+` com ≥ 56px, `safe-area-inset-left`, cabe no iPhone grande deitado (844×390).
- **Tema:** no celular, o botão de tema sai do topo e vai para o menu do avatar ou para Ajustes (D-UI-6). A partir de 768 continua no topo.
- **O `+`:** quadrado amarelo de 48px. Abre o painel do `+` como sheet inferior no celular e como dialog a partir de 768×600.
- **Seletor de mês:** no topo. Centralizado no celular, à esquerda a partir de 768. Setas de 44×44. No celular o mês vai abreviado ("Nov 2026"), com o nome por extenso para o leitor de tela.
- **Olho (ocultar valores):** último controle do topo, na ponta direita, em todos os tamanhos; alvo de 44px, ícone de 20px. Visíveis: `Eye`, "Ocultar valores", sem borda. Ocultos: `EyeOff`, "Mostrar valores", fio de campo e fundo de folha. Sem amarelo, sem animação e sem `aria-pressed` (o rótulo já muda). A escolha fica no aparelho (cookie `finah-hide-values`). Janela ou folha que mostra ou pede dinheiro leva `money` no `DialogContent` ou no `SheetAction`: o mesmo olho à esquerda do X, com o título alinhado à esquerda e recuado.
- **Área (Finanças/Casa):** a marca "f" no topo do celular abre a troca de área (D81). A partir de 768 a troca vai para o trilho e para a sidebar.

## 8. Componentes base (R0b)

| Componente                | Regra                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `Button`                  | Principal: tinta invertida, raio 4, 44px. Secundário: borda de campo + tinta. Quieto: só texto em tinta 2. Destrutivo: `destructive`. Estados: padrão, hover, foco, ativo, desabilitado, carregando, erro, sucesso. Transição só de `background-color` e `color`, nunca `transition-all`. `btn-sm` tem 36px visíveis e 44px de alvo (pseudo-elemento).                                     |
| `Link em texto`           | Sublinhado de link em texto: cor do texto (`underline underline-offset-4`, sem `decoration-*`). Hover: `hover:decoration-2`. Vale para todo link reconhecido pelo texto sublinhado, inclusive com ícone que só ilustra (ex.: "ver fixo" com `Repeat`). Link com forma de botão em repouso usa `Button`. Nunca `decoration-rule-strong`: fio forte é detalhe decorativo, não pista de link. |
| `Amount`                  | Mesma API. `out` passa a tinta com "−"; `in` fica verde com "+"; pendente em tinta 2 (prop `pending`, só visual). Saldo negativo em `destructive` com a prop `balance`. Os `data-testid` (`kpi-*`) ficam.                                                                                                                                                                                  |
| `Figure`                  | Rótulo `text-sm` tinta 2 + valor `text-figure-m`, numa grade com fio. Substitui o `KpiLink` com ícone em círculo.                                                                                                                                                                                                                                                                          |
| `ListRow`                 | Ícone da categoria em quadrado vazado de 32px, título 16px/550, detalhe 13px tinta 2 com vírgulas (sem " · "), valor à direita.                                                                                                                                                                                                                                                            |
| `Sheet` de grupo          | Folha com borda de 1px e raio de 8px, linhas separadas por fio, link "Ver os 12 lançamentos" sublinhado. Nunca dentro de outro card.                                                                                                                                                                                                                                                       |
| `Tag`                     | 22px, raio 3. Aberta/previsto: tracejada. Paga/adiantado: texto com quadrado cheio de 8px. Vence hoje: amarelo cheio com texto em tinta. Atrasada: `destructive` cheio. Fechada / "Perto do limite": fio. Sempre com texto.                                                                                                                                                                |
| Quem lançou               | Inicial num quadrado de 18px (tinta) no canto do ícone da linha, com `aria-label="Lançado por …"`.                                                                                                                                                                                                                                                                                         |
| `Chip` de filtro          | 36px (alvo 44), raio 4. Ativo = cheio em tinta + `aria-pressed`.                                                                                                                                                                                                                                                                                                                           |
| `Input` / `MoneyInput`    | 44px, **16px no toque, inclusive no iPad** (`pointer-fine:text-sm` só com mouse/trackpad; sai o `md:text-sm`), borda `border-input` (≥ 3:1). Foco: anel de 2px em `ring`. Mantêm `data-hydrated="true"` e os `name`.                                                                                                                                                                       |
| `Meter`                   | Orçamentos (limite e previsto). Barra quadrada de 10px com borda `border-input`. Gasto: cheio em tinta. Perto do limite: tinta + tag "Perto do limite", sem amarelo. Passou: `destructive`. Previsto: segmento tracejado. Valores com centavos.                                                                                                                                            |
| `ViewSwitch`              | `options: {value, label, hint, amount}[]`, `value`, `onChange`. `role="radiogroup"`, setas do teclado trocam a opção, foco visível por dentro (`outline-offset: -2px`), escolhido = tinta + fio de 3px, sem amarelo.                                                                                                                                                                       |
| `BarList`                 | `items: {key, label, cents, pct, href?, tone?: 'default' \| 'other'}[]`, `maxCents`. Texto completo em cada linha; barra `aria-hidden`, 6px, raio 1px, largura = `cents / maxCents` (só estilo); linha-link ≥ 48px; `tone="other"` em mudo; ≥ 3:1 nos dois temas; sem animação de crescimento. Ranking (o `Meter` mostra limite).                                                          |
| `ColumnChart`             | `bars: {key, label, longLabel, cents, short, selected?, future?}[]`, `averageCents?`, `caption`. Base no zero; rótulo e valor curto sob a coluna; escolhido em tinta; futuro tracejado; média em fio contínuo; tabela embutida + "Ver em tabela"; desenho `aria-hidden`. `ViewSwitch`, `BarList` e `ColumnChart` são CSS puro, só tokens, sem Recharts e sem dependência nova.             |
| Régua do mês (R1)         | Abaixo dos 4 números e acima dos Pendentes, ≤ 40px. Grade de N dias (`monthEnd`). Passado: cheio em tinta 2. Futuro: contorno mudo. Hoje: amarelo. Marcas: quadrado vazado = a pagar; círculo verde = a receber; quadrado `destructive` = atrasada. Alvo = a régua inteira → `/resumo/previsto`, com `aria-label` em texto. Dados: `listPending` + `listInvoicesDue`.                      |
| Régua do ciclo (R3)       | Barra de 12px até o vencimento: hoje em amarelo, fecha em traço de tinta. Usa `closingDate`/`dueDate`; o início do ciclo depende de `previousClosingDate` (backend). Sem ele, a barra começa em "hoje".                                                                                                                                                                                    |
| `PageHeader`              | Voltar (link de 44px) + `h1` 23px + ação à direita.                                                                                                                                                                                                                                                                                                                                        |
| `Sheet`/`Dialog`          | Sheet inferior abaixo de `(min-width: 768px) and (min-height: 600px)`, dialog a partir daí (UX-10). Raio 8, `shadow-overlay`, safe-area e `--kb` (teclado). Esc fecha; o foco volta ao gatilho.                                                                                                                                                                                            |
| Vazio / carregando / erro | Vazio: frase do que entra ali + uma ação. Carregando: skeleton no formato das linhas. Erro: o que falhou + "Tentar de novo", sem stack trace nem erro cru de banco.                                                                                                                                                                                                                        |

**Onde estão (R0b):** `ui/button.tsx`, `ui/badge.tsx`, `ui/tag.tsx`, `ui/chip.tsx` (o gatilho do `FilterChip` usa `chipVariants`), `ui/figure.tsx` (`Figure`, `FigureGrid`), `ui/list-row.tsx` (`ListRow`, `ListGroup`), `ui/meter.tsx`, `ui/states.tsx` (`EmptyState`, `ListRowsSkeleton`), `errors/error-state.tsx`, `charts/view-switch.tsx`, `charts/bar-list.tsx`, `charts/column-chart.tsx`, `dates/day-label.ts` (`dayLabel`, D-UI-7) e `money/amount.tsx` (props `pending` e `balance`), todos em `src/components/`. A janela central usa a variante `dialog-wide:` do `globals.css` (UX-10).

**Ícones:** `lucide-react`, 20px (16 em linha), traço 1.75. Nunca dentro de círculo colorido; nunca emoji.

## 9. Movimento

- Só estado: 120ms (`duration-120`) e 200ms (`duration-200`), `ease-concreto` (`cubic-bezier(0.16,1,0.3,1)`), apenas `transform`, `opacity`, `background-color` e `color`.
- Sheet sobe em 200ms. Nada anima no carregamento da página.
- `prefers-reduced-motion: reduce`: regra global no `globals.css`; o estado muda na hora.

## 10. Acessibilidade, Safari iPhone/iPad, ponteiro e teclado

- **Contraste AA** nos dois temas (tabela da seção 4). Foco visível sempre (`:focus-visible`, 2px).
- **Alvos ≥ 44×44** (chips, "Paguei", setas do mês, "Desfazer"). **Inputs ≥ 16px.**
- **Safe-area** em todo elemento fixo (`env(safe-area-inset-*)`). `100dvh`, nunca `vh`.
- **Teclado virtual:** o campo em foco e o botão principal ficam acima do teclado (`--kb`).
- **Hover é extra, nunca o único meio:** extras de desktop só com a variante `pointer-fine:` (`(hover: hover) and (pointer: fine)`), nunca pela largura (iPad com trackpad é toque). Tooltip de gráfico abre também por toque e por foco.
- **Teclado:** Tab na ordem visual; Esc fecha sheet, dialog e menu.
- **Atalhos** (R0c): um listener só no shell, ignorado com foco em campo editável (input, textarea, select, `contenteditable`), com Ctrl/Alt/Meta, com painel aberto ou durante composição (`isComposing`); funciona em teclado ABNT2. Documentados em Ajustes.

| Tecla     | Ação                                 |
| --------- | ------------------------------------ |
| `N`       | Novo lançamento (abre o painel do +) |
| `/`       | Buscar em Lançamentos                |
| `[` / `]` | Mês anterior / próximo               |
| `V`       | Ocultar ou mostrar os valores        |
| `Esc`     | Fechar sheet, dialog ou menu         |

## 11. Vocabulário (UX-12 e canônico)

- "Lançar compra" na tela do cartão e na fatura (sai "Nova compra").
- "Falta pagar R$ X" na faixa do adiantamento; "Desfazer" com rótulo visível e alvo ≥ 44px.
- "Registrar parcelamento antigo" no lugar de "Parcelamento em andamento".
- "A pagar" / "A receber" no lugar de "Pendente" nas linhas e nos rótulos ("A pagar, vence 10/12"; a situação só aparece quando é exceção). "Pendentes" continua como nome da seção do Início.
- UX-8: conta paga antes do vencimento: "Paga antes do vencimento" na linha do pagamento e "Substituída pelo pagamento de dd/mm" na original, no lugar de "Antecipado" / "Pago antes". Só para contas; parcelas continuam com "Antecipar".
- Intocáveis: "Adiantar fatura", "Adiantado", "Falta pagar (até agora)", "Paguei", "Previsto", "Saiu" × "Saídas", "A pagar" / "A receber".
- Glossário (D100): na tela, o espaço de cada casal chama-se **"Família"** (no código, `household`); **"Casa"** continua sendo o módulo de estoque (`/casa`), nunca o espaço do casal.

## 12. Proibido (vale para todo PR)

- Degradê decorativo; vidro e desfoque decorativos; sombra difusa em folha.
- Card dentro de card; grade de cards iguais como estrutura da tela; ícone em círculo colorido.
- Rótulo em CAIXA ALTA espaçada; metadados com " · "; seta colada no texto do link; ponto de status sem texto.
- Emoji como ícone; "Olá/Bem-vindo de volta" acima dos números; textos vagos ("Tudo certo!").
- `transition: all`; animar `width/height/top/left`; cor ou `font-family` fora dos tokens.
- Número inventado: todo valor vem do servidor pelo `<Amount>` e pelos helpers.

## 13. Critérios de revisão de cada PR de tela

1. **Hallmark:** `sloplint.mjs <arquivos> --scope app --genre editorial --render --url http://localhost:3200/<rota>` com **0 FAIL**; REFLEX corrigido ou justificado. Resultado na descrição do PR.
2. **Impeccable:** `impeccable detect --json` sem achados em código novo; `critique` (UI) sem P0/P1 abertos.
3. **Capturas** `ui:shots` antes/depois em 375, 820, 1180 e 1440.
4. **Checklist:** contraste AA, foco, alvos de 44, inputs de 16px, sem rolagem lateral, safe-area, reduced-motion, vocabulário canônico intacto, "acceptance intocado".
5. **Só front-end:** nada em `src/server`, `src/domain`, `src/db`, `drizzle/`, `src/worker`, `src/importers`, `src/auth*`, `src/proxy.ts`, `src/lib/csp.ts`, `actions.ts`, `src/app/api`, `tests/acceptance`.
6. **Orçamento:** JS compartilhado ≤ +5% sobre a base da R0a (166 KB gzip); fonte num WOFF2 ≤ 120 KB.
