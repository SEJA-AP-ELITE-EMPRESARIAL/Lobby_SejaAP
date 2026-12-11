// A sessão do Lobby (TSK-1513), sem navegador.
//
//     node --test tests/front/sessao.test.mjs
//
// Desde 14/11/2026 o Lobby pede a conta do Conecta para qualquer uso. O teste
// roda os trechos de JS puro do próprio index.html — o login central em
// manutenção, a sessão, o comprovante, o modal do gerente e o envio ao n8n —
// com um `fetch` e um `sessionStorage` de mentira, e confere:
//
// - o login: o corpo, a senha errada (que não derruba quem está logado), a
//   manutenção;
// - o que fica guardado (só no sessionStorage, só seis campos) e a sessão vencida;
// - o 401: derruba a sessão e volta ao login com o motivo; rede e 5xx não;
// - o comprovante: sessão no `Authorization`, quem autoriza no
//   `X-Lobby-Autorizacao`; o 401 PARA a venda; rede segue a regra degradada;
// - o `enviado_por` no payload do n8n, sem tirar nenhum campo, e o token nunca
//   indo ao webhook;
// - sair (ou cair) com o comprovante pendente: nada vai ao webhook depois;
// - o pré-cadastro do Eliteens depois da venda (TSK-1850): só ao backend do
//   Lobby, com a sessão e o comprovante; o 401 dele não derruba a sessão, e
//   nada dele lança nem volta à venda;
// - a reserva do link da ficha do Eliteens ANTES do n8n (TSK-1866): com a
//   sessão e o comprovante da venda; o link vai no `participante` do POST ao
//   n8n; se ela falhar, a venda NÃO vai ao n8n, e o erro diz o que fazer.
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
  entre('async function autorizaNegociacao', '/* ============================================================================\n * COMPROVANTE DA VENDA'),
  entre('class ComprovanteRecusado extends Error', '// ===== Máscaras ====='),
  // A lista dos CNPJs de teste (TSK-1846): o `enviaVenda` a lê.
  entre('/* ===== CNPJs de teste (TSK-1846) =====', '/* ===== fim dos CNPJs de teste ===== */', { incluiFim: true }),
  entre('function extractWebhookError(body)', '// ===== Cobrança Pix da entrada ====='),
].join('\n');

const EXPOSTOS = [
  'sessaoLobby', 'SESSAO_CHAVE', 'MSG_SESSAO_EXPIRADA', 'MSG_SESSAO_ENCERRADA', 'MSG_SEM_PAPEL_PARA_AUTORIZAR',
  'SessaoDerrubada', 'SessaoTrocada', 'fimDeSessao', 'sessaoVigente', 'normalizaSessao', 'abreSessaoGuardada',
  'iniciaSessao', 'encerraSessao', 'derrubaSessao', 'motivoDaQueda', 'apiFetch', 'entraNoLobby',
  'confereSessaoAoAbrir', 'confereSessao', 'enviaVenda', 'pedeComprovante', 'postCadastro',
  'ComprovanteRecusado', 'autorizaNegociacao', 'marcaDoMomento', 'aindaVale', 'criaEnviaEsta',
  'cnpjsDeTeste', 'guardaCnpjsDeTeste', 'VendaDeTeste',
  'enviaPreCadastroEliteens', 'ELITEENS_PRE_CADASTRO_ROTA', 'ELITEENS_PRE_CADASTRO_ESPERAS_MS',
  'vendaBloqueadaNoN8n', 'reservaFichaEliteens', 'FichaNaoReservada', 'ELITEENS_FICHA_ROTA',
];

// ----- o mundo de mentira -----------------------------------------------------

function guardaDeMentira() {
  const mapa = new Map();
  return {
    mapa,
    getItem: (k) => (mapa.has(k) ? mapa.get(k) : null),
    setItem: (k, v) => mapa.set(k, String(v)),
    removeItem: (k) => mapa.delete(k),
  };
}

const resposta = (status, corpo) => ({
  status, ok: status >= 200 && status < 300,
  json: async () => { if (corpo === undefined) throw new Error('sem corpo'); return corpo; },
});

// Um `fetch` que anota cada chamada e responde pela regra de quem testa. A regra
// pode devolver uma Promise, para segurar a resposta (o "pendente").
function fetchDeMentira(regra) {
  const chamadas = [];
  const f = async (url, init = {}) => {
    chamadas.push({ url, init, headers: init.headers || {}, corpo: init.body ? JSON.parse(init.body) : null });
    return regra(url, init);
  };
  f.chamadas = chamadas;
  f.para = (trecho) => chamadas.filter((c) => c.url.includes(trecho));
  return f;
}

const WEBHOOK = 'https://n8n.sejaap.com.br/webhook/lobby-apn';
const daquiAUmaHora = () => Math.floor(Date.now() / 1000) + 3600;
const LOGIN_OK = {
  token: 'eyJ.sessao.da-carla', exp: daquiAUmaHora(), nome: 'Carla Consultora',
  email: 'carla@sejaap.com.br', papel: '', podeAutorizarNegociacao: false,
  podePublicarTabela: false, precisaTrocarSenha: false,
};

// A lista dos CNPJs de teste como a rota a devolve (TSK-1846), já carregada na
// abertura: o envio não a busca de novo. Os três falsos; o real não aparece em
// teste (regra de nomes reais), e não faz falta aqui.
const LISTA_DE_TESTE = { 11111111100000: 'Empresa Teste 1', 22222222200000: 'Empresa Teste 2', 33333333300000: 'Empresa Teste 3' };

function lobby(regra = () => resposta(200, {}), guarda = guardaDeMentira(), { lista = LISTA_DE_TESTE } = {}) {
  const fetch = fetchDeMentira(regra);
  const api = new Function(
    'fetch', 'sessionStorage', 'ERRO_AUTORIZACAO_PADRAO',
    TRECHOS + `\nreturn { ${EXPOSTOS.join(', ')} };`,
  )(fetch, guarda, 'Não foi possível autorizar. Tente de novo.');
  if (lista) api.guardaCnpjsDeTeste({ cnpjs: lista });
  const quedas = [];
  api.sessaoLobby.aoDerrubar = (motivo, caiu) => quedas.push({ motivo, caiu });
  return { ...api, fetch, guarda, quedas };
}

function adiado() {
  let resolve;
  const promessa = new Promise((r) => { resolve = r; });
  return { promessa, resolve };
}

const VALORES = { fluxo: 'apn', categoria_id: 'apn', produto_id: '', negociado: false, valor_total: 37000, entrada: 37000, cronograma: [], protocolo: 'APN-261116012345' };
const payloadDeAntes = () => ({
  origem: 'lobby_conecta_ap', etapa: 'envio_venda_apn', departamento: null, categoria_financeira: null,
  categoria: { id: 'apn', nome: 'APN' }, tipo_pessoa: 'PJ', cliente: { nome: 'Cliente' }, empresa: {},
  contato: {}, pagamento: { valor: 37000 }, origem_venda: 'teste', metadata: { canal: 'lobby_conecta_ap' },
  protocolo: VALORES.protocolo, autorizado_por: { nome: 'Gustavo Gerente', email: 'g@sejaap.com.br', papel: 'gerente' },
});

