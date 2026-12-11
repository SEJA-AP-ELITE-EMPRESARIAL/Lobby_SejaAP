"""
O pré-cadastro do Eliteens pelo servidor (TSK-1850), contra o Eliteens falso no
loopback (`para_testes.py`): nada sai para o de verdade.

O "Como confirmo" da TSK-1850:
1. venda com comprovante válido, PF e PJ, e o Eliteens respondendo 201: a linha
   fica `enviado`, o corpo é o do contrato (na PF o responsável é o contratante;
   na PJ, o informado, e vai a empresa), com `Authorization: Chave …` e
   `User-Agent: Lobby/1.0`, sem `cpf` e sem `endereco`;
2. o comprovante de outra venda, de outro fluxo ou adulterado é recusado, e
   nada é gravado (nem vai ao Eliteens);
3. o 503 deixa pendente, e o comando o manda quando o Eliteens volta; o 400 vira
   `erro`, com o motivo, e o comando não o reenvia;
4. o mesmo protocolo duas vezes: uma linha, um POST (e outra venda que sorteou
   o mesmo número recebe 409, sem calar a primeira).

Depois de `enviado`, o corpo (dado de menor) sai da linha.

Pessoas, e-mails e CNPJs são inventados (domínio exemplo.invalid; CNPJ de dígito
válido).
"""
import datetime
import io
import json
import uuid
from unittest import mock

from django.contrib.auth.models import User
from django.core.cache import cache
from django.core.management import call_command
from django.test import TestCase, override_settings
from django.utils import timezone
from rest_framework.test import APIClient

from apps.contas.para_testes import cliente_logado, emite_comprovante
from apps.vendas.models import ComprovanteVenda
from apps.vendas.tests_comprovante import venda_de_tabela
from apps.vendas.tests_comprovante_eliteens import venda_eliteens

from . import cliente, servicos
from .models import PreCadastroEliteens
from .para_testes import CHAVE, ComEliteensFalso

ROTA = "/api/venda/eliteens/pre-cadastro"
PROTOCOLO = "ELT-261210312345"
Situacao = PreCadastroEliteens.Situacao

JOVEM = {"nome": "Caio Fagundes Albuquerque", "nascimento": "2011-03-15", "email": "caio.albuquerque@exemplo.invalid"}
CONTRATANTE_PF = {"nome": "Renata Fagundes Albuquerque", "whatsapp": "48998761234",
                  "email": "renata.albuquerque@exemplo.invalid"}
RESPONSAVEL_PJ = {"nome": "Marcos Fagundes Albuquerque", "whatsapp": "48991237654",
                  "email": "marcos.albuquerque@exemplo.invalid"}
EMPRESA = {"cnpj": "46821357000131", "nome": "Oficina Lume Educação Ltda"}


def pre_pf(protocolo=PROTOCOLO, **mudancas):
    """O `preCadastroDoEliteens` da tela, contratante pessoa física."""
    dados = {
        **JOVEM,
        "responsavel": dict(CONTRATANTE_PF),
        "empresa": None,
        "origem": "pro",
        "modalidade": "completa",
        "inicio": "2027-02-01",
        "turma": "ELT-2026-12",
        "numero_venda": protocolo,
    }
    dados.update(mudancas)
    return dados


def pre_pj(protocolo=PROTOCOLO, **mudancas):
    """Com a empresa contratando: o responsável é o informado na etapa Participante."""
    return pre_pf(protocolo, responsavel=dict(RESPONSAVEL_PJ), empresa=dict(EMPRESA),
                  origem="externo", modalidade="presencial", **mudancas)


