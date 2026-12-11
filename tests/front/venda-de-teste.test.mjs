// A venda com CNPJ de teste (TSK-1846) no `index.html`, sem navegador.
//
//     node --test tests/front/venda-de-teste.test.mjs
//
// Roda os trechos de JS puro do próprio index.html (a sessão, o comprovante, o
// envio ao n8n e o trecho entre as máscaras e o "Logo", com validadores, a
// consulta do CNPJ e os blocos do Casais e do Eliteens), com um `fetch` de
// mentira, e confere:
//
// - a lista vem do backend (`/api/venda/cnpjs-de-teste`), e o index.html não a traz;
// - os três falsos passam no `isCNPJ` só com a lista; o resto dos inválidos, não;
// - a consulta de um falso preenche "Empresa Teste N" sem chamar o webhook
//   `brasilapi-cnpj`; o que faz o papel do real segue a consulta normal;
// - a venda com um CNPJ da lista não pede o comprovante nem posta no webhook:
//   volta um `VendaDeTeste` com o payload que teria saído;
// - sem a lista na abertura, o envio a busca; o 401 dela para a venda.
//
// Só os três falsos aparecem aqui (regra de nomes reais). No papel do real (um
// CNPJ da lista sem nome, que segue a consulta normal), um CNPJ válido que os
// testes do Casais já usam.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

function entre(inicio, fim, { incluiFim = false } = {}) {
  const i = html.indexOf(inicio);
  const f = html.indexOf(fim, i + 1);
  assert.ok(i > 0 && f > i, `o trecho "${inicio.slice(0, 50)}" sumiu do index.html — ajuste os marcadores`);
  return html.slice(i, incluiFim ? f + fim.length : f);
}

const TRECHOS = [
  entre('/* ===== Login central em manutenção (TSK-1238) ===== */', '/* ===== fim do login central em manutenção ===== */', { incluiFim: true }),
  entre('/* ===== Sessão do Lobby (TSK-1513) ===== */', '/* ===== fim da sessão do Lobby ===== */', { incluiFim: true }),
  entre('class ComprovanteRecusado extends Error', '// ===== Máscaras ====='),
  // Inclui o bloco dos CNPJs de teste, os validadores, a consulta do CNPJ, o
  // `postCadastro` e os blocos do Casais e do Eliteens.
  entre('// ===== Máscaras =====', '/* ===== Logo')
    .replace(/^let COBRANCA/m, 'var COBRANCA').replace(/^let CATS/m, 'var CATS'),
].join('\n');

const EXPOSTOS = [
  'sessaoLobby', 'iniciaSessao', 'encerraSessao', 'enviaVenda', 'criaEnviaEsta', 'fimDeSessao',
  'cnpjsDeTeste', 'guardaCnpjsDeTeste', 'carregaCnpjsDeTeste', 'ehCnpjDeTeste', 'nomeDoCnpjDeTeste',
  'cnpjDeTesteNaVenda', 'VendaDeTeste', 'seloDaConsultaDoCnpj', 'CNPJS_DE_TESTE_ROTA',
  'isCNPJ', 'fetchCnpj', 'payloadDoCasais', 'valoresDoCasais', 'payloadDoEliteens', 'valoresDoEliteens',
  'conferenciaVaziaCasais', 'vendaEliteensEmBranco',
  // O pré-cadastro do Eliteens (TSK-1850), que vai ao Lobby depois da venda.
  'preCadastroDoEliteens', 'enviaPreCadastroEliteens', 'ELITEENS_PRE_CADASTRO_ROTA',
];

const FALSO_1 = '11.111.111/1000-00';
const FALSO_2 = '22.222.222/2000-00';
const FALSO_3 = '33.333.333/3000-00';
const FORA_DA_LISTA = '44.444.444/4000-00';
const DE_VERDADE = '22.122.190/0001-52';
// No papel do real: da lista, sem nome, e válido no dígito.
const NO_PAPEL_DO_REAL = '37.598.418/0001-52';
const LISTA = {
  11111111100000: 'Empresa Teste 1', 22222222200000: 'Empresa Teste 2', 33333333300000: 'Empresa Teste 3',
  37598418000152: null,
};

