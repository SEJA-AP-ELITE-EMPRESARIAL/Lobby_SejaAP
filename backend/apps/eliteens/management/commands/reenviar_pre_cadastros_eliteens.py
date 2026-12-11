"""
Reenvia ao Eliteens os pré-cadastros que ficaram pendentes (TSK-1850).

    python manage.py reenviar_pre_cadastros_eliteens                  # os pendentes
    python manage.py reenviar_pre_cadastros_eliteens --incluir-erros  # e os `erro` de configuração
    python manage.py reenviar_pre_cadastros_eliteens --protocolo ELT-…  # só este (repetível)
    python manage.py reenviar_pre_cadastros_eliteens --listar         # só mostra

Roda pelo cron do host (a linha está no RUNBOOK): uma passada, e sai. Tenta os
`pendente_envio` abaixo do teto de tentativas (`--teto`, padrão
`TETO_DE_TENTATIVAS`), do mais antigo ao mais novo; o que chega ao teto vira
`erro`. A linha criada há menos de `ESPERA_DO_REENVIO` fica para a próxima: a
rota pode estar tentando agora.

`--incluir-erros` é para DEPOIS de corrigir o que fez o Eliteens recusar (a
chave trocada que deu 401, por exemplo): os `erro` de configuração ganham uma
tentativa cada. Os de DADO (400, 413) ficam de fora: a coordenação os cadastra
à mão. Não vai no cron. `--protocolo` escolhe as linhas pelo número (qualquer
uma ainda não enviada, inclusive um 400 que o Eliteens passou a aceitar).
A de CNPJ de teste (TSK-1846) não sai por nenhum deles: o envio a recusa sem
POST, e a recusa conta como tentativa na saída.

Sem `ELITEENS_URL` ou `ELITEENS_INTEGRACAO_CHAVE` no ambiente, não tenta nada,
avisa e sai com 0: o pendente espera a configuração.

A reserva do link da ficha (TSK-1866, `reservado`) nunca é reenviada, nem pelo
`--protocolo`: sem a confirmação depois do n8n, não há venda a mandar. A que
passou de 30 dias (`servicos.VIDA_DA_RESERVA`) sem ser confirmada (a venda
bloqueada pelo n8n, a que não saiu) é APAGADA a cada passada (não no
`--listar`), mesmo sem a integração configurada.

A saída mostra o protocolo, a situação, as tentativas e o motivo — nunca o
corpo (é dado pessoal) nem o token da ficha.
"""
import logging

from django.core.management.base import BaseCommand, CommandError
from django.db.models import Count
from django.utils import timezone

from apps.eliteens import cliente, servicos
from apps.eliteens.models import PreCadastroEliteens

logger = logging.getLogger("apps.eliteens.reenvio")

Situacao = PreCadastroEliteens.Situacao


class Command(BaseCommand):
    help = "Reenvia ao Eliteens os pré-cadastros pendentes de envio (e, com --incluir-erros, os com erro)."

    def add_arguments(self, parser):
        parser.add_argument(
            "--incluir-erros",
            action="store_true",
            help="Também os `erro` (uma tentativa cada), depois de corrigir a configuração.",
        )
        parser.add_argument(
            "--protocolo",
            action="append",
            dest="protocolos",
            metavar="ELT-…",
            help="Só esta venda (repita para mais de uma), mesmo com erro de dado; a de CNPJ de teste nunca sai.",
        )
        parser.add_argument(
            "--teto",
            type=int,
            default=servicos.TETO_DE_TENTATIVAS,
            help=f"Tentativas de um pendente antes de virar erro (padrão {servicos.TETO_DE_TENTATIVAS}).",
        )
        parser.add_argument(
            "--listar",
            action="store_true",
            help="Só lista os pendentes de envio, os com erro e as reservas do link, sem enviar nem apagar nada.",
        )

    def handle(self, *args, incluir_erros=False, teto=servicos.TETO_DE_TENTATIVAS, listar=False, protocolos=None,
               **opcoes):
        if teto < 1:
            raise CommandError("--teto precisa ser pelo menos 1.")
        if listar:
            self.listar()
            return

        apagadas = servicos.apagar_reservas_vencidas()
        if apagadas:
            aviso = f"{apagadas} reserva(s) do link da ficha com mais de 30 dias, sem a venda confirmada, apagada(s)."
            logger.info(aviso)
            self.stdout.write(aviso)

        if cliente.configuracao() is None:
            pendentes = PreCadastroEliteens.objects.filter(situacao=Situacao.PENDENTE_ENVIO).count()
            aviso = (
                "Integração com o Eliteens sem ELITEENS_URL ou ELITEENS_INTEGRACAO_CHAVE (ou a URL não é https): "
                f"nada foi reenviado; {pendentes} pendente(s) de envio esperando."
            )
            logger.warning(aviso)
            self.stderr.write(aviso)
            return

        contagem = {Situacao.ENVIADO: 0, Situacao.PENDENTE_ENVIO: 0, Situacao.ERRO: 0}
        tentados = set()
        fila = servicos.fila_do_reenvio(incluir_erros=incluir_erros, teto=teto, protocolos=protocolos)
        for pre in fila.iterator():
            tentados.add(pre.protocolo)
            servicos.tentar_enviar(pre, teto=teto)
            contagem[pre.situacao] += 1
            self.stdout.write(f"{pre.protocolo}: {pre.situacao} ({pre.tentativas} tentativa(s)) {pre.ultimo_erro}".rstrip())
        for protocolo in sorted(set(protocolos or ()) - tentados):
            self.stderr.write(f"{protocolo}: não tentado (não existe, já foi enviado, ou foi criado há menos de 2 min).")
        resumo = (
            f"Reenvio do Eliteens: {contagem[Situacao.ENVIADO]} enviado(s), "
            f"{contagem[Situacao.PENDENTE_ENVIO]} ainda pendente(s), {contagem[Situacao.ERRO]} com erro."
        )
        logger.info(resumo)
        self.stdout.write(resumo)

    def listar(self):
        linhas = (
            PreCadastroEliteens.objects.exclude(situacao=Situacao.ENVIADO)
            .order_by("situacao", "criado_em")
            .values_list("protocolo", "situacao", "tentativas", "criado_em", "ultimo_erro")
        )
        for protocolo, situacao, tentativas, criado_em, ultimo_erro in linhas:
            self.stdout.write(
                f"{protocolo}  {situacao}  {tentativas} tentativa(s)  criado em {timezone.localtime(criado_em):%d/%m/%Y %H:%M}  {ultimo_erro}".rstrip()
            )
        por_situacao = dict(
            PreCadastroEliteens.objects.values_list("situacao").annotate(n=Count("pk")).values_list("situacao", "n")
        )
        self.stdout.write(
            f"{por_situacao.get(Situacao.PENDENTE_ENVIO, 0)} pendente(s) de envio, "
            f"{por_situacao.get(Situacao.ERRO, 0)} com erro, {por_situacao.get(Situacao.ENVIADO, 0)} enviado(s), "
            f"{por_situacao.get(Situacao.RESERVADO, 0)} reserva(s) do link sem a venda confirmada."
        )
