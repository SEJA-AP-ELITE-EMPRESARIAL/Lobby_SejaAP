/**
 * Ponta a ponta do Eliteens (TSK-1840, TSK-1848, TSK-1850 e TSK-1866): o index.html de
 * verdade no Chromium, o backend local, o Conecta falso (`apoio/conecta_falso.py`),
 * que aqui só serve o login — o Eliteens não pergunta nada ao Conecta (nem com
 * a empresa contratando), e o teste confere isso —, e o Eliteens falso
 * (`apoio/eliteens_falso.py`), que recebe do backend o pré-cadastro do aluno.
 * Rodar com `rodar-e2e.sh eliteens.spec.mjs`, que sobe tudo.
 *
 * Os webhooks do n8n (o CNPJ, o CEP e o da venda, no endereço de verdade desde a
 * TSK-1850) são respondidos pelo próprio teste, no navegador (`page.route`):
 * nada sai para o n8n de verdade, nem para o Eliteens de verdade. O papel do n8n
 * na validação é o teste chamando o `/api/venda/validar` do backend local.
 *
 * O relógio do navegador fica parado em 10/12/2026 (`page.clock.setFixedTime`):
 * o código da turma é o do mês da venda (ELT-2026-12), e o número do contrato
 * leva o dia (ELT-261210…). O backend não olha a data do protocolo.
 *
 * TSK-1840, o "Como confirmo":
 * 1. Produtos mostra o card do Eliteens, sem preço;
 * 2. cada etapa, com nada preenchido, não avança e diz o que falta;
 * 3. início em 01/02/2027, boleto em 12× de um total de R$ 6.564,00 com dia
 *    10 → o Resumo mostra R$ 547,00 por parcela e o uso de imagem "Não
 *    autorizado" (o participante, desde a TSK-1866, é só o nome);
 * 5. (até a TSK-1850, o "Finalizar" travado com o webhook vazio; agora liberado);
 * 6. o POST ao webhook do n8n é o JSON combinado, chave a chave, mais o
 *    comprovante; o /api/venda/validar aceita a venda e recusa o pagamento
 *    adulterado (`valores_adulterados`) e o que não fecha (`valores_invalidos`).
 *
 * TSK-1848, o "Como confirmo":
 * 1. a etapa Turma mostra ELT-2026-12 travado, sem campo para digitar o código,
 *    e a origem e a modalidade obrigatórias (listadas no "falta");
 * 2. o contratante Empresa (o padrão) com o "Validar CNPJ" (a consulta falsa)
 *    preenche a razão social e o endereço; nacionalidade, estado civil,
 *    profissão e RG não aparecem; nada de conferência do Elite no Conecta;
 * 3. (até a TSK-1866, o responsável pedido na PJ; agora, nem na PJ);
 * 4. o POST da PJ (tipo_pessoa, CNPJ, o que é da PF em null) e o da PF (cnpj
 *    null), com a turma do mês e sem origem nem modalidade (os testes de front
 *    conferem chave a chave);
 * 6. os prints da PF e da PJ, no computador e no celular.
 * TSK-1850, o "Como confirmo" 5: o webhook de verdade, com o n8n respondido pelo
 * teste; depois da venda, o pré-cadastro vai do backend ao Eliteens falso — o
 * corpo do contrato, com a `Chave` e o `User-Agent: Lobby/1.0`, do jovem só o
 * nome (PF e PJ). Com o Eliteens fora (503), a venda fica enviada,
 * a tela de sucesso mostra "O cadastro no Eliteens será reenviado." e nada vai de
 * novo ao n8n; com o Lobby sem gravar, a linha pede para avisar a coordenação.
 * Prints no computador e no celular.
 * E o mês que vira com o Resumo aberto (o relógio passa de 30/11 23h58 para
 * 01/12 00h01, com um redesenho da tela no meio): o Finalizar para, mostra a
 * turma e o número novos, e o segundo envio leva os dois; num aparelho em Manaus
 * só o mês de Brasília vira (o dia do aparelho, o do número, não), e o Finalizar
 * para só pela turma. E a consulta do CNPJ que chega depois de o consultor
 * trocar para pessoa física não passa por cima do endereço da PF.
 *
 * TSK-1866, o "Como confirmo": a etapa Participante, o Resumo e a tela de
 * sucesso como o esboço aprovado (só o nome do jovem, o aviso da ficha, o uso
 * de imagem; "Demais dados: pela ficha do Eliteens"; a linha "O link da ficha do
 * participante vai ao contratante junto com o contrato"), PF e PJ; o Finalizar
 * reserva o link no backend ANTES do n8n, e o POST ao n8n leva o `ficha_url`
 * (o `{ELITEENS_URL}/ficha/<token>`); o pré-cadastro que chega ao Eliteens falso
 * é o contrato da TSK-1865, com a `ficha.token` da reserva; o Finalizar de novo
 * (o n8n fora na primeira) leva o mesmo link; e a reserva falhando mostra o
 * erro e não manda nada ao n8n. Prints no computador e no celular (64 a 68).
 *
 * Pessoas, CPFs, CNPJs e e-mails são inventados (CPF e CNPJ de dígito válido,
 * e-mail em exemplo.invalid). Os prints vão para tests/e2e/prints-da-rodada/
 * (fora do git), ou para `E2E_PRINTS`.
 */
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { expect, test } from '@playwright/test';

const CONECTA = process.env.E2E_CONECTA;
const ELITEENS = process.env.E2E_ELITEENS;
const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const PRINTS = `${resolve(RAIZ, process.env.E2E_PRINTS || 'tests/e2e/prints-da-rodada')}/`;
const EMAIL = 'carla@e2e.sejaap.com.br';
// O `LOBBY_N8N_TOKEN` do `apoio/settings_e2e.py`.
const N8N = 'token-do-n8n-do-e2e';
// O webhook da venda (TSK-1850), respondido pelo `n8nFalso`, no navegador.
const WEBHOOK_DA_VENDA = 'https://n8n.sejaap.com.br/webhook/onboarding-cliente-eliteens';
// A chave do Eliteens falso (`apoio/settings_e2e.py`), inventada.
const CHAVE_DO_ELITEENS = 'chave-do-eliteens-do-e2e-0123456789abcdef';
const ROTA_DO_PRE_CADASTRO = '/api/venda/eliteens/pre-cadastro';
const ROTA_DA_FICHA = '/api/venda/eliteens/ficha';
const LINHA_FICHA = 'O link da ficha do participante vai ao contratante junto com o contrato.';
const LINHA_REENVIO = 'O cadastro no Eliteens será reenviado.';
const LINHA_NAO_GRAVADO = 'O cadastro no Eliteens não foi registrado: avise a coordenação.';
const LINHA_RECUSADO = 'O Eliteens recusou o cadastro: avise a coordenação.';
const LINHA_BLOQUEADA = 'A venda ficou para conferência, e o cadastro no Eliteens não foi feito: avise a coordenação.';

const CONTRATANTE = {
  nome: 'Renata Fagundes Albuquerque', cpf: '706.931.988-69', rg: '4.123.456',
  estadoCivil: 'casado(a)', profissao: 'Arquiteta',
  email: 'renata.albuquerque@exemplo.invalid', telefone: '48998761234',
};
// Do participante, só o nome (TSK-1866).
const PARTICIPANTE = { nome: 'Caio Fagundes Albuquerque' };
// A empresa contratante (TSK-1848): o CNPJ e a resposta da consulta falsa do
// n8n.
const CNPJ = '46.821.357/0001-31';
const OUTRO_CNPJ = '73.915.482/0001-83';
const EMPRESA = {
  razao_social: 'Oficina Lume Educação Ltda',
  logradouro: 'Rua Felipe Schmidt', numero: '515', complemento: 'Sala 702',
  bairro: 'Centro', municipio: 'Florianópolis', uf: 'SC', cep: '88010001',
};
const CONTATO_DA_EMPRESA = { email: 'financeiro@oficinalume.exemplo.invalid', telefone: '4832221100' };
// O endereço do contratante numa linha, como vai ao Eliteens (TSK-1865).
const ENDERECO_PF = 'Rua das Acácias, 210 - Apto 302 - Centro - Florianópolis/SC - 88010-400';
const ENDERECO_PJ = 'Rua Felipe Schmidt, 515 - Sala 702 - Centro - Florianópolis/SC - 88010-001';

