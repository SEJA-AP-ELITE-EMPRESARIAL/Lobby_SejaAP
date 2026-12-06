"""
O cliente da plataforma de eventos (`apps.eventos.plataforma`), contra a
plataforma falsa no loopback.

O contrato é o da TSK-1762: POST, o token ou o código no corpo e nunca na URL, a
chave no `Bearer`, um `User-Agent` que a Cloudflare deixa passar e nenhum
redirecionamento seguido. Só o 200 do contrato vira a ficha e só o 404 do contrato (`nao_encontrado`) vira "não
achou": o resto é "sem resposta", com o motivo. E nada do que entra ou sai vai
ao log.
"""
import json
from unittest import mock

from django.test import SimpleTestCase, override_settings

from . import plataforma
from .para_testes import CHAVE, CODIGO, TOKEN, ComPlataformaFalsa, contrato


class Base(ComPlataformaFalsa, SimpleTestCase):
    def assertSemResposta(self, motivo, tentar_em=None, **pedido):
        with self.assertRaises(plataforma.SemResposta) as erro:
            plataforma.consultar(**(pedido or {"codigo": CODIGO}))
        self.assertEqual(erro.exception.motivo, motivo)
        self.assertEqual(erro.exception.tentar_em, tentar_em)


class PedidoTest(Base):
    def test_o_pedido_pelo_codigo_e_o_do_contrato(self):
        dados = plataforma.consultar(codigo=CODIGO)
        self.assertEqual(dados, contrato("participante_200"))
        [pedido] = self.recebidas
        self.assertEqual(pedido["metodo"], "POST")
        # Com a barra no fim, como a rota da plataforma, e nada na URL.
        self.assertEqual(pedido["caminho"], "/api/integracoes/lobby/participante/")
        self.assertEqual(json.loads(pedido["corpo"]), {"codigo": CODIGO})
        self.assertEqual(pedido["cabecalhos"]["authorization"], f"Bearer {CHAVE}")
        self.assertEqual(pedido["cabecalhos"]["content-type"], "application/json")
        self.assertEqual(pedido["cabecalhos"]["user-agent"], plataforma.USER_AGENT)
        self.assertNotIn("python-urllib", pedido["cabecalhos"]["user-agent"].lower())

    def test_o_pedido_pelo_token(self):
        plataforma.consultar(token=TOKEN)
        self.assertEqual(json.loads(self.recebidas[0]["corpo"]), {"token": TOKEN})

    def test_um_e_so_um(self):
        with self.assertRaises(ValueError):
            plataforma.consultar()
        with self.assertRaises(ValueError):
            plataforma.consultar(token=TOKEN, codigo=CODIGO)
        self.assertEqual(self.recebidas, [])

    def test_barra_no_fim_da_url_configurada_nao_vira_barra_dupla(self):
        with override_settings(EVENTOS_API_URL=self.url + "/"):
            plataforma.consultar(codigo=CODIGO)
        self.assertEqual(self.recebidas[0]["caminho"], "/api/integracoes/lobby/participante/")

    def test_desconhecido_e_nao_encontrado(self):
        with self.assertRaises(plataforma.NaoEncontrado):
            plataforma.consultar(codigo="ZZZZ")


class ConfiguracaoTest(Base):
    def test_sem_chave_nao_pergunta(self):
        with override_settings(LOBBY_INTEGRACAO_CHAVE=""):
            self.assertFalse(plataforma.ligada())
            self.assertSemResposta("nao_configurado")
        self.assertEqual(self.recebidas, [])

    def test_sem_url_nao_pergunta(self):
        with override_settings(EVENTOS_API_URL=""):
            self.assertFalse(plataforma.ligada())
            self.assertSemResposta("nao_configurado")
        self.assertEqual(self.recebidas, [])

    def test_http_fora_do_loopback_nao_leva_a_chave(self):
        with override_settings(EVENTOS_API_URL="http://eventos.sejaap.com.br"):
            with self.assertLogs("apps.eventos.plataforma", level="ERROR"):
                self.assertFalse(plataforma.ligada())

    def test_https_liga(self):
        with override_settings(EVENTOS_API_URL="https://eventos.sejaap.com.br"):
            self.assertTrue(plataforma.ligada())


