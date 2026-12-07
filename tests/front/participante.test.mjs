// O participante de evento no passo Empresa (TSK-1763), sem navegador.
//
//     node --test tests/front/participante.test.mjs
//
// Roda o trecho de JS puro do index.html (entre os marcadores "Participante de
// evento (TSK-1763)" e "fim do participante de evento"), com as máscaras de
// verdade e um `apiFetch` de mentira, e confere:
//
// - o código do crachá: 4 letras ou números, sem diferença de maiúscula, com
//   espaço e hífen aceitos;
// - a busca e a confirmação só falam com /api/eventos/… (nunca com a
//   plataforma), e cada resposta do backend vira a frase certa da tela;
// - a ficha nos campos do passo Empresa, com as máscaras, e a pergunta antes de
//   passar por cima do que já foi digitado.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');

function entre(inicio, fim) {
  const i = html.indexOf(inicio);
  const f = html.indexOf(fim, i + 1);
  assert.ok(i > 0 && f > i, `o trecho "${inicio.slice(0, 50)}" sumiu do index.html — ajuste os marcadores`);
  return html.slice(i, f + fim.length);
}

const TRECHOS = [
  entre('// ===== Máscaras =====', 'const onlyDigits = (v) => String(v || \'\').replace(/\\D/g, \'\');'),
  entre('/* ===== Participante de evento (TSK-1763) =====', '/* ===== fim do participante de evento ===== */'),
].join('\n');

const EXPOSTOS = [
  'normalizaCodigoDoCracha', 'codigoDoCrachaValido', 'eventosLigada', 'buscaParticipante',
  'respondeParticipante', 'camposDaFicha', 'conflitosDaFicha', 'camposParaPreencher',
  'celularComCamera', 'MSG_NAO_ACHEI', 'MSG_EVENTOS_FORA', 'MSG_EVENTOS_DESLIGADA', 'MSG_CONSULTA_VENCIDA',
];

const resposta = (status, corpo) => ({
  status, ok: status >= 200 && status < 300,
  json: async () => { if (corpo === undefined) throw new Error('sem corpo'); return corpo; },
});

class SessaoDerrubada extends Error { constructor() { super('caiu'); this.sessaoDerrubada = true; } }

function lobby(regra) {
  const chamadas = [];
  const apiFetch = async (url, init = {}) => {
    chamadas.push({ url, init, corpo: init.body ? JSON.parse(init.body) : null });
    return regra(url, init);
  };
  const fimDeSessao = (e) => !!(e && (e.sessaoDerrubada || e.sessaoTrocada));
  const api = new Function('apiFetch', 'fimDeSessao', 'window', 'document',
    TRECHOS + `\nreturn { ${EXPOSTOS.join(', ')} };`)(apiFetch, fimDeSessao, {}, {});
  return { ...api, chamadas };
}

const FICHA = {
  pessoa: { nome: 'Otávio Brandão Exemplo', email: 'otavio@exemplo.invalid', telefone: '19998124470', cpf: '85433728285' },
  empresa: { cnpj: '11417827000111', razao_social: 'Metalúrgica Serra Azul Ltda' },
  evento: { nome: 'Alta Performance nos Negócios · Turma Jan/27', data: '2027-01-27' },
};

test('o código do crachá: 4 caracteres, sem diferença de maiúscula', () => {
  const { normalizaCodigoDoCracha, codigoDoCrachaValido } = lobby(() => resposta(200, {}));
  assert.equal(normalizaCodigoDoCracha(' k7-xm '), 'K7XM');
  for (const ok of ['k7xm', 'K7XM', 'k7 xm', 'K7-XM', '0000']) assert.ok(codigoDoCrachaValido(ok), ok);
  for (const ruim of ['', 'K7X', 'K7XMA', 'K7X!', 'ÇÃOX', null, undefined]) assert.ok(!codigoDoCrachaValido(ruim), String(ruim));
});

