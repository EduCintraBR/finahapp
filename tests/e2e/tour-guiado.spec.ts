/**
 * Tour guiado (EDU-163) no celular. Cinco paradas na barra inferior; Próximo/Concluir, Voltar a partir da 2ª, Pular
 * tour até a 4ª, Esc pula; tocar fora não faz nada; a 200% de texto os botões quebram linha. Com o usuário do seed (já viu) o tour só abre por Ajustes, "Ver o
 * tour de novo", que não grava nada. O início automático e o "visto" (EDU-162) usam a Família nova da EDU-106.
 * Outras telas, temas e giro: `tour-telas.spec.ts`; iPad e desktop: `dispositivos/tour-*.spec.ts`.
 */
import { expect, test } from '@playwright/test';
import { e2eEnv } from './env';
import { waitHydrated } from './forms';
import { login } from './login';
import {
  addSecondPerson,
  createNewHouseholdTourPending,
  dropNewHousehold,
  makeTourPending,
  newPerson,
  secondPerson,
  tourState,
} from './primeiro-passo-seed';
import {
  expectNoTour,
  FIVE_STOPS,
  isSeenRequest,
  mainButton,
  openTour,
  stopTitle,
  tourCard,
  tourNotice,
  visibleTextLines,
  walkTour,
} from './tour';

