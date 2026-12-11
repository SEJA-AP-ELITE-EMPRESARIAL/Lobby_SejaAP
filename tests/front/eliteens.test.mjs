// O Eliteens no `index.html` (TSK-1840), sem navegador.
//
//     node --test tests/front/eliteens.test.mjs
//
// Roda as funções DO PRÓPRIO index.html (o trecho de JS puro entre as máscaras e
// o componente "Logo": validadores, `buildProtocol` e o bloco do Eliteens) e
// confere o que a tela decide sozinha antes de o servidor conferir:
//
// - o payload do n8n, chave a chave: é o contrato passado pelo time do n8n
//   (`produto: "ELITEENS"`, `id_venda` ELT-…), com CPF, CNPJ, telefone e CEP só
//   com dígitos e datas AAAA-MM-DD; desde a TSK-1848, o contratante pessoa
//   física ou empresa (`tipo_pessoa`, `cnpj`) e o código da turma automático
//   (ELT-AAAA-MM, o mês da venda em Brasília); desde a TSK-1866, o
//   `participante` só com o nome, o link da ficha (`ficha_url`,
//   `ficha_expira_em`, que o Finalizar preenche com a reserva) e o uso de
//   imagem, sem CPF, RG, nascimento, contato, endereço nem responsável;
// - o pré-cadastro do aluno no Eliteens (`preCadastroDoEliteens`, TSK-1848; o
//   contrato da TSK-1865 desde a TSK-1866): do jovem, só o nome; o contratante
//   (tipo, nome, endereço numa linha e, na PF, telefone e e-mail), a empresa,
//   origem, modalidade e turma. Desde a TSK-1850 ele vai ao backend do Lobby
//   depois da venda (o envio em si, e a reserva do link da ficha antes do n8n,
//   são do `tests/front/sessao.test.mjs`);
// - o pagamento: as quatro formas, a modalidade, as parcelas (1 a 12) e a
//   parcela (total ÷ parcelas no centavo, o `round2` do Casais);
// - o que falta em cada etapa (o "Continuar" com algo faltando não avança);
// - o que o servidor assina, e o número do contrato (ELT-AAMMDDPRRRRR);
// - o webhook ligado (TSK-1850), a reserva do link da ficha antes do n8n
//   (TSK-1866), o pré-cadastro chamado só depois do sucesso, e a tela de sucesso
//   com "Venda enviada!", a linha do link da ficha e a linha discreta do
//   pré-cadastro;
// - a etapa Participante e o Resumo como o esboço aprovado da TSK-1866.
//
// Pessoas, CPFs, CNPJs e e-mails são inventados (dígitos válidos, domínio
// exemplo.invalid).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
const inicio = html.indexOf('// ===== Máscaras =====');
const fim = html.indexOf('/* ===== Logo');
assert.ok(inicio > 0 && fim > inicio, 'o trecho do Eliteens sumiu do index.html — ajuste os marcadores');

// O teto de parcelas e a URL do webhook moram no topo, com os outros webhooks.
const parcelasMax = Number((html.match(/^const ELITEENS_MAX_PARCELAS = (\d+);/m) || [])[1]);
assert.equal(parcelasMax, 12, 'ELITEENS_MAX_PARCELAS sumiu do topo do index.html');
const lobby = new Function(
  'apiFetch', 'fimDeSessao', 'ELITEENS_MAX_PARCELAS',
  html.slice(inicio, fim).replace(/^let COBRANCA/m, 'var COBRANCA').replace(/^let CATS/m, 'var CATS')
  + '\nreturn { vendaEliteensEmBranco, formaEliteens, FORMAS_ELITEENS, ESTADOS_CIVIS, parcelasDoEliteens,'
  + ' modalidadeDoEliteens, valorDaParcelaEliteens, valorTotalDoEliteens, diaDoVencimentoEliteens, isDataISO,'
  + ' faltasDoContratanteEliteens, faltasDoParticipanteEliteens, faltasDaTurmaEliteens,'
  + ' faltasDoPagamentoEliteens, numeroDoContratoEliteens, payloadDoEliteens, valoresDoEliteens, getCat, stepsDoFluxo,'
  + ' fluxoDaVenda, comPrimeiroVencimentoEliteens, codigoDaTurmaEliteens, preCadastroDoEliteens, enderecoEmLinhaEliteens,'
  + ' isCelularEliteens, ORIGENS_ELITEENS, MODALIDADES_ELITEENS, comTipoPessoaEliteens, idDoAtendimentoEliteens };',
)(
  async () => { throw new Error('o Eliteens não chama o backend daqui'); },
  () => false,
  parcelasMax,
);

const HOJE = '2026-12-09';
// O instante da venda dos testes: 10/12/2026, meio-dia em Brasília (TSK-1848).
const VENDA_EM = new Date('2026-12-10T12:00:00-03:00');
const RESPONSAVEL = { nome: 'Renata Fagundes Albuquerque', cpf: '706.931.988-69' };
const JOVEM = { nome: 'Caio Fagundes Albuquerque' };
// A empresa contratante, na PJ (TSK-1848).
const EMPRESA = { razao: 'Quintal Azul Comércio de Plantas Ltda', cnpj: '22.122.190/0001-52' };
// O que a tela de antes da TSK-1866 pedia do jovem e do responsável na PJ: se
// sobrar no estado (um rascunho antigo), não pode ir a lugar nenhum.
const SOBRA_DO_PARTICIPANTE = {
  eltParNascimento: '2011-03-15', eltParCpf: '836.507.908-90', eltParRg: '9.876.543',
  eltParEmail: 'caio.albuquerque@exemplo.invalid', eltParTelefone: '(48) 98765-4321',
  eltParMesmoEndereco: false, eltParCep: '01310-100', eltParLogradouro: 'Avenida Paulista',
  eltRespNome: 'Marcos Fagundes Albuquerque', eltRespWhatsapp: '(48) 99123-4567', eltRespEmail: 'marcos.albuquerque@exemplo.invalid',
};

