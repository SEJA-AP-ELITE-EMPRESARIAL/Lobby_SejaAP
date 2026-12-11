"""
O pré-cadastro do aluno no Eliteens, pelo servidor (TSK-1850), com o link da
ficha do participante (TSK-1866).

O CAMINHO

1. No *Finalizar*, a tela pede o comprovante da venda e, ANTES do n8n, a
   reserva do link da ficha: `POST /api/venda/eliteens/ficha`, com a sessão, o
   comprovante, o número da venda e o id do atendimento da tela
   (`reservar_ficha`). Aqui: o comprovante tem
   de ser DESTA venda (assinado por este servidor, do fluxo `eliteens`, com o
   mesmo protocolo e ainda na validade), e a linha nasce `reservado`, com o
   token (`secrets.token_urlsafe(32)`) e a validade (30 dias da venda). A
   resposta é o `ficha_url` (`{ELITEENS_URL}/ficha/<token>`) e a
   `ficha_expira_em`, que vão no `participante` do JSON do n8n: o link chega à
   família junto com o contrato. O mesmo protocolo, da mesma pessoa e do mesmo
   atendimento, devolve sempre o mesmo link (o *Finalizar* pode ser repetido,
   com outro comprovante); de outra pessoa, de outro atendimento, ou já
   confirmado, é 409 — nunca o link de outra família.
   Sem link (a reserva falhou), a tela NÃO manda a venda ao n8n.
2. A venda vai ao n8n pelo navegador, como sempre (com o comprovante).
3. Com o sucesso, a tela chama `POST /api/venda/eliteens/pre-cadastro` com a
   sessão, o `preCadastroDoEliteens(d, protocolo)` e o comprovante que foi ao
   n8n (`registrar`): um dos comprovantes da reserva. Sem reserva, 409 e nada é
   gravado (uma aba de antes da TSK-1866). A trava NÃO prova que o n8n aceitou
   a venda (um consultor pode emitir um comprovante e chamar a rota direto): o
   comprovante que o n8n não validou passa, com um WARNING no log, e a
   coordenação ainda aprova cada pendente lá.
4. O corpo do contrato do Eliteens (TSK-1865) é montado AQUI (`montar_corpo`):
   do jovem só o nome; o contratante e a empresa da tela; o link (o token da
   reserva); o consultor da sessão, a data da venda e o pagamento do que o
   comprovante ASSINOU (nunca do que o navegador mandou à parte). O corpo é
   montado campo a campo, e o resto do que vier é ignorado.
5. A reserva vira `pendente_envio`, com o corpo, e só então vem o POST
   (`tentar_enviar`). A confirmação de novo, com qualquer comprovante da
   reserva (os das tentativas do mesmo atendimento), não faz outro POST; com
   um comprovante que NÃO é da reserva é outra venda que sorteou o mesmo
   número, e a rota responde 409. E só confirma quem reservou: outra sessão,
   mesmo com um comprovante da lista, também é 409.

A falha do Eliteens não volta à venda: a linha fica `pendente_envio` e o
`manage.py reenviar_pre_cadastros_eliteens` (o cron) tenta de novo, com o mesmo
token, até o teto (`TETO_DE_TENTATIVAS`). Recusa do Eliteens (4xx) vira `erro`,
sem reenvio sozinho. Quando o Eliteens o recebe (200/201), o corpo e o token
são apagados da linha: dali em diante, quem gera link novo é o Eliteens. A
reserva nunca confirmada (a venda que o n8n bloqueou, a que não saiu) nunca vai
ao Eliteens, e o reenvio a apaga depois de `VIDA_DA_RESERVA`.

NADA do corpo vai ao log: é dado pessoal, e leva o token. O log leva o
protocolo, a situação e o motivo (o status e o código do contrato, e os NOMES
dos campos recusados). O token nunca vai a log nem a mensagem de erro.
"""
import datetime
import logging
import re
import secrets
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
# O link da ficha vale 30 dias a partir da venda (a emissão do comprovante); o
# Eliteens aceita de hoje a hoje + 90. A reserva que não foi confirmada nesse
# tempo (a venda bloqueada pelo n8n, a que nunca saiu) o reenvio apaga.
VIDA_DO_LINK = datetime.timedelta(days=30)
VIDA_DA_RESERVA = datetime.timedelta(days=30)
# `secrets.token_urlsafe(32)`: 43 letras de [A-Za-z0-9_-]; o Eliteens aceita de 43 a 128.
BYTES_DO_TOKEN = 32
# O id do atendimento que a tela sorteia (`idDoAtendimentoEliteens`, 32 letras
# hexadecimais), com folga para outro formato.
_ATENDIMENTO = re.compile(r"[A-Za-z0-9_-]{16,64}")
# Quantos comprovantes uma reserva guarda (um por *Finalizar*; o teto por
# pessoa da rota já é de 60 por hora), para a lista não crescer sem fim. Nenhum
# é descartado (qualquer um pode ter chegado ao n8n): passou disso, a reserva
# recusa a tentativa (`TentativasDemais`), e a venda não sai.
MAX_COMPROVANTES_DA_RESERVA = 50