test('a busca só fala com o backend do Lobby, e cada resposta vira a frase da tela', async () => {
  const casos = [
    [resposta(200, { consulta: 'c'.repeat(43), nome: 'Otávio', empresa: 'Serra Azul', evento: 'APN', validade: 600 }),
      { tipo: 'achou', consulta: 'c'.repeat(43), nome: 'Otávio', empresa: 'Serra Azul', evento: 'APN' }],
    [resposta(404, { erro: 'Não achei esse participante.' }), { tipo: 'nao_achei', msg: 'Não achei esse participante.' }],
    [resposta(400, { erro: 'O código do crachá tem 4 letras ou números.' }), { tipo: 'invalido', msg: 'O código do crachá tem 4 letras ou números.' }],
    [resposta(503, { erro: 'x', motivo: 'indisponivel' }), { tipo: 'fora' }],
    [resposta(503, { erro: 'x', motivo: 'limite' }), { tipo: 'fora' }],
    [resposta(502, undefined), { tipo: 'fora' }],
    [resposta(503, { erro: 'x', motivo: 'desligada' }), { tipo: 'desligada' }],
    [resposta(429, {}), { tipo: 'invalido' }],
  ];
  for (const [r, esperado] of casos) {
    const api = lobby(() => r);
    const res = await api.buscaParticipante({ codigo: 'K7XM' });
    for (const [k, v] of Object.entries(esperado)) assert.equal(res[k], v, `${r.status} ${k}`);
    assert.equal(api.chamadas.length, 1);
    assert.equal(api.chamadas[0].url, '/api/eventos/participante/busca');
    assert.deepEqual(api.chamadas[0].corpo, { codigo: 'K7XM' });
    assert.equal(api.chamadas[0].init.method, 'POST');
  }
  // A rede fora é a plataforma fora: o consultor digita à mão.
  const semRede = lobby(() => { throw new TypeError('Failed to fetch'); });
  assert.equal((await semRede.buscaParticipante({ qr: 'x' })).tipo, 'fora');
  // A sessão que caiu não vira aviso: quem cuida é o login.
  const caiu = lobby(() => { throw new SessaoDerrubada(); });
  await assert.rejects(caiu.buscaParticipante({ qr: 'x' }), SessaoDerrubada);
});

test('a confirmação: o sim traz a ficha, o não não traz nada, a vencida avisa', async () => {
  const sim = lobby(() => resposta(200, FICHA));
  assert.deepEqual(await sim.respondeParticipante('c'.repeat(43), true), FICHA);
  assert.equal(sim.chamadas[0].url, '/api/eventos/participante/confirmacao');
  assert.deepEqual(sim.chamadas[0].corpo, { consulta: 'c'.repeat(43), confirmado: true });

  const nao = lobby(() => resposta(204));
  assert.equal(await nao.respondeParticipante('c'.repeat(43), false), null);
  assert.deepEqual(nao.chamadas[0].corpo, { consulta: 'c'.repeat(43), confirmado: false });

  const vencida = lobby(() => resposta(404, { erro: 'x' }));
  await assert.rejects(vencida.respondeParticipante('c'.repeat(43), true), (e) => e.message === vencida.MSG_CONSULTA_VENCIDA);

  // O teto de confirmações: espera, e a consulta ainda vale.
  const teto = lobby(() => resposta(429, {}));
  await assert.rejects(teto.respondeParticipante('c'.repeat(43), true), (e) => e.espera === true);

  const fora = lobby(() => resposta(503, { erro: 'x' }));
  await assert.rejects(fora.respondeParticipante('c'.repeat(43), true), (e) => e.message === fora.MSG_EVENTOS_FORA);
  // O não com a rede fora não trava a tela: a ficha vence sozinha no servidor.
  const naoSemRede = lobby(() => { throw new TypeError('Failed to fetch'); });
  assert.equal(await naoSemRede.respondeParticipante('c'.repeat(43), false), null);
});

test('a integração ligada, desligada, ou sem saber', async () => {
  assert.equal(await lobby(() => resposta(200, { ligada: true })).eventosLigada(), true);
  assert.equal(await lobby(() => resposta(200, { ligada: false })).eventosLigada(), false);
  assert.equal(await lobby(() => resposta(500, {})).eventosLigada(), null);
  assert.equal(await lobby(() => { throw new TypeError('rede'); }).eventosLigada(), null);
});

