"""
O participante de evento no passo Empresa (TSK-1763): a busca, o "É você?" e a
ficha que preenche a venda.

A REGRA (decisão do dono, 06/12/2026)

O código do crachá tem 4 caracteres e vale para qualquer evento e data: um
caractere digitado errado pode cair no código de outra pessoa. Por isso a busca
mostra SÓ o nome, a empresa (razão social) e o evento, e pergunta "É você?". O
CPF, o e-mail, o telefone e o CNPJ só chegam ao navegador depois do sim.

    busca        o navegador manda o código (ou o texto do QR) e recebe nome,
                 empresa, evento e uma `consulta`: um identificador opaco, de
                 32 bytes aleatórios, que vale `VALIDADE` segundos;
    confirmação  o navegador manda a `consulta` e o sim (ou o não) e, no sim,
                 recebe a ficha para preencher os campos.

A `consulta` vale só para quem fez a busca e só uma vez: o sim e o não a gastam.
Vencida, já usada, de outra pessoa ou inventada, a resposta é a mesma.

ONDE A FICHA ESPERA O SIM

No cache `pendencias` (`config/settings.py`): o Redis do Lobby em produção, o
mesmo para os 3 workers do gunicorn (a busca cai num, a confirmação noutro). Com
prazo (`VALIDADE`) e nunca em tabela nem em log. A chave é o sha256 da
`consulta`: quem lê o Redis não tem o identificador que o navegador manda. E
guarda-se só o que o passo Empresa preenche (`ficha`): o RG e as perguntas da
inscrição não entram, porque o passo não tem onde pô-los.

Redis fora: a busca não tem onde guardar a ficha e responde como a plataforma
fora (o consultor digita à mão). Nunca guarda em outro lugar.

O TOKEN DO QR

O token do ingresso também libera a vaga no evento. Ele passa por aqui só para
ir à plataforma: não é guardado, não volta ao navegador e não vai ao log. O log
desta busca diz só "achou" ou "não achou".

A PLATAFORMA FORA

Depois de uma falha (rede, 5xx, lento, 429), ninguém pergunta por
`PAUSA_DEPOIS_DE_FALHA` segundos (ou o `Retry-After` do 429): com 3 workers
síncronos e um teto de 5 s por pergunta, uma plataforma pendurada prenderia o
backend inteiro. A pausa fica no cache `default` (falha aberta).
"""
import hashlib
import logging
import re
import secrets
from dataclasses import dataclass
from urllib.parse import unquote, urlsplit

from django.conf import settings
from django.core.cache import cache, caches

from . import plataforma

logger = logging.getLogger(__name__)

# Em segundos: o tempo de o participante olhar a tela e dizer "sou eu".
VALIDADE = 10 * 60
PAUSA_DEPOIS_DE_FALHA = 30
# O teto da pausa pedida pelo `Retry-After`: um valor absurdo não desliga a busca.
PAUSA_MAXIMA = 5 * 60
CHAVE_DA_PAUSA = "eventos:plataforma:pausa"
MOTIVOS_QUE_PAUSAM = {"indisponivel", "limite"}

# O código impresso no crachá: 4 letras ou números. Espaço e hífen são aceitos
# (a plataforma também aceita) e somem aqui; maiúscula ou minúscula, tanto faz.
CODIGO = re.compile(r"^[A-Z0-9]{4}$")
# O token do ingresso, como vem no QR. Sem espaço e sem nada que não caiba numa
# URL; o formato exato é da plataforma, que diz se ele existe.
TOKEN = re.compile(r"^[A-Za-z0-9_\-.~:=]{8,512}$")
# O link do ingresso: https://eventos.sejaap.com.br/ingresso/<token>.
LINK_DO_INGRESSO = re.compile(r"^/ingresso/([^/]+)/?$")
HOST_DA_PLATAFORMA = "eventos.sejaap.com.br"
# A `consulta` que este módulo gera (`secrets.token_urlsafe(32)`).
CONSULTA = re.compile(r"^[A-Za-z0-9_\-]{43}$")