// ----- entrar -----------------------------------------------------------------

test('entrar: e-mail e senha em /api/sessao, sem Authorization, e devolve o corpo do login', async () => {
  const l = lobby((url) => (url === '/api/sessao' ? resposta(200, LOGIN_OK) : resposta(404, {})));
  const dados = await l.entraNoLobby('carla@sejaap.com.br', 'segredo');
  assert.deepEqual(dados, LOGIN_OK);
  const [chamada] = l.fetch.chamadas;
  assert.equal(chamada.init.method, 'POST');
  assert.deepEqual(chamada.corpo, { email: 'carla@sejaap.com.br', senha: 'segredo' });
  assert.equal(chamada.headers.Authorization, undefined);
});

test('entrar: a senha errada (401) é a frase do servidor e não derruba quem já está logado', async () => {
  const l = lobby(() => resposta(401, { erro: 'E-mail ou senha incorretos.' }));
  l.iniciaSessao(LOGIN_OK);
  await assert.rejects(l.entraNoLobby('carla@sejaap.com.br', 'errada'), { message: 'E-mail ou senha incorretos.' });
  assert.equal(l.quedas.length, 0);
  assert.ok(l.sessaoLobby.atual);
});

test('entrar: o 503 de manutenção vira o aviso, e a rede fora não vira "senha incorreta"', async () => {
  const manutencao = lobby(() => resposta(503, { erro: 'manutencao', mensagem: 'Atualização do sistema.', previsao: null }));
  await assert.rejects(manutencao.entraNoLobby('a@b.c', 'x'), (e) => e.manutencao && e.manutencao.mensagem === 'Atualização do sistema.');
  const semRede = lobby(() => { throw new TypeError('Failed to fetch'); });
  await assert.rejects(semRede.entraNoLobby('a@b.c', 'x'), /Sem conexão para entrar/);
});

// ----- o que fica guardado ----------------------------------------------------

test('a sessão vai para o sessionStorage com seis campos, e só eles', () => {
  const l = lobby();
  l.iniciaSessao(LOGIN_OK);
  const guardada = JSON.parse(l.guarda.getItem(l.SESSAO_CHAVE));
  assert.deepEqual(Object.keys(guardada).sort(), ['email', 'exp', 'nome', 'papel', 'podeAutorizarNegociacao', 'token']);
  assert.deepEqual(l.abreSessaoGuardada(), { sessao: guardada, motivo: null });
  assert.ok(!/localStorage\s*[.[]/.test(html), 'a sessão não pode ir para o localStorage');
});

test('a sessão vencida guardada sai do armazenamento e vira o motivo do login', () => {
  const l = lobby();
  l.guarda.setItem(l.SESSAO_CHAVE, JSON.stringify({ ...LOGIN_OK, exp: Math.floor(Date.now() / 1000) - 1 }));
  assert.deepEqual(l.abreSessaoGuardada(), { sessao: null, motivo: l.MSG_SESSAO_EXPIRADA });
  assert.equal(l.guarda.getItem(l.SESSAO_CHAVE), null);
});

test('lixo no armazenamento é como não ter sessão, sem motivo', () => {
  const l = lobby();
  l.guarda.setItem(l.SESSAO_CHAVE, '{não é json');
  assert.deepEqual(l.abreSessaoGuardada(), { sessao: null, motivo: null });
  assert.deepEqual(lobby().abreSessaoGuardada(), { sessao: null, motivo: null });
});

// ----- o 401 ------------------------------------------------------------------

test('apiFetch põe o Authorization da sessão', async () => {
  const l = lobby(() => resposta(200, {}));
  l.iniciaSessao(LOGIN_OK);
  await l.apiFetch('/api/catalogo', { cache: 'no-store' });
  const [chamada] = l.fetch.chamadas;
  assert.equal(chamada.headers.Authorization, `Bearer ${LOGIN_OK.token}`);
  assert.equal(chamada.init.cache, 'no-store');
});

test('401 derruba a sessão e volta ao login com a frase do servidor', async () => {
  const l = lobby(() => resposta(401, { erro: 'Sessão encerrada.' }));
  const sessao = l.iniciaSessao(LOGIN_OK);
  await assert.rejects(l.apiFetch('/api/catalogo'), (e) => e.sessaoDerrubada && e.message === 'Sessão encerrada.');
  assert.deepEqual(l.quedas, [{ motivo: 'Sessão encerrada.', caiu: sessao }]);
  assert.equal(l.sessaoLobby.atual, null);
  assert.equal(l.guarda.getItem(l.SESSAO_CHAVE), null);
});

test('passou do exp: "Sua sessão expirou", sem nem chamar a API', async () => {
  const l = lobby(() => resposta(200, {}));
  l.iniciaSessao({ ...LOGIN_OK, exp: Math.floor(Date.now() / 1000) - 5 });
  await assert.rejects(l.apiFetch('/api/catalogo'), (e) => e.sessaoDerrubada && e.message === l.MSG_SESSAO_EXPIRADA);
  assert.equal(l.fetch.chamadas.length, 0);
  assert.equal(l.quedas[0].motivo, l.MSG_SESSAO_EXPIRADA);
  // E o 401 que chega depois do exp diz "expirou", e não a frase do servidor.
  assert.equal(l.motivoDaQueda({ exp: 100 }, { erro: 'O token é inválido ou expirado' }, 100 * 1000), l.MSG_SESSAO_EXPIRADA);
  assert.equal(l.motivoDaQueda({ exp: 200 }, {}, 100 * 1000), l.MSG_SESSAO_ENCERRADA);
});

test('rede fora e 5xx não derrubam a sessão', async () => {
  const fora = lobby(() => { throw new TypeError('Failed to fetch'); });
  fora.iniciaSessao(LOGIN_OK);
  await assert.rejects(fora.apiFetch('/api/catalogo'), TypeError);
  const erro = lobby(() => resposta(502, undefined));
  erro.iniciaSessao(LOGIN_OK);
  assert.equal((await erro.apiFetch('/api/catalogo')).status, 502);
  for (const l of [fora, erro]) {
    assert.equal(l.quedas.length, 0);
    assert.ok(l.sessaoLobby.atual);
  }
});

test('sem sessão, apiFetch não chama nada', async () => {
  const l = lobby();
  await assert.rejects(l.apiFetch('/api/catalogo'), (e) => e.sessaoTrocada);
  assert.equal(l.fetch.chamadas.length, 0);
});

test('antes do CNPJ, CEP e Pix (webhooks diretos): só o 401 barra', async () => {
  const caiu = lobby(() => resposta(401, { erro: 'Sessão encerrada.' }));
  caiu.iniciaSessao(LOGIN_OK);
  await assert.rejects(caiu.confereSessao(), (e) => e.sessaoDerrubada);
  for (const regra of [() => resposta(200, {}), () => resposta(503, {}), () => { throw new TypeError('rede'); }]) {
    const l = lobby(regra);
    l.iniciaSessao(LOGIN_OK);
    await l.confereSessao();
    assert.equal(l.quedas.length, 0);
  }
  // A ordem, no index.html: a conferência vem antes do webhook.
  for (const [funcao, webhook] of [['const validateCnpj', 'fetchCnpj(cnpj)'], ['const validateCep', 'fetchCep(s.cep)'], ['const generatePix', 'fetch(PIX_CREATE_URL']]) {
    const corpo = entre(funcao, webhook, { incluiFim: true });
    assert.ok(corpo.includes('await confereSessao()'), `${funcao} não confere a sessão antes do webhook`);
  }
});

test('ao abrir, a sessão guardada é conferida e traz o papel de hoje', async () => {
  const l = lobby((url) => (url === '/api/sessao/atual'
    ? resposta(200, { nome: 'Carla C.', email: LOGIN_OK.email, papel: 'gerente', podeAutorizarNegociacao: true })
    : resposta(404, {})));
  l.iniciaSessao(LOGIN_OK);
  const conferida = await l.confereSessaoAoAbrir();
  assert.equal(conferida.papel, 'gerente');
  assert.equal(conferida.podeAutorizarNegociacao, true);
  assert.equal(conferida.token, LOGIN_OK.token);
  assert.equal(JSON.parse(l.guarda.getItem(l.SESSAO_CHAVE)).papel, 'gerente');
});

// ----- o comprovante e o envio ------------------------------------------------

function regraDaVenda({ comprovante = () => resposta(200, { comprovante: 'id.assinatura', expira_em: 'x' }), webhook = () => resposta(200, { ok: true }) } = {}) {
  return (url, init) => {
    if (url === '/api/venda/comprovante') return comprovante(url, init);
    if (url.startsWith('https://n8n.sejaap.com.br/')) return webhook(url, init);
    return resposta(404, {});
  };
}

test('comprovante: sessão no Authorization, quem autoriza no X-Lobby-Autorizacao', async () => {
  const l = lobby(regraDaVenda());
  l.iniciaSessao(LOGIN_OK);
  await l.pedeComprovante(VALORES, 'eyJ.token.do-gerente');
  const [chamada] = l.fetch.para('/api/venda/comprovante');
  assert.equal(chamada.headers.Authorization, `Bearer ${LOGIN_OK.token}`);
  assert.equal(chamada.headers['X-Lobby-Autorizacao'], 'Bearer eyJ.token.do-gerente');
  assert.deepEqual(chamada.corpo, VALORES);

  await l.pedeComprovante(VALORES);
  assert.equal(l.fetch.para('/api/venda/comprovante')[1].headers['X-Lobby-Autorizacao'], undefined);
});

test('enviado_por vai ao n8n com nome e e-mail, sem tirar campo nenhum, e o token não vai', async () => {
  const l = lobby(regraDaVenda());
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const antes = payloadDeAntes();
  await l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, tokenDeQuemAutoriza: 'eyJ.gerente', geracao });
  const [envio] = l.fetch.para('n8n.sejaap.com.br');
  assert.deepEqual(envio.corpo.enviado_por, { nome: 'Carla Consultora', email: 'carla@sejaap.com.br' });
  for (const [chave, valor] of Object.entries(antes)) assert.deepEqual(envio.corpo[chave], valor, chave);
  assert.equal(envio.corpo.comprovante, 'id.assinatura');
  assert.deepEqual(envio.corpo.comprovante_valores, VALORES);
  assert.equal(envio.corpo.comprovante_erro, null);
  assert.deepEqual(
    Object.keys(envio.corpo).sort(),
    [...Object.keys(antes), 'enviado_por', 'comprovante', 'comprovante_valores', 'comprovante_erro'].sort(),
  );
  assert.ok(!JSON.stringify(envio).includes(LOGIN_OK.token), 'o token da sessão não vai ao webhook');
  assert.equal(envio.headers.Authorization, undefined);
});

