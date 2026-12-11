"""
A venda com CNPJ de teste (TSK-1846): ela não sai do Lobby para o n8n.

A tela nem pede o comprovante nem posta no webhook (`tests/front/`). Aqui, o
lado do servidor:

- a lista é uma só, e a tela a recebe pela rota, com a sessão;
- os três falsos passam no `normaliza_cnpj` só por estarem nela, e o resto dos
  CNPJs inválidos continua recusado;
- o comprovante de quem chega com um CNPJ da lista é recusado (422), sem gravar
  nada e sem perguntar ao Conecta;
- o `/api/venda/validar` (o n8n, com o CNPJ no `comprovante_valores` que
  repassa) recusa com o `valores_invalidos` de sempre, antes de olhar o
  comprovante;
- a pergunta "cliente ativo?" do Casais segue igual.

Só os três falsos aparecem aqui (regra de nomes reais): o real está só na lista.
"""
from unittest.mock import patch

from django.core.cache import cache
from django.test import SimpleTestCase, TestCase, override_settings
from rest_framework.test import APIClient

from apps.casais.servicos import normaliza_cnpj
from apps.contas.para_testes import cliente_logado, emite_comprovante

from .cnpjs_de_teste import (
    CNPJS_DE_TESTE,
    RECUSA_DA_VALIDACAO,
    RECUSA_DO_COMPROVANTE,
    cnpj_de_teste_em,
    eh_cnpj_de_teste,
)
from .models import ComprovanteVenda
from .tests_comprovante import N8N, venda_de_tabela
from .tests_comprovante_casais import venda_casais

FALSO_1, FALSO_2, FALSO_3 = "11111111100000", "22222222200000", "33333333300000"
# Inválido e fora da lista: o "Como confirmo" 3.
FORA_DA_LISTA = "44.444.444/4000-00"
# Um CNPJ de verdade que não é de teste (o mesmo dos testes do Casais).
OUTRO = "22.122.190/0001-52"
CONECTA = "apps.casais.servicos.conecta.cliente_ativo"


def venda_apn(**mudancas):
    dados = {
        "fluxo": "apn", "categoria_id": "apn", "produto_id": "",
        "negociado": False, "valor_total": 37000, "valor_mensal": None, "entrada": 37000,
        "cronograma": [], "protocolo": "APN-261210012345",
    }
    dados.update(mudancas)
    return dados


class ListaTest(SimpleTestCase):
    def test_tres_falsos_na_ordem_e_um_real(self):
        self.assertEqual(len(CNPJS_DE_TESTE), 4)
        self.assertEqual(CNPJS_DE_TESTE[FALSO_1], "Empresa Teste 1")
        self.assertEqual(CNPJS_DE_TESTE[FALSO_2], "Empresa Teste 2")
        self.assertEqual(CNPJS_DE_TESTE[FALSO_3], "Empresa Teste 3")
        # O real não tem nome: a consulta dele é a de sempre.
        self.assertEqual(sum(1 for nome in CNPJS_DE_TESTE.values() if nome is None), 1)
        for cnpj in CNPJS_DE_TESTE:
            self.assertRegex(cnpj, r"^\d{14}$")

    def test_somente_leitura(self):
        with self.assertRaises(TypeError):
            CNPJS_DE_TESTE["44444444400000"] = "Outra"

    def test_com_e_sem_mascara(self):
        self.assertTrue(eh_cnpj_de_teste("11.111.111/1000-00"))
        self.assertTrue(eh_cnpj_de_teste(FALSO_2))
        self.assertTrue(eh_cnpj_de_teste(" 33.333.333/3000-00 "))
        for outro in (FORA_DA_LISTA, OUTRO, "11111111100001", "1111111110000", "", None, 11111111100000):
            with self.subTest(outro=outro):
                self.assertFalse(eh_cnpj_de_teste(outro))

    def test_procura_em_todo_o_corpo(self):
        self.assertTrue(cnpj_de_teste_em({"cnpj": FALSO_1}))
        self.assertTrue(cnpj_de_teste_em({"casais": {"documento": "22.222.222/2000-00"}}))
        self.assertTrue(cnpj_de_teste_em({"a": [{"b": [1, "33.333.333/3000-00"]}]}))
        # O JSON sem aspas.
        self.assertTrue(cnpj_de_teste_em({"cnpj": 11111111100000}))

    def test_o_que_nao_e_cnpj_de_teste_nao_casa(self):
        for dados in (
            venda_de_tabela(),
            venda_de_tabela(cnpj="22122190000152"),
            venda_casais(),
            {"protocolo": "PRO-11111111100000"},
            {"cnpj": "11111111100000x"},
            {"cnpj": 11111111100000.0},
            {"cnpj": True},
            {"cnpj": None},
            [],
            None,
            "texto",
        ):
            with self.subTest(dados=dados):
                self.assertFalse(cnpj_de_teste_em(dados))


