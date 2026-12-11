"""
O pré-cadastro do Eliteens pelo servidor (TSK-1850), com o link da ficha do
participante reservado antes do n8n (TSK-1866), contra o Eliteens falso no
loopback (`para_testes.py`): nada sai para o de verdade.

O "Como confirmo" 3 e 4 da TSK-1866:
3. reservar duas vezes o mesmo protocolo devolve o mesmo `ficha_url`; o
   comprovante de outra venda é recusado sem gravar nada;
4. o n8n aceitou (o comprovante consumido), a reserva é confirmada, e o
   Eliteens responde 201: o corpo é o contrato novo (o aluno só com o nome, o
   contratante, `ficha.token` igual ao da reserva) e o token é apagado depois
   do 201; e a venda bloqueada fica `reservado`, sem ir ao Eliteens.

E o que vinha da TSK-1850, no caminho novo:
- o comprovante de outra venda, de outro fluxo ou adulterado é recusado, e
  nada muda (nem vai ao Eliteens);
- o 503 deixa pendente, e o comando o manda (com o mesmo token) quando o
  Eliteens volta; o 400 vira `erro`, com o motivo, e o comando não o reenvia;
- a mesma confirmação duas vezes: uma linha, um POST (e outra venda que sorteou
  o mesmo número recebe 409, sem calar a primeira).

Depois de `enviado`, o corpo e o token saem da linha.

Pessoas, e-mails e CNPJs são inventados (domínio exemplo.invalid; CNPJ de dígito
válido).
"""
import datetime
import io
import json
import re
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
ROTA_DA_FICHA = "/api/venda/eliteens/ficha"
PROTOCOLO = "ELT-261210312345"
# O id do atendimento que a tela sorteia a cada venda (`idDoAtendimentoEliteens`).
ATENDIMENTO = "0f1e2d3c4b5a69788796a5b4c3d2e1f0"
OUTRO_ATENDIMENTO = "aa11bb22cc33dd44ee55ff6677889900"
Situacao = PreCadastroEliteens.Situacao

JOVEM = "Caio Fagundes Albuquerque"
ENDERECO = "Rua das Acácias, 210 - Apto 302 - Centro - Florianópolis/SC - 88010-400"
CONTRATANTE_PF = {
    "tipo": "PF", "nome": "Renata Fagundes Albuquerque", "endereco": ENDERECO,
    "telefone": "48998761234", "email": "renata.albuquerque@exemplo.invalid",
}
EMPRESA = {"cnpj": "46821357000131", "nome": "Oficina Lume Educação Ltda"}
CONTRATANTE_PJ = {
    "tipo": "PJ", "nome": EMPRESA["nome"],
    "endereco": "Rua Felipe Schmidt, 515 - Sala 702 - Centro - Florianópolis/SC - 88010-001",
}
TOKEN = re.compile(r"[A-Za-z0-9_-]{43}")


def pre_pf(protocolo=PROTOCOLO, **mudancas):
    """O `preCadastroDoEliteens` da tela (TSK-1866), contratante pessoa física."""
    dados = {
        "nome": JOVEM,
        "contratante": dict(CONTRATANTE_PF),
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
    """Com a empresa contratando: a razão social e a empresa."""
    dados = {"contratante": dict(CONTRATANTE_PJ), "empresa": dict(EMPRESA),
             "origem": "externo", "modalidade": "presencial"}
    dados.update(mudancas)
    return pre_pf(protocolo, **dados)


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

    def comprovante(self, protocolo=PROTOCOLO, usuario=None, **venda):
        """O token do comprovante do *Finalizar*, ainda não validado pelo n8n."""
        resposta = emite_comprovante(venda_eliteens(protocolo=protocolo, **venda), vendedor=usuario or self.consultor)
        self.assertEqual(resposta.status_code, 200, resposta.content)
        return resposta.json()["comprovante"]

    def validado(self, token):
        """O n8n validou (consumiu) o comprovante, como no caminho normal."""
        ComprovanteVenda.objects.filter(pk=token.split(".")[0]).update(consumido_em=timezone.now())
        return token

    def reserva(self, comprovante, protocolo=PROTOCOLO, usuario=None, atendimento=ATENDIMENTO):
        corpo = {"comprovante": comprovante, "numero_venda": protocolo}
        if atendimento is not None:
            corpo["atendimento"] = atendimento
        return cliente_logado(usuario or self.consultor).post(ROTA_DA_FICHA, corpo, format="json")

    def reservado(self, protocolo=PROTOCOLO, usuario=None, atendimento=ATENDIMENTO, **venda):
        """Um comprovante novo e a reserva com ele (201 ou 200). Devolve o token do comprovante."""
        token = self.comprovante(protocolo, usuario, **venda)
        resposta = self.reserva(token, protocolo, usuario, atendimento)
        self.assertIn(resposta.status_code, (200, 201), resposta.content)
        return token

    def envia(self, pre, comprovante, usuario=None):
        return cliente_logado(usuario or self.consultor).post(
            ROTA, {"comprovante": comprovante, "pre_cadastro": pre}, format="json",
        )

    def vende(self, pre=None, protocolo=PROTOCOLO, **venda):
        """O caminho inteiro: reserva, o n8n valida, e a tela confirma."""
        token = self.validado(self.reservado(protocolo, **venda))
        return self.envia(pre or pre_pf(protocolo=protocolo), token)

    def assertNadaGravado(self):
        self.assertFalse(PreCadastroEliteens.objects.exists())
        self.assertEqual(self.recebidas, [])

    def assertSoAReserva(self):
        """A reserva ficou como estava: sem corpo, sem envio, com o token."""
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.corpo, pre.tentativas), (Situacao.RESERVADO, {}, 0))
        self.assertRegex(pre.ficha_token, TOKEN)
        self.assertEqual(self.recebidas, [])

    def envelhece(self, minutos=5):
        """A linha criada (e mexida) há `minutos`: o reenvio só pega a que a rota já tentou."""
        antes = timezone.now() - datetime.timedelta(minutes=minutos)
        PreCadastroEliteens.objects.update(criado_em=antes, atualizado_em=antes)

    def reenvia(self, *argumentos):
        saida, erros = io.StringIO(), io.StringIO()
        call_command("reenviar_pre_cadastros_eliteens", *argumentos, stdout=saida, stderr=erros)
        return saida.getvalue(), erros.getvalue()


