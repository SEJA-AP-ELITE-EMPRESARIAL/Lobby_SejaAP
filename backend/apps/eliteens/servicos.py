"""
O pré-cadastro do aluno no Eliteens, pelo servidor (TSK-1850).

O CAMINHO

1. A venda vai ao n8n pelo navegador, como sempre (com o comprovante).
2. Com o sucesso, a tela chama `POST /api/venda/eliteens/pre-cadastro` com a
   sessão do Lobby, o `preCadastroDoEliteens(d, protocolo)` e o comprovante.
3. Aqui (`registrar`): o comprovante tem de ser DESTA venda — assinado por este
   servidor, do fluxo `eliteens` e com o mesmo protocolo. Sem essa trava,
   qualquer sessão criaria aluno pendente no Eliteens com o número de qualquer
   venda. A trava NÃO prova que o n8n aceitou a venda (um consultor pode emitir
   um comprovante e chamar a rota direto): o comprovante que o n8n não validou
   passa, com um WARNING no log, e a coordenação ainda aprova cada pendente lá.
4. O corpo do contrato do Eliteens (TSK-1849) é montado AQUI (`montar_corpo`):
   o jovem, o responsável e a empresa da tela, o consultor da sessão, a data
   da venda e o pagamento do que o comprovante ASSINOU (nunca do que o
   navegador mandou à parte). CPF e endereço do jovem nunca entram: o corpo é
   montado campo a campo, e o resto do que vier é ignorado.
5. Grava `PreCadastroEliteens` e só então tenta o POST (`tentar_enviar`). O
   mesmo protocolo de novo (o mesmo comprovante) não grava outra linha nem faz
   outro POST; com OUTRO comprovante é outra venda que sorteou o mesmo número,
   e a rota responde 409.

A falha do Eliteens não volta à venda: a linha fica `pendente_envio` e o
`manage.py reenviar_pre_cadastros_eliteens` (o cron) tenta de novo, até o teto
(`TETO_DE_TENTATIVAS`). Recusa do Eliteens (4xx) vira `erro`, sem reenvio
sozinho. Quando o Eliteens o recebe, o corpo é apagado da linha.

NADA do corpo vai ao log: é dado de menor. O log leva o protocolo, a situação e
o motivo (o status e o código do contrato, e os NOMES dos campos recusados).
"""
import datetime
import logging
import re
from decimal import Decimal, InvalidOperation

from django.db import IntegrityError, transaction
from django.db.models import F, Q
from django.utils import timezone

from apps.vendas.cnpjs_de_teste import RECUSA_DO_PRE_CADASTRO, cnpj_de_teste_em
from apps.vendas.models import ComprovanteVenda
from apps.vendas.servicos import comprovante_assinado

from . import cliente
from .models import PreCadastroEliteens

logger = logging.getLogger(__name__)

Situacao = PreCadastroEliteens.Situacao

# Quantas tentativas um pendente tem antes de virar `erro` (sem reenvio
# sozinho). Com o cron a cada 30 minutos do RUNBOOK, um dia inteiro.
TETO_DE_TENTATIVAS = 48
# O reenvio deixa de lado a linha recém-criada: a primeira tentativa é a da
# própria rota, que pode estar no ar (o `cliente.TIMEOUT`).
ESPERA_DO_REENVIO = datetime.timedelta(minutes=2)

ORIGENS = ("pro", "externo")
MODALIDADES = ("completa", "online", "presencial")
_TURMA = re.compile(r"ELT-\d{4}-(0[1-9]|1[0-2])")
_DATA = re.compile(r"\d{4}-\d{2}-\d{2}")
# Os tetos do contrato do Eliteens (TSK-1849), conferidos aqui para o corpo
# nunca passar dos 16 KB de lá.
MAX_NOME = 120
MAX_EMPRESA = 200
MAX_EMAIL = 254
MAX_CONSULTOR = 150


class ComprovanteRecusado(Exception):
    """O comprovante não é desta venda (ou não existe, ou não é deste servidor)."""