// Uma venda preenchida, como o estado `s` do App: o exemplo do "Como confirmo" 3
// da TSK-1840 (início em 01/02/2027, boleto 12× de R$ 6.564,00 com dia 10), com
// o contratante pessoa física, origem Elite Pro e modalidade completa. Do
// participante, só o nome (TSK-1866).
function venda(mudancas = {}) {
  return {
    ...lobby.vendaEliteensEmBranco(),
    eltTipoPessoa: 'PF',
    eltNome: RESPONSAVEL.nome, eltEstadoCivil: 'casado(a)', eltProfissao: 'Engenheira civil',
    eltRg: '12.345.678-9', eltCpf: RESPONSAVEL.cpf, eltEmail: 'renata.albuquerque@exemplo.invalid',
    eltTelefone: '(48) 99876-1234',
    cep: '88010-400', endereco: 'Rua das Acácias', numero: '210', complemento: 'Apto 31',
    bairro: 'Centro', cidade: 'Florianópolis', estado: 'SC',
    eltParNome: JOVEM.nome,
    eltTurmaInicio: '2027-02-01', eltOrigem: 'pro', eltModalidade: 'completa',
    eltValor: 6564, eltForma: 'boleto_parcelado', eltParcelas: 12, eltDiaVencimento: '10',
    eltPrimeiroVencimento: '2027-02-10',
    ...mudancas,
  };
}
// A mesma venda com a empresa contratando: CNPJ e razão social (os campos do
// Elite e do Casais) e o e-mail e o telefone da empresa. O que só a pessoa
// física tem continua no estado (a venda era PF antes) e não pode ir a lugar
// nenhum.
function vendaPj(mudancas = {}) {
  return venda({
    eltTipoPessoa: 'PJ',
    // `cnpjStatus` é do App (a consulta do "Validar CNPJ"): 'done', consultado.
    cnpj: EMPRESA.cnpj, cnpjStatus: 'done', razaoSocial: EMPRESA.razao,
    eltEmail: 'financeiro@quintalazul.exemplo.invalid', eltTelefone: '(48) 3222-1100',
    ...mudancas,
  });
}

test('a venda em branco: empresa, nacionalidade "brasileira", do participante só o nome e Instagram não', () => {
  const d = lobby.vendaEliteensEmBranco();
  // Abre na empresa, o padrão do Casais (TSK-1848).
  assert.equal(d.eltTipoPessoa, 'PJ');
  assert.equal(d.eltNacionalidade, 'brasileira');
  // Do participante, só o nome (TSK-1866); do responsável na PJ, nada.
  assert.deepEqual(Object.keys(d).filter((k) => /^eltPar(?!cela)/.test(k)), ['eltParNome']);
  assert.deepEqual(Object.keys(d).filter((k) => k.startsWith('eltResp')), []);
  assert.equal(d.eltParNome, '');
  assert.equal(d.eltInstagram, false);
  assert.ok(Number.isNaN(d.eltValor), 'o valor total abre em branco: é do consultor');
  // Origem e modalidade abrem sem escolha; o código da turma nem mora no estado.
  assert.deepEqual([d.eltOrigem, d.eltModalidade], ['', '']);
  assert.ok(!('eltTurmaCodigo' in d), 'o código da turma é derivado da data, não digitado');
});

test('as etapas: Produto, Contratante, Participante, Turma, Pagamento, Resumo', () => {
  const produtos = lobby.getCat('produtos');
  const eliteens = produtos.products.find((p) => p.id === 'eliteens');
  assert.deepEqual(eliteens && [eliteens.name, eliteens.sigla, eliteens.flow, eliteens.price],
    ['Eliteens', 'ELT', 'eliteens', undefined]);
  assert.equal(lobby.fluxoDaVenda(produtos, eliteens), 'eliteens');
  assert.deepEqual(lobby.stepsDoFluxo('eliteens', produtos),
    ['Produto', 'Contratante', 'Participante', 'Turma', 'Pagamento', 'Resumo']);
});

test('o payload do n8n é o contrato, chave a chave (o exemplo do time do n8n, contratante PF)', () => {
  const payload = lobby.payloadDoEliteens(venda(), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(payload, {
    id_venda: 'ELT-261210312345',
    numero_contrato: 'ELT-261210312345',
    produto: 'ELITEENS',
    contratante: {
      tipo_pessoa: 'PF',
      nome: RESPONSAVEL.nome,
      nacionalidade: 'brasileira',
      estado_civil: 'casado(a)',
      profissao: 'Engenheira civil',
      rg: '12.345.678-9',
      cpf: '70693198869',
      cnpj: null,
      email: 'renata.albuquerque@exemplo.invalid',
      telefone: '48998761234',
      endereco: {
        logradouro: 'Rua das Acácias', numero: '210', complemento: 'Apto 31',
        bairro: 'Centro', cidade: 'Florianópolis', uf: 'SC', cep: '88010400',
      },
    },
    // Só o nome, o link da ficha (o Finalizar o preenche com a reserva, antes
    // do POST ao n8n) e o uso de imagem (TSK-1866).
    participante: {
      nome: JOVEM.nome,
      ficha_url: null,
      ficha_expira_em: null,
      autorizacao_instagram: false,
    },
    turma: { codigo: 'ELT-2026-12', data_inicio: '2027-02-01' },
    pagamento: {
      modalidade: 'parcelada', forma: 'boleto', dia_vencimento: 10, primeiro_vencimento: '2027-02-10',
      valor_total: 6564, qtd_parcelas: 12, valor_parcela: 547,
    },
    autorizacao_instagram: false,
  });
  // As chaves do contrato, na ordem dele; a mais, só o `numero_contrato` de todo
  // envio do Lobby (o comprovante e o `enviado_por` entram no envio). Origem e
  // modalidade do aluno não vão ao n8n (TSK-1848): são do pré-cadastro.
  assert.deepEqual(Object.keys(payload), [
    'id_venda', 'numero_contrato', 'produto', 'contratante', 'participante', 'turma', 'pagamento', 'autorizacao_instagram',
  ]);
  assert.deepEqual(Object.keys(payload.contratante),
    ['tipo_pessoa', 'nome', 'nacionalidade', 'estado_civil', 'profissao', 'rg', 'cpf', 'cnpj', 'email', 'telefone', 'endereco']);
  assert.deepEqual(Object.keys(payload.contratante.endereco),
    ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'uf', 'cep']);
  assert.deepEqual(Object.keys(payload.participante), ['nome', 'ficha_url', 'ficha_expira_em', 'autorizacao_instagram']);
  assert.deepEqual(Object.keys(payload.turma), ['codigo', 'data_inicio']);
  assert.deepEqual(Object.keys(payload.pagamento),
    ['modalidade', 'forma', 'dia_vencimento', 'primeiro_vencimento', 'valor_total', 'qtd_parcelas', 'valor_parcela']);
  // Sai em JSON como o exemplo: números para valores e dia, null para o que falta.
  const json = JSON.parse(JSON.stringify(payload));
  assert.equal(json.participante.ficha_url, null);
  assert.equal(json.participante.ficha_expira_em, null);
  assert.equal(json.contratante.cnpj, null);
  assert.ok(!/origem|modalidade_do|"pro"|completa/.test(JSON.stringify(payload)), 'origem e modalidade do aluno não vão ao n8n');
});