class ReservaTest(Base):
    def test_a_reserva_devolve_o_link_da_ficha_com_o_token_e_a_validade(self):
        token = self.comprovante()
        resposta = self.reserva(token)

        self.assertEqual(resposta.status_code, 201, resposta.content)
        self.assertEqual(resposta["Cache-Control"], "no-store")
        dados = resposta.json()
        self.assertEqual(list(dados), ["protocolo", "ficha_url", "ficha_expira_em"])
        pre = PreCadastroEliteens.objects.get()
        # `secrets.token_urlsafe(32)`: 43 letras, que o Eliteens aceita (43 a 128).
        self.assertRegex(pre.ficha_token, TOKEN)
        self.assertEqual(dados["protocolo"], PROTOCOLO)
        self.assertEqual(dados["ficha_url"], f"{self.url_do_eliteens}/ficha/{pre.ficha_token}")
        # 30 dias a partir da venda (a emissão do comprovante), em Brasília.
        emitido = ComprovanteVenda.objects.get().emitido_em
        self.assertEqual(pre.ficha_expira_em, emitido + datetime.timedelta(days=30))
        self.assertEqual(dados["ficha_expira_em"],
                         timezone.localtime(emitido + datetime.timedelta(days=30)).isoformat(timespec="seconds"))
        self.assertRegex(dados["ficha_expira_em"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$")
        # Reservado, sem corpo, de quem reservou e com o comprovante desta venda;
        # nada vai ao Eliteens antes do n8n.
        self.assertEqual((pre.situacao, pre.corpo, pre.tentativas), (Situacao.RESERVADO, {}, 0))
        self.assertEqual(pre.reservado_por, self.consultor)
        self.assertEqual(pre.comprovante, ComprovanteVenda.objects.get().pk)
        self.assertEqual(self.recebidas, [])

    def test_o_mesmo_protocolo_devolve_sempre_o_mesmo_link(self):
        """O *Finalizar* repetido: o mesmo comprovante, ou um novo (a tela pede um a cada clique)."""
        primeiro = self.comprovante()
        a = self.reserva(primeiro)
        b = self.reserva(primeiro)
        segundo = self.comprovante()
        c = self.reserva(segundo)

        self.assertEqual([a.status_code, b.status_code, c.status_code], [201, 200, 200])
        self.assertEqual(a.json(), b.json())
        self.assertEqual(a.json(), c.json())
        pre = PreCadastroEliteens.objects.get()
        # O comprovante guardado é o do último Finalizar: é ele que vai ao n8n.
        # E a lista guarda os dois: o primeiro talvez também tenha chegado lá.
        self.assertEqual(str(pre.comprovante), segundo.split(".")[0])
        self.assertEqual(pre.comprovantes, [primeiro.split(".")[0], segundo.split(".")[0]])
        self.assertEqual(pre.atendimento, ATENDIMENTO)
        self.assertEqual(pre.situacao, Situacao.RESERVADO)
        self.assertEqual(self.recebidas, [])

    def test_outra_venda_da_mesma_pessoa_com_o_mesmo_numero_recebe_409_e_nao_o_link(self):
        """Duas vendas da mesma pessoa que sortearam o mesmo número (outro
        atendimento da tela), com a primeira ainda reservada (a confirmação se
        perdeu, ou a venda foi bloqueada): a segunda família não leva o link da
        primeira. O 409 faz a tela trocar o número."""
        primeira = self.reserva(self.comprovante()).json()
        token = self.comprovante()
        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            resposta = self.reserva(token, atendimento=OUTRO_ATENDIMENTO)

        self.assertEqual(resposta.status_code, 409, resposta.content)
        self.assertEqual(resposta.json()["motivo"], "numero_de_outra_venda")
        pre = PreCadastroEliteens.objects.get()
        self.assertNotIn(pre.ficha_token, resposta.content.decode())
        self.assertNotIn(pre.ficha_token, " ".join(logs.output))
        # Nada mudou na reserva da primeira venda.
        self.assertEqual((pre.atendimento, len(pre.comprovantes)), (ATENDIMENTO, 1))
        self.assertNotEqual(str(pre.comprovante), token.split(".")[0])
        self.assertEqual(self.reserva(self.comprovante()).json(), primeira)

    def test_sem_o_atendimento_ou_fora_da_forma_400_e_nada_gravado(self):
        token = self.comprovante()
        for atendimento in (None, "", "curto", "x" * 65, "com espaço 0123456789", 123, ["a" * 32]):
            with self.subTest(atendimento=atendimento), self.assertLogs("apps.eliteens", level="WARNING"):
                resposta = self.reserva(token, atendimento=atendimento)
                self.assertEqual(resposta.status_code, 400, resposta.content)
                self.assertEqual(resposta.json()["campos"], ["atendimento"])
        self.assertNadaGravado()

    def test_protocolos_diferentes_tem_links_diferentes(self):
        a = self.reserva(self.comprovante()).json()["ficha_url"]
        outro = "ELT-261210300002"
        b = self.reserva(self.comprovante(outro), outro).json()["ficha_url"]
        self.assertNotEqual(a, b)
        self.assertEqual(PreCadastroEliteens.objects.count(), 2)

    def assertRecusada(self, resposta):
        self.assertEqual(resposta.status_code, 403, resposta.content)
        self.assertEqual(resposta.json(), {"erro": "O comprovante não é desta venda."})
        self.assertNotIn("ficha", resposta.content.decode())
        self.assertNadaGravado()

    def test_comprovante_de_outra_venda_e_recusado_sem_gravar(self):
        token = self.comprovante(protocolo="ELT-261210399999")
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.assertRecusada(self.reserva(token))

    def test_comprovante_de_outro_fluxo_adulterado_de_outro_servidor_ou_sem_forma(self):
        tabela = emite_comprovante(venda_de_tabela(protocolo=PROTOCOLO), vendedor=self.consultor).json()["comprovante"]
        token = self.comprovante()
        identificador, _, assinatura = token.partition(".")
        adulterado = f"{identificador}.{assinatura[:-1]}{'0' if assinatura[-1] != '0' else '1'}"
        with override_settings(SECRET_KEY="outra-chave-de-outro-servidor-0123456789"):
            de_outro_servidor = self.comprovante()
        for comprovante in (tabela, adulterado, de_outro_servidor, None, "", "x.y", 123):
            with self.subTest(comprovante=comprovante), self.assertLogs("apps.eliteens", level="WARNING"):
                self.assertRecusada(self.reserva(comprovante))

    def test_numero_da_venda_ausente_ou_que_nao_e_texto(self):
        token = self.comprovante()
        for numero in (None, 123, ""):
            with self.subTest(numero=numero), self.assertLogs("apps.eliteens", level="WARNING"):
                self.assertRecusada(self.reserva(token, numero))

    def test_comprovante_vencido_e_recusado(self):
        """A reserva é do *Finalizar* de agora: o comprovante acabou de sair."""
        token = self.comprovante()
        ComprovanteVenda.objects.update(expira_em=timezone.now() - datetime.timedelta(seconds=1))
        with self.assertLogs("apps.eliteens", level="WARNING") as logs:
            self.assertRecusada(self.reserva(token))
        self.assertIn("vencido", logs.output[0])

    def test_outra_pessoa_com_o_mesmo_numero_recebe_409_e_nao_o_link(self):
        """Quem tem sessão emite comprovante para qualquer número: o link da
        ficha de uma família não vai ao contrato de outra."""
        primeira = self.reserva(self.comprovante()).json()
        outra_pessoa = User.objects.create_user(username="dora@exemplo.invalid", email="dora@exemplo.invalid")
        token = self.comprovante(usuario=outra_pessoa)
        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            resposta = self.reserva(token, usuario=outra_pessoa)

        self.assertEqual(resposta.status_code, 409, resposta.content)
        self.assertEqual(resposta.json(), {"erro": "Este número de contrato já é de outra venda.",
                                           "motivo": "numero_de_outra_venda"})
        pre = PreCadastroEliteens.objects.get()
        self.assertNotIn(pre.ficha_token, resposta.content.decode())
        self.assertNotIn(pre.ficha_token, " ".join(logs.output))
        self.assertEqual(str(pre.comprovante), ComprovanteVenda.objects.order_by("emitido_em").first().pk.__str__())
        self.assertEqual(pre.reservado_por, self.consultor)
        # A primeira pessoa continua com o mesmo link.
        self.assertEqual(self.reserva(self.comprovante()).json(), primeira)

    def test_a_venda_ja_confirmada_nao_e_reservada_de_novo(self):
        self.assertEqual(self.vende().status_code, 201)
        with self.assertLogs("apps.eliteens.servicos", level="ERROR"):
            resposta = self.reserva(self.comprovante())
        self.assertEqual(resposta.status_code, 409)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ENVIADO)

    def test_sem_eliteens_url_a_reserva_falha_com_erro_claro_e_nada_gravado(self):
        token = self.comprovante()
        # A consulta e o fragmento ficariam antes do `/ficha/<token>`, e o
        # usuário e a senha iriam no link à família: a URL é só o endereço base.
        for url in ("", "  ", "http://eliteens.exemplo.invalid", "nem-url", "https://eliteens.exemplo.invalid/?x=1",
                    "https://eliteens.exemplo.invalid#ancora", "https://eliteens.exemplo.invalid/?",
                    "https://usuario:senha@eliteens.exemplo.invalid", "https://usuario@eliteens.exemplo.invalid"):
            with self.subTest(url=url), override_settings(ELITEENS_URL=url), \
                    self.assertLogs("apps.eliteens", level="ERROR"):
                resposta = self.reserva(token)
                self.assertEqual(resposta.status_code, 503, resposta.content)
                self.assertIn("ELITEENS_URL", resposta.json()["erro"])
                self.assertIn("A venda não foi enviada", resposta.json()["erro"])
        self.assertNadaGravado()

    def test_sem_a_chave_a_reserva_funciona(self):
        """O link precisa só da URL; sem a chave, o envio fica pendente depois."""
        with override_settings(ELITEENS_INTEGRACAO_CHAVE=""):
            resposta = self.reserva(self.comprovante())
        self.assertEqual(resposta.status_code, 201, resposta.content)

    def test_passou_do_teto_de_tentativas_a_reserva_recusa_sem_descartar_comprovante(self):
        """Nenhum comprovante sai da lista (qualquer um pode ter chegado ao n8n):
        a tentativa a mais é recusada, e a venda não sai."""
        primeiro = self.reservado()
        cheios = [primeiro.split(".")[0]] + [str(uuid.uuid4()) for _ in range(servicos.MAX_COMPROVANTES_DA_RESERVA - 1)]
        PreCadastroEliteens.objects.update(comprovantes=cheios)
        token = self.comprovante()
        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            resposta = self.reserva(token)
        self.assertEqual(resposta.status_code, 422, resposta.content)
        self.assertIn("A venda não foi enviada", resposta.json()["erro"])
        pre = PreCadastroEliteens.objects.get()
        self.assertNotIn(pre.ficha_token, resposta.content.decode() + " ".join(logs.output))
        self.assertEqual((pre.comprovantes, str(pre.comprovante)), (cheios, primeiro.split(".")[0]))
        # Um comprovante que já está na lista continua valendo (nada novo a guardar).
        self.assertEqual(self.reserva(primeiro).status_code, 200)

    def test_a_barra_no_fim_da_url_nao_dobra(self):
        with override_settings(ELITEENS_URL=self.url_do_eliteens + "/"):
            url = self.reserva(self.comprovante()).json()["ficha_url"]
        self.assertTrue(url.startswith(f"{self.url_do_eliteens}/ficha/"), url)

    def test_sem_sessao_401_e_nada_gravado(self):
        token = self.comprovante()
        resposta = APIClient().post(ROTA_DA_FICHA, {"comprovante": token, "numero_venda": PROTOCOLO}, format="json")
        self.assertEqual(resposta.status_code, 401)
        self.assertNadaGravado()

    def test_corpo_que_nao_e_objeto(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            resposta = cliente_logado(self.consultor).post(ROTA_DA_FICHA, [1, 2], format="json")
        self.assertEqual(resposta.status_code, 400)
        self.assertNadaGravado()

    def test_duas_reservas_juntas_da_mesma_venda_um_link(self):
        """A corrida: a segunda não acha a linha, bate no índice único e acha."""
        token = self.comprovante()
        antes = uuid.uuid4()
        primeira = PreCadastroEliteens.objects.create(
            protocolo=PROTOCOLO, comprovante=antes, corpo={}, situacao=Situacao.RESERVADO,
            ficha_token="t" * 43, ficha_expira_em=timezone.now(), reservado_por=self.consultor,
            atendimento=ATENDIMENTO, comprovantes=[str(antes)],
        )
        real = servicos._gravado
        with mock.patch.object(servicos, "_gravado", side_effect=[None, real(PROTOCOLO)]):
            resposta = self.reserva(token)
        self.assertEqual(resposta.status_code, 200, resposta.content)
        self.assertEqual(resposta.json()["ficha_url"], f"{self.url_do_eliteens}/ficha/{'t' * 43}")
        primeira.refresh_from_db()
        self.assertEqual(str(primeira.comprovante), token.split(".")[0])
        self.assertEqual(PreCadastroEliteens.objects.count(), 1)


class EnvioTest(Base):
    def test_pf_reserva_confirmada_e_201_o_corpo_e_o_contrato_novo_e_o_token_sai(self):
        token = self.comprovante()
        ficha = self.reserva(token).json()
        reserva = PreCadastroEliteens.objects.get()
        token_da_ficha, validade = reserva.ficha_token, reserva.ficha_expira_em
        resposta = self.envia(pre_pf(), self.validado(token))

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
            # Do jovem, só o nome (TSK-1865): o resto a família preenche na ficha.
            "aluno": {"nome": JOVEM},
            "contratante": CONTRATANTE_PF,
            # O mesmo token e a mesma validade da reserva, que foram ao contrato.
            "ficha": {"token": token_da_ficha, "expira_em": ficha["ficha_expira_em"]},
            "empresa": None,
            "origem": "pro",
            "modalidade": "completa",
            "turma": "ELT-2026-12",
            "inicio": "2027-02-01",
            "pagamento": {"forma": "boleto", "qtd_parcelas": 12, "valor_parcela": 547, "valor_total": 6564},
        }
        self.assertEqual(pedido["corpo"], esperado)
        self.assertEqual(list(pedido["corpo"]), list(esperado))
        self.assertEqual(ficha["ficha_url"], f"{self.url_do_eliteens}/ficha/{pedido['corpo']['ficha']['token']}")
        # Na venda nova, o Eliteens não lê o responsável: ele nem vai.
        self.assertNotIn("responsavel", pedido["corpo"])
        # Recebido pelo Eliteens, o corpo e o token saem do Lobby; a validade fica.
        self.assertEqual((pre.corpo, pre.ficha_token), ({}, ""))
        self.assertEqual(pre.ficha_expira_em, validade)
        self.assertEqual(pre.comprovante, ComprovanteVenda.objects.get().pk)
        # A data com o fuso de Brasília, como o contrato pede.
        self.assertRegex(pedido["corpo"]["vendido_em"], r"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}-03:00$")
        aluno = json.dumps(pedido["corpo"]["aluno"]).lower()
        for proibido in ("cpf", "rg", "endereco", "nascimento", "email"):
            self.assertNotIn(proibido, aluno)

    def test_pj_leva_a_razao_social_e_a_empresa_sem_o_contato(self):
        """Na empresa, o telefone e o e-mail do contratante não vão (o Eliteens só os lê na PF)."""
        contratante = {**CONTRATANTE_PJ, "telefone": "4832221100", "email": "financeiro@exemplo.invalid"}
        resposta = self.vende(pre_pj(contratante=contratante))

        self.assertEqual(resposta.status_code, 201, resposta.content)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ENVIADO)
        [pedido] = self.recebidas
        corpo = pedido["corpo"]
        self.assertEqual(corpo["contratante"], CONTRATANTE_PJ)
        self.assertEqual(corpo["empresa"], EMPRESA)
        self.assertEqual((corpo["origem"], corpo["modalidade"]), ("externo", "presencial"))
        self.assertEqual(corpo["aluno"], {"nome": JOVEM})
        self.assertRegex(corpo["ficha"]["token"], TOKEN)
        self.assertNotIn("responsavel", corpo)
        self.assertEqual(pedido["cabecalhos"]["authorization"], f"Chave {CHAVE}")

    def test_o_pagamento_e_o_do_comprovante_e_o_resto_do_jovem_da_tela_nao_vai(self):
        """O navegador mandando pagamento, CPF, nascimento, endereço e responsável a mais: nada disso passa."""
        pre = pre_pf(
            cpf="83650790890", nascimento="2011-03-15", email="caio@exemplo.invalid",
            endereco={"logradouro": "Rua das Acácias"},
            pagamento={"forma": "cartao", "qtd_parcelas": 12, "valor_parcela": 1, "valor_total": 12},
            responsavel={"nome": "Marcos", "whatsapp": "48991237654", "cpf": "70693198869"},
            ficha={"token": "x" * 43, "expira_em": "2027-12-31"},
        )
        pre["aluno"] = {"cpf": "83650790890", "rg": "4.123.456", "endereco": "x"}
        resposta = self.vende(pre, modalidade="a_vista", forma="pix", parcelas=1, valor_parcela=4990.5, total=4990.5)

        self.assertEqual(resposta.status_code, 201, resposta.content)
        corpo = self.recebidas[0]["corpo"]
        self.assertEqual(corpo["pagamento"],
                         {"forma": "pix", "qtd_parcelas": 1, "valor_parcela": 4990.5, "valor_total": 4990.5})
        self.assertEqual(corpo["aluno"], {"nome": JOVEM})
        self.assertNotIn("responsavel", corpo)
        # O token é o da reserva, e não o que a tela mandou.
        self.assertNotEqual(corpo["ficha"]["token"], "x" * 43)
        texto = json.dumps(corpo).lower()
        for proibido in ("cpf", "83650790890", "70693198869", "2011-03-15", "caio@", "marcos", "4.123.456"):
            self.assertNotIn(proibido, texto)

    def test_o_contato_do_contratante_e_opcional_e_fora_da_forma_fica_de_fora(self):
        sem_contato = {k: v for k, v in CONTRATANTE_PF.items() if k not in ("telefone", "email")}
        self.assertEqual(self.vende(pre_pf(contratante={**sem_contato, "telefone": "", "email": "  "})).status_code, 201)
        self.assertEqual(self.recebidas[-1]["corpo"]["contratante"], sem_contato)
        outro = "ELT-261210300002"
        torto = {**sem_contato, "telefone": "1" * 30, "email": ["x"]}
        self.assertEqual(self.vende(pre_pf(protocolo=outro, contratante=torto), protocolo=outro).status_code, 201)
        self.assertEqual(self.recebidas[-1]["corpo"]["contratante"], sem_contato)

    def test_o_endereco_vai_numa_linha_de_ate_300_letras(self):
        longo = "Rua " + "Muito " * 80 + "Comprida, 10\n - Centro"
        self.assertEqual(self.vende(pre_pf(contratante={**CONTRATANTE_PF, "endereco": longo})).status_code, 201)
        endereco = self.recebidas[0]["corpo"]["contratante"]["endereco"]
        self.assertLessEqual(len(endereco), 300)
        self.assertTrue(endereco.startswith("Rua Muito Muito"))
        self.assertNotIn("\n", endereco)

    def test_o_consultor_e_o_da_sessao(self):
        """O nome e o e-mail de quem está logado, e não o que a tela mandar."""
        sem_nome = User.objects.create_user(username="dora@exemplo.invalid", email="dora@exemplo.invalid")
        token = self.validado(self.reservado(usuario=sem_nome))
        self.envia(pre_pf(consultor={"nome": "Outra Pessoa", "email": "outra@exemplo.invalid"}), token, sem_nome)
        self.assertEqual(self.recebidas[0]["corpo"]["consultor"],
                         {"nome": "dora@exemplo.invalid", "email": "dora@exemplo.invalid"})

    def test_sem_sessao_401_e_nada_confirmado(self):
        token = self.validado(self.reservado())
        resposta = APIClient().post(ROTA, {"comprovante": token, "pre_cadastro": pre_pf()}, format="json")
        self.assertEqual(resposta.status_code, 401)
        self.assertSoAReserva()

    def test_sem_a_reserva_409_e_nada_gravado(self):
        """Uma aba de antes da TSK-1866: a venda foi ao n8n sem o link."""
        token = self.validado(self.comprovante())
        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            resposta = self.envia(pre_pf(), token)
        self.assertEqual(resposta.status_code, 409, resposta.content)
        self.assertIn("link da ficha", resposta.json()["erro"])
        self.assertIn(PROTOCOLO, logs.output[0])
        self.assertNadaGravado()

    def test_a_venda_bloqueada_pelo_n8n_fica_reservada_e_nunca_vai_ao_eliteens(self):
        """O n8n respondeu `received: false`: a tela não confirma. O reenvio não a
        manda (nem pelo número, nem com os erros), e a apaga com 30 dias."""
        self.reservado()
        self.envelhece()
        saida, _ = self.reenvia()
        self.assertIn("0 enviado(s), 0 ainda pendente(s), 0 com erro", saida)
        self.reenvia("--incluir-erros")
        _, erros = self.reenvia("--protocolo", PROTOCOLO)
        self.assertIn(f"{PROTOCOLO}: não tentado", erros)
        self.assertSoAReserva()


