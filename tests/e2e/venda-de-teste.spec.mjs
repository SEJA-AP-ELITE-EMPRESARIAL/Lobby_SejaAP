/**
 * Ponta a ponta da venda com CNPJ de teste (TSK-1846): o index.html de verdade no
 * Chromium, o backend local e o Conecta falso. Rodar com
 * `rodar-e2e.sh venda-de-teste.spec.mjs`, que sobe os três.
 *
 * O n8n inteiro está BLOQUEADO no navegador (`page.route` aborta tudo de
 * n8n.sejaap.com.br e anota): é o "navegador sem rede externa" do card, e a
 * prova de que nada foi chamado é a lista vazia. As chamadas do Lobby a
 * `/api/venda/*` também são anotadas: a venda de teste nem pede o comprovante.
 *
 * O "Como confirmo" da tarefa, passo a passo:
 * 1. Elite com 11.111.111/1000-00 até o "Finalizar cadastro": nenhuma chamada ao
 *    n8n, e a tela mostra "Venda de TESTE: nada foi enviado" e o payload;
 * 2. o mesmo na APN e no Casais (este pergunta ao Conecta, como sempre), no
 *    DH e no DH - Avaliação (o lobby-dh e o webhook da avaliação), e no Eliteens
 *    PJ, que nem pede o pré-cadastro ao Lobby (TSK-1850);
 * 3. 44.444.444/4000-00 (inválido, fora da lista) é recusado, como hoje;
 * 4. 22.222.222/2000-00 preenche "Empresa Teste 2" sem chamar o brasilapi-cnpj;
 * 5. o /api/venda/validar, com o token do n8n e o bloco da venda de teste, recusa.
 *
 * Só os três falsos aparecem aqui (regra de nomes reais). Os prints vão para
 * tests/e2e/prints-da-rodada/ (fora do git), ou para `E2E_PRINTS`.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

const CONECTA = process.env.E2E_CONECTA;
// O Eliteens falso (TSK-1850): o que o backend do Lobby mandou a ele.
const ELITEENS = process.env.E2E_ELITEENS;
const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const PRINTS = `${resolve(RAIZ, process.env.E2E_PRINTS || 'tests/e2e/prints-da-rodada')}/`;
const EMAIL = 'carla@e2e.sejaap.com.br';
// O `LOBBY_N8N_TOKEN` do `apoio/settings_e2e.py`.
const N8N = 'token-do-n8n-do-e2e';

const TESTE_1 = '11.111.111/1000-00';
const TESTE_2 = '22.222.222/2000-00';
const TESTE_3 = '33.333.333/3000-00';
const INVALIDO = '44.444.444/4000-00';
const VENCIMENTO = '2026-12-10';

mkdirSync(PRINTS, { recursive: true });

/** O n8n fora do alcance: toda chamada é anotada e abortada. */
async function n8nBloqueado(page) {
  const chamadas = [];
  await page.route('https://n8n.sejaap.com.br/**', (route) => {
    chamadas.push(`${route.request().method()} ${route.request().url()}`);
    return route.abort();
  });
  return chamadas;
}

/** As chamadas do Lobby às rotas de venda (comprovante, validar e, desde a
 * TSK-1850, o pré-cadastro do Eliteens, que o backend manda adiante). */
const ROTAS_DE_VENDA = ['/api/venda/comprovante', '/api/venda/validar', '/api/venda/eliteens/pre-cadastro'];
function rotasDeVenda(page) {
  const chamadas = [];
  page.on('request', (pedido) => {
    const { pathname } = new URL(pedido.url());
    if (ROTAS_DE_VENDA.includes(pathname)) chamadas.push(`${pedido.method()} ${pathname}`);
  });
  return chamadas;
}

/**
 * A base do e2e não tem o DH - Avaliação (ele nasceu em produção, pelo /admin, e
 * a migration 0012 só o renomeia): a resposta do catálogo ganha um, copiado do
 * produto do DH. A venda de teste nem pede o comprovante, então o backend não
 * precisa conhecê-lo.
 */
