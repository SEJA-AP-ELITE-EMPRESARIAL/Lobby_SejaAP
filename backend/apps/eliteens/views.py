"""
A rota do pré-cadastro do Eliteens (TSK-1850).

`POST /api/venda/eliteens/pre-cadastro`, com a sessão do Lobby (`JWTRevalidado`:
sem ela, 401 antes de tudo). A tela chama depois do sucesso da venda no n8n.

    Corpo: {"comprovante": "<uuid>.<hmac>", "pre_cadastro": {…preCadastroDoEliteens…}}

    201  {"protocolo", "situacao"}  gravado agora; a situação é a da primeira
         tentativa (`enviado`, `pendente_envio` ou `erro`);
    200  {"protocolo", "situacao"}  o mesmo protocolo de novo, com o mesmo
         comprovante: a linha que já existe, como está, sem outro POST;
    403  o comprovante não é desta venda (outro protocolo, outro fluxo, ou não
         é deste servidor): nada é gravado;
    409  o número já tem o pré-cadastro de OUTRA venda (outro comprovante): os
         dígitos sorteados coincidiram, e nada é gravado (ERROR no log);
    400  o corpo fora da forma (`campos` diz quais): nada é gravado;
    422  um CNPJ de teste no corpo (TSK-1846): nada é gravado, e nada vai ao
         Eliteens (a tela nem chama a rota na venda de teste);
    429  o teto por pessoa (`LOBBY_RATE_ELITEENS_PRE_CADASTRO`).

Para a tela, `pendente_envio` é a linha discreta "O cadastro no Eliteens será
reenviado."; `erro` (o Eliteens recusou: ninguém reenvia sozinho) e qualquer
4xx daqui pedem para avisar a coordenação. A venda já foi, e nada aqui a desfaz.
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
from .throttling import PreCadastroThrottle

logger = logging.getLogger(__name__)


def _resposta(corpo, codigo):
    resposta = Response(corpo, status=codigo)
    resposta["Cache-Control"] = "no-store"
    return resposta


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
        return _resposta({"erro": "O comprovante não é desta venda."}, status.HTTP_403_FORBIDDEN)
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
