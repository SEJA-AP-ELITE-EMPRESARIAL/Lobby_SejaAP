// O Eliteens no `index.html` (TSK-1840), sem navegador.
//
//     node --test tests/front/eliteens.test.mjs
//
// Roda as funções DO PRÓPRIO index.html (o trecho de JS puro entre as máscaras e
// o componente "Logo": validadores, `buildProtocol` e o bloco do Eliteens) e
// confere o que a tela decide sozinha antes de o servidor conferir:
//
// - o payload do n8n, chave a chave: é o contrato passado pelo time do n8n
//   (`rg: null`, `endereco: null`, `mesmo_endereco_contratante: true`,
//   `produto: "ELITEENS"`, `id_venda` ELT-…), com CPF, telefone e CEP só com
//   dígitos e datas AAAA-MM-DD;
// - o pagamento: as quatro formas, a modalidade, as parcelas (1 a 12) e a
//   parcela (total ÷ parcelas no centavo, o `round2` do Casais);
// - o que falta em cada etapa (o "Continuar" com algo faltando não avança);
// - o que o servidor assina, e o número do contrato (ELT-AAMMDDPRRRRR);
// - o Finalizar travado: a URL do webhook está vazia nesta entrega.
//
// Pessoas, CPFs e e-mails são inventados (domínio exemplo.invalid).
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
  + ' nascimentoValido, idadeEm, faltasDoContratanteEliteens, faltasDoParticipanteEliteens, faltasDaTurmaEliteens,'
  + ' faltasDoPagamentoEliteens, numeroDoContratoEliteens, payloadDoEliteens, valoresDoEliteens, getCat, stepsDoFluxo,'
  + ' fluxoDaVenda, comPrimeiroVencimentoEliteens };',
)(
  async () => { throw new Error('o Eliteens não chama o backend daqui'); },
  () => false,
  parcelasMax,
);

const HOJE = '2026-12-09';
const RESPONSAVEL = { nome: 'Renata Fagundes Albuquerque', cpf: '706.931.988-69' };
const JOVEM = { nome: 'Caio Fagundes Albuquerque', cpf: '836.507.908-90' };

// Uma venda preenchida, como o estado `s` do App: o exemplo do "Como confirmo" 3
// (15 anos, sem RG, mesmo endereço, ELT-2027-01 em 01/02/2027, boleto 12× de
// R$ 6.564,00 com dia 10).
function venda(mudancas = {}) {
  return {
    ...lobby.vendaEliteensEmBranco(),
    eltNome: RESPONSAVEL.nome, eltEstadoCivil: 'casado(a)', eltProfissao: 'Engenheira civil',
    eltRg: '12.345.678-9', eltCpf: RESPONSAVEL.cpf, eltEmail: 'renata.albuquerque@exemplo.invalid',
    eltTelefone: '(48) 99876-1234',
    cep: '88010-400', endereco: 'Rua das Acácias', numero: '210', complemento: 'Apto 31',
    bairro: 'Centro', cidade: 'Florianópolis', estado: 'SC',
    eltParNome: JOVEM.nome, eltParNascimento: '2011-03-15', eltParCpf: JOVEM.cpf,
    eltParEmail: 'caio.albuquerque@exemplo.invalid', eltParTelefone: '(48) 98765-4321',
    eltTurmaCodigo: 'ELT-2027-01', eltTurmaInicio: '2027-02-01',
    eltValor: 6564, eltForma: 'boleto_parcelado', eltParcelas: 12, eltDiaVencimento: '10',
    eltPrimeiroVencimento: '2027-02-10',
    ...mudancas,
  };
}