class OutraVendaComOMesmoNumero(Exception):
    """O protocolo já tem pré-cadastro, de outra venda (outro comprovante)."""


class VendaDeTeste(Exception):
    """O pré-cadastro leva um CNPJ de teste (TSK-1846): não é gravado nem enviado."""


class PreCadastroInvalido(Exception):
    """O que a tela mandou não tem a forma do pré-cadastro: `campos` diz quais."""

    def __init__(self, campos):
        self.campos = sorted(campos)
        super().__init__(", ".join(self.campos))


# --- o que a tela manda ---------------------------------------------------------------


def _texto(valor, maximo, obrigatorio=False):
    if valor is None:
        valor = ""
    if not isinstance(valor, str):
        raise ValueError
    texto = " ".join(valor.split())
    if len(texto) > maximo or (obrigatorio and not texto):
        raise ValueError
    return texto


def _data(valor):
    if not isinstance(valor, str) or not _DATA.fullmatch(valor):
        raise ValueError
    datetime.date.fromisoformat(valor)
    return valor


def _digitos(valor, maximo):
    if valor is None:
        valor = ""
    if not isinstance(valor, str):
        raise ValueError
    digitos = re.sub(r"\D", "", valor)
    if len(digitos) > maximo:
        raise ValueError
    return digitos


def _escolha(valor, opcoes):
    if valor not in opcoes:
        raise ValueError
    return valor


def _turma(valor):
    if not isinstance(valor, str) or not _TURMA.fullmatch(valor):
        raise ValueError
    return valor


def da_tela(dados):
    """O pré-cadastro da tela (`preCadastroDoEliteens`), limpo, ou `PreCadastroInvalido`.

    Confere a FORMA (tipos, tamanhos, datas, as escolhas da etapa Turma); a
    validação do que é regra do cadastro (e-mail, idade, WhatsApp) é do
    Eliteens, e a recusa dele fica registrada no `ultimo_erro`. Só os campos
    conhecidos saem daqui: um `cpf` ou `endereco` a mais fica para trás.
    """
    if not isinstance(dados, dict):
        raise PreCadastroInvalido(["pre_cadastro"])
    limpo, erros = {}, []

    def ler(nome, conversor, origem=dados, chave=None):
        try:
            limpo[nome] = conversor((origem or {}).get(chave or nome.rsplit(".", 1)[-1]))
        except (ValueError, TypeError):
            erros.append(nome)

    ler("nome", lambda v: _texto(v, MAX_NOME, obrigatorio=True))
    ler("nascimento", _data)
    ler("email", lambda v: _texto(v, MAX_EMAIL))

    responsavel = dados.get("responsavel")
    if not isinstance(responsavel, dict):
        erros.append("responsavel")
        responsavel = None
    else:
        ler("responsavel.nome", lambda v: _texto(v, MAX_NOME, obrigatorio=True), responsavel)
        ler("responsavel.whatsapp", lambda v: _digitos(v, 13), responsavel)
        ler("responsavel.email", lambda v: _texto(v, MAX_EMAIL), responsavel)

    empresa = dados.get("empresa")
    if empresa is not None and not isinstance(empresa, dict):
        erros.append("empresa")
    elif empresa is not None:
        ler("empresa.cnpj", lambda v: _digitos(v, 14), empresa)
        ler("empresa.nome", lambda v: _texto(v, MAX_EMPRESA, obrigatorio=True), empresa)
        if limpo.get("empresa.cnpj") == "":
            erros.append("empresa.cnpj")

    ler("origem", lambda v: _escolha(v, ORIGENS))
    ler("modalidade", lambda v: _escolha(v, MODALIDADES))
    ler("inicio", _data)
    ler("turma", _turma)

    if erros:
        raise PreCadastroInvalido(erros)
    return {
        "aluno": {"nome": limpo["nome"], "nascimento": limpo["nascimento"], "email": limpo["email"]},
        "responsavel": {
            "nome": limpo["responsavel.nome"],
            "whatsapp": limpo["responsavel.whatsapp"],
            "email": limpo["responsavel.email"],
        },
        "empresa": (
            {"cnpj": limpo["empresa.cnpj"], "nome": limpo["empresa.nome"]} if empresa is not None else None
        ),
        "origem": limpo["origem"],
        "modalidade": limpo["modalidade"],
        "turma": limpo["turma"],
        "inicio": limpo["inicio"],
    }


