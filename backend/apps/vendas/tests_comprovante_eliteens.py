"""
O comprovante do Eliteens (TSK-1840), pelo lado de quem burlaria.

O valor total é LIVRE (o consultor digita, sem tabela e sem gerente), então o que
o servidor confere é que o pagamento fecha: o total positivo; à vista numa
parcela e parcelado de 2 a 12; o Pix só à vista; e a parcela igual ao total
dividido. O Conecta nunca é perguntado. E o que é assinado — o total, a
modalidade, a forma, as parcelas e o valor de cada uma — não muda entre a
emissão e a validação do n8n (`/api/venda/validar`): mudou, é adulteração.
"""
from unittest.mock import patch

from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.catalogo.models import Produto
from apps.catalogo.tests_escrita import cria_pessoa
from apps.contas.models import Papel
from apps.contas.para_testes import emite_comprovante
from apps.eliteens.regras import valor_da_parcela

from .models import ComprovanteVenda
from .tests_comprovante import N8N, venda_de_tabela

# O exemplo do contrato com o n8n: boleto em 12× de R$ 6.564,00, R$ 547,00 cada.
TOTAL = 6564


def venda_eliteens(modalidade="parcelada", forma="boleto", parcelas=12, valor_parcela=547,
                   total=TOTAL, **mudancas):
    dados = {
        "fluxo": "eliteens",
        "categoria_id": "produtos",
        "produto_id": "eliteens",
        "negociado": False,
        "valor_total": total,
        "valor_mensal": None,
        "entrada": total,
        "cronograma": [],
        "protocolo": "ELT-261209312345",
        "eliteens": {
            "modalidade": modalidade,
            "forma": forma,
            "qtd_parcelas": parcelas,
            "valor_parcela": valor_parcela,
        },
    }
    dados.update(mudancas)
    return dados


def a_vista(forma="pix", total=TOTAL, **mudancas):
    return venda_eliteens(modalidade="a_vista", forma=forma, parcelas=1, valor_parcela=total,
                          total=total, **mudancas)


class Base(TestCase):
    def setUp(self):
        # O Eliteens não tem a regra do Elite Empresarial: o Conecta não é
        # perguntado nunca. Qualquer pergunta quebra o teste.
        mock = patch("apps.casais.servicos.conecta.cliente_ativo",
                     side_effect=AssertionError("o Eliteens não pergunta ao Conecta"))
        self.conecta = mock.start()
        self.addCleanup(mock.stop)

    def assertAssina(self, dados):
        resposta = emite_comprovante(dados)
        self.assertEqual(resposta.status_code, 200, resposta.json())
        return resposta.json()["comprovante"]

    def assertRecusa(self, dados, trecho, autorizador=None):
        resposta = emite_comprovante(dados, autorizador=autorizador)
        self.assertEqual(resposta.status_code, 422, resposta.json())
        self.assertIn(trecho, resposta.json()["erro"])
        self.assertFalse(ComprovanteVenda.objects.exists())


class ProdutoTest(TestCase):
    def test_o_produto_existe_pela_migration(self):
        produto = Produto.objects.get(categoria__slug="produtos", slug="eliteens")
        self.assertEqual((produto.sigla, produto.fluxo, produto.valor), ("ELT", "eliteens", None))


class ParcelaTest(TestCase):
    """A regra da parcela: total ÷ parcelas, no centavo, metade para cima."""

    def test_o_exemplo_do_contrato(self):
        from decimal import Decimal
        self.assertEqual(valor_da_parcela(Decimal("6564.00"), 12), Decimal("547.00"))

    def test_divisao_que_nao_e_exata(self):
        from decimal import Decimal
        self.assertEqual(valor_da_parcela(Decimal("1000.00"), 3), Decimal("333.33"))
        self.assertEqual(valor_da_parcela(Decimal("100.01"), 2), Decimal("50.01"))
        self.assertEqual(valor_da_parcela(Decimal("2000.00"), 3), Decimal("666.67"))


