"""
O pré-cadastro do Eliteens com CNPJ de teste (TSK-1846 sobre a TSK-1850): nada é
gravado nem vai ao Eliteens, nem pela rota nem pelo reenvio do cron.

A tela nem chama a rota na venda de teste (`tests/front/`). Aqui, o servidor:

- a rota recusa (422) o pré-cadastro com o CNPJ de teste na empresa, com ou sem
  máscara, antes de olhar o comprovante, sem gravar e sem POST ao Eliteens (com
  outro separador, que só a limpeza da tela tira, depois do comprovante e
  também antes de gravar);
- o comprovante da venda do Eliteens PJ com o CNPJ de teste nem é emitido;
- o envio (`cliente.enviar`, por onde passam a rota e o cron) não manda corpo
  com CNPJ de teste: a linha gravada antes desta regra vira `erro`, e nem o
  `--incluir-erros` nem o `--protocolo` a mandam;
- a PJ com um CNPJ que não é de teste segue como sempre (o `tests_pre_cadastro`).

Contra o Eliteens falso no loopback (`para_testes.py`): nada sai para o de
verdade. Só os três falsos aparecem aqui (regra de nomes reais).
"""
from django.test import TestCase

from apps.contas.para_testes import emite_comprovante
from apps.vendas.cnpjs_de_teste import RECUSA_DO_COMPROVANTE, RECUSA_DO_PRE_CADASTRO
from apps.vendas.models import ComprovanteVenda
from apps.vendas.tests_comprovante_eliteens import venda_eliteens

from . import cliente
from .models import PreCadastroEliteens
from .tests_pre_cadastro import EMPRESA, PROTOCOLO, Base, pre_pf, pre_pj

Situacao = PreCadastroEliteens.Situacao

FALSO_1, FALSO_2 = "11111111100000", "22.222.222/2000-00"


def pre_de_teste(cnpj):
    """O `preCadastroDoEliteens` da PJ, com a empresa deste CNPJ."""
    pre = pre_pj()
    pre["empresa"] = {"cnpj": cnpj, "nome": "Empresa Teste 1"}
    return pre


def corpo_com(cnpj, protocolo=PROTOCOLO):
    """O corpo já montado do contrato do Eliteens, com a empresa deste CNPJ."""
    return {
        "numero_venda": protocolo,
        "vendido_em": "2026-12-10T10:00:00-03:00",
        "consultor": {"nome": "Carla Consultora", "email": "carla.consultora@exemplo.invalid"},
        "aluno": {"nome": "Caio Fagundes Albuquerque", "nascimento": "2011-03-15", "email": ""},
        "responsavel": {"nome": "Marcos Fagundes Albuquerque", "whatsapp": "48991237654", "email": ""},
        "empresa": {"cnpj": cnpj, "nome": "Empresa Teste 1"},
        "origem": "externo",
        "modalidade": "presencial",
        "turma": "ELT-2026-12",
        "inicio": "2027-02-01",
        "pagamento": {"forma": "boleto", "qtd_parcelas": 12, "valor_parcela": 547, "valor_total": 6564},
    }


class RotaTest(Base):
    def test_pj_com_o_cnpj_de_teste_e_recusada_sem_gravar_nem_enviar(self):
        # Um comprovante legítimo do Eliteens, do mesmo número: nem assim.
        token = self.comprovante()
        for cnpj in (FALSO_1, FALSO_2):
            with self.subTest(cnpj=cnpj), self.assertLogs("apps.eliteens", level="WARNING"):
                resposta = self.envia(pre_de_teste(cnpj), token)
                self.assertEqual(resposta.status_code, 422, resposta.content)
                self.assertEqual(resposta.json(), {"erro": RECUSA_DO_PRE_CADASTRO})
                self.assertEqual(resposta["Cache-Control"], "no-store")
        self.assertNadaGravado()

    def test_antes_de_olhar_o_comprovante(self):
        """Sem comprovante válido, o motivo é o CNPJ de teste (e não o 403)."""
        with self.assertLogs("apps.eliteens", level="WARNING"):
            resposta = self.envia(pre_de_teste(FALSO_1), "nao.confere")
        self.assertEqual(resposta.status_code, 422, resposta.content)
        self.assertNadaGravado()

    def test_separador_fora_da_mascara_tambem_e_recusado_sem_gravar(self):
        """A limpeza da tela tira todo não dígito; a conferência do corpo cru, só
        a máscara. O CNPJ que só vira o de teste na limpeza também não confirma
        a reserva (TSK-1866): ela fica como estava, e nada vai ao Eliteens."""
        token = self.validado(self.reservado())
        for cnpj in ("11,111,111/1000-00", "(11111111100000)", "11111111100000x"):
            with self.subTest(cnpj=cnpj), self.assertLogs("apps.eliteens", level="WARNING"):
                resposta = self.envia(pre_de_teste(cnpj), token)
                self.assertEqual(resposta.status_code, 422, resposta.content)
                self.assertEqual(resposta.json(), {"erro": RECUSA_DO_PRE_CADASTRO})
        self.assertSoAReserva()

    def test_a_venda_ja_gravada_nao_e_devolvida_para_o_cnpj_de_teste(self):
        """O mesmo protocolo de uma linha que existe, agora com o CNPJ de teste:
        a recusa vem antes, e a linha fica como está."""
        token = self.validado(self.reservado())
        self.assertEqual(self.envia(pre_pj(), token).status_code, 201)
        with self.assertLogs("apps.eliteens", level="WARNING"):
            resposta = self.envia(pre_de_teste(FALSO_1), token)
        self.assertEqual(resposta.status_code, 422)
        self.assertEqual(len(self.recebidas), 1)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ENVIADO)

    def test_pf_e_pj_de_verdade_seguem(self):
        self.assertEqual(self.vende(pre_pj()).status_code, 201)
        self.assertEqual(self.recebidas[0]["corpo"]["empresa"], EMPRESA)
        outro = "ELT-261210300002"
        self.assertEqual(self.vende(pre_pf(protocolo=outro), protocolo=outro).status_code, 201)
        self.assertEqual(len(self.recebidas), 2)