// O dia da venda: 10/12/2026, de manhã em Brasília. De manhã, e não à tarde:
// a sessão do login vale até o `exp` do token, contado no relógio de verdade, e
// um relógio parado depois dele derrubaria o login de quem rodasse o teste cedo.
const VENDA_EM = new Date('2026-12-10T09:00:00-03:00');
const TURMA = 'ELT-2026-12';

mkdirSync(PRINTS, { recursive: true });

/**
 * O n8n de mentira, no navegador: o CNPJ e o CEP respondem os dados inventados,
 * e o webhook do Eliteens guarda o POST e responde como o n8n. Qualquer outro
 * endereço do n8n é abortado — nada vai ao de verdade.
 */
async function n8nFalso(page, respostaDaVenda = { received: true }) {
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
    if (caminho === '/webhook/brasilapi-cnpj') return json(route, EMPRESA);
    if (caminho === '/webhook/busca-cep') {
      const { cep } = pedido.postDataJSON() || {};
      if (String(cep).replace(/\D/g, '') === '88015200') {
        return json(route, { logradouro: 'Rua Felipe Schmidt', bairro: 'Centro', localidade: 'Florianópolis', uf: 'SC', cep: '88015-200' });
      }
      return json(route, { logradouro: 'Rua das Acácias', bairro: 'Centro', localidade: 'Florianópolis', uf: 'SC', cep: '88010-400' });
    }
    if (caminho === new URL(WEBHOOK_DA_VENDA).pathname) {
      vendas.push(pedido.postDataJSON());
      return json(route, respostaDaVenda);
    }
    outros.push(`${pedido.method()} ${pedido.url()}`);
    return route.abort();
  });
  return { vendas, outros };
}

// O Eliteens falso (TSK-1850): o que o backend mandou a ele, e o Eliteens fora.
async function preCadastrosRecebidos(request) {
  return (await request.get(`${ELITEENS}/_recebidos`)).json();
}
async function eliteensFora(request) {
  await request.post(`${ELITEENS}/_cair`);
}

async function eliteensRecusando(request) {
  await request.post(`${ELITEENS}/_recusar`);
}

// As respostas do backend ao pré-cadastro, para esperar a tela decidir a linha.
function respostasDoPreCadastro(page) {
  const vistas = [];
  page.on('response', (r) => { if (new URL(r.url()).pathname === ROTA_DO_PRE_CADASTRO) vistas.push(r.status()); });
  return vistas;
}

// As respostas do backend à reserva do link da ficha (TSK-1866).
function respostasDaFicha(page) {
  const vistas = [];
  page.on('response', (r) => { if (new URL(r.url()).pathname === ROTA_DA_FICHA) vistas.push(r.status()); });
  return vistas;
}

// O link da ficha que foi ao n8n: `{ELITEENS_URL}/ficha/<token>`, o token de
// `secrets.token_urlsafe(32)`, e a validade 30 dias depois da venda (contados
// no relógio do backend, que não é o do navegador parado), em Brasília.
const LINK_DA_FICHA = new RegExp(`^${ELITEENS.replace(/[.]/g, '\\.')}/ficha/[A-Za-z0-9_-]{43}$`);
function participanteDoN8n(mudancas = {}) {
  return {
    nome: PARTICIPANTE.nome,
    ficha_url: expect.stringMatching(LINK_DA_FICHA),
    ficha_expira_em: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/),
    autorizacao_instagram: false,
    ...mudancas,
  };
}
function validadeDe30Dias(venda) {
  const dias = (Date.parse(venda.participante.ficha_expira_em) - Date.now()) / (24 * 3600 * 1000);
  expect(dias).toBeGreaterThan(29.9);
  expect(dias).toBeLessThanOrEqual(30);
}
// A ficha que foi ao n8n, na forma do pré-cadastro: o token é o fim do link.
const fichaDaVenda = (venda) => ({
  token: venda.participante.ficha_url.split('/ficha/')[1],
  expira_em: venda.participante.ficha_expira_em,
});

// O corpo que o Eliteens recebe numa venda PF de boleto 12× (o contrato da
// TSK-1865, desde a TSK-1866): do jovem só o nome, o contratante e a ficha da
// reserva (a mesma do link que foi ao n8n em `venda`).
function preCadastroPf(contrato, venda, mudancas = {}) {
  return {
    numero_venda: contrato,
    vendido_em: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$/),
    consultor: { nome: 'Carla do E2E', email: EMAIL },
    aluno: { nome: PARTICIPANTE.nome },
    contratante: {
      tipo: 'PF', nome: CONTRATANTE.nome, endereco: ENDERECO_PF,
      telefone: CONTRATANTE.telefone, email: CONTRATANTE.email,
    },
    ficha: fichaDaVenda(venda),
    empresa: null,
    origem: 'pro',
    modalidade: 'completa',
    turma: TURMA,
    inicio: '2027-02-01',
    pagamento: { forma: 'boleto', qtd_parcelas: 12, valor_parcela: 547, valor_total: 6564 },
    ...mudancas,
  };
}

// Do jovem, só o nome; nem o responsável nem o CPF do contratante.
function soONomeDoJovem(corpo) {
  expect(corpo.aluno).toEqual({ nome: PARTICIPANTE.nome });
  expect(corpo).not.toHaveProperty('responsavel');
  const texto = JSON.stringify(corpo);
  expect(texto).not.toMatch(/cpf|"rg"|nascimento|responsavel/i);
  expect(texto).not.toContain(CONTRATANTE.cpf.replace(/\D/g, ''));
}

// O card da categoria pelo nome exato: "Produtos" também está em "6 produtos".
const categoria = (page, nome) => page.locator('button.cat-card').filter({ has: page.getByText(nome, { exact: true }) });

// O relógio do navegador parado no dia da venda: o código da turma e o número
// do contrato saem dele.
async function noDiaDaVenda(page) {
  await page.clock.setFixedTime(VENDA_EM);
}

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

const botao = (page, nome) => page.getByRole('button', { name: nome, exact: true });
const tipoPessoa = (page, tipo) => page.getByRole('button', { name: tipo === 'PF' ? /Pessoa física CPF/ : /Empresa CNPJ/ });

