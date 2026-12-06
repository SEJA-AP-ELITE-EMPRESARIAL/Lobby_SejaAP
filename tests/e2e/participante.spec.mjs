/**
 * Ponta a ponta do participante de evento no passo Empresa (TSK-1763): o
 * index.html de verdade no Chromium, o backend local, o Conecta falso e a
 * Plataforma de Eventos falsa (`apoio/eventos_falso.py`, com o contrato de
 * `backend/tests/contratos/eventos/`). Rodar com `rodar-e2e.sh
 * participante.spec.mjs`, que sobe os quatro.
 *
 * O "Como confirmo" da tarefa:
 * 3. no computador (1366 px), o código em minúsculas: "É você?" com o nome, a
 *    empresa e o evento, e nada de CPF, e-mail, telefone nem CNPJ na tela ou na
 *    resposta; no sim, CNPJ, razão social, nome, CPF, e-mail e telefone
 *    preenchidos, com o nome do evento, e o CNPJ seguindo para a busca do n8n;
 *    o consultor corrige um campo e segue. E o "Não sou eu", o código que não
 *    existe e a pergunta antes de passar por cima do que já estava digitado;
 * 4. no celular (390 px), "Ler crachá do evento": a câmera (o Chromium com uma
 *    câmera falsa, que filma um QR do link do ingresso gerado aqui) lê o QR, e
 *    o fluxo segue como no código. O Chromium do Linux não tem o
 *    BarcodeDetector: quem lê é o jsQR de reserva, baixado da unpkg;
 * 5. sem login, a rota do Lobby dá 401 e a plataforma não recebe nada;
 * 6. nenhuma requisição do navegador vai à plataforma de eventos nem leva a
 *    chave de integração;
 * e a plataforma fora: o aviso no passo, e os campos seguem para digitar.
 *
 * Os webhooks do n8n (CNPJ e CEP) são respondidos pelo próprio teste, no
 * navegador. Pessoas, CPF e CNPJ inventados (de dígito válido). Os prints vão
 * para tests/e2e/prints-da-rodada/ (fora do git), ou para `E2E_PRINTS`.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { chromium, expect, test } from '@playwright/test';

const EVENTOS = process.env.E2E_EVENTOS;
const RAIZ = fileURLToPath(new URL('../../', import.meta.url));
const PRINTS = `${resolve(RAIZ, process.env.E2E_PRINTS || 'tests/e2e/prints-da-rodada')}/`;
const EMAIL = 'renata@e2e.sejaap.com.br';
// As do `apoio/eventos_falso.py` e do `apoio/settings_e2e.py`. Inventadas.
const CHAVE = 'chave-de-integracao-do-e2e-0123456789';
const TOKEN = 'tk_RTJFRG9Mb2JieURhVHNrMTc2Mw';
const LINK_DO_INGRESSO = `https://eventos.sejaap.com.br/ingresso/${TOKEN}`;
// O participante do contrato (`participante_200.json`), como a tela o mostra.
const P = {
  nome: 'Otávio Brandão Exemplo',
  empresa: 'Metalúrgica Serra Azul Ltda',
  evento: 'Alta Performance nos Negócios · Turma Jan/27',
  cnpj: '11.417.827/0001-11',
  cpf: '854.337.282-85',
  email: 'otavio@exemplo.invalid',
  telefone: '(19) 99812-4470',
};
// O que nunca aparece antes do sim, em nenhuma forma.
const DOCUMENTOS = [P.cnpj, '11417827000111', P.cpf, '85433728285', P.email, P.telefone, '19998124470', '5519998124470', '23.456.789-0'];
const NAO_ACHEI = 'Não achei esse participante.';
const FORA = 'Não deu para consultar a plataforma de eventos agora. Preencha os dados à mão.';

mkdirSync(PRINTS, { recursive: true });

/** O n8n de mentira: o CNPJ responde a empresa do participante. Nada vai ao de verdade. */
async function n8nFalso(page, { lentos = {}, falham = [] } = {}) {
  const cnpjs = [];
  const cors = { 'Access-Control-Allow-Origin': '*', 'Access-Control-Allow-Headers': 'content-type', 'Access-Control-Allow-Methods': 'POST, OPTIONS' };
  await page.route('https://n8n.sejaap.com.br/**', async (route) => {
    const pedido = route.request();
    const caminho = new URL(pedido.url()).pathname;
    if (pedido.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    if (caminho === '/webhook/brasilapi-cnpj') {
      const corpo = pedido.postDataJSON();
      cnpjs.push(corpo);
      // Um CNPJ "lento": responde depois, com a empresa dele.
      const digitos = String(JSON.stringify(corpo)).replace(/\D/g, '').slice(0, 14);
      if (falham.includes(digitos)) return route.fulfill({ status: 500, headers: cors, body: '' });
      const lento = lentos[digitos];
      if (lento) {
        await new Promise((ok) => setTimeout(ok, lento.ms));
        return route.fulfill({
          status: 200, headers: cors, contentType: 'application/json',
          body: JSON.stringify({ razao_social: lento.razao, logradouro: 'Rua Errada', numero: '1', bairro: 'Outro', municipio: 'Outra', uf: 'RJ', cep: '20000000' }),
        });
      }
      return route.fulfill({
        status: 200, headers: cors, contentType: 'application/json',
        body: JSON.stringify({
          razao_social: P.empresa, logradouro: 'Rua das Forjas', numero: '1200', complemento: '',
          bairro: 'Distrito Industrial', municipio: 'Campinas', uf: 'SP', cep: '13069000',
        }),
      });
    }
    return route.abort();
  });
  return { cnpjs };
}

/** Tudo o que o navegador pede, para o passo 6. */
function vigia(page) {
  const pedidos = [];
  page.on('request', (r) => pedidos.push({ url: r.url(), headers: r.headers(), corpo: r.postData() || '' }));
  return pedidos;
}

function conferePedidos(pedidos) {
  const daPlataforma = pedidos.filter((p) => p.url.startsWith(EVENTOS) || p.url.includes('eventos.sejaap.com.br'));
  expect(daPlataforma, 'o navegador falou com a plataforma de eventos').toEqual([]);
  const comAChave = pedidos.filter((p) => JSON.stringify(p.headers).includes(CHAVE) || p.corpo.includes(CHAVE) || p.url.includes(CHAVE));
  expect(comAChave, 'a chave de integração apareceu no navegador').toEqual([]);
  // O que vai ao backend do Lobby: só /api/eventos/…
  const rotas = new Set(pedidos.filter((p) => p.url.includes('/api/eventos/')).map((p) => new URL(p.url).pathname));
  for (const rota of rotas) expect(rota).toMatch(/^\/api\/eventos\/(integracao|participante\/(busca|confirmacao))$/);
}

async function consultasNaPlataforma(request) {
  return (await request.get(`${EVENTOS}/_consultas`)).json();
}

const categoria = (page, nome) => page.locator('button.cat-card').filter({ has: page.getByText(nome, { exact: true }) });

async function entrar(page) {
  await page.goto('/');
  await page.getByLabel('E-mail').fill(EMAIL);
  await page.getByLabel('Senha').fill('senha-do-e2e');
  await page.locator('form button[type=submit]').click();
  await expect(categoria(page, 'Elite')).toBeVisible({ timeout: 30 * 1000 });
}

async function passoEmpresa(page) {
  await categoria(page, 'Elite').click();
  await expect(page.getByRole('heading', { name: 'Dados do cliente' })).toBeVisible();
  await expect(page.locator('[data-participante-evento]')).toBeVisible();
}

const cartao = (page) => page.locator('[data-participante-evento]');
const eVoce = (page) => page.locator('[data-e-voce]');
const aviso = (page) => page.locator('[data-aviso-participante]');
const campos = {
  cnpj: '#emp-cnpj', razao: '#emp-razao', nome: '#rep-nome', cpf: '#rep-cpf', email: '#rep-email', telefone: '#rep-telefone',
};

async function camposVazios(page) {
  for (const id of Object.values(campos)) await expect(page.locator(id)).toHaveValue('');
}

async function buscaCodigo(page, codigo) {
  await page.locator('#ev-codigo').fill(codigo);
  const [resposta] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/eventos/participante/busca')),
    cartao(page).getByRole('button', { name: 'Buscar' }).click(),
  ]);
  return resposta;
}