ORIGENS = ("pro", "externo")
MODALIDADES = ("completa", "online", "presencial")
_TURMA = re.compile(r"ELT-\d{4}-(0[1-9]|1[0-2])")
_DATA = re.compile(r"\d{4}-\d{2}-\d{2}")
# Os tetos do contrato do Eliteens (TSK-1849 e TSK-1865), conferidos aqui para o
# corpo nunca passar dos 16 KB de lá.
MAX_NOME = 120
MAX_EMPRESA = 200
MAX_CONTRATANTE = 200
MAX_ENDERECO = 300
MAX_EMAIL = 254
MAX_CONSULTOR = 150
# O endereço chega da tela em uma linha; uma maior que isto não é endereço.
MAX_ENDERECO_DA_TELA = 2000
TIPOS_DE_CONTRATANTE = ("PF", "PJ")


class ComprovanteRecusado(Exception):
    """O comprovante não é desta venda (ou não existe, ou não é deste servidor)."""


class OutraVendaComOMesmoNumero(Exception):
    """O protocolo já tem pré-cadastro, de outra venda (outro comprovante)."""


class VendaDeTeste(Exception):
    """O pré-cadastro leva um CNPJ de teste (TSK-1846): não é gravado nem enviado."""


class SemReserva(Exception):
    """A venda não tem o link da ficha reservado (uma aba de antes da TSK-1866)."""


class TentativasDemais(Exception):
    """O mesmo número passou de `MAX_COMPROVANTES_DA_RESERVA` tentativas."""


class FichaNaoConfigurada(Exception):
    """Sem a `ELITEENS_URL` (ou fora de https) não há link da ficha para reservar."""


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


def _opcional(conversor):
    """O contato que só ajuda (o telefone e o e-mail do contratante): fora da
    forma, fica de fora, sem recusar o pré-cadastro — a venda já foi."""

    def ler(valor):
        try:
            return conversor(valor)
        except (ValueError, TypeError):
            return ""

    return ler


def _linha(valor, maximo):
    """Um texto numa linha só, cortado em `maximo` letras (o endereço do
    contratante: o Eliteens aceita até 300, e ele só ajuda a família)."""
    if valor is None:
        valor = ""
    if not isinstance(valor, str) or len(valor) > MAX_ENDERECO_DA_TELA:
        raise ValueError
    return " ".join(valor.split())[:maximo].rstrip()