class Base(ComEliteensFalso, TestCase):
    def setUp(self):
        super().setUp()
        # Os tetos por pessoa contam no cache, e o id da pessoa se repete entre testes.
        cache.clear()
        self.consultor = User.objects.create_user(
            username="carla.consultora@exemplo.invalid", email="carla.consultora@exemplo.invalid",
            first_name="Carla", last_name="Consultora",
        )
        # O Eliteens não pergunta nada ao Conecta, nem no pré-cadastro.
        conecta = mock.patch("apps.casais.servicos.conecta.cliente_ativo",
                             side_effect=AssertionError("o Eliteens não pergunta ao Conecta"))
        conecta.start()
        self.addCleanup(conecta.stop)

    def comprovante(self, protocolo=PROTOCOLO, validado=True, **venda):
        """O token, e, como no caminho normal, já validado pelo n8n (consumido)."""
        resposta = emite_comprovante(venda_eliteens(protocolo=protocolo, **venda), vendedor=self.consultor)
        self.assertEqual(resposta.status_code, 200, resposta.content)
        token = resposta.json()["comprovante"]
        if validado:
            ComprovanteVenda.objects.filter(pk=token.split(".")[0]).update(consumido_em=timezone.now())
        return token

    def envia(self, pre, comprovante, usuario=None):
        return cliente_logado(usuario or self.consultor).post(
            ROTA, {"comprovante": comprovante, "pre_cadastro": pre}, format="json",
        )

    def assertNadaGravado(self):
        self.assertFalse(PreCadastroEliteens.objects.exists())
        self.assertEqual(self.recebidas, [])

    def envelhece(self, minutos=5):
        """A linha criada há `minutos`: o reenvio só pega a que a rota já tentou."""
        PreCadastroEliteens.objects.update(criado_em=timezone.now() - datetime.timedelta(minutes=minutos))

    def reenvia(self, *argumentos):
        saida, erros = io.StringIO(), io.StringIO()
        call_command("reenviar_pre_cadastros_eliteens", *argumentos, stdout=saida, stderr=erros)
        return saida.getvalue(), erros.getvalue()