test.describe('usuário que já viu', () => {
  test.beforeEach(async ({ page }) => {
    await login(page, e2eEnv.users.rodrigo);
  });

  test('o Início não abre o tour sozinho', async ({ page }) => {
    await page.goto('/');
    await expect(page.getByTestId('balance-main')).toBeVisible();
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
  });

  test('completo: cinco paradas, contador, Voltar, e Concluir fecha sem aviso', async ({ page }) => {
    const card = await openTour(page);
    await expect(card).toContainText('1 de 5');
    await expect(card.getByRole('button', { name: 'Voltar' })).toHaveCount(0);
    await expect(card.getByRole('button', { name: 'Próximo' })).toBeFocused();

    // tocar fora não pula nem fecha
    await page.mouse.click(5, 5);
    await expect(card.getByRole('heading', { name: 'Saldo e mês' })).toBeVisible();

    const titles = ['Novo lançamento', 'Lançamentos', 'Relatórios', 'Mais'];
    for (const [i, title] of titles.entries()) {
      await card.getByRole('button', { name: 'Próximo' }).click();
      await expect(card.getByRole('heading', { name: title })).toBeVisible();
      await expect(card).toContainText(`${i + 2} de 5`);
    }
    // última parada: sem "Pular tour" (Concluir faz o mesmo) e sem número no texto
    await expect(card.getByRole('button', { name: 'Pular tour' })).toHaveCount(0);
    await expect(card.getByText('Em Ajustes você vê este tour de novo.')).toBeVisible();

    await card.getByRole('button', { name: 'Voltar' }).click();
    await expect(card.getByRole('heading', { name: 'Relatórios' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Pular tour' })).toBeVisible();
    await card.getByRole('button', { name: 'Próximo' }).click();
    await card.getByRole('button', { name: 'Concluir' }).click();

    await expect(card).toHaveCount(0);
    await expect(page.getByTestId('tour-frame')).toHaveCount(0);
    await expect(page.getByText('Para ver de novo: Ajustes, Ver o tour de novo.')).toHaveCount(0);
  });

  test('a moldura acompanha o alvo: na parada Lançamentos fica em volta do botão da barra', async ({
    page,
  }) => {
    const card = await openTour(page);
    await card.getByRole('button', { name: 'Próximo' }).click();
    await card.getByRole('button', { name: 'Próximo' }).click();
    await expect(card.getByRole('heading', { name: 'Lançamentos' })).toBeVisible();
    const target = (await page.locator('[data-nav-form="bar"] [data-tour="lancamentos"]').boundingBox())!;
    const frame = page.getByTestId('tour-frame');
    await expect(async () => {
      const box = (await frame.boundingBox())!;
      expect(box.x).toBeLessThanOrEqual(target.x);
      expect(box.x + box.width).toBeGreaterThanOrEqual(target.x + target.width);
    }).toPass();
    // o cartão fica acima da barra
    const cardBox = (await card.boundingBox())!;
    expect(cardBox.y + cardBox.height).toBeLessThanOrEqual(target.y);
  });

  test('Pular tour fecha e mostra o aviso de como rever', async ({ page }) => {
    const card = await openTour(page);
    await card.getByRole('button', { name: 'Próximo' }).click();
    await card.getByRole('button', { name: 'Pular tour' }).click();
    await expect(card).toHaveCount(0);
    await expect(
      page.getByRole('status').filter({ hasText: 'Para ver de novo: Ajustes, Ver o tour de novo.' }),
    ).toBeVisible();
  });

  test('Esc pula, como Pular tour', async ({ page }) => {
    const card = await openTour(page);
    await page.keyboard.press('Escape');
    await expect(card).toHaveCount(0);
    await expect(page.getByText('Para ver de novo: Ajustes, Ver o tour de novo.')).toBeVisible();
  });

  test('tela baixa (375x560): a parada 1 destaca só o topo do saldo e o cartão cabe acima da barra', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 560 });
    const card = await openTour(page);
    await expect(page.getByTestId('tour-frame')).toHaveAttribute('data-compact', '');
    const navTop = (await page.locator('[data-nav-form="bar"]').boundingBox())!.y;
    await expect(async () => {
      const box = (await card.boundingBox())!;
      expect(box.y + box.height).toBeLessThanOrEqual(navTop);
    }).toPass();
    await expect(card.getByRole('button', { name: 'Próximo' })).toBeInViewport({ ratio: 1 });
  });

  test('texto a 200%: os botões quebram linha e ficam inteiros na tela em todas as paradas', async ({
    page,
  }) => {
    const card = await openTour(page);
    await page.addStyleTag({ content: 'html { font-size: 200% }' });
    const next = card.getByRole('button', { name: 'Próximo' });
    // parada 1: o cartão sobe por cima do saldo; pelo menos duas linhas do texto ficam à vista
    await expect(async () => expect(await visibleTextLines(card)).toBeGreaterThanOrEqual(2)).toPass();
    // os botões ficam fora da rolagem do texto: sempre inteiros na tela, sem rolar nada
    for (const title of ['Saldo e mês', 'Novo lançamento', 'Lançamentos', 'Relatórios']) {
      await expect(card.getByRole('heading', { name: title })).toBeVisible();
      await expect(next).toBeInViewport({ ratio: 1 });
      if (title !== 'Saldo e mês') {
        await expect(card.getByRole('button', { name: 'Voltar' })).toBeInViewport({ ratio: 1 });
      }
      await next.click();
    }
    await expect(card.getByRole('heading', { name: 'Mais' })).toBeVisible();
    await expect(card.getByRole('button', { name: 'Concluir' })).toBeInViewport({ ratio: 1 });
  });

  test('texto a 200% em tela baixa (375x560): o texto aparece em todas as paradas, com Próximo à vista', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 375, height: 560 });
    const card = await openTour(page);
    await page.addStyleTag({ content: 'html { font-size: 200% }' });
    for (const title of ['Saldo e mês', 'Novo lançamento', 'Lançamentos', 'Relatórios', 'Mais']) {
      const main = card.getByRole('button', { name: title === 'Mais' ? 'Concluir' : 'Próximo' });
      await expect(card.getByRole('heading', { name: title })).toBeInViewport({ ratio: 1 });
      // em Mais o 1º parágrafo tem uma linha só ("Em Mais ficam:")
      const lines = title === 'Mais' ? 1 : 2;
      await expect(async () => expect(await visibleTextLines(card)).toBeGreaterThanOrEqual(lines)).toPass();
      await expect(main).toBeInViewport({ ratio: 1 });
      if (title !== 'Mais') await main.click();
    }
    // Voltar rola com o texto: continua ao alcance, e a parada seguinte começa do alto com o foco em Próximo
    await card.getByRole('button', { name: 'Voltar' }).click();
    await expect(card.getByRole('heading', { name: 'Relatórios' })).toBeInViewport({ ratio: 1 });
    await expect(card.getByRole('button', { name: 'Próximo' })).toBeFocused();
  });

  test('texto a 200% em tela baixa: quem usa só o teclado rola o texto até o fim', async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 560 });
    const card = await openTour(page);
    await page.addStyleTag({ content: 'html { font-size: 200% }' });
    const text = card.getByRole('region', { name: 'Saldo e mês' });
    await expect(text).toBeVisible();
    await expect(card.getByRole('button', { name: 'Próximo' })).toBeFocused();
    await page.keyboard.press('Tab'); // do último volta ao primeiro: a faixa do texto
    await expect(text).toBeFocused();
    await expect(async () => {
      await page.keyboard.press('PageDown');
      expect(await text.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop)).toBeLessThan(2);
    }).toPass();
    await page.keyboard.press('Tab');
    await expect(card.getByRole('button', { name: 'Pular tour' })).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(card).toHaveCount(0);
  });
});