test('o payload com a empresa contratando: razão social, CNPJ e o que é da PF em null; sem responsável', () => {
  const payload = lobby.payloadDoEliteens(vendaPj(), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(payload.contratante, {
    tipo_pessoa: 'PJ',
    nome: EMPRESA.razao,
    nacionalidade: null,
    estado_civil: null,
    profissao: null,
    rg: null,
    cpf: null,
    cnpj: '22122190000152',
    email: 'financeiro@quintalazul.exemplo.invalid',
    telefone: '4832221100',
    endereco: {
      logradouro: 'Rua das Acácias', numero: '210', complemento: 'Apto 31',
      bairro: 'Centro', cidade: 'Florianópolis', uf: 'SC', cep: '88010400',
    },
  });
  // O responsável pelo jovem não é mais pedido na PJ (TSK-1866): a família o
  // preenche na ficha.
  assert.ok(!('responsavel' in payload.participante));
  // As mesmas chaves, na mesma ordem, da PF: nenhuma muda de nome nem sai.
  const pf = lobby.payloadDoEliteens(venda(), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(Object.keys(payload), Object.keys(pf));
  assert.deepEqual(Object.keys(payload.contratante), Object.keys(pf.contratante));
  assert.deepEqual(Object.keys(payload.participante), Object.keys(pf.participante));
  // O resto é o da PF: o jovem, a turma (o mês da venda) e o pagamento.
  assert.deepEqual(payload.turma, { codigo: 'ELT-2026-12', data_inicio: '2027-02-01' });
  assert.deepEqual(payload.participante, pf.participante);
  assert.deepEqual(payload.pagamento, pf.pagamento);
  assert.equal(payload.autorizacao_instagram, pf.autorizacao_instagram);
});

test('o código da turma é ELT-AAAA-MM, o mês da venda no fuso de Brasília', () => {
  assert.equal(lobby.codigoDaTurmaEliteens(VENDA_EM), 'ELT-2026-12');
  assert.equal(lobby.codigoDaTurmaEliteens(new Date('2027-01-05T09:00:00-03:00')), 'ELT-2027-01');
  // 23h de 30/11 em Brasília é 02h de 01/12 em UTC: a venda é de novembro.
  assert.equal(lobby.codigoDaTurmaEliteens(new Date('2026-12-01T02:00:00Z')), 'ELT-2026-11');
  // E 00h30 de 01/12 em Brasília (03h30 UTC) já é de dezembro.
  assert.equal(lobby.codigoDaTurmaEliteens(new Date('2026-12-01T03:30:00Z')), 'ELT-2026-12');
  // A virada do ano, idem.
  assert.equal(lobby.codigoDaTurmaEliteens(new Date('2027-01-01T02:59:00Z')), 'ELT-2026-12');
  assert.equal(lobby.codigoDaTurmaEliteens(new Date('2027-01-01T03:00:00Z')), 'ELT-2027-01');
  // Sem data que preste, nada (e nunca um código de outro mês).
  assert.equal(lobby.codigoDaTurmaEliteens(new Date('não é data')), '');
  assert.equal(lobby.codigoDaTurmaEliteens('2026-12-10'), '');
  // O payload leva o do instante dado, não o que estiver no estado.
  const p = lobby.payloadDoEliteens(venda({ eltTurmaCodigo: 'ELT-1999-01' }), 'x', new Date('2027-03-15T10:00:00-03:00'));
  assert.equal(p.turma.codigo, 'ELT-2027-03');
});

test('o participante vai só com o nome, o link da ficha e o uso de imagem: o que sobrou de antes não vai', () => {
  const payload = lobby.payloadDoEliteens(venda({ ...SOBRA_DO_PARTICIPANTE, eltParNome: '  Caio Fagundes  ', eltInstagram: true }), 'x', VENDA_EM);
  assert.deepEqual(payload.participante, {
    nome: 'Caio Fagundes', ficha_url: null, ficha_expira_em: null, autorizacao_instagram: true,
  });
  // A autorização do topo continua, com o mesmo valor (o n8n de hoje a lê ali).
  assert.equal(payload.autorizacao_instagram, true);
  const json = JSON.stringify(payload);
  for (const dado of ['83650790890', '836.507.908-90', '9.876.543', '2011-03-15', 'caio.albuquerque', '48987654321',
    'Avenida Paulista', '01310', 'Marcos', '48991234567', 'nascimento', 'responsavel', 'mesmo_endereco']) {
    assert.ok(!json.includes(dado), `${dado} não vai ao n8n`);
  }
  // Na PJ, igual.
  assert.deepEqual(lobby.payloadDoEliteens(vendaPj(SOBRA_DO_PARTICIPANTE), 'x', VENDA_EM).participante,
    lobby.payloadDoEliteens(vendaPj(), 'x', VENDA_EM).participante);
});

test('as quatro formas: modalidade, forma, parcelas e o dígito do protocolo', () => {
  assert.deepEqual(lobby.FORMAS_ELITEENS.map((f) => f.label),
    ['Pix à vista', 'Boleto à vista', 'Boleto parcelado', 'Cartão de crédito']);
  const casos = [
    // [forma da tela, parcelas pedidas] → [modalidade, forma do payload, parcelas]
    [['pix', 12], ['a_vista', 'pix', 1]],
    [['boleto', 6], ['a_vista', 'boleto', 1]],
    [['boleto_parcelado', 12], ['parcelada', 'boleto', 12]],
    [['boleto_parcelado', 1], ['parcelada', 'boleto', 2]],
    [['boleto_parcelado', 30], ['parcelada', 'boleto', 12]],
    [['cartao', 12], ['parcelada', 'cartao', 12]],
    [['cartao', 1], ['a_vista', 'cartao', 1]],
    [['cartao', 0], ['a_vista', 'cartao', 1]],
  ];
  for (const [[forma, parcelas], esperado] of casos) {
    const p = lobby.payloadDoEliteens(venda({ eltForma: forma, eltParcelas: parcelas }), 'x').pagamento;
    assert.deepEqual([p.modalidade, p.forma, p.qtd_parcelas], esperado, `${forma} ${parcelas}×`);
  }
});

test('a parcela: total ÷ parcelas no centavo; à vista, o próprio total', () => {
  assert.equal(lobby.valorDaParcelaEliteens(6564, 12), 547);
  assert.equal(lobby.valorDaParcelaEliteens(1000, 3), 333.33);
  assert.equal(lobby.valorDaParcelaEliteens(2000, 3), 666.67);
  assert.equal(lobby.valorDaParcelaEliteens(6564, 1), 6564);
  const aVista = lobby.payloadDoEliteens(venda({ eltForma: 'pix', eltValor: 4999.9 }), 'x').pagamento;
  assert.deepEqual([aVista.qtd_parcelas, aVista.valor_parcela, aVista.valor_total], [1, 4999.9, 4999.9]);
});

test('o dia de vencimento: parcelado, o escolhido; à vista, o do vencimento', () => {
  assert.equal(lobby.diaDoVencimentoEliteens(venda()), 10);
  assert.equal(lobby.diaDoVencimentoEliteens(venda({ eltForma: 'pix', eltDiaVencimento: '', eltPrimeiroVencimento: '2027-01-25' })), 25);
  assert.equal(lobby.payloadDoEliteens(venda({ eltForma: 'boleto', eltPrimeiroVencimento: '2027-01-30' }), 'x').pagamento.dia_vencimento, 30);
});

test('o dia sugerido acompanha o primeiro vencimento até o consultor escolher um no select', () => {
  // Sugerido pela data, e trocado quando a data muda (o dia 10 não fica preso).
  let d = { ...lobby.vendaEliteensEmBranco(), eltForma: 'boleto_parcelado', eltParcelas: 12 };
  d = { ...d, ...lobby.comPrimeiroVencimentoEliteens(d, '2027-02-10') };
  assert.equal(d.eltDiaVencimento, '10');
  d = { ...d, ...lobby.comPrimeiroVencimentoEliteens(d, '2027-03-05') };
  assert.equal(d.eltDiaVencimento, '5');
  assert.equal(lobby.payloadDoEliteens(d, 'x').pagamento.dia_vencimento, 5);
  // Um dia que não existe em todo mês (29 a 31) não é sugerido: o campo fica em
  // branco, e não com o dia da data anterior.
  d = { ...d, ...lobby.comPrimeiroVencimentoEliteens(d, '2027-03-30') };
  assert.equal(d.eltDiaVencimento, '');
  assert.deepEqual(lobby.faltasDoPagamentoEliteens({ ...d, eltValor: 6564 }), ['o dia de vencimento das parcelas']);
  // O dia escolhido no select fica, mesmo com a data mudando.
  d = { ...d, eltDiaVencimento: '15', eltDiaEscolhido: true };
  d = { ...d, ...lobby.comPrimeiroVencimentoEliteens(d, '2027-04-08') };
  assert.equal(d.eltDiaVencimento, '15');
  assert.equal(d.eltPrimeiroVencimento, '2027-04-08');
  // À vista (o select nem aparece), a sugestão escondida segue a data, e passar
  // para o parcelado começa no dia certo.
  let v = { ...lobby.vendaEliteensEmBranco(), eltForma: 'pix' };
  v = { ...v, ...lobby.comPrimeiroVencimentoEliteens(v, '2027-01-15') };
  v = { ...v, ...lobby.comPrimeiroVencimentoEliteens(v, '2027-01-20') };
  assert.equal(v.eltDiaVencimento, '20');
  assert.equal(lobby.vendaEliteensEmBranco().eltDiaEscolhido, false);
});

test('contratante PF: diz o que falta, e nada quando está completo', () => {
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda()), []);
  const vazio = { ...lobby.vendaEliteensEmBranco(), eltTipoPessoa: 'PF', cep: '', endereco: '', numero: '', bairro: '', cidade: '', estado: '' };
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vazio), [
    'o nome completo do contratante', 'o estado civil do contratante', 'a profissão do contratante',
    'o RG do contratante', 'o CPF do contratante', 'o e-mail do contratante', 'o telefone do contratante',
    'o CEP', 'o endereço (logradouro)', 'o número do endereço', 'o bairro', 'a cidade', 'o estado (UF)',
  ]);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda({ eltNacionalidade: ' ', eltEstadoCivil: 'noivo(a)' })),
    ['a nacionalidade do contratante', 'o estado civil do contratante']);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda({ eltCpf: '706.931.988-60', eltEmail: 'renata@', eltTelefone: '(48) 9987' })),
    ['um CPF válido do contratante', 'um e-mail válido do contratante', 'um telefone válido do contratante, com DDD']);
});