/** A busca mostrou SÓ nome, empresa e evento — na resposta e na tela. */
async function soOResumo(page, resposta, { vazios = true } = {}) {
  const corpo = await resposta.text();
  expect(Object.keys(JSON.parse(corpo)).sort()).toEqual(['consulta', 'empresa', 'evento', 'nome', 'validade']);
  for (const doc of DOCUMENTOS) expect(corpo).not.toContain(doc);
  await expect(eVoce(page)).toContainText('É você?');
  await expect(eVoce(page)).toContainText(P.nome);
  await expect(eVoce(page)).toContainText(P.empresa);
  await expect(eVoce(page)).toContainText(P.evento);
  const tela = await page.locator('body').innerText();
  for (const doc of DOCUMENTOS) expect(tela).not.toContain(doc);
  if (vazios) await camposVazios(page);
}

async function preenchidos(page) {
  await expect(page.locator(campos.cnpj)).toHaveValue(P.cnpj);
  await expect(page.locator(campos.razao)).toHaveValue(P.empresa);
  await expect(page.locator(campos.nome)).toHaveValue(P.nome);
  await expect(page.locator(campos.cpf)).toHaveValue(P.cpf);
  await expect(page.locator(campos.email)).toHaveValue(P.email);
  await expect(page.locator(campos.telefone)).toHaveValue(P.telefone);
  await expect(page.locator('[data-evento-preenchido]')).toContainText(P.evento);
}