class EnvioTest(Base):
    def test_pf_com_comprovante_valido_e_201_fica_enviado_com_o_corpo_do_contrato(self):
        token = self.comprovante()
        resposta = self.envia(pre_pf(), token)

        self.assertEqual(resposta.status_code, 201, resposta.content)
        self.assertEqual(resposta.json(), {"protocolo": PROTOCOLO, "situacao": "enviado"})
        self.assertEqual(resposta["Cache-Control"], "no-store")
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas, pre.ultimo_erro, pre.id_no_eliteens),
                         (Situacao.ENVIADO, 1, "", 1))
        self.assertIsNotNone(pre.enviado_em)

        [pedido] = self.recebidas
        self.assertEqual(pedido["metodo"], "POST")
        self.assertEqual(pedido["caminho"], "/api/integracoes/lobby/pre-cadastros/")
        self.assertEqual(pedido["cabecalhos"]["authorization"], f"Chave {CHAVE}")
        self.assertEqual(pedido["cabecalhos"]["user-agent"], "Lobby/1.0")
        self.assertEqual(pedido["cabecalhos"]["content-type"], "application/json")
        emitido = ComprovanteVenda.objects.get().emitido_em
        esperado = {
            "numero_venda": PROTOCOLO,
            "vendido_em": timezone.localtime(emitido).isoformat(timespec="seconds"),
            "consultor": {"nome": "Carla Consultora", "email": "carla.consultora@exemplo.invalid"},
            "aluno": JOVEM,
            # Na PF, o responsável é o contratante.
            "responsavel": CONTRATANTE_PF,
            "empresa": None,
            "origem": "pro",
            "modalidade": "completa",
            "turma": "ELT-2026-12",
            "inicio": "2027-02-01",
            "pagamento": {"forma": "boleto", "qtd_parcelas": 12, "valor_parcela": 547, "valor_total": 6564},
        }
        self.assertEqual(pedido["corpo"], esperado)
        self.assertEqual(list(pedido["corpo"]), list(esperado))
        # Recebido pelo Eliteens, o dado do menor sai do Lobby.
        self.assertEqual(pre.corpo, {})
        self.assertEqual(pre.comprovante, ComprovanteVenda.objects.get().pk)
        # A data com o fuso de Brasília, como o contrato pede.
        self.assertRegex(pedido["corpo"]["vendido_em"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$")
        texto = json.dumps(pedido["corpo"]).lower()
        self.assertNotIn("cpf", texto)
        self.assertNotIn("endereco", texto)

    def test_pj_leva_o_responsavel_informado_e_a_empresa(self):
        token = self.comprovante()
        resposta = self.envia(pre_pj(), token)

        self.assertEqual(resposta.status_code, 201, resposta.content)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ENVIADO)
        [pedido] = self.recebidas
        corpo = pedido["corpo"]
        self.assertEqual(corpo["responsavel"], RESPONSAVEL_PJ)
        self.assertEqual(corpo["empresa"], EMPRESA)
        self.assertEqual((corpo["origem"], corpo["modalidade"]), ("externo", "presencial"))
        self.assertEqual(corpo["aluno"], JOVEM)
        self.assertEqual(pedido["cabecalhos"]["authorization"], f"Chave {CHAVE}")
        self.assertEqual(pedido["cabecalhos"]["user-agent"], "Lobby/1.0")
        texto = json.dumps(corpo).lower()
        self.assertNotIn("cpf", texto)
        self.assertNotIn("endereco", texto)

    def test_o_pagamento_e_o_do_comprovante_e_cpf_e_endereco_da_tela_nao_vao(self):
        """O navegador mandando pagamento, CPF e endereço a mais: nada disso passa."""
        token = self.comprovante(modalidade="a_vista", forma="pix", parcelas=1, valor_parcela=4990.5, total=4990.5)
        pre = pre_pf(
            cpf="83650790890", endereco={"logradouro": "Rua das Acácias"},
            pagamento={"forma": "cartao", "qtd_parcelas": 12, "valor_parcela": 1, "valor_total": 12},
            responsavel={**CONTRATANTE_PF, "cpf": "70693198869", "endereco": "Rua das Acácias, 210"},
        )
        pre["aluno"] = {"cpf": "83650790890", "rg": "4.123.456", "endereco": "x"}
        resposta = self.envia(pre, token)

        self.assertEqual(resposta.status_code, 201, resposta.content)
        corpo = self.recebidas[0]["corpo"]
        self.assertEqual(corpo["pagamento"],
                         {"forma": "pix", "qtd_parcelas": 1, "valor_parcela": 4990.5, "valor_total": 4990.5})
        self.assertEqual(corpo["aluno"], JOVEM)
        self.assertEqual(corpo["responsavel"], CONTRATANTE_PF)
        texto = json.dumps(corpo).lower()
        for proibido in ("cpf", "endereco", "rg", "83650790890", "70693198869", "acácias", "acacias"):
            self.assertNotIn(proibido, texto)

    def test_o_consultor_e_o_da_sessao(self):
        """O nome e o e-mail de quem está logado, e não o que a tela mandar."""
        token = self.comprovante()
        sem_nome = User.objects.create_user(username="dora@exemplo.invalid", email="dora@exemplo.invalid")
        self.envia(pre_pf(consultor={"nome": "Outra Pessoa", "email": "outra@exemplo.invalid"}), token, sem_nome)
        self.assertEqual(self.recebidas[0]["corpo"]["consultor"],
                         {"nome": "dora@exemplo.invalid", "email": "dora@exemplo.invalid"})

    def test_sem_sessao_401_e_nada_gravado(self):
        token = self.comprovante()
        resposta = APIClient().post(ROTA, {"comprovante": token, "pre_cadastro": pre_pf()}, format="json")
        self.assertEqual(resposta.status_code, 401)
        self.assertNadaGravado()


class ComprovanteTest(Base):
    def assertRecusado(self, resposta):
        self.assertEqual(resposta.status_code, 403, resposta.content)
        self.assertEqual(resposta.json(), {"erro": "O comprovante não é desta venda."})
        self.assertNadaGravado()

    def test_comprovante_de_outra_venda(self):
        token = self.comprovante(protocolo="ELT-261210399999")
        self.assertRecusado(self.envia(pre_pf(), token))

    def test_comprovante_de_outro_fluxo(self):
        resposta = emite_comprovante(venda_de_tabela(protocolo=PROTOCOLO), vendedor=self.consultor)
        self.assertEqual(resposta.status_code, 200, resposta.content)
        self.assertRecusado(self.envia(pre_pf(), resposta.json()["comprovante"]))

    def test_comprovante_adulterado(self):
        token = self.comprovante()
        identificador, _, assinatura = token.partition(".")
        trocada = ("0" if assinatura[-1] != "0" else "1")
        self.assertRecusado(self.envia(pre_pf(), f"{identificador}.{assinatura[:-1]}{trocada}"))

    def test_comprovante_de_outro_servidor(self):
        """Assinado com outra SECRET_KEY: a assinatura não confere aqui."""
        with override_settings(SECRET_KEY="outra-chave-de-outro-servidor-0123456789"):
            token = self.comprovante()
        self.assertRecusado(self.envia(pre_pf(), token))

    def test_comprovante_ausente_desconhecido_ou_sem_forma(self):
        for token in (None, "", "sem-ponto", "x.y", "00000000-0000-0000-0000-000000000000.abc", 123, ["a"]):
            with self.subTest(token=token):
                self.assertRecusado(self.envia(pre_pf(), token))

    def test_numero_da_venda_que_nao_e_texto(self):
        token = self.comprovante()
        self.assertRecusado(self.envia(pre_pf(protocolo=None), token))

    def test_o_comprovante_ja_consumido_pelo_n8n_vale(self):
        """A tela chama depois do n8n, que já consumiu o comprovante na validação."""
        token = self.comprovante()
        self.assertIsNotNone(ComprovanteVenda.objects.get().consumido_em)
        with self.assertNoLogs("apps.eliteens.servicos", level="WARNING"):
            self.assertEqual(self.envia(pre_pf(), token).status_code, 201)

    def test_o_comprovante_que_o_n8n_nao_validou_passa_com_aviso_no_log(self):
        """O contrato pede só assinatura, fluxo e protocolo; o rastro fica no log."""
        token = self.comprovante(validado=False)
        with self.assertLogs("apps.eliteens.servicos", level="WARNING") as logs:
            resposta = self.envia(pre_pf(), token)
        self.assertEqual(resposta.status_code, 201, resposta.content)
        [aviso] = logs.output
        self.assertIn(PROTOCOLO, aviso)
        self.assertIn("não passou pela validação do n8n", aviso)
        self.assertIn(f"Sessão de {self.consultor.pk}", aviso)
        for dado in (JOVEM["nome"], JOVEM["email"]):
            self.assertNotIn(dado, aviso)


class FormaTest(Base):
    def assertForaDaForma(self, pre, campos):
        resposta = self.envia(pre, self.comprovante())
        self.assertEqual(resposta.status_code, 400, resposta.content)
        self.assertEqual(resposta.json()["campos"], campos)
        self.assertNadaGravado()
        ComprovanteVenda.objects.all().delete()

    def test_o_que_falta_ou_vem_errado_e_recusado_sem_gravar(self):
        self.assertForaDaForma(pre_pf(responsavel=None), ["responsavel"])
        self.assertForaDaForma(pre_pf(nome="  "), ["nome"])
        self.assertForaDaForma(pre_pf(nascimento="15/03/2011"), ["nascimento"])
        self.assertForaDaForma(pre_pf(nascimento="2011-02-30"), ["nascimento"])
        self.assertForaDaForma(pre_pf(origem="evo"), ["origem"])
        self.assertForaDaForma(pre_pf(modalidade="hibrida"), ["modalidade"])
        self.assertForaDaForma(pre_pf(turma="ELT-2026-13"), ["turma"])
        self.assertForaDaForma(pre_pf(inicio=""), ["inicio"])
        self.assertForaDaForma(pre_pf(email=["x"]), ["email"])
        self.assertForaDaForma(pre_pf(nome="x" * 121), ["nome"])
        self.assertForaDaForma(pre_pf(empresa={"cnpj": "", "nome": "Oficina"}), ["empresa.cnpj"])
        self.assertForaDaForma(pre_pf(empresa="46821357000131"), ["empresa"])

    def test_corpo_sem_o_pre_cadastro(self):
        token = self.comprovante()
        resposta = cliente_logado(self.consultor).post(ROTA, {"comprovante": token}, format="json")
        self.assertEqual(resposta.status_code, 400)
        self.assertNadaGravado()
        resposta = cliente_logado(self.consultor).post(ROTA, [1, 2], format="json")
        self.assertEqual(resposta.status_code, 400)


class RepetidoTest(Base):
    def test_o_mesmo_protocolo_duas_vezes_e_uma_linha_e_um_post(self):
        token = self.comprovante()
        primeira = self.envia(pre_pf(), token)
        segunda = self.envia(pre_pf(), token)

        self.assertEqual(primeira.status_code, 201)
        self.assertEqual(segunda.status_code, 200)
        self.assertEqual(segunda.json(), {"protocolo": PROTOCOLO, "situacao": "enviado"})
        self.assertEqual(PreCadastroEliteens.objects.count(), 1)
        self.assertEqual(len(self.recebidas), 1)

    def test_repetido_com_o_primeiro_pendente_tambem_nao_faz_outro_post(self):
        """Quem cuida do pendente é o reenvio, e não a tela repetindo."""
        self.responde(503, {"erro": "integracao_desligada", "mensagem": "x"})
        token = self.comprovante()
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.envia(pre_pf(), token)
        self.responde(None, None)
        # A tela repetindo (o mesmo comprovante), com dados mudados: vale o primeiro.
        outra = self.envia(pre_pf(nome="Outro Nome"), token)
        self.assertEqual(outra.status_code, 200)
        self.assertEqual(outra.json()["situacao"], "pendente_envio")
        self.assertEqual(len(self.recebidas), 1)
        self.assertEqual(PreCadastroEliteens.objects.get().corpo["aluno"]["nome"], JOVEM["nome"])

    def test_outra_venda_com_o_mesmo_numero_recebe_409_e_nao_cala_a_primeira(self):
        """Os cinco dígitos sorteados coincidiram: outro comprovante, outra venda."""
        self.envia(pre_pf(), self.comprovante())
        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            resposta = self.envia(pre_pf(nome="Outro Aluno da Silva"), self.comprovante())
        self.assertEqual(resposta.status_code, 409)
        self.assertEqual(resposta["Cache-Control"], "no-store")
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual(pre.situacao, Situacao.ENVIADO)
        self.assertEqual(len(self.recebidas), 1)
        self.assertIn(PROTOCOLO, logs.output[0])
        self.assertNotIn("Outro Aluno", logs.output[0])

    def test_dois_pedidos_juntos_da_mesma_venda_um_post(self):
        """A corrida: o segundo não acha a linha, bate no índice único e acha."""
        token = self.comprovante()
        PreCadastroEliteens.objects.create(
            protocolo=PROTOCOLO, comprovante=ComprovanteVenda.objects.get().pk, corpo={"x": 1},
        )
        real = servicos._gravado
        with mock.patch.object(servicos, "_gravado", side_effect=[None, real(PROTOCOLO)]):
            resposta = self.envia(pre_pf(), token)
        self.assertEqual(resposta.status_code, 200, resposta.content)
        self.assertEqual(resposta.json()["situacao"], "pendente_envio")
        self.assertEqual(PreCadastroEliteens.objects.count(), 1)
        self.assertEqual(self.recebidas, [])

    def test_a_corrida_com_outra_venda_tambem_e_409(self):
        token = self.comprovante()
        PreCadastroEliteens.objects.create(protocolo=PROTOCOLO, comprovante=uuid.uuid4(), corpo={"x": 1})
        real = servicos._gravado
        with mock.patch.object(servicos, "_gravado", side_effect=[None, real(PROTOCOLO)]), \
                self.assertLogs("apps.eliteens.servicos", level="ERROR"):
            resposta = self.envia(pre_pf(), token)
        self.assertEqual(resposta.status_code, 409)
        self.assertEqual(self.recebidas, [])

    def test_o_repetido_ainda_confere_o_comprovante(self):
        self.envia(pre_pf(), self.comprovante())
        resposta = self.envia(pre_pf(), "x.y")
        self.assertEqual(resposta.status_code, 403)


class RespostasDoEliteensTest(Base):
    def registra(self, pre=None):
        resposta = self.envia(pre or pre_pf(), self.comprovante())
        self.assertEqual(resposta.status_code, 201, resposta.content)
        return PreCadastroEliteens.objects.get(), resposta.json()["situacao"]

    def test_200_do_numero_repetido_la_tambem_e_enviado(self):
        self.responde(200, {"id": 42})
        pre, situacao = self.registra()
        self.assertEqual((situacao, pre.situacao, pre.id_no_eliteens), ("enviado", "enviado", 42))

    def test_2xx_sem_o_id_do_contrato_fica_pendente(self):
        """Talvez nem seja o Eliteens (a URL errada): `enviado` é final, então não."""
        for status, corpo in ((201, {}), (200, b"<html>ok</html>"), (201, {"id": "abc"})):
            with self.subTest(status=status, corpo=corpo):
                PreCadastroEliteens.objects.all().delete()
                ComprovanteVenda.objects.all().delete()
                self.responde(status, corpo)
                with self.assertLogs("apps.eliteens.cliente", level="WARNING"):
                    pre, situacao = self.registra()
                self.assertEqual((situacao, pre.tentativas), ("pendente_envio", 1))
                self.assertEqual(pre.ultimo_erro, f"HTTP {status} sem o id do contrato (confira a ELITEENS_URL)")
                self.assertNotEqual(pre.corpo, {})

    def test_408_e_429_ficam_pendentes(self):
        for status in (408, 429):
            with self.subTest(status=status):
                PreCadastroEliteens.objects.all().delete()
                ComprovanteVenda.objects.all().delete()
                self.responde(status, {"erro": "devagar", "mensagem": "x"})
                with self.assertLogs("apps.eliteens.cliente", level="WARNING"):
                    pre, situacao = self.registra()
                self.assertEqual((situacao, pre.ultimo_erro), ("pendente_envio", f"HTTP {status} devagar"))

    def test_503_fica_pendente(self):
        self.responde(503, {"erro": "integracao_desligada", "mensagem": "A integração com o Lobby está desligada."})
        with self.assertLogs("apps.eliteens.cliente", level="WARNING"):
            pre, situacao = self.registra()
        self.assertEqual((situacao, pre.situacao, pre.tentativas), ("pendente_envio", Situacao.PENDENTE_ENVIO, 1))
        self.assertEqual(pre.ultimo_erro, "HTTP 503 integracao_desligada")
        self.assertIsNone(pre.enviado_em)

    def test_lento_fica_pendente(self):
        self.demora(1)
        with mock.patch.object(cliente, "TIMEOUT", 0.3), self.assertLogs("apps.eliteens.cliente", level="WARNING"):
            pre, situacao = self.registra()
        self.assertEqual(situacao, "pendente_envio")
        self.assertIn("sem resposta do Eliteens", pre.ultimo_erro)

    def test_rede_fora_fica_pendente(self):
        with override_settings(ELITEENS_URL="http://127.0.0.1:9"):
            pre, situacao = self.registra()
        self.assertEqual((situacao, pre.tentativas), ("pendente_envio", 1))
        self.assertIn("sem resposta do Eliteens", pre.ultimo_erro)

    def test_400_vira_erro_com_os_campos_e_sem_os_valores(self):
        self.responde(400, {"erro": "dados_invalidos", "mensagem": "Confira os campos.",
                            "campos": {"aluno.email": "Informe um e-mail válido.", "responsavel.whatsapp": "x"}})
        with self.assertLogs("apps.eliteens.cliente", level="ERROR") as logs:
            pre, situacao = self.registra()
        self.assertEqual((situacao, pre.situacao), ("erro", Situacao.ERRO))
        self.assertEqual(pre.ultimo_erro, "HTTP 400 dados_invalidos: aluno.email, responsavel.whatsapp")
        # Dado de menor não vai ao log.
        for log in logs.output:
            for dado in (JOVEM["nome"], JOVEM["email"], CONTRATANTE_PF["whatsapp"], "Caio"):
                self.assertNotIn(dado, log)

    def test_401_413_e_outro_4xx_viram_erro(self):
        for status, corpo, motivo in (
            (401, {"erro": "chave_invalida", "mensagem": "x"}, "HTTP 401 chave_invalida"),
            (413, {"erro": "corpo_grande", "mensagem": "x"}, "HTTP 413 corpo_grande"),
            (404, b"<html>Not Found</html>", "HTTP 404"),
        ):
            with self.subTest(status=status):
                PreCadastroEliteens.objects.all().delete()
                ComprovanteVenda.objects.all().delete()
                self.responde(status, corpo)
                with self.assertLogs("apps.eliteens.cliente", level="ERROR"):
                    pre, situacao = self.registra()
                self.assertEqual((situacao, pre.ultimo_erro), ("erro", motivo))

    def test_a_chave_errada_e_o_401_do_contrato(self):
        with override_settings(ELITEENS_INTEGRACAO_CHAVE="outra-chave-qualquer-0123456789abcdef"):
            with self.assertLogs("apps.eliteens.cliente", level="ERROR") as logs:
                pre, situacao = self.registra()
        self.assertEqual((situacao, pre.ultimo_erro), ("erro", "HTTP 401 chave_invalida"))
        self.assertNotIn("outra-chave-qualquer", " ".join(logs.output))

    def test_redirecionamento_nao_e_seguido(self):
        self.responde(302, b"")
        with self.assertLogs("apps.eliteens.cliente", level="ERROR"):
            pre, situacao = self.registra()
        self.assertEqual(situacao, "erro")
        self.assertIn("redirecionamento", pre.ultimo_erro)
        self.assertEqual(len(self.recebidas), 1)

    def test_sem_url_ou_sem_chave_grava_pendente_com_aviso_e_nao_tenta(self):
        for configuracao in ({"ELITEENS_URL": ""}, {"ELITEENS_INTEGRACAO_CHAVE": ""},
                             {"ELITEENS_URL": "http://eliteens.exemplo.invalid"}):
            with self.subTest(configuracao=configuracao):
                PreCadastroEliteens.objects.all().delete()
                ComprovanteVenda.objects.all().delete()
                with override_settings(**configuracao), self.assertLogs("apps.eliteens", level="WARNING") as logs:
                    pre, situacao = self.registra()
                self.assertEqual((situacao, pre.situacao, pre.tentativas), ("pendente_envio", "pendente_envio", 0))
                self.assertIn("ELITEENS_URL", pre.ultimo_erro)
                self.assertTrue(any("pendente de envio" in log for log in logs.output))
                self.assertEqual(self.recebidas, [])


class ReenvioTest(Base):
    def registra_com(self, status, corpo, protocolo=PROTOCOLO):
        self.responde(status, corpo)
        resposta = self.envia(pre_pf(protocolo=protocolo), self.comprovante(protocolo=protocolo))
        self.assertEqual(resposta.status_code, 201, resposta.content)
        self.responde(None, None)

    def test_503_depois_201_pelo_comando(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "integracao_desligada", "mensagem": "x"})
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.PENDENTE_ENVIO)
        self.envelhece()

        saida, _ = self.reenvia()

        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas, pre.ultimo_erro), (Situacao.ENVIADO, 2, ""))
        self.assertIsNotNone(pre.enviado_em)
        self.assertEqual(len(self.recebidas), 2)
        # O reenvio manda o mesmo corpo, gravado na primeira vez.
        self.assertEqual(self.recebidas[1]["corpo"], self.recebidas[0]["corpo"])
        self.assertEqual(pre.corpo, {})
        self.assertEqual(self.recebidas[1]["cabecalhos"]["user-agent"], "Lobby/1.0")
        self.assertIn("1 enviado(s), 0 ainda pendente(s), 0 com erro", saida)

    def test_400_vira_erro_e_o_comando_nao_o_reenvia(self):
        with self.assertLogs("apps.eliteens", level="ERROR"):
            self.registra_com(400, {"erro": "dados_invalidos", "mensagem": "x", "campos": {"aluno.nascimento": "x"}})
        self.envelhece()
        saida, _ = self.reenvia()
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas), (Situacao.ERRO, 1))
        self.assertEqual(pre.ultimo_erro, "HTTP 400 dados_invalidos: aluno.nascimento")
        self.assertEqual(len(self.recebidas), 1)
        self.assertIn("0 enviado(s), 0 ainda pendente(s), 0 com erro", saida)

    def test_incluir_erros_reenvia_o_401_depois_de_corrigir_a_chave(self):
        with override_settings(ELITEENS_INTEGRACAO_CHAVE="chave-trocada-por-engano-0123456789abcdef"):
            with self.assertLogs("apps.eliteens", level="ERROR"):
                self.registra_com(None, None)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ERRO)
        self.envelhece()
        # Sem a opção, o erro fica.
        self.reenvia()
        self.assertEqual(len(self.recebidas), 1)
        saida, _ = self.reenvia("--incluir-erros")
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas), (Situacao.ENVIADO, 2))
        self.assertEqual(len(self.recebidas), 2)
        self.assertIn(f"{PROTOCOLO}: enviado", saida)

    def test_incluir_erros_deixa_de_fora_o_erro_de_dado_e_o_protocolo_o_escolhe(self):
        """O 400 a coordenação cadastra à mão: o `--incluir-erros` de outro caso
        não o manda de novo. Só pelo número, de propósito."""
        outro = "ELT-261210300002"
        with self.assertLogs("apps.eliteens", level="ERROR"):
            self.registra_com(400, {"erro": "dados_invalidos", "mensagem": "x", "campos": {"aluno.nascimento": "x"}})
            self.registra_com(413, {"erro": "corpo_grande", "mensagem": "x"}, protocolo="ELT-261210300003")
            with override_settings(ELITEENS_INTEGRACAO_CHAVE="chave-trocada-por-engano-0123456789abcdef"):
                self.registra_com(None, None, protocolo=outro)
        self.envelhece()
        self.assertEqual(PreCadastroEliteens.objects.filter(situacao=Situacao.ERRO).count(), 3)

        saida, _ = self.reenvia("--incluir-erros")
        self.assertEqual([r["corpo"]["numero_venda"] for r in self.recebidas[3:]], [outro])
        self.assertIn("1 enviado(s), 0 ainda pendente(s), 0 com erro", saida)
        self.assertEqual(PreCadastroEliteens.objects.get(protocolo=PROTOCOLO).situacao, Situacao.ERRO)

        saida, erros = self.reenvia("--protocolo", PROTOCOLO, "--protocolo", outro, "--protocolo", "ELT-261210399999")
        self.assertEqual([r["corpo"]["numero_venda"] for r in self.recebidas[4:]], [PROTOCOLO])
        self.assertEqual(PreCadastroEliteens.objects.get(protocolo=PROTOCOLO).situacao, Situacao.ENVIADO)
        self.assertIn(f"{outro}: não tentado", erros)
        self.assertIn("ELT-261210399999: não tentado", erros)

    def test_a_linha_recem_criada_fica_para_o_proximo(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "x", "mensagem": "x"})
        self.reenvia()
        self.assertEqual(len(self.recebidas), 1)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.PENDENTE_ENVIO)

    def test_o_teto_de_tentativas_vira_erro(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "x", "mensagem": "x"})
        self.envelhece()
        self.responde(503, {"erro": "x", "mensagem": "x"})
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.reenvia("--teto", "3")
            self.reenvia("--teto", "3")
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas), (Situacao.ERRO, 3))
        self.assertIn("desistiu depois de 3 tentativas", pre.ultimo_erro)
        # No erro, o cron não o pega mais.
        self.reenvia("--teto", "3")
        self.assertEqual(len(self.recebidas), 3)

    def test_sem_configuracao_o_comando_avisa_e_nao_mexe_em_nada(self):
        with override_settings(ELITEENS_URL=""), self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(None, None)
        self.envelhece()
        with override_settings(ELITEENS_URL=""), self.assertLogs("apps.eliteens", level="WARNING"):
            _, erros = self.reenvia()
        self.assertIn("1 pendente(s) de envio esperando", erros)
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas), (Situacao.PENDENTE_ENVIO, 0))
        self.assertEqual(self.recebidas, [])
        # Configurado, o comando manda.
        self.reenvia()
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ENVIADO)

    def test_listar_nao_envia_e_nao_mostra_dado_da_venda(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "integracao_desligada", "mensagem": "x"})
            self.registra_com(400, {"erro": "dados_invalidos", "mensagem": "x", "campos": {"aluno.email": "x"}},
                              protocolo="ELT-261210300001")
        self.registra_com(201, {"id": 7}, protocolo="ELT-261210300002")
        self.envelhece()
        saida, _ = self.reenvia("--listar")
        self.assertIn(f"{PROTOCOLO}  pendente_envio  1 tentativa(s)", saida)
        self.assertIn("ELT-261210300001  erro  1 tentativa(s)", saida)
        self.assertNotIn("ELT-261210300002", saida)
        self.assertIn("1 pendente(s) de envio, 1 com erro, 1 enviado(s).", saida)
        self.assertNotIn(JOVEM["nome"], saida)
        self.assertEqual(len(self.recebidas), 3)

    def test_a_resposta_tardia_nao_desfaz_o_enviado(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "x", "mensagem": "x"})
        pre = PreCadastroEliteens.objects.get()
        PreCadastroEliteens.objects.update(situacao=Situacao.ENVIADO)
        self.responde(503, {"erro": "x", "mensagem": "x"})
        with self.assertLogs("apps.eliteens", level="WARNING"):
            servicos.tentar_enviar(pre)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ENVIADO)


class AdminTest(Base):
    def test_o_admin_nao_mostra_o_corpo(self):
        from django.contrib import admin

        modelo = admin.site._registry[PreCadastroEliteens]
        self.assertNotIn("corpo", modelo.fields)
        self.assertNotIn("corpo", modelo.list_display)
        self.assertFalse(modelo.has_change_permission(None))