const WEBHOOK = 'https://n8n.sejaap.com.br/webhook/onboarding-cliente-elite';
// O webhook da consulta mora no topo do index.html, fora dos trechos: vem de lá.
const CNPJ_WEBHOOK_URL = (html.match(/^const CNPJ_WEBHOOK_URL = '([^']+)';/m) || [])[1];
// O webhook de envio do Eliteens, ligado na TSK-1850: também do topo do index.html.
const ELITEENS_WEBHOOK = (html.match(/^const ELITEENS_SEND_WEBHOOK_URL = '([^']+)';/m) || [])[1];
assert.equal(ELITEENS_WEBHOOK, 'https://n8n.sejaap.com.br/webhook/onboarding-cliente-eliteens');
assert.equal(CNPJ_WEBHOOK_URL, 'https://n8n.sejaap.com.br/webhook/brasilapi-cnpj');
const resposta = (status, corpo) => ({
  status, ok: status >= 200 && status < 300,
  json: async () => { if (corpo === undefined) throw new Error('sem corpo'); return corpo; },
});

function fetchDeMentira(regra) {
  const chamadas = [];
  const f = async (url, init = {}) => {
    chamadas.push({ url, init, corpo: init.body ? JSON.parse(init.body) : null });
    return regra(url, init);
  };
  f.chamadas = chamadas;
  f.para = (trecho) => chamadas.filter((c) => c.url.includes(trecho));
  return f;
}

const LOGIN_OK = {
  token: 'eyJ.sessao.da-carla', exp: Math.floor(Date.now() / 1000) + 3600, nome: 'Carla Consultora',
  email: 'carla@sejaap.com.br', papel: '', podeAutorizarNegociacao: false,
};

// O mundo: a rota da lista responde LISTA, o comprovante assina, o n8n recebe.
function regraPadrao(url) {
  if (url === '/api/venda/cnpjs-de-teste') return resposta(200, { cnpjs: LISTA });
  if (url === '/api/venda/comprovante') return resposta(200, { comprovante: 'uuid.hmac' });
  if (url.includes('brasilapi-cnpj')) return resposta(200, { razao_social: 'Quintal Azul Comércio de Plantas Ltda', cep: '88010400' });
  if (url.includes('n8n.sejaap.com.br')) return resposta(200, { received: true });
  return resposta(404, {});
}

// Um `sessionStorage` de verdade, em memória, para a reserva da lista.
function guardaEmMemoria() {
  const itens = new Map();
  return {
    itens,
    getItem: (k) => (itens.has(k) ? itens.get(k) : null),
    setItem: (k, v) => { itens.set(k, String(v)); },
    removeItem: (k) => { itens.delete(k); },
  };
}

function lobby({ regra = regraPadrao, lista = LISTA, logado = true, guarda = { getItem: () => null, setItem: () => {}, removeItem: () => {} } } = {}) {
  const fetch = fetchDeMentira(regra);
  const api = new Function(
    'fetch', 'sessionStorage', 'ERRO_AUTORIZACAO_PADRAO', 'CASAIS_MAX_PARCELAS_CARTAO', 'ELITEENS_MAX_PARCELAS', 'CNPJ_WEBHOOK_URL',
    TRECHOS + `\nreturn { ${EXPOSTOS.join(', ')} };`,
  )(fetch, guarda, 'Não foi possível autorizar.', 12, 12, CNPJ_WEBHOOK_URL);
  if (lista) api.guardaCnpjsDeTeste({ cnpjs: lista });
  if (logado) api.iniciaSessao(LOGIN_OK);
  api.sessaoLobby.aoDerrubar = () => {};
  return { ...api, fetch };
}

// Uma venda do Elite como o `buildPayload` a monta (só o que importa aqui).
const payloadDoElite = (cnpj) => ({
  origem: 'lobby_conecta_ap', etapa: 'envio_pre_contrato', protocolo: 'PRO-261210012345',
  empresa: { cnpj, cnpj_limpo: cnpj.replace(/\D/g, ''), razao_social: 'Empresa Teste 1' },
  produto: { id: 'pro', valor_total: 155964 },
});
const valoresDoElite = (cnpj) => ({
  fluxo: 'elite', categoria_id: 'elite', produto_id: 'pro', negociado: false, valor_total: 155964,
  valor_mensal: 12997, entrada: 12997, cronograma: Array(11).fill(12997), protocolo: 'PRO-261210012345',
  cnpj: cnpj.replace(/\D/g, ''),
});
const envio = (l, cnpj, extra = {}) => ({
  url: WEBHOOK, payload: payloadDoElite(cnpj), valores: valoresDoElite(cnpj), geracao: l.sessaoLobby.geracao, ...extra,
});
const n8n = (l) => l.fetch.chamadas.filter((c) => c.url.includes('n8n.sejaap.com.br'));
// O envio pergunta a lista à rota a cada vez (é leitura, no próprio Lobby): o que
// não pode sair é o resto.
const ROTA_DA_LISTA = '/api/venda/cnpjs-de-teste';
const alemDaLista = (l) => l.fetch.chamadas.filter((c) => c.url !== ROTA_DA_LISTA).map((c) => c.url);