def da_tela(dados):
    """O pré-cadastro da tela (`preCadastroDoEliteens`, TSK-1866), limpo, ou `PreCadastroInvalido`.

    Confere a FORMA (tipos, tamanhos, datas, as escolhas da etapa Turma); a
    validação do que é regra do cadastro é do Eliteens, e a recusa dele fica
    registrada no `ultimo_erro`. Só os campos conhecidos saem daqui: um `cpf`,
    um `nascimento` ou um `endereco` do jovem a mais ficam para trás. O telefone
    e o e-mail do contratante só valem na pessoa física (na empresa, o Eliteens
    nem os lê).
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

    contratante = dados.get("contratante")
    if not isinstance(contratante, dict):
        erros.append("contratante")
        contratante = None
    else:
        ler("contratante.tipo", lambda v: _escolha(v, TIPOS_DE_CONTRATANTE), contratante)
        ler("contratante.nome", lambda v: _texto(v, MAX_CONTRATANTE, obrigatorio=True), contratante)
        ler("contratante.endereco", lambda v: _linha(v, MAX_ENDERECO), contratante)
        ler("contratante.telefone", _opcional(lambda v: _digitos(v, 13)), contratante)
        ler("contratante.email", _opcional(lambda v: _texto(v, MAX_EMAIL)), contratante)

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
    do_contratante = {
        "tipo": limpo["contratante.tipo"],
        "nome": limpo["contratante.nome"],
        "endereco": limpo["contratante.endereco"],
    }
    if do_contratante["tipo"] == "PF":
        # Opcionais, e só quando a venda os tem; fora do formato, o Eliteens os
        # ignora sem recusar a venda.
        for campo in ("telefone", "email"):
            if limpo[f"contratante.{campo}"]:
                do_contratante[campo] = limpo[f"contratante.{campo}"]
    return {
        "aluno": {"nome": limpo["nome"]},
        "contratante": do_contratante,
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


def instante(quando):
    """Em Brasília, com o fuso: `2026-12-10T09:00:05-03:00`."""
    return timezone.localtime(quando).isoformat(timespec="seconds")


def montar_corpo(limpo, comprovante, consultor, reserva):
    """O JSON do contrato do Eliteens para a venda com a ficha (TSK-1865), na ordem dele.

    `vendido_em` é a emissão do comprovante (o instante do *Finalizar*, no
    relógio do servidor), em Brasília e com o fuso. A `ficha` é a da reserva:
    o mesmo token que foi ao contrato, pelo n8n. O `responsavel` não vai: na
    venda nova, o Eliteens não o lê (a família o preenche na ficha).
    """
    return {
        "numero_venda": comprovante.protocolo,
        "vendido_em": instante(comprovante.emitido_em),
        "consultor": consultor_da_sessao(consultor),
        "aluno": limpo["aluno"],
        "contratante": limpo["contratante"],
        "ficha": {"token": reserva.ficha_token, "expira_em": instante(reserva.ficha_expira_em)},
        "empresa": limpo["empresa"],
        "origem": limpo["origem"],
        "modalidade": limpo["modalidade"],
        "turma": limpo["turma"],
        "inicio": limpo["inicio"],
        "pagamento": pagamento_assinado(comprovante),
    }


# --- reservar, confirmar e enviar --------------------------------------------------------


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


def link_da_ficha(base, reserva):
    """`{ELITEENS_URL}/ficha/<token>`: a página pública da ficha no Eliteens (TSK-1865)."""
    return f"{base}/ficha/{reserva.ficha_token}"


def reservar_ficha(corpo, consultor):
    """Reserva o link da ficha desta venda, ANTES do n8n (TSK-1866).

    Devolve `(reserva, url_base, criada)`. Confere a configuração (sem
    `ELITEENS_URL`, `FichaNaoConfigurada`) e o comprovante, que tem de ser
    desta venda e ainda estar na validade (é o do *Finalizar* de agora).

    O mesmo protocolo de novo, da mesma pessoa, do mesmo atendimento da tela
    (o `atendimento`, sorteado no navegador a cada venda) e ainda `reservado`,
    devolve a MESMA reserva (o mesmo token e a mesma validade), e guarda o
    comprovante novo: é ele que vai ao n8n, e que a confirmação vai trazer (a
    lista `comprovantes` guarda os de antes, que talvez também tenham chegado
    lá). De outra pessoa, de outro atendimento (outra venda da mesma pessoa que
    sorteou o mesmo número) ou já confirmado, é `OutraVendaComOMesmoNumero`
    (409), sem mexer em nada: o link da ficha de uma família nunca vai ao
    contrato de outra.
    """
    if not isinstance(corpo, dict):
        raise PreCadastroInvalido(["corpo"])
    atendimento = corpo.get("atendimento")
    if not isinstance(atendimento, str) or not _ATENDIMENTO.fullmatch(atendimento):
        raise PreCadastroInvalido(["atendimento"])
    base = cliente.url_base()
    if base is None:
        raise FichaNaoConfigurada()
    comprovante = comprovante_da_venda(corpo.get("comprovante"), corpo.get("numero_venda"))
    if comprovante.expirado:
        raise ComprovanteRecusado("comprovante vencido")

    existente = _gravado(comprovante.protocolo)
    if existente is None:
        try:
            # O ponto de salvamento: duas reservas juntas da mesma venda, a
            # segunda bate no índice único e acha a primeira.
            with transaction.atomic():
                reserva = PreCadastroEliteens.objects.create(
                    protocolo=comprovante.protocolo,
                    comprovante=comprovante.pk,
                    corpo={},
                    situacao=Situacao.RESERVADO,
                    ficha_token=secrets.token_urlsafe(BYTES_DO_TOKEN),
                    ficha_expira_em=comprovante.emitido_em + VIDA_DO_LINK,
                    reservado_por=consultor,
                    atendimento=atendimento,
                    comprovantes=[str(comprovante.pk)],
                )
            return reserva, base, True
        except IntegrityError:
            existente = _gravado(comprovante.protocolo)
            if existente is None:
                raise
    return _a_mesma_reserva(existente, comprovante, consultor, atendimento), base, False


def _a_mesma_reserva(existente, comprovante, consultor, atendimento):
    """A reserva que já existe, se ela é da mesma venda repetindo o *Finalizar*:
    ainda `reservado`, da mesma pessoa e do mesmo atendimento da tela. Guarda o
    comprovante novo (e o acrescenta à lista das tentativas)."""
    if (
        existente.situacao == Situacao.RESERVADO
        and existente.reservado_por_id == getattr(consultor, "pk", None)
        and existente.atendimento == atendimento
    ):
        if existente.comprovante == comprovante.pk:
            return existente
        with transaction.atomic():
            linha = (
                PreCadastroEliteens.objects.select_for_update()
                .filter(pk=existente.pk, situacao=Situacao.RESERVADO)
                .first()
            )
            if linha is not None:
                novo = str(comprovante.pk)
                if novo not in linha.comprovantes:
                    if len(linha.comprovantes) >= MAX_COMPROVANTES_DA_RESERVA:
                        logger.error(
                            "reserva da ficha do Eliteens %s: %s tentativas do mesmo número; a venda não sai",
                            linha.protocolo, len(linha.comprovantes),
                        )
                        raise TentativasDemais(linha.protocolo)
                    linha.comprovantes = [*linha.comprovantes, novo]
                linha.comprovante = comprovante.pk
                linha.save(update_fields=["comprovante", "comprovantes", "atualizado_em"])
                return linha
    logger.error(
        "reserva da ficha do Eliteens %s: o número já é de outra venda (%s); nada foi reservado",
        existente.protocolo, existente.situacao,
    )
    raise OutraVendaComOMesmoNumero(existente.protocolo)


def registrar(corpo, consultor):
    """Confirma a reserva desta venda, depois do n8n, e tenta enviar. Devolve
    `(pre_cadastro, confirmado_agora)`.

    A reserva tem de existir (senão `SemReserva`, sem gravar nada), ser da
    mesma pessoa que reservou (senão `OutraVendaComOMesmoNumero`: o token de um
    comprovante passa pelo n8n, e quem o lesse lá não confirma a reserva de
    outra pessoa com um pré-cadastro inventado), e o comprovante tem de ser um
    dos dela (o da última reserva, ou o de um
    *Finalizar* anterior do mesmo atendimento, que talvez tenha chegado ao n8n
    apesar do erro na tela); outro comprovante com o mesmo número é outra venda
    (`OutraVendaComOMesmoNumero`). A confirmação grava o comprovante que ela
    trouxe (o pagamento e a data da venda saem dele). A confirmação de novo,
    com qualquer comprovante da reserva, devolve a linha como está, sem outro
    POST ao Eliteens (quem cuida do pendente é o reenvio).

    Com um CNPJ de teste em qualquer lugar do corpo (TSK-1846; na PJ, o
    `empresa.cnpj`), `VendaDeTeste` antes de tudo: nada é gravado, nada vai ao
    Eliteens, e o comprovante nem é olhado. A tela nem chama a rota na venda de
    teste; quem chega aqui é uma aba antiga ou um POST montado à mão. O CNPJ
    que só vira o de teste na limpeza (separador fora da máscara) é recusado do
    mesmo jeito, depois do comprovante e antes de confirmar.
    """
    if cnpj_de_teste_em(corpo):
        raise VendaDeTeste(RECUSA_DO_PRE_CADASTRO)
    if not isinstance(corpo, dict):
        raise PreCadastroInvalido(["corpo"])
    dados = corpo.get("pre_cadastro")
    if not isinstance(dados, dict):
        raise PreCadastroInvalido(["pre_cadastro"])
    comprovante = comprovante_da_venda(corpo.get("comprovante"), dados.get("numero_venda"))

    reserva = _gravado(comprovante.protocolo)
    if reserva is None:
        # A venda foi ao n8n sem o link (uma aba aberta antes da TSK-1866): sem
        # a reserva não há token, e o contrato não levou a ficha. A coordenação
        # cadastra à mão (a tela pede para avisá-la).
        logger.error(
            "pré-cadastro do Eliteens %s sem a reserva do link da ficha; nada foi gravado (sessão de %s)",
            comprovante.protocolo, getattr(consultor, "pk", None),
        )
        raise SemReserva(comprovante.protocolo)
    _a_mesma_venda(reserva, comprovante)
    if reserva.reservado_por_id is not None and reserva.reservado_por_id != getattr(consultor, "pk", None):
        logger.error(
            "pré-cadastro do Eliteens %s: a sessão de %s não é a que reservou o link; nada foi gravado",
            reserva.protocolo, getattr(consultor, "pk", None),
        )
        raise OutraVendaComOMesmoNumero(reserva.protocolo)
    if reserva.situacao != Situacao.RESERVADO:
        return reserva, False

    corpo_do_eliteens = montar_corpo(da_tela(dados), comprovante, consultor, reserva)
    if cnpj_de_teste_em(corpo_do_eliteens):
        # A conferência de cima só tira a máscara (ponto, hífen, barra e
        # espaço); a limpeza da tela tira todo não dígito, e um POST montado à
        # mão ("11,111,111/1000-00") só vira o CNPJ de teste aqui. Antes de
        # confirmar: a reserva fica como está, e nada vai ao Eliteens.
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
    # Pelo banco, e só se ainda estiver reservada: dois pedidos juntos da mesma
    # venda, um confirma e o outro acha a linha.
    confirmou = PreCadastroEliteens.objects.filter(pk=reserva.pk, situacao=Situacao.RESERVADO).update(
        situacao=Situacao.PENDENTE_ENVIO, corpo=corpo_do_eliteens, comprovante=comprovante.pk,
        atualizado_em=timezone.now(),
    )
    reserva.refresh_from_db()
    if not confirmou:
        return _a_mesma_venda(reserva, comprovante), False
    # A primeira tentativa vai na ordem do contrato, como antes da TSK-1866: o
    # `jsonb` do Postgres devolve as chaves em outra ordem (o JSON é o mesmo).
    reserva.corpo = corpo_do_eliteens
    tentar_enviar(reserva)
    return reserva, True


def _gravado(protocolo):
    return PreCadastroEliteens.objects.filter(protocolo=protocolo).first()


def comprovantes_da_linha(linha):
    """Os comprovantes da linha, em texto: os das tentativas da reserva
    (TSK-1866) e o atual (o único, nas linhas de antes da TSK-1866)."""
    return {str(linha.comprovante), *linha.comprovantes}


def _a_mesma_venda(existente, comprovante):
    """A linha que já existe, se ela é desta venda (um comprovante dela: a tela
    repetindo, ou um *Finalizar* anterior do mesmo atendimento). Outro
    comprovante com o mesmo número é OUTRA venda: os cinco dígitos sorteados do
    protocolo coincidiram. Devolver a linha da primeira calaria o segundo
    aluno; o 409 faz a tela pedir para avisar a coordenação."""
    if str(comprovante.pk) not in comprovantes_da_linha(existente):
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
        # O corpo sai junto: é dado pessoal, e o Eliteens já o tem. E o token da
        # ficha (TSK-1866): dali em diante, quem gera link novo é o Eliteens.
        linha.update(
            situacao=Situacao.ENVIADO, enviado_em=agora, ultimo_erro="", id_no_eliteens=resultado.id,
            tentativas=F("tentativas") + 1, atualizado_em=agora, corpo={}, ficha_token="",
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
    tentando agora. Desde a TSK-1866 a linha nasce na reserva, antes do n8n, e
    a confirmação pode vir bem depois (o *Finalizar* repetido, um n8n lento):
    a recém-confirmada, ainda sem tentativa, também fica de fora. A
    `reservado` nunca entra, nem pelo número: sem a confirmação depois do n8n,
    não há venda a mandar."""
    agora = agora or timezone.now()
    limite = agora - ESPERA_DO_REENVIO
    if protocolos:
        filtro = Q(protocolo__in=protocolos) & ~Q(situacao__in=(Situacao.ENVIADO, Situacao.RESERVADO))
    else:
        filtro = Q(situacao=Situacao.PENDENTE_ENVIO, tentativas__lt=teto)
        if incluir_erros:
            erros = Q(situacao=Situacao.ERRO)
            for prefixo in RECUSAS_DE_DADO:
                erros &= ~Q(ultimo_erro__startswith=prefixo)
            filtro |= erros
    return (
        PreCadastroEliteens.objects.filter(filtro, criado_em__lte=limite)
        .exclude(tentativas=0, atualizado_em__gt=limite)
        .order_by("criado_em", "pk")
    )