test.beforeEach(async ({ request }) => {
  await request.post(`${EVENTOS}/_voltar`);
  await request.post(`${EVENTOS}/_consultas/limpar`);
});

test('computador: o código em minúsculas, "É você?", o sim preenche e o consultor corrige e segue', async ({ page, request }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const pedidos = vigia(page);
  const n8n = await n8nFalso(page);
  await entrar(page);
  await passoEmpresa(page);

  // No computador não há câmera: só o código.
  await expect(cartao(page).getByRole('button', { name: 'Ler crachá do evento' })).toHaveCount(0);
  await expect(page.locator('#ev-codigo')).toBeVisible();
  await page.screenshot({ path: PRINTS + '23-participante-empresa-1366.png' });

  // O código que não existe.
  await buscaCodigo(page, 'zz9z');
  await expect(aviso(page)).toContainText(NAO_ACHEI);
  await camposVazios(page);

  // O código certo, em minúsculas: só o resumo.
  await soOResumo(page, await buscaCodigo(page, 'k7xm'));
  await page.screenshot({ path: PRINTS + '24-participante-e-voce-1366.png' });

  // "Não sou eu": nada é preenchido, e o código volta a ser digitado.
  await eVoce(page).getByRole('button', { name: 'Não sou eu' }).click();
  await expect(eVoce(page)).toHaveCount(0);
  await expect(aviso(page)).toContainText('Nada foi preenchido');
  await expect(page.locator('#ev-codigo')).toHaveValue('');
  await expect(page.locator('#ev-codigo')).toBeFocused();
  await camposVazios(page);

  // De novo, e o sim.
  await soOResumo(page, await buscaCodigo(page, 'k7xm'));
  const [confirmacao] = await Promise.all([
    page.waitForResponse((r) => r.url().endsWith('/api/eventos/participante/confirmacao')),
    eVoce(page).getByRole('button', { name: 'Sim, sou eu' }).click(),
  ]);
  expect(confirmacao.status()).toBe(200);
  await preenchidos(page);
  // O CNPJ seguiu para a busca do n8n, como se tivesse sido digitado.
  await expect(page.getByText('Dados encontrados na Receita Federal')).toBeVisible();
  expect(n8n.cnpjs.length).toBe(1);
  await expect(page.locator('#emp-cnpj')).toHaveValue(P.cnpj);
  await page.screenshot({ path: PRINTS + '25-participante-preenchido-1366.png', fullPage: true });

  // O consultor corrige um campo e segue.
  await page.locator(campos.telefone).fill('19 3232-1010');
  await expect(page.locator(campos.telefone)).toHaveValue('(19) 3232-1010');
  await page.getByRole('button', { name: /Continuar/ }).click();
  await expect(page.getByRole('heading', { name: 'Selecione o produto a contratar' })).toBeVisible();
  await page.getByRole('button', { name: /Voltar/ }).click();
  await expect(page.locator(campos.telefone)).toHaveValue('(19) 3232-1010');

  // A plataforma recebeu as três buscas pelo código, todas com a chave.
  const consultas = await consultasNaPlataforma(request);
  expect(consultas).toEqual([
    { campo: 'codigo', autorizado: true }, { campo: 'codigo', autorizado: true }, { campo: 'codigo', autorizado: true },
  ]);
  conferePedidos(pedidos);
});