// O contratante pessoa física (a venda abre na empresa).
async function contratante(page) {
  await tipoPessoa(page, 'PF').click();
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

// O contratante empresa (o padrão): o CNPJ validado traz a razão social e o
// endereço; o e-mail e o telefone são digitados.
async function contratantePJ(page) {
  await expect(tipoPessoa(page, 'PJ')).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#elt-cnpj').fill(CNPJ);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.locator('#elt-razao')).toHaveValue(EMPRESA.razao_social);
  await expect(page.locator('[data-cnpj-encontrado]')).toBeVisible();
  await page.locator('#elt-email').fill(CONTATO_DA_EMPRESA.email);
  await page.locator('#elt-telefone').fill(CONTATO_DA_EMPRESA.telefone);
}

// O participante: só o nome (TSK-1866).
async function participante(page) {
  await etapa(page, 'Participante');
  await page.locator('#elt-par-nome').fill(PARTICIPANTE.nome);
}

// A etapa Participante do esboço aprovado (TSK-1866): o nome, o aviso da ficha
// e o uso de imagem; nada do que saiu.
const AVISO_DA_FICHA = 'O resto a família preenche. Os dados do participante (nascimento, contato) e do responsável chegam ao contratante num link junto com o contrato. O link vale 30 dias, e a coordenação do Eliteens confere tudo antes da matrícula.';
async function participanteDoEsboco(page) {
  await expect(page.getByLabel('Nome completo do participante')).toBeVisible();
  await expect(page.getByText('Como deve aparecer no contrato e no Eliteens.')).toBeVisible();
  await expect(page.locator('[data-aviso-ficha]')).toContainText(AVISO_DA_FICHA);
  await expect(page.getByText('Autoriza o uso de imagem do participante no Instagram')).toBeVisible();
  await expect(page.getByText('Desmarcada, a autorização vai como "não".')).toBeVisible();
  for (const saiu of ['#elt-par-cpf', '#elt-par-rg', '#elt-par-nacionalidade', '#elt-par-nascimento', '#elt-par-email',
    '#elt-par-telefone', '#elt-par-mesmo-endereco', '#elt-par-cep', '#elt-resp-nome', '[data-responsavel]']) {
    await expect(page.locator(saiu)).toHaveCount(0);
  }
}

// O bloco Participante do Resumo (TSK-1866).
async function participanteNoResumo(page, imagem = 'Não autorizado') {
  await expect(page.locator('[data-participante-resumo]')).toHaveText(PARTICIPANTE.nome);
  await expect(page.locator('[data-ficha-resumo]')).toHaveText('Pela ficha do Eliteens: o link vai ao contratante com o contrato, e vale 30 dias.');
  await expect(page.locator('[data-instagram-resumo]')).toHaveText(imagem);
  await expect(page.getByText('Responsável pelo jovem')).toHaveCount(0);
}

// A turma: o código é o do mês da venda, travado; a data de início, a origem e a
// modalidade são do consultor.
async function turma(page, origem = 'Elite Pro', modalidade = 'Completa') {
  await etapa(page, 'Turma');
  await expect(page.locator('[data-turma-codigo]')).toHaveText(TURMA);
  await page.locator('#elt-turma-inicio').fill('2027-02-01');
  await botao(page, origem).click();
  await botao(page, modalidade).click();
  await expect(botao(page, origem)).toHaveAttribute('aria-pressed', 'true');
  await expect(botao(page, modalidade)).toHaveAttribute('aria-pressed', 'true');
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
  await request.post(`${ELITEENS}/_limpar`);
});

test('o card sem preço, o que falta em cada etapa, a turma travada, o Resumo da PF e o Finalizar liberado', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  await noDiaDaVenda(page);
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

  // 2. Contratante em branco: abre na empresa, como o Casais (TSK-1848).
  await expect(tipoPessoa(page, 'PJ')).toHaveAttribute('aria-pressed', 'true');
  await continuar(page);
  await expect(faltas(page)).toHaveText([
    'o CNPJ do contratante', 'a razão social do contratante', 'o e-mail do contratante', 'o telefone do contratante',
    'o CEP', 'o endereço (logradouro)', 'o número do endereço', 'o bairro', 'a cidade', 'o estado (UF)',
  ]);
  await etapa(page, 'Dados do contratante');
  await page.screenshot({ path: PRINTS + '32-eliteens-contratante-faltando.png', fullPage: true });
  // Pessoa física: a lista passa a ser a dela (a nacionalidade já vem "brasileira").
  await tipoPessoa(page, 'PF').click();
  await expect(page.locator('#elt-nacionalidade')).toHaveValue('brasileira');
  await expect(page.locator('#elt-cnpj')).toHaveCount(0);
  await expect(faltas(page)).toHaveText([
    'o nome completo do contratante', 'o estado civil do contratante', 'a profissão do contratante',
    'o RG do contratante', 'o CPF do contratante', 'o e-mail do contratante', 'o telefone do contratante',
    'o CEP', 'o endereço (logradouro)', 'o número do endereço', 'o bairro', 'a cidade', 'o estado (UF)',
  ]);
  await contratante(page);
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  // Na PF o telefone é o WhatsApp do responsável no Eliteens: um fixo não trava
  // a venda, mas a tela avisa.
  await expect(page.locator('[data-telefone-nao-celular]')).toHaveCount(0);
  await page.locator('#elt-telefone').fill('4832221100');
  await expect(page.locator('[data-telefone-nao-celular]')).toBeVisible();
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  await page.locator('#elt-telefone').fill(CONTRATANTE.telefone);
  await expect(page.locator('[data-telefone-nao-celular]')).toHaveCount(0);
  await continuar(page);

  // 2. Participante em branco (TSK-1866): só o nome falta; o resto a família
  // preenche na ficha.
  await etapa(page, 'Participante');
  await participanteDoEsboco(page);
  await expect(page.locator('#elt-instagram')).not.toBeChecked();
  await continuar(page);
  await expect(faltas(page)).toHaveText(['o nome completo do participante']);
  await etapa(page, 'Participante');
  await page.screenshot({ path: PRINTS + '64-eliteens-participante-faltando.png', fullPage: true });
  await participante(page);
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  await page.screenshot({ path: PRINTS + '34-eliteens-participante.png', fullPage: true });
  await continuar(page);

  // 2. Turma em branco: o código é o do mês da venda, travado, sem campo para
  // digitá-lo; a data de início, a origem e a modalidade faltam (TSK-1848).
  await etapa(page, 'Turma');
  await expect(page.locator('[data-turma-codigo]')).toHaveText(TURMA);
  await expect(page.locator('#elt-turma-codigo')).toHaveCount(0);
  await expect(page.locator('[data-turma-travada] input, [data-turma-travada] textarea, [data-turma-travada] [contenteditable]')).toHaveCount(0);
  expect(await page.locator('[data-turma-travada]').evaluate((el) => el.tagName)).toBe('DIV');
  await continuar(page);
  await expect(faltas(page)).toHaveText([
    'a data de início da turma', 'a origem (Elite Pro ou Externo)', 'a modalidade (completa, online ou presencial)',
  ]);
  await expect(page.locator('[data-turma-codigo]')).toBeVisible();
  await page.screenshot({ path: PRINTS + '41-eliteens-turma-faltando.png', fullPage: true });
  // Só a data: a origem e a modalidade continuam faltando.
  await page.locator('#elt-turma-inicio').fill('2027-02-01');
  await expect(faltas(page)).toHaveText(['a origem (Elite Pro ou Externo)', 'a modalidade (completa, online ou presencial)']);
  await botao(page, 'Elite Pro').click();
  await expect(faltas(page)).toHaveText(['a modalidade (completa, online ou presencial)']);
  await turma(page);
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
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

  // 3. O Resumo: R$ 547,00 por parcela; o participante como o esboço (o nome,
  // "Demais dados" pela ficha e o uso de imagem "Não autorizado").
  await etapa(page, 'Confirme o pedido');
  await expect(page.locator('[data-valor-resumo]')).toHaveText('R$ 6.564,00');
  await expect(page.locator('[data-parcelas-resumo]')).toHaveText('12× de R$ 547,00');
  await participanteNoResumo(page);
  await expect(page.locator('[data-tipo-pessoa-resumo]')).toHaveText('Pessoa física');
  await expect(page.locator('[data-turma-resumo]')).toHaveText(TURMA);
  await expect(page.locator('[data-origem-resumo]')).toHaveText('Elite Pro');
  await expect(page.locator('[data-modalidade-resumo]')).toHaveText('Completa');
  await expect(page.getByText('Todo dia 10')).toBeVisible();
  // ELT-261210 (o dia da venda), o 3 do boleto e cinco aleatórios.
  await expect(page.locator('[data-numero-contrato]')).toHaveText(/^ELT-2612103\d{5}$/);

  // 5. O webhook ligado (TSK-1850): sem o aviso de envio não configurado, e o
  // Finalizar liberado. Nada saiu ainda.
  await expect(page.locator('[data-envio-nao-configurado]')).toHaveCount(0);
  await expect(finalizar(page)).toBeEnabled();
  // A tela rola dentro dela: o print pega o fim do Resumo (o botão).
  await finalizar(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: PRINTS + '36-eliteens-resumo-pf.png', fullPage: true });
  expect(n8n.vendas).toEqual([]);
  expect(n8n.outros).toEqual([]);
  // Nem o Conecta foi perguntado.
  expect(await perguntasAoConecta(request)).toEqual([]);
});