class ComprovanteTest(Base):
    def test_o_comprovante_da_venda_pj_com_o_cnpj_de_teste_nem_e_emitido(self):
        """A tela de antes da TSK-1846 não manda o `cnpj` no bloco do Eliteens;
        a de agora manda, e a emissão recusa (sem comprovante, a rota do
        pré-cadastro recusaria de qualquer jeito)."""
        resposta = emite_comprovante(venda_eliteens(cnpj=FALSO_1), vendedor=self.consultor)
        self.assertEqual(resposta.status_code, 422, resposta.content)
        self.assertEqual(resposta.json()["erro"], RECUSA_DO_COMPROVANTE)
        self.assertFalse(ComprovanteVenda.objects.exists())


class EnvioTest(Base):
    def test_o_cliente_nao_manda_corpo_com_cnpj_de_teste(self):
        for cnpj in (FALSO_1, FALSO_2):
            with self.subTest(cnpj=cnpj), self.assertLogs("apps.eliteens", level="WARNING"):
                resultado = cliente.enviar(corpo_com(cnpj), PROTOCOLO)
                self.assertEqual((resultado.tipo, resultado.motivo), (cliente.ERRO, RECUSA_DO_PRE_CADASTRO))
        self.assertEqual(self.recebidas, [])

    def test_a_linha_gravada_antes_da_regra_nao_sai_pelo_cron(self):
        """Uma linha pendente com o CNPJ de teste (gravada antes desta regra): o
        reenvio não a manda, ela vira `erro`, e nem o `--incluir-erros` nem o
        `--protocolo` a mandam depois."""
        PreCadastroEliteens.objects.create(
            protocolo=PROTOCOLO, comprovante="00000000-0000-4000-8000-000000000001", corpo=corpo_com(FALSO_1),
        )
        self.envelhece()

        with self.assertLogs("apps.eliteens", level="WARNING"):
            saida, _ = self.reenvia()
        pre = PreCadastroEliteens.objects.get()
        self.assertEqual((pre.situacao, pre.ultimo_erro), (Situacao.ERRO, RECUSA_DO_PRE_CADASTRO))
        self.assertIsNone(pre.enviado_em)
        self.assertIn("0 enviado(s), 0 ainda pendente(s), 1 com erro", saida)

        saida, _ = self.reenvia("--incluir-erros")
        self.assertIn("0 enviado(s), 0 ainda pendente(s), 0 com erro", saida)
        with self.assertLogs("apps.eliteens", level="WARNING"):
            self.reenvia("--protocolo", PROTOCOLO)
        self.assertEqual(PreCadastroEliteens.objects.get().situacao, Situacao.ERRO)
        self.assertEqual(self.recebidas, [])

    def test_a_linha_de_verdade_ao_lado_sai_normalmente(self):
        PreCadastroEliteens.objects.create(
            protocolo=PROTOCOLO, comprovante="00000000-0000-4000-8000-000000000001", corpo=corpo_com(FALSO_1),
        )
        outro = "ELT-261210300002"
        PreCadastroEliteens.objects.create(
            protocolo=outro, comprovante="00000000-0000-4000-8000-000000000002",
            corpo=corpo_com(EMPRESA["cnpj"], protocolo=outro),
        )
        self.envelhece()
        with self.assertLogs("apps.eliteens", level="WARNING"):
            saida, _ = self.reenvia()
        self.assertEqual([r["corpo"]["numero_venda"] for r in self.recebidas], [outro])
        self.assertEqual(PreCadastroEliteens.objects.get(protocolo=outro).situacao, Situacao.ENVIADO)
        self.assertIn("1 enviado(s), 0 ainda pendente(s), 1 com erro", saida)
