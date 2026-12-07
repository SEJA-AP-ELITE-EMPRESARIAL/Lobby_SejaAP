"""
As rotas do participante de evento (TSK-1763), com a plataforma falsa.

O "Como confirmo" da tarefa, no backend:

1. o código válido e o token válido devolvem, na busca, só o nome, a empresa e
   o evento; depois da confirmação, a pessoa e a empresa completas. O
   desconhecido dá "Não achei esse participante"; a plataforma fora, um aviso;
2. a resposta da busca não tem CPF, RG, e-mail, telefone nem CNPJ; confirmar com
   a consulta de outra pessoa, vencida ou já usada é recusado;
5. sem login, 401 sem chamar a plataforma.
"""
import json
import logging
import time
from unittest import mock

from django.core.cache import caches
from django.test import TestCase, override_settings
from rest_framework.test import APIClient

from apps.contas.para_testes import cliente_logado, consultor, token_de
from apps.integracao.contratos import _normaliza

from . import plataforma, servicos
from .para_testes import CHAVE, CODIGO, CONTRATOS, TOKEN, ComPlataformaFalsa, contrato

BUSCA = "/api/eventos/participante/busca"
CONFIRMACAO = "/api/eventos/participante/confirmacao"
INTEGRACAO = "/api/eventos/integracao"


def confere_contrato(teste, corpo, nome):
    """O corpo do Lobby contra `tests/contratos/eventos/<nome>.json`."""
    esperado = json.loads((CONTRATOS / f"{nome}.json").read_text(encoding="utf-8"))
    corpo = dict(corpo)
    if "consulta" in corpo:
        teste.assertRegex(corpo["consulta"], servicos.CONSULTA)
        corpo["consulta"] = "<consulta>"
    teste.assertEqual(_normaliza(corpo), esperado, f"O contrato {nome}.json mudou.")


class Base(ComPlataformaFalsa, TestCase):
    def setUp(self):
        super().setUp()
        self.vendedor = consultor("vendedor@sejaap.com.br")
        self.cliente = cliente_logado(self.vendedor)

    def busca(self, cliente=None, **corpo):
        return (cliente or self.cliente).post(BUSCA, corpo, format="json")

    def confirma(self, consulta, confirmado=True, cliente=None):
        return (cliente or self.cliente).post(
            CONFIRMACAO, {"consulta": consulta, "confirmado": confirmado}, format="json"
        )