# --- o corpo do contrato do Eliteens -------------------------------------------------


def _numero(texto):
    """"6564.00" -> 6564; "547.50" -> 547.5. O Eliteens quer número, não texto."""
    valor = Decimal(str(texto))
    return int(valor) if valor == valor.to_integral_value() else float(valor)


def pagamento_assinado(comprovante):
    """O pagamento do contrato, do que o comprovante ASSINOU: forma, parcelas,
    valor de cada uma e o total. `ComprovanteRecusado` se o bloco não está lá."""
    valores = comprovante.valores or {}
    eliteens = valores.get("eliteens")
    try:
        return {
            "forma": str(eliteens["forma"]),
            "qtd_parcelas": int(eliteens["qtd_parcelas"]),
            "valor_parcela": _numero(eliteens["valor_parcela"]),
            "valor_total": _numero(valores["valor_total"]),
        }
    except (KeyError, TypeError, ValueError, InvalidOperation):
        raise ComprovanteRecusado("o comprovante não tem o pagamento do Eliteens") from None


def consultor_da_sessao(usuario):
    """O `enviado_por` da sessão: o nome (ou o e-mail, sem nome) e o e-mail."""
    email = (usuario.email or "").strip()
    nome = usuario.get_full_name() or email
    return {"nome": " ".join(nome.split())[:MAX_CONSULTOR], "email": email}


def montar_corpo(limpo, comprovante, consultor):
    """O JSON do contrato do Eliteens (TSK-1849), na ordem dele.

    `vendido_em` é a emissão do comprovante (o instante do *Finalizar*, no
    relógio do servidor), em Brasília e com o fuso.
    """
    return {
        "numero_venda": comprovante.protocolo,
        "vendido_em": timezone.localtime(comprovante.emitido_em).isoformat(timespec="seconds"),
        "consultor": consultor_da_sessao(consultor),
        "aluno": limpo["aluno"],
        "responsavel": limpo["responsavel"],
        "empresa": limpo["empresa"],
        "origem": limpo["origem"],
        "modalidade": limpo["modalidade"],
        "turma": limpo["turma"],
        "inicio": limpo["inicio"],
        "pagamento": pagamento_assinado(comprovante),
    }


# --- gravar e enviar --------------------------------------------------------------------


def comprovante_da_venda(token, numero_venda):
    """O comprovante, se ele é desta venda: assinado aqui, do Eliteens e do mesmo
    protocolo. Senão, `ComprovanteRecusado` (com o motivo, para o log)."""
    comprovante = comprovante_assinado(token)
    if comprovante is None:
        raise ComprovanteRecusado("comprovante desconhecido ou com a assinatura errada")
    if comprovante.fluxo != ComprovanteVenda.Fluxo.ELITEENS:
        raise ComprovanteRecusado(f"comprovante de outro fluxo ({comprovante.fluxo})")
    if not isinstance(numero_venda, str) or comprovante.protocolo != numero_venda:
        raise ComprovanteRecusado("comprovante de outra venda")
    return comprovante