test('contratante PF: o link da ficha reservado vai ao n8n, o /api/venda/validar o confere, e o pré-cadastro chega ao Eliteens com o token', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  const preCadastro = respostasDoPreCadastro(page);
  const ficha = respostasDaFicha(page);
  await noDiaDaVenda(page);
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
  expect(contrato).toMatch(/^ELT-2612103\d{5}$/);

  await finalizar(page).click();
  await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
  await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
  await expect(page.getByText('Número do contrato')).toBeVisible();
  await expect(page.getByText(/12× de R\$\s547,00/)).toBeVisible();
  // A linha do link da ficha (TSK-1866), como o esboço.
  await expect(page.locator('[data-linha-ficha]')).toContainText(LINHA_FICHA);
  // O pré-cadastro chegou ao Eliteens (TSK-1850): nenhuma linha a mais na tela.
  await expect.poll(() => preCadastro).toEqual([201]);
  await expect(page.locator('[data-pre-cadastro]')).toHaveCount(0);
  await page.screenshot({ path: PRINTS + '37-eliteens-sucesso-pf.png', fullPage: true });
  expect(n8n.outros).toEqual([]);
  expect(n8n.vendas).toHaveLength(1);
  // Uma reserva, antes do POST ao n8n (a venda só saiu com ela).
  expect(ficha).toEqual([201]);
  const [venda] = n8n.vendas;
  validadeDe30Dias(venda);

  // O POST do backend ao Eliteens: o contrato da TSK-1865, com a chave e o
  // User-Agent; do jovem só o nome; a ficha com o token do link que foi ao n8n.
  const recebidos = await preCadastrosRecebidos(request);
  expect(recebidos).toHaveLength(1);
  expect(recebidos[0].authorization).toBe(`Chave ${CHAVE_DO_ELITEENS}`);
  expect(recebidos[0]['user-agent']).toBe('Lobby/1.0');
  expect(recebidos[0].corpo).toEqual(preCadastroPf(contrato, venda));
  expect(Object.keys(recebidos[0].corpo)).toEqual([
    'numero_venda', 'vendido_em', 'consultor', 'aluno', 'contratante', 'ficha', 'empresa', 'origem', 'modalidade',
    'turma', 'inicio', 'pagamento',
  ]);
  expect(venda.participante.ficha_url).toBe(`${ELITEENS}/ficha/${recebidos[0].corpo.ficha.token}`);
  soONomeDoJovem(recebidos[0].corpo);

  // 6. O contrato do n8n, chave a chave e na ordem combinada; a mais, só o
  // `numero_contrato`, o comprovante e o `enviado_por`.
  const { comprovante, comprovante_valores: valores, comprovante_erro: erro, enviado_por: quem, ...doContrato } = venda;
  expect(doContrato).toEqual({
    id_venda: contrato,
    numero_contrato: contrato,
    produto: 'ELITEENS',
    contratante: {
      tipo_pessoa: 'PF',
      nome: CONTRATANTE.nome,
      nacionalidade: 'brasileira',
      estado_civil: 'casado(a)',
      profissao: 'Arquiteta',
      rg: '4.123.456',
      cpf: '70693198869',
      cnpj: null,
      email: CONTRATANTE.email,
      telefone: '48998761234',
      endereco: {
        logradouro: 'Rua das Acácias', numero: '210', complemento: 'Apto 302',
        bairro: 'Centro', cidade: 'Florianópolis', uf: 'SC', cep: '88010400',
      },
    },
    // Do jovem, só o nome, o link da ficha e o uso de imagem (TSK-1866).
    participante: participanteDoN8n(),
    turma: { codigo: TURMA, data_inicio: '2027-02-01' },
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
  expect(Object.keys(doContrato.participante)).toEqual(['nome', 'ficha_url', 'ficha_expira_em', 'autorizacao_instagram']);
  // A origem e a modalidade do aluno não vão ao n8n (TSK-1848).
  expect(JSON.stringify(venda)).not.toMatch(/origem|Elite Pro|completa/i);
  expect(quem).toMatchObject({ email: EMAIL });
  expect(erro).toBeNull();
  expect(comprovante).toMatch(/^[0-9a-f-]{36}\.[0-9a-f]+$/);
  expect(valores).toEqual({
    fluxo: 'eliteens', categoria_id: 'produtos', produto_id: 'eliteens', negociado: false,
    valor_total: 6564, valor_mensal: null, entrada: 6564, cronograma: [], protocolo: contrato,
    eliteens: { modalidade: 'parcelada', forma: 'boleto', qtd_parcelas: 12, valor_parcela: 547 },
    // Não assinado (TSK-1846): o CNPJ do contratante, null na PF.
    cnpj: null,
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

test('o pré-cadastro falhando (o Eliteens fora): a venda fica enviada, a linha do reenvio aparece e nada vai de novo ao n8n', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  const preCadastro = respostasDoPreCadastro(page);
  await eliteensFora(request);
  await noDiaDaVenda(page);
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
  const contrato = await page.locator('[data-numero-contrato]').textContent();

  await finalizar(page).click();
  await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
  await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
  await expect(page.locator('[data-pre-cadastro="pendente"]')).toContainText(LINHA_REENVIO);
  // O backend gravou e respondeu de primeira (o Eliteens fora não é erro do
  // Lobby): a tela não repetiu.
  expect(preCadastro).toEqual([201]);
  await page.screenshot({ path: PRINTS + '48-eliteens-sucesso-pre-cadastro-pendente.png', fullPage: true });

  // A venda não é reenviada: um POST ao n8n, e o Finalizar saiu da tela.
  await page.waitForTimeout(1500);
  expect(n8n.vendas).toHaveLength(1);
  expect(n8n.vendas[0].id_venda).toBe(contrato);
  expect(n8n.outros).toEqual([]);
  await expect(finalizar(page)).toHaveCount(0);
  // O Eliteens recebeu uma tentativa (o 503), com o corpo do contrato; o
  // reenvio é do cron do backend.
  const recebidos = await preCadastrosRecebidos(request);
  expect(recebidos).toHaveLength(1);
  expect(recebidos[0].corpo).toEqual(preCadastroPf(contrato, n8n.vendas[0]));
  soONomeDoJovem(recebidos[0].corpo);
  // O link foi ao n8n com o contrato: a linha do sucesso aparece.
  await expect(page.locator('[data-linha-ficha]')).toContainText(LINHA_FICHA);
  expect(await perguntasAoConecta(request)).toEqual([]);
});

test('o Eliteens recusando o dado (400): a venda fica enviada e a tela pede para avisar a coordenação, sem prometer reenvio', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  const preCadastro = respostasDoPreCadastro(page);
  await eliteensRecusando(request);
  await noDiaDaVenda(page);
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

  await finalizar(page).click();
  await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
  await expect(page.locator('[data-pre-cadastro="recusado"]')).toContainText(LINHA_RECUSADO);
  await expect(page.getByText(LINHA_REENVIO)).toHaveCount(0);
  expect(preCadastro).toEqual([201]);
  await page.screenshot({ path: PRINTS + '52-eliteens-sucesso-pre-cadastro-recusado.png', fullPage: true, animations: 'disabled' });
  expect(n8n.vendas).toHaveLength(1);
  expect(await preCadastrosRecebidos(request)).toHaveLength(1);
});

test('a venda que o n8n bloqueia (received: false) não manda o pré-cadastro e pede para avisar a coordenação', async ({ page, request }) => {
  const n8n = await n8nFalso(page, { received: false, motivo: 'valores_adulterados' });
  const preCadastro = respostasDoPreCadastro(page);
  await noDiaDaVenda(page);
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

  await finalizar(page).click();
  // O título é o de antes (comum aos fluxos); a linha diz o que fazer.
  await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
  await expect(page.locator('[data-pre-cadastro="bloqueada"]')).toContainText(LINHA_BLOQUEADA);
  // A reserva não vai ao Eliteens: sem a linha do link da ficha (TSK-1866).
  await expect(page.locator('[data-linha-ficha]')).toHaveCount(0);
  await expect(page.getByRole('button', { name: /Novo cadastro/ })).toBeEnabled();
  await page.screenshot({ path: PRINTS + '53-eliteens-sucesso-venda-bloqueada.png', fullPage: true, animations: 'disabled' });
  await page.waitForTimeout(1500);
  expect(n8n.vendas).toHaveLength(1);
  expect(preCadastro).toEqual([]);
  expect(await preCadastrosRecebidos(request)).toEqual([]);
});

test('celular (390 px): o participante do esboço, o uso de imagem autorizado e cartão à vista', async ({ browser, request }) => {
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
    await noDiaDaVenda(page);
    await entrar(page);
    await abrirEliteens(page);
    await contratante(page);
    await continuar(page);

    await participante(page);
    await participanteDoEsboco(page);
    await page.locator('#elt-instagram').check();
    await expect(page.locator('[data-faltas]')).toHaveCount(0);
    await page.screenshot({ path: PRINTS + '38-eliteens-participante-390.png', fullPage: true });
    await continuar(page);

    await turma(page, 'Externo', 'Online');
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
    await participanteNoResumo(page, 'Autorizado');
    await expect(page.locator('[data-turma-resumo]')).toHaveText(TURMA);
    await expect(page.locator('[data-origem-resumo]')).toHaveText('Externo');
    await expect(page.locator('[data-modalidade-resumo]')).toHaveText('Online');
    // ELT-261210 (o dia da venda), o 1 do cartão e cinco aleatórios.
    await expect(page.locator('[data-numero-contrato]')).toHaveText(/^ELT-2612101\d{5}$/);
    await expect(page.locator('[data-envio-nao-configurado]')).toHaveCount(0);
    await expect(finalizar(page)).toBeEnabled();
    await finalizar(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: PRINTS + '40-eliteens-resumo-390.png', fullPage: true });
    expect(n8n.vendas).toEqual([]);

    // O Eliteens fora (TSK-1850): a venda vai, a tela de sucesso mostra a linha
    // do reenvio, e nada vai de novo ao n8n.
    await eliteensFora(request);
    const contrato = await page.locator('[data-numero-contrato]').textContent();
    await finalizar(page).click();
    await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
    await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
    await expect(page.locator('[data-pre-cadastro="pendente"]')).toContainText(LINHA_REENVIO);
    await expect(page.locator('[data-linha-ficha]')).toContainText(LINHA_FICHA);
    await page.screenshot({ path: PRINTS + '49-eliteens-sucesso-pre-cadastro-pendente-390.png', fullPage: true });
    expect(n8n.vendas).toHaveLength(1);
    expect(n8n.outros).toEqual([]);
    // O uso de imagem autorizado vai no participante e no topo.
    expect(n8n.vendas[0].participante).toEqual(participanteDoN8n({ autorizacao_instagram: true }));
    expect(n8n.vendas[0].autorizacao_instagram).toBe(true);
    // O backend tentou uma vez; o corpo é o do celular: o cartão à vista.
    const recebidos = await preCadastrosRecebidos(request);
    expect(recebidos).toHaveLength(1);
    expect(recebidos[0].corpo).toEqual(preCadastroPf(contrato, n8n.vendas[0], {
      origem: 'externo', modalidade: 'online',
      pagamento: { forma: 'cartao', qtd_parcelas: 1, valor_parcela: 4990, valor_total: 4990 },
    }));
    soONomeDoJovem(recebidos[0].corpo);
    expect(await perguntasAoConecta(request)).toEqual([]);
  } finally {
    await contexto.close();
  }
});

test('contratante PJ: o CNPJ validado, o participante sem responsável, o POST da empresa e o pré-cadastro com ela', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  const preCadastro = respostasDoPreCadastro(page);
  await noDiaDaVenda(page);
  await entrar(page);
  await abrirEliteens(page);

  // 2. Empresa (o padrão): o "Validar CNPJ" traz a razão social e o endereço.
  // Nacionalidade, estado civil, profissão, RG e CPF não aparecem, e não há
  // conferência do Elite no Conecta (a do Casais).
  await contratantePJ(page);
  await expect(page.locator('#elt-logradouro')).toHaveValue(EMPRESA.logradouro);
  await expect(page.locator('#elt-numero')).toHaveValue(EMPRESA.numero);
  await expect(page.locator('#elt-complemento')).toHaveValue(EMPRESA.complemento);
  await expect(page.locator('#elt-bairro')).toHaveValue(EMPRESA.bairro);
  await expect(page.locator('#elt-cidade')).toHaveValue(EMPRESA.municipio);
  await expect(page.locator('#elt-uf')).toHaveValue(EMPRESA.uf);
  await expect(page.locator('#elt-cep')).toHaveValue('88010-001');
  for (const campo of ['#elt-nacionalidade', '#elt-estado-civil', '#elt-profissao', '#elt-rg', '#elt-cpf', '#elt-nome']) {
    await expect(page.locator(campo)).toHaveCount(0);
  }
  await expect(page.getByText(/Nacionalidade|Estado civil|Profissão/)).toHaveCount(0);
  await expect(page.locator('[data-conferencia]')).toHaveCount(0);
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  await page.screenshot({ path: PRINTS + '42-eliteens-contratante-pj.png', fullPage: true });
  // Outro CNPJ depois da consulta: a razão social e o endereço na tela são os
  // da empresa anterior, e a etapa só avança com a consulta do novo.
  await page.locator('#elt-cnpj').fill(OUTRO_CNPJ);
  await continuar(page);
  await expect(faltas(page)).toHaveText(['a consulta do CNPJ (o "Validar CNPJ")']);
  await page.locator('#elt-cnpj').fill(CNPJ);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.locator('[data-cnpj-encontrado]')).toBeVisible();
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  await continuar(page);

  // 3. Participante com a empresa contratando (TSK-1866): igual à PF, só o nome;
  // o responsável pelo jovem não é mais pedido (a família o preenche na ficha).
  await etapa(page, 'Participante');
  await participanteDoEsboco(page);
  await continuar(page);
  await expect(faltas(page)).toHaveText(['o nome completo do participante']);
  await participante(page);
  await expect(page.locator('[data-faltas]')).toHaveCount(0);
  await page.screenshot({ path: PRINTS + '68-eliteens-participante-pj.png', fullPage: true });
  await continuar(page);

  await turma(page, 'Externo', 'Presencial');
  await continuar(page);
  await boletoEm12(page);
  await continuar(page);

  // O Resumo da PJ: a empresa, o participante do esboço, a turma do mês, origem
  // e modalidade.
  await etapa(page, 'Confirme o pedido');
  await expect(page.locator('[data-tipo-pessoa-resumo]')).toHaveText('Empresa');
  await expect(page.locator('[data-razao-resumo]')).toHaveText(EMPRESA.razao_social);
  await expect(page.locator('[data-cnpj-resumo]')).toHaveText(CNPJ);
  await participanteNoResumo(page);
  await expect(page.locator('[data-turma-resumo]')).toHaveText(TURMA);
  await expect(page.locator('[data-origem-resumo]')).toHaveText('Externo');
  await expect(page.locator('[data-modalidade-resumo]')).toHaveText('Presencial');
  await page.screenshot({ path: PRINTS + '44-eliteens-resumo-pj.png', fullPage: true });
  const contrato = await page.locator('[data-numero-contrato]').textContent();
  expect(contrato).toMatch(/^ELT-2612103\d{5}$/);

  await finalizar(page).click();
  await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
  await expect(page.getByText(EMPRESA.razao_social, { exact: true }).first()).toBeVisible();
  await expect(page.locator('[data-linha-ficha]')).toContainText(LINHA_FICHA);
  await expect.poll(() => preCadastro).toEqual([201]);
  await expect(page.locator('[data-pre-cadastro]')).toHaveCount(0);
  await page.screenshot({ path: PRINTS + '50-eliteens-sucesso-pj.png', fullPage: true });
  expect(n8n.outros).toEqual([]);
  expect(n8n.vendas).toHaveLength(1);
  const [venda] = n8n.vendas;

  // O pré-cadastro da PJ: o contratante é a empresa (a razão social e o
  // endereço dela, sem o contato, que o Eliteens só lê na PF), e vai a empresa.
  const recebidos = await preCadastrosRecebidos(request);
  expect(recebidos).toHaveLength(1);
  expect(recebidos[0].corpo).toEqual(preCadastroPf(contrato, venda, {
    contratante: { tipo: 'PJ', nome: EMPRESA.razao_social, endereco: ENDERECO_PJ },
    empresa: { cnpj: '46821357000131', nome: EMPRESA.razao_social },
    origem: 'externo',
    modalidade: 'presencial',
  }));
  soONomeDoJovem(recebidos[0].corpo);

  // 4. O contratante empresa; o resto como na PF.
  const { comprovante_valores: valores, comprovante_erro: erro } = venda;
  expect(venda.contratante).toEqual({
    tipo_pessoa: 'PJ',
    nome: EMPRESA.razao_social,
    nacionalidade: null,
    estado_civil: null,
    profissao: null,
    rg: null,
    cpf: null,
    cnpj: '46821357000131',
    email: CONTATO_DA_EMPRESA.email,
    telefone: CONTATO_DA_EMPRESA.telefone,
    endereco: {
      logradouro: EMPRESA.logradouro, numero: EMPRESA.numero, complemento: EMPRESA.complemento,
      bairro: EMPRESA.bairro, cidade: EMPRESA.municipio, uf: EMPRESA.uf, cep: EMPRESA.cep,
    },
  });
  // Sem o responsável (TSK-1866): só o nome, o link da ficha e o uso de imagem.
  expect(venda.participante).toEqual(participanteDoN8n());
  expect(venda.participante.ficha_url).toBe(`${ELITEENS}/ficha/${recebidos[0].corpo.ficha.token}`);
  expect(venda.turma).toEqual({ codigo: TURMA, data_inicio: '2027-02-01' });
  expect(Object.keys(venda).filter((k) => !k.startsWith('comprovante') && k !== 'enviado_por')).toEqual([
    'id_venda', 'numero_contrato', 'produto', 'contratante', 'participante', 'turma', 'pagamento', 'autorizacao_instagram',
  ]);
  expect(JSON.stringify(venda)).not.toMatch(/origem|Externo|presencial/i);
  expect(erro).toBeNull();
  // O que é assinado é o mesmo da PF: o contratante não entra, e o backend
  // aceita a empresa sem mudança.
  expect(valores).toEqual({
    fluxo: 'eliteens', categoria_id: 'produtos', produto_id: 'eliteens', negociado: false,
    valor_total: 6564, valor_mensal: null, entrada: 6564, cronograma: [], protocolo: contrato,
    eliteens: { modalidade: 'parcelada', forma: 'boleto', qtd_parcelas: 12, valor_parcela: 547 },
    // Não assinado (TSK-1846): o CNPJ do contratante, só para recusar o de teste.
    cnpj: CNPJ.replace(/\D/g, ''),
  });
  expect(await validar(request, venda)).toEqual(expect.objectContaining({
    valido: true, fluxo: 'eliteens', protocolo: contrato, valor_total: '6564.00',
  }));
  // Nem a empresa fez o Eliteens perguntar ao Conecta.
  expect(await perguntasAoConecta(request)).toEqual([]);
});