test('os seis fluxos passam pelo enviaEsta → enviaVenda, e só ele chama o postCadastro', () => {
  for (const url of ['SEND_WEBHOOK_URL', 'APN_SEND_WEBHOOK_URL', 'DH_SEND_WEBHOOK_URL', 'DH_AVALIACAO_SEND_WEBHOOK_URL', 'CASAIS_SEND_WEBHOOK_URL', 'ELITEENS_SEND_WEBHOOK_URL']) {
    assert.match(html, new RegExp(`enviaEsta\\(\\{\\s*url: ${url},`), url);
  }
  assert.equal(html.match(/enviaVenda\(/g).length, 2, 'a definição e a chamada no enviaEsta');
  assert.equal(html.match(/postCadastro\(/g).length, 2, 'a definição e a chamada no enviaVenda');
  assert.equal(html.match(/pedeComprovante\(/g).length, 2, 'a definição e a chamada no enviaVenda');
  // Resultado de outro atendimento (saiu, ou entrou outra pessoa) não mexe na tela.
  assert.equal(html.match(/if \(!enviada\) return;/g).length, 6);
  assert.match(entre('const restart = () =>', 'patch({'), /atendimento\.current \+= 1/);
});

test('o 401 do comprovante PARA a venda: nada vai ao n8n, e a tela volta ao login', async () => {
  const l = lobby(regraDaVenda({ comprovante: () => resposta(401, { erro: 'Sessão encerrada.' }) }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  await assert.rejects(
    l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao }),
    (e) => e.sessaoDerrubada,
  );
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
  assert.equal(l.quedas.length, 1);
});

test('rede fora no comprovante segue a regra degradada de sempre', async () => {
  for (const [comprovante, erro] of [
    [() => { throw new TypeError('rede'); }, 'servidor_indisponivel'],
    [() => resposta(502, undefined), 'http_502'],
  ]) {
    const l = lobby(regraDaVenda({ comprovante }));
    const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
    await l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao });
    const [envio] = l.fetch.para('n8n.sejaap.com.br');
    assert.equal(envio.corpo.comprovante, null);
    assert.equal(envio.corpo.comprovante_erro, erro);
    assert.ok(envio.corpo.enviado_por);
    assert.equal(l.quedas.length, 0);
  }
});

test('a recusa (422) para a venda, como antes', async () => {
  const l = lobby(regraDaVenda({ comprovante: () => resposta(422, { erro: 'O valor não confere com a tabela.' }) }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  await assert.rejects(
    l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao }),
    (e) => e instanceof l.ComprovanteRecusado && e.message === 'O valor não confere com a tabela.',
  );
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
});

// ----- sair (ou cair) com coisa a caminho -----------------------------------

test('sair com o comprovante pendente: ele volta e nada vai ao webhook', async () => {
  const pendente = adiado();
  const l = lobby(regraDaVenda({ comprovante: () => pendente.promessa }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const envio = l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao });
  await new Promise((r) => setImmediate(r));
  assert.equal(l.fetch.para('/api/venda/comprovante').length, 1, 'o comprovante estava a caminho');

  l.encerraSessao();   // o "Sair"
  pendente.resolve(resposta(200, { comprovante: 'id.assinatura', expira_em: 'x' }));

  await assert.rejects(envio, (e) => e.sessaoTrocada);
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
  assert.equal(l.guarda.getItem(l.SESSAO_CHAVE), null);
});

test('sair e entrar outra pessoa antes de o comprovante voltar: a venda velha não sai no nome dela', async () => {
  const pendente = adiado();
  const l = lobby(regraDaVenda({ comprovante: () => pendente.promessa }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const envio = l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao });
  await new Promise((r) => setImmediate(r));
  l.encerraSessao();
  l.iniciaSessao({ ...LOGIN_OK, token: 'eyJ.outra', nome: 'Outra Pessoa', email: 'outra@sejaap.com.br' });
  pendente.resolve(resposta(200, { comprovante: 'id.assinatura', expira_em: 'x' }));
  await assert.rejects(envio, (e) => e.sessaoTrocada);
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
});

test('a sessão que cai com o comprovante pendente: idem', async () => {
  const pendente = adiado();
  const l = lobby((url) => (url === '/api/venda/comprovante' ? pendente.promessa
    : url === '/api/sessao/atual' ? resposta(401, { erro: 'Sessão encerrada.' }) : resposta(200, {})));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const envio = l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao });
  await new Promise((r) => setImmediate(r));
  await assert.rejects(l.confereSessao(), (e) => e.sessaoDerrubada);   // outra chamada levou o 401
  pendente.resolve(resposta(200, { comprovante: 'id.assinatura', expira_em: 'x' }));
  await assert.rejects(envio, (e) => e.sessaoTrocada);
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
  assert.equal(l.quedas.length, 1, 'uma queda só');
});