test('contratante PJ: CNPJ, razão social, contato e endereço; nada do que é só da PF', () => {
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj()), []);
  // Os campos da PF em branco não fazem falta na empresa.
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({
    eltNome: '', eltNacionalidade: '', eltEstadoCivil: '', eltProfissao: '', eltRg: '', eltCpf: '',
  })), []);
  const vazio = { ...lobby.vendaEliteensEmBranco(), cnpj: '', razaoSocial: '', cep: '', endereco: '', numero: '', bairro: '', cidade: '', estado: '' };
  assert.equal(vazio.eltTipoPessoa, 'PJ');
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vazio), [
    'o CNPJ do contratante', 'a razão social do contratante', 'o e-mail do contratante', 'o telefone do contratante',
    'o CEP', 'o endereço (logradouro)', 'o número do endereço', 'o bairro', 'a cidade', 'o estado (UF)',
  ]);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ cnpj: '22.122.190/0001-53', razaoSocial: ' Q ', eltEmail: 'x@', eltTelefone: '(48) 32' })), [
    'um CNPJ válido do contratante', 'a razão social do contratante', 'um e-mail válido do contratante',
    'um telefone válido do contratante, com DDD',
  ]);
  // O CNPJ tem de passar pela consulta: trocado (a consulta volta a 'idle') ou
  // nunca consultado, a razão social e o endereço podem ser de outra empresa.
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ cnpjStatus: 'idle' })), ['a consulta do CNPJ (o "Validar CNPJ")']);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ cnpjStatus: undefined })), ['a consulta do CNPJ (o "Validar CNPJ")']);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ cnpjStatus: 'loading' })), ['a consulta do CNPJ terminar']);
  // A consulta que falhou deixa seguir com o que o consultor digitou.
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ cnpjStatus: 'manual' })), []);
  // Na PF, a consulta do CNPJ não conta.
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda({ cnpj: EMPRESA.cnpj, cnpjStatus: 'idle' })), []);
});