test('celular (390 px), contratante PJ: o CNPJ validado, o participante do esboço e o Resumo da empresa', async ({ browser, request }) => {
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
    await noDiaDaVenda(page);
    await entrar(page);
    await abrirEliteens(page);
    await contratantePJ(page);
    await expect(page.locator('#elt-rg')).toHaveCount(0);
    await page.screenshot({ path: PRINTS + '45-eliteens-contratante-pj-390.png', fullPage: true });
    await continuar(page);

    await participante(page);
    await participanteDoEsboco(page);
    await expect(page.locator('[data-faltas]')).toHaveCount(0);
    await page.locator('[data-aviso-ficha]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: PRINTS + '46-eliteens-participante-pj-390.png', fullPage: true });
    await continuar(page);

    await turma(page, 'Elite Pro', 'Online');
    await continuar(page);

    await etapa(page, 'Pagamento');
    await page.locator('#elt-valor').fill('4.990,00');
    await page.locator('#elt-vencimento').fill('2027-01-15');
    await continuar(page);

    await etapa(page, 'Confirme o pedido');
    await expect(page.locator('[data-tipo-pessoa-resumo]')).toHaveText('Empresa');
    await expect(page.locator('[data-razao-resumo]')).toHaveText(EMPRESA.razao_social);
    await participanteNoResumo(page);
    await expect(page.locator('[data-turma-resumo]')).toHaveText(TURMA);
    await expect(page.locator('[data-origem-resumo]')).toHaveText('Elite Pro');
    await expect(page.locator('[data-modalidade-resumo]')).toHaveText('Online');
    // ELT-261210 (o dia da venda), o 0 do Pix e cinco aleatórios.
    await expect(page.locator('[data-numero-contrato]')).toHaveText(/^ELT-2612100\d{5}$/);
    await expect(page.locator('[data-envio-nao-configurado]')).toHaveCount(0);
    await expect(finalizar(page)).toBeEnabled();
    await page.locator('[data-ficha-resumo]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: PRINTS + '47-eliteens-resumo-pj-390.png', fullPage: true });
    expect(n8n.vendas).toEqual([]);

    // O Lobby sem gravar o pré-cadastro (TSK-1850): a rota responde 502 nas
    // três tentativas. A venda vai, a tela de sucesso pede para avisar a
    // coordenação, e nada vai de novo ao n8n nem ao Eliteens.
    let tentativas = 0;
    await page.route(`**${ROTA_DO_PRE_CADASTRO}`, (route) => {
      tentativas += 1;
      return route.fulfill({ status: 502, contentType: 'text/html', body: '<html>Bad Gateway</html>' });
    });
    await finalizar(page).click();
    await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
    // Enquanto o Lobby tenta (segundos), o "Novo cadastro" espera: trocar de
    // atendimento descartaria o aviso.
    await expect(page.locator('[data-pre-cadastro-enviando]')).toBeDisabled();
    await expect(page.locator('[data-pre-cadastro="nao_gravado"]')).toContainText(LINHA_NAO_GRAVADO, { timeout: 15 * 1000 });
    expect(tentativas).toBe(3);
    await expect(page.getByRole('button', { name: /Novo cadastro/ })).toBeEnabled();
    await expect(page.locator('[data-pre-cadastro-enviando]')).toHaveCount(0);
    await page.screenshot({ path: PRINTS + '51-eliteens-sucesso-nao-gravado-390.png', fullPage: true });
    expect(n8n.vendas).toHaveLength(1);
    expect(n8n.outros).toEqual([]);
    expect(await preCadastrosRecebidos(request)).toEqual([]);
    expect(await perguntasAoConecta(request)).toEqual([]);
  } finally {
    await contexto.close();
  }
});

// Até o Resumo da PF (boleto 12×), no dia da venda.
async function ateOResumoPf(page) {
  await noDiaDaVenda(page);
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
  return page.locator('[data-numero-contrato]').textContent();
}

const RESERVA_SEM_ELITEENS_URL = 'O link da ficha do Eliteens não está configurado neste servidor (ELITEENS_URL). A venda não foi enviada: avise a equipe técnica.';
const RESERVA_SEM_RESPOSTA = 'Não foi possível reservar o link da ficha do participante: o Lobby não respondeu. A venda não foi enviada: tente de novo.';
const erroDoEnvio = (page) => page.getByRole('alert').filter({ hasText: 'Não foi possível enviar.' });

test('a reserva do link da ficha falhando: o Finalizar mostra o erro e nada vai ao n8n; de novo, com o mesmo número, a venda vai', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  const ficha = respostasDaFicha(page);
  const contrato = await ateOResumoPf(page);

  // O backend sem a ELITEENS_URL (o 503 da rota, com a frase dela).
  await page.route(`**${ROTA_DA_FICHA}`, (route) => route.fulfill({
    status: 503, contentType: 'application/json', body: JSON.stringify({ erro: RESERVA_SEM_ELITEENS_URL }),
  }));
  await finalizar(page).click();
  await expect(erroDoEnvio(page)).toContainText(RESERVA_SEM_ELITEENS_URL);
  await etapa(page, 'Confirme o pedido');
  await expect(page.locator('[data-numero-contrato]')).toHaveText(contrato);
  await expect(finalizar(page)).toBeEnabled();
  await erroDoEnvio(page).scrollIntoViewIfNeeded();
  await page.screenshot({ path: PRINTS + '65-eliteens-reserva-falhou.png', fullPage: true });
  // Nada foi ao n8n, nem ao Eliteens, nem ao pré-cadastro.
  await page.waitForTimeout(500);
  expect(n8n.vendas).toEqual([]);
  expect(n8n.outros).toEqual([]);
  expect(await preCadastrosRecebidos(request)).toEqual([]);

  // A rota de volta: o mesmo número, e a venda vai com o link.
  await page.unroute(`**${ROTA_DA_FICHA}`);
  await finalizar(page).click();
  await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
  await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
  await expect(page.locator('[data-linha-ficha]')).toContainText(LINHA_FICHA);
  // A primeira é a do teste (o 503); a segunda, a do backend.
  expect(ficha).toEqual([503, 201]);
  expect(n8n.vendas).toHaveLength(1);
  expect(n8n.vendas[0].participante).toEqual(participanteDoN8n());
  await expect.poll(async () => (await preCadastrosRecebidos(request)).length).toBe(1);
});

