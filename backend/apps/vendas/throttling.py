"""
Limite da emissão de comprovante.

Teto folgado porque uma venda pode ser reenviada algumas vezes (erro de rede,
correção de cadastro), mas existe para que ninguém use o endpoint como oráculo
— testando valores até descobrir qual passa na conferência contra a tabela.

Por pessoa desde a TSK-1513: a rota passou a exigir a sessão de quem vende, e o
balde é o dela, não o do IP nem o de quem autorizou a negociação.
"""
from apps.contas.throttling import PorPessoaThrottle


class ComprovanteThrottle(PorPessoaThrottle):
    scope = "comprovante"


class CnpjsDeTesteThrottle(PorPessoaThrottle):
    """A lista dos CNPJs de teste (TSK-1846), por pessoa. Balde próprio: a tela a
    pede a cada abertura, como o catálogo, e dividir o balde dele faria o 429
    do catálogo chegar antes (e o da lista deixa a venda de teste sem a lista)."""

    scope = "cnpjs_de_teste"