class EmissaoTest(Base):
    def test_as_quatro_formas_do_casais_passam(self):
        """Pix à vista, boleto à vista, boleto parcelado e cartão em até 12×."""
        for dados in (
            a_vista(forma="pix"),
            a_vista(forma="boleto", protocolo="ELT-261209312346"),
            venda_eliteens(forma="boleto", parcelas=12, valor_parcela=547, protocolo="ELT-261209312347"),
            venda_eliteens(forma="boleto", parcelas=2, valor_parcela=3282, protocolo="ELT-261209312348"),
            venda_eliteens(forma="cartao", parcelas=12, valor_parcela=547, protocolo="ELT-261209112349"),
            a_vista(forma="cartao", protocolo="ELT-261209112350"),
        ):
            with self.subTest(pagamento=dados["eliteens"]):
                self.assertAssina(dados)

    def test_valor_livre_qualquer_positivo_passa(self):
        for total in (1, 0.01, 6564, 12345.67, 999999.99):
            with self.subTest(total=total):
                ComprovanteVenda.objects.all().delete()
                self.assertAssina(a_vista(total=total))

    def test_o_que_e_assinado(self):
        self.assertAssina(venda_eliteens())
        comprovante = ComprovanteVenda.objects.get()
        self.assertEqual(comprovante.fluxo, "eliteens")
        self.assertFalse(comprovante.negociado)
        self.assertEqual(comprovante.valores["valor_total"], "6564.00")
        self.assertEqual(comprovante.valores["entrada"], "6564.00")
        self.assertEqual(comprovante.valores["cronograma"], [])
        self.assertEqual(comprovante.valores["eliteens"], {
            "modalidade": "parcelada", "forma": "boleto", "qtd_parcelas": 12, "valor_parcela": "547.00",
        })
        # Nenhum dado de pessoa nem a turma: o comprovante guarda só o que é dinheiro.
        self.assertNotIn("casais", comprovante.valores)
        self.assertNotIn("itens", comprovante.valores)

    def test_parcela_que_nao_e_exata_passa_no_centavo_e_com_um_de_folga(self):
        # 1.000 ÷ 3 = 333,33 (a tela arredonda no centavo, como o Casais).
        self.assertAssina(venda_eliteens(total=1000, parcelas=3, valor_parcela=333.33))
        # 4,35 ÷ 2: a tela, em ponto flutuante, dá 2,17; aqui, 2,18. Um
        # centavo de folga, como em todo o comprovante.
        ComprovanteVenda.objects.all().delete()
        self.assertAssina(venda_eliteens(total=4.35, parcelas=2, valor_parcela=2.17))

    def test_cada_parcela_maior_que_zero_e_a_ultima_tambem(self):
        # 10 de R$ 0,01 passam de R$ 0,06; a folga não deixa passar parcela
        # zerada nem negativa de um total ínfimo.
        for total, parcelas, parcela in ((0.06, 10, 0.01), (0.01, 12, 0), (0.01, 12, -0.01)):
            with self.subTest(total=total, parcelas=parcelas, parcela=parcela):
                self.assertRecusa(
                    venda_eliteens(total=total, parcelas=parcelas, valor_parcela=parcela),
                    f"não se divide em {parcelas} parcelas maiores que zero",
                )
        # R$ 0,10 em 10× cabe: 10 de R$ 0,01.
        self.assertAssina(venda_eliteens(total=0.10, parcelas=10, valor_parcela=0.01))

    def test_a_vista_a_parcela_e_o_total_sem_folga(self):
        # Sem divisão não há ponto flutuante a absorver: o contrato diz
        # `valor_parcela` = total, e um centavo a menos é recusado.
        for forma in ("pix", "boleto", "cartao"):
            with self.subTest(forma=forma):
                self.assertRecusa(
                    venda_eliteens(modalidade="a_vista", forma=forma, parcelas=1, valor_parcela=6563.99),
                    "À vista, a parcela é o próprio valor total (R$ 6564,00).",
                )

    def test_valor_zero_ou_negativo_e_recusado(self):
        for total in (0, -10):
            with self.subTest(total=total):
                self.assertRecusa(a_vista(total=total), "maior que zero")

    def test_valor_que_nao_e_numero_e_recusado(self):
        for total in ("abc", "NaN", "Infinity", True, [1]):
            with self.subTest(total=total):
                resposta = emite_comprovante(a_vista(total=total))
                self.assertEqual(resposta.status_code, 422, resposta.json())
        self.assertFalse(ComprovanteVenda.objects.exists())

    def test_fracao_de_centavo_e_recusada(self):
        self.assertRecusa(a_vista(total=6564.005), "fração de centavo")
        self.assertRecusa(venda_eliteens(valor_parcela=547.001), "fração de centavo")

    def test_parcelas_de_1_a_12(self):
        for parcelas in (0, 13, 24, -1):
            with self.subTest(parcelas=parcelas):
                self.assertRecusa(venda_eliteens(parcelas=parcelas, valor_parcela=547), "de 1 a 12 vezes")
        for parcelas in (2.5, "doze", True):
            with self.subTest(parcelas=parcelas):
                self.assertRecusa(venda_eliteens(parcelas=parcelas), "Valor inválido em parcelas")

    def test_forma_coerente_com_a_modalidade(self):
        self.assertRecusa(venda_eliteens(modalidade="a_vista", parcelas=12), "à vista é uma parcela só")
        self.assertRecusa(venda_eliteens(modalidade="parcelada", parcelas=1, valor_parcela=TOTAL),
                          "parcelado é de 2 a 12")
        self.assertRecusa(venda_eliteens(forma="pix", parcelas=12), "Pix do Eliteens é só à vista")
        self.assertRecusa(venda_eliteens(modalidade="entrada_mais_parcelas"), "Modalidade")
        self.assertRecusa(venda_eliteens(forma="cheque"), "Forma de pagamento")
        self.assertRecusa(venda_eliteens(forma="cartao_credito"), "Forma de pagamento")

    def test_parcela_tem_de_ser_o_total_dividido(self):
        self.assertRecusa(venda_eliteens(valor_parcela=500), "não confere com o total dividido")
        self.assertRecusa(venda_eliteens(valor_parcela=547.02), "R$ 547,00")
        self.assertRecusa(a_vista(forma="boleto") | {"eliteens": {
            "modalidade": "a_vista", "forma": "boleto", "qtd_parcelas": 1, "valor_parcela": 6000,
        }}, "À vista, a parcela é o próprio valor total")

    def test_sem_negociacao_nem_com_gerente(self):
        gerente = cria_pessoa("gerente@exemplo.invalid", Papel.GERENTE)
        self.assertRecusa(venda_eliteens(negociado=True), "não tem negociação", autorizador=gerente)

    def test_o_total_na_entrada_sem_cronograma(self):
        self.assertRecusa(venda_eliteens(entrada=547, cronograma=[547] * 11), "sem cronograma")
        self.assertRecusa(venda_eliteens(entrada=0), "sem cronograma")

    def test_bloco_do_eliteens_e_obrigatorio(self):
        for bloco in (None, "boleto", [1, 2]):
            with self.subTest(bloco=bloco):
                self.assertRecusa(venda_eliteens(eliteens=bloco), "Pagamento do Eliteens ausente")

    def test_produto_que_nao_e_o_eliteens(self):
        self.assertRecusa(venda_eliteens(produto_id="casais-alta-performance"), "não encontrado")
        self.assertRecusa(venda_eliteens(produto_id="recrutamento-selecao"), "não encontrado")
        self.assertRecusa(venda_eliteens(categoria_id="elite"), "não encontrado")

    def test_o_eliteens_nao_se_vende_pela_tabela_do_elite(self):
        resposta = emite_comprovante(venda_de_tabela(
            categoria_id="produtos", produto_id="eliteens", valor_total=TOTAL,
            valor_mensal=None, entrada=TOTAL, cronograma=[],
        ))
        self.assertEqual(resposta.status_code, 422)
        self.assertIn("agora tem formulário próprio", resposta.json()["erro"])


