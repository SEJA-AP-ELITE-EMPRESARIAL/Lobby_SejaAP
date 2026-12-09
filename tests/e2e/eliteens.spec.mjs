/**
 * Ponta a ponta do Eliteens (TSK-1840): o index.html de verdade no Chromium, o
 * backend local e o Conecta falso (`apoio/conecta_falso.py`), que aqui só serve o
 * login: o Eliteens não pergunta nada ao Conecta, e o teste confere isso. Rodar
 * com `rodar-e2e.sh eliteens.spec.mjs`, que sobe tudo.
 *
 * Os webhooks do n8n (o CEP e o da venda) são respondidos pelo próprio teste, no
 * navegador (`page.route`): nada sai para o n8n de verdade. O papel do n8n na
 * validação é o teste chamando o `/api/venda/validar` do backend local.
 *
 * O "Como confirmo" da tarefa, passo a passo:
 * 1. Produtos mostra o card do Eliteens, sem preço;
 * 2. cada etapa, com nada preenchido, não avança e diz o que falta;
 * 3. participante de 15 anos, sem RG, mesmo endereço, turma ELT-2027-01 em
 *    01/02/2027, boleto em 12× de um total de R$ 6.564,00 com dia 10 → o Resumo
 *    mostra R$ 547,00 por parcela e Instagram "Não";
 * 5. o "Finalizar" travado, com o aviso: o ELITEENS_SEND_WEBHOOK_URL está vazio
 *    nesta entrega, e nada vai ao n8n;
 * 6. com uma URL de teste posta no index.html só dentro do navegador do teste
 *    (o segundo teste), o POST é o JSON combinado com o n8n, chave a chave, mais
 *    o comprovante; o /api/venda/validar aceita a venda e recusa o pagamento
 *    adulterado (`valores_adulterados`) e o que não fecha (`valores_invalidos`).
 * O passo 4 (o payload do teste de front) é o tests/front/eliteens.test.mjs.
 *
 * E o celular (390 px): a outra ponta do formulário, com o endereço próprio do
 * participante (a busca do CEP dele), RG, Instagram "Sim" e cartão à vista.
 *
 * Pessoas, CPFs e e-mails são inventados (CPF de dígito válido, e-mail em
 * exemplo.invalid). Os prints vão para tests/e2e/prints-da-rodada/ (fora do git),
 * ou para `E2E_PRINTS`.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

const CONECTA = process.env.E2E_CONECTA;
const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const PRINTS = `${resolve(RAIZ, process.env.E2E_PRINTS || 'tests/e2e/prints-da-rodada')}/`;
const EMAIL = 'carla@e2e.sejaap.com.br';
// O `LOBBY_N8N_TOKEN` do `apoio/settings_e2e.py`.
const N8N = 'token-do-n8n-do-e2e';
// O webhook de mentira do segundo teste: só existe no navegador do teste.
const WEBHOOK_DE_TESTE = 'https://n8n.sejaap.com.br/webhook/eliteens-do-e2e';
const LINHA_DO_WEBHOOK = "const ELITEENS_SEND_WEBHOOK_URL = '';";

const CONTRATANTE = {
  nome: 'Renata Fagundes Albuquerque', cpf: '706.931.988-69', rg: '4.123.456',
  estadoCivil: 'casado(a)', profissao: 'Arquiteta',
  email: 'renata.albuquerque@exemplo.invalid', telefone: '48998761234',
};
const PARTICIPANTE = {
  nome: 'Caio Fagundes Albuquerque', cpf: '836.507.908-90',
  email: 'caio.albuquerque@exemplo.invalid', telefone: '48991234567',
};
// Um CPF válido a mais, para o participante do celular.
const OUTRO_CPF = '390.180.022-08';

/** AAAA-MM-DD no fuso do navegador do teste. */
function iso(data) {
  const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Sao_Paulo', year: 'numeric', month: '2-digit', day: '2-digit' })
    .formatToParts(data);
  const parte = (tipo) => p.find((x) => x.type === tipo).value;
  return `${parte('year')}-${parte('month')}-${parte('day')}`;
}
// Quinze anos e um mês atrás: 15 anos completos em qualquer dia em que o teste rode.
const NASCIMENTO = (() => {
  const d = new Date();
  d.setUTCFullYear(d.getUTCFullYear() - 15);
  d.setUTCDate(d.getUTCDate() - 30);
  return iso(d);
})();
const dmy = (data) => data.split('-').reverse().join('/');