class ComprovanteTest(Base):
    def assertRecusado(self, resposta):
        self.assertEqual(resposta.status_code, 403, resposta.content)
        self.assertEqual(resposta.json(), {"erro": "O comprovante não é desta venda."})

    def test_comprovante_de_outra_venda(self):
        self.reservado()
        token = self.comprovante(protocolo="ELT-261210399999")
        self.assertRecusado(self.envia(pre_pf(), token))
        self.assertSoAReserva()

    def test_comprovante_de_outro_fluxo(self):
        self.reservado()
        resposta = emite_comprovante(venda_de_tabela(protocolo=PROTOCOLO), vendedor=self.consultor)
        self.assertEqual(resposta.status_code, 200, resposta.content)
        self.assertRecusado(self.envia(pre_pf(), resposta.json()["comprovante"]))
        self.assertSoAReserva()

    def test_comprovante_adulterado(self):
        token = self.reservado()
        identificador, _, assinatura = token.partition(".")
        trocada = ("0" if assinatura[-1] != "0" else "1")
        self.assertRecusado(self.envia(pre_pf(), f"{identificador}.{assinatura[:-1]}{trocada}"))
        self.assertSoAReserva()

    def test_comprovante_de_outro_servidor(self):
        """Assinado com outra SECRET_KEY: a assinatura não confere aqui."""
        with override_settings(SECRET_KEY="outra-chave-de-outro-servidor-0123456789"):
            token = self.comprovante()
        self.assertRecusado(self.envia(pre_pf(), token))
        self.assertNadaGravado()

    def test_comprovante_ausente_desconhecido_ou_sem_forma(self):
        self.reservado()
        for token in (None, "", "sem-ponto", "x.y", "00000000-0000-0000-0000-000000000000.abc", 123, ["a"]):
            with self.subTest(token=token):
                self.assertRecusado(self.envia(pre_pf(), token))
        self.assertSoAReserva()

    def test_numero_da_venda_que_nao_e_texto(self):
        token = self.reservado()
        self.assertRecusado(self.envia(pre_pf(protocolo=None), token))
        self.assertSoAReserva()

    def test_o_comprovante_ja_consumido_pelo_n8n_vale(self):
        """A tela chama depois do n8n, que já consumiu o comprovante na validação."""
        token = self.validado(self.reservado())
        self.assertIsNotNone(ComprovanteVenda.objects.get().consumido_em)
        with self.assertNoLogs("apps.eliteens.servicos", level="WARNING"):
            self.assertEqual(self.envia(pre_pf(), token).status_code, 201)

    def test_o_comprovante_que_o_n8n_nao_validou_passa_com_aviso_no_log(self):
        """O contrato pede só assinatura, fluxo e protocolo; o rastro fica no log."""
        token = self.reservado()
        with self.assertLogs("apps.eliteens.servicos", level="WARNING") as logs:
            resposta = self.envia(pre_pf(), token)
        self.assertEqual(resposta.status_code, 201, resposta.content)
        [aviso] = logs.output
        self.assertIn(PROTOCOLO, aviso)
        self.assertIn("não passou pela validação do n8n", aviso)
        self.assertIn(f"Sessão de {self.consultor.pk}", aviso)
        for dado in (JOVEM, CONTRATANTE_PF["email"]):
            self.assertNotIn(dado, aviso)

    def test_so_quem_reservou_confirma(self):
        """O token do comprovante passa pelo n8n: quem o lesse lá não confirma a
        reserva de outra pessoa com um pré-cadastro inventado."""
        token = self.validado(self.reservado())
        outra_pessoa = User.objects.create_user(username="dora@exemplo.invalid", email="dora@exemplo.invalid")
        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            resposta = self.envia(pre_pf(nome="Outro Nome Inventado"), token, usuario=outra_pessoa)
        self.assertEqual(resposta.status_code, 409, resposta.content)
        self.assertSoAReserva()
        self.assertNotIn(PreCadastroEliteens.objects.get().ficha_token, resposta.content.decode() + " ".join(logs.output))
        # Quem reservou confirma normalmente depois.
        self.assertEqual(self.envia(pre_pf(), token).status_code, 201)

    def test_o_comprovante_de_um_finalizar_anterior_do_mesmo_atendimento_confirma(self):
        """O Finalizar repetido trocou o comprovante da reserva, mas o de antes
        talvez tenha chegado ao n8n (a tela desistiu da resposta): ele também é
        da reserva, e confirma. O comprovante que nunca foi reservado, não."""
        antigo = self.reservado()
        novo = self.reservado()
        alheio = self.validado(self.comprovante())
        with self.assertLogs("apps.eliteens.servicos", level="ERROR"):
            self.assertEqual(self.envia(pre_pf(), alheio).status_code, 409)
        self.assertSoAReserva()

        resposta = self.envia(pre_pf(), self.validado(antigo))

        self.assertEqual(resposta.status_code, 201, resposta.content)
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual(pre.situacao, Situacao.ENVIADO)
        # A linha fica com o comprovante que confirmou: o da venda que o n8n aceitou.
        self.assertEqual(str(pre.comprovante), antigo.split(".")[0])
        emitido = ComprovanteVenda.objects.get(pk=antigo.split(".")[0]).emitido_em
        self.assertEqual(self.recebidas[0]["corpo"]["vendido_em"], timezone.localtime(emitido).isoformat(timespec="seconds"))
        # O outro Finalizar também chegou: a confirmação dele acha a mesma linha, sem outro POST.
        repetida = self.envia(pre_pf(), self.validado(novo))
        self.assertEqual(repetida.status_code, 200, repetida.content)
        self.assertEqual(repetida.json(), {"protocolo": PROTOCOLO, "situacao": Situacao.ENVIADO})
        self.assertEqual(len(self.recebidas), 1)