class BuscaTest(Base):
    def test_codigo_valido_em_minusculas_devolve_so_o_resumo(self):
        resposta = self.busca(codigo="k7xm")
        self.assertEqual(resposta.status_code, 200, resposta.content)
        self.assertEqual(resposta["Cache-Control"], "no-store")
        confere_contrato(self, resposta.json(), "lobby_busca_200")
        # Foi à plataforma em maiúsculas, pelo corpo.
        self.assertEqual(json.loads(self.recebidas[0]["corpo"]), {"codigo": "K7XM"})

    def test_codigo_com_espaco_e_hifen(self):
        self.assertEqual(self.busca(codigo=" k7-xm ").status_code, 200)

    def test_token_do_qr_e_o_link_do_ingresso(self):
        for qr in (TOKEN, f"https://eventos.sejaap.com.br/ingresso/{TOKEN}",
                   f"https://eventos.sejaap.com.br/ingresso/{TOKEN}/"):
            with self.subTest(qr=qr):
                self.recebidas.clear()
                resposta = self.busca(qr=qr)
                self.assertEqual(resposta.status_code, 200, resposta.content)
                confere_contrato(self, resposta.json(), "lobby_busca_200")
                # Só o token vai à plataforma, nunca o link.
                self.assertEqual(json.loads(self.recebidas[0]["corpo"]), {"token": TOKEN})

    def test_qr_com_o_codigo_do_cracha(self):
        self.assertEqual(self.busca(qr="K7XM").status_code, 200)
        self.assertEqual(json.loads(self.recebidas[0]["corpo"]), {"codigo": "K7XM"})

    def test_a_busca_nao_traz_documento_nem_contato(self):
        """A regra do dono (06/12/2026): nada disso antes do "É você?"."""
        participante = contrato("participante_200")
        for corpo in ({"codigo": CODIGO}, {"qr": TOKEN}):
            with self.subTest(corpo=corpo):
                bruto = self.busca(**corpo).content.decode()
                self.assertEqual(
                    set(json.loads(bruto)), {"consulta", "nome", "empresa", "evento", "validade"}
                )
                for dado in (
                    participante["pessoa"]["cpf"], participante["pessoa"]["rg"],
                    participante["pessoa"]["email"], participante["pessoa"]["whatsapp"],
                    "19998124470", participante["empresa"]["cnpj"],
                    "854.337.282-85", "11.417.827/0001-11",
                ):
                    self.assertNotIn(dado, bruto)
                for chave in ("cpf", "rg", "email", "whatsapp", "telefone", "cnpj"):
                    self.assertNotIn(f'"{chave}"', bruto)

    def test_desconhecido(self):
        for corpo in ({"codigo": "ZZZZ"}, {"qr": "tk_naoExisteNaPlataforma123"}):
            with self.subTest(corpo=corpo):
                resposta = self.busca(**corpo)
                self.assertEqual(resposta.status_code, 404)
                self.assertEqual(resposta.json(), {"erro": "Não achei esse participante."})

    def test_qr_que_nao_e_de_ingresso_nem_vai_a_plataforma(self):
        for qr in ("https://cardapio.invalid/ingresso/abcdefghij", "WIFI:S:evento;T:WPA;P:senha;;",
                   "https://eventos.sejaap.com.br/outra/coisa", "", "a b c d e f g h", 5):
            with self.subTest(qr=qr):
                resposta = self.busca(qr=qr)
                self.assertEqual(resposta.status_code, 404)
                self.assertEqual(resposta.json(), {"erro": "Não achei esse participante."})
        self.assertEqual(self.recebidas, [])

    def test_corpo_invalido_nao_vai_a_plataforma(self):
        for corpo in ({}, {"codigo": "K7XM", "qr": TOKEN}, {"codigo": "K7X"}, {"codigo": "K7XMA"},
                      {"codigo": "K7X!"}, {"codigo": 1234}, {"codigo": None}):
            with self.subTest(corpo=corpo):
                self.assertEqual(self.busca(**corpo).status_code, 400)
        self.assertEqual(self.recebidas, [])

    def test_plataforma_fora_e_um_aviso(self):
        for status in (500, 503):
            with self.subTest(status=status):
                servicos.cache.clear()
                self.responde(status, b"fora")
                with self.assertLogs("apps.eventos", level="WARNING"):
                    resposta = self.busca(codigo=CODIGO)
                self.assertEqual(resposta.status_code, 503)
                self.assertEqual(resposta.json()["motivo"], "indisponivel")
                self.assertIn("Preencha os dados à mão", resposta.json()["erro"])

    def test_tempo_esgotado_e_um_aviso(self):
        self.demora(1.5)
        with mock.patch.object(plataforma, "TIMEOUT", 0.3), self.assertLogs("apps.eventos", level="WARNING"):
            resposta = self.busca(codigo=CODIGO)
        self.assertEqual(resposta.status_code, 503)
        self.assertEqual(resposta.json()["motivo"], "indisponivel")

    def test_429_da_plataforma_e_um_aviso_e_pausa(self):
        self.responde(429, contrato("erro_429"), **{"Retry-After": "40"})
        with self.assertLogs("apps.eventos", level="WARNING"):
            resposta = self.busca(codigo=CODIGO)
        self.assertEqual(resposta.status_code, 503)
        self.assertEqual(resposta.json()["motivo"], "limite")
        # Dentro da pausa, nem pergunta.
        self.responde(200, contrato("participante_200"))
        self.assertEqual(self.busca(codigo=CODIGO).status_code, 503)
        self.assertEqual(len(self.recebidas), 1)

    def test_depois_da_pausa_pergunta_de_novo(self):
        self.responde(503, b"fora")
        with self.assertLogs("apps.eventos", level="WARNING"):
            self.busca(codigo=CODIGO)
        servicos.cache.delete(servicos.CHAVE_DA_PAUSA)  # o tempo passou
        self.responde(200, contrato("participante_200"))
        self.assertEqual(self.busca(codigo=CODIGO).status_code, 200)
        self.assertEqual(len(self.recebidas), 2)

    def test_chave_recusada_e_aviso_sem_pausa(self):
        with override_settings(LOBBY_INTEGRACAO_CHAVE="chave-errada-do-teste-0123456789"):
            with self.assertLogs("apps.eventos", level="ERROR"):
                resposta = self.busca(codigo=CODIGO)
        self.assertEqual(resposta.status_code, 503)
        self.assertEqual(resposta.json()["motivo"], "nao_autorizado")
        self.assertIsNone(servicos.cache.get(servicos.CHAVE_DA_PAUSA))

    def test_sem_chave_a_integracao_esta_desligada_e_nao_chama(self):
        with override_settings(LOBBY_INTEGRACAO_CHAVE=""):
            self.assertEqual(self.cliente.get(INTEGRACAO).json(), {"ligada": False})
            resposta = self.busca(codigo=CODIGO)
        self.assertEqual(resposta.status_code, 503)
        self.assertEqual(resposta.json()["motivo"], "desligada")
        self.assertEqual(self.recebidas, [])
        self.assertEqual(self.cliente.get(INTEGRACAO).json(), {"ligada": True})

    def test_teto_por_pessoa(self):
        with mock.patch.dict(
            "rest_framework.throttling.SimpleRateThrottle.THROTTLE_RATES", {"eventos_busca": "3/min"}
        ):
            codigos = [self.busca(codigo="ZZZZ").status_code for _ in range(4)]
            self.assertEqual(codigos, [404, 404, 404, 429])
            # O balde é da pessoa: outra segue.
            outra = cliente_logado(consultor("outra@sejaap.com.br"))
            self.assertEqual(self.busca(cliente=outra, codigo="ZZZZ").status_code, 404)

    def test_o_log_so_diz_achou_ou_nao_achou(self):
        with self.assertLogs("apps.eventos", level="DEBUG") as logs:
            logging.getLogger("apps.eventos").debug("marca")
            consulta = self.busca(codigo=CODIGO).json()["consulta"]
            self.busca(qr=TOKEN)
            self.busca(codigo="ZZZZ")
            self.confirma(consulta)
        log = "\n".join(logs.output)
        self.assertIn("consulta do participante: achou", log)
        self.assertIn("consulta do participante: não achou", log)
        participante = contrato("participante_200")
        for segredo in (CHAVE, CODIGO, "ZZZZ", TOKEN, consulta, participante["pessoa"]["nome"],
                        participante["pessoa"]["email"], participante["pessoa"]["cpf"],
                        participante["empresa"]["cnpj"], participante["empresa"]["razao_social"]):
            self.assertNotIn(segredo, log)