@override_settings(LOBBY_N8N_TOKEN=N8N)
class ValidacaoTest(Base):
    """O `/api/venda/validar` do n8n com o Eliteens."""

    def validar(self, token, valores):
        return APIClient().post(
            "/api/venda/validar",
            {"comprovante": token, "valores": valores},
            format="json",
            HTTP_AUTHORIZATION=f"Bearer {N8N}",
        ).json()

    def test_venda_legitima_e_aceita_e_devolve_o_que_foi_assinado(self):
        dados = venda_eliteens()
        corpo = self.validar(self.assertAssina(dados), dados)
        self.assertTrue(corpo["valido"], corpo)
        self.assertEqual((corpo["fluxo"], corpo["protocolo"]), ("eliteens", "ELT-261209312345"))
        # O topo do payload é do navegador: o n8n confere o pagamento contra isto.
        self.assertEqual(corpo["valor_total"], "6564.00")
        self.assertEqual(corpo["eliteens"], {
            "modalidade": "parcelada", "forma": "boleto", "qtd_parcelas": 12, "valor_parcela": "547.00",
        })
        self.assertNotIn("casais", corpo)
        self.assertNotIn("elite_decidido_por", corpo)

    def test_payload_adulterado_e_recusado(self):
        """O "Como confirmo" 6: mexer no que foi assinado é `valores_adulterados`."""
        dados = venda_eliteens()
        token = self.assertAssina(dados)
        for nome, adulterado in (
            ("total menor, mesma parcela coerente", venda_eliteens(total=5640, valor_parcela=470)),
            ("parcelas trocadas", venda_eliteens(forma="boleto", parcelas=6, valor_parcela=1094)),
            ("forma trocada", venda_eliteens(forma="cartao")),
            ("à vista no lugar do parcelado", a_vista(forma="boleto")),
            ("outro protocolo", venda_eliteens(protocolo="ELT-261209399999")),
            ("outro produto", venda_eliteens(produto_id="casais-alta-performance")),
        ):
            with self.subTest(nome):
                corpo = self.validar(token, adulterado)
                self.assertEqual((corpo["valido"], corpo["motivo"]), (False, "valores_adulterados"), corpo)
        # Depois de tudo isso, a venda de verdade ainda passa (nada a consumiu).
        self.assertTrue(self.validar(token, dados)["valido"])

    def test_pagamento_que_nao_fecha_e_valores_invalidos(self):
        """O motivo diz o que está errado, e não só que mudou."""
        dados = venda_eliteens()
        token = self.assertAssina(dados)
        for adulterado, trecho in (
            (venda_eliteens(valor_parcela=100), "não confere com o total dividido"),
            (venda_eliteens(forma="pix"), "só à vista"),
            (venda_eliteens(parcelas=24, valor_parcela=273.5), "de 1 a 12 vezes"),
            (venda_eliteens(total=0, valor_parcela=0), "maior que zero"),
            (venda_eliteens(negociado=True), "não tem negociação"),
        ):
            with self.subTest(trecho):
                corpo = self.validar(token, adulterado)
                self.assertEqual((corpo["valido"], corpo["motivo"]), (False, "valores_invalidos"), corpo)
                self.assertIn(trecho, corpo["detalhe"])
        self.assertTrue(self.validar(token, dados)["valido"])

    def test_reuso_e_forjado(self):
        dados = venda_eliteens()
        token = self.assertAssina(dados)
        self.assertTrue(self.validar(token, dados)["valido"])
        self.assertEqual(self.validar(token, dados)["motivo"], "comprovante_ja_usado")
        self.assertEqual(self.validar("00000000-0000-0000-0000-000000000000.abc", dados)["motivo"],
                         "comprovante_desconhecido")

    def test_comprovante_de_outro_fluxo_nao_vale_para_o_eliteens(self):
        """O comprovante do Elite não vira a venda de um Eliteens."""
        elite = venda_de_tabela()
        token = emite_comprovante(elite).json()["comprovante"]
        corpo = self.validar(token, venda_eliteens())
        self.assertEqual((corpo["valido"], corpo["motivo"]), (False, "valores_adulterados"))

    def test_os_outros_fluxos_nao_ganham_o_bloco(self):
        dados = venda_de_tabela()
        token = emite_comprovante(dados).json()["comprovante"]
        corpo = self.validar(token, dados)
        self.assertTrue(corpo["valido"], corpo)
        self.assertNotIn("eliteens", corpo)
        self.assertNotIn("valor_total", corpo)


class OutrosFluxosNaoMudamTest(TestCase):
    def test_o_bloco_do_eliteens_nao_entra_no_que_o_elite_assina(self):
        resposta = emite_comprovante(venda_de_tabela(eliteens={"forma": "pix"}))
        self.assertEqual(resposta.status_code, 200)
        self.assertNotIn("eliteens", ComprovanteVenda.objects.get().valores)