class RespostasTest(Base):
    def test_404_e_nao_encontrado(self):
        self.responde(404, contrato("erro_404"))
        with self.assertRaises(plataforma.NaoEncontrado):
            plataforma.consultar(codigo=CODIGO)

    def test_404_fora_do_contrato_e_rota_ausente(self):
        """A rota que sumiu (ou o EVENTOS_API_URL errado) não é "não achei"."""
        for corpo in (b"<html>Not Found</html>", {"detail": "Not found."}, {"erro": "outro", "mensagem": "x"}):
            with self.subTest(corpo=corpo):
                self.responde(404, corpo)
                with self.assertLogs("apps.eventos.plataforma", level="ERROR"):
                    self.assertSemResposta("rota_ausente")

    def test_chave_recusada(self):
        with override_settings(LOBBY_INTEGRACAO_CHAVE="outra-chave-qualquer-de-teste"):
            with self.assertLogs("apps.eventos.plataforma", level="ERROR") as logs:
                self.assertSemResposta("nao_autorizado")
        self.assertIn("chave_invalida", logs.output[0])

    def test_400_e_dados_invalidos(self):
        self.responde(400, contrato("erro_400"))
        with self.assertLogs("apps.eventos.plataforma", level="ERROR"):
            self.assertSemResposta("dados_invalidos")

    def test_429_com_retry_after(self):
        self.responde(429, contrato("erro_429"), **{"Retry-After": "17"})
        with self.assertLogs("apps.eventos.plataforma", level="WARNING"):
            self.assertSemResposta("limite", tentar_em=17)

    def test_5xx_e_indisponivel(self):
        for status in (500, 502, 503):
            with self.subTest(status=status):
                self.responde(status, b"<html>fora</html>")
                with self.assertLogs("apps.eventos.plataforma", level="WARNING"):
                    self.assertSemResposta("indisponivel")

    def test_lenta_e_indisponivel(self):
        self.demora(1.5)
        with mock.patch.object(plataforma, "TIMEOUT", 0.3):
            with self.assertLogs("apps.eventos.plataforma", level="WARNING"):
                self.assertSemResposta("indisponivel")

    def test_fora_do_ar_e_indisponivel(self):
        with override_settings(EVENTOS_API_URL="http://127.0.0.1:1"):
            with self.assertLogs("apps.eventos.plataforma", level="WARNING"):
                self.assertSemResposta("indisponivel")

    def test_redirecionamento_nao_e_seguido(self):
        self.responde(302, b"", Location="https://outro.invalid/roubar-a-chave")
        with self.assertLogs("apps.eventos.plataforma", level="ERROR"):
            self.assertSemResposta("redirecionado")
        self.assertEqual(len(self.recebidas), 1)

    def test_200_fora_do_contrato(self):
        for corpo in (b"nao e json", [], {"ok": True}, {"pessoa": "texto"}):
            with self.subTest(corpo=corpo):
                self.responde(200, corpo)
                with self.assertLogs("apps.eventos.plataforma", level="ERROR"):
                    self.assertSemResposta("resposta_inesperada")

    def test_outro_4xx_e_resposta_inesperada(self):
        self.responde(422, {"erro": "x", "mensagem": "y"})
        with self.assertLogs("apps.eventos.plataforma", level="ERROR"):
            self.assertSemResposta("resposta_inesperada")


class LogTest(Base):
    """Nem o token, nem o código, nem a chave, nem dado da pessoa vão ao log."""

    def _log_de_tudo(self):
        with self.assertLogs("apps.eventos", level="DEBUG") as logs:
            import logging

            logging.getLogger("apps.eventos").debug("marca")
            plataforma.consultar(codigo=CODIGO)
            plataforma.consultar(token=TOKEN)
            for status, dados, extras in (
                (404, contrato("erro_404"), {}),
                (429, contrato("erro_429"), {"Retry-After": "3"}),
                (500, {"erro": "x", "mensagem": TOKEN}, {}),
                (401, contrato("erro_401"), {}),
                (400, {"erro": "corpo_invalido", "mensagem": CODIGO}, {}),
                (200, {"pessoa": "otavio@exemplo.invalid"}, {}),
            ):
                self.responde(status, dados, **extras)
                for pedido in ({"codigo": CODIGO}, {"token": TOKEN}):
                    try:
                        plataforma.consultar(**pedido)
                    except (plataforma.NaoEncontrado, plataforma.SemResposta):
                        pass
        return "\n".join(logs.output)

    def test_nada_sensivel_no_log(self):
        log = self._log_de_tudo()
        participante = contrato("participante_200")
        for segredo in (
            CHAVE, CODIGO, TOKEN,
            participante["pessoa"]["nome"], participante["pessoa"]["email"],
            participante["pessoa"]["cpf"], participante["pessoa"]["whatsapp"],
            participante["empresa"]["cnpj"], participante["empresa"]["razao_social"],
        ):
            self.assertNotIn(segredo, log)
