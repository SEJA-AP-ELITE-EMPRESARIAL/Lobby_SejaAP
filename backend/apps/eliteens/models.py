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
remontar. Tem dado pessoal (o nome do jovem, o contratante) — nunca CPF nem
endereço do jovem, que nem entram no corpo. Por isso o Admin não o mostra,
nenhum log o leva, e ele é APAGADO (`{}`) quando o Eliteens o recebe: daí em
diante a linha é só o registro do envio.

A RESERVA DO LINK DA FICHA (TSK-1866, decisão do dono de 11/12/2026). Desde
então o consultor só digita o NOME do jovem; o resto a família preenche na
ficha do Eliteens (TSK-1865), cujo link vai ao contratante junto com o
contrato, pelo n8n. O link nasce aqui, ANTES do n8n: no *Finalizar*, a tela
pede `POST /api/venda/eliteens/ficha`, e esta linha nasce `reservado`, com o
`ficha_token` e a `ficha_expira_em`, sem corpo. Depois do n8n, a rota do
pré-cadastro confirma a reserva (monta o corpo, com o mesmo token, e a linha
vira `pendente_envio`) e tenta o POST. O token é segredo (quem o tem abre a
ficha de um menor): o Admin não o mostra, nenhum log o leva, e ele é APAGADO
quando o Eliteens responde 200/201 — dali em diante, quem gera link novo é o
Eliteens. A reserva de venda que o n8n bloqueou (ou que nunca saiu) nunca vai
ao Eliteens, e o reenvio a apaga depois de `servicos.VIDA_DA_RESERVA`.
"""
from django.db import models


class PreCadastroEliteens(models.Model):
    class Situacao(models.TextChoices):
        # O link da ficha reservado no *Finalizar*, antes do n8n (TSK-1866): sem
        # corpo, e nunca reenviado. A rota do pré-cadastro o confirma depois do
        # n8n; a reserva que nunca é confirmada (a venda bloqueada, a que não
        # saiu) o reenvio apaga com 30 dias.
        RESERVADO = "reservado", "reservado (link da ficha, antes do n8n)"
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
    # Na reserva (TSK-1866), o comprovante do último *Finalizar*: a cada nova
    # tentativa a tela traz outro, e o que vai ao n8n é o dela.
    comprovante = models.UUIDField("comprovante da venda")
    # Os comprovantes de TODAS as tentativas desta reserva (TSK-1866), em texto:
    # um *Finalizar* que a tela deu por perdido pode ter chegado ao n8n, e a
    # confirmação e o `--listar` reconhecem qualquer um deles. Só entra aqui o
    # comprovante da mesma pessoa e do mesmo atendimento (`atendimento`).
    comprovantes = models.JSONField("comprovantes das tentativas", default=list, blank=True)
    # O atendimento da tela que reservou (TSK-1866): um id sorteado no
    # navegador, o mesmo nos *Finalizar* repetidos e outro a cada venda nova. O
    # mesmo número de outro atendimento (os cinco dígitos sorteados de novo,
    # até pela mesma pessoa) não leva o link desta venda: é 409.
    atendimento = models.CharField("atendimento da reserva", max_length=64, blank=True, default="")
    corpo = models.JSONField("corpo enviado ao Eliteens", help_text="Vazio na reserva e depois de enviado.")
    # O link da ficha do participante (TSK-1866): `{ELITEENS_URL}/ficha/<token>`.
    # O token (`secrets.token_urlsafe(32)`, 43 letras) é segredo: fora do Admin
    # e do log, e apagado quando o Eliteens o recebe. A validade fica.
    ficha_token = models.CharField("token da ficha", max_length=128, blank=True, default="")
    ficha_expira_em = models.DateTimeField("link da ficha vale até", null=True, blank=True)
    # Quem reservou: o mesmo protocolo devolve o mesmo link só à mesma pessoa (a
    # tela repetindo o *Finalizar*); outra sessão com um comprovante do mesmo
    # número recebe 409, e não o link da ficha de outra família.
    reservado_por = models.ForeignKey(
        "auth.User", on_delete=models.SET_NULL, null=True, blank=True, related_name="+",
        verbose_name="reservado por",
    )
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