class NormalizaCnpjTest(SimpleTestCase):
    """O `normaliza_cnpj` do Casais: os falsos passam só por estarem na lista."""

    def test_os_tres_falsos_passam(self):
        self.assertEqual(normaliza_cnpj("11.111.111/1000-00"), FALSO_1)
        self.assertEqual(normaliza_cnpj("22.222.222/2000-00"), FALSO_2)
        self.assertEqual(normaliza_cnpj(FALSO_3), FALSO_3)

    def test_os_outros_invalidos_continuam_recusados(self):
        for cnpj in (FORA_DA_LISTA, "44444444400000", "11.111.111/1000-01", "11111111111111", "1111111110000"):
            with self.subTest(cnpj=cnpj):
                self.assertIsNone(normaliza_cnpj(cnpj))

    def test_o_valido_de_sempre_segue_igual(self):
        self.assertEqual(normaliza_cnpj(OUTRO), "22122190000152")


class RotaDaListaTest(TestCase):
    ROTA = "/api/venda/cnpjs-de-teste"

    def test_sem_sessao_e_401(self):
        self.assertEqual(APIClient().get(self.ROTA).status_code, 401)

    def test_com_sessao_a_mesma_lista_do_servidor(self):
        resposta = cliente_logado().get(self.ROTA)
        self.assertEqual(resposta.status_code, 200)
        self.assertEqual(resposta.json(), {"cnpjs": dict(CNPJS_DE_TESTE)})
        self.assertEqual(resposta["Cache-Control"], "no-store")

    def test_so_get(self):
        self.assertEqual(cliente_logado().post(self.ROTA, {}, format="json").status_code, 405)

    def test_balde_proprio_nao_gasta_o_do_catalogo(self):
        """A tela pede a lista a cada abertura, junto do catálogo: o 429 de um não
        chega antes por causa do outro."""
        from apps.catalogo.throttling import CatalogoPublicoThrottle

        from .throttling import CnpjsDeTesteThrottle

        cache.clear()
        self.addCleanup(cache.clear)
        cliente = cliente_logado()
        with patch.object(CatalogoPublicoThrottle, "THROTTLE_RATES", {"catalogo_publico": "1/min"}), \
                patch.object(CnpjsDeTesteThrottle, "THROTTLE_RATES", {"cnpjs_de_teste": "1/min"}):
            self.assertEqual(cliente.get("/api/catalogo").status_code, 200)
            self.assertEqual(cliente.get("/api/catalogo").status_code, 429)
            self.assertEqual(cliente.get(self.ROTA).status_code, 200)
            self.assertEqual(cliente.get(self.ROTA).status_code, 429)


class ComprovanteTest(TestCase):
    """A tela não pede o comprovante da venda de teste; quem pede é uma aba com a
    tela de antes (só o Casais traz o CNPJ) ou um POST montado à mão, e leva 422,
    sem nada gravado."""

    def setUp(self):
        cache.clear()
        mock = patch(CONECTA, return_value=True)
        self.conecta = mock.start()
        self.addCleanup(mock.stop)

    def assertRecusada(self, dados):
        resposta = emite_comprovante(dados)
        self.assertEqual(resposta.status_code, 422, resposta.json())
        self.assertEqual(resposta.json()["erro"], RECUSA_DO_COMPROVANTE)
        self.assertFalse(ComprovanteVenda.objects.exists())

    def test_elite_com_o_cnpj_de_teste_no_corpo(self):
        self.assertRecusada(venda_de_tabela(cnpj=FALSO_1))

    def test_apn_com_o_cnpj_mascarado(self):
        self.assertRecusada(venda_apn(cnpj="22.222.222/2000-00"))

    def test_casais_pelo_documento_sem_perguntar_ao_conecta(self):
        self.assertRecusada(venda_casais(documento="33.333.333/3000-00"))
        self.conecta.assert_not_called()

    def test_o_cnpj_de_verdade_no_corpo_nao_muda_o_que_e_assinado(self):
        """O `cnpj` vai junto desde esta entrega, mas não entra no hash: o
        comprovante emitido antes do deploy segue valendo depois dele."""
        com = emite_comprovante(venda_de_tabela(cnpj="22122190000152"))
        self.assertEqual(com.status_code, 200, com.json())
        sem = emite_comprovante(venda_de_tabela(protocolo="PRO-260806012346"))
        self.assertEqual(sem.status_code, 200, sem.json())
        primeiro, segundo = ComprovanteVenda.objects.order_by("emitido_em")
        self.assertNotIn("cnpj", primeiro.valores)
        self.assertEqual(
            {**primeiro.valores, "protocolo": ""}, {**segundo.valores, "protocolo": ""}
        )


