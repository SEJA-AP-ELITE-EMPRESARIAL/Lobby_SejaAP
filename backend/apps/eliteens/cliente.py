"""
O POST do pré-cadastro ao Eliteens (TSK-1850). A rota é da TSK-1849, no ar:

    POST {ELITEENS_URL}/api/integracoes/lobby/pre-cadastros/
    Authorization: Chave <ELITEENS_INTEGRACAO_CHAVE>
    User-Agent: Lobby/1.0

O QUE O ELITEENS RESPONDE, E O QUE ISSO VIRA AQUI

    201 {id}   a venda nova                       → enviado
    200 {id}   o mesmo `numero_venda` de novo      → enviado (o mesmo id)
    400        validação (`campos`, pelo caminho)  → erro, com os campos
    401        a chave errada ou ausente           → erro
    413        o corpo acima de 16 KB              → erro
    503        o Eliteens sem a chave dele         → pendente (outro 5xx também)
    408, 429   passageiros                        → pendente
    200/201 sem o `id` (não é o Eliteens?)         → pendente
    rede, lento (`TIMEOUT`) ou sem resposta        → pendente

Outro 4xx é erro, e um 3xx também (não é seguido: a URL configurada está
errada, e a chave não sai daqui para outro destino). `erro` não é reenviado
sozinho: é configuração ou dado a corrigir antes (`--incluir-erros` no
comando). `pendente` o cron reenvia.

O MESMO CUIDADO DOS OUTROS CLIENTES (`apps/eventos/plataforma.py`)

- `User-Agent: Lobby/1.0`: o do `urllib` (`Python-urllib/3.x`) é barrado pelo
  proxy do Eliteens;
- nenhum redirecionamento seguido, e a chave em `add_unredirected_header`;
- a URL tem de ser https (http só no loopback, o dos testes): a chave nunca
  anda em texto claro;
- teto curto (`TIMEOUT`): a primeira tentativa é feita dentro da requisição do
  consultor, que já está na tela de sucesso da venda;
- NADA do corpo vai ao log (é dado de menor, e desde a TSK-1866 leva o token
  da ficha): só o número da venda, o status e o código de erro do contrato, e
  os NOMES dos campos recusados.
"""
import http.client
import json
import logging
import urllib.error
import urllib.request
from dataclasses import dataclass
from urllib.parse import urlsplit

from django.conf import settings

from apps.vendas.cnpjs_de_teste import RECUSA_DO_PRE_CADASTRO, cnpj_de_teste_em

logger = logging.getLogger(__name__)

CAMINHO = "/api/integracoes/lobby/pre-cadastros/"
USER_AGENT = "Lobby/1.0"
# Em segundos. O consultor já viu "Venda enviada"; o que não couber aqui o
# reenvio do cron manda depois.
TIMEOUT = 5
# A resposta do contrato é `{id}` ou `{erro, mensagem, campos}`.
TAMANHO_MAXIMO = 64 * 1024
LOOPBACK = {"127.0.0.1", "localhost", "::1"}

ENVIADO = "enviado"
ERRO = "erro"
PENDENTE = "pendente"
NAO_CONFIGURADO = "nao_configurado"


@dataclass(frozen=True)
class Resultado:
    """O que a tentativa deu: `tipo` é `enviado`, `erro`, `pendente` ou
    `nao_configurado` (nem tentou). `motivo` vai ao `ultimo_erro`; `id` é o do
    pré-cadastro no Eliteens, no enviado."""

    tipo: str
    motivo: str = ""
    id: int | None = None


def url_base():
    """A `ELITEENS_URL`, sem a barra do fim; `None` sem ela, ou com ela fora de
    https (fora do loopback), com consulta (`?`), fragmento (`#`) ou usuário e
    senha — estas com um ERROR no log.

    É o começo do link da ficha (TSK-1866, `{ELITEENS_URL}/ficha/<token>`), que
    não precisa da chave, e da rota do pré-cadastro (`configuracao`). A
    consulta e o fragmento ficariam ANTES do `/ficha/<token>` (o link sairia
    quebrado no contrato), e o usuário e a senha iriam no link à família."""
    url = str(getattr(settings, "ELITEENS_URL", "") or "").strip().rstrip("/")
    if not url:
        return None
    try:
        partes = urlsplit(url)
    except ValueError:
        partes = None
    if partes is None or not partes.hostname:
        logger.error("Eliteens: ELITEENS_URL inválida; a integração fica desligada")
        return None
    if partes.scheme != "https" and not (partes.scheme == "http" and partes.hostname in LOOPBACK):
        logger.error("Eliteens: ELITEENS_URL tem de ser https; a integração fica desligada")
        return None
    if partes.query or partes.fragment or "?" in url or "#" in url or partes.username or partes.password:
        logger.error(
            "Eliteens: ELITEENS_URL tem de ser só o endereço base (sem ?, # nem usuário e senha); "
            "a integração fica desligada"
        )
        return None
    return url


def configuracao():
    """`(url_base, chave)` com a integração ligada; `None` sem URL, sem chave, ou
    com a URL fora de https (fora do loopback) — esta com um ERROR no log."""
    chave = str(getattr(settings, "ELITEENS_INTEGRACAO_CHAVE", "") or "").strip()
    if not chave or not str(getattr(settings, "ELITEENS_URL", "") or "").strip():
        return None
    url = url_base()
    if url is None:
        return None
    return url, chave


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