test('computador: não passa por cima do que já foi digitado sem perguntar', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const pedidos = vigia(page);
  await n8nFalso(page);
  await entrar(page);
  await passoEmpresa(page);

  await page.locator(campos.email).fill('compras@outra-empresa.invalid');
  await page.locator(campos.nome).fill('Otávio Brandão Exemplo');
  await soOResumo(page, await buscaCodigoSemConferirVazios(page, 'K7-XM'), { vazios: false });
  for (const id of [campos.cnpj, campos.razao, campos.cpf, campos.telefone]) await expect(page.locator(id)).toHaveValue('');
  await eVoce(page).getByRole('button', { name: 'Sim, sou eu' }).click();
  // O nome é o mesmo (não é conflito); o e-mail é outro.
  const pergunta = page.locator('[data-substituir]');
  await expect(pergunta).toContainText('Já há dados digitados');
  await expect(pergunta).toContainText('E-mail');
  await expect(pergunta).not.toContainText('Nome');
  await expect(page.locator(campos.email)).toHaveValue('compras@outra-empresa.invalid');
  await page.screenshot({ path: PRINTS + '26-participante-substituir-1366.png' });

  await expect(pergunta).toContainText('Mantendo o digitado, o representante fica como está.');
  await pergunta.getByRole('button', { name: 'Manter o digitado' }).click();
  // O representante tinha conflito: fica inteiro como estava (o e-mail de uma
  // pessoa não ganha o CPF e o telefone de outra). A empresa, vazia, entra.
  await expect(page.locator(campos.email)).toHaveValue('compras@outra-empresa.invalid');
  await expect(page.locator(campos.cpf)).toHaveValue('');
  await expect(page.locator(campos.telefone)).toHaveValue('');
  await expect(page.locator(campos.cnpj)).toHaveValue(P.cnpj);
  await expect(page.locator(campos.razao)).toHaveValue(P.empresa);
  await expect(page.locator('[data-evento-preenchido]')).toContainText(P.evento);

  // E o "Substituir", numa segunda busca.
  await buscaCodigoSemConferirVazios(page, 'k7xm');
  await eVoce(page).getByRole('button', { name: 'Sim, sou eu' }).click();
  await page.locator('[data-substituir]').getByRole('button', { name: 'Substituir' }).click();
  await expect(page.locator(campos.email)).toHaveValue(P.email);
  await expect(page.locator(campos.cpf)).toHaveValue(P.cpf);
  await expect(page.locator(campos.telefone)).toHaveValue(P.telefone);
  conferePedidos(pedidos);

  async function buscaCodigoSemConferirVazios(p, codigo) {
    await p.locator('#ev-codigo').fill(codigo);
    const [r] = await Promise.all([
      p.waitForResponse((x) => x.url().endsWith('/api/eventos/participante/busca')),
      cartao(p).getByRole('button', { name: 'Buscar' }).click(),
    ]);
    const corpo = await r.text();
    for (const doc of DOCUMENTOS) expect(corpo).not.toContain(doc);
    await expect(eVoce(p)).toContainText(P.nome);
    return { text: async () => corpo };
  }
});

