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
//   `produto: "ELITEENS"`, `id_venda` ELT-…), com CPF, CNPJ, telefone e CEP só
//   com dígitos e datas AAAA-MM-DD; desde a TSK-1848, o contratante pessoa
//   física ou empresa (`tipo_pessoa`, `cnpj`, `participante.responsavel`) e o
//   código da turma automático (ELT-AAAA-MM, o mês da venda em Brasília);
// - o pré-cadastro do aluno no Eliteens (`preCadastroDoEliteens`, TSK-1848):
//   origem, modalidade e o responsável, sem CPF nem endereço do jovem. Desde a
//   TSK-1850 ele vai ao backend do Lobby depois da venda (o envio em si é do
//   `tests/front/sessao.test.mjs`);
// - o pagamento: as quatro formas, a modalidade, as parcelas (1 a 12) e a
//   parcela (total ÷ parcelas no centavo, o `round2` do Casais);
// - o que falta em cada etapa (o "Continuar" com algo faltando não avança);
// - o que o servidor assina, e o número do contrato (ELT-AAMMDDPRRRRR);
// - o webhook ligado (TSK-1850), o pré-cadastro chamado só depois do sucesso, e
//   a tela de sucesso com "Venda enviada!" e a linha discreta do pré-cadastro.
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
  + ' nascimentoValido, idadeEm, faltasDoContratanteEliteens, faltasDoParticipanteEliteens, faltasDaTurmaEliteens,'
  + ' faltasDoPagamentoEliteens, numeroDoContratoEliteens, payloadDoEliteens, valoresDoEliteens, getCat, stepsDoFluxo,'
  + ' fluxoDaVenda, comPrimeiroVencimentoEliteens, codigoDaTurmaEliteens, preCadastroDoEliteens,'
  + ' faltasDoResponsavelEliteens, isCelularEliteens, ORIGENS_ELITEENS, MODALIDADES_ELITEENS, comTipoPessoaEliteens };',
)(
  async () => { throw new Error('o Eliteens não chama o backend daqui'); },
  () => false,
  parcelasMax,
);

const HOJE = '2026-12-09';
// O instante da venda dos testes: 10/12/2026, meio-dia em Brasília (TSK-1848).
const VENDA_EM = new Date('2026-12-10T12:00:00-03:00');
const RESPONSAVEL = { nome: 'Renata Fagundes Albuquerque', cpf: '706.931.988-69' };
const JOVEM = { nome: 'Caio Fagundes Albuquerque', cpf: '836.507.908-90' };
// A empresa contratante e o responsável pelo jovem, na PJ (TSK-1848).
const EMPRESA = { razao: 'Quintal Azul Comércio de Plantas Ltda', cnpj: '22.122.190/0001-52' };
const RESPONSAVEL_NA_PJ = { nome: 'Marcos Fagundes Albuquerque', whatsapp: '(48) 99123-4567', email: 'marcos.albuquerque@exemplo.invalid' };