class FormaTest(Base):
    def assertForaDaForma(self, pre, campos):
        token = self.validado(self.reservado())
        with self.assertLogs("apps.eliteens", level="WARNING"):
            resposta = self.envia(pre, token)
        self.assertEqual(resposta.status_code, 400, resposta.content)
        self.assertEqual(resposta.json()["campos"], campos)
        self.assertSoAReserva()
        PreCadastroEliteens.objects.all().delete()
        ComprovanteVenda.objects.all().delete()

    def test_o_que_falta_ou_vem_errado_e_recusado_sem_confirmar(self):
        self.assertForaDaForma(pre_pf(nome="  "), ["nome"])
        self.assertForaDaForma(pre_pf(nome="x" * 121), ["nome"])
        self.assertForaDaForma(pre_pf(nome=["Caio"]), ["nome"])
        self.assertForaDaForma(pre_pf(contratante=None), ["contratante"])
        self.assertForaDaForma(pre_pf(contratante="Renata"), ["contratante"])
        self.assertForaDaForma(pre_pf(contratante={**CONTRATANTE_PF, "tipo": "PX"}), ["contratante.tipo"])
        self.assertForaDaForma(pre_pf(contratante={**CONTRATANTE_PF, "nome": " "}), ["contratante.nome"])
        self.assertForaDaForma(pre_pf(contratante={**CONTRATANTE_PF, "nome": "x" * 201}), ["contratante.nome"])
        self.assertForaDaForma(pre_pf(contratante={**CONTRATANTE_PF, "endereco": {"rua": "x"}}), ["contratante.endereco"])
        self.assertForaDaForma(pre_pf(origem="evo"), ["origem"])
        self.assertForaDaForma(pre_pf(modalidade="hibrida"), ["modalidade"])
        self.assertForaDaForma(pre_pf(turma="ELT-2026-13"), ["turma"])
        self.assertForaDaForma(pre_pf(inicio=""), ["inicio"])
        self.assertForaDaForma(pre_pf(empresa={"cnpj": "", "nome": "Oficina"}), ["empresa.cnpj"])
        self.assertForaDaForma(pre_pf(empresa="46821357000131"), ["empresa"])

    def test_corpo_sem_o_pre_cadastro(self):
        token = self.validado(self.reservado())
        with self.assertLogs("apps.eliteens", level="WARNING"):
            resposta = cliente_logado(self.consultor).post(ROTA, {"comprovante": token}, format="json")
            self.assertEqual(resposta.status_code, 400)
            resposta = cliente_logado(self.consultor).post(ROTA, [1, 2], format="json")
            self.assertEqual(resposta.status_code, 400)
        self.assertSoAReserva()


