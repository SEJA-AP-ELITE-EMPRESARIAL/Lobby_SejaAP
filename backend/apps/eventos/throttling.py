"""
Tetos das rotas do participante de evento (TSK-1763), por pessoa.

A plataforma de eventos limita a chave do Lobby a 60 consultas por minuto, para
o Lobby inteiro. Sem teto por pessoa, um vendedor (ou um script com a sessão
dele) varreria os códigos de 4 caracteres e esgotaria o balde de todos. 20 por
minuto sobra para quem digita um código errado algumas vezes no balcão.
"""
from apps.contas.throttling import PorPessoaThrottle


class BuscaThrottle(PorPessoaThrottle):
    scope = "eventos_busca"


class ConfirmacaoThrottle(PorPessoaThrottle):
    scope = "eventos_confirmacao"