test.describe('pessoa nova', () => {
  test.beforeAll(() => createNewHouseholdTourPending());
  test.afterAll(dropNewHousehold);

  test('depois do "Vamos começar" o tour abre sozinho, esconde Primeiros passos e não volta', async ({
    page,
  }) => {
    await login(page, newPerson, { heading: 'Vamos começar' });
    // "Vamos começar" vem antes do tour
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
    await waitHydrated(page.getByLabel('Saldo na conta'));
    await page.getByLabel('Saldo na conta').pressSequentially('000');
    await page.getByRole('button', { name: 'Salvar saldo' }).click();

    const card = page.getByTestId('tour-card');
    await expect(card.getByRole('heading', { name: 'Saldo e mês' })).toBeVisible();
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeHidden();
    await card.getByRole('button', { name: 'Pular tour' }).click();
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();

    // o Voltar do navegador reaproveita a tela guardada (que ainda diz "abrir"): o tour não abre de novo
    await page.locator('[data-nav-form="bar"] [data-tour="lancamentos"]').click();
    await page.waitForURL((url) => url.pathname === '/lancamentos');
    await page.goBack();
    await page.waitForURL((url) => url.pathname === '/');
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();
    await expectNoTour(page);
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();

    // pular conta como visto: ao voltar ao Início, não abre de novo
    await page.reload();
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();
    await expect(page.getByTestId('tour-card')).toHaveCount(0);
  });

  // daqui em diante a Família já informou o saldo: o tour é a primeira coisa do Início
  test('o "visto" grava na parada 1, uma vez só; rever não grava nada', async ({ page }) => {
    await makeTourPending();
    let posts = 0;
    page.on('request', (r) => isSeenRequest(r) && posts++);
    await login(page, newPerson, { heading: 'Saldo e mês' });
    // gravou antes de qualquer botão
    await expect.poll(async () => (await tourState(newPerson)).seenAt).not.toBeNull();
    await walkTour(page, FIVE_STOPS);
    await mainButton(page).click();
    await expect(tourCard(page)).toHaveCount(0);
    expect(posts).toBe(1);

    const before = await tourState(newPerson);
    await openTour(page);
    await walkTour(page, FIVE_STOPS);
    await mainButton(page).click();
    await expect(tourCard(page)).toHaveCount(0);
    expect(posts, 'rever não chama a gravação').toBe(1);
    expect(await tourState(newPerson)).toEqual(before);
  });

  test('falha ao gravar o "visto": o tour segue e tenta de novo na parada seguinte', async ({ page }) => {
    await makeTourPending();
    let posts = 0;
    await page.route(
      (url) => url.pathname === '/',
      async (route) => {
        if (!isSeenRequest(route.request())) return route.fallback();
        posts++;
        return posts <= 2 ? route.abort() : route.continue();
      },
    );
    const failed = () => page.waitForEvent('requestfailed', isSeenRequest);

    const first = failed();
    await login(page, newPerson, { heading: 'Saldo e mês' });
    await first;
    const second = failed();
    await mainButton(page).click();
    await expect(stopTitle(page, 'Novo lançamento')).toBeVisible();
    await second;
    expect((await tourState(newPerson)).seenAt).toBeNull();
    // nenhuma mensagem: só o cartão do tour na tela
    await expect(page.getByRole('dialog')).toHaveCount(1);

    await mainButton(page).click();
    await expect(stopTitle(page, 'Lançamentos')).toBeVisible();
    await expect.poll(async () => (await tourState(newPerson)).seenAt).not.toBeNull();
    await mainButton(page).click();
    await expect(stopTitle(page, 'Relatórios')).toBeVisible();
    expect(posts, 'gravou: não tenta mais').toBe(3);
  });

  test('nenhuma parada na tela: o tour não abre e não grava o "visto"', async ({ page }) => {
    await makeTourPending();
    // sem caixa para o tour, mas com o conteúdo à vista: "Primeiros passos" mora dentro da marca do saldo
    await page.addInitScript(() =>
      document.addEventListener('DOMContentLoaded', () => {
        const style = document.createElement('style');
        style.textContent = '[data-tour] { display: contents !important }';
        document.head.append(style);
      }),
    );
    await login(page, newPerson);
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();
    await expectNoTour(page);
    expect((await tourState(newPerson)).seenAt).toBeNull();
  });

  test('troca de pessoa na mesma aba: quem ainda não viu tem o próprio tour; quem já viu, não', async ({
    page,
  }) => {
    await addSecondPerson();
    await makeTourPending();
    const signOut = async () => {
      // só por links: uma carga de página apagaria a memória da aba, que é o que se prova aqui
      await page.locator('[data-nav-form="bar"] [data-tour="mais"]').click();
      await page.getByRole('main').getByRole('link', { name: 'Ajustes' }).click();
      await page.getByRole('button', { name: 'Sair', exact: true }).click();
      await page.waitForURL((url) => url.pathname === '/login');
    };

    await login(page, newPerson, { heading: 'Saldo e mês' });
    await page.evaluate(() => Object.assign(window, { sameTab: true }));
    await page.keyboard.press('Escape');
    await expect(tourNotice(page)).toBeVisible();
    await signOut();

    await login(page, secondPerson, { goto: false, heading: 'Saldo e mês' });
    await expect.poll(async () => (await tourState(secondPerson)).seenAt).not.toBeNull();
    await page.keyboard.press('Escape');
    await expect(tourCard(page)).toHaveCount(0);
    await signOut();

    await login(page, newPerson, { goto: false });
    await expect(page.getByRole('region', { name: 'Primeiros passos' })).toBeVisible();
    await expectNoTour(page);
    expect(await page.evaluate(() => 'sameTab' in window), 'a página nunca recarregou').toBe(true);
  });
});