// Uma venda preenchida, como o estado `s` do App: o exemplo do "Como confirmo" 3
// da TSK-1840 (15 anos, sem RG, mesmo endereço, início em 01/02/2027, boleto 12×
// de R$ 6.564,00 com dia 10), com o contratante pessoa física, origem Elite Pro
// e modalidade completa.
function venda(mudancas = {}) {
  return {
    ...lobby.vendaEliteensEmBranco(),
    eltTipoPessoa: 'PF',
    eltNome: RESPONSAVEL.nome, eltEstadoCivil: 'casado(a)', eltProfissao: 'Engenheira civil',
    eltRg: '12.345.678-9', eltCpf: RESPONSAVEL.cpf, eltEmail: 'renata.albuquerque@exemplo.invalid',
    eltTelefone: '(48) 99876-1234',
    cep: '88010-400', endereco: 'Rua das Acácias', numero: '210', complemento: 'Apto 31',
    bairro: 'Centro', cidade: 'Florianópolis', estado: 'SC',
    eltParNome: JOVEM.nome, eltParNascimento: '2011-03-15', eltParCpf: JOVEM.cpf,
    eltParEmail: 'caio.albuquerque@exemplo.invalid', eltParTelefone: '(48) 98765-4321',
    eltTurmaInicio: '2027-02-01', eltOrigem: 'pro', eltModalidade: 'completa',
    eltValor: 6564, eltForma: 'boleto_parcelado', eltParcelas: 12, eltDiaVencimento: '10',
    eltPrimeiroVencimento: '2027-02-10',
    ...mudancas,
  };
}
// A mesma venda com a empresa contratando: CNPJ e razão social (os campos do
// Elite e do Casais), o e-mail e o telefone da empresa e o responsável pelo
// jovem. O que só a pessoa física tem continua no estado (a venda era PF antes)
// e não pode ir a lugar nenhum.
function vendaPj(mudancas = {}) {
  return venda({
    eltTipoPessoa: 'PJ',
    // `cnpjStatus` é do App (a consulta do "Validar CNPJ"): 'done', consultado.
    cnpj: EMPRESA.cnpj, cnpjStatus: 'done', razaoSocial: EMPRESA.razao,
    eltEmail: 'financeiro@quintalazul.exemplo.invalid', eltTelefone: '(48) 3222-1100',
    eltRespNome: RESPONSAVEL_NA_PJ.nome, eltRespWhatsapp: RESPONSAVEL_NA_PJ.whatsapp, eltRespEmail: RESPONSAVEL_NA_PJ.email,
    ...mudancas,
  });
}

test('a venda em branco: empresa, nacionalidades "brasileira", mesmo endereço marcado e Instagram não', () => {
  const d = lobby.vendaEliteensEmBranco();
  // Abre na empresa, o padrão do Casais (TSK-1848).
  assert.equal(d.eltTipoPessoa, 'PJ');
  assert.equal(d.eltNacionalidade, 'brasileira');
  assert.equal(d.eltParNacionalidade, 'brasileira');
  assert.equal(d.eltParMesmoEndereco, true);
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
      responsavel: null,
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
  assert.deepEqual(Object.keys(payload.participante),
    ['nome', 'nacionalidade', 'data_nascimento', 'rg', 'cpf', 'email', 'telefone', 'mesmo_endereco_contratante', 'endereco', 'responsavel']);
  assert.deepEqual(Object.keys(payload.turma), ['codigo', 'data_inicio']);
  assert.deepEqual(Object.keys(payload.pagamento),
    ['modalidade', 'forma', 'dia_vencimento', 'primeiro_vencimento', 'valor_total', 'qtd_parcelas', 'valor_parcela']);
  // Sai em JSON como o exemplo: números para valores e dia, null para o que falta.
  const json = JSON.parse(JSON.stringify(payload));
  assert.equal(json.participante.rg, null);
  assert.equal(json.participante.endereco, null);
  assert.equal(json.participante.responsavel, null);
  assert.equal(json.contratante.cnpj, null);
  assert.ok(!/origem|modalidade_do|"pro"|completa/.test(JSON.stringify(payload)), 'origem e modalidade do aluno não vão ao n8n');
});

test('o payload com a empresa contratando: razão social, CNPJ, o que é da PF em null e o responsável', () => {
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
  assert.deepEqual(payload.participante.responsavel, {
    nome: RESPONSAVEL_NA_PJ.nome, telefone: '48991234567', email: RESPONSAVEL_NA_PJ.email,
  });
  assert.deepEqual(Object.keys(payload.participante.responsavel), ['nome', 'telefone', 'email']);
  // As mesmas chaves, na mesma ordem, da PF: nenhuma muda de nome nem sai.
  const pf = lobby.payloadDoEliteens(venda(), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(Object.keys(payload), Object.keys(pf));
  assert.deepEqual(Object.keys(payload.contratante), Object.keys(pf.contratante));
  assert.deepEqual(Object.keys(payload.participante), Object.keys(pf.participante));
  // O resto é o da PF: o jovem, a turma (o mês da venda) e o pagamento.
  assert.deepEqual(payload.turma, { codigo: 'ELT-2026-12', data_inicio: '2027-02-01' });
  assert.deepEqual({ ...payload.participante, responsavel: null }, pf.participante);
  assert.deepEqual(payload.pagamento, pf.pagamento);
  assert.equal(payload.autorizacao_instagram, pf.autorizacao_instagram);
  // O responsável com o que foi digitado com espaços e máscara: limpo.
  const sujo = lobby.payloadDoEliteens(vendaPj({ eltRespNome: '  Marcos Albuquerque ', eltRespEmail: ' m@exemplo.invalid ' }), 'x', VENDA_EM);
  assert.deepEqual([sujo.participante.responsavel.nome, sujo.participante.responsavel.email], ['Marcos Albuquerque', 'm@exemplo.invalid']);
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
  // Na PF, o responsável é o contratante: os campos dele nem contam.
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(venda({ eltRespNome: '', eltRespWhatsapp: '', eltRespEmail: '' }), HOJE), []);
});