test('a venda em branco: nacionalidades "brasileira", mesmo endereço marcado e Instagram não', () => {
  const d = lobby.vendaEliteensEmBranco();
  assert.equal(d.eltNacionalidade, 'brasileira');
  assert.equal(d.eltParNacionalidade, 'brasileira');
  assert.equal(d.eltParMesmoEndereco, true);
  assert.equal(d.eltInstagram, false);
  assert.ok(Number.isNaN(d.eltValor), 'o valor total abre em branco: é do consultor');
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

test('o payload do n8n é o contrato, chave a chave (o exemplo do time do n8n)', () => {
  const payload = lobby.payloadDoEliteens(venda(), 'ELT-261209312345');
  assert.deepEqual(payload, {
    id_venda: 'ELT-261209312345',
    numero_contrato: 'ELT-261209312345',
    produto: 'ELITEENS',
    contratante: {
      nome: RESPONSAVEL.nome,
      nacionalidade: 'brasileira',
      estado_civil: 'casado(a)',
      profissao: 'Engenheira civil',
      rg: '12.345.678-9',
      cpf: '70693198869',
      email: 'renata.albuquerque@exemplo.invalid',
      telefone: '48998761234',
      endereco: {
        logradouro: 'Rua das Acácias', numero: '210', complemento: 'Apto 31',
        bairro: 'Centro', cidade: 'Florianópolis', uf: 'SC', cep: '88010400',
      },
    },
    participante: {
      nome: JOVEM.nome,
      nacionalidade: 'brasileira',
      data_nascimento: '2011-03-15',
      rg: null,
      cpf: '83650790890',
      email: 'caio.albuquerque@exemplo.invalid',
      telefone: '48987654321',
      mesmo_endereco_contratante: true,
      endereco: null,
    },
    turma: { codigo: 'ELT-2027-01', data_inicio: '2027-02-01' },
    pagamento: {
      modalidade: 'parcelada', forma: 'boleto', dia_vencimento: 10, primeiro_vencimento: '2027-02-10',
      valor_total: 6564, qtd_parcelas: 12, valor_parcela: 547,
    },
    autorizacao_instagram: false,
  });
  // As chaves do contrato, na ordem dele; a mais, só o `numero_contrato` de todo
  // envio do Lobby (o comprovante e o `enviado_por` entram no envio).
  assert.deepEqual(Object.keys(payload), [
    'id_venda', 'numero_contrato', 'produto', 'contratante', 'participante', 'turma', 'pagamento', 'autorizacao_instagram',
  ]);
  assert.deepEqual(Object.keys(payload.contratante),
    ['nome', 'nacionalidade', 'estado_civil', 'profissao', 'rg', 'cpf', 'email', 'telefone', 'endereco']);
  assert.deepEqual(Object.keys(payload.contratante.endereco),
    ['logradouro', 'numero', 'complemento', 'bairro', 'cidade', 'uf', 'cep']);
  assert.deepEqual(Object.keys(payload.participante),
    ['nome', 'nacionalidade', 'data_nascimento', 'rg', 'cpf', 'email', 'telefone', 'mesmo_endereco_contratante', 'endereco']);
  assert.deepEqual(Object.keys(payload.turma), ['codigo', 'data_inicio']);
  assert.deepEqual(Object.keys(payload.pagamento),
    ['modalidade', 'forma', 'dia_vencimento', 'primeiro_vencimento', 'valor_total', 'qtd_parcelas', 'valor_parcela']);
  // Sai em JSON como o exemplo: números para valores e dia, null para o que falta.
  const json = JSON.parse(JSON.stringify(payload));
  assert.equal(json.participante.rg, null);
  assert.equal(json.participante.endereco, null);
});

test('participante com RG e endereço próprio: o RG vai, e o endereço completo no formato do contratante', () => {
  const payload = lobby.payloadDoEliteens(venda({
    eltParRg: ' 9.876.543 ', eltParMesmoEndereco: false,
    eltParCep: '01310-100', eltParLogradouro: 'Avenida Paulista', eltParNumero: '1000', eltParComplemento: '',
    eltParBairro: 'Bela Vista', eltParCidade: 'São Paulo', eltParUf: 'sp',
    eltInstagram: true,
  }), 'ELT-261209312345');
  assert.equal(payload.participante.rg, '9.876.543');
  assert.equal(payload.participante.mesmo_endereco_contratante, false);
  assert.deepEqual(payload.participante.endereco, {
    logradouro: 'Avenida Paulista', numero: '1000', complemento: '',
    bairro: 'Bela Vista', cidade: 'São Paulo', uf: 'SP', cep: '01310100',
  });
  assert.equal(payload.autorizacao_instagram, true);
  // O endereço do participante marcado de novo como o mesmo: volta a null, e o
  // que tinha sido digitado não vai.
  assert.equal(lobby.payloadDoEliteens(venda({ eltParMesmoEndereco: true, eltParCep: '01310-100' }), 'x').participante.endereco, null);
  // RG em branco (ou só espaços) é null.
  assert.equal(lobby.payloadDoEliteens(venda({ eltParRg: '   ' }), 'x').participante.rg, null);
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

test('contratante: diz o que falta, e nada quando está completo', () => {
  assert.deepEqual(lobby.faltasDoContratanteEliteens(venda()), []);
  const vazio = { ...lobby.vendaEliteensEmBranco(), cep: '', endereco: '', numero: '', bairro: '', cidade: '', estado: '' };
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

test('participante: o que falta, o CPF que não pode ser o do contratante e o endereço só quando não é o mesmo', () => {
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda(), HOJE), []);
  const vazio = { ...venda(), eltParNome: '', eltParNascimento: '', eltParCpf: '', eltParEmail: '', eltParTelefone: '' };
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(vazio, HOJE), [
    'o nome completo do participante', 'a data de nascimento do participante', 'o CPF do participante',
    'o e-mail do participante', 'o telefone do participante',
  ]);
  // O RG é opcional.
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParRg: '' }), HOJE), []);
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParCpf: '706.931.988-69' }), HOJE),
    ['um CPF do participante diferente do CPF do contratante']);
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParNascimento: '2026-12-10' }), HOJE),
    ['uma data de nascimento válida (não pode ser depois de hoje)']);
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParNascimento: '2011-02-30' }), HOJE),
    ['uma data de nascimento válida (não pode ser depois de hoje)']);
  // Desmarcar "mesmo endereço" pede o endereço dele.
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltParMesmoEndereco: false }), HOJE), [
    'o CEP do participante', 'o endereço (logradouro) do participante', 'o número do endereço do participante',
    'o bairro do participante', 'a cidade do participante', 'o estado (UF) do participante',
  ]);
});

