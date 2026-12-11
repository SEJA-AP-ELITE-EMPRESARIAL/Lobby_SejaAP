"""
Tetos das rotas do Eliteens, por pessoa.

O pré-cadastro (TSK-1850): a tela chama uma vez por venda (e repete duas vezes
se o Lobby não responder). O teto existe para a rota não virar um laço de POSTs
ao Eliteens nas mãos de uma sessão: o mesmo protocolo não faz outro POST, mas
cada comprovante novo do Eliteens faria um.

A reserva do link da ficha (TSK-1866): uma por *Finalizar* (a tela não repete
sozinha). O teto impede uma sessão de encher a tabela de reservas.
"""
from apps.contas.throttling import PorPessoaThrottle


class PreCadastroThrottle(PorPessoaThrottle):
    scope = "eliteens_pre_cadastro"


class FichaThrottle(PorPessoaThrottle):
    scope = "eliteens_ficha"