class RepetidoTest(Base):
    def test_a_mesma_confirmacao_duas_vezes_e_uma_linha_e_um_post(self):
        token = self.validado(self.reservado())
        primeira = self.envia(pre_pf(), token)
        segunda = self.envia(pre_pf(), token)

        self.assertEqual(primeira.status_code, 201)
        self.assertEqual(segunda.status_code, 200)
        self.assertEqual(segunda.json(), {"protocolo": PROTOCOLO, "situacao": "enviado"})
        self.assertEqual(PreCadastroEliteens.objects.count(), 1)
        self.assertEqual(len(self.recebidas), 1)

    def test_repetida_com_a_primeira_pendente_tambem_nao_faz_outro_post(self):
        """Quem cuida do pendente é o reenvio, e não a tela repetindo."""
        self.responde(503, {"erro": "integracao_desligada", "mensagem": "x"})
        token = self.validado(self.reservado())
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.envia(pre_pf(), token)
        self.responde(None, None)
        # A tela repetindo (o mesmo comprovante), com dados mudados: vale o primeiro.
        outra = self.envia(pre_pf(nome="Outro Nome"), token)
        self.assertEqual(outra.status_code, 200)
        self.assertEqual(outra.json()["situacao"], "pendente_envio")
        self.assertEqual(len(self.recebidas), 1)
        self.assertEqual(PreCadastroEliteens.objects.get().corpo["aluno"]["nome"], JOVEM)

    def test_outra_venda_com_o_mesmo_numero_recebe_409_e_nao_cala_a_primeira(self):
        """Os cinco dígitos sorteados coincidiram: outro comprovante, outra venda."""
        self.vende()
        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            resposta = self.envia(pre_pf(nome="Outro Aluno da Silva"), self.validado(self.comprovante()))
        self.assertEqual(resposta.status_code, 409)
        self.assertEqual(resposta["Cache-Control"], "no-store")
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual(pre.situacao, Situacao.ENVIADO)
        self.assertEqual(len(self.recebidas), 1)
        self.assertIn(PROTOCOLO, logs.output[0])
        self.assertNotIn("Outro Aluno", logs.output[0])

    def test_duas_confirmacoes_juntas_da_mesma_venda_um_post(self):
        """A corrida: a outra confirmou entre a leitura e a escrita desta."""
        token = self.validado(self.reservado())
        PreCadastroEliteens.objects.update(situacao=Situacao.PENDENTE_ENVIO, corpo={"x": 1})
        reserva = PreCadastroEliteens.objects.get()
        reserva.situacao = Situacao.RESERVADO
        with mock.patch.object(servicos, "_gravado", return_value=reserva):
            resposta = self.envia(pre_pf(), token)
        self.assertEqual(resposta.status_code, 200, resposta.content)
        self.assertEqual(resposta.json()["situacao"], "pendente_envio")
        self.assertEqual(PreCadastroEliteens.objects.get().corpo, {"x": 1})
        self.assertEqual(self.recebidas, [])

    def test_a_repetida_ainda_confere_o_comprovante(self):
        self.vende()
        resposta = self.envia(pre_pf(), "x.y")
        self.assertEqual(resposta.status_code, 403)