// ----- a lista ------------------------------------------------------------------

test('a lista mora no backend: o index.html não traz nenhum CNPJ dela, e a busca na rota', () => {
  for (const cnpj of [FALSO_1, FALSO_2, FALSO_3]) {
    assert.ok(!html.includes(cnpj), `${cnpj} escrito no index.html`);
    assert.ok(!html.includes(cnpj.replace(/\D/g, '')), `${cnpj} (só dígitos) escrito no index.html`);
  }
  assert.match(html, /const CNPJS_DE_TESTE_ROTA = '\/api\/venda\/cnpjs-de-teste';/);
  // Ao abrir o lobby, junto do catálogo.
  assert.match(html, /await Promise\.all\(\[carregaCatalogo\(\), carregaCnpjsDeTeste\(\)\]\);/);
});

test('carregar: a rota com a sessão; resposta fora do contrato ou 5xx não muda nada', async () => {
  const l = lobby({ lista: null });
  assert.equal(await l.carregaCnpjsDeTeste(), true);
  assert.equal(l.fetch.chamadas[0].url, '/api/venda/cnpjs-de-teste');
  assert.equal(l.fetch.chamadas[0].init.headers.Authorization, `Bearer ${LOGIN_OK.token}`);
  assert.equal(l.nomeDoCnpjDeTeste(FALSO_2), 'Empresa Teste 2');

  for (const ruim of [resposta(500, {}), resposta(200, { cnpjs: ['11111111100000'] }), resposta(200, {})]) {
    const m = lobby({ lista: null, regra: () => ruim });
    assert.equal(await m.carregaCnpjsDeTeste(), false);
    assert.equal(m.cnpjsDeTeste.mapa, null);
  }
});

test('carregar: a rota que não responde não prende a abertura nem o envio (o prazo)', async () => {
  // Uma resposta que só termina se o pedido for abortado.
  const l = lobby({
    lista: null,
    regra: (url, init) => new Promise((_, recusa) => {
      init.signal.addEventListener('abort', () => recusa(new DOMException('abortado', 'AbortError')));
    }),
  });
  const inicio = Date.now();
  assert.equal(await l.carregaCnpjsDeTeste({ prazoMs: 30 }), false);
  assert.ok(Date.now() - inicio < 2000);
  assert.equal(l.cnpjsDeTeste.mapa, null);
  assert.ok(l.fetch.chamadas[0].init.signal, 'o pedido leva o sinal do prazo');
  assert.match(html, /const CNPJS_DE_TESTE_PRAZO_MS = 10 \* 1000;/);
});

test('carregar: o 401 derruba a sessão (lança), como toda chamada da API', async () => {
  const l = lobby({ lista: null, regra: () => resposta(401, { erro: 'Sessão encerrada.' }) });
  await assert.rejects(l.carregaCnpjsDeTeste(), (e) => l.fimDeSessao(e));
});

// ----- a validação e a consulta -------------------------------------------------

test('isCNPJ: os três falsos passam só com a lista; os outros inválidos, nunca', () => {
  const l = lobby();
  for (const cnpj of [FALSO_1, FALSO_2, FALSO_3, '11111111100000']) assert.equal(l.isCNPJ(cnpj), true, cnpj);
  for (const cnpj of [FORA_DA_LISTA, '44444444400000', '11.111.111/1000-01', '11.111.111/1111-11', '1111111110000']) {
    assert.equal(l.isCNPJ(cnpj), false, cnpj);
  }
  assert.equal(l.isCNPJ(DE_VERDADE), true);
  assert.equal(l.isCNPJ(NO_PAPEL_DO_REAL), true);

  const semLista = lobby({ lista: null });
  for (const cnpj of [FALSO_1, FALSO_2, FALSO_3]) assert.equal(semLista.isCNPJ(cnpj), false, cnpj);
  assert.equal(semLista.isCNPJ(DE_VERDADE), true);
});

test('consulta: o falso preenche "Empresa Teste N" sem chamar o webhook brasilapi-cnpj', async () => {
  const l = lobby();
  assert.equal((await l.fetchCnpj(FALSO_1)).razaoSocial, 'Empresa Teste 1');
  const dois = await l.fetchCnpj(FALSO_2);
  assert.deepEqual(dois, {
    razaoSocial: 'Empresa Teste 2', inscricaoEstadual: '', logradouro: '', numero: '', complemento: '',
    bairro: '', cidade: '', estado: '', cep: '',
  });
  assert.equal((await l.fetchCnpj('33333333300000')).razaoSocial, 'Empresa Teste 3');
  assert.equal(l.fetch.chamadas.length, 0);
});