def apagar_reservas_vencidas(agora=None):
    """Apaga as reservas do link da ficha (TSK-1866) com mais de
    `VIDA_DA_RESERVA`, que nunca foram confirmadas: a venda que o n8n bloqueou,
    a que não saiu, a que ficou numa aba fechada. O link já venceu, e o token
    não serve a ninguém. Devolve quantas apagou.

    A reserva com um comprovante que o n8n VALIDOU (o contrato pode ter saído
    com o link, e a confirmação não chegou) deixa, antes de sumir, um ERROR no
    log com o protocolo: é o registro que fica para a coordenação conferir se
    o aluno foi cadastrado à mão (o `--listar` a mostrava até aqui)."""
    agora = agora or timezone.now()
    vencidas = PreCadastroEliteens.objects.filter(
        situacao=Situacao.RESERVADO, criado_em__lte=agora - VIDA_DA_RESERVA,
    )
    for linha in vencidas.only("pk", "protocolo", "comprovante", "comprovantes"):
        if ComprovanteVenda.objects.filter(pk__in=comprovantes_da_linha(linha), consumido_em__isnull=False).exists():
            logger.error(
                "reserva da ficha do Eliteens %s apagada com 30 dias, mas o n8n validou a venda: o contrato "
                "pode ter saído com o link, e o Eliteens não recebeu o pré-cadastro. Confira se o aluno foi "
                "cadastrado à mão",
                linha.protocolo,
            )
    apagadas, _ = vencidas.delete()
    return apagadas