test('a ficha nos campos do passo Empresa, com as máscaras', () => {
  const { camposDaFicha } = lobby(() => resposta(200, {}));
  assert.deepEqual(camposDaFicha(FICHA), {
    cnpj: '11.417.827/0001-11', razaoSocial: 'Metalúrgica Serra Azul Ltda', repNome: 'Otávio Brandão Exemplo',
    repCpf: '854.337.282-85', repEmail: 'otavio@exemplo.invalid', repTelefone: '(19) 99812-4470',
  });
  // Qualquer campo pode vir nulo: o que não veio não apaga nada.
  assert.deepEqual(camposDaFicha({ pessoa: { nome: 'Só o Nome', email: null }, empresa: null, evento: null }), { repNome: 'Só o Nome' });
});

test('não passa por cima do que já foi digitado sem perguntar', () => {
  const { camposDaFicha, conflitosDaFicha, camposParaPreencher } = lobby(() => resposta(200, {}));
  const novos = camposDaFicha(FICHA);
  // Tudo vazio: nada a perguntar.
  assert.deepEqual(conflitosDaFicha({ cnpj: '', repNome: '' }, novos), []);
  // O mesmo valor, com outra máscara ou maiúscula: não é conflito.
  assert.deepEqual(conflitosDaFicha({ cnpj: '11417827000111', repNome: 'OTÁVIO BRANDÃO EXEMPLO ', repTelefone: '19 998124470' }, novos), []);
  // Outro e-mail e outro CNPJ: pergunta, com os rótulos.
  const atual = { cnpj: '22.122.190/0001-52', repEmail: 'outro@exemplo.invalid', repNome: '' };
  assert.deepEqual(conflitosDaFicha(atual, novos).map((c) => c.rotulo), ['CNPJ', 'E-mail']);
  // "Manter o digitado": o bloco com conflito fica inteiro como está. O CNPJ de
  // uma empresa não ganha a razão social de outra, nem o e-mail de uma pessoa o
  // nome e o CPF de outra.
  assert.deepEqual(camposParaPreencher(atual, novos, false), {});
  // Conflito só na pessoa: a empresa (vazia) entra, a pessoa fica.
  const soAPessoa = { repEmail: 'outro@exemplo.invalid' };
  assert.deepEqual(camposParaPreencher(soAPessoa, novos, false), { cnpj: novos.cnpj, razaoSocial: novos.razaoSocial });
  // Conflito só na empresa: a pessoa entra, nos campos vazios.
  const soAEmpresa = { cnpj: '22.122.190/0001-52', repTelefone: '(19) 99812-4470' };
  assert.deepEqual(camposParaPreencher(soAEmpresa, novos, false), {
    repNome: novos.repNome, repCpf: novos.repCpf, repEmail: novos.repEmail,
  });
  // "Substituir": tudo.
  assert.deepEqual(camposParaPreencher(atual, novos, true), novos);
});

test('a câmera aparece no celular, e não no computador', () => {
  const { celularComCamera } = lobby(() => resposta(200, {}));
  const janela = (dedo, largura, camera = true) => ({
    navigator: { mediaDevices: camera ? { getUserMedia() {} } : undefined },
    matchMedia: () => ({ matches: dedo }), innerWidth: largura,
  });
  assert.equal(celularComCamera(janela(true, 390)), true);
  assert.equal(celularComCamera(janela(false, 390)), true);
  assert.equal(celularComCamera(janela(true, 1024)), true);
  assert.equal(celularComCamera(janela(false, 1366)), false);
  assert.equal(celularComCamera(janela(true, 390, false)), false);
});

test('o jsQR vem da CDN do React, com hash de integridade, e a chave nunca está no front', () => {
  assert.match(html, /const JSQR_URL = 'https:\/\/unpkg\.com\/jsqr@1\.4\.0\/dist\/jsQR\.js';/);
  assert.match(html, /const JSQR_INTEGRIDADE = 'sha384-[A-Za-z0-9+/]{64}';/);
  assert.doesNotMatch(html, /LOBBY_INTEGRACAO_CHAVE/);
  assert.doesNotMatch(html, /eventos\.sejaap\.com\.br/);
});