class RespostasDoEliteensTest(Base):
    def registra(self, pre=None):
        resposta = self.vende(pre)
        self.assertEqual(resposta.status_code, 201, resposta.content)
        return PreCadastroEliteens.objects.get(), resposta.json()["situacao"]

    def limpa(self):
        PreCadastroEliteens.objects.all().delete()
        ComprovanteVenda.objects.all().delete()

    def test_200_do_numero_repetido_la_tambem_e_enviado(self):
        self.responde(200, {"id": 42})
        pre, situacao = self.registra()
        self.assertEqual((situacao, pre.situacao, pre.id_no_eliteens, pre.ficha_token), ("enviado", "enviado", 42, ""))

    def test_2xx_sem_o_id_do_contrato_fica_pendente(self):
        """Talvez nem seja o Eliteens (a URL errada): `enviado` é final, então não."""
        for status, corpo in ((201, {}), (200, b"<html>ok</html>"), (201, {"id": "abc"})):
            with self.subTest(status=status, corpo=corpo):
                self.limpa()
                self.responde(status, corpo)
                with self.assertLogs("apps.eliteens.cliente", level="WARNING"):
                    pre, situacao = self.registra()
                self.assertEqual((situacao, pre.tentativas), ("pendente_envio", 1))
                self.assertEqual(pre.ultimo_erro, f"HTTP {status} sem o id do contrato (confira a ELITEENS_URL)")
                self.assertNotEqual(pre.corpo, {})
                # O token fica até o Eliteens o receber: o reenvio manda o mesmo.
                self.assertRegex(pre.ficha_token, TOKEN)

    def test_408_e_429_ficam_pendentes(self):
        for status in (408, 429):
            with self.subTest(status=status):
                self.limpa()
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
        token = self.validado(self.reservado())
        with override_settings(ELITEENS_URL="http://127.0.0.1:9"):
            resposta = self.envia(pre_pf(), token)
        self.assertEqual(resposta.status_code, 201, resposta.content)
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas), ("pendente_envio", 1))
        self.assertIn("sem resposta do Eliteens", pre.ultimo_erro)

    def test_400_vira_erro_com_os_campos_e_sem_os_valores(self):
        self.responde(400, {"erro": "dados_invalidos", "mensagem": "Confira os campos.",
                            "campos": {"ficha.token": "Envie o token.", "contratante.nome": "x"}})
        with self.assertLogs("apps.eliteens.cliente", level="ERROR") as logs:
            pre, situacao = self.registra()
        self.assertEqual((situacao, pre.situacao), ("erro", Situacao.ERRO))
        self.assertEqual(pre.ultimo_erro, "HTTP 400 dados_invalidos: contratante.nome, ficha.token")
        # Nem o dado pessoal nem o token vão ao log ou ao motivo.
        for log in logs.output + [pre.ultimo_erro]:
            for dado in (JOVEM, CONTRATANTE_PF["email"], CONTRATANTE_PF["telefone"], "Caio", pre.ficha_token):
                self.assertNotIn(dado, log)

    def test_401_413_e_outro_4xx_viram_erro(self):
        for status, corpo, motivo in (
            (401, {"erro": "chave_invalida", "mensagem": "x"}, "HTTP 401 chave_invalida"),
            (413, {"erro": "corpo_grande", "mensagem": "x"}, "HTTP 413 corpo_grande"),
            (404, b"<html>Not Found</html>", "HTTP 404"),
        ):
            with self.subTest(status=status):
                self.limpa()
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

    def test_sem_url_ou_sem_chave_na_confirmacao_fica_pendente_com_aviso_e_nao_tenta(self):
        """A reserva saiu com a configuração no ar; ela caiu antes da confirmação."""
        for configuracao in ({"ELITEENS_URL": ""}, {"ELITEENS_INTEGRACAO_CHAVE": ""},
                             {"ELITEENS_URL": "http://eliteens.exemplo.invalid"}):
            with self.subTest(configuracao=configuracao):
                self.limpa()
                token = self.validado(self.reservado())
                with override_settings(**configuracao), self.assertLogs("apps.eliteens", level="WARNING") as logs:
                    resposta = self.envia(pre_pf(), token)
                self.assertEqual(resposta.status_code, 201, resposta.content)
                pre = PreCadastroEliteens.objects.get()
                self.assertEqual((pre.situacao, pre.tentativas), ("pendente_envio", 0))
                self.assertIn("ELITEENS_URL", pre.ultimo_erro)
                self.assertTrue(any("pendente de envio" in log for log in logs.output))
                self.assertEqual(self.recebidas, [])