async function comDhAvaliacao(page) {
  await page.route('**/api/catalogo', async (route) => {
    const resposta = await route.fetch();
    const corpo = await resposta.json();
    const pilha = [corpo];
    while (pilha.length) {
      const v = pilha.pop();
      if (Array.isArray(v)) {
        const dh = v.find((p) => p && p.flow === 'dh');
        if (dh) v.push({ ...dh, id: 'avaliacoes', name: 'DH - Avaliação', sigla: 'LBA', flow: 'dh_avaliacao' });
        pilha.push(...v);
      } else if (v && typeof v === 'object') pilha.push(...Object.values(v));
    }
    await route.fulfill({ response: resposta, json: corpo });
  });
}

const categoria = (page, nome) => page.locator('button.cat-card').filter({ has: page.getByText(nome, { exact: true }) });

async function entrar(page) {
  await page.goto('/');
  await page.getByLabel('E-mail').fill(EMAIL);
  await page.getByLabel('Senha').fill('senha-do-e2e');
  await page.locator('form button[type=submit]').click();
  await expect(categoria(page, 'Produtos')).toBeVisible({ timeout: 30 * 1000 });
}

const continuar = (page) => page.getByRole('button', { name: /Continuar/ }).click();
const etapa = (page, titulo) => expect(page.getByRole('heading', { name: titulo, exact: true })).toBeVisible();
const finalizar = (page) => page.getByRole('button', { name: /Finalizar cadastro/ });
// O DH (Recrutamento e Seleção) termina em "Enviar formulário".
const enviarFormulario = (page) => page.getByRole('button', { name: /Enviar formulário/ });
const aviso = (page) => page.locator('[data-aviso-venda-de-teste]');

/** A tela da venda de teste: o título, o CNPJ e o payload que teria saído. */
async function confereVendaDeTeste(page, cnpj) {
  await expect(page.getByRole('heading', { name: 'Venda de TESTE: nada foi enviado' })).toBeVisible();
  await expect(page.locator('[data-venda-de-teste]')).toContainText(cnpj);
  const payload = JSON.parse(await page.locator('[data-payload-de-teste]').textContent());
  expect(payload.comprovante).toBeNull();
  expect(payload.comprovante_erro).toBe('venda_de_teste');
  expect(payload.comprovante_valores.cnpj).toBe(cnpj.replace(/\D/g, ''));
  expect(payload.enviado_por.email).toBe(EMAIL);
  return payload;
}

/** O papel do n8n: o POST forjado com o bloco da venda de teste. */
async function validar(request, valores, comprovante = null) {
  const r = await request.post('/api/venda/validar', {
    headers: { Authorization: `Bearer ${N8N}` },
    data: { comprovante, valores },
  });
  expect(r.status()).toBe(200);
  return r.json();
}

test.beforeEach(async ({ request }) => {
  await request.post(`${CONECTA}/_clientes/limpar`);
  // O `_recebidos == []` do Eliteens não pode depender de outro spec ter limpado antes.
  await request.post(`${ELITEENS}/_limpar`);
});