test('participante com a empresa contratando: pede o responsável (nome, WhatsApp celular e e-mail)', () => {
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(vendaPj(), HOJE), []);
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(vendaPj({ eltRespNome: '', eltRespWhatsapp: '', eltRespEmail: '' }), HOJE), [
    'o nome completo do responsável', 'o WhatsApp do responsável', 'o e-mail do responsável',
  ]);
  // O WhatsApp é um celular com DDD: o fixo e o sem DDD não servem.
  assert.deepEqual(lobby.faltasDoResponsavelEliteens(vendaPj({ eltRespWhatsapp: '(48) 3222-1100', eltRespEmail: 'marcos@' })), [
    'um WhatsApp válido do responsável (celular com DDD)', 'um e-mail válido do responsável',
  ]);
  assert.deepEqual(lobby.faltasDoResponsavelEliteens(vendaPj({ eltRespWhatsapp: '99123-4567' })),
    ['um WhatsApp válido do responsável (celular com DDD)']);
  assert.equal(lobby.isCelularEliteens('(48) 99123-4567'), true);
  assert.equal(lobby.isCelularEliteens('(08) 99123-4567'), false);
  assert.equal(lobby.isCelularEliteens('(48) 89123-4567'), false);
  // Na PJ não há CPF do contratante: o CPF que sobrou de quando a venda era PF
  // não impede o do jovem.
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(vendaPj({ eltParCpf: RESPONSAVEL.cpf }), HOJE), []);
  // Na ordem da tela: o jovem, o responsável e, por último, o endereço do jovem.
  assert.deepEqual(lobby.faltasDoParticipanteEliteens(vendaPj({ eltParNome: '', eltRespEmail: '', eltParMesmoEndereco: false, eltParCep: '' }), HOJE), [
    'o nome completo do participante', 'o e-mail do responsável', 'o CEP do participante',
    'o endereço (logradouro) do participante', 'o número do endereço do participante', 'o bairro do participante',
    'a cidade do participante', 'o estado (UF) do participante',
  ]);
});