mkdirSync(PRINTS, { recursive: true });

/**
 * O n8n de mentira, no navegador: o CEP responde o endereço inventado, e o
 * webhook de teste do Eliteens guarda o POST e responde como o n8n. Qualquer
 * outro endereço do n8n é abortado — nada vai ao de verdade.
 */
async function n8nFalso(page) {
  const vendas = [];
  const outros = [];
  const cors = {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'content-type',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
  };
  const json = (route, corpo) => route.fulfill({
    status: 200, headers: cors, contentType: 'application/json', body: JSON.stringify(corpo),
  });
  await page.route('https://n8n.sejaap.com.br/**', async (route) => {
    const pedido = route.request();
    const caminho = new URL(pedido.url()).pathname;
    if (pedido.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (caminho === '/webhook/busca-cep') {
      const { cep } = pedido.postDataJSON() || {};
      if (String(cep).replace(/\D/g, '') === '88015200') {
        return json(route, { logradouro: 'Rua Felipe Schmidt', bairro: 'Centro', localidade: 'Florianópolis', uf: 'SC', cep: '88015-200' });
      }
      return json(route, { logradouro: 'Rua das Acácias', bairro: 'Centro', localidade: 'Florianópolis', uf: 'SC', cep: '88010-400' });
    }
    if (caminho === new URL(WEBHOOK_DE_TESTE).pathname) {
      vendas.push(pedido.postDataJSON());
      return json(route, { received: true });
    }
    outros.push(`${pedido.method()} ${pedido.url()}`);
    return route.abort();
  });
  return { vendas, outros };
}

/**
 * O index.html com o webhook de teste no lugar da URL vazia — só nesta página,
 * no navegador: o arquivo não muda. Se a linha não estiver lá, o teste para.
 */
async function comWebhookDeTeste(page) {
  await page.route((url) => url.pathname === '/' || url.pathname === '/index.html', async (route) => {
    const resposta = await route.fetch();
    const html = await resposta.text();
    if (!html.includes(LINHA_DO_WEBHOOK)) throw new Error('A linha do ELITEENS_SEND_WEBHOOK_URL vazio não está no index.html.');
    return route.fulfill({
      response: resposta,
      body: html.replace(LINHA_DO_WEBHOOK, `const ELITEENS_SEND_WEBHOOK_URL = '${WEBHOOK_DE_TESTE}';`),
    });
  });
}

// O card da categoria pelo nome exato: "Produtos" também está em "6 produtos".
const categoria = (page, nome) => page.locator('button.cat-card').filter({ has: page.getByText(nome, { exact: true }) });

async function entrar(page) {
  await page.goto('/');
  await page.getByLabel('E-mail').fill(EMAIL);
  await page.getByLabel('Senha').fill('senha-do-e2e');
  await page.locator('form button[type=submit]').click();
  await expect(categoria(page, 'Produtos')).toBeVisible({ timeout: 30 * 1000 });
}

const continuar = (page) => page.getByRole('button', { name: /Continuar/ }).click();
const faltas = (page) => page.locator('[data-faltas] li');
const etapa = (page, titulo) => expect(page.getByRole('heading', { name: titulo, exact: true })).toBeVisible();
const cardDoEliteens = (page) => page.locator('button.prod-row', { hasText: 'Eliteens' });
const finalizar = (page) => page.getByRole('button', { name: /Finalizar cadastro/ });

async function abrirEliteens(page) {
  await categoria(page, 'Produtos').click();
  await cardDoEliteens(page).click();
  await continuar(page);
  await etapa(page, 'Dados do contratante');
}

async function contratante(page) {
  await page.locator('#elt-nome').fill(CONTRATANTE.nome);
  await page.locator('#elt-cpf').fill(CONTRATANTE.cpf);
  await page.locator('#elt-estado-civil').selectOption(CONTRATANTE.estadoCivil);
  await page.locator('#elt-profissao').fill(CONTRATANTE.profissao);
  await page.locator('#elt-rg').fill(CONTRATANTE.rg);
  await page.locator('#elt-email').fill(CONTRATANTE.email);
  await page.locator('#elt-telefone').fill(CONTRATANTE.telefone);
  await page.locator('#elt-cep').fill('88010400');
  await page.getByRole('button', { name: 'Buscar endereço pelo CEP', exact: true }).click();
  await expect(page.locator('#elt-cidade')).toHaveValue('Florianópolis');
  await page.locator('#elt-numero').fill('210');
  await page.locator('#elt-complemento').fill('Apto 302');
}

// O participante do "Como confirmo": 15 anos, sem RG, mesmo endereço.
async function participante(page, cpf = PARTICIPANTE.cpf) {
  await etapa(page, 'Participante');
  await page.locator('#elt-par-nome').fill(PARTICIPANTE.nome);
  await page.locator('#elt-par-cpf').fill(cpf);
  await page.locator('#elt-par-nascimento').fill(NASCIMENTO);
  await page.locator('#elt-par-email').fill(PARTICIPANTE.email);
  await page.locator('#elt-par-telefone').fill(PARTICIPANTE.telefone);
}

async function turma(page) {
  await etapa(page, 'Turma');
  // Digitado em minúsculas: a tela põe em maiúsculas.
  await page.locator('#elt-turma-codigo').fill('elt-2027-01');
  await expect(page.locator('#elt-turma-codigo')).toHaveValue('ELT-2027-01');
  await page.locator('#elt-turma-inicio').fill('2027-02-01');
}

// Boleto parcelado em 12×, dia 10, R$ 6.564,00, o primeiro em 10/02/2027.
async function boletoEm12(page) {
  await etapa(page, 'Pagamento');
  await page.locator('#elt-valor').fill('6.564,00');
  await page.getByRole('button', { name: /Boleto parcelado/ }).click();
  await page.locator('#elt-parcelas').selectOption('12');
  await page.locator('#elt-dia').selectOption('10');
  await page.locator('#elt-vencimento').fill('2027-02-10');
}

/** O papel do n8n: confere o comprovante da venda no backend do Lobby. */
async function validar(request, venda, valores = venda.comprovante_valores) {
  const r = await request.post('/api/venda/validar', {
    headers: { Authorization: `Bearer ${N8N}` },
    data: { comprovante: venda.comprovante, valores },
  });
  expect(r.status()).toBe(200);
  return r.json();
}

async function perguntasAoConecta(request) {
  return (await request.get(`${CONECTA}/_clientes`)).json();
}

test.beforeEach(async ({ request }) => {
  await request.post(`${CONECTA}/_clientes/limpar`);
});

test('o card sem preço, o que falta em cada etapa, o Resumo do "Como confirmo" e o Finalizar travado', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  await entrar(page);

  // 1. O card em Produtos: formulário próprio, sem preço de tabela.
  await categoria(page, 'Produtos').click();
  const card = cardDoEliteens(page);
  await expect(card).toBeVisible();
  await expect(card).toContainText('Formulário próprio');
  await expect(card).toContainText('valor definido na venda');
  await expect(card).not.toContainText('R$');
  await card.click();
  await expect(page.locator('.step-lbl')).toHaveText(['Produto', 'Contratante', 'Participante', 'Turma', 'Pagamento', 'Resumo']);
  await page.screenshot({ path: PRINTS + '31-eliteens-produtos.png' });
  await continuar(page);
  await etapa(page, 'Dados do contratante');

  // 2. Contratante em branco (a nacionalidade já vem "brasileira").
  await expect(page.locator('#elt-nacionalidade')).toHaveValue('brasileira');
  await continuar(page);
  await expect(faltas(page)).toHaveText([
    'o nome completo do contratante', 'o estado civil do contratante', 'a profissão do contratante',
    'o RG do contratante', 'o CPF do contratante', 'o e-mail do contratante', 'o telefone do contratante',
    'o CEP', 'o endereço (logradouro)', 'o número do endereço', 'o bairro', 'a cidade', 'o estado (UF)',
  ]);
  await etapa(page, 'Dados do contratante');
  await page.screenshot({ path: PRINTS + '32-eliteens-contratante-faltando.png', fullPage: true });
  await contratante(page);
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  await continuar(page);

  // 2. Participante em branco; depois o CPF do contratante no participante.
  await etapa(page, 'Participante');
  await expect(page.locator('#elt-par-nacionalidade')).toHaveValue('brasileira');
  await expect(page.locator('#elt-par-mesmo-endereco')).toBeChecked();
  await expect(page.locator('#elt-instagram')).not.toBeChecked();
  await continuar(page);
  await expect(faltas(page)).toHaveText([
    'o nome completo do participante', 'a data de nascimento do participante',
    'o CPF do participante', 'o e-mail do participante', 'o telefone do participante',
  ]);
  await participante(page, CONTRATANTE.cpf);
  await expect(page.locator('[data-mesmo-cpf]')).toBeVisible();
  await continuar(page);
  await expect(faltas(page)).toHaveText(['um CPF do participante diferente do CPF do contratante']);
  await etapa(page, 'Participante');
  await page.screenshot({ path: PRINTS + '33-eliteens-participante-mesmo-cpf.png', fullPage: true });
  await page.locator('#elt-par-cpf').fill(PARTICIPANTE.cpf);
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  await expect(page.locator('[data-idade]')).toHaveText('15 anos');
  await expect(page.locator('[data-endereco-do-contratante]')).toContainText('Rua das Acácias, 210');
  await page.screenshot({ path: PRINTS + '34-eliteens-participante.png', fullPage: true });
  await continuar(page);

  // 2. Turma em branco.
  await etapa(page, 'Turma');
  await continuar(page);
  await expect(faltas(page)).toHaveText(['o código da turma', 'a data de início da turma']);
  await turma(page);
  await continuar(page);

  // 2. Pagamento em branco (Pix à vista é a forma que abre marcada).
  await etapa(page, 'Pagamento');
  await continuar(page);
  await expect(faltas(page)).toHaveText(['o valor total', 'a data de vencimento']);
  await page.locator('#elt-valor').fill('6.564,00');
  await page.getByRole('button', { name: /Boleto parcelado/ }).click();
  await page.locator('#elt-parcelas').selectOption('12');
  // O dia sugerido acompanha a data do primeiro vencimento.
  await page.locator('#elt-vencimento').fill('2027-03-05');
  await expect(page.locator('#elt-dia')).toHaveValue('5');
  await page.locator('#elt-vencimento').fill('2027-02-10');
  await expect(page.locator('#elt-dia')).toHaveValue('10');
  // Parcelado sem o dia: não avança.
  await page.locator('#elt-dia').selectOption('');
  await continuar(page);
  await expect(faltas(page)).toHaveText(['o dia de vencimento das parcelas']);
  await page.locator('#elt-dia').selectOption('10');
  // Escolhido no select, o dia fica, mesmo com a data mudando.
  await page.locator('#elt-vencimento').fill('2027-02-11');
  await expect(page.locator('#elt-dia')).toHaveValue('10');
  await page.locator('#elt-vencimento').fill('2027-02-10');
  await expect(page.locator('[data-parcela-eliteens]')).toHaveText('12× de R$ 547,00');
  await page.screenshot({ path: PRINTS + '35-eliteens-pagamento.png', fullPage: true });
  await continuar(page);

  // 3. O Resumo: R$ 547,00 por parcela, Instagram "Não", RG não informado.
  await etapa(page, 'Confirme o pedido');
  await expect(page.locator('[data-valor-resumo]')).toHaveText('R$ 6.564,00');
  await expect(page.locator('[data-parcelas-resumo]')).toHaveText('12× de R$ 547,00');
  await expect(page.locator('[data-instagram-resumo]')).toHaveText('Não');
  await expect(page.locator('[data-rg-resumo]')).toHaveText('Não informado');
  await expect(page.locator('[data-nascimento-resumo]')).toHaveText(`${dmy(NASCIMENTO)} (15 anos)`);
  await expect(page.locator('[data-endereco-participante-resumo]')).toHaveText('O mesmo do contratante');
  await expect(page.locator('[data-turma-resumo]')).toHaveText('ELT-2027-01');
  await expect(page.getByText('Todo dia 10')).toBeVisible();
  // ELT-AAMMDD, o 3 do boleto e cinco aleatórios.
  await expect(page.locator('[data-numero-contrato]')).toHaveText(/^ELT-\d{6}3\d{5}$/);

  // 5. O Finalizar travado, com o aviso, e nada foi ao n8n.
  await expect(page.locator('[data-envio-nao-configurado]')).toContainText('Envio do Eliteens ainda não configurado.');
  await expect(finalizar(page)).toBeDisabled();
  // A tela rola dentro dela: o print pega o fim do Resumo (o aviso e o botão).
  await finalizar(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: PRINTS + '36-eliteens-resumo-envio-nao-configurado.png', fullPage: true });
  await finalizar(page).click({ force: true });
  await etapa(page, 'Confirme o pedido');
  expect(n8n.vendas).toEqual([]);
  expect(n8n.outros).toEqual([]);
  // Nem o Conecta foi perguntado.
  expect(await perguntasAoConecta(request)).toEqual([]);
});