test('a venda que já partiu é da venda: cair no meio não esconde a resposta do n8n', async () => {
  // Esconder levaria a mesma pessoa, ao voltar, a enviar a venda de novo (com
  // outro protocolo). Quem decide se a resposta ainda vale para a tela é o App,
  // pelo atendimento (`enviaEsta`): a de quem saiu não volta na tela de outro.
  const pendente = adiado();
  const l = lobby(regraDaVenda({ webhook: () => pendente.promessa }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const partidas = [];
  const envio = l.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao, aoPartir: () => partidas.push(l.fetch.para('n8n.sejaap.com.br').length) });
  for (let i = 0; i < 5 && !l.fetch.para('n8n.sejaap.com.br').length; i++) await new Promise((r) => setImmediate(r));
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 1, 'a venda já tinha saído');
  assert.deepEqual(partidas, [0], 'aoPartir uma vez, logo ANTES do POST');
  l.derrubaSessao('Sessão encerrada.');
  pendente.resolve(resposta(200, { ok: true, protocolo: 'APN-1' }));
  assert.deepEqual(await envio, { ok: true, protocolo: 'APN-1' });
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 1, 'e uma vez só');
});

test('aoPartir não é chamado quando a venda não sai', async () => {
  const caiu = lobby(regraDaVenda({ comprovante: () => resposta(401, { erro: 'Sessão encerrada.' }) }));
  const partidas = [];
  let geracao = caiu.iniciaSessao(LOGIN_OK) && caiu.sessaoLobby.geracao;
  await assert.rejects(caiu.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao, aoPartir: () => partidas.push(1) }));

  const pendente = adiado();
  const saiu = lobby(regraDaVenda({ comprovante: () => pendente.promessa }));
  geracao = saiu.iniciaSessao(LOGIN_OK) && saiu.sessaoLobby.geracao;
  const envio = saiu.enviaVenda({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao, aoPartir: () => partidas.push(2) });
  await new Promise((r) => setImmediate(r));
  saiu.encerraSessao();
  pendente.resolve(resposta(200, { comprovante: 'id.assinatura', expira_em: 'x' }));
  await assert.rejects(envio, (e) => e.sessaoTrocada);
  assert.deepEqual(partidas, []);
});