@override_settings(LOBBY_N8N_TOKEN=N8N)
class ValidacaoTest(TestCase):
    """O "Como confirmo" 5: o n8n chama o `/api/venda/validar` com um CNPJ da lista."""

    RECUSA = {"valido": False, "motivo": "valores_invalidos", "detalhe": RECUSA_DA_VALIDACAO}

    def setUp(self):
        cache.clear()
        mock = patch(CONECTA, return_value=True)
        self.conecta = mock.start()
        self.addCleanup(mock.stop)

    def validar(self, corpo, auth=f"Bearer {N8N}"):
        return APIClient().post("/api/venda/validar", corpo, format="json", HTTP_AUTHORIZATION=auth)

    def test_sem_comprovante_e_recusa_e_nao_conferencia(self):
        """Sem comprovante o motivo seria `comprovante_ausente`, que o n8n deixa
        passar para conferência. A venda de teste é recusada antes."""
        resposta = self.validar({"comprovante": None, "valores": venda_de_tabela(cnpj=FALSO_1)})
        self.assertEqual(resposta.status_code, 200)
        self.assertEqual(resposta.json(), self.RECUSA)

    def test_em_cada_lugar_em_que_o_cnpj_chega(self):
        for corpo in (
            {"comprovante": None, "valores": venda_apn(cnpj="22.222.222/2000-00")},
            {"comprovante": None, "valores": venda_casais(documento=FALSO_3)},
            # Fora do `valores`: o n8n de hoje não manda, mas um POST à mão pode.
            {"comprovante": None, "valores": venda_de_tabela(), "cnpj": FALSO_2},
        ):
            with self.subTest(corpo=corpo):
                self.assertEqual(self.validar(corpo).json(), self.RECUSA)
        self.conecta.assert_not_called()

    def test_comprovante_legitimo_com_o_cnpj_trocado_pelo_de_teste(self):
        """Recusada, e o comprovante não é consumido: a venda de verdade dele segue."""
        dados = venda_de_tabela(cnpj="22122190000152")
        token = emite_comprovante(dados).json()["comprovante"]
        trocado = {**dados, "cnpj": FALSO_1}
        self.assertEqual(self.validar({"comprovante": token, "valores": trocado}).json(), self.RECUSA)
        self.assertIsNone(ComprovanteVenda.objects.get().consumido_em)
        self.assertTrue(self.validar({"comprovante": token, "valores": dados}).json()["valido"])

    def test_sem_o_token_do_n8n_nem_olha(self):
        resposta = self.validar({"comprovante": None, "valores": venda_de_tabela(cnpj=FALSO_1)}, auth="Bearer errado")
        self.assertEqual(resposta.status_code, 401)

    def test_a_venda_de_verdade_segue_igual(self):
        resposta = self.validar({"comprovante": None, "valores": venda_de_tabela(cnpj="22122190000152")})
        self.assertEqual(resposta.json(), {"valido": False, "motivo": "comprovante_ausente"})


class PerguntaAoConectaTest(TestCase):
    """A pergunta "cliente ativo?" do Casais segue igual: com o falso, ela sai, e
    quem responde é o Conecta (TSK-1844), pelo status do cadastro de teste."""

    def setUp(self):
        cache.clear()

    def test_o_falso_vai_ao_conecta_como_os_outros(self):
        with patch(CONECTA, return_value=False) as conecta:
            resposta = cliente_logado().post("/api/casais/elite", {"cnpj": "11.111.111/1000-00"}, format="json")
        self.assertEqual(resposta.status_code, 200, resposta.json())
        self.assertIs(resposta.json()["cliente_ativo"], False)
        conecta.assert_called_once_with(FALSO_1)

    def test_o_invalido_fora_da_lista_continua_400(self):
        with patch(CONECTA) as conecta:
            resposta = cliente_logado().post("/api/casais/elite", {"cnpj": FORA_DA_LISTA}, format="json")
        self.assertEqual(resposta.status_code, 400)
        conecta.assert_not_called()
