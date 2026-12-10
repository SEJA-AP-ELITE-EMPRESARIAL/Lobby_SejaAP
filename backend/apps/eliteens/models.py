"""
O pré-cadastro do aluno no Eliteens, guardado no Lobby até o Eliteens o receber
(TSK-1850, decisão do dono de 10/12/2026).

A venda do Eliteens vai ao n8n pelo navegador, como sempre. Depois do sucesso, a
tela manda ao Lobby o pré-cadastro do jovem e o comprovante da venda; o Lobby
confere o comprovante, monta o corpo do contrato do Eliteens (TSK-1849), GRAVA
esta linha e só então tenta o POST. O Eliteens fora do ar não perde nada: a
linha fica `pendente_envio`, e o `manage.py reenviar_pre_cadastros_eliteens`
(o cron do RUNBOOK) tenta de novo.

O `corpo` é o que vai ao Eliteens, já montado: o reenvio manda o mesmo, sem
remontar. Tem dado de menor (nome, nascimento e e-mail do jovem, e o contato do
responsável) — nunca CPF nem endereço, que nem entram no corpo. Por isso o Admin
não o mostra, nenhum log o leva, e ele é APAGADO (`{}`) quando o Eliteens o
recebe: daí em diante a linha é só o registro do envio.
"""
from django.db import models


class PreCadastroEliteens(models.Model):
    class Situacao(models.TextChoices):
        # Gravado e ainda não aceito: o reenvio tenta de novo (o Eliteens fora,
        # lento, com 5xx, 408 ou 429, um 2xx sem o `id`, ou a integração sem URL
        # ou chave no ambiente).
        PENDENTE_ENVIO = "pendente_envio", "pendente de envio"
        # O Eliteens respondeu 201 (novo) ou 200 (já tinha esta venda), com o
        # `id` do contrato. O corpo sai da linha.
        ENVIADO = "enviado", "enviado"
        # O Eliteens recusou (4xx: validação, chave, corpo grande), ou o reenvio
        # chegou ao teto de tentativas. Sem reenvio automático: depois de
        # corrigir, `reenviar_pre_cadastros_eliteens --incluir-erros`.
        ERRO = "erro", "erro"

    protocolo = models.CharField(
        "protocolo",
        max_length=40,
        unique=True,
        help_text="O número da venda (ELT-AAMMDDPRRRRR), o mesmo do comprovante e do n8n.",
    )
    # O id do comprovante que trouxe a linha. O número da venda tem só cinco
    # dígitos sorteados: outra venda com o mesmo número traz outro comprovante,
    # e a rota responde 409 em vez de devolver o pré-cadastro da primeira.
    comprovante = models.UUIDField("comprovante da venda")
    corpo = models.JSONField("corpo enviado ao Eliteens", help_text="Vazio depois de enviado.")
    situacao = models.CharField(
        "situação",
        max_length=20,
        choices=Situacao.choices,
        default=Situacao.PENDENTE_ENVIO,
        db_index=True,
    )
    tentativas = models.PositiveIntegerField("tentativas", default=0)
    ultimo_erro = models.CharField("último erro", max_length=500, blank=True, default="")
    enviado_em = models.DateTimeField("enviado em", null=True, blank=True)
    id_no_eliteens = models.PositiveBigIntegerField("id no Eliteens", null=True, blank=True)
    criado_em = models.DateTimeField("criado em", auto_now_add=True)
    atualizado_em = models.DateTimeField("atualizado em", auto_now=True)

    class Meta:
        verbose_name = "pré-cadastro do Eliteens"
        verbose_name_plural = "pré-cadastros do Eliteens"
        ordering = ("-criado_em",)

    def __str__(self) -> str:
        return f"{self.protocolo} ({self.get_situacao_display()})"