test('trocar o tipo do contratante não apaga nada, e avisa quando já havia contato ou endereço', () => {
  const branca = lobby.vendaEliteensEmBranco();
  assert.equal(branca.eltTipoTrocado, false);
  // Sem nada digitado: troca sem aviso.
  assert.deepEqual(lobby.comTipoPessoaEliteens({ ...branca, cep: '', endereco: '' }, 'PF'), { eltTipoPessoa: 'PF', eltTipoTrocado: false });
  // O mesmo tipo: nada muda.
  assert.deepEqual(lobby.comTipoPessoaEliteens(vendaPj(), 'PJ'), {});
  // Com o contato ou o endereço da empresa: troca, avisa, e não apaga nada.
  const d = vendaPj();
  const troca = lobby.comTipoPessoaEliteens(d, 'PF');
  assert.deepEqual(troca, { eltTipoPessoa: 'PF', eltTipoTrocado: true });
  assert.deepEqual(lobby.comTipoPessoaEliteens({ ...branca, cep: '', endereco: '', eltTelefone: '(48) 3222-1100' }, 'PF').eltTipoTrocado, true);
  // O aviso fica, mesmo voltando ao tipo de antes.
  assert.equal(lobby.comTipoPessoaEliteens({ ...d, ...troca }, 'PJ').eltTipoTrocado, true);
});

test('participante: só o nome completo falta (TSK-1866), na PF e na PJ', () => {
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda()), []);
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(vendaPj()), []);
  for (const nome of ['', '   ', ' Léo ']) {
    assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParNome: nome })), ['o nome completo do participante']);
    assert.deepEqual(lobby.faltasDoParticipanteEliteens(vendaPj({ eltParNome: nome })), ['o nome completo do participante']);
  }
  // Nascimento, CPF, contato, endereço e o responsável na PJ não fazem falta.
  assert.deepEqual(lobby.faltasDoParticipanteEliteens({ ...lobby.vendaEliteensEmBranco(), eltParNome: JOVEM.nome }), []);
});

test('o id do atendimento (TSK-1866): sorteado a cada venda nova, no formato que a reserva do backend aceita', () => {
  const ids = new Set(Array.from({ length: 50 }, () => lobby.idDoAtendimentoEliteens()));
  assert.equal(ids.size, 50);
  // O backend aceita [A-Za-z0-9_-]{16,64}; a tela manda 32 letras hexadecimais.
  for (const id of ids) assert.match(id, /^[0-9a-f]{32}$/);
  // O estado em branco (o de cada venda nova, no `restart`) traz um id novo.
  const a = lobby.vendaEliteensEmBranco();
  const b = lobby.vendaEliteensEmBranco();
  assert.match(a.eltAtendimento, /^[0-9a-f]{32}$/);
  assert.notEqual(a.eltAtendimento, b.eltAtendimento);
  // Nem o payload do n8n nem o pré-cadastro o levam: é só da reserva.
  assert.ok(!JSON.stringify(lobby.payloadDoEliteens(venda(), 'ELT-261210312345', VENDA_EM)).includes(a.eltAtendimento));
  assert.ok(!JSON.stringify(lobby.preCadastroDoEliteens(venda(), 'ELT-261210312345', VENDA_EM)).includes('eltAtendimento'));
});

test('nomes acima do teto do Eliteens barram a etapa, antes de o contrato sair com o link (TSK-1866)', () => {
  // O backend recusa o pré-cadastro com o nome do jovem acima de 120 letras e o
  // do contratante (ou a razão social) acima de 200, contados com os espaços
  // juntados; a recusa viria DEPOIS do n8n, com o link da ficha já no contrato.
  const longo = (n) => 'A'.repeat(n);
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParNome: longo(120) })), []);
  // Espaços a mais não contam, como no backend: 200 letras digitadas, 99 no Eliteens.
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParNome: 'Ana     '.repeat(25) })), []);
  for (const d of [venda({ eltParNome: longo(121) }), vendaPj({ eltParNome: longo(121) })]) {
    assert.deepEqual(lobby.faltasDoParticipanteEliteens(d), ['o nome do participante com até 120 letras (abrevie)']);
  }
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda({ eltNome: longo(200) })), []);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda({ eltNome: longo(201) })),
    ['o nome do contratante com até 200 letras (abrevie)']);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ razaoSocial: longo(200) })), []);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ razaoSocial: longo(201) })),
    ['a razão social com até 200 letras (abrevie)']);
  // O nome da PF que sobrou não conta na PJ, e vice-versa.
  assert.deepEqual(lobby.faltasDoContratanteEliteens(vendaPj({ eltNome: longo(300) })), []);
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda({ razaoSocial: longo(300) })), []);
  // O celular do contratante PF (o aviso da etapa Contratante) continua.
  assert.equal(lobby.isCelularEliteens('(48) 99123-4567'), true);
  assert.equal(lobby.isCelularEliteens('(08) 99123-4567'), false);
  assert.equal(lobby.isCelularEliteens('(48) 3222-1100'), false);
});

test('PF com o que sobrou de quando a venda era PJ: nada da empresa vai a lugar nenhum', () => {
  const sobra = { cnpj: EMPRESA.cnpj, razaoSocial: EMPRESA.razao };
  const limpa = lobby.payloadDoEliteens(venda(), 'x', VENDA_EM);
  const comSobra = lobby.payloadDoEliteens(venda(sobra), 'x', VENDA_EM);
  assert.deepEqual(comSobra, limpa);
  assert.equal(comSobra.contratante.cnpj, null);
  assert.equal(comSobra.contratante.nome, RESPONSAVEL.nome);
  const pre = lobby.preCadastroDoEliteens(venda(sobra), 'x', VENDA_EM);
  assert.equal(pre.empresa, null);
  assert.deepEqual([pre.contratante.tipo, pre.contratante.nome], ['PF', RESPONSAVEL.nome]);
  assert.deepEqual(pre, lobby.preCadastroDoEliteens(venda(), 'x', VENDA_EM));
  // E a PF não pede responsável nem CNPJ.
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda({ cnpj: '', razaoSocial: '' })), []);
});