test('com um webhook de teste: o POST é o JSON combinado com o n8n, e o /api/venda/validar o confere', async ({ page, request }) => {
  await comWebhookDeTeste(page);
  const n8n = await n8nFalso(page);
  await entrar(page);
  await abrirEliteens(page);
  await contratante(page);
  await continuar(page);
  await participante(page);
  await continuar(page);
  await turma(page);
  await continuar(page);
  await boletoEm12(page);
  await continuar(page);
  await etapa(page, 'Confirme o pedido');
  await expect(page.locator('[data-envio-nao-configurado]')).toHaveCount(0);
  const contrato = await page.locator('[data-numero-contrato]').textContent();
  expect(contrato).toMatch(/^ELT-\d{6}3\d{5}$/);

  await finalizar(page).click();
  await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
  await expect(page.getByText('Número do contrato')).toBeVisible();
  await expect(page.getByText(/12× de R\$\s547,00/)).toBeVisible();
  await page.screenshot({ path: PRINTS + '37-eliteens-sucesso-webhook-de-teste.png', fullPage: true });
  expect(n8n.outros).toEqual([]);
  expect(n8n.vendas).toHaveLength(1);
  const [venda] = n8n.vendas;

  // 6. O contrato do n8n, chave a chave e na ordem combinada; a mais, só o
  // `numero_contrato`, o comprovante e o `enviado_por`.
  const { comprovante, comprovante_valores: valores, comprovante_erro: erro, enviado_por: quem, ...doContrato } = venda;
  expect(doContrato).toEqual({
    id_venda: contrato,
    numero_contrato: contrato,
    produto: 'ELITEENS',
    contratante: {
      nome: CONTRATANTE.nome,
      nacionalidade: 'brasileira',
      estado_civil: 'casado(a)',
      profissao: 'Arquiteta',
      rg: '4.123.456',
      cpf: '70693198869',
      email: CONTRATANTE.email,
      telefone: '48998761234',
      endereco: {
        logradouro: 'Rua das Acácias', numero: '210', complemento: 'Apto 302',
        bairro: 'Centro', cidade: 'Florianópolis', uf: 'SC', cep: '88010400',
      },
    },
    participante: {
      nome: PARTICIPANTE.nome,
      nacionalidade: 'brasileira',
      data_nascimento: NASCIMENTO,
      rg: null,
      cpf: '83650790890',
      email: PARTICIPANTE.email,
      telefone: '48991234567',
      mesmo_endereco_contratante: true,
      endereco: null,
    },
    turma: { codigo: 'ELT-2027-01', data_inicio: '2027-02-01' },
    pagamento: {
      modalidade: 'parcelada',
      forma: 'boleto',
      dia_vencimento: 10,
      primeiro_vencimento: '2027-02-10',
      valor_total: 6564,
      qtd_parcelas: 12,
      valor_parcela: 547,
    },
    autorizacao_instagram: false,
  });
  expect(Object.keys(doContrato)).toEqual([
    'id_venda', 'numero_contrato', 'produto', 'contratante', 'participante', 'turma', 'pagamento', 'autorizacao_instagram',
  ]);
  expect(Object.keys(doContrato.pagamento)).toEqual([
    'modalidade', 'forma', 'dia_vencimento', 'primeiro_vencimento', 'valor_total', 'qtd_parcelas', 'valor_parcela',
  ]);
  expect(quem).toMatchObject({ email: EMAIL });
  expect(erro).toBeNull();
  expect(comprovante).toMatch(/^[0-9a-f-]{36}\.[0-9a-f]+$/);
  expect(valores).toEqual({
    fluxo: 'eliteens', categoria_id: 'produtos', produto_id: 'eliteens', negociado: false,
    valor_total: 6564, valor_mensal: null, entrada: 6564, cronograma: [], protocolo: contrato,
    eliteens: { modalidade: 'parcelada', forma: 'boleto', qtd_parcelas: 12, valor_parcela: 547 },
  });

  // O n8n confere: o pagamento adulterado (12× de 547 virou 12× de 470, total
  // coerente) é recusado; o que não fecha também; a venda de verdade passa e
  // devolve o que foi assinado, para comparar com o topo do payload.
  const adulterado = {
    ...valores, valor_total: 5640, entrada: 5640, eliteens: { ...valores.eliteens, valor_parcela: 470 },
  };
  expect(await validar(request, venda, adulterado)).toMatchObject({ valido: false, motivo: 'valores_adulterados' });
  const naoFecha = { ...valores, eliteens: { ...valores.eliteens, valor_parcela: 500 } };
  expect(await validar(request, venda, naoFecha)).toMatchObject({ valido: false, motivo: 'valores_invalidos' });
  expect(await validar(request, venda)).toEqual(expect.objectContaining({
    valido: true, fluxo: 'eliteens', protocolo: contrato, valor_total: '6564.00',
    eliteens: { modalidade: 'parcelada', forma: 'boleto', qtd_parcelas: 12, valor_parcela: '547.00' },
  }));
  expect(await perguntasAoConecta(request)).toEqual([]);
});