test('computador: "Manter o digitado" com conflito na empresa e no representante não preenche nada nem diz que preencheu', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await n8nFalso(page);
  await entrar(page);
  await passoEmpresa(page);
  await page.locator(campos.cnpj).fill('22.122.190/0001-52');
  await page.locator(campos.email).fill('compras@outra-empresa.invalid');
  await page.locator('#ev-codigo').fill('k7xm');
  await cartao(page).getByRole('button', { name: 'Buscar' }).click();
  await eVoce(page).getByRole('button', { name: 'Sim, sou eu' }).click();
  const pergunta = page.locator('[data-substituir]');
  await expect(pergunta).toContainText('a empresa e o representante ficam como estão');
  await pergunta.getByRole('button', { name: 'Manter o digitado' }).click();
  await expect(aviso(page)).toContainText('Nada foi preenchido');
  await expect(page.locator('[data-evento-preenchido]')).toHaveCount(0);
  await expect(page.locator(campos.cnpj)).toHaveValue('22.122.190/0001-52');
  await expect(page.locator(campos.email)).toHaveValue('compras@outra-empresa.invalid');
  for (const id of [campos.razao, campos.nome, campos.cpf, campos.telefone]) await expect(page.locator(id)).toHaveValue('');
});

test('computador: o que se digita enquanto o "Sim" está a caminho também é perguntado antes de substituir', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await n8nFalso(page);
  // A confirmação demora 2 s a chegar.
  await page.route('**/api/eventos/participante/confirmacao', async (route) => {
    await new Promise((ok) => setTimeout(ok, 2000));
    return route.continue();
  });
  await entrar(page);
  await passoEmpresa(page);
  await page.locator('#ev-codigo').fill('k7xm');
  await cartao(page).getByRole('button', { name: 'Buscar' }).click();
  await eVoce(page).getByRole('button', { name: 'Sim, sou eu' }).click();
  // No meio, o consultor digita o e-mail.
  await page.locator(campos.email).fill('digitado-no-meio@exemplo.invalid');
  const pergunta = page.locator('[data-substituir]');
  await expect(pergunta).toContainText('E-mail', { timeout: 10 * 1000 });
  await expect(page.locator(campos.email)).toHaveValue('digitado-no-meio@exemplo.invalid');
});

test('computador: trocar o CNPJ digitado pelo da inscrição tira o endereço da empresa anterior', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  // A busca do CNPJ da inscrição falha: o endereço da anterior não fica.
  await n8nFalso(page, { falham: ['11417827000111'] });
  await entrar(page);
  await passoEmpresa(page);
  await page.locator(campos.cnpj).fill('22.122.190/0001-52');
  await page.getByPlaceholder('Rua, avenida, etc.').fill('Rua da Empresa Anterior');
  await page.locator('#ev-codigo').fill('k7xm');
  await cartao(page).getByRole('button', { name: 'Buscar' }).click();
  await eVoce(page).getByRole('button', { name: 'Sim, sou eu' }).click();
  const pergunta = page.locator('[data-substituir]');
  await expect(pergunta).toContainText('o endereço e a inscrição estadual digitados saem');
  await pergunta.getByRole('button', { name: 'Substituir' }).click();
  await expect(page.locator(campos.cnpj)).toHaveValue(P.cnpj);
  await expect(page.getByText('Não foi possível consultar. Preencha manualmente.')).toBeVisible();
  await expect(page.getByPlaceholder('Rua, avenida, etc.')).toHaveValue('');
  await expect(page.locator(campos.razao)).toHaveValue(P.empresa);
});