test('turma: o código não falta (é automático); a data de início, a origem e a modalidade, sim', () => {
  assert.deepEqual(lobby.faltasDaTurmaEliteens(venda()), []);
  assert.deepEqual(lobby.faltasDaTurmaEliteens(venda({ eltTurmaInicio: '', eltOrigem: '', eltModalidade: '' })),
    ['a data de início da turma', 'a origem (Elite Pro ou Externo)', 'a modalidade (completa, online ou presencial)']);
  // Só as da lista: Evo e Gestão não passam pela venda.
  assert.deepEqual(lobby.faltasDaTurmaEliteens(venda({ eltOrigem: 'evo', eltModalidade: 'hibrida' })),
    ['a origem (Elite Pro ou Externo)', 'a modalidade (completa, online ou presencial)']);
  assert.deepEqual(lobby.ORIGENS_ELITEENS.map((o) => [o.id, o.label]), [['pro', 'Elite Pro'], ['externo', 'Externo']]);
  assert.deepEqual(lobby.MODALIDADES_ELITEENS.map((o) => [o.id, o.label]),
    [['completa', 'Completa'], ['online', 'Online'], ['presencial', 'Presencial']]);
  for (const origem of ['pro', 'externo']) {
    for (const modalidade of ['completa', 'online', 'presencial']) {
      assert.deepEqual(lobby.faltasDaTurmaEliteens(venda({ eltOrigem: origem, eltModalidade: modalidade })), []);
    }
  }
});

test('o pré-cadastro do Eliteens (o contrato da TSK-1865): o nome do jovem, o contratante, a empresa, origem, modalidade e turma', () => {
  // PF: o contratante com o endereço numa linha e o contato; sem empresa.
  const pf = lobby.preCadastroDoEliteens(venda({ eltOrigem: 'externo', eltModalidade: 'online' }), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(pf, {
    nome: JOVEM.nome,
    contratante: {
      tipo: 'PF',
      nome: RESPONSAVEL.nome,
      endereco: 'Rua das Acácias, 210 - Apto 31 - Centro - Florianópolis/SC - 88010-400',
      telefone: '48998761234',
      email: 'renata.albuquerque@exemplo.invalid',
    },
    empresa: null,
    origem: 'externo',
    modalidade: 'online',
    inicio: '2027-02-01',
    turma: 'ELT-2026-12',
    numero_venda: 'ELT-261210312345',
  });
  // PJ: a razão social e o endereço da empresa, sem o contato (o Eliteens só o
  // lê na PF), e a empresa.
  const pj = lobby.preCadastroDoEliteens(vendaPj({ eltModalidade: 'presencial' }), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(pj.contratante, {
    tipo: 'PJ', nome: EMPRESA.razao,
    endereco: 'Rua das Acácias, 210 - Apto 31 - Centro - Florianópolis/SC - 88010-400',
  });
  assert.deepEqual(pj.empresa, { cnpj: '22122190000152', nome: EMPRESA.razao });
  assert.deepEqual([pj.nome, pj.origem, pj.modalidade, pj.inicio, pj.turma, pj.numero_venda],
    [JOVEM.nome, 'pro', 'presencial', '2027-02-01', 'ELT-2026-12', 'ELT-261210312345']);
  // Nem o CPF nem o RG (do jovem ou do contratante), nem o responsável, nem o
  // token da ficha (o backend o tem desde a reserva) vão daqui.
  for (const pre of [pf, pj, lobby.preCadastroDoEliteens(vendaPj(SOBRA_DO_PARTICIPANTE), 'x', VENDA_EM),
    lobby.preCadastroDoEliteens(venda(SOBRA_DO_PARTICIPANTE), 'x', VENDA_EM)]) {
    assert.deepEqual(Object.keys(pre),
      ['nome', 'contratante', 'empresa', 'origem', 'modalidade', 'inicio', 'turma', 'numero_venda']);
    const json = JSON.stringify(pre);
    assert.ok(!json.includes('83650790890') && !json.includes('836.507.908-90'), 'o CPF do jovem não vai');
    assert.ok(!json.includes('70693198869') && !json.includes('706.931.988-69'), 'o CPF do contratante não vai');
    assert.ok(!/cpf|"rg"|nascimento|responsavel|ficha|token|Paulista|Marcos|caio\./i.test(json), 'nada do jovem além do nome');
  }
});

test('o endereço do contratante numa linha: o que houver, na ordem, e o CEP com o hífen', () => {
  assert.equal(lobby.enderecoEmLinhaEliteens({
    logradouro: ' Rua Felipe Schmidt ', numero: '515', complemento: '', bairro: 'Centro', cidade: 'Florianópolis', uf: 'sc', cep: '88010001',
  }), 'Rua Felipe Schmidt, 515 - Centro - Florianópolis/SC - 88010-001');
  assert.equal(lobby.enderecoEmLinhaEliteens({ logradouro: 'Rua A', cidade: 'Lages' }), 'Rua A - Lages');
  assert.equal(lobby.enderecoEmLinhaEliteens({}), '');
});

test('pagamento: o valor total, a forma, o dia (só parcelado) e o vencimento', () => {
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda()), []);
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltValor: NaN, eltDiaVencimento: '', eltPrimeiroVencimento: '' })),
    ['o valor total', 'o dia de vencimento das parcelas', 'o primeiro vencimento']);
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltValor: 0 })), ['um valor total maior que zero']);
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltForma: 'cheque' })), ['a forma de pagamento']);
  // À vista não pede o dia: é o do vencimento.
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltForma: 'pix', eltDiaVencimento: '', eltPrimeiroVencimento: '' })),
    ['a data de vencimento']);
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltDiaVencimento: '29' })), ['o dia de vencimento das parcelas']);
  // O total tem de caber nas parcelas: 10 de R$ 0,01 passam de R$ 0,06.
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltValor: 0.06, eltParcelas: 10 })),
    ['um valor total que se divida em 10 parcelas maiores que zero']);
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltValor: 0.01, eltParcelas: 12 })),
    ['um valor total que se divida em 12 parcelas maiores que zero']);
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltValor: 0.10, eltParcelas: 10 })), []);
  // À vista, qualquer total positivo cabe.
  assert.deepEqual(lobby.faltasDoPagamentoEliteens(venda({ eltForma: 'pix', eltValor: 0.01 })), []);
});