test('consulta: o da lista sem nome (o real) e o de fora seguem o webhook de sempre', async () => {
  const l = lobby();
  assert.equal((await l.fetchCnpj(NO_PAPEL_DO_REAL)).razaoSocial, 'Quintal Azul Comércio de Plantas Ltda');
  assert.equal((await l.fetchCnpj(DE_VERDADE)).razaoSocial, 'Quintal Azul Comércio de Plantas Ltda');
  assert.equal(l.fetch.para('brasilapi-cnpj').length, 2);
});

test('o selo da consulta: a Receita, ou o nome de teste', () => {
  const l = lobby();
  assert.equal(l.seloDaConsultaDoCnpj(FALSO_2, true), 'CNPJ de teste: razão social "Empresa Teste 2", sem consultar a Receita.');
  assert.equal(l.seloDaConsultaDoCnpj(DE_VERDADE, true), 'Dados encontrados na Receita Federal e preenchidos abaixo.');
  assert.equal(l.seloDaConsultaDoCnpj(NO_PAPEL_DO_REAL, false), 'Dados encontrados na Receita Federal.');
});

// ----- o envio ------------------------------------------------------------------

test('a venda de teste não pede o comprovante nem posta no n8n: volta o payload que teria saído', async () => {
  const l = lobby();
  const enviada = await l.enviaVenda(envio(l, FALSO_1));
  assert.ok(enviada instanceof l.VendaDeTeste);
  assert.deepEqual(alemDaLista(l), [], 'nada além da lista: nem comprovante, nem webhook');
  assert.equal(l.fetch.para(ROTA_DA_LISTA).length, 1, 'a lista conferida na rota, a cada envio');
  assert.equal(enviada.cnpj, '11111111100000');
  assert.equal(enviada.destino, WEBHOOK);
  const { payload } = enviada;
  assert.equal(payload.empresa.cnpj, FALSO_1);
  assert.equal(payload.comprovante, null);
  assert.equal(payload.comprovante_erro, 'venda_de_teste');
  assert.deepEqual(payload.comprovante_valores, valoresDoElite(FALSO_1));
  assert.deepEqual(payload.enviado_por, { nome: 'Carla Consultora', email: 'carla@sejaap.com.br' });
});

test('os três falsos e o real, cada um num lugar do payload, não saem', async () => {
  const casos = [
    { empresa: { cnpj: FALSO_1 } }, // Elite, DH
    { cliente: { documento: FALSO_2 } }, // APN
    { contratante: { documento: FALSO_3 } }, // DH - Avaliação, Casais
    { contratante: { cnpj: '11111111100000' } }, // Eliteens
    { empresa: { cnpj: NO_PAPEL_DO_REAL } }, // o real: consulta normal, mas a venda não sai
  ];
  for (const payload of casos) {
    const l = lobby();
    const valores = { fluxo: 'apn', protocolo: 'APN-1', cnpj: null };
    const enviada = await l.enviaVenda({ url: WEBHOOK, payload, valores, geracao: l.sessaoLobby.geracao });
    assert.ok(enviada instanceof l.VendaDeTeste, JSON.stringify(payload));
    assert.deepEqual(alemDaLista(l), []);
  }
});

test('a venda de verdade segue igual: o comprovante e o webhook', async () => {
  const l = lobby();
  const enviada = await l.enviaVenda(envio(l, DE_VERDADE));
  assert.deepEqual(enviada, { received: true });
  assert.equal(l.fetch.para('/api/venda/comprovante').length, 1);
  assert.equal(n8n(l).length, 1);
  // O `cnpj` vai no bloco do comprovante (não assinado), para o servidor.
  assert.equal(l.fetch.para('/api/venda/comprovante')[0].corpo.cnpj, '22122190000152');
  assert.equal(n8n(l)[0].corpo.comprovante_valores.cnpj, '22122190000152');
});

test('pelo enviaEsta: a venda de teste volta como resposta, sem marcar a venda no ar', async () => {
  const l = lobby();
  const atendimento = { current: 1 };
  const vendaNoAr = { current: null };
  const marcas = [];
  const vendaNoArVigiada = {
    get current() { return vendaNoAr.current; },
    set current(v) { marcas.push(v); vendaNoAr.current = v; },
  };
  const enviaEsta = l.criaEnviaEsta(atendimento, vendaNoArVigiada);
  const enviada = await enviaEsta(envio(l, FALSO_2), 'PRO-261210012345');
  assert.ok(enviada.resposta instanceof l.VendaDeTeste);
  assert.deepEqual(marcas.filter(Boolean), [], 'o aoPartir não é chamado: nada partiu');
  assert.equal(n8n(l).length, 0);
});