test('Elite com 11.111.111/1000-00: o inválido fora da lista recusado, a tela inteira, e nada vai ao n8n', async ({ page, request }) => {
  const n8n = await n8nBloqueado(page);
  const venda = rotasDeVenda(page);
  await entrar(page);
  await categoria(page, 'Elite').click();
  await etapa(page, 'Dados do cliente');

  // 3. O inválido fora da lista: recusado como sempre, sem consulta.
  await page.locator('#emp-cnpj').fill(INVALIDO);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.getByText('CNPJ inválido')).toBeVisible();
  await expect(aviso(page)).toHaveCount(0);
  await page.screenshot({ path: PRINTS + '54-teste-cnpj-invalido-fora-da-lista.png' });

  // 1. O falso: "Empresa Teste 1", sem o webhook, e o aviso de venda de teste.
  await page.locator('#emp-cnpj').fill(TESTE_1);
  await expect(aviso(page)).toContainText('Venda de TESTE');
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.locator('#emp-razao')).toHaveValue('Empresa Teste 1');
  await expect(page.getByText('CNPJ de teste: razão social "Empresa Teste 1", sem consultar a Receita.')).toBeVisible();
  // O endereço à mão: a consulta do falso não o traz (e a lupa do CEP, que é do
  // n8n, não é clicada).
  await page.getByPlaceholder('00000-000', { exact: true }).fill('88010400');
  await page.getByPlaceholder('Rua, avenida, etc.', { exact: true }).fill('Rua das Acácias');
  await page.getByPlaceholder('123', { exact: true }).fill('210');
  await page.getByPlaceholder('Bairro', { exact: true }).fill('Centro');
  await page.getByPlaceholder('Cidade', { exact: true }).fill('Florianópolis');
  await page.getByPlaceholder('SP', { exact: true }).fill('SC');
  await page.locator('#rep-nome').fill('Helena Duarte Vasconcelos');
  await page.locator('#rep-email').fill('helena@exemplo.invalid');
  await page.locator('#rep-telefone').fill('48998761234');
  await page.screenshot({ path: PRINTS + '55-teste-elite-empresa.png', fullPage: true });
  await continuar(page);

  await page.locator('button.prod-row').first().click();
  await continuar(page);
  await page.getByRole('button', { name: /Revisar pedido/ }).click();
  await expect(aviso(page)).toBeVisible();
  await finalizar(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: PRINTS + '56-teste-elite-resumo.png' });
  await finalizar(page).click();

  const payload = await confereVendaDeTeste(page, TESTE_1);
  expect(payload.empresa.cnpj).toBe(TESTE_1);
  expect(payload.empresa.razao_social).toBe('Empresa Teste 1');
  expect(payload.comprovante_valores.fluxo).toBe('elite');
  await page.screenshot({ path: PRINTS + '57-teste-elite-nada-enviado.png' });
  expect(n8n).toEqual([]);
  expect(venda).toEqual([]);

  // 5. O POST forjado com o que a tela mostrou: o n8n leva a recusa.
  expect(await validar(request, payload.comprovante_valores)).toEqual({
    valido: false, motivo: 'valores_invalidos',
    detalhe: 'CNPJ de teste: a venda de teste não sai do Lobby e não é processada.',
  });
});

test('APN com 22.222.222/2000-00: "Empresa Teste 2" sem o brasilapi-cnpj, e nada vai ao n8n', async ({ page }) => {
  const n8n = await n8nBloqueado(page);
  const venda = rotasDeVenda(page);
  await entrar(page);
  await categoria(page, 'APN').click();

  // 4. O falso preenche a razão social sem consulta.
  await page.getByPlaceholder('00.000.000/0000-00').fill(TESTE_2);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.getByPlaceholder('Nome registrado da empresa')).toHaveValue('Empresa Teste 2');
  await expect(aviso(page)).toBeVisible();
  expect(n8n).toEqual([]);
  await page.getByPlaceholder('Nome do contato na empresa').fill('Otávio Brandão Lacerda');
  await page.getByPlaceholder('email@empresa.com.br').fill('otavio@exemplo.invalid');
  await page.getByPlaceholder('(00) 00000-0000').fill('48998761234');
  await page.screenshot({ path: PRINTS + '58-teste-apn-cliente.png', fullPage: true });
  await continuar(page);

  await page.getByPlaceholder('0,00').fill('37000');
  await page.getByPlaceholder('Ex.: indicação do cliente João Silva').fill('Indicação');
  await continuar(page);
  await finalizar(page).click();

  const payload = await confereVendaDeTeste(page, TESTE_2);
  expect(payload.empresa.cnpj).toBe(TESTE_2);
  expect(payload.empresa.razao_social).toBe('Empresa Teste 2');
  expect(payload.comprovante_valores.fluxo).toBe('apn');
  await page.screenshot({ path: PRINTS + '59-teste-apn-nada-enviado.png' });
  expect(n8n).toEqual([]);
  expect(venda).toEqual([]);
});