test('o n8n fora no primeiro Finalizar: o de novo reserva o mesmo link (com o comprovante novo), e a venda vai com ele', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  const ficha = respostasDaFicha(page);
  const preCadastro = respostasDoPreCadastro(page);
  // O primeiro POST ao webhook da venda cai na rede; os outros vão ao n8n falso.
  const perdidas = [];
  await page.route(WEBHOOK_DA_VENDA, (route) => {
    if (route.request().method() === 'POST' && perdidas.length === 0) {
      perdidas.push(route.request().postDataJSON());
      return route.abort();
    }
    return route.fallback();
  });
  const contrato = await ateOResumoPf(page);

  await finalizar(page).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Não conseguimos enviar.' })).toBeVisible();
  expect(n8n.vendas).toEqual([]);
  expect(ficha).toEqual([201]);

  await finalizar(page).click();
  await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
  await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
  // A segunda reserva é a mesma (200): o mesmo link, e o comprovante é o novo.
  expect(ficha).toEqual([201, 200]);
  expect(n8n.vendas).toHaveLength(1);
  const [venda] = n8n.vendas;
  expect(venda.participante).toEqual(participanteDoN8n());
  expect(venda.participante.ficha_url).toBe(perdidas[0].participante.ficha_url);
  expect(venda.participante.ficha_expira_em).toBe(perdidas[0].participante.ficha_expira_em);
  expect(venda.comprovante).not.toBe(perdidas[0].comprovante);
  // A confirmação vai com o comprovante do segundo, e o Eliteens recebe o token do link.
  await expect.poll(() => preCadastro).toEqual([201]);
  const recebidos = await preCadastrosRecebidos(request);
  expect(recebidos).toHaveLength(1);
  expect(recebidos[0].corpo).toEqual(preCadastroPf(contrato, venda));
});