test('sem a lista na abertura, o envio a busca; e a venda de teste não sai', async () => {
  const l = lobby({ lista: null });
  const enviada = await l.enviaVenda(envio(l, FALSO_3));
  assert.ok(enviada instanceof l.VendaDeTeste);
  assert.deepEqual(l.fetch.chamadas.map((c) => c.url), ['/api/venda/cnpjs-de-teste']);
});

test('sem a lista nem no envio (o backend fora), a venda segue como sempre', async () => {
  // Só o real passaria na tela sem a lista (os falsos são CNPJ inválido); é a
  // degradação de sempre: sem o Lobby, nem comprovante, e o n8n manda conferir.
  const l = lobby({
    lista: null,
    regra: (url) => (url.startsWith('/api/') ? resposta(503, {}) : resposta(200, { received: true })),
  });
  const enviada = await l.enviaVenda(envio(l, NO_PAPEL_DO_REAL));
  assert.deepEqual(enviada, { received: true });
  assert.equal(n8n(l).length, 1);
  assert.equal(n8n(l)[0].corpo.comprovante_erro, 'http_503');
});

test('a aba recarregada com o backend fora: vale a lista que a rota deu antes, e o real não sai', async () => {
  const guarda = guardaEmMemoria();
  // Ao entrar, com o backend no ar: a rota dá a lista, e a aba a guarda.
  const antes = lobby({ lista: null, guarda });
  assert.equal(await antes.carregaCnpjsDeTeste(), true);
  assert.deepEqual(JSON.parse(guarda.itens.get('lobby.cnpjsDeTeste')), { cnpjs: LISTA });

  // Recarregou com o backend fora: a rota falha, e a reserva entra.
  const fora = (url) => (url.startsWith('/api/') ? resposta(503, {}) : resposta(200, { received: true }));
  const depois = lobby({ lista: null, guarda, regra: fora });
  assert.equal(await depois.carregaCnpjsDeTeste(), false);
  assert.equal(depois.nomeDoCnpjDeTeste(FALSO_1), 'Empresa Teste 1');
  const enviada = await depois.enviaVenda(envio(depois, NO_PAPEL_DO_REAL));
  assert.ok(enviada instanceof depois.VendaDeTeste);
  assert.equal(n8n(depois).length, 0);
  assert.equal(depois.fetch.para('/api/venda/comprovante').length, 0);
  // Com a lista da reserva, o envio perguntou à rota de novo (e ela seguia fora).
  assert.equal(depois.fetch.para(ROTA_DA_LISTA).length, 2);
});

test('a lista não fica presa: o CNPJ que saiu da lista no servidor sai como venda de verdade', async () => {
  // O servidor tirou o real da lista depois de a aba abrir.
  const semOReal = Object.fromEntries(Object.entries(LISTA).filter(([, nome]) => nome !== null));
  const comALista = (rota) => (url) => (url === ROTA_DA_LISTA ? rota() : regraPadrao(url));

  // (a) A aba abriu com a lista da rota, que ainda tinha o real.
  let daRota = LISTA;
  const a = lobby({ lista: null, regra: comALista(() => resposta(200, { cnpjs: daRota })) });
  assert.equal(await a.carregaCnpjsDeTeste(), true);
  assert.equal(a.ehCnpjDeTeste(NO_PAPEL_DO_REAL), true);
  daRota = semOReal;
  assert.deepEqual(await a.enviaVenda(envio(a, NO_PAPEL_DO_REAL)), { received: true });
  assert.equal(n8n(a).length, 1);
  assert.equal(n8n(a)[0].corpo.comprovante, 'uuid.hmac');
  // E o falso segue de teste.
  assert.ok((await a.enviaVenda(envio(a, FALSO_1))) instanceof a.VendaDeTeste);
  assert.equal(n8n(a).length, 1);
  assert.equal(a.fetch.para(ROTA_DA_LISTA).length, 3);

  // (b) A aba abriu com a rota fora e a reserva (com o real); a rota voltou antes do Finalizar.
  const guarda = guardaEmMemoria();
  guarda.setItem('lobby.cnpjsDeTeste', JSON.stringify({ cnpjs: LISTA }));
  let noAr = false;
  const b = lobby({ lista: null, guarda, regra: comALista(() => (noAr ? resposta(200, { cnpjs: semOReal }) : resposta(503, {}))) });
  assert.equal(await b.carregaCnpjsDeTeste(), false);
  assert.equal(b.ehCnpjDeTeste(NO_PAPEL_DO_REAL), true);
  noAr = true;
  assert.deepEqual(await b.enviaVenda(envio(b, NO_PAPEL_DO_REAL)), { received: true });
  assert.equal(n8n(b).length, 1);
  assert.deepEqual(JSON.parse(guarda.itens.get('lobby.cnpjsDeTeste')), { cnpjs: semOReal });
});