test('Casais com 33.333.333/3000-00: o Conecta é perguntado como sempre, e nada vai ao n8n', async ({ page, request }) => {
  const n8n = await n8nBloqueado(page);
  const venda = rotasDeVenda(page);
  await entrar(page);
  await categoria(page, 'Produtos').click();
  await page.locator('button.prod-row', { hasText: 'Casais de Alta Performance' }).click();
  await continuar(page);
  await etapa(page, 'Dados do contratante');

  await page.locator('#cas-cnpj').fill(TESTE_3);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.locator('#cas-razao')).toHaveValue('Empresa Teste 3');
  // A pergunta "cliente ativo?" segue igual: quem responde é o Conecta.
  await expect.poll(async () => (await (await request.get(`${CONECTA}/_clientes`)).json()).length).toBe(1);
  const [pergunta] = await (await request.get(`${CONECTA}/_clientes`)).json();
  expect(pergunta.corpo).toEqual({ cnpj: '33333333300000' });
  await expect(page.locator('[data-conferencia="inativo"]')).toBeVisible();
  await page.locator('#cas-email').fill('financeiro@exemplo.invalid');
  await page.locator('#cas-telefone').fill('48998761234');
  await page.locator('#cas-cep').fill('88010400');
  await page.locator('#cas-logradouro').fill('Rua das Acácias');
  await page.locator('#cas-numero').fill('210');
  await page.locator('#cas-bairro').fill('Centro');
  await page.locator('#cas-cidade').fill('Florianópolis');
  await page.locator('#cas-uf').fill('SC');
  await continuar(page);

  await etapa(page, 'Casal');
  await page.locator('#cas-p1-nome').fill('Helena Duarte Vasconcelos');
  await page.locator('#cas-p1-cpf').fill('294.199.881-04');
  await page.locator('#cas-p2-nome').fill('Otávio Brandão Lacerda');
  await page.locator('#cas-p2-cpf').fill('450.490.714-37');
  await continuar(page);

  await etapa(page, 'Pagamento');
  await page.getByRole('button', { name: /Cartão de crédito/ }).click();
  await page.locator('#cas-parcelas').selectOption('12');
  await page.locator('#cas-data').fill(VENCIMENTO);
  await continuar(page);
  await etapa(page, 'Confirme o pedido');
  await finalizar(page).click();

  const payload = await confereVendaDeTeste(page, TESTE_3);
  expect(payload.contratante.documento).toBe(TESTE_3);
  expect(payload.comprovante_valores.casais.documento).toBe(TESTE_3);
  await page.screenshot({ path: PRINTS + '60-teste-casais-nada-enviado.png' });
  expect(n8n).toEqual([]);
  expect(venda).toEqual([]);

  // 5. Pelo `casais.documento`, também.
  expect((await validar(request, payload.comprovante_valores)).motivo).toBe('valores_invalidos');
});