class ReenvioTest(Base):
    def registra_com(self, status, corpo, protocolo=PROTOCOLO):
        self.responde(status, corpo)
        resposta = self.vende(pre_pf(protocolo=protocolo), protocolo=protocolo)
        self.assertEqual(resposta.status_code, 201, resposta.content)
        self.responde(None, None)

    def test_503_depois_201_pelo_comando_com_o_mesmo_token(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "integracao_desligada", "mensagem": "x"})
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual(pre.situacao, Situacao.PENDENTE_ENVIO)
        token_da_ficha = pre.ficha_token
        self.envelhece()

        saida, _ = self.reenvia()

        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas, pre.ultimo_erro), (Situacao.ENVIADO, 2, ""))
        self.assertIsNotNone(pre.enviado_em)
        self.assertEqual(len(self.recebidas), 2)
        # O reenvio manda o mesmo corpo, gravado na confirmação, com o mesmo token.
        self.assertEqual(self.recebidas[1]["corpo"], self.recebidas[0]["corpo"])
        self.assertEqual(self.recebidas[1]["corpo"]["ficha"]["token"], token_da_ficha)
        self.assertEqual((pre.corpo, pre.ficha_token), ({}, ""))
        self.assertEqual(self.recebidas[1]["cabecalhos"]["user-agent"], "Lobby/1.0")
        self.assertIn("1 enviado(s), 0 ainda pendente(s), 0 com erro", saida)
        self.assertNotIn(token_da_ficha, saida)

    def test_400_vira_erro_e_o_comando_nao_o_reenvia(self):
        with self.assertLogs("apps.eliteens", level="ERROR"):
            self.registra_com(400, {"erro": "dados_invalidos", "mensagem": "x", "campos": {"aluno.nome": "x"}})
        self.envelhece()
        saida, _ = self.reenvia()
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.tentativas), (Situacao.ERRO, 1))
        self.assertEqual(pre.ultimo_erro, "HTTP 400 dados_invalidos: aluno.nome")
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
            self.registra_com(400, {"erro": "dados_invalidos", "mensagem": "x", "campos": {"aluno.nome": "x"}})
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
        token = self.validado(self.reservado())
        with override_settings(ELITEENS_URL=""), self.assertLogs("apps.eliteens", level="WARNING"):
            self.envia(pre_pf(), token)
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

    def test_listar_nao_envia_nem_apaga_e_nao_mostra_dado_da_venda_nem_o_token(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "integracao_desligada", "mensagem": "x"})
            self.registra_com(400, {"erro": "dados_invalidos", "mensagem": "x", "campos": {"aluno.nome": "x"}},
                              protocolo="ELT-261210300001")
        self.registra_com(201, {"id": 7}, protocolo="ELT-261210300002")
        self.reservado(protocolo="ELT-261210300004")
        PreCadastroEliteens.objects.update(criado_em=timezone.now() - datetime.timedelta(days=40))
        saida, _ = self.reenvia("--listar")
        self.assertIn(f"{PROTOCOLO}  pendente_envio  1 tentativa(s)", saida)
        self.assertIn("ELT-261210300001  erro  1 tentativa(s)", saida)
        self.assertIn("ELT-261210300004  reservado  0 tentativa(s)", saida)
        self.assertNotIn("ELT-261210300002", saida)
        self.assertIn("1 pendente(s) de envio, 1 com erro, 1 enviado(s), 1 reserva(s) do link sem a venda confirmada.",
                      saida)
        self.assertNotIn(JOVEM, saida)
        for token in PreCadastroEliteens.objects.exclude(ficha_token="").values_list("ficha_token", flat=True):
            self.assertNotIn(token, saida)
        self.assertEqual(len(self.recebidas), 3)
        self.assertEqual(PreCadastroEliteens.objects.count(), 4)

    def test_a_confirmada_agora_de_uma_reserva_antiga_espera_a_tentativa_da_rota(self):
        # A reserva de 20 minutos atrás (o n8n fora no primeiro Finalizar), e a
        # confirmação de agora, com a rota ainda no primeiro POST (sem
        # tentativa contada): o cron não manda o mesmo corpo junto.
        self.vende()
        antes = timezone.now() - datetime.timedelta(minutes=20)
        PreCadastroEliteens.objects.update(
            criado_em=antes, situacao=Situacao.PENDENTE_ENVIO, tentativas=0, atualizado_em=timezone.now(),
        )
        self.assertFalse(servicos.fila_do_reenvio().exists())
        self.assertFalse(servicos.fila_do_reenvio(protocolos=[PROTOCOLO]).exists())
        # Passada a espera, entra; e a que a rota já tentou entra pela criação, como antes.
        PreCadastroEliteens.objects.update(atualizado_em=antes)
        self.assertTrue(servicos.fila_do_reenvio().exists())
        PreCadastroEliteens.objects.update(tentativas=1, atualizado_em=timezone.now())
        self.assertTrue(servicos.fila_do_reenvio().exists())

    def test_listar_marca_a_reserva_que_o_n8n_validou(self):
        # Uma reserva cujo comprovante o n8n validou (a confirmação não chegou ao
        # Lobby: o contrato pode ter saído com o link), e uma que ele não viu.
        # O validado pode ser o de um Finalizar anterior (a tela desistiu dele, e
        # o de depois não chegou): conta do mesmo jeito.
        self.validado(self.reservado(protocolo="ELT-261210300005"))
        self.reservado(protocolo="ELT-261210300005")
        self.reservado(protocolo="ELT-261210300006")
        saida, _ = self.reenvia("--listar")
        validada = next(linha for linha in saida.splitlines() if linha.startswith("ELT-261210300005"))
        self.assertIn("reservado  0 tentativa(s)", validada)
        self.assertTrue(validada.endswith("o n8n validou a venda: o contrato pode ter saído com o link, "
                                          "e o Eliteens não o conhece (confira no n8n; o aluno vai à mão)"))
        nao_vista = next(linha for linha in saida.splitlines() if linha.startswith("ELT-261210300006"))
        self.assertNotIn("n8n", nao_vista)
        self.assertIn("2 reserva(s) do link sem a venda confirmada.", saida)
        for token in PreCadastroEliteens.objects.values_list("ficha_token", flat=True):
            self.assertNotIn(token, saida)

    def test_a_resposta_tardia_nao_desfaz_o_enviado(self):
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.registra_com(503, {"erro": "x", "mensagem": "x"})
        pre = PreCadastroEliteens.objects.get()
        PreCadastroEliteens.objects.update(situacao=Situacao.ENVIADO)
        self.responde(503, {"erro": "x", "mensagem": "x"})
        with self.assertLogs("apps.eliteens", level="WARNING"):
            servicos.tentar_enviar(pre)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ENVIADO)