test('o que o servidor assina sai do payload: o total e a forma de pagar, sem pessoa nem turma', () => {
  const payload = lobby.payloadDoEliteens(venda(), 'ELT-261209312345');
  const assinado = {
    fluxo: 'eliteens',
    categoria_id: 'produtos',
    produto_id: 'eliteens',
    negociado: false,
    valor_total: 6564,
    valor_mensal: null,
    entrada: 6564,
    cronograma: [],
    protocolo: 'ELT-261209312345',
    eliteens: { modalidade: 'parcelada', forma: 'boleto', qtd_parcelas: 12, valor_parcela: 547 },
    // Não assinado: para o servidor recusar a venda de teste (TSK-1846). Na PF, null.
    cnpj: null,
  };
  assert.deepEqual(lobby.valoresDoEliteens(payload, 'produtos', 'eliteens'), assinado);
  // A empresa contratando não muda o que é assinado (TSK-1848): o comprovante
  // não olha o contratante, e o backend aceita a PJ sem mudança. Só o `cnpj`,
  // que não é assinado, vem com os dígitos dela.
  assert.deepEqual(
    lobby.valoresDoEliteens(lobby.payloadDoEliteens(vendaPj(), 'ELT-261209312345'), 'produtos', 'eliteens'),
    { ...assinado, cnpj: '22122190000152' },
  );
});

test('o número do contrato é o protocolo ELT-AAMMDDPRRRRR, e fica o mesmo até a forma mudar', () => {
  const produto = { sigla: 'ELT' };
  const dia = new Date(2026, 11, 9, 15, 0, 0);
  const boleto = lobby.numeroDoContratoEliteens('', produto, 'boleto_parcelado', dia);
  assert.match(boleto, /^ELT-2612093\d{5}$/);
  assert.equal(lobby.numeroDoContratoEliteens(boleto, produto, 'boleto_parcelado', dia), boleto);
  // Boleto à vista e parcelado têm o mesmo dígito: o número fica.
  assert.equal(lobby.numeroDoContratoEliteens(boleto, produto, 'boleto', dia), boleto);
  assert.match(lobby.numeroDoContratoEliteens(boleto, produto, 'pix', dia), /^ELT-2612090\d{5}$/);
  assert.match(lobby.numeroDoContratoEliteens(boleto, produto, 'cartao', dia), /^ELT-2612091\d{5}$/);
  assert.match(lobby.numeroDoContratoEliteens(boleto, produto, 'boleto', new Date(2026, 11, 10, 9, 0, 0)), /^ELT-2612103\d{5}$/);
});

test('datas: só as que existem', () => {
  assert.equal(lobby.isDataISO('2027-02-29'), false);
  assert.equal(lobby.isDataISO('2028-02-29'), true);
  assert.equal(lobby.isDataISO(HOJE), true);
});

test('o webhook do Eliteens está ligado (TSK-1850), e o Finalizar ainda depende dele', () => {
  assert.match(html, /^const ELITEENS_SEND_WEBHOOK_URL = 'https:\/\/n8n\.sejaap\.com\.br\/webhook\/onboarding-cliente-eliteens';$/m);
  assert.ok(!/VAZIA de propósito/.test(html), 'o comentário de URL vazia saiu');
  assert.match(html, /const eliteensEnvioConfigurado = !!ELITEENS_SEND_WEBHOOK_URL;/);
  assert.match(html, /enabled = eltContratanteValid && eltParticipanteValid && eltTurmaValid && eltPagamentoValid && eliteensEnvioConfigurado && !sending;/);
  assert.match(html, /Envio do Eliteens ainda não configurado\./);
  // E o envio passa pelo comprovante, como os outros, com a reserva do link da
  // ficha entre o comprovante e o POST (TSK-1866).
  assert.match(html, /enviaEsta\(\{ url: ELITEENS_SEND_WEBHOOK_URL, payload, valores, geracao, antesDoPost: reservaAFicha \}, protocolo\)/);
});