test('DH (Recrutamento e Seleção) com 11.111.111/1000-00: nada vai ao lobby-dh', async ({ page, request }) => {
  const n8n = await n8nBloqueado(page);
  const venda = rotasDeVenda(page);
  await entrar(page);
  await categoria(page, 'Produtos').click();
  await page.locator('button.prod-row', { hasText: 'Recrutamento e Seleção' }).click();
  await continuar(page);
  await etapa(page, 'Dados da contratante');

  await page.getByPlaceholder('00.000.000/0000-00').fill(TESTE_1);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.getByPlaceholder('Razão social da contratante')).toHaveValue('Empresa Teste 1');
  await expect(aviso(page)).toBeVisible();
  await page.getByPlaceholder('Rua, avenida…').fill('Rua das Acácias');
  await page.getByPlaceholder('000', { exact: true }).fill('210');
  await page.getByPlaceholder('Bairro', { exact: true }).fill('Centro');
  await page.getByPlaceholder('Cidade', { exact: true }).fill('Florianópolis');
  await page.getByPlaceholder('Quem assina pela empresa').fill('Helena Duarte Vasconcelos');
  await page.getByPlaceholder('000.000.000-00').fill('294.199.881-04');
  await page.getByPlaceholder('email@empresa.com.br').fill('helena@exemplo.invalid');
  await continuar(page);

  await etapa(page, 'Quadro comercial');
  await page.getByPlaceholder('Ex.: Analista comercial').fill('Analista comercial');
  await page.getByPlaceholder('0,00').first().fill('500000');
  await page.locator('input[type=date]').first().fill(VENCIMENTO);
  await continuar(page);
  await expect(aviso(page)).toBeVisible();
  await enviarFormulario(page).click();

  const payload = await confereVendaDeTeste(page, TESTE_1);
  expect(payload.comprovante_valores.fluxo).toBe('dh');
  await page.screenshot({ path: PRINTS + '61-teste-dh-nada-enviado.png' });
  expect(n8n).toEqual([]);
  expect(venda).toEqual([]);
  expect((await validar(request, payload.comprovante_valores)).motivo).toBe('valores_invalidos');
});

test('DH - Avaliação (PJ) com 22.222.222/2000-00: nada vai ao webhook da avaliação', async ({ page, request }) => {
  const n8n = await n8nBloqueado(page);
  const venda = rotasDeVenda(page);
  await comDhAvaliacao(page);
  await entrar(page);
  await categoria(page, 'Produtos').click();
  await page.locator('button.prod-row', { hasText: 'DH - Avaliação' }).click();
  await continuar(page);
  await etapa(page, 'Dados do contratante');

  await page.getByPlaceholder('00.000.000/0000-00').fill(TESTE_2);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.getByPlaceholder('Nome registrado da empresa')).toHaveValue('Empresa Teste 2');
  await expect(aviso(page)).toBeVisible();
  await page.getByPlaceholder('financeiro@empresa.com.br').fill('financeiro@exemplo.invalid');
  await page.getByPlaceholder('00000-000', { exact: true }).fill('88010400');
  await page.getByPlaceholder('Rua, avenida, etc.', { exact: true }).fill('Rua das Acácias');
  await page.getByPlaceholder('123', { exact: true }).fill('210');
  await page.getByPlaceholder('Bairro', { exact: true }).fill('Centro');
  await page.getByPlaceholder('Cidade', { exact: true }).fill('Florianópolis');
  await page.getByPlaceholder('SP', { exact: true }).fill('SC');
  await page.getByPlaceholder('Quem assina pela empresa').fill('Otávio Brandão Lacerda');
  await page.getByPlaceholder('000.000.000-00').fill('450.490.714-37');
  await page.getByPlaceholder('nome@empresa.com.br').fill('otavio@exemplo.invalid');
  await continuar(page);

  await etapa(page, 'Itens');
  await page.locator('#qtd-relatorio').fill('1');
  await continuar(page);
  await etapa(page, 'Pagamento');
  await page.getByRole('button', { name: /Boleto/ }).click();
  await page.locator('#aval-data').fill(VENCIMENTO);
  await continuar(page);
  await finalizar(page).click();

  const payload = await confereVendaDeTeste(page, TESTE_2);
  expect(payload.comprovante_valores.fluxo).toBe('dh_avaliacao');
  await page.screenshot({ path: PRINTS + '62-teste-dh-avaliacao-nada-enviado.png' });
  expect(n8n).toEqual([]);
  expect(venda).toEqual([]);
  expect((await validar(request, payload.comprovante_valores)).motivo).toBe('valores_invalidos');
});