class PendenciaIndisponivel(Exception):
    """O cache das pendências não respondeu (o Redis fora)."""


@dataclass(frozen=True)
class Entrada:
    """O que vai à plataforma: `campo` é "token" ou "codigo"."""

    campo: str
    valor: str


def normaliza_codigo(texto):
    """O código do crachá em maiúsculas, sem espaço nem hífen. `None` se não for um."""
    if not isinstance(texto, str) or len(texto) > 20:
        return None
    limpo = re.sub(r"[\s\-]", "", texto).upper()
    return limpo if CODIGO.match(limpo) else None


def _hosts_aceitos():
    hosts = {HOST_DA_PLATAFORMA}
    url = str(getattr(settings, "EVENTOS_API_URL", "") or "")
    try:
        host = urlsplit(url).hostname
    except ValueError:
        host = None
    if host:
        hosts.add(host.lower())
    return hosts


def entrada_do_qr(texto):
    """O que o QR do crachá ou do ingresso diz, como `Entrada`. `None` se não é nosso.

    O QR pode trazer o link do ingresso (o token vai sozinho, sem o link), o
    token cru ou o próprio código do crachá. Um QR qualquer (o cardápio, o Wi-Fi)
    não vai à plataforma.
    """
    if not isinstance(texto, str) or len(texto) > 1024:
        return None
    texto = texto.strip()
    codigo = normaliza_codigo(texto)
    if codigo:
        return Entrada("codigo", codigo)
    if re.match(r"^https?://", texto, re.IGNORECASE):
        try:
            partes = urlsplit(texto)
        except ValueError:
            return None
        if (partes.hostname or "").lower() not in _hosts_aceitos():
            return None
        achado = LINK_DO_INGRESSO.match(partes.path)
        if not achado:
            return None
        texto = unquote(achado.group(1))
    return Entrada("token", texto) if TOKEN.match(texto) else None


# ----- A ficha -----

def _texto(valor, maximo=200):
    if not isinstance(valor, str):
        return None
    valor = " ".join(valor.split())
    return valor[:maximo] or None


def _digitos(valor, tamanho):
    if not isinstance(valor, str):
        return None
    digitos = re.sub(r"\D", "", valor)
    return digitos if len(digitos) == tamanho else None


def _email(valor):
    valor = _texto(valor, 254)
    if not valor or " " in valor or not re.match(r"^[^@]+@[^@]+\.[^@]+$", valor):
        return None
    return valor


def _telefone(valor):
    """O `whatsapp` (+55…) no formato do campo Telefone: DDD e número, sem o +55.

    Número de fora do Brasil não cabe no campo (a máscara é a brasileira) e fica
    de fora: o consultor digita.
    """
    if not isinstance(valor, str):
        return None
    digitos = re.sub(r"\D", "", valor)
    if valor.strip().startswith("+") or len(digitos) in (12, 13):
        if digitos.startswith("55") and len(digitos) in (12, 13):
            return digitos[2:]
        return None
    return digitos if len(digitos) in (10, 11) else None


def _data(valor):
    return valor if isinstance(valor, str) and re.match(r"^\d{4}-\d{2}-\d{2}$", valor) else None


def ficha(dados):
    """Do 200 da plataforma, só o que o passo Empresa preenche (e o evento)."""
    pessoa = dados.get("pessoa") if isinstance(dados.get("pessoa"), dict) else {}
    empresa = dados.get("empresa") if isinstance(dados.get("empresa"), dict) else {}
    evento = dados.get("evento") if isinstance(dados.get("evento"), dict) else {}
    return {
        "pessoa": {
            "nome": _texto(pessoa.get("nome")),
            "email": _email(pessoa.get("email")),
            "telefone": _telefone(pessoa.get("whatsapp")),
            "cpf": _digitos(pessoa.get("cpf"), 11),
        },
        "empresa": {
            "cnpj": _digitos(empresa.get("cnpj"), 14),
            "razao_social": _texto(empresa.get("razao_social")),
        },
        "evento": {"nome": _texto(evento.get("nome")), "data": _data(evento.get("data"))},
    }


