"""
Os pré-cadastros do Eliteens (TSK-1850) — somente leitura.

Para ver o que ficou pendente de envio ou com erro, e por quê. O `corpo` NÃO
aparece: é dado pessoal, e o lugar de lê-lo é o Eliteens. Nem o token da ficha
(TSK-1866): quem o tem abre a ficha de um menor. A validade do link aparece. O reenvio é o `manage.py reenviar_pre_cadastros_eliteens`
(ver o RUNBOOK), não um botão aqui.
"""
from django.contrib import admin

from .models import PreCadastroEliteens


@admin.register(PreCadastroEliteens)
class PreCadastroEliteensAdmin(admin.ModelAdmin):
    list_display = ("protocolo", "situacao", "tentativas", "criado_em", "enviado_em", "ultimo_erro")
    list_filter = ("situacao", "criado_em")
    search_fields = ("protocolo",)
    ordering = ("-criado_em",)
    fields = readonly_fields = (
        "protocolo", "situacao", "tentativas", "ultimo_erro", "id_no_eliteens", "ficha_expira_em",
        "criado_em", "atualizado_em", "enviado_em",
    )

    def has_add_permission(self, request):
        return False

    def has_change_permission(self, request, obj=None):
        return False

    def has_delete_permission(self, request, obj=None):
        return False