def registrar(corpo, consultor):
    """Confere, grava e tenta enviar. Devolve `(pre_cadastro, criado)`.

    O mesmo protocolo de novo devolve a linha que já existe, como está, sem
    outro POST ao Eliteens (quem cuida do pendente é o reenvio).

    Com um CNPJ de teste em qualquer lugar do corpo (TSK-1846; na PJ, o
    `empresa.cnpj`), `VendaDeTeste` antes de tudo: nada é gravado, nada vai ao
    Eliteens, e o comprovante nem é olhado. A tela nem chama a rota na venda de
    teste; quem chega aqui é uma aba antiga ou um POST montado à mão. O CNPJ
    que só vira o de teste na limpeza (separador fora da máscara) é recusado do
    mesmo jeito, depois do comprovante e antes de gravar.
    """
    if cnpj_de_teste_em(corpo):
        raise VendaDeTeste(RECUSA_DO_PRE_CADASTRO)
    if not isinstance(corpo, dict):
        raise PreCadastroInvalido(["corpo"])
    dados = corpo.get("pre_cadastro")
    if not isinstance(dados, dict):
        raise PreCadastroInvalido(["pre_cadastro"])
    comprovante = comprovante_da_venda(corpo.get("comprovante"), dados.get("numero_venda"))

    existente = _gravado(comprovante.protocolo)
    if existente is not None:
        return _a_mesma_venda(existente, comprovante), False

    corpo_do_eliteens = montar_corpo(da_tela(dados), comprovante, consultor)
    if cnpj_de_teste_em(corpo_do_eliteens):
        # A conferência de cima só tira a máscara (ponto, hífen, barra e
        # espaço); a limpeza da tela tira todo não dígito, e um POST montado à
        # mão ("11,111,111/1000-00") só vira o CNPJ de teste aqui. Antes do
        # `create`: nem gravado.
        raise VendaDeTeste(RECUSA_DO_PRE_CADASTRO)
    if comprovante.consumido_em is None:
        # A rota aceita o comprovante só assinado (o contrato da TSK-1850), mas o
        # caminho normal é o n8n validá-lo ANTES de responder à tela. Sem a
        # validação, ou o n8n deixou a venda passar sem ela (o Lobby fora, a
        # saída "Conferir"), ou alguém chamou a rota sem mandar a venda: fica o
        # rastro, sem dado do aluno.
        logger.warning(
            "pré-cadastro do Eliteens %s: o comprovante não passou pela validação do n8n "
            "(/api/venda/validar); confira a venda. Sessão de %s",
            comprovante.protocolo, getattr(consultor, "pk", None),
        )
    try:
        # O ponto de salvamento: dois pedidos juntos da mesma venda, o segundo
        # bate no índice único e acha o primeiro.
        with transaction.atomic():
            pre = PreCadastroEliteens.objects.create(
                protocolo=comprovante.protocolo, comprovante=comprovante.pk, corpo=corpo_do_eliteens,
            )
    except IntegrityError:
        existente = _gravado(comprovante.protocolo)
        if existente is None:
            raise
        return _a_mesma_venda(existente, comprovante), False
    tentar_enviar(pre)
    return pre, True


def _gravado(protocolo):
    return PreCadastroEliteens.objects.filter(protocolo=protocolo).first()


def _a_mesma_venda(existente, comprovante):
    """A linha que já existe, se ela é desta venda (o mesmo comprovante: a tela
    repetindo). Outro comprovante com o mesmo número é OUTRA venda: os cinco
    dígitos sorteados do protocolo coincidiram. Devolver a linha da primeira
    calaria o segundo aluno; o 409 faz a tela pedir para avisar a coordenação."""
    if existente.comprovante != comprovante.pk:
        logger.error(
            "pré-cadastro do Eliteens %s: outra venda com o mesmo número (outro comprovante); "
            "o segundo aluno não foi gravado",
            existente.protocolo,
        )
        raise OutraVendaComOMesmoNumero(existente.protocolo)
    return existente