class ConfirmacaoTest(Base):
    def _consulta(self, cliente=None):
        resposta = self.busca(cliente=cliente, codigo=CODIGO)
        self.assertEqual(resposta.status_code, 200)
        return resposta.json()["consulta"]

    def test_o_sim_devolve_a_ficha_para_preencher(self):
        for corpo in ({"codigo": CODIGO}, {"qr": TOKEN}):
            with self.subTest(corpo=corpo):
                consulta = self.busca(**corpo).json()["consulta"]
                resposta = self.confirma(consulta)
                self.assertEqual(resposta.status_code, 200, resposta.content)
                self.assertEqual(resposta["Cache-Control"], "no-store")
                confere_contrato(self, resposta.json(), "lobby_confirmacao_200")

    def test_a_ficha_nao_leva_rg_nem_perguntas(self):
        bruto = self.confirma(self._consulta()).content.decode()
        participante = contrato("participante_200")
        self.assertNotIn(participante["pessoa"]["rg"], bruto)
        self.assertNotIn("perguntas", bruto)
        self.assertNotIn("cliente_conecta", bruto)

    def test_so_uma_vez(self):
        consulta = self._consulta()
        self.assertEqual(self.confirma(consulta).status_code, 200)
        segunda = self.confirma(consulta)
        self.assertEqual(segunda.status_code, 404)
        self.assertNotIn("cpf", segunda.content.decode())

    def test_de_outra_pessoa_e_recusada_e_nao_e_gasta(self):
        consulta = self._consulta()
        outra = cliente_logado(consultor("outra@sejaap.com.br"))
        resposta = self.confirma(consulta, cliente=outra)
        self.assertEqual(resposta.status_code, 404)
        self.assertNotIn("cpf", resposta.content.decode())
        # O "não" de outra pessoa também não apaga a de quem buscou.
        self.assertEqual(self.confirma(consulta, confirmado=False, cliente=outra).status_code, 204)
        self.assertEqual(self.confirma(consulta).status_code, 200)

    def test_vencida_e_recusada(self):
        # Um segundo de prazo, e esperar ele passar: vale no LocMem e no Redis
        # (o CI roda com ele).
        with mock.patch.object(servicos, "VALIDADE", 1):
            consulta = self._consulta()
        time.sleep(1.3)
        self.assertEqual(self.confirma(consulta).status_code, 404)

    def test_a_pendencia_tem_prazo_de_dez_minutos(self):
        with mock.patch.object(caches["pendencias"], "set", wraps=caches["pendencias"].set) as guardar:
            self._consulta()
        self.assertEqual(guardar.call_args.args[2], 600)

    def test_inventada_e_recusada(self):
        for consulta in ("x" * 43, "", "../../", "a" * 500):
            with self.subTest(consulta=consulta):
                self.assertEqual(self.confirma(consulta).status_code, 404)

    def test_o_nao_apaga_a_ficha_e_nada_vai_ao_navegador(self):
        consulta = self._consulta()
        resposta = self.confirma(consulta, confirmado=False)
        self.assertEqual(resposta.status_code, 204)
        self.assertEqual(resposta.content, b"")
        self.assertEqual(self.confirma(consulta).status_code, 404)

    def test_corpo_invalido(self):
        consulta = self._consulta()
        for corpo in ({}, {"consulta": consulta}, {"consulta": consulta, "confirmado": "sim"},
                      {"consulta": 1, "confirmado": True}):
            with self.subTest(corpo=corpo):
                self.assertEqual(self.cliente.post(CONFIRMACAO, corpo, format="json").status_code, 400)
        # Nada disso gastou a consulta.
        self.assertEqual(self.confirma(consulta).status_code, 200)

    def test_a_chave_no_cache_nao_e_a_consulta(self):
        consulta = self._consulta()
        self.assertIsNone(caches["pendencias"].get(consulta))
        self.assertIsNotNone(caches["pendencias"].get(servicos._chave(consulta)))

    def test_nada_vai_ao_banco(self):
        """O README: o Lobby não guarda o participante. Nem a busca nem a
        confirmação escrevem em tabela (a sessão do teste já está pronta)."""
        from django.db import connection
        from django.test.utils import CaptureQueriesContext

        self.cliente.get(INTEGRACAO)  # a conta e o vínculo já carregados
        with CaptureQueriesContext(connection) as consultas:
            consulta = self.busca(codigo=CODIGO).json()["consulta"]
            self.confirma(consulta)
        escritas = [c["sql"] for c in consultas.captured_queries
                    if c["sql"].lstrip().upper().startswith(("INSERT", "UPDATE", "DELETE"))]
        self.assertEqual(escritas, [])


