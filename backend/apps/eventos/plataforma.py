"""
A pergunta à Plataforma de Eventos: "quem é este participante?" (TSK-1763).

A rota é da TSK-1762 (plataforma de eventos), no ar desde 06/12/2026:

    POST {EVENTOS_API_URL}/api/integracoes/lobby/participante/
    Authorization: Bearer <LOBBY_INTEGRACAO_CHAVE>
    {"token": "<token do QR>"}   ou   {"codigo": "K7XM"}

O 200 traz `inscricao`, `pessoa`, `empresa` e `evento` (o exemplo inventado está
em `backend/tests/contratos/eventos/participante_200.json`); os erros são
`{"erro", "mensagem"}`: 400 `corpo_invalido`, 401 `chave_invalida`, 404
`nao_encontrado` e 429 `limite` (com `Retry-After`).

O MESMO CUIDADO DO CLIENTE DO CONECTA (`apps/casais/conecta.py`)

- `User-Agent` próprio (a Cloudflare barra o `Python-urllib/3.x`);
- nenhum redirecionamento é seguido: um 3xx vira "sem resposta" e a chave não
  sai daqui para outro destino. A chave vai em `add_unredirected_header`;
- a URL tem de ser https (fora do loopback, o dos testes): a chave nunca anda
  em texto claro;
- o token e o código vão no corpo, nunca na URL (a URL vai para access log);
- teto curto (`TIMEOUT`): a pergunta é feita dentro da requisição do consultor;
- NADA do que entra ou sai (token, código, chave, dado da pessoa) vai ao log.
  O log diz só o motivo de não ter havido resposta.

O QUE SAI DAQUI

`consultar(token=...)` ou `consultar(codigo=...)` devolve o corpo do 200 (um
dict, conferido por cima: tem `pessoa` ou `empresa` como objeto). Levanta
`NaoEncontrado` no 404 do contrato (`erro: "nao_encontrado"`) e `SemResposta` em todo o resto, com um `motivo` curto.
Nada é guardado aqui: a pendência da confirmação e a pausa depois de uma falha
são do `servicos`.
"""
import http.client
import json
import logging
import urllib.error
import urllib.request
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit

from django.conf import settings
from django.utils import timezone

logger = logging.getLogger(__name__)

CAMINHO = "/api/integracoes/lobby/participante/"
USER_AGENT = "LobbySejaAP-Eventos/1.0"
# Em segundos. O consultor está esperando a tela, no balcão do evento.
TIMEOUT = 5
# A resposta do contrato é uma ficha de inscrição. Bem mais que isto não é ela.
TAMANHO_MAXIMO = 256 * 1024
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class NaoEncontrado(Exception):
    """A plataforma disse que não há participante com esse token ou código."""


class SemResposta(Exception):
    """A plataforma não disse nem quem é nem que não achou.

    `motivo`: `nao_configurado` (sem chave ou sem URL https), `indisponivel`
    (5xx, rede, lento), `limite` (o 429), `nao_autorizado` (401/403),
    `dados_invalidos` (400), `rota_ausente` (o 404 sem `nao_encontrado`),
    `redirecionado` ou `resposta_inesperada` (outro 4xx,
    ou um 200 fora do contrato). `tentar_em`: os segundos do `Retry-After`.
    """

    def __init__(self, motivo, tentar_em=None):
        super().__init__(motivo)
        self.motivo = motivo
        self.tentar_em = tentar_em


def configuracao():
    """`(url_base, chave)` se a integração está ligada; `None` se não está.

    Ligada é chave E URL, e a URL em https (ou http só no loopback). Uma URL
    em http fora do loopback mandaria a chave em texto claro: conta como
    desligada, com um ERROR no log.
    """
    chave = str(getattr(settings, "LOBBY_INTEGRACAO_CHAVE", "") or "").strip()
    url = str(getattr(settings, "EVENTOS_API_URL", "") or "").strip().rstrip("/")
    if not chave or not url:
        return None
    try:
        partes = urlsplit(url)
    except ValueError:
        partes = None
    if partes is None or not partes.hostname:
        logger.error("participante: EVENTOS_API_URL inválida; a integração fica desligada")
        return None
    if partes.scheme != "https" and not (partes.scheme == "http" and partes.hostname in LOOPBACK):
        logger.error("participante: EVENTOS_API_URL tem de ser https; a integração fica desligada")
        return None
    return url, chave


def ligada():
    return configuracao() is not None


class _SemRedirecionamento(urllib.request.HTTPRedirectHandler):
    """Não segue 3xx nenhum: `None` faz o `urllib` levantar o `HTTPError` dele."""

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


_ABRIDOR = None


def _abrir(pedido, timeout):
    """O `urlopen`, sem seguir redirecionamento. Montado uma vez por processo."""
    global _ABRIDOR
    if _ABRIDOR is None:
        _ABRIDOR = urllib.request.build_opener(_SemRedirecionamento)
    return _ABRIDOR.open(pedido, timeout=timeout)