test('o número do contrato já é de outra venda (409 na reserva): nada vai ao n8n, a tela troca o número, e a venda vai com o novo', async ({ page, request }) => {
  const n8n = await n8nFalso(page);
  const ficha = respostasDaFicha(page);
  const contrato = await ateOResumoPf(page);

  // A primeira reserva bate no número de outra venda (os cinco dígitos
  // sorteados coincidiram); as outras vão ao backend.
  let recusadas = 0;
  await page.route(`**${ROTA_DA_FICHA}`, (route) => {
    if (recusadas > 0) return route.fallback();
    recusadas += 1;
    return route.fulfill({
      status: 409, contentType: 'application/json',
      body: JSON.stringify({ erro: 'Este número de contrato já é de outra venda.', motivo: 'numero_de_outra_venda' }),
    });
  });
  await finalizar(page).click();
  const aviso = page.getByRole('status').filter({ hasText: 'já é de outra venda' });
  await expect(aviso).toHaveText(new RegExp(
    `^sync_problemO número do contrato ${contrato} já é de outra venda, e passou a ser (ELT-\\d{6}3\\d{5})\\. Confira e finalize de novo\\.$`,
  ));
  const novo = (await aviso.textContent()).match(/passou a ser (ELT-\d{12})/)[1];
  expect(novo).not.toBe(contrato);
  // O mesmo dia e a mesma forma (o boleto, dígito 3): só os cinco sorteados mudam.
  expect(novo.slice(0, 11)).toBe(contrato.slice(0, 11));
  await etapa(page, 'Confirme o pedido');
  await expect(page.locator('[data-numero-contrato]')).toHaveText(novo);
  await expect(erroDoEnvio(page)).toHaveCount(0);
  await expect(finalizar(page)).toBeEnabled();
  await page.waitForTimeout(500);
  expect(n8n.vendas).toEqual([]);
  expect(await preCadastrosRecebidos(request)).toEqual([]);

  // O Finalizar de novo vai com o número novo, e com o link dele.
  await finalizar(page).click();
  await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
  await expect(page.locator('[data-protocolo]')).toHaveText(novo);
  expect(ficha).toEqual([409, 201]);
  expect(n8n.vendas).toHaveLength(1);
  const [venda] = n8n.vendas;
  expect(venda.id_venda).toBe(novo);
  expect(venda.numero_contrato).toBe(novo);
  expect(venda.participante).toEqual(participanteDoN8n());
  await expect.poll(async () => (await preCadastrosRecebidos(request)).length).toBe(1);
  const [recebido] = await preCadastrosRecebidos(request);
  expect(recebido.corpo).toEqual(preCadastroPf(novo, venda));
});

test('celular (390 px): a reserva sem resposta mostra o erro e não manda nada; de novo, a venda vai com o link', async ({ browser, request }) => {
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
    const contrato = await ateOResumoPf(page);
    // A rota que não responde (a rede, o proxy).
    await page.route(`**${ROTA_DA_FICHA}`, (route) => route.abort());
    await finalizar(page).click();
    await expect(erroDoEnvio(page)).toContainText(RESERVA_SEM_RESPOSTA);
    await erroDoEnvio(page).scrollIntoViewIfNeeded();
    await page.screenshot({ path: PRINTS + '66-eliteens-reserva-falhou-390.png', fullPage: true });
    await page.waitForTimeout(500);
    expect(n8n.vendas).toEqual([]);
    expect(await preCadastrosRecebidos(request)).toEqual([]);

    await page.unroute(`**${ROTA_DA_FICHA}`);
    await finalizar(page).click();
    await expect(page.getByRole('heading', { name: 'Venda enviada!' })).toBeVisible();
    await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
    await expect(page.locator('[data-linha-ficha]')).toContainText(LINHA_FICHA);
    await expect(page.locator('[data-pre-cadastro-enviando]')).toHaveCount(0, { timeout: 15 * 1000 });
    await expect(page.locator('[data-pre-cadastro]')).toHaveCount(0);
    await page.screenshot({ path: PRINTS + '67-eliteens-sucesso-link-da-ficha-390.png', fullPage: true });
    expect(n8n.vendas).toHaveLength(1);
    expect(n8n.vendas[0].participante).toEqual(participanteDoN8n());
    expect(n8n.outros).toEqual([]);
  } finally {
    await contexto.close();
  }
});

