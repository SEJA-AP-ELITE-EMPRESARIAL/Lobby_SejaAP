"""
O Eliteens (TSK-1840, 09/12/2026): o que o pagamento tem de respeitar.

O responsável (pessoa física) ou, desde a TSK-1848, uma empresa contrata, e o
jovem participa, numa turma do mês da venda. Quem contrata não entra no
comprovante: aqui só o dinheiro. Decisões do dono de 09/12/2026:

- o VALOR TOTAL é LIVRE: o consultor digita, sem tabela e sem gerente — o
  caminho da APN. Não está no catálogo nem no Admin Lobby, e o Conecta não é
  perguntado (o Eliteens não tem a regra do Elite Empresarial do Casais);
- o PAGAMENTO é o do Casais: Pix à vista, boleto à vista, boleto parcelado e
  cartão em até 12×, com o dia de vencimento e o primeiro vencimento.

O que o comprovante (`apps.vendas.servicos`) confere, sem tabela contra a qual
conferir o total, é a coerência do pagamento — as mesmas regras na emissão e na
validação do n8n:

- `valor_total` maior que zero;
- `modalidade` `a_vista` (uma parcela) ou `parcelada` (de 2 a 12);
- `forma` `pix` (só à vista), `boleto` (à vista ou parcelado) ou `cartao` (1 a
  12×: 1× é à vista);
- `valor_parcela` = total ÷ parcelas, arredondado ao centavo (`valor_da_parcela`),
  a regra do `round2` com que o Lobby divide parcelas (o Casais e o cronograma do
  Elite). À vista, é o próprio total.

O dia de vencimento e o primeiro vencimento não entram: são datas, e o
comprovante guarda só o que é dinheiro (o porquê está em `_valores_normalizados`).
"""
from decimal import Decimal

from apps.catalogo.models import arredonda

MODALIDADES = ("a_vista", "parcelada")
FORMAS = ("pix", "boleto", "cartao")
PARCELAS_MAX = 12

# Um centavo de folga entre a parcela da tela e a daqui, pelo motivo da
# `TOLERANCIA` do comprovante: o `round2` da tela é ponto flutuante, e 4,35 ÷ 2
# sai 2,17 lá e 2,18 aqui (2,175 em binário fica um fio abaixo da metade). À
# vista não há divisão: a parcela é o próprio total, sem folga.
TOLERANCIA = Decimal("0.01")


def valor_da_parcela(total: Decimal, parcelas: int) -> Decimal:
    """Total ÷ parcelas, no centavo, com a metade para cima (o `round2` da tela)."""
    return arredonda(total / parcelas)


def problema_do_pagamento(total: Decimal, modalidade: str, forma: str, parcelas: int,
                          valor_parcela: Decimal) -> str | None:
    """A frase do que não fecha no pagamento, ou `None` se tudo fecha.

    `total` e `valor_parcela` chegam como Decimal finitos de duas casas, e
    `parcelas` como inteiro (quem normaliza é o comprovante).
    """
    if total <= 0:
        return "O valor total do Eliteens tem de ser maior que zero."
    if modalidade not in MODALIDADES:
        return "Modalidade de pagamento do Eliteens inválida (à vista ou parcelada)."
    if forma not in FORMAS:
        return "Forma de pagamento do Eliteens inválida (Pix, boleto ou cartão)."
    if not 1 <= parcelas <= PARCELAS_MAX:
        return f"O Eliteens parcela de 1 a {PARCELAS_MAX} vezes."
    if modalidade == "a_vista" and parcelas != 1:
        return "Pagamento à vista é uma parcela só."
    if modalidade == "parcelada" and parcelas < 2:
        return f"Pagamento parcelado é de 2 a {PARCELAS_MAX} vezes."
    if forma == "pix" and modalidade != "a_vista":
        return "O Pix do Eliteens é só à vista."
    if parcelas == 1 and valor_parcela != total:
        reais = "R$ " + f"{total:.2f}".replace(".", ",")
        return f"À vista, a parcela é o próprio valor total ({reais})."
    esperado = valor_da_parcela(total, parcelas)
    if abs(valor_parcela - esperado) > TOLERANCIA:
        reais = "R$ " + f"{esperado:.2f}".replace(".", ",")
        return f"O valor da parcela não confere com o total dividido pelas parcelas ({reais})."
    # Cada parcela maior que zero, e a última (o total menos as outras) também:
    # R$ 0,06 em 10× daria 10 de R$ 0,01, mais que o total; e a folga de um
    # centavo deixaria passar a parcela negativa de um total ínfimo.
    if valor_parcela <= 0 or total - valor_parcela * (parcelas - 1) <= 0:
        return f"O valor total não se divide em {parcelas} parcelas maiores que zero."
    return None
