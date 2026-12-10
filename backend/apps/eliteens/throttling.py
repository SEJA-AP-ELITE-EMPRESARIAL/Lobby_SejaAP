"""
Teto da rota do pré-cadastro do Eliteens (TSK-1850), por pessoa.

A tela chama uma vez por venda (e repete duas vezes se o Lobby não responder).
O teto existe para a rota não virar um laço de POSTs ao Eliteens nas mãos de
uma sessão: o mesmo protocolo não faz outro POST, mas cada comprovante novo do
Eliteens faria um.
"""
from apps.contas.throttling import PorPessoaThrottle


class PreCadastroThrottle(PorPessoaThrottle):
    scope = "eliteens_pre_cadastro"