test('a rota fora no envio: vale a lista que a aba já tinha, e a venda de teste não sai', async () => {
  let noAr = true;
  const l = lobby({
    lista: null,
    regra: (url) => (url === ROTA_DA_LISTA ? (noAr ? resposta(200, { cnpjs: LISTA }) : resposta(503, {})) : regraPadrao(url)),
  });
  assert.equal(await l.carregaCnpjsDeTeste(), true);
  noAr = false;
  assert.ok((await l.enviaVenda(envio(l, NO_PAPEL_DO_REAL))) instanceof l.VendaDeTeste);
  assert.deepEqual(alemDaLista(l), []);
});

test('a reserva só vale sem a lista da rota, e a estragada é ignorada', async () => {
  // A rota respondeu: a reserva (outra lista) não é lida.
  const guarda = guardaEmMemoria();
  guarda.setItem('lobby.cnpjsDeTeste', JSON.stringify({ cnpjs: { [FALSO_3.replace(/\D/g, '')]: 'Outra' } }));
  const l = lobby({ lista: null, guarda });
  assert.equal(await l.carregaCnpjsDeTeste(), true);
  assert.equal(l.nomeDoCnpjDeTeste(FALSO_3), 'Empresa Teste 3');

  // Reserva estragada e a rota fora: sem lista, como antes.
  const estragada = guardaEmMemoria();
  estragada.setItem('lobby.cnpjsDeTeste', '{nao é json');
  const m = lobby({ lista: null, guarda: estragada, regra: () => resposta(503, {}) });
  assert.equal(await m.carregaCnpjsDeTeste(), false);
  assert.equal(m.cnpjsDeTeste.mapa, null);
});

test('o 401 na busca da lista para a venda: nada vai ao n8n', async () => {
  const l = lobby({ lista: null, regra: (url) => (url.startsWith('/api/') ? resposta(401, {}) : resposta(200, {})) });
  await assert.rejects(l.enviaVenda(envio(l, FALSO_1)), (e) => l.fimDeSessao(e));
  assert.equal(n8n(l).length, 0);
});

test('a sessão que muda enquanto a lista vem: nada sai', async () => {
  let solta;
  const l = lobby({
    lista: null,
    regra: (url) => (url === '/api/venda/cnpjs-de-teste'
      ? new Promise((r) => { solta = () => r(resposta(200, { cnpjs: LISTA })); })
      : resposta(200, {})),
  });
  const pendente = l.enviaVenda(envio(l, DE_VERDADE));
  await new Promise((r) => setImmediate(r));
  l.encerraSessao();
  solta();
  await assert.rejects(pendente, (e) => l.fimDeSessao(e));
  assert.equal(n8n(l).length, 0);
  assert.equal(l.fetch.para('/api/venda/comprovante').length, 0);
});

test('a procura: texto com máscara ou não, número inteiro; nada de parecido', () => {
  const l = lobby();
  assert.equal(l.cnpjDeTesteNaVenda({ a: [{ b: FALSO_1 }] }), '11111111100000');
  assert.equal(l.cnpjDeTesteNaVenda({ cnpj: 22222222200000 }), '22222222200000');
  assert.equal(l.cnpjDeTesteNaVenda({}, { casais: { documento: FALSO_3 } }), '33333333300000');
  for (const v of [
    { protocolo: 'PRO-11111111100000' }, { cnpj: '11111111100000x' }, { cnpj: 11111111100000.5 },
    { cnpj: DE_VERDADE }, { cnpj: FORA_DA_LISTA }, { cnpj: null }, { cnpj: true }, null, [],
  ]) {
    assert.equal(l.cnpjDeTesteNaVenda(v), null, JSON.stringify(v));
  }
  assert.equal(lobby({ lista: null }).cnpjDeTesteNaVenda({ cnpj: FALSO_1 }), null);
});

// ----- o Casais e o Eliteens, pelos blocos de verdade -----------------------------