def tentar_enviar(pre, teto=TETO_DE_TENTATIVAS):
    """Um POST da linha ao Eliteens, e a situação que ele dá. Nunca levanta.

    Atualiza pelo banco, e não pelo objeto: a resposta tardia de uma tentativa
    não desfaz o `enviado` de outra que chegou antes. Sem a integração
    configurada, nem tenta: a linha fica como está, sem contar tentativa, e o
    aviso vai ao log.
    """
    resultado = cliente.enviar(pre.corpo, pre.protocolo)
    agora = timezone.now()
    linha = PreCadastroEliteens.objects.filter(pk=pre.pk)
    if resultado.tipo == cliente.NAO_CONFIGURADO:
        logger.warning(
            "pré-cadastro do Eliteens %s gravado e pendente de envio: %s", pre.protocolo, resultado.motivo,
        )
        linha.exclude(situacao=Situacao.ENVIADO).update(ultimo_erro=resultado.motivo, atualizado_em=agora)
    elif resultado.tipo == cliente.ENVIADO:
        # O corpo sai junto: é dado de menor, e o Eliteens já o tem.
        linha.update(
            situacao=Situacao.ENVIADO, enviado_em=agora, ultimo_erro="", id_no_eliteens=resultado.id,
            tentativas=F("tentativas") + 1, atualizado_em=agora, corpo={},
        )
    else:
        situacao = Situacao.ERRO if resultado.tipo == cliente.ERRO else Situacao.PENDENTE_ENVIO
        linha.exclude(situacao=Situacao.ENVIADO).update(
            situacao=situacao, ultimo_erro=resultado.motivo[:500], tentativas=F("tentativas") + 1,
            atualizado_em=agora,
        )
        pre.refresh_from_db()
        if pre.situacao == Situacao.PENDENTE_ENVIO and pre.tentativas >= teto:
            motivo = f"desistiu depois de {pre.tentativas} tentativas; a última: {resultado.motivo}"
            logger.error("pré-cadastro do Eliteens %s: %s", pre.protocolo, motivo)
            linha.filter(situacao=Situacao.PENDENTE_ENVIO).update(
                situacao=Situacao.ERRO, ultimo_erro=motivo[:500], atualizado_em=agora,
            )
    pre.refresh_from_db()
    return resultado


# O `ultimo_erro` do dado que o Eliteens recusou (o `_motivo_da_recusa` do
# cliente): reenviar não muda nada, e o aluno vai à mão. E o do CNPJ de teste
# (TSK-1846), que o envio nunca manda: reenviar também não muda nada.
RECUSAS_DE_DADO = ("HTTP 400", "HTTP 413", RECUSA_DO_PRE_CADASTRO)


def fila_do_reenvio(incluir_erros=False, teto=TETO_DE_TENTATIVAS, agora=None, protocolos=None):
    """O que o reenvio tenta, do mais antigo ao mais novo: os pendentes abaixo do
    teto e, com `incluir_erros`, também os `erro` de configuração (a chave, a
    URL, o teto: uma tentativa cada, por pedido de quem corrigiu). Os `erro` de
    DADO (400, 413) não entram: a coordenação os cadastra à mão, e um reenvio
    depois poderia criar o aluno de novo lá; nem o do CNPJ de teste (TSK-1846),
    que o envio nunca manda. Com `protocolos`, só esses (o que
    não foi enviado, de qualquer tipo): é a escolha explícita de quem opera,
    e mesmo assim o envio não manda o CNPJ de teste (`cliente.enviar`). A
    linha recém-criada fica de fora (`ESPERA_DO_REENVIO`): a rota pode estar
    tentando agora."""
    agora = agora or timezone.now()
    if protocolos:
        filtro = Q(protocolo__in=protocolos) & ~Q(situacao=Situacao.ENVIADO)
    else:
        filtro = Q(situacao=Situacao.PENDENTE_ENVIO, tentativas__lt=teto)
        if incluir_erros:
            erros = Q(situacao=Situacao.ERRO)
            for prefixo in RECUSAS_DE_DADO:
                erros &= ~Q(ultimo_erro__startswith=prefixo)
            filtro |= erros
    return (
        PreCadastroEliteens.objects.filter(filtro, criado_em__lte=agora - ESPERA_DO_REENVIO)
        .order_by("criado_em", "pk")
    )
