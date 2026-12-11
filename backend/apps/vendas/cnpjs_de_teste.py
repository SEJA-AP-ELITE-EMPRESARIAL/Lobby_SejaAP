"""
Os CNPJs de TESTE (TSK-1846, pedido do dono).

Para vender pelo Lobby e testar os fluxos sem gerar contrato, sem cadastrar no
Omie, sem entrar nas métricas e sem mexer nas automações do n8n. Quem gera o
contrato e cadastra no Omie e no Conecta é o n8n, e quem posta no n8n é o
navegador do Lobby: a barreira que não toca no n8n é o Lobby não postar.

- O NAVEGADOR (`index.html`, `enviaVenda`) não chama o webhook de envio nem pede
  o comprovante quando a venda leva um CNPJ daqui: mostra "Venda de TESTE: nada
  foi enviado" e o payload que teria saído. Nada é gravado (o comprovante é o
  que as métricas contam como venda) e nenhum teto de venda é gasto.
- O pré-cadastro do Eliteens (TSK-1850), que o SERVIDOR manda ao Eliteens
  depois da venda: a tela não o pede na venda de teste, a rota o recusa (422)
  sem gravar, e o envio (`apps.eliteens.cliente.enviar`, por onde passam a rota
  e o reenvio do cron) não manda corpo com um CNPJ daqui.
- O SERVIDOR recusa o comprovante (`servicos.emitir`, 422) e a validação do
  n8n (`views.validar_comprovante`, `valido: false`) quando um deles vem no
  corpo. A validação só recebe o `comprovante_valores` (o n8n não repassa o
  resto do payload), e é nele que a tela de hoje manda o `cnpj` (não assinado).
  O que isso pega: um POST montado à mão com o CNPJ nesse bloco, e o Casais de
  uma aba aberta com o `index.html` de antes desta entrega (o
  `casais.documento`). O que NÃO pega: os outros cinco fluxos de uma aba de
  antes, e um POST no webhook com o CNPJ só no topo do payload (sem
  comprovante, ele segue o caminho de sempre do `comprovante_ausente`). Fechar
  isso pediria o n8n comparar o CNPJ do topo com o do bloco, e o n8n não muda
  nesta entrega.

A lista é a mesma do Conecta (TSK-1844, `CNPJS_DE_TESTE` de
`apps/governanca/models/cliente.py` no ConectaAP), só com dígitos, e mora AQUI e
só aqui: o navegador a recebe por `GET /api/venda/cnpjs-de-teste` (`views`), e
o `normaliza_cnpj` do Casais a lê daqui. Mudou lá, muda aqui.

O valor é o nome que a consulta do CNPJ preenche no lugar da Receita. Os três
falsos (o dígito verificador não fecha, de propósito: nunca existem na Receita)
passam na validação SÓ por estarem aqui, e não vão ao webhook `brasilapi-cnpj`.
O real (`None`) passa no dígito e segue a consulta normal; a venda dele também
não sai para o n8n.

Somente leitura (`MappingProxyType`), como no Conecta.
"""
import re
from types import MappingProxyType

CNPJS_DE_TESTE = MappingProxyType({
    "11111111100000": "Empresa Teste 1",  # 11.111.111/1000-00, falso
    "22222222200000": "Empresa Teste 2",  # 22.222.222/2000-00, falso
    "33333333300000": "Empresa Teste 3",  # 33.333.333/3000-00, falso
    "66810978000127": None,               # real, de uma empresa do dono do sistema
})

# A frase da recusa, no comprovante (a tela de uma aba antiga a mostra) e na
# validação do n8n (o `detalhe` do `valores_invalidos`).
RECUSA_DO_COMPROVANTE = (
    "Este CNPJ é de teste: a venda não vai ao n8n. Recarregue a página e finalize "
    "de novo para ver a venda de teste."
)
RECUSA_DA_VALIDACAO = (
    "CNPJ de teste: a venda de teste não sai do Lobby e não é processada."
)
# O pré-cadastro do Eliteens (TSK-1850): a recusa da rota (`apps.eliteens`) e o
# `ultimo_erro` da linha que o envio deixou de mandar. Começa sempre assim: é o
# prefixo que o `--incluir-erros` do reenvio deixa de fora.
RECUSA_DO_PRE_CADASTRO = (
    "CNPJ de teste: o pré-cadastro não vai ao Eliteens."
)

# Só a máscara sai (ponto, hífen, barra e espaço), como no `normaliza_cnpj`. O
# que sobra tem de ser um item da lista inteiro: "PRO-11111111100000" não casa.
_MASCARA = re.compile(r"[.\-/\s]")


def eh_cnpj_de_teste(valor) -> bool:
    """O texto (com ou sem máscara) é um CNPJ da lista."""
    if not isinstance(valor, str):
        return False
    return _MASCARA.sub("", valor).upper() in CNPJS_DE_TESTE


def cnpj_de_teste_em(dados) -> bool:
    """Algum valor de `dados` (dicionários e listas, a qualquer altura) é um CNPJ da lista.

    Todo valor, e não só as chaves de hoje: o CNPJ chega ao Lobby no
    `comprovante_valores.cnpj` (desde esta entrega, nos seis fluxos) e no
    `casais.documento` (Casais de Alta Performance), e um POST montado à mão
    pode trazê-lo noutro lugar. Texto ou inteiro (o JSON sem aspas); nem o
    booleano nem o número com casas viram CNPJ.

    Sem recursão (uma pilha): a altura do JSON é a do parser, e a largura, a do
    corpo que o Django aceita (`DATA_UPLOAD_MAX_MEMORY_SIZE`).
    """
    pendentes = [dados]
    while pendentes:
        valor = pendentes.pop()
        if isinstance(valor, dict):
            pendentes.extend(valor.values())
        elif isinstance(valor, (list, tuple)):
            pendentes.extend(valor)
        elif isinstance(valor, bool):
            continue
        elif isinstance(valor, int):
            if str(valor) in CNPJS_DE_TESTE:
                return True
        elif eh_cnpj_de_teste(valor):
            return True
    return False


def para_o_navegador() -> dict:
    """A lista como a tela a lê: `{"cnpjs": {"<14 dígitos>": "<nome>" | null}}`."""
    return {"cnpjs": dict(CNPJS_DE_TESTE)}