test('turma: o código e a data de início, digitados', () => {
  assert.deepEqual(lobby.faltasDaTurmaEliteens(venda()), []);
  assert.deepEqual(lobby.faltasDaTurmaEliteens(venda({ eltTurmaCodigo: ' ', eltTurmaInicio: '' })),
    ['o código da turma', 'a data de início da turma']);
  assert.equal(lobby.payloadDoEliteens(venda({ eltTurmaCodigo: ' elt-2027-01 ' }), 'x').turma.codigo, 'ELT-2027-01');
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
  assert.deepEqual(lobby.valoresDoEliteens(payload, 'produtos', 'eliteens'), {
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
  });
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

test('idade e datas: o Resumo mostra a idade do participante', () => {
  assert.equal(lobby.idadeEm('2011-03-15', HOJE), 15);
  assert.equal(lobby.idadeEm('2011-12-10', HOJE), 14);
  assert.equal(lobby.idadeEm('2011-12-09', HOJE), 15);
  assert.equal(lobby.isDataISO('2027-02-29'), false);
  assert.equal(lobby.isDataISO('2028-02-29'), true);
  assert.equal(lobby.nascimentoValido('1899-12-31', HOJE), false);
});

test('o webhook do Eliteens está vazio nesta entrega, e o Finalizar depende dele', () => {
  assert.match(html, /^const ELITEENS_SEND_WEBHOOK_URL = '';$/m);
  assert.match(html, /const eliteensEnvioConfigurado = !!ELITEENS_SEND_WEBHOOK_URL;/);
  assert.match(html, /enabled = eltContratanteValid && eltParticipanteValid && eltTurmaValid && eltPagamentoValid && eliteensEnvioConfigurado && !sending;/);
  assert.match(html, /Envio do Eliteens ainda não configurado\./);
  // E o envio passa pelo comprovante, como os outros.
  assert.match(html, /enviaEsta\(\{ url: ELITEENS_SEND_WEBHOOK_URL, payload, valores, geracao \}, protocolo\)/);
});