const conferencia = (cnpj) => ({ cnpj: cnpj.replace(/\D/g, ''), estado: 'inativo', mensagem: '', tentarEm: null, consultorDecide: false });
const vendaCasais = (l, mudancas = {}) => ({
  casTipoPessoa: 'PJ', cnpj: FALSO_1, razaoSocial: 'Empresa Teste 1', casNome: '', casCpf: '',
  casEmail: 'financeiro@exemplo.invalid', casTelefone: '(48) 99876-1234',
  cep: '88010-400', endereco: 'Rua das Acácias', numero: '210', complemento: '', bairro: 'Centro', cidade: 'Florianópolis', estado: 'SC',
  casParticipantes: [{ nome: 'Helena Duarte Vasconcelos', cpf: '294.199.881-04' }, { nome: 'Otávio Brandão Lacerda', cpf: '450.490.714-37' }],
  casEliteMarcado: false, casElite: conferencia(FALSO_1), casEliteAMao: '',
  casForma: 'pix', casParcelas: 1, casData: '2026-12-10', casProtocolo: '',
  ...mudancas,
});

test('Casais na PJ com o falso: o payload e o bloco assinado o levam, e a venda não sai', async () => {
  const l = lobby();
  const payload = l.payloadDoCasais(vendaCasais(l), 'CAP-261210012345');
  const valores = l.valoresDoCasais(payload, 'produtos', 'casais-alta-performance');
  assert.equal(valores.cnpj, '11111111100000');
  assert.equal(valores.casais.documento, FALSO_1);
  const enviada = await l.enviaVenda({ url: 'https://n8n.sejaap.com.br/webhook/onboarding-cliente-casais', payload, valores, geracao: l.sessaoLobby.geracao });
  assert.ok(enviada instanceof l.VendaDeTeste);
  assert.deepEqual(alemDaLista(l), []);
});

test('Casais na PF: o CNPJ de teste que sobrou digitado não vai no payload, e a venda sai', async () => {
  const l = lobby();
  const pf = vendaCasais(l, {
    casTipoPessoa: 'PF', casNome: 'Marina Quintela Rocha', casCpf: '775.927.214-65', casElite: l.conferenciaVaziaCasais(),
  });
  const payload = l.payloadDoCasais(pf, 'CAP-261210012345');
  const valores = l.valoresDoCasais(payload, 'produtos', 'casais-alta-performance');
  assert.equal(valores.cnpj, null);
  const enviada = await l.enviaVenda({ url: 'https://n8n.sejaap.com.br/webhook/onboarding-cliente-casais', payload, valores, geracao: l.sessaoLobby.geracao });
  assert.deepEqual(enviada, { received: true });
});

test('Eliteens na PJ com o falso: o bloco assinado leva o cnpj, e a venda não sai', async () => {
  const l = lobby();
  const venda = {
    ...l.vendaEliteensEmBranco(),
    eltTipoPessoa: 'PJ', cnpj: FALSO_2, cnpjStatus: 'done', razaoSocial: 'Empresa Teste 2',
    eltEmail: 'financeiro@exemplo.invalid', eltTelefone: '(48) 3222-1100',
    cep: '88010-001', endereco: 'Rua Felipe Schmidt', numero: '515', bairro: 'Centro', cidade: 'Florianópolis', estado: 'SC',
  };
  const payload = l.payloadDoEliteens(venda, 'ELT-261210312345', new Date(2026, 11, 10, 9, 0, 0));
  const valores = l.valoresDoEliteens(payload, 'produtos', 'eliteens');
  assert.equal(payload.contratante.cnpj, '22222222200000');
  assert.equal(valores.cnpj, '22222222200000');
  const enviada = await l.enviaVenda({ url: '', payload, valores, geracao: l.sessaoLobby.geracao });
  assert.ok(enviada instanceof l.VendaDeTeste);
  assert.deepEqual(alemDaLista(l), []);
});

// ----- o Eliteens: a venda e o pré-cadastro (TSK-1850) ---------------------------

const AGORA = new Date(2026, 11, 10, 9, 0, 0);
const PROTOCOLO_ELT = 'ELT-261210312345';
// Uma venda do Eliteens pronta, contratante empresa (PJ) com este CNPJ, ou
// pessoa física (`tipo: 'PF'`) com o CNPJ que sobrou digitado.
function vendaEliteens(l, cnpj, { tipo = 'PJ' } = {}) {
  return {
    ...l.vendaEliteensEmBranco(),
    eltTipoPessoa: tipo, cnpj, cnpjStatus: 'done', razaoSocial: 'Empresa Teste 2',
    eltNome: 'Renata Fagundes Albuquerque', eltCpf: '775.927.214-65',
    eltEmail: 'financeiro@exemplo.invalid', eltTelefone: '(48) 3222-1100',
    cep: '88010-001', endereco: 'Rua Felipe Schmidt', numero: '515', bairro: 'Centro', cidade: 'Florianópolis', estado: 'SC',
    eltParNome: 'Caio Fagundes Albuquerque', eltParNascimento: '2011-03-15', eltParEmail: 'caio@exemplo.invalid',
    eltRespNome: 'Marcos Fagundes Albuquerque', eltRespWhatsapp: '(48) 99123-7654', eltRespEmail: 'marcos@exemplo.invalid',
    eltOrigem: 'externo', eltModalidade: 'presencial', eltTurmaInicio: '2027-02-01',
  };
}
// O Lobby no ar: a rota do pré-cadastro grava e o Eliteens recebe; o n8n recebe.
function regraDoEliteens(url) {
  if (url === '/api/venda/eliteens/pre-cadastro') return resposta(201, { protocolo: PROTOCOLO_ELT, situacao: 'enviado' });
  return regraPadrao(url);
}
const semEspera = async () => {};