test('a reserva do link da ficha vai antes do POST ao n8n, e o link vai no participante (TSK-1866)', () => {
  const finalizar = html.slice(html.indexOf('const finalizeEliteens = async () =>'), html.indexOf('const finalize = async () =>'));
  // Com o comprovante que vai ao n8n (o `enviaVenda` o pôs no payload) e o id do atendimento.
  assert.match(finalizar, /const reservaAFicha = async \(p\) => \{\n\s+const ficha = await reservaFichaEliteens\(protocolo, p\.comprovante, s\.eltAtendimento\);\n\s+p\.participante\.ficha_url = ficha\.ficha_url;\n\s+p\.participante\.ficha_expira_em = ficha\.ficha_expira_em;\n\s+\};/);
  assert.ok(finalizar.indexOf('const reservaAFicha') < finalizar.indexOf('await enviaEsta('));
  // No `enviaVenda`: depois do comprovante, antes do POST; se ele lançar, nada vai.
  const enviaVenda = html.slice(html.indexOf('async function enviaVenda('), html.indexOf('function criaEnviaEsta('));
  const comprovante = enviaVenda.indexOf('payload.comprovante = atestado.comprovante;');
  const gancho = enviaVenda.indexOf('await antesDoPost(payload);');
  const post = enviaVenda.indexOf('return postCadastro(url, payload, geracao, aoPartir);');
  assert.ok(comprovante > 0 && gancho > comprovante && post > gancho, 'a reserva vai entre o comprovante e o POST');
  assert.match(enviaVenda, /await antesDoPost\(payload\);\n\s+if \(geracao !== sessaoLobby\.geracao\) throw new SessaoTrocada\(\);/);
  // O número que já é de outra venda (409) troca o número, como o dia que vira,
  // sem erro na tela e sem nada ao n8n.
  assert.match(finalizar, /if \(e && e\.outraVenda\) \{\n\s+const novo = buildProtocol\(product, eltForma \? eltForma\.protocolo : s\.eltForma, new Date\(\)\);/);
  assert.match(finalizar, /sendState: 'idle', eltProtocolo: novo,/);
});

test('a etapa Participante e o Resumo são os do esboço (TSK-1866): o nome, o aviso da ficha e o uso de imagem', () => {
  const participante = html.slice(html.indexOf('const renderEliteensParticipante = () =>'), html.indexOf('// Etapa 4 — Turma'));
  assert.ok(participante.includes('<div className="sec-title" style={{ marginBottom: 16 }}>Participante</div>'));
  assert.ok(participante.includes('label="Nome completo do participante" required'));
  assert.ok(participante.includes('Como deve aparecer no contrato e no Eliteens.'));
  assert.ok(participante.includes("<strong style={{ color: 'var(--text)' }}>O resto a família preenche.</strong> Os dados do participante (nascimento, contato) e do responsável chegam ao contratante num link junto com o contrato. O link vale 30 dias, e a coordenação do Eliteens confere tudo antes da matrícula."));
  assert.ok(participante.includes('>Uso de imagem</div>'));
  assert.ok(participante.includes("'Autoriza o uso de imagem do participante no Instagram'"));
  assert.ok(participante.includes('Desmarcada, a autorização vai como "não".'));
  // Nada do que saiu: CPF, RG, nacionalidade, nascimento, contato, endereço, responsável.
  for (const saiu of ['elt-par-cpf', 'elt-par-rg', 'elt-par-nacionalidade', 'elt-par-nascimento', 'elt-par-email',
    'elt-par-telefone', 'elt-par-cep', 'elt-par-mesmo-endereco', 'elt-resp-', 'data-responsavel']) {
    assert.ok(!participante.includes(saiu), `${saiu} saiu da etapa`);
    assert.ok(!html.includes(saiu), `${saiu} saiu do index.html`);
  }
  const resumo = html.slice(html.indexOf('const renderEliteensResumo = () =>'), html.indexOf("{bloco('Turma', 3, ["));
  assert.ok(resumo.includes("{bloco('Participante', 2, ["));
  assert.ok(resumo.includes("['Nome', (s.eltParNome || '').trim() || '—', true, 'data-participante-resumo'],"));
  assert.ok(resumo.includes("['Demais dados', 'Pela ficha do Eliteens: o link vai ao contratante com o contrato, e vale 30 dias.', true, 'data-ficha-resumo'],"));
  assert.ok(resumo.includes("['Uso de imagem', s.eltInstagram ? 'Autorizado' : 'Não autorizado', true, 'data-instagram-resumo'],"));
  assert.ok(!resumo.includes('Responsável pelo jovem'));
});

test('o pré-cadastro vai ao backend só depois do sucesso da venda, sem segurar a tela', () => {
  const finalizar = html.slice(html.indexOf('const finalizeEliteens = async () =>'), html.indexOf('const finalize = async () =>'));
  const envio = finalizar.indexOf('await enviaEsta(');
  const naoSaiu = finalizar.indexOf('if (!enviada) return;');
  const preCadastro = finalizar.indexOf('enviaPreCadastroEliteens(preCadastro, payload.comprovante, geracao)');
  assert.ok(envio > 0 && naoSaiu > envio && preCadastro > naoSaiu, 'o pré-cadastro sai depois do sucesso no n8n');
  // Sem `await`: a tela de sucesso não espera o Eliteens; e o resultado só vale
  // para o mesmo atendimento.
  assert.ok(!/await enviaPreCadastroEliteens/.test(finalizar));
  assert.match(finalizar, /if \(desta === atendimento\.current\) patch\(\{ eltPreCadastro: situacao \}\)/);
  // O mesmo estado e o mesmo instante do payload do n8n.
  assert.match(finalizar, /const preCadastro = preCadastroDoEliteens\(s, protocolo, agora\);/);
  // A venda que o n8n bloqueou (`received: false`) não vira aluno no Eliteens.
  const bloqueio = finalizar.indexOf('const bloqueada = vendaBloqueadaNoN8n(enviada.resposta);');
  assert.ok(bloqueio > naoSaiu && bloqueio < preCadastro, 'confere o bloqueio antes de mandar');
  // A venda com CNPJ de teste (TSK-1846) não saiu: o pré-cadastro também não
  // sai, e vai para a tela de teste junto do payload.
  const deTeste = finalizar.indexOf('const deTeste = enviada.resposta instanceof VendaDeTeste;');
  assert.ok(deTeste > naoSaiu && deTeste < preCadastro, 'confere a venda de teste antes de mandar');
  assert.match(finalizar, /if \(deTeste\) \{\n\s+enviada\.resposta\.outros\.push\(\{[^}]*destino: ELITEENS_PRE_CADASTRO_ROTA,\n\s+payload: \{ comprovante: null, pre_cadastro: preCadastro \},/);
  assert.match(finalizar, /if \(!bloqueada && !deTeste\) \{\n\s+enviaPreCadastroEliteens\(/);
  assert.match(finalizar, /eltPreCadastro: deTeste \? null : bloqueada \? 'bloqueada' : 'enviando',/);
  // Só uma chamada no index.html: a do Finalizar do Eliteens.
  assert.equal(html.match(/enviaPreCadastroEliteens\(/g).length, 2, 'a definição e a chamada no Finalizar');
  // A venda nunca é reenviada por causa dele: o catch do Finalizar é o de antes.
  assert.ok(!/eltPreCadastro[^\n]*sendState: 'error'/.test(finalizar));
});

test('a tela de sucesso diz "Venda enviada!" e só mostra a linha do pré-cadastro quando ele não chegou', () => {
  assert.match(html, /isEliteens \? 'Venda enviada!' : 'Cadastro enviado!'/);
  assert.ok(html.includes("'O cadastro no Eliteens será reenviado.'"));
  assert.ok(html.includes("'O Eliteens recusou o cadastro: avise a coordenação.'"));
  assert.ok(html.includes("'O cadastro no Eliteens não foi registrado: avise a coordenação.'"));
  assert.ok(html.includes("'A venda ficou para conferência, e o cadastro no Eliteens não foi feito: avise a coordenação.'"));
  assert.ok(html.includes("isEliteens && ['pendente', 'recusado', 'nao_gravado', 'bloqueada'].includes(s.eltPreCadastro)"));
  // Sair com ele a caminho pede confirmação (a resposta se perderia).
  assert.ok(html.includes("if (s.screen === 'success' && s.eltPreCadastro === 'enviando'"));
  // Enquanto o pré-cadastro vai (`enviando`), o "Novo cadastro" espera, para o aviso não se perder.
  assert.ok(html.includes("isEliteens && s.eltPreCadastro === 'enviando'\n                ? <button className=\"btn-prim\" disabled data-pre-cadastro-enviando>"));
  // A venda em branco começa sem pré-cadastro (o `restart` também a usa).
  assert.equal(lobby.vendaEliteensEmBranco().eltPreCadastro, null);
  // A linha do link da ficha (TSK-1866), depois do número do contrato, menos na
  // venda que o n8n bloqueou (a reserva não vai ao Eliteens).
  const linha = html.indexOf('O link da ficha do participante vai ao contratante junto com o contrato.');
  assert.ok(linha > html.indexOf('<span data-protocolo'), 'a linha vem depois do número do contrato');
  assert.ok(html.includes("{isEliteens && s.eltPreCadastro !== 'bloqueada' && (\n              <p data-linha-ficha"));
});