test('PF com o que sobrou de quando a venda era PJ: nada da empresa nem do responsável vai a lugar nenhum', () => {
  const sobra = {
    cnpj: EMPRESA.cnpj, razaoSocial: EMPRESA.razao,
    eltRespNome: RESPONSAVEL_NA_PJ.nome, eltRespWhatsapp: RESPONSAVEL_NA_PJ.whatsapp, eltRespEmail: RESPONSAVEL_NA_PJ.email,
  };
  const limpa = lobby.payloadDoEliteens(venda(), 'x', VENDA_EM);
  const comSobra = lobby.payloadDoEliteens(venda(sobra), 'x', VENDA_EM);
  assert.deepEqual(comSobra, limpa);
  assert.equal(comSobra.contratante.cnpj, null);
  assert.equal(comSobra.contratante.nome, RESPONSAVEL.nome);
  assert.equal(comSobra.participante.responsavel, null);
  const pre = lobby.preCadastroDoEliteens(venda(sobra), 'x', VENDA_EM);
  assert.equal(pre.empresa, null);
  assert.deepEqual(pre.responsavel, { nome: RESPONSAVEL.nome, whatsapp: '48998761234', email: 'renata.albuquerque@exemplo.invalid' });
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

test('o pré-cadastro do Eliteens: o jovem, o responsável, a empresa, origem, modalidade, turma e venda', () => {
  // PF: o responsável é o contratante; sem empresa.
  const pf = lobby.preCadastroDoEliteens(venda({ eltOrigem: 'externo', eltModalidade: 'online' }), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(pf, {
    nome: JOVEM.nome,
    nascimento: '2011-03-15',
    email: 'caio.albuquerque@exemplo.invalid',
    responsavel: { nome: RESPONSAVEL.nome, whatsapp: '48998761234', email: 'renata.albuquerque@exemplo.invalid' },
    empresa: null,
    origem: 'externo',
    modalidade: 'online',
    inicio: '2027-02-01',
    turma: 'ELT-2026-12',
    numero_venda: 'ELT-261210312345',
  });
  // PJ: o responsável informado na etapa Participante, e a empresa.
  const pj = lobby.preCadastroDoEliteens(vendaPj({ eltModalidade: 'presencial' }), 'ELT-261210312345', VENDA_EM);
  assert.deepEqual(pj.responsavel, { nome: RESPONSAVEL_NA_PJ.nome, whatsapp: '48991234567', email: RESPONSAVEL_NA_PJ.email });
  assert.deepEqual(pj.empresa, { cnpj: '22122190000152', nome: EMPRESA.razao });
  assert.deepEqual([pj.origem, pj.modalidade, pj.inicio, pj.turma, pj.numero_venda],
    ['pro', 'presencial', '2027-02-01', 'ELT-2026-12', 'ELT-261210312345']);
  // Nem o CPF nem o endereço do jovem (nem os do contratante) vão.
  for (const pre of [pf, pj, lobby.preCadastroDoEliteens(vendaPj({ eltParMesmoEndereco: false, eltParCep: '01310-100' }), 'x', VENDA_EM)]) {
    assert.deepEqual(Object.keys(pre),
      ['nome', 'nascimento', 'email', 'responsavel', 'empresa', 'origem', 'modalidade', 'inicio', 'turma', 'numero_venda']);
    const json = JSON.stringify(pre);
    assert.ok(!json.includes('83650790890') && !json.includes('836.507.908-90'), 'o CPF do jovem não vai');
    assert.ok(!json.includes('70693198869') && !json.includes('706.931.988-69'), 'o CPF do contratante não vai');
    assert.ok(!/cpf|endereco|cep|logradouro|Acácias|01310/i.test(json), 'nenhum endereço vai');
  }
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

test('idade e datas: o Resumo mostra a idade do participante', () => {
  assert.equal(lobby.idadeEm('2011-03-15', HOJE), 15);
  assert.equal(lobby.idadeEm('2011-12-10', HOJE), 14);
  assert.equal(lobby.idadeEm('2011-12-09', HOJE), 15);
  assert.equal(lobby.isDataISO('2027-02-29'), false);
  assert.equal(lobby.isDataISO('2028-02-29'), true);
  assert.equal(lobby.nascimentoValido('1899-12-31', HOJE), false);
});

test('o webhook do Eliteens está ligado (TSK-1850), e o Finalizar ainda depende dele', () => {
  assert.match(html, /^const ELITEENS_SEND_WEBHOOK_URL = 'https:\/\/n8n\.sejaap\.com\.br\/webhook\/onboarding-cliente-eliteens';$/m);
  assert.ok(!/VAZIA de propósito/.test(html), 'o comentário de URL vazia saiu');
  assert.match(html, /const eliteensEnvioConfigurado = !!ELITEENS_SEND_WEBHOOK_URL;/);
  assert.match(html, /enabled = eltContratanteValid && eltParticipanteValid && eltTurmaValid && eltPagamentoValid && eliteensEnvioConfigurado && !sending;/);
  assert.match(html, /Envio do Eliteens ainda não configurado\./);
  // E o envio passa pelo comprovante, como os outros.
  assert.match(html, /enviaEsta\(\{ url: ELITEENS_SEND_WEBHOOK_URL, payload, valores, geracao \}, protocolo\)/);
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
});