test('computador: a busca do CNPJ digitado ainda no ar não passa por cima do CNPJ da inscrição', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  const n8n = await n8nFalso(page, { lentos: { '22122190000152': { ms: 3000, razao: 'Empresa Digitada Antes Ltda' } } });
  await entrar(page);
  await passoEmpresa(page);

  // O consultor digita um CNPJ e manda validar; a resposta demora.
  await page.locator(campos.cnpj).fill('22.122.190/0001-52');
  await page.getByRole('button', { name: /Validar CNPJ/ }).click();
  await expect(page.getByRole('button', { name: /Buscando/ })).toBeVisible();
  // No meio, o participante: o CNPJ da inscrição substitui o digitado.
  await page.locator('#ev-codigo').fill('k7xm');
  await cartao(page).getByRole('button', { name: 'Buscar' }).click();
  await eVoce(page).getByRole('button', { name: 'Sim, sou eu' }).click();
  await page.locator('[data-substituir]').getByRole('button', { name: 'Substituir' }).click();
  await expect(page.locator(campos.cnpj)).toHaveValue(P.cnpj);
  // A busca do CNPJ da inscrição saiu, e a resposta velha chega depois sem mexer.
  await expect.poll(() => n8n.cnpjs.length).toBe(2);
  await page.waitForTimeout(3500);
  await expect(page.locator(campos.razao)).toHaveValue(P.empresa);
  await expect(page.locator('#emp-cnpj')).toHaveValue(P.cnpj);
  await expect(page.getByText('Dados encontrados na Receita Federal')).toBeVisible();
  await expect(page.locator('input[value="Rua Errada"]')).toHaveCount(0);
});

/**
 * Um vídeo Y4M (o formato da câmera falsa do Chromium) que filma o QR: a matriz
 * vem do qrcode-generator que o próprio index.html já carrega.
 */
function videoDoQr(matriz) {
  const W = 640, H = 480;
  const n = matriz.length;
  const modulo = Math.floor((Math.min(W, H) * 0.85) / (n + 8));
  const lado = (n + 8) * modulo;
  const x0 = Math.floor((W - lado) / 2), y0 = Math.floor((H - lado) / 2);
  const Y = Buffer.alloc(W * H, 120);
  for (let y = 0; y < lado; y++) Y.fill(255, (y0 + y) * W + x0, (y0 + y) * W + x0 + lado);
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (!matriz[r][c]) continue;
      for (let dy = 0; dy < modulo; dy++) {
        const inicio = (y0 + (r + 4) * modulo + dy) * W + x0 + (c + 4) * modulo;
        Y.fill(0, inicio, inicio + modulo);
      }
    }
  }
  const UV = Buffer.alloc((W / 2) * (H / 2), 128);
  const quadro = Buffer.concat([Buffer.from('FRAME\n'), Y, UV, UV]);
  return Buffer.concat([Buffer.from(`YUV4MPEG2 W${W} H${H} F10:1 Ip A1:1 C420jpeg\n`), quadro, quadro, quadro]);
}

