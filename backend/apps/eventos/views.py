"""
As rotas do participante de evento no passo Empresa (TSK-1763).

Só a sessão da tela de quem vende (`JWTRevalidado`, declarada em cada uma, como
no Casais e na presença): sem ela, 401 antes de qualquer pergunta à plataforma.
Todas com `Cache-Control: no-store`.

`GET /api/eventos/integracao`
    `{"ligada": bool}`: com a chave e a URL configuradas. Desligada, a tela
    mostra o aviso no lugar do botão e do campo.

`POST /api/eventos/participante/busca`
    Corpo: `{"codigo": "k7xm"}` (o digitado) ou `{"qr": "<o texto lido>"}`.
    200  `{"consulta", "nome", "empresa", "evento", "validade"}` — e nada mais:
         nem CPF, nem RG, nem e-mail, nem telefone, nem CNPJ;
    400  o corpo sem um, e só um, dos dois, ou o código que não tem 4 caracteres;
    404  `Não achei esse participante.` — para tudo o que não acha, inclusive o
         QR que não é de ingresso (que nem vai à plataforma);
    503  a plataforma fora (ou o Redis, ou a integração desligada), com
         `motivo`: a tela avisa e o consultor digita à mão;
    429  o teto por pessoa (`LOBBY_RATE_EVENTOS_BUSCA`).

`POST /api/eventos/participante/confirmacao`
    Corpo: `{"consulta": "...", "confirmado": true|false}`.
    200  no sim: `{"pessoa": {nome, email, telefone, cpf}, "empresa": {cnpj,
         razao_social}, "evento": {nome, data}}`;
    204  no não: a ficha é apagada e nada vai ao navegador;
    404  a consulta que não vale (vencida, já usada, de outra pessoa) — no sim.
         No não, a resposta é o 204 de sempre;
    400  o corpo fora do formato; 503 o Redis fora; 429 o teto por pessoa.
"""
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

from . import plataforma, servicos
from .throttling import BuscaThrottle, ConfirmacaoThrottle

NAO_ACHEI = "Não achei esse participante."
FORA = "Não deu para consultar a plataforma de eventos agora. Preencha os dados à mão."
DESLIGADA = "A busca de participante de evento está desligada. Preencha os dados à mão."
CODIGO_INVALIDO = "O código do crachá tem 4 letras ou números."
CORPO_INVALIDO = "Digite o código do crachá ou leia o QR."
NAO_VALE = "Essa busca não vale mais. Busque o participante de novo."


def _resposta(corpo, codigo=status.HTTP_200_OK):
    resposta = Response(corpo, status=codigo)
    # Atrás da Cloudflare: a resposta de um não pode ficar na borda para outro.
    resposta["Cache-Control"] = "no-store"
    return resposta


@api_view(["GET"])
@authentication_classes([JWTRevalidado])
@permission_classes([IsAuthenticated])
def integracao(request):
    return _resposta({"ligada": plataforma.ligada()})


@api_view(["POST"])
@authentication_classes([JWTRevalidado])
@permission_classes([IsAuthenticated])
@throttle_classes([BuscaThrottle])
def busca(request):
    if not plataforma.ligada():
        return _resposta({"erro": DESLIGADA, "motivo": "desligada"}, status.HTTP_503_SERVICE_UNAVAILABLE)
    dados = request.data if isinstance(request.data, dict) else {}
    tem_codigo, tem_qr = "codigo" in dados, "qr" in dados
    if tem_codigo == tem_qr:
        return _resposta({"erro": CORPO_INVALIDO}, status.HTTP_400_BAD_REQUEST)
    if tem_codigo:
        codigo = servicos.normaliza_codigo(dados.get("codigo"))
        if codigo is None:
            return _resposta({"erro": CODIGO_INVALIDO}, status.HTTP_400_BAD_REQUEST)
        entrada = servicos.Entrada("codigo", codigo)
    else:
        entrada = servicos.entrada_do_qr(dados.get("qr"))
        if entrada is None:
            # Um QR que não é de ingresso: não vai à plataforma, e a frase é a
            # mesma do código que não existe.
            return _resposta({"erro": NAO_ACHEI}, status.HTTP_404_NOT_FOUND)

    try:
        consulta, resumo = servicos.buscar(entrada, request.user.pk)
    except plataforma.NaoEncontrado:
        return _resposta({"erro": NAO_ACHEI}, status.HTTP_404_NOT_FOUND)
    except plataforma.SemResposta as erro:
        return _resposta({"erro": FORA, "motivo": erro.motivo}, status.HTTP_503_SERVICE_UNAVAILABLE)
    except servicos.PendenciaIndisponivel:
        return _resposta({"erro": FORA, "motivo": "sem_cache"}, status.HTTP_503_SERVICE_UNAVAILABLE)
    return _resposta({"consulta": consulta, **resumo, "validade": servicos.VALIDADE})


@api_view(["POST"])
@authentication_classes([JWTRevalidado])
@permission_classes([IsAuthenticated])
@throttle_classes([ConfirmacaoThrottle])
def confirmacao(request):
    dados = request.data if isinstance(request.data, dict) else {}
    consulta, confirmado = dados.get("consulta"), dados.get("confirmado")
    if not isinstance(consulta, str) or not isinstance(confirmado, bool):
        return _resposta({"erro": NAO_VALE}, status.HTTP_400_BAD_REQUEST)
    try:
        ficha = servicos.responde(consulta, request.user.pk, confirmado)
    except servicos.PendenciaIndisponivel:
        return _resposta({"erro": FORA, "motivo": "sem_cache"}, status.HTTP_503_SERVICE_UNAVAILABLE)
    if not confirmado:
        return _resposta(None, status.HTTP_204_NO_CONTENT)
    if ficha is None:
        return _resposta({"erro": NAO_VALE}, status.HTTP_404_NOT_FOUND)
    return _resposta(ficha)