def _segundos(retry_after):
    """O `Retry-After` em segundos: número, ou data HTTP. `None` se não der para ler."""
    if not retry_after:
        return None
    texto = str(retry_after).strip()
    if texto.isdigit():
        return int(texto)
    try:
        quando = parsedate_to_datetime(texto)
    except (TypeError, ValueError, IndexError):
        return None
    if quando is None or quando.tzinfo is None:
        return None
    return max(0, int((quando - timezone.now()).total_seconds()))


def _codigo_do_erro(erro_http):
    try:
        corpo = json.loads(erro_http.read(TAMANHO_MAXIMO).decode())
    except Exception:
        return ""
    codigo = corpo.get("erro") if isinstance(corpo, dict) else None
    # Só o código, que é do contrato. A `mensagem` não vai ao log: é texto livre.
    return codigo if isinstance(codigo, str) and codigo.isidentifier() else ""


def _traduz(erro_http):
    """O `HTTPError` da plataforma, em `NaoEncontrado` ou `SemResposta`."""
    status = erro_http.code
    if 300 <= status < 400:
        logger.error(
            "participante: a plataforma respondeu %s (redirecionamento) — confira o "
            "EVENTOS_API_URL; o redirecionamento não foi seguido", status,
        )
        return SemResposta("redirecionado")
    codigo = _codigo_do_erro(erro_http)
    if status == 404:
        # Só o 404 do contrato é "não achei". Outro 404 (a rota que mudou, o
        # EVENTOS_API_URL errado, uma página da borda) é a integração quebrada: o
        # consultor não pode ver "não achei" para todo crachá sem ninguém saber.
        if codigo == "nao_encontrado":
            return NaoEncontrado()
        logger.error(
            "participante: a plataforma respondeu 404 fora do contrato — a rota está no ar? "
            "Confira também o EVENTOS_API_URL",
        )
        return SemResposta("rota_ausente")
    if status == 429:
        tentar_em = _segundos(erro_http.headers.get("Retry-After"))
        logger.warning("participante: limite da plataforma (429); tentar em %s s", tentar_em)
        return SemResposta("limite", tentar_em)
    if status in (401, 403):
        logger.error(
            "participante: a plataforma recusou a chave do Lobby (HTTP %s, erro=%s) — "
            "confira LOBBY_INTEGRACAO_CHAVE", status, codigo or "?",
        )
        return SemResposta("nao_autorizado")
    if status == 400:
        logger.error("participante: a plataforma recusou o corpo (400, erro=%s)", codigo or "?")
        return SemResposta("dados_invalidos")
    if 400 <= status < 500:
        logger.error("participante: a plataforma respondeu %s, fora do contrato (erro=%s)", status, codigo or "?")
        return SemResposta("resposta_inesperada")
    logger.warning("participante: plataforma sem resposta (HTTP %s)", status)
    return SemResposta("indisponivel")


def consultar(token=None, codigo=None):
    """O corpo do 200 da plataforma, para UM dos dois. Levanta `NaoEncontrado`
    ou `SemResposta`.

    `token` e `codigo` em texto, já conferidos por quem chama
    (`servicos.entrada_da_busca`).
    """
    if (token is None) == (codigo is None):
        raise ValueError("consultar: um, e só um, de token e código")
    ligacao = configuracao()
    if ligacao is None:
        raise SemResposta("nao_configurado")
    url, chave = ligacao

    corpo = {"token": token} if token is not None else {"codigo": codigo}
    pedido = urllib.request.Request(url + CAMINHO, data=json.dumps(corpo).encode(), method="POST")
    pedido.add_header("Content-Type", "application/json")
    pedido.add_header("Accept", "application/json")
    pedido.add_header("User-Agent", USER_AGENT)
    # `add_unredirected_header`: mesmo que um dia alguém troque o abridor por um
    # que siga 3xx, a chave não vai junto.
    pedido.add_unredirected_header("Authorization", f"Bearer {chave}")

    try:
        with _abrir(pedido, TIMEOUT) as resposta:
            bruto = resposta.read(TAMANHO_MAXIMO)
    except urllib.error.HTTPError as erro:
        raise _traduz(erro) from None
    except (urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError,
            ValueError) as erro:
        # Só o tipo: a mensagem de um `URLError` pode trazer a URL inteira.
        logger.warning("participante: plataforma inalcançável (%s)", type(erro).__name__)
        raise SemResposta("indisponivel") from None

    try:
        dados = json.loads(bruto)
    except ValueError:
        dados = None
    if not isinstance(dados, dict) or not (
        isinstance(dados.get("pessoa"), dict) or isinstance(dados.get("empresa"), dict)
    ):
        logger.error("participante: a plataforma respondeu 200 fora do contrato")
        raise SemResposta("resposta_inesperada")
    return dados