// Até o Resumo com o relógio parado em `antes` (PF, boleto 12×), conferindo a
// turma de novembro e o número do contrato.
async function ateOResumoNaVirada(page, numeroAntes) {
  await entrar(page);
  await abrirEliteens(page);
  await contratante(page);
  await continuar(page);
  await participante(page);
  await continuar(page);
  await etapa(page, 'Turma');
  await expect(page.locator('[data-turma-codigo]')).toHaveText('ELT-2026-11');
  await page.locator('#elt-turma-inicio').fill('2027-02-01');
  await botao(page, 'Externo').click();
  await botao(page, 'Completa').click();
  await continuar(page);
  await boletoEm12(page);
  await continuar(page);
  await etapa(page, 'Confirme o pedido');
  await expect(page.locator('[data-turma-resumo]')).toHaveText('ELT-2026-11');
  await expect(page.locator('[data-numero-contrato]')).toHaveText(numeroAntes);
}

// Um redesenho da tela sem mexer na venda: a volta à aba reconsulta os
// departamentos, e a resposta troca o estado do App.
async function redesenha(page) {
  const resposta = page.waitForResponse((r) => r.url().includes('/api/departamentos'));
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await resposta;
  await page.waitForTimeout(300);
}

test('o mês vira com o Resumo aberto: o Finalizar para, mostra a turma e o número novos, e o segundo envio leva os dois', async ({ page }) => {
  const n8n = await n8nFalso(page);
  // 23h58 de 30/11/2026 em Brasília: a turma de novembro.
  await page.clock.setFixedTime(new Date('2026-11-30T23:58:00-03:00'));
  await ateOResumoNaVirada(page, /^ELT-2611303\d{5}$/);

  // 00h01 de 01/12: o mês virou com o Resumo aberto. Um redesenho no meio (a
  // reconsulta dos departamentos) não troca a turma do Resumo sem aviso: ela é a
  // que ele mostrou ao abrir.
  await page.clock.setFixedTime(new Date('2026-12-01T00:01:00-03:00'));
  await redesenha(page);
  await expect(page.locator('[data-turma-resumo]')).toHaveText('ELT-2026-11');
  // O primeiro Finalizar não envia: mostra o número e a turma novos.
  await finalizar(page).click();
  await expect(page.getByRole('status').filter({ hasText: 'O dia virou' }))
    .toContainText(/o número do contrato passou a ser ELT-2612013\d{5}, e a turma passou a ser ELT-2026-12\./);
  await expect(page.locator('[data-turma-resumo]')).toHaveText('ELT-2026-12');
  await expect(page.locator('[data-numero-contrato]')).toHaveText(/^ELT-2612013\d{5}$/);
  expect(n8n.vendas).toEqual([]);

  // O segundo envia, com os dois novos.
  const contrato = await page.locator('[data-numero-contrato]').textContent();
  await finalizar(page).click();
  await expect(page.locator('[data-protocolo]')).toHaveText(contrato);
  expect(n8n.vendas).toHaveLength(1);
  expect(n8n.vendas[0].id_venda).toBe(contrato);
  expect(n8n.vendas[0].turma).toEqual({ codigo: 'ELT-2026-12', data_inicio: '2027-02-01' });
  expect(n8n.outros).toEqual([]);
});

test('aparelho em Manaus: o mês de Brasília vira e o dia do aparelho não; o Finalizar para só pela turma', async ({ browser }) => {
  const contexto = await browser.newContext({
    baseURL: process.env.E2E_URL,
    viewport: { width: 1440, height: 900 },
    locale: 'pt-BR',
    timezoneId: 'America/Manaus',
  });
  const page = await contexto.newPage();
  try {
    const n8n = await n8nFalso(page);
    // 22h58 de 30/11 em Manaus (23h58 em Brasília): a turma de novembro, o dia 30.
    await page.clock.setFixedTime(new Date('2026-11-30T23:58:00-03:00'));
    await ateOResumoNaVirada(page, /^ELT-2611303\d{5}$/);
    const numero = await page.locator('[data-numero-contrato]').textContent();

    // 23h01 em Manaus é 00h01 de 01/12 em Brasília: a turma vira, o dia do
    // aparelho (o do número do contrato) não.
    await page.clock.setFixedTime(new Date('2026-12-01T00:01:00-03:00'));
    await redesenha(page);
    await expect(page.locator('[data-turma-resumo]')).toHaveText('ELT-2026-11');
    await finalizar(page).click();
    await expect(page.getByRole('status').filter({ hasText: 'O dia virou' }))
      .toHaveText(/O dia virou desde que o Resumo abriu, e a turma passou a ser ELT-2026-12\. Confira e finalize de novo\./);
    await expect(page.locator('[data-turma-resumo]')).toHaveText('ELT-2026-12');
    await expect(page.locator('[data-numero-contrato]')).toHaveText(numero);
    expect(n8n.vendas).toEqual([]);

    await finalizar(page).click();
    await expect(page.locator('[data-protocolo]')).toHaveText(numero);
    expect(n8n.vendas).toHaveLength(1);
    expect(n8n.vendas[0].turma.codigo).toBe('ELT-2026-12');
    expect(n8n.outros).toEqual([]);
  } finally {
    await contexto.close();
  }
});

test('a resposta do CNPJ que chega depois de trocar para pessoa física não passa por cima do endereço da PF', async ({ page, request }) => {
  await n8nFalso(page);
  // A consulta do CNPJ fica presa aqui até o teste soltar; o resto segue para o
  // n8n falso. A rota registrada por último é a que responde primeiro.
  let soltar;
  const solta = new Promise((ok) => { soltar = ok; });
  await page.route('https://n8n.sejaap.com.br/webhook/brasilapi-cnpj', async (route) => {
    if (route.request().method() === 'POST') await solta;
    return route.fallback();
  });
  await entrar(page);
  await abrirEliteens(page);

  // Empresa: o consultor valida o CNPJ e, com a consulta no ar, passa para
  // pessoa física e digita o endereço dela.
  await page.locator('#elt-cnpj').fill(CNPJ);
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.getByRole('button', { name: /Buscando/ })).toBeVisible();
  await tipoPessoa(page, 'PF').click();
  await page.locator('#elt-logradouro').fill('Rua das Acácias');
  await page.locator('#elt-numero').fill('210');
  await page.locator('#elt-bairro').fill('Centro');
  await page.locator('#elt-cidade').fill('Palhoça');
  await page.locator('#elt-uf').fill('SC');

  // A resposta da empresa chega agora: fica de fora.
  const resposta = page.waitForEvent('requestfinished', (r) => r.url().includes('/webhook/brasilapi-cnpj'));
  soltar();
  await resposta;
  await page.waitForTimeout(500);
  await expect(page.locator('#elt-logradouro')).toHaveValue('Rua das Acácias');
  await expect(page.locator('#elt-numero')).toHaveValue('210');
  await expect(page.locator('#elt-cidade')).toHaveValue('Palhoça');
  // De volta à empresa, a busca não ficou presa no "Buscando…", e a razão
  // social não veio: dá para validar de novo.
  await expect(page.locator('[data-tipo-trocado]')).toHaveCount(0);
  await tipoPessoa(page, 'PJ').click();
  await expect(page.getByRole('button', { name: /Validar CNPJ/ })).toBeEnabled();
  await expect(page.locator('#elt-razao')).toHaveValue('');
  // O endereço digitado para a PF ficou, e a tela avisa para conferir se ele
  // vale para a empresa.
  await expect(page.locator('#elt-logradouro')).toHaveValue('Rua das Acácias');
  await expect(page.locator('[data-tipo-trocado]')).toContainText('Confira se valem para a empresa.');
  expect(await perguntasAoConecta(request)).toEqual([]);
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