def _json(bruto):
    try:
        dados = json.loads(bruto)
    except (ValueError, UnicodeDecodeError):
        return None
    return dados if isinstance(dados, dict) else None


def _motivo_da_recusa(status, corpo):
    """`HTTP 400 dados_invalidos: aluno.email, responsavel.whatsapp` — o código do
    contrato e os NOMES dos campos, nunca os valores nem a mensagem livre."""
    codigo = corpo.get("erro") if corpo else None
    texto = f"HTTP {status}"
    if isinstance(codigo, str) and codigo.isidentifier():
        texto += f" {codigo}"
    campos = corpo.get("campos") if corpo else None
    if isinstance(campos, dict) and campos:
        nomes = sorted(str(nome)[:60] for nome in campos)
        texto += ": " + ", ".join(nomes)
    return texto[:500]


def _id_de(corpo):
    valor = corpo.get("id") if corpo else None
    return valor if isinstance(valor, int) and not isinstance(valor, bool) and valor > 0 else None


def enviar(corpo, protocolo=""):
    """Um POST do `corpo` ao Eliteens. Nunca levanta: devolve o `Resultado`.

    O corpo com um CNPJ de teste (TSK-1846) não sai: `erro`, com o
    `RECUSA_DO_PRE_CADASTRO`, sem tentar. É o ponto por onde passam a rota e o
    reenvio do cron, então vale também para a linha gravada antes desta regra.
    """
    if cnpj_de_teste_em(corpo):
        logger.warning("pré-cadastro do Eliteens %s: CNPJ de teste, não enviado", protocolo)
        return Resultado(ERRO, RECUSA_DO_PRE_CADASTRO)
    ligacao = configuracao()
    if ligacao is None:
        return Resultado(NAO_CONFIGURADO, "integração com o Eliteens sem ELITEENS_URL ou ELITEENS_INTEGRACAO_CHAVE")
    url, chave = ligacao

    pedido = urllib.request.Request(
        url + CAMINHO,
        data=json.dumps(corpo, ensure_ascii=False).encode("utf-8"),
        method="POST",
    )
    pedido.add_header("Content-Type", "application/json")
    pedido.add_header("Accept", "application/json")
    pedido.add_header("User-Agent", USER_AGENT)
    pedido.add_unredirected_header("Authorization", f"Chave {chave}")

    try:
        with _abrir(pedido, TIMEOUT) as resposta:
            status = resposta.status
            bruto = resposta.read(TAMANHO_MAXIMO)
    except urllib.error.HTTPError as erro:
        status = erro.code
        try:
            bruto = erro.read(TAMANHO_MAXIMO)
        except Exception:
            bruto = b""
    except (urllib.error.URLError, http.client.HTTPException, TimeoutError, OSError, ValueError) as erro:
        # Só o tipo: a mensagem de um `URLError` pode trazer a URL inteira.
        logger.warning("pré-cadastro do Eliteens %s: sem resposta (%s)", protocolo, type(erro).__name__)
        return Resultado(PENDENTE, f"sem resposta do Eliteens ({type(erro).__name__})")

    dados = _json(bruto)
    if status in (200, 201):
        identificador = _id_de(dados)
        if identificador is None:
            # O contrato devolve o `id`. Sem ele, quem respondeu talvez nem seja
            # o Eliteens (uma ELITEENS_URL errada, um proxy): `enviado` é final,
            # então fica pendente, e o teto o leva a `erro`, que aparece.
            logger.warning(
                "pré-cadastro do Eliteens %s: HTTP %s sem o id do contrato; fica pendente", protocolo, status,
            )
            return Resultado(PENDENTE, f"HTTP {status} sem o id do contrato (confira a ELITEENS_URL)")
        logger.info("pré-cadastro do Eliteens %s: HTTP %s, id %s", protocolo, status, identificador)
        return Resultado(ENVIADO, id=identificador)
    motivo = _motivo_da_recusa(status, dados)
    if status >= 500 or status in (408, 429):
        # 408 e 429 são passageiros como o 5xx: o Eliteens não recusou o dado.
        logger.warning("pré-cadastro do Eliteens %s: %s; fica pendente para o reenvio", protocolo, motivo)
        return Resultado(PENDENTE, motivo)
    if 300 <= status < 400:
        logger.error(
            "pré-cadastro do Eliteens %s: HTTP %s (redirecionamento, não seguido) — confira a ELITEENS_URL",
            protocolo, status,
        )
        return Resultado(ERRO, f"HTTP {status} (redirecionamento não seguido: confira a ELITEENS_URL)")
    if status in (401, 403):
        logger.error(
            "pré-cadastro do Eliteens %s: %s — confira a ELITEENS_INTEGRACAO_CHAVE", protocolo, motivo,
        )
        return Resultado(ERRO, motivo)
    if 400 <= status < 500:
        logger.error("pré-cadastro do Eliteens %s: recusado, %s", protocolo, motivo)
        return Resultado(ERRO, motivo)
    # 1xx ou um 2xx fora do contrato (202, 204): ninguém disse que recebeu. O
    # reenvio é seguro (o Eliteens não duplica o mesmo `numero_venda`).
    logger.warning("pré-cadastro do Eliteens %s: HTTP %s, fora do contrato; fica pendente", protocolo, status)
    return Resultado(PENDENTE, f"HTTP {status} fora do contrato")