class LimpezaTest(Base):
    def idade(self, protocolo, dias):
        PreCadastroEliteens.objects.filter(protocolo=protocolo).update(
            criado_em=timezone.now() - datetime.timedelta(days=dias),
        )

    def test_o_reenvio_apaga_as_reservas_com_mais_de_30_dias_e_so_elas(self):
        velha, nova, pendente = "ELT-261110300001", "ELT-261210300002", "ELT-261110300003"
        self.reservado(protocolo=velha)
        self.reservado(protocolo=nova)
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.responde(503, {"erro": "x", "mensagem": "x"})
            self.vende(pre_pf(protocolo=pendente), protocolo=pendente)
            self.responde(None, None)
        self.idade(velha, 31)
        self.idade(nova, 29)
        self.idade(pendente, 31)

        saida, _ = self.reenvia()

        self.assertIn("1 reserva(s) do link da ficha com mais de 30 dias, sem a venda confirmada, apagada(s).", saida)
        self.assertEqual(sorted(PreCadastroEliteens.objects.values_list("protocolo", flat=True)),
                         sorted([nova, pendente]))
        self.assertEqual(PreCadastroEliteens.objects.get(protocolo=nova).situacao, Situacao.RESERVADO)
        # O pendente velho não é reserva: o reenvio o manda.
        self.assertEqual(PreCadastroEliteens.objects.get(protocolo=pendente).situacao, Situacao.ENVIADO)

    def test_a_reserva_que_o_n8n_validou_deixa_um_error_no_log_antes_de_sumir(self):
        validada, nao_vista = "ELT-261110300004", "ELT-261110300005"
        self.validado(self.reservado(protocolo=validada))
        self.reservado(protocolo=validada)
        self.reservado(protocolo=nao_vista)
        tokens = list(PreCadastroEliteens.objects.values_list("ficha_token", flat=True))
        self.idade(validada, 31)
        self.idade(nao_vista, 31)

        with self.assertLogs("apps.eliteens.servicos", level="ERROR") as logs:
            self.assertEqual(servicos.apagar_reservas_vencidas(), 2)

        self.assertFalse(PreCadastroEliteens.objects.exists())
        self.assertEqual(len(logs.output), 1)
        self.assertIn(validada, logs.output[0])
        self.assertIn("o n8n validou a venda", logs.output[0])
        for token in tokens:
            self.assertNotIn(token, logs.output[0])

    def test_apaga_mesmo_sem_a_integracao_configurada(self):
        self.reservado()
        self.idade(PROTOCOLO, 31)
        with override_settings(ELITEENS_URL=""), self.assertLogs("apps.eliteens", level="WARNING"):
            self.reenvia()
        self.assertFalse(PreCadastroEliteens.objects.exists())


class AdminTest(Base):
    def test_o_admin_nao_mostra_o_corpo_nem_o_token(self):
        from django.contrib import admin

        modelo = admin.site._registry[PreCadastroEliteens]
        for campo in ("corpo", "ficha_token"):
            self.assertNotIn(campo, modelo.fields)
            self.assertNotIn(campo, modelo.list_display)
        self.assertIn("ficha_expira_em", modelo.fields)
        self.assertFalse(modelo.has_change_permission(None))