test('celular (390 px): endereço próprio do participante, RG, Instagram "Sim" e cartão à vista', async ({ browser, request }) => {
  const contexto = await browser.newContext({
    baseURL: process.env.E2E_URL,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
  });
  const page = await contexto.newPage();
  try {
    const n8n = await n8nFalso(page);
    await entrar(page);
    await abrirEliteens(page);
    await contratante(page);
    await continuar(page);

    await participante(page, OUTRO_CPF);
    await page.locator('#elt-par-rg').fill('7.654.321');
    await page.locator('#elt-par-mesmo-endereco').uncheck();
    await continuar(page);
    await expect(faltas(page)).toHaveText([
      'o CEP do participante', 'o endereço (logradouro) do participante', 'o número do endereço do participante',
      'o bairro do participante', 'a cidade do participante', 'o estado (UF) do participante',
    ]);
    await page.locator('#elt-par-cep').fill('88015200');
    await page.getByRole('button', { name: 'Buscar endereço do participante pelo CEP' }).click();
    await expect(page.locator('#elt-par-logradouro')).toHaveValue('Rua Felipe Schmidt');
    await page.locator('#elt-par-numero').fill('45');
    await page.locator('#elt-instagram').check();
    await expect(page.locator('[data-faltas]')).toHaveCount(0);
    await page.screenshot({ path: PRINTS + '38-eliteens-participante-390.png', fullPage: true });
    await continuar(page);

    await turma(page);
    await continuar(page);

    await etapa(page, 'Pagamento');
    await page.locator('#elt-valor').fill('4.990,00');
    await page.getByRole('button', { name: /Cartão de crédito/ }).click();
    await expect(page.locator('#elt-parcelas')).toHaveValue('1');
    // À vista não pergunta o dia: é o da data.
    await expect(page.locator('#elt-dia')).toHaveCount(0);
    await page.locator('#elt-vencimento').fill('2027-01-15');
    await expect(page.locator('[data-parcela-eliteens]')).toHaveText('Pagamento único');
    await page.screenshot({ path: PRINTS + '39-eliteens-pagamento-390.png', fullPage: true });
    await continuar(page);

    await etapa(page, 'Confirme o pedido');
    await expect(page.locator('[data-valor-resumo]')).toHaveText('R$ 4.990,00');
    await expect(page.locator('[data-parcelas-resumo]')).toHaveText('1× de R$ 4.990,00 (à vista)');
    await expect(page.locator('[data-instagram-resumo]')).toHaveText('Sim');
    await expect(page.locator('[data-rg-resumo]')).toHaveText('7.654.321');
    await expect(page.locator('[data-endereco-participante-resumo]')).toContainText('Rua Felipe Schmidt, 45');
    // ELT-AAMMDD, o 1 do cartão e cinco aleatórios.
    await expect(page.locator('[data-numero-contrato]')).toHaveText(/^ELT-\d{6}1\d{5}$/);
    await expect(page.locator('[data-envio-nao-configurado]')).toBeVisible();
    await expect(finalizar(page)).toBeDisabled();
    await finalizar(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: PRINTS + '40-eliteens-resumo-390.png', fullPage: true });
    expect(n8n.vendas).toEqual([]);
    expect(n8n.outros).toEqual([]);
    expect(await perguntasAoConecta(request)).toEqual([]);
  } finally {
    await contexto.close();
  }
});