test('Eliteens PJ com 22.222.222/2000-00: nem o webhook do n8n nem o pré-cadastro saem', async ({ page, request }) => {
  const n8n = await n8nBloqueado(page);
  const venda = rotasDeVenda(page);
  await entrar(page);
  await categoria(page, 'Produtos').click();
  await page.locator('button.prod-row', { hasText: 'Eliteens' }).click();
  await continuar(page);
  await etapa(page, 'Dados do contratante');

  // A empresa (o padrão): o falso traz "Empresa Teste 2" sem consulta, e o
  // endereço, que a Receita traria, vai à mão.
  await page.locator('#elt-cnpj').fill(TESTE_2);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.locator('#elt-razao')).toHaveValue('Empresa Teste 2');
  await expect(aviso(page)).toBeVisible();
  await page.locator('#elt-email').fill('financeiro@exemplo.invalid');
  await page.locator('#elt-telefone').fill('4832221100');
  await page.locator('#elt-cep').fill('88010400');
  await page.locator('#elt-logradouro').fill('Rua das Acácias');
  await page.locator('#elt-numero').fill('210');
  await page.locator('#elt-bairro').fill('Centro');
  await page.locator('#elt-cidade').fill('Florianópolis');
  await page.locator('#elt-uf').fill('SC');
  await continuar(page);

  await etapa(page, 'Participante');
  await page.locator('#elt-par-nome').fill('Caio Fagundes Albuquerque');
  await page.locator('#elt-par-cpf').fill('294.199.881-04');
  await page.locator('#elt-par-nascimento').fill('2011-11-10');
  await page.locator('#elt-par-email').fill('caio@exemplo.invalid');
  await page.locator('#elt-par-telefone').fill('48998761234');
  await page.locator('#elt-resp-nome').fill('Marcos Fagundes Albuquerque');
  await page.locator('#elt-resp-whatsapp').fill('48991237654');
  await page.locator('#elt-resp-email').fill('marcos@exemplo.invalid');
  await continuar(page);

  await etapa(page, 'Turma');
  await page.locator('#elt-turma-inicio').fill('2027-02-01');
  await page.getByRole('button', { name: 'Externo', exact: true }).click();
  await page.getByRole('button', { name: 'Presencial', exact: true }).click();
  await continuar(page);
  await etapa(page, 'Pagamento');
  await page.locator('#elt-valor').fill('6.564,00');
  await page.getByRole('button', { name: /Boleto parcelado/ }).click();
  await page.locator('#elt-parcelas').selectOption('12');
  await page.locator('#elt-dia').selectOption('10');
  await page.locator('#elt-vencimento').fill('2027-02-10');
  await continuar(page);
  await etapa(page, 'Confirme o pedido');
  await expect(aviso(page)).toBeVisible();
  await finalizar(page).click();

  const payload = await confereVendaDeTeste(page, TESTE_2);
  expect(payload.contratante.cnpj).toBe('22222222200000');
  expect(payload.comprovante_valores.fluxo).toBe('eliteens');
  // O pré-cadastro, que iria ao Lobby (e dele ao Eliteens), aparece e não sai.
  const pre = page.locator('[data-outro-de-teste="/api/venda/eliteens/pre-cadastro"]');
  await expect(pre).toContainText('O pré-cadastro do aluno no Eliteens, que também não saiu');
  const corpo = JSON.parse(await pre.locator('pre').textContent());
  expect(corpo.comprovante).toBeNull();
  expect(corpo.pre_cadastro.empresa).toEqual({ cnpj: '22222222200000', nome: 'Empresa Teste 2' });
  expect(corpo.pre_cadastro.numero_venda).toBe(payload.id_venda);
  await pre.scrollIntoViewIfNeeded();
  await page.screenshot({ path: PRINTS + '63-teste-eliteens-nada-enviado.png' });
  expect(n8n).toEqual([]);
  expect(venda).toEqual([]);
  expect(await (await request.get(`${ELITEENS}/_recebidos`)).json()).toEqual([]);
  // O "Novo cadastro" não espera pré-cadastro nenhum.
  await expect(page.locator('[data-pre-cadastro-enviando]')).toHaveCount(0);

  // O papel do n8n: o bloco da venda de teste é recusado.
  expect((await validar(request, payload.comprovante_valores)).motivo).toBe('valores_invalidos');
});