test('celular (390 px): "Ler crachá do evento" lê o QR do ingresso e o fluxo segue como no código', async ({ page, request }) => {
  // A matriz do QR do link do ingresso, pelo qrcode-generator da página.
  await page.goto('/');
  await page.waitForFunction(() => typeof window.qrcode === 'function');
  const matriz = await page.evaluate((texto) => {
    const qr = window.qrcode(0, 'M');
    qr.addData(texto);
    qr.make();
    const n = qr.getModuleCount();
    return Array.from({ length: n }, (_, r) => Array.from({ length: n }, (__, c) => qr.isDark(r, c)));
  }, LINK_DO_INGRESSO);
  const video = join(tmpdir(), `lobby-e2e-qr-${process.pid}.y4m`);
  writeFileSync(video, videoDoQr(matriz));

  // Um Chromium com a câmera falsa filmando o QR, num celular de 390 px.
  const navegador = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
  });
  try {
    const contexto = await navegador.newContext({
      baseURL: process.env.E2E_URL, viewport: { width: 390, height: 844 }, deviceScaleFactor: 2,
      isMobile: true, hasTouch: true, locale: 'pt-BR', timezoneId: 'America/Sao_Paulo', permissions: ['camera'],
    });
    const celular = await contexto.newPage();
    const pedidos = vigia(celular);
    await n8nFalso(celular);
    await entrar(celular);
    await passoEmpresa(celular);

    const botao = cartao(celular).getByRole('button', { name: 'Ler crachá do evento' });
    await expect(botao).toBeVisible();
    await expect(celular.locator('#ev-codigo')).toBeVisible();
    await celular.screenshot({ path: PRINTS + '27-participante-empresa-390.png' });

    const busca = celular.waitForResponse((r) => r.url().endsWith('/api/eventos/participante/busca'), { timeout: 60 * 1000 });
    await botao.click();
    // Sem print da câmera aberta: a falsa entrega o QR no primeiro quadro, e a
    // leitura fecha a câmera antes de o print pegar a imagem.
    await expect(celular.locator('[data-leitor-qr] video')).toBeVisible();
    // A câmera leu o QR (pelo jsQR: o Chromium do Linux não tem BarcodeDetector).
    await soOResumo(celular, await busca);
    // E a câmera desligou ao ler.
    await expect(celular.locator('[data-leitor-qr]')).toHaveCount(0);
    expect(await celular.evaluate(() => typeof window.BarcodeDetector)).toBe('undefined');
    expect(await celular.evaluate(() => typeof window.jsQR)).toBe('function');
    await celular.screenshot({ path: PRINTS + '28-participante-e-voce-390.png' });

    await eVoce(celular).getByRole('button', { name: 'Sim, sou eu' }).click();
    await preenchidos(celular);
    await celular.screenshot({ path: PRINTS + '29-participante-preenchido-390.png', fullPage: true });

    // Foi à plataforma pelo token (o link do QR fica no backend), com a chave.
    expect(await consultasNaPlataforma(request)).toEqual([{ campo: 'token', autorizado: true }]);
    conferePedidos(pedidos);
    await contexto.close();
  } finally {
    await navegador.close();
  }
});

test('sem login, a rota do Lobby dá 401 e a plataforma não recebe nada', async ({ request }) => {
  for (const corpo of [{ codigo: 'K7XM' }, { qr: LINK_DO_INGRESSO }]) {
    const r = await request.post('/api/eventos/participante/busca', { data: corpo });
    expect(r.status()).toBe(401);
    expect(await r.text()).not.toContain(P.nome);
  }
  const r = await request.post('/api/eventos/participante/confirmacao', { data: { consulta: 'a'.repeat(43), confirmado: true } });
  expect(r.status()).toBe(401);
  expect(await consultasNaPlataforma(request)).toEqual([]);
});

// Por último: depois de uma falha, o backend pausa as perguntas por 30 s.
test('a plataforma fora: o aviso no passo, e os campos seguem para digitar à mão', async ({ page, request }) => {
  await page.setViewportSize({ width: 1366, height: 768 });
  await n8nFalso(page);
  await entrar(page);
  await passoEmpresa(page);
  await request.post(`${EVENTOS}/_cair`);

  const resposta = await buscaCodigo(page, 'K7XM');
  expect(resposta.status()).toBe(503);
  await expect(aviso(page)).toContainText(FORA);
  await expect(eVoce(page)).toHaveCount(0);
  await page.locator(campos.razao).fill('Digitada à Mão Ltda');
  await expect(page.locator(campos.razao)).toHaveValue('Digitada à Mão Ltda');
  await page.screenshot({ path: PRINTS + '30-participante-plataforma-fora-1366.png' });
  await request.post(`${EVENTOS}/_voltar`);
});