def resumo(ficha_):
    """O que a busca mostra antes do "É você?": nome, empresa e evento. Nada mais."""
    return {
        "nome": ficha_["pessoa"]["nome"],
        "empresa": ficha_["empresa"]["razao_social"],
        "evento": ficha_["evento"]["nome"],
    }


# ----- A pendência -----

def _chave(consulta):
    return "eventos:consulta:" + hashlib.sha256(consulta.encode()).hexdigest()


def _erros_do_cache():
    try:
        from redis.exceptions import RedisError
    except ImportError:
        return (OSError,)
    return (RedisError, OSError)


def guarda(ficha_, pessoa_id):
    """Guarda a ficha à espera do sim e devolve a `consulta`."""
    consulta = secrets.token_urlsafe(32)
    try:
        caches["pendencias"].set(_chave(consulta), {"dono": pessoa_id, "ficha": ficha_}, VALIDADE)
    except _erros_do_cache() as erro:
        logger.warning("participante: sem onde guardar a confirmação (%s)", type(erro).__name__)
        raise PendenciaIndisponivel() from None
    return consulta


def responde(consulta, pessoa_id, confirmado):
    """Gasta a `consulta` de `pessoa_id` e devolve a ficha (no sim) ou `None`.

    `None` também para a consulta que não vale: vencida, já usada, de outra
    pessoa ou inventada — e a de outra pessoa NÃO é gasta (quem a fez ainda pode
    responder). Levanta `PendenciaIndisponivel` com o Redis fora.
    """
    if not isinstance(consulta, str) or not CONSULTA.match(consulta):
        return None
    pendencias = caches["pendencias"]
    chave = _chave(consulta)
    try:
        guardado = pendencias.get(chave)
        if not isinstance(guardado, dict) or guardado.get("dono") != pessoa_id:
            return None
        # O `delete` diz se fui eu que apaguei: duas confirmações ao mesmo tempo
        # leem a mesma ficha, e só uma a leva.
        if not pendencias.delete(chave):
            return None
    except _erros_do_cache() as erro:
        logger.warning("participante: sem onde ler a confirmação (%s)", type(erro).__name__)
        raise PendenciaIndisponivel() from None
    return guardado.get("ficha") if confirmado else None


# ----- A busca -----

def _em_pausa():
    return cache.get(CHAVE_DA_PAUSA)


def _pausa(erro):
    if erro.motivo not in MOTIVOS_QUE_PAUSAM:
        return
    segundos = erro.tentar_em if erro.tentar_em is not None else PAUSA_DEPOIS_DE_FALHA
    segundos = max(1, min(PAUSA_MAXIMA, int(segundos)))
    cache.set(CHAVE_DA_PAUSA, erro.motivo, segundos)


def buscar(entrada, pessoa_id):
    """Pergunta à plataforma, guarda a ficha e devolve `(consulta, resumo)`.

    Levanta `plataforma.NaoEncontrado`, `plataforma.SemResposta` ou
    `PendenciaIndisponivel`.
    """
    motivo = _em_pausa()
    if motivo:
        raise plataforma.SemResposta(motivo)
    try:
        if entrada.campo == "token":
            dados = plataforma.consultar(token=entrada.valor)
        else:
            dados = plataforma.consultar(codigo=entrada.valor)
    except plataforma.NaoEncontrado:
        logger.info("consulta do participante: não achou")
        raise
    except plataforma.SemResposta as erro:
        _pausa(erro)
        raise
    logger.info("consulta do participante: achou")
    ficha_ = ficha(dados)
    return guarda(ficha_, pessoa_id), resumo(ficha_)