@override_settings(
    CACHES={
        "default": {"BACKEND": "django.core.cache.backends.locmem.LocMemCache"},
        "pendencias": {
            "BACKEND": "django.core.cache.backends.redis.RedisCache",
            "LOCATION": "redis://127.0.0.1:1/3",
            "OPTIONS": {"socket_connect_timeout": 1, "socket_timeout": 1},
        },
    }
)
class RedisForaTest(ComPlataformaFalsa, TestCase):
    """Sem onde guardar a ficha, a busca avisa como a plataforma fora."""

    def setUp(self):
        # O `setUp` do mixin limpa o cache das pendências, que aqui está fora.
        with mock.patch.object(caches["pendencias"], "clear"):
            super().setUp()

    def test_busca_e_confirmacao_avisam(self):
        cliente = cliente_logado()
        with self.assertLogs("apps.eventos", level="WARNING"):
            resposta = cliente.post(BUSCA, {"codigo": CODIGO}, format="json")
        self.assertEqual(resposta.status_code, 503)
        self.assertEqual(resposta.json()["motivo"], "sem_cache")
        self.assertNotIn("cpf", resposta.content.decode())
        with self.assertLogs("apps.eventos", level="WARNING"):
            resposta = cliente.post(CONFIRMACAO, {"consulta": "a" * 43, "confirmado": True}, format="json")
        self.assertEqual(resposta.status_code, 503)


class SemLoginTest(ComPlataformaFalsa, TestCase):
    def test_sem_sessao_401_sem_chamar_a_plataforma(self):
        anonimo = APIClient()
        for rota, corpo in ((BUSCA, {"codigo": CODIGO}), (BUSCA, {"qr": TOKEN}),
                            (CONFIRMACAO, {"consulta": "a" * 43, "confirmado": True})):
            with self.subTest(rota=rota, corpo=corpo):
                self.assertEqual(anonimo.post(rota, corpo, format="json").status_code, 401)
        self.assertEqual(anonimo.get(INTEGRACAO).status_code, 401)
        self.assertEqual(self.recebidas, [])

    def test_token_invalido_401(self):
        cliente = APIClient(HTTP_AUTHORIZATION="Bearer nao-e-um-jwt")
        self.assertEqual(cliente.post(BUSCA, {"codigo": CODIGO}, format="json").status_code, 401)
        self.assertEqual(self.recebidas, [])

    def test_com_o_token_de_verdade_passa(self):
        cliente = APIClient(HTTP_AUTHORIZATION=f"Bearer {token_de(consultor())}")
        self.assertEqual(cliente.post(BUSCA, {"codigo": CODIGO}, format="json").status_code, 200)

    def test_a_chave_da_integracao_nao_vale_como_sessao(self):
        cliente = APIClient(HTTP_AUTHORIZATION=f"Bearer {CHAVE}")
        self.assertEqual(cliente.post(BUSCA, {"codigo": CODIGO}, format="json").status_code, 401)
        self.assertEqual(self.recebidas, [])
