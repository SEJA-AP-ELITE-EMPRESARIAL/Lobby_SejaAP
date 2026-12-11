"""
As rotas do Eliteens: a reserva do link da ficha (TSK-1866), ANTES do n8n, e o
pré-cadastro (TSK-1850), DEPOIS. As duas com a sessão do Lobby (`JWTRevalidado`:
sem ela, 401 antes de tudo) e o comprovante DESTA venda (assinado por este
servidor, do fluxo `eliteens` e com o mesmo protocolo).

`POST /api/venda/eliteens/ficha` — a tela chama no *Finalizar*, depois do
comprovante e antes do POST ao n8n. Sem o link, a venda não sai.

    Corpo: {"comprovante": "<uuid>.<hmac>", "numero_venda": "ELT-…",
            "atendimento": "<o id que a tela sorteia a cada venda>"}

    201  {"protocolo", "ficha_url", "ficha_expira_em"}  reservado agora;
    200  o mesmo, de novo: o mesmo protocolo, da mesma pessoa e do mesmo
         atendimento, ainda reservado (o *Finalizar* repetido, com outro
         comprovante) devolve o MESMO link;
    403  o comprovante não é desta venda (outro protocolo, outro fluxo,
         adulterado, de outro servidor, ou vencido): nada é gravado;
    409  o número já é de outra venda (reservado por outra pessoa ou por outro
         atendimento, ou já confirmado): nada muda, e a tela troca o número;
    400  o corpo fora da forma (sem o `atendimento`, por exemplo);
    422  o mesmo número passou de 50 tentativas (`MAX_COMPROVANTES_DA_RESERVA`):
         nada muda, e a venda não sai;
    503  sem `ELITEENS_URL` neste servidor (ou fora de https, ou com ?, # ou
         usuário e senha): nada é gravado;
    429  o teto por pessoa (`LOBBY_RATE_ELITEENS_FICHA`).

`POST /api/venda/eliteens/pre-cadastro` — a tela chama depois do sucesso da
venda no n8n, com o comprovante que foi ao n8n (o da última reserva).

    Corpo: {"comprovante": "<uuid>.<hmac>", "pre_cadastro": {…preCadastroDoEliteens…}}
    (o comprovante é o que foi ao n8n: um dos que a reserva guardou)

    201  {"protocolo", "situacao"}  a reserva confirmada agora; a situação é a da
         primeira tentativa (`enviado`, `pendente_envio` ou `erro`);
    200  {"protocolo", "situacao"}  o mesmo protocolo de novo, com qualquer
         comprovante da reserva: a linha que já existe, como está, sem outro POST;
    403  o comprovante não é desta venda (outro protocolo, outro fluxo, ou não
         é deste servidor): nada é gravado;
    409  o número não tem a reserva do link (uma aba de antes da TSK-1866), a
         reserva é de outra pessoa, ou
         tem a de OUTRA venda (outro comprovante): nada é gravado (ERROR no log);
    400  o corpo fora da forma (`campos` diz quais): nada é gravado;
    422  um CNPJ de teste no corpo (TSK-1846): nada é gravado, e nada vai ao
         Eliteens (a tela nem chama a rota na venda de teste);
    429  o teto por pessoa (`LOBBY_RATE_ELITEENS_PRE_CADASTRO`).

Para a tela, `pendente_envio` é a linha discreta "O cadastro no Eliteens será
reenviado."; `erro` (o Eliteens recusou: ninguém reenvia sozinho) e qualquer
4xx daqui pedem para avisar a coordenação. A venda já foi, e nada aqui a desfaz.

O token da ficha só sai na resposta da reserva (dentro do `ficha_url`): nunca
em log nem em mensagem de erro.
"""
import logging

from rest_framework import status
from rest_framework.decorators import (
    api_view,
    authentication_classes,
    permission_classes,
    throttle_classes,
)
from rest_framework.permissions import IsAuthenticated
from rest_framework.response import Response

from apps.contas.autenticacao import JWTRevalidado

from . import servicos
from .throttling import FichaThrottle, PreCadastroThrottle

logger = logging.getLogger(__name__)

RECUSA_DO_COMPROVANTE = "O comprovante não é desta venda."