test('a resposta do CEP antigo não passa por cima do endereço do CEP novo', async ({ page }) => {
  await n8nFalso(page);
  // A busca do 88010-400 fica presa aqui até o teste soltar; as outras seguem
  // para o n8n falso. A rota registrada por último é a que responde primeiro.
  let soltar;
  const solta = new Promise((ok) => { soltar = ok; });
  await page.route('https://n8n.sejaap.com.br/webhook/busca-cep', async (route) => {
    const pedido = route.request();
    if (pedido.method() === 'POST' && String((pedido.postDataJSON() || {}).cep).replace(/\D/g, '') === '88010400') {
      await solta;
    }
    return route.fallback();
  });
  await entrar(page);
  await abrirEliteens(page);

  await page.locator('#elt-cep').fill('88010400');
  await page.getByRole('button', { name: 'Buscar endereço pelo CEP', exact: true }).click();
  // Com a busca no ar, o consultor troca o CEP e busca o novo.
  await page.locator('#elt-cep').fill('88015200');
  await page.getByRole('button', { name: 'Buscar endereço pelo CEP', exact: true }).click();
  await expect(page.locator('#elt-logradouro')).toHaveValue('Rua Felipe Schmidt');
  await page.locator('#elt-numero').fill('45');

  // A resposta do antigo chega agora: fica de fora.
  const antiga = page.waitForEvent('requestfinished', (r) => r.url().includes('/webhook/busca-cep')
    && String((r.postDataJSON() || {}).cep).replace(/\D/g, '') === '88010400');
  soltar();
  await antiga;
  await page.waitForTimeout(500);
  await expect(page.locator('#elt-logradouro')).toHaveValue('Rua Felipe Schmidt');
  await expect(page.locator('#elt-cep')).toHaveValue('88015-200');
  await expect(page.locator('#elt-numero')).toHaveValue('45');
});
