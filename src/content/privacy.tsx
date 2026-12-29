/**
 * Conteúdo da página pública /privacy: texto, contato e data ficam só aqui. Mudou o texto, mude a data.
 * Cada afirmação precisa valer no código e no servidor; nada de nome, email pessoal ou detalhe de infraestrutura.
 */
import type { ReactNode } from 'react';
import type { ISODate } from '@/domain/dates';

export const PRIVACY_CONTACT = 'contato@finahapp.com';

export const PRIVACY_UPDATED_AT: ISODate = '2026-12-24';

export const PRIVACY_INTRO =
  'O Finah é um app de controle financeiro de uso privado, feito para famílias. Não tem cadastro aberto: só entra quem recebeu uma conta. Esta página explica, sem enrolação, quais dados o Finah guarda, onde ficam e quem pode ver. Quando falamos do "responsável", é a pessoa que cuida do Finah e do servidor onde ele roda.';

/** `id` é a âncora da seção (`/privacy#google-drive`): não mude depois de publicada. */
export const PRIVACY_SECTIONS: { id: string; title: string; body: ReactNode }[] = [
  {
    id: 'guarda',
    title: 'O que o Finah guarda',
    body: (
      <>
        <p>
          O que as pessoas com conta lançam ou importam, e o que o app precisa para funcionar. O Finah não se
          conecta ao seu banco.
        </p>
        <ul>
          <li>
            <strong>Sua conta:</strong> nome, e-mail e senha. No banco de dados, a senha fica guardada só como
            uma versão embaralhada, que não dá para desfazer.
          </li>
          <li>
            <strong>Verificação em duas etapas:</strong> o código secreto do seu aplicativo autenticador,
            guardado cifrado, e os códigos de recuperação, guardados só embaralhados.
          </li>
          <li>
            <strong>Suas finanças:</strong> contas e saldos, lançamentos, cartões, faturas e parcelas,
            empréstimos, benefícios, orçamentos e observações. Do cartão ficam o apelido, o emissor e os
            quatro últimos dígitos, e o nome do titular quando o cartão é adicional. O número completo, a
            validade e o código de segurança não ficam. No cadastro da conta de banco ficam o nome e o saldo,
            sem agência nem número.
          </li>
          <li>
            <strong>Itens da casa:</strong> produtos e estoque, inclusive remédios (nome, princípio ativo e
            dose), e os nomes das pessoas e dos bichos da casa a quem cada item pertence.
          </li>
          <li>
            <strong>Extratos importados:</strong> o arquivo não é guardado. Ficam o nome do arquivo e as
            linhas lidas (data, valor e descrição). A descrição vem do seu banco e pode trazer dados de outras
            pessoas, como nome, parte do CPF ou do CNPJ, banco, agência e conta de quem enviou ou recebeu um
            Pix.
          </li>
          <li>
            <strong>Histórico de alterações:</strong> quem mudou o quê e quando, com os valores de antes e
            depois.
          </li>
          <li>
            <strong>Registros técnicos do servidor:</strong> o servidor anota o que acontece, e isso ajuda a
            achar defeitos. Esses registros podem conter dados como o e-mail e, quando algo dá erro, trechos
            do que estava sendo feito. Quem os lê está explicado em{' '}
            <a href="#compartilhamento">&quot;Com quem compartilhamos&quot;</a>. Para limitar tentativas de
            entrada, o app usa o endereço IP e o e-mail de quem tenta entrar. As tentativas que falham são
            contadas por pouco tempo e não são gravadas no banco de dados. Os registros do servidor também
            podem conter o endereço IP.
          </li>
        </ul>
      </>
    ),
  },
  {
    id: 'uso',
    title: 'Para que usamos',
    body: (
      <p>
        Só para o Finah funcionar: mostrar o mês, o que vence, os cartões, os orçamentos e a casa, manter o
        histórico e achar defeitos. Não usamos seus dados para publicidade e não os vendemos.
      </p>
    ),
  },
  {
    id: 'onde-ficam',
    title: 'Onde ficam os dados',
    body: (
      <p>
        Em um servidor alugado de uma empresa de hospedagem. O banco de dados fica nesse servidor. A conexão
        entre o seu aparelho e o Finah usa HTTPS. Quem administra o servidor consegue acessar os dados.
        Trechos dos registros técnicos podem ser processados fora dele, como explicado em{' '}
        <a href="#compartilhamento">&quot;Com quem compartilhamos&quot;</a>.
      </p>
    ),
  },
  {
    id: 'cookies',
    title: 'Cookies e o que fica no seu aparelho',
    body: (
      <>
        <p>
          Usamos cookies só para você terminar o cadastro, entrar, continuar logado e, se você quiser,
          esconder os valores na tela ou dispensar os primeiros passos:
        </p>
        <ul>
          <li>
            <strong>Terminar o cadastro:</strong> aparece depois que você cria a conta com o convite, ou
            quando entra e a verificação em duas etapas ainda não foi ligada. Serve para ligar a verificação
            em duas etapas. Dura até 30 minutos e não se renova.
          </li>
          <li>
            <strong>Esperar a Família ficar pronta:</strong> aparece depois da senha e do código. Serve para
            guardar os códigos de recuperação, se ainda faltar, e para a tela de espera avançar ou tentar de
            novo. Dura até 30 minutos e não se renova.
          </li>
          <li>
            <strong>Sessão:</strong> mantém você logado. Dura até 30 dias e se renova quando você abre ou
            recarrega o app.
          </li>
          <li>
            <strong>Proteção do formulário:</strong> ajuda a impedir que outro site envie algo em seu nome.
          </li>
          <li>
            <strong>Endereço de retorno:</strong> ajuda o login a voltar para o Finah.
          </li>
          <li>
            <strong>Ocultar valores:</strong> só existe se você escolher esconder os valores. Lembra essa
            escolha neste navegador por até 1 ano desde a última vez que você abriu ou recarregou o app, mesmo
            depois que você sai da conta, e é apagado quando você volta a mostrar os valores. Não guarda
            nenhum valor.
          </li>
          <li>
            <strong>Primeiros passos:</strong> só existe para quem acabou de criar a Família, se você tocar em
            &quot;Agora não&quot; ou &quot;Dispensar&quot; no Início. Lembra essa escolha neste navegador por
            até 30 dias, ou até você sair da conta. Guarda só a escolha, e nenhum valor.
          </li>
        </ul>
        <p>A proteção do formulário e o endereço de retorno podem ser gravados mesmo antes de você entrar.</p>
        <p>
          Para entrar, além da senha, o Finah exige o código da verificação em duas etapas. Em Ajustes,
          &quot;Sair de todos os aparelhos&quot; encerra as suas sessões abertas.
        </p>
        <p>
          Não há cookie de anúncio, de rastreamento nem de estatística. No seu aparelho ficam também o tema
          (claro ou escuro), se o menu lateral está aberto e uma cópia dos arquivos do próprio app para abrir
          mais rápido. Nada disso tem seus lançamentos.
        </p>
      </>
    ),
  },
  {
    id: 'google-drive',
    title: 'Backup e cópia no Google Drive',
    body: (
      <>
        <p>Uma vez por dia, e antes de cada atualização do app, o Finah faz uma cópia do banco de dados.</p>
        <ul>
          <li>
            <strong>No servidor:</strong> a cópia fica em um arquivo que só quem administra o servidor
            consegue abrir. Ela não tem a cifra extra da cópia do Drive.
          </li>
          <li>
            <strong>No Google Drive:</strong> uma segunda cópia vai para o Google Drive do responsável. As
            cópias que o Finah envia hoje são cifradas antes de sair do servidor. Cifrar é embaralhar o
            arquivo com uma chave: sem a chave, ele não pode ser lido, nem pelo Google.
          </li>
          <li>
            <strong>Permissão do Drive:</strong> o acesso ao Google Drive é usado para guardar as cópias
            cifradas do backup e apagar as antigas, na conta do responsável.
          </li>
          <li>
            <strong>Limpeza no Drive:</strong> na pasta de cada banco de dados, o Finah apaga sozinho as
            cópias com mais de 60 dias. As 7 mais novas sempre ficam, mesmo depois desse prazo. O que ele
            apaga não passa pela lixeira do Drive. As cópias feitas antes da separação por Família ficam fora
            dessa limpeza até o responsável apagá-las.
          </li>
        </ul>
        <p>
          A autorização para usar o Drive é dada pelo responsável, na conta dele. As outras pessoas que usam o
          Finah não entram com Google, e o app não tem acesso às contas Google delas.
        </p>
      </>
    ),
  },
  {
    id: 'compartilhamento',
    title: 'Com quem compartilhamos',
    body: (
      <ul>
        <li>
          <strong>Entre quem tem conta:</strong> as pessoas da mesma Família que têm conta no Finah veem os
          mesmos dados.
        </li>
        <li>
          <strong>Fora do app:</strong> não vendemos seus dados. Hoje, o próprio app não envia seus dados a
          serviços de anúncio, de estatística, de e-mail ou de mensagens, e não carrega rastreadores de outros
          sites. Os registros técnicos são tratados no item seguinte.
        </li>
        <li>
          <strong>Para achar defeitos:</strong> a pessoa responsável e quem a ajuda a manter o app leem os
          registros técnicos do servidor, com ajuda de ferramentas de inteligência artificial. Trechos desses
          registros, que podem conter dados pessoais, podem ser processados por serviços externos de
          inteligência artificial.
        </li>
        <li>
          <strong>Empresas que guardam seus dados, por necessidade:</strong> a de hospedagem, onde ficam o
          banco e as cópias do servidor, e o Google, que guarda a cópia cifrada do banco inteiro.
        </li>
      </ul>
    ),
  },
  {
    id: 'prazo',
    title: 'Por quanto tempo ficam',
    body: (
      <ul>
        <li>
          <strong>No app:</strong> o Finah não apaga seus dados por prazo. Eles ficam guardados até um pedido
          de exclusão ser atendido, mesmo que você pare de usar o app. A exceção é o cadastro que não foi
          terminado. Ele é apagado se você não ligar a verificação em duas etapas em até 72 horas depois de
          usar o convite, ou não confirmar que guardou os códigos de recuperação em até 72 horas depois de
          ligar a verificação ou de gerar códigos novos.
        </li>
        <li>
          <strong>Ao excluir algo no app:</strong> um lançamento excluído, ou um item arquivado, some das
          telas, mas continua guardado no sistema e no histórico. Ele também continua nas cópias de backup.
        </li>
        <li>
          <strong>Cópias no servidor:</strong> fica um número limitado das cópias mais recentes. As mais
          antigas são apagadas sozinhas. As cópias feitas antes da separação por Família ficam fora dessa
          limpeza até o responsável apagá-las.
        </li>
        <li>
          <strong>Cópias no Google Drive:</strong> na pasta de cada banco de dados, as cópias com mais de 60
          dias são apagadas sozinhas, e as 7 mais novas sempre ficam. Por isso, um dado que saiu do banco
          ainda pode existir em cópias antigas. As cópias feitas antes da separação por Família ficam fora
          dessa limpeza até o responsável apagá-las.
        </li>
        <li>
          <strong>Registros técnicos:</strong> o servidor os guarda e os apaga automaticamente em rodízio, por
          tamanho ou por tempo, sem prazo fixo garantido. Também não prometemos prazo para os trechos
          processados por serviços externos de inteligência artificial.
        </li>
      </ul>
    ),
  },
  {
    id: 'contato',
    title: 'Como pedir acesso ou exclusão',
    body: (
      <>
        <p>
          <strong>Baixar parte dos seus dados:</strong> o app tem três arquivos CSV (planilha), no botão
          Baixar CSV. Eles seguem os filtros escolhidos na tela. Quando há duas pessoas na Família, podem
          trazer dados das duas. Guarde os arquivos em lugar seguro: eles não têm senha.
        </p>
        <ul>
          <li>
            <strong>Lançamentos:</strong> um mês de cada vez, com os lançamentos das contas, como o pagamento
            da fatura, inclusive o que ainda falta pagar ou receber e os atrasados de meses anteriores. Não
            traz as compras no cartão de crédito, uma a uma, o que foi lançado no cartão de benefícios, nem o
            campo Observações.
          </li>
          <li>
            <strong>Gasto por categoria, em Relatórios:</strong> a soma dos gastos de um mês em cada
            categoria, contando cartão de crédito e cartão de benefícios. Não traz cada compra.
          </li>
          <li>
            <strong>Evolução, em Relatórios:</strong> a soma dos gastos de cada mês, nos 12 meses até o mês
            escolhido, contando cartão de crédito e cartão de benefícios. Não traz cada compra nem a divisão
            por categoria.
          </li>
        </ul>
        <p>
          Esses arquivos não são uma cópia completa dos seus dados. Ficam de fora, por exemplo, os cadastros
          de contas de banco, cartões, empréstimos e fixos, e os seus dados de acesso. O app também ainda não
          exclui a conta. Para o resto, o pedido é feito à mão: escreva para{' '}
          <a href={`mailto:${PRIVACY_CONTACT}`}>{PRIVACY_CONTACT}</a> e diga o que você quer: ver os dados que
          o Finah guarda sobre você, corrigi-los ou pedir a exclusão da sua conta. Não envie senha nem código
          da verificação. O responsável analisa o pedido e responde. A mensagem que você enviar fica guardada
          no serviço de e-mail que mantém esse endereço.
        </p>
        <p>
          Uma exclusão no banco do servidor não apaga na hora as cópias de backup que já existem nem os
          registros técnicos. As cópias saem quando as antigas são apagadas, no servidor e no Drive, como
          explicado em <a href="#prazo">&quot;Por quanto tempo ficam&quot;</a>. As cópias feitas antes da
          separação por Família ficam fora dessa limpeza até o responsável apagá-las.
        </p>
      </>
    ),
  },
  {
    id: 'mudancas',
    title: 'Se isto mudar',
    body: <p>Se alguma coisa mudar, atualizamos esta página e a data no topo.</p>,
  },
];