def _resposta(corpo, codigo):
    resposta = Response(corpo, status=codigo)
    resposta["Cache-Control"] = "no-store"
    return resposta


@api_view(["POST"])
@authentication_classes([JWTRevalidado])
@permission_classes([IsAuthenticated])
@throttle_classes([FichaThrottle])
def ficha(request):
    try:
        reserva, base, criada = servicos.reservar_ficha(request.data, request.user)
    except servicos.FichaNaoConfigurada:
        logger.error("reserva da ficha do Eliteens sem ELITEENS_URL (ou fora de https): a venda não sai")
        return _resposta(
            {"erro": "O link da ficha do Eliteens não está configurado neste servidor (ELITEENS_URL). "
                     "A venda não foi enviada: avise a equipe técnica."},
            status.HTTP_503_SERVICE_UNAVAILABLE,
        )
    except servicos.ComprovanteRecusado as erro:
        # Sem dado da venda no log: só o motivo e quem tentou.
        logger.warning("reserva da ficha do Eliteens recusada (%s), sessão de %s", erro, request.user.pk)
        return _resposta({"erro": RECUSA_DO_COMPROVANTE}, status.HTTP_403_FORBIDDEN)
    except servicos.OutraVendaComOMesmoNumero:
        return _resposta(
            {"erro": "Este número de contrato já é de outra venda.", "motivo": "numero_de_outra_venda"},
            status.HTTP_409_CONFLICT,
        )
    except servicos.TentativasDemais:
        return _resposta(
            {"erro": "Este número de contrato passou do limite de tentativas de envio. "
                     "A venda não foi enviada: avise a equipe técnica."},
            status.HTTP_422_UNPROCESSABLE_ENTITY,
        )
    except servicos.PreCadastroInvalido as erro:
        logger.warning("reserva da ficha do Eliteens fora da forma: %s", erro)
        return _resposta(
            {"erro": "O pedido do link da ficha veio fora da forma.", "campos": erro.campos},
            status.HTTP_400_BAD_REQUEST,
        )
    return _resposta(
        {
            "protocolo": reserva.protocolo,
            "ficha_url": servicos.link_da_ficha(base, reserva),
            "ficha_expira_em": servicos.instante(reserva.ficha_expira_em),
        },
        status.HTTP_201_CREATED if criada else status.HTTP_200_OK,
    )


@api_view(["POST"])
@authentication_classes([JWTRevalidado])
@permission_classes([IsAuthenticated])
@throttle_classes([PreCadastroThrottle])
def pre_cadastro(request):
    try:
        pre, criado = servicos.registrar(request.data, request.user)
    except servicos.VendaDeTeste as erro:
        logger.warning("pré-cadastro do Eliteens com CNPJ de teste recusado, sessão de %s", request.user.pk)
        return _resposta({"erro": str(erro)}, status.HTTP_422_UNPROCESSABLE_ENTITY)
    except servicos.ComprovanteRecusado as erro:
        # Sem dado da venda no log: só o motivo e quem tentou.
        logger.warning("pré-cadastro do Eliteens recusado (%s), sessão de %s", erro, request.user.pk)
        return _resposta({"erro": RECUSA_DO_COMPROVANTE}, status.HTTP_403_FORBIDDEN)
    except servicos.SemReserva:
        return _resposta(
            {"erro": "Esta venda não tem o link da ficha reservado: o cadastro no Eliteens é feito à mão."},
            status.HTTP_409_CONFLICT,
        )
    except servicos.OutraVendaComOMesmoNumero:
        return _resposta(
            {"erro": "Este número de venda já tem o pré-cadastro de outra venda."},
            status.HTTP_409_CONFLICT,
        )
    except servicos.PreCadastroInvalido as erro:
        logger.warning("pré-cadastro do Eliteens fora da forma: %s", erro)
        return _resposta(
            {"erro": "O pré-cadastro do Eliteens veio fora da forma.", "campos": erro.campos},
            status.HTTP_400_BAD_REQUEST,
        )
    return _resposta(
        {"protocolo": pre.protocolo, "situacao": pre.situacao},
        status.HTTP_201_CREATED if criado else status.HTTP_200_OK,
    )