test('Eliteens na PJ com o CNPJ de teste: nem o webhook do n8n nem o pré-cadastro saem', async () => {
  for (const cnpj of [FALSO_2, NO_PAPEL_DO_REAL]) {
    const l = lobby({ regra: regraDoEliteens });
    const venda = vendaEliteens(l, cnpj);
    const payload = l.payloadDoEliteens(venda, PROTOCOLO_ELT, AGORA);
    const valores = l.valoresDoEliteens(payload, 'produtos', 'eliteens');
    const pre = l.preCadastroDoEliteens(venda, PROTOCOLO_ELT, AGORA);
    assert.equal(pre.empresa.cnpj, cnpj.replace(/\D/g, ''));

    const enviada = await l.enviaVenda({ url: ELITEENS_WEBHOOK, payload, valores, geracao: l.sessaoLobby.geracao });
    assert.ok(enviada instanceof l.VendaDeTeste, cnpj);
    assert.equal(enviada.destino, ELITEENS_WEBHOOK);
    // O Finalizar acrescenta o pré-cadastro aqui, para a tela de teste.
    assert.deepEqual(enviada.outros, []);
    // A segunda trava: chamado mesmo assim (e com um comprovante), não sai.
    assert.equal(await l.enviaPreCadastroEliteens(pre, 'uuid.hmac', l.sessaoLobby.geracao, semEspera), 'venda_de_teste');
    assert.deepEqual(alemDaLista(l), [], cnpj);
  }
});

test('Eliteens na PJ de verdade: a venda vai ao n8n, e o pré-cadastro à rota do Lobby, como sempre', async () => {
  const l = lobby({ regra: regraDoEliteens });
  const venda = vendaEliteens(l, DE_VERDADE);
  const payload = l.payloadDoEliteens(venda, PROTOCOLO_ELT, AGORA);
  const valores = l.valoresDoEliteens(payload, 'produtos', 'eliteens');
  const pre = l.preCadastroDoEliteens(venda, PROTOCOLO_ELT, AGORA);

  assert.deepEqual(await l.enviaVenda({ url: ELITEENS_WEBHOOK, payload, valores, geracao: l.sessaoLobby.geracao }), { received: true });
  assert.equal(await l.enviaPreCadastroEliteens(pre, payload.comprovante, l.sessaoLobby.geracao, semEspera), 'enviado');
  const [chamada] = l.fetch.para(l.ELITEENS_PRE_CADASTRO_ROTA);
  assert.deepEqual(chamada.corpo, { comprovante: 'uuid.hmac', pre_cadastro: pre });
  assert.equal(chamada.corpo.pre_cadastro.empresa.cnpj, '22122190000152');
  assert.equal(n8n(l).length, 1);
});

test('Eliteens na PF (vendido por CPF): o CNPJ de teste que sobrou digitado não vai, e tudo sai', async () => {
  const l = lobby({ regra: regraDoEliteens });
  const venda = vendaEliteens(l, FALSO_2, { tipo: 'PF' });
  const payload = l.payloadDoEliteens(venda, PROTOCOLO_ELT, AGORA);
  const valores = l.valoresDoEliteens(payload, 'produtos', 'eliteens');
  const pre = l.preCadastroDoEliteens(venda, PROTOCOLO_ELT, AGORA);
  assert.equal(payload.contratante.cnpj, null);
  assert.equal(valores.cnpj, null);
  assert.equal(pre.empresa, null);
  assert.equal(l.cnpjDeTesteNaVenda(payload, valores, pre), null);

  assert.deepEqual(await l.enviaVenda({ url: ELITEENS_WEBHOOK, payload, valores, geracao: l.sessaoLobby.geracao }), { received: true });
  assert.equal(await l.enviaPreCadastroEliteens(pre, payload.comprovante, l.sessaoLobby.geracao, semEspera), 'enviado');
  assert.equal(l.fetch.para(l.ELITEENS_PRE_CADASTRO_ROTA).length, 1);
});