test('a queda com a venda no ar não devolve o "Finalizar", e o Sair avisa que ela já saiu', () => {
  const queda = entre('sessaoLobby.aoDerrubar = (motivo, caiu) => {', 'return () => { sessaoLobby.aoDerrubar = null; };');
  assert.match(queda, /const noAr = !!vendaNoAr\.current;/);
  assert.match(queda, /sendState: d\.sendState === 'sending' && !noAr \? 'idle' : d\.sendState/);
  const sair = entre('const sair = () => {', 'encerraSessao();');
  assert.match(sair, /vendaNoAr\.current\s*\?\s*`A venda \$\{vendaNoAr\.current\} já saiu para o n8n/);
  // E o `aoDerrubar` é registrado antes do efeito de abertura.
  assert.ok(html.indexOf('sessaoLobby.aoDerrubar = (motivo, caiu)') < html.indexOf('const conferida = await confereSessaoAoAbrir();'));
});

test('venda finalizada numa sessão não sai na seguinte', async () => {
  const l = lobby(regraDaVenda());
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  l.encerraSessao();
  l.iniciaSessao(LOGIN_OK);
  await assert.rejects(l.postCadastro(WEBHOOK, payloadDeAntes(), geracao), (e) => e.sessaoTrocada);
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
});

// ----- o atendimento: o que volta à tela depois de sair ou cair --------------

// As duas refs do App, como o `useRef` as entrega.
const refs = () => ({ atendimento: { current: 0 }, vendaNoAr: { current: null } });

test('venda no ar e a sessão cai: a mesma pessoa recebe a resposta (não reenvia)', async () => {
  const pendente = adiado();
  const l = lobby(regraDaVenda({ webhook: () => pendente.promessa }));
  const { atendimento, vendaNoAr } = refs();
  const enviaEsta = l.criaEnviaEsta(atendimento, vendaNoAr);
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const envio = enviaEsta({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao }, 'APN-1');
  for (let i = 0; i < 5 && !l.fetch.para('n8n.sejaap.com.br').length; i++) await new Promise((r) => setImmediate(r));
  assert.equal(vendaNoAr.current, 'APN-1', 'com o POST no ar, a venda está marcada');
  l.derrubaSessao('Sessão encerrada.');   // o atendimento não muda na queda
  pendente.resolve(resposta(200, { ok: true }));
  assert.deepEqual(await envio, { resposta: { ok: true } });
  assert.equal(vendaNoAr.current, null);
});

test('venda no ar e a pessoa sai: a resposta não volta à tela (o atendimento é outro)', async () => {
  const pendente = adiado();
  const l = lobby(regraDaVenda({ webhook: () => pendente.promessa }));
  const { atendimento, vendaNoAr } = refs();
  const enviaEsta = l.criaEnviaEsta(atendimento, vendaNoAr);
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const envio = enviaEsta({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao }, 'APN-1');
  for (let i = 0; i < 5 && !l.fetch.para('n8n.sejaap.com.br').length; i++) await new Promise((r) => setImmediate(r));
  l.encerraSessao(); atendimento.current += 1; vendaNoAr.current = null;   // o Sair: encerra e `restart`
  vendaNoAr.current = 'APN-2';   // e outra venda já partiu no atendimento novo
  pendente.resolve(resposta(200, { ok: true }));
  assert.equal(await envio, null);
  assert.equal(vendaNoAr.current, 'APN-2', 'a resposta velha não apaga a marca da venda nova');
});

test('o erro do webhook de outro atendimento também não volta; o do mesmo, sim', async () => {
  for (const [mudaAtendimento, esperado] of [[true, null], [false, 'erro']]) {
    const pendente = adiado();
    const l = lobby(regraDaVenda({ webhook: () => pendente.promessa }));
    const { atendimento, vendaNoAr } = refs();
    const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
    const envio = l.criaEnviaEsta(atendimento, vendaNoAr)({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao }, 'APN-1');
    for (let i = 0; i < 5 && !l.fetch.para('n8n.sejaap.com.br').length; i++) await new Promise((r) => setImmediate(r));
    if (mudaAtendimento) atendimento.current += 1;
    pendente.resolve(resposta(500, { faultstring: 'O Omie recusou.' }));
    const fim = await envio.then((v) => v, (e) => (e.handled ? 'erro' : e));
    assert.equal(fim, esperado);
  }
});

test('sair com o comprovante pendente, pelo enviaEsta: null, e nada vai ao webhook', async () => {
  const pendente = adiado();
  const l = lobby(regraDaVenda({ comprovante: () => pendente.promessa }));
  const { atendimento, vendaNoAr } = refs();
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const envio = l.criaEnviaEsta(atendimento, vendaNoAr)({ url: WEBHOOK, payload: payloadDeAntes(), valores: VALORES, geracao }, 'APN-1');
  await new Promise((r) => setImmediate(r));
  l.encerraSessao(); atendimento.current += 1;
  pendente.resolve(resposta(200, { comprovante: 'id.assinatura', expira_em: 'x' }));
  assert.equal(await envio, null);
  assert.equal(vendaNoAr.current, null);
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
});

test('aindaVale: mesma sessão e mesmo atendimento; sair, cair ou outro atendimento, não', () => {
  const l = lobby();
  const { atendimento } = refs();
  l.iniciaSessao(LOGIN_OK);
  let marca = l.marcaDoMomento(atendimento);
  assert.equal(l.aindaVale(marca, atendimento), true);
  atendimento.current += 1;
  assert.equal(l.aindaVale(marca, atendimento), false, 'outro atendimento');
  marca = l.marcaDoMomento(atendimento);
  l.derrubaSessao('Sessão encerrada.');
  l.iniciaSessao(LOGIN_OK);
  assert.equal(l.aindaVale(marca, atendimento), false, 'a sessão caiu e voltou: o pedido de antes não vale');
});

test('o login do gerente que responde depois de o modal fechar não destrava nada', () => {
  // A autorização só entra se o pedido ainda é este (achado da revisão do Codex):
  // a queda no meio, com outra pessoa entrando, não pode levar o token do
  // gerente ao atendimento dela.
  const ok = entre('const onAutorizacaoOk = (autorizacao) => {', '// Encerra a autorização');
  assert.match(html, /const pedidoDeAutorizacao = marcaDoMomento\(atendimento\);\s*const onAutorizacaoOk/);
  assert.match(ok, /if \(!aindaVale\(pedidoDeAutorizacao, atendimento\)\) return;/);
  assert.match(ok, /patch\(\(d\) => \(!d\.pedindoAutorizacao \? \{\} :/, 'modal fechado (cancelado ou queda): nada');
  assert.ok(!ok.includes('s.pedindoAutorizacao'), 'o alvo vem do estado atual, não do render antigo');
  assert.match(entre('const restart = () =>', 'patch({'), /vendaNoAr\.current = null/);
});

test('rede fora numa sessão que já acabou é fim de sessão, e não rede (nada segue ao webhook)', async () => {
  const pendente = adiado();
  const l = lobby(() => pendente.promessa);
  l.iniciaSessao(LOGIN_OK);
  const conferindo = l.confereSessao();
  await new Promise((r) => setImmediate(r));
  l.encerraSessao();
  pendente.resolve(Promise.reject(new TypeError('Failed to fetch')));
  await assert.rejects(conferindo, (e) => e.sessaoTrocada);
});

// ----- o pré-cadastro do Eliteens (TSK-1850) ---------------------------------

// O `preCadastroDoEliteens` da TSK-1866 (o contrato da TSK-1865), na PF.
const PRE_CADASTRO = {
  nome: 'Caio Fagundes Albuquerque',
  contratante: {
    tipo: 'PF', nome: 'Renata Fagundes Albuquerque',
    endereco: 'Rua das Acácias, 210 - Apto 31 - Centro - Florianópolis/SC - 88010-400',
    telefone: '48998761234', email: 'renata.albuquerque@exemplo.invalid',
  },
  empresa: null, origem: 'pro', modalidade: 'completa', inicio: '2027-02-01', turma: 'ELT-2026-12',
  numero_venda: 'ELT-261210312345',
};
const COMPROVANTE = '0b6b2f1e-4a43-4d8e-9a59-6d1c2f3e4a5b.assinatura';

// As esperas entre as tentativas, anotadas e sem relógio.
function esperas() {
  const feitas = [];
  const espera = async (ms) => { feitas.push(ms); };
  espera.feitas = feitas;
  return espera;
}

test('o pré-cadastro do Eliteens vai só ao backend do Lobby, com a sessão e o comprovante', async () => {
  const l = lobby(() => resposta(201, { protocolo: PRE_CADASTRO.numero_venda, situacao: 'enviado' }));
  l.iniciaSessao(LOGIN_OK);
  const espera = esperas();
  assert.equal(await l.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, l.sessaoLobby.geracao, espera), 'enviado');
  const [chamada] = l.fetch.chamadas;
  assert.equal(l.fetch.chamadas.length, 1);
  assert.equal(chamada.url, '/api/venda/eliteens/pre-cadastro');
  assert.equal(chamada.init.method, 'POST');
  assert.equal(chamada.headers.Authorization, `Bearer ${LOGIN_OK.token}`);
  assert.equal(chamada.headers['Content-Type'], 'application/json');
  assert.deepEqual(chamada.corpo, { comprovante: COMPROVANTE, pre_cadastro: PRE_CADASTRO });
  // Nada ao n8n nem ao Eliteens: só a rota relativa do Lobby.
  assert.ok(l.fetch.chamadas.every((c) => c.url.startsWith('/api/')));
  assert.deepEqual(espera.feitas, []);
});

test('o pré-cadastro pendente é "pendente"; o recusado pelo Eliteens, "recusado"; o não gravado, "nao_gravado"', async () => {
  for (const [status, corpo, esperado] of [
    [201, { situacao: 'pendente_envio' }, 'pendente'],
    [200, { situacao: 'pendente_envio' }, 'pendente'],
    // O `erro` ninguém reenvia sozinho: a tela não pode dizer "será reenviado".
    [201, { situacao: 'erro' }, 'recusado'],
    [200, { situacao: 'erro' }, 'recusado'],
    [200, { situacao: 'enviado' }, 'enviado'],
    [201, { situacao: 'outra' }, 'nao_gravado'],
    [201, {}, 'nao_gravado'],
    [201, undefined, 'nao_gravado'],
  ]) {
    const l = lobby(() => resposta(status, corpo));
    l.iniciaSessao(LOGIN_OK);
    assert.equal(await l.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, l.sessaoLobby.geracao, esperas()), esperado, `${status} ${JSON.stringify(corpo)}`);
  }
});

test('o 401, o 403, o 409 e o 400 do pré-cadastro não repetem e não derrubam a sessão', async () => {
  for (const status of [401, 403, 409, 400, 429]) {
    const l = lobby(() => resposta(status, { erro: 'x' }));
    l.iniciaSessao(LOGIN_OK);
    const espera = esperas();
    assert.equal(await l.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, l.sessaoLobby.geracao, espera), 'nao_gravado');
    assert.equal(l.fetch.chamadas.length, 1, `${status} não repete`);
    assert.deepEqual(l.quedas, [], `o ${status} do pré-cadastro não leva ao login`);
    assert.ok(l.sessaoLobby.atual, 'a sessão continua');
  }
});

test('rede e 5xx do Lobby repetem duas vezes, com espera, e depois desistem', async () => {
  const l = lobby(() => resposta(502, {}));
  l.iniciaSessao(LOGIN_OK);
  const espera = esperas();
  assert.equal(await l.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, l.sessaoLobby.geracao, espera), 'nao_gravado');
  assert.equal(l.fetch.chamadas.length, 3);
  assert.deepEqual(espera.feitas, l.ELITEENS_PRE_CADASTRO_ESPERAS_MS);

  // A rede que volta na terceira: vale a resposta dela.
  let vez = 0;
  const r = lobby(() => {
    vez += 1;
    if (vez < 3) throw new TypeError('Failed to fetch');
    return resposta(200, { situacao: 'enviado' });
  });
  r.iniciaSessao(LOGIN_OK);
  assert.equal(await r.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, r.sessaoLobby.geracao, esperas()), 'enviado');
  assert.equal(r.fetch.chamadas.length, 3);
  // Toda tentativa leva o mesmo corpo (a rota não grava duas vezes o mesmo protocolo).
  assert.ok(r.fetch.chamadas.every((c) => JSON.stringify(c.corpo) === JSON.stringify(r.fetch.chamadas[0].corpo)));
});

test('sem comprovante, sem sessão ou com outra sessão, o pré-cadastro nem sai', async () => {
  const semComprovante = lobby();
  semComprovante.iniciaSessao(LOGIN_OK);
  assert.equal(await semComprovante.enviaPreCadastroEliteens(PRE_CADASTRO, null, semComprovante.sessaoLobby.geracao, esperas()), 'nao_gravado');
  assert.equal(semComprovante.fetch.chamadas.length, 0);

  const saiu = lobby();
  saiu.iniciaSessao(LOGIN_OK);
  const geracao = saiu.sessaoLobby.geracao;
  saiu.encerraSessao();
  assert.equal(await saiu.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, geracao, esperas()), 'nao_gravado');
  // Outra pessoa entrou no aparelho: não vai em nome dela.
  saiu.iniciaSessao({ ...LOGIN_OK, token: 'eyJ.outra', email: 'dora@exemplo.invalid' });
  assert.equal(await saiu.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, geracao, esperas()), 'nao_gravado');
  assert.equal(saiu.fetch.chamadas.length, 0);

  // A sessão que troca entre uma tentativa e outra também para.
  const troca = lobby(() => resposta(503, {}));
  troca.iniciaSessao(LOGIN_OK);
  const antes = troca.sessaoLobby.geracao;
  const espera = async () => { troca.iniciaSessao({ ...LOGIN_OK, token: 'eyJ.outra' }); };
  assert.equal(await troca.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, antes, espera), 'nao_gravado');
  assert.equal(troca.fetch.chamadas.length, 1);
});

test('o pré-cadastro nunca lança, nem com o fetch quebrando de jeito estranho', async () => {
  const l = lobby(() => { throw new Error('qualquer coisa'); });
  l.iniciaSessao(LOGIN_OK);
  assert.equal(await l.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, l.sessaoLobby.geracao, esperas()), 'nao_gravado');
  // O corpo que não se lê é como a rede: tenta de novo, e desiste no fim.
  const json = lobby(() => ({ ok: true, status: 201, json: () => { throw new Error('json quebrado'); } }));
  json.iniciaSessao(LOGIN_OK);
  assert.equal(await json.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, json.sessaoLobby.geracao, esperas()), 'nao_gravado');
  assert.equal(json.fetch.chamadas.length, 3);
});

test('o prazo do pré-cadastro vale até o fim da leitura do corpo', async () => {
  // A resposta chega, e o corpo não termina: o prazo aborta a leitura, e a
  // tela não fica presa em "Registrando no Eliteens…".
  const originais = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
  const prazos = [];
  globalThis.setTimeout = (fn) => { prazos.push(fn); return prazos.length; };
  globalThis.clearTimeout = () => {};
  try {
    let segunda = false;
    const l = lobby((url, init) => {
      if (segunda) return resposta(201, { situacao: 'enviado' });
      segunda = true;
      return { ok: true, status: 201, json: () => new Promise((_, falha) => {
        init.signal.addEventListener('abort', () => falha(new Error('abortado')));
      }) };
    });
    l.iniciaSessao(LOGIN_OK);
    const vai = l.enviaPreCadastroEliteens(PRE_CADASTRO, COMPROVANTE, l.sessaoLobby.geracao, esperas());
    await new Promise((ok) => originais.setTimeout(ok, 10));
    assert.equal(prazos.length, 1, 'o prazo foi armado');
    prazos[0]();
    assert.equal(await vai, 'enviado', 'abortada a leitura, tentou de novo');
    assert.equal(l.fetch.chamadas.length, 2);
  } finally {
    globalThis.setTimeout = originais.setTimeout;
    globalThis.clearTimeout = originais.clearTimeout;
  }
});

// ----- o modal do gerente ----------------------------------------------------

test('o modal do gerente pede "para: negociacao" e confere o papel', async () => {
  const semPapel = lobby(() => resposta(200, { ...LOGIN_OK, podeAutorizarNegociacao: false }));
  await assert.rejects(semPapel.autorizaNegociacao('carla@sejaap.com.br', 'x'), { message: semPapel.MSG_SEM_PAPEL_PARA_AUTORIZAR });
  assert.deepEqual(semPapel.fetch.chamadas[0].corpo, { email: 'carla@sejaap.com.br', senha: 'x', para: 'negociacao' });

  const gerente = lobby(() => resposta(200, { ...LOGIN_OK, papel: 'gerente', podeAutorizarNegociacao: true }));
  assert.equal((await gerente.autorizaNegociacao('g@sejaap.com.br', 'x')).papel, 'gerente');
});

test('a senha errada do gerente no modal não derruba quem está vendendo', async () => {
  const l = lobby(() => resposta(401, { erro: 'E-mail ou senha incorretos.' }));
  l.iniciaSessao(LOGIN_OK);
  await assert.rejects(l.autorizaNegociacao('g@sejaap.com.br', 'errada'), { message: 'E-mail ou senha incorretos.' });
  assert.equal(l.quedas.length, 0);
  assert.ok(l.sessaoLobby.atual);
});

// ----- a tela ----------------------------------------------------------------

test('a tela de login tem o link do esqueci a senha, o aviso de manutenção e o de trocar a senha', () => {
  const tela = entre('function TelaDeLogin(', 'function TelaAbrindo(');
  assert.ok(tela.includes('href="/esqueci-senha"'));
  assert.ok(tela.includes('entraNoLobby('));
  assert.ok(tela.includes('Temporariamente indisponível') && tela.includes('Em manutenção'));
  assert.ok(tela.includes('dados.precisaTrocarSenha'));
  const barra = entre('function BarraDoTopo(', '/* ===== Contagem regressiva');
  assert.ok(barra.includes('className="who"') && barra.includes('Sair'));
});

test('sem sessão, o App não mostra catálogo nem formulário', () => {
  const app = entre('function App({ motivoAoAbrir })', 'function carregaCatalogo');
  const render = app.slice(app.indexOf('/* ======================= RENDER ======================= */'));
  const login = render.indexOf('if (!sessao) return <TelaDeLogin');
  assert.ok(login > 0, 'o login tem de ser o primeiro retorno do render');
  assert.ok(login < render.indexOf('renderLobby()') && login < render.indexOf('<div className="app-shell">'));
});

// ----- a reserva do link da ficha do Eliteens (TSK-1866) ---------------------

const PROTOCOLO_ELT = 'ELT-261210312345';
const ELT_WEBHOOK = 'https://n8n.sejaap.com.br/webhook/onboarding-cliente-eliteens';
const VALORES_ELT = {
  fluxo: 'eliteens', categoria_id: 'produtos', produto_id: 'eliteens', negociado: false, valor_total: 6564,
  valor_mensal: null, entrada: 6564, cronograma: [], protocolo: PROTOCOLO_ELT,
  eliteens: { modalidade: 'parcelada', forma: 'boleto', qtd_parcelas: 12, valor_parcela: 547 }, cnpj: null,
};
// O token da ficha é do backend; aqui, um inventado com a forma dele.
const FICHA = {
  protocolo: PROTOCOLO_ELT,
  ficha_url: 'https://eliteens.exemplo.invalid/ficha/Tk3nDaF1chaInventadoParaOTeste_0123456789abc',
  ficha_expira_em: '2027-01-09T09:00:00-03:00',
};
const payloadEliteens = () => ({
  id_venda: PROTOCOLO_ELT, numero_contrato: PROTOCOLO_ELT, produto: 'ELITEENS',
  participante: { nome: 'Caio Fagundes Albuquerque', ficha_url: null, ficha_expira_em: null, autorizacao_instagram: false },
  autorizacao_instagram: false,
});
// O id do atendimento da tela (`eltAtendimento`, de `idDoAtendimentoEliteens`).
const ATENDIMENTO_ELT = '0f1e2d3c4b5a69788796a5b4c3d2e1f0';
// O `reservaAFicha` do Finalizar do Eliteens (`finalizeEliteens`).
const reservaAFicha = (l) => async (p) => {
  const ficha = await l.reservaFichaEliteens(PROTOCOLO_ELT, p.comprovante, ATENDIMENTO_ELT);
  p.participante.ficha_url = ficha.ficha_url;
  p.participante.ficha_expira_em = ficha.ficha_expira_em;
};
function regraDoEliteens({ ficha = () => resposta(201, FICHA), comprovante } = {}) {
  const venda = regraDaVenda(comprovante ? { comprovante } : {});
  return (url, init) => (url === '/api/venda/eliteens/ficha' ? ficha(url, init) : venda(url, init));
}

test('a reserva do link da ficha vai antes do n8n, com a sessão e o comprovante, e o link vai no participante', async () => {
  const l = lobby(regraDoEliteens());
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  await l.enviaVenda({ url: ELT_WEBHOOK, payload: payloadEliteens(), valores: VALORES_ELT, geracao, antesDoPost: reservaAFicha(l) });
  // Nesta ordem: o comprovante, a reserva e o n8n.
  // (A lista dos CNPJs de teste é perguntada de novo a cada envio, antes de tudo.)
  assert.deepEqual(l.fetch.chamadas.map((c) => c.url).filter((u) => u !== '/api/venda/cnpjs-de-teste'),
    ['/api/venda/comprovante', '/api/venda/eliteens/ficha', ELT_WEBHOOK]);
  const [reserva] = l.fetch.para('/api/venda/eliteens/ficha');
  assert.equal(l.ELITEENS_FICHA_ROTA, '/api/venda/eliteens/ficha');
  assert.equal(reserva.init.method, 'POST');
  assert.equal(reserva.headers.Authorization, `Bearer ${LOGIN_OK.token}`);
  assert.equal(reserva.headers['Content-Type'], 'application/json');
  // O comprovante desta venda (o mesmo que vai ao n8n), o número dela e o atendimento da tela.
  assert.deepEqual(reserva.corpo, { comprovante: 'id.assinatura', numero_venda: PROTOCOLO_ELT, atendimento: ATENDIMENTO_ELT });
  const [envio] = l.fetch.para('n8n.sejaap.com.br');
  assert.deepEqual(envio.corpo.participante, {
    nome: 'Caio Fagundes Albuquerque', ficha_url: FICHA.ficha_url, ficha_expira_em: FICHA.ficha_expira_em, autorizacao_instagram: false,
  });
  assert.equal(envio.corpo.comprovante, 'id.assinatura');
  // O navegador não fala com o Eliteens: só com o Lobby e o n8n.
  assert.ok(l.fetch.chamadas.every((c) => c.url.startsWith('/api/') || c.url.startsWith('https://n8n.sejaap.com.br/')));
});

test('a reserva que falha PARA a venda: nada vai ao n8n, e o erro diz o que fazer, sem o link', async () => {
  const servidor503 = 'O link da ficha do Eliteens não está configurado neste servidor (ELITEENS_URL). A venda não foi enviada: avise a equipe técnica.';
  for (const [nome, ficha, mensagem] of [
    ['rede', () => { throw new TypeError('rede'); }, 'Não foi possível reservar o link da ficha do participante: o Lobby não respondeu. A venda não foi enviada: tente de novo.'],
    ['502 sem corpo', () => resposta(502, undefined), 'Não foi possível reservar o link da ficha do participante: o Lobby não respondeu. A venda não foi enviada: tente de novo.'],
    ['503 sem a ELITEENS_URL', () => resposta(503, { erro: servidor503 }), servidor503],
    ['403', () => resposta(403, { erro: 'O comprovante não é desta venda.' }), 'O comprovante não é desta venda. A venda não foi enviada.'],
    ['429', () => resposta(429, { detail: 'Request was throttled.' }), 'Não foi possível reservar o link da ficha do participante: o Lobby não respondeu. A venda não foi enviada: tente de novo.'],
    // O 200 que não é a reserva desta venda (outro número, sem link, link que não é http).
    ['200 de outro número', () => resposta(200, { ...FICHA, protocolo: 'ELT-261210300000' }), null],
    ['200 sem link', () => resposta(201, { protocolo: PROTOCOLO_ELT }), null],
    ['200 com link estranho', () => resposta(201, { ...FICHA, ficha_url: 'javascript:alert(1)' }), null],
    ['200 sem corpo', () => resposta(201, undefined), null],
  ]) {
    const l = lobby(regraDoEliteens({ ficha }));
    const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
    await assert.rejects(
      l.enviaVenda({ url: ELT_WEBHOOK, payload: payloadEliteens(), valores: VALORES_ELT, geracao, antesDoPost: reservaAFicha(l) }),
      (e) => {
        assert.ok(e instanceof l.FichaNaoReservada, nome);
        assert.equal(e.handled, true, nome);
        assert.equal(e.outraVenda, false, nome);
        if (mensagem) assert.equal(e.message, mensagem, nome);
        assert.ok(/A venda não foi enviada/.test(e.message), nome);
        assert.ok(!e.message.includes('/ficha/') && !e.message.includes('Tk3nDaF1cha'), `${nome}: o link não vai ao erro`);
        return true;
      },
    );
    assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0, `${nome}: nada ao n8n`);
    assert.equal(l.quedas.length, 0, `${nome}: a sessão fica`);
  }
});

test('sem comprovante (o Lobby fora), não há reserva, e a venda do Eliteens não vai ao n8n', async () => {
  const l = lobby(regraDoEliteens({ comprovante: () => { throw new TypeError('rede'); } }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  await assert.rejects(
    l.enviaVenda({ url: ELT_WEBHOOK, payload: payloadEliteens(), valores: VALORES_ELT, geracao, antesDoPost: reservaAFicha(l) }),
    (e) => e instanceof l.FichaNaoReservada && /tente de novo/.test(e.message),
  );
  assert.equal(l.fetch.para('/api/venda/eliteens/ficha').length, 0);
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
});

test('o 409 da reserva é o número já de outra venda (`outraVenda`), e nada vai ao n8n', async () => {
  const l = lobby(regraDoEliteens({ ficha: () => resposta(409, { erro: 'Este número de contrato já é de outra venda.', motivo: 'numero_de_outra_venda' }) }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  await assert.rejects(
    l.enviaVenda({ url: ELT_WEBHOOK, payload: payloadEliteens(), valores: VALORES_ELT, geracao, antesDoPost: reservaAFicha(l) }),
    (e) => e instanceof l.FichaNaoReservada && e.outraVenda === true && e.message === 'Este número de contrato já é de outra venda.',
  );
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
});

test('o 401 da reserva derruba a sessão, como o do comprovante, e nada vai ao n8n', async () => {
  const l = lobby(regraDoEliteens({ ficha: () => resposta(401, { erro: 'Sessão encerrada.' }) }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  await assert.rejects(
    l.enviaVenda({ url: ELT_WEBHOOK, payload: payloadEliteens(), valores: VALORES_ELT, geracao, antesDoPost: reservaAFicha(l) }),
    (e) => e.sessaoDerrubada,
  );
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
  assert.equal(l.quedas.length, 1);
});

test('sair com a reserva a caminho: ela volta e nada vai ao n8n', async () => {
  const pendente = adiado();
  const l = lobby(regraDoEliteens({ ficha: () => pendente.promessa }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  const envio = l.enviaVenda({ url: ELT_WEBHOOK, payload: payloadEliteens(), valores: VALORES_ELT, geracao, antesDoPost: reservaAFicha(l) });
  await new Promise((r) => setTimeout(r, 0));
  l.encerraSessao();
  pendente.resolve(resposta(201, FICHA));
  await assert.rejects(envio, (e) => e.sessaoTrocada);
  assert.equal(l.fetch.para('n8n.sejaap.com.br').length, 0);
});

test('a reserva repetida (o Finalizar de novo) leva o comprovante novo e recebe o mesmo link', async () => {
  let n = 0;
  const l = lobby(regraDoEliteens({ comprovante: () => { n += 1; return resposta(200, { comprovante: `id-${n}.assinatura` }); } }));
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  for (let i = 0; i < 2; i += 1) {
    await l.enviaVenda({ url: ELT_WEBHOOK, payload: payloadEliteens(), valores: VALORES_ELT, geracao, antesDoPost: reservaAFicha(l) });
  }
  assert.deepEqual(l.fetch.para('/api/venda/eliteens/ficha').map((c) => c.corpo.comprovante), ['id-1.assinatura', 'id-2.assinatura']);
  assert.deepEqual(l.fetch.para('n8n.sejaap.com.br').map((c) => [c.corpo.comprovante, c.corpo.participante.ficha_url]),
    [['id-1.assinatura', FICHA.ficha_url], ['id-2.assinatura', FICHA.ficha_url]]);
});

test('a venda de teste (TSK-1846) não pede a reserva: nada sai', async () => {
  const l = lobby(regraDoEliteens());
  const geracao = l.iniciaSessao(LOGIN_OK) && l.sessaoLobby.geracao;
  let chamou = false;
  const teste = await l.enviaVenda({
    url: ELT_WEBHOOK, payload: payloadEliteens(), valores: { ...VALORES_ELT, cnpj: '11111111100000' }, geracao,
    antesDoPost: async () => { chamou = true; },
  });
  assert.ok(teste instanceof l.VendaDeTeste);
  assert.equal(chamou, false);
  assert.deepEqual(l.fetch.chamadas.map((c) => c.url).filter((u) => u !== '/api/venda/cnpjs-de-teste'), []);
});

test('o Finalizar do Eliteens manda na reserva o id do atendimento, que cada venda nova sorteia de novo', () => {
  // O sorteio e o formato estão no tests/front/eliteens.test.mjs.
  assert.match(html, /reservaFichaEliteens\(protocolo, p\.comprovante, s\.eltAtendimento\)/);
  assert.match(html, /const restart = [\s\S]{0,4000}\.\.\.vendaEliteensEmBranco\(\),/);
});

test('o mesmo gancho não existe nos outros fluxos: só o Eliteens passa o `antesDoPost`', () => {
  assert.equal(html.match(/antesDoPost: /g).length, 1, 'só o Finalizar do Eliteens');
  assert.equal(html.match(/reservaFichaEliteens\(/g).length, 2, 'a definição e a chamada no Finalizar do Eliteens');
});

test('a venda que o n8n bloqueou (received: false) não manda o pré-cadastro', () => {
  const l = lobby(() => resposta(200, {}));
  assert.equal(l.vendaBloqueadaNoN8n({ received: false, motivo: 'valores_adulterados' }), true);
  assert.equal(l.vendaBloqueadaNoN8n([{ received: false, motivo: 'assinatura_invalida' }]), true);
  for (const resposta of [{ received: true }, {}, [], null, undefined, 'ok', { received: 'false' }]) {
    assert.equal(l.vendaBloqueadaNoN8n(resposta), false, JSON.stringify(resposta));
  }
});
