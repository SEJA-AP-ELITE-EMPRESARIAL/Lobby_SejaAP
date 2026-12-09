"""
O Eliteens entra na categoria Produtos (TSK-1840, 09/12/2026).

O PRODUTO

`Eliteens`, sigla `ELT`, `fluxo="eliteens"`: formulário próprio, como o Casais de
Alta Performance (a `0018`), e sem preço de tabela. O responsável (pessoa física)
contrata e o jovem participa, numa turma que o consultor digita. O valor total é
LIVRE — decisão do dono no mesmo dia: o consultor digita, sem tabela e sem
gerente —, e o comprovante confere só que o pagamento é coerente
(`apps.eliteens`, `apps.vendas.servicos`).

ELT é sigla nova. As siglas já emitidas em protocolo ficam queimadas, e esta não
reaproveita nenhuma.

Entra no fim da lista da categoria (a maior `ordem` + 1): o que já está no ar não
muda de lugar na tela do consultor (`tests_contrato`, a ordem relativa).

Como a `0010` e a `0018`, não grava `Vigencia` nem `PublicacaoCatalogo`: vigência
é histórico de VALOR, e este produto não tem valor de tabela a historiar; e
publicação é o registro de quem apertou o botão, e não há pessoa por trás disto.

AS CONFERÊNCIAS

Como a `0003`, a `0010`, a `0012` e a `0018`, ela para com a mensagem em português
em vez de deixar o banco reclamar: se a sigla ELT já estiver em uso (produto ou
categoria; é o SSS do protocolo da venda), se já houver outro produto com o
identificador `eliteens` em Produtos, ou se a categoria Produtos não existir.
Rodar de novo, ou depois de o produto ter sido criado à mão com o fluxo certo,
não faz nada.

O DESFAZER

Apaga o produto, a não ser que ele já tenha venda emitida (`ComprovanteVenda`):
aí para, pelo motivo da `0010` — protocolo emitido é registro lá fora, e apagar o
produto o deixaria órfão.

DEPLOY: esta migration e o `index.html` andam juntos, pelo motivo da `0010`, da
`0012` e da `0018`. Um front que não conhece o fluxo `eliteens` mostra o produto
na lista sem preço e não sabe abri-lo; e um front novo sem a migration abre o
formulário pelo catálogo embutido, mas o comprovante recusa a venda ("Produto de
formulário não encontrado"). Construir → migrar → subir, como manda o README.
"""
from django.db import migrations, models
from django.db.models import Max

CATEGORIA = "produtos"
FLUXO = "eliteens"

PRODUTO = {
    "slug": "eliteens",
    "nome": "Eliteens",
    "sigla": "ELT",
    "descricao": "Programa para jovens — o responsável contrata, o jovem participa",
    "duracao": "por participante",
    "icone": "escalator_warning",
    "fluxo": FLUXO,
}


def _sigla_em_uso(apps, sigla, ignorando=None):
    Produto = apps.get_model("catalogo", "Produto")
    Categoria = apps.get_model("catalogo", "Categoria")
    outro = Produto.objects.filter(sigla=sigla)
    if ignorando is not None:
        outro = outro.exclude(pk=ignorando.pk)
    outro = outro.first()
    if outro is not None:
        return f'o produto "{outro.nome}"'
    categoria = Categoria.objects.filter(sigla=sigla).first()
    if categoria is not None:
        return f'a categoria "{categoria.nome}"'
    return None


def aplicar(apps, schema_editor):
    Categoria = apps.get_model("catalogo", "Categoria")
    Produto = apps.get_model("catalogo", "Produto")

    categoria = Categoria.objects.filter(slug=CATEGORIA).first()
    if categoria is None:
        raise RuntimeError(
            'A categoria Produtos (identificador "produtos") não existe neste banco, '
            "e é nela que o Eliteens entra. Confira as categorias no /django-admin/ "
            "(a migration 0010 é quem a cria) e rode o migrate de novo."
        )

    existente = Produto.objects.filter(categoria=categoria, slug=PRODUTO["slug"]).first()
    if existente is not None:
        if existente.fluxo == FLUXO:
            # Já criado (à mão, ou por uma rodada anterior desta migration): fica
            # como está. A constraint `produto_de_fluxo_proprio_nao_tem_preco`
            # garante que ele não guarda preço.
            return
        raise RuntimeError(
            f'Já existe o produto "{existente.nome}" com o identificador '
            f'"{PRODUTO["slug"]}" em Produtos, e ele não é o formulário do Eliteens. '
            "Confira o produto no /django-admin/ antes de rodar o migrate de novo."
        )

    conflito = _sigla_em_uso(apps, PRODUTO["sigla"])
    if conflito:
        raise RuntimeError(
            f"A sigla {PRODUTO['sigla']} já é de {conflito}. Ela é o SSS do protocolo "
            "da venda (o id_venda do Eliteens) e não pode repetir: troque a sigla de "
            "lá e rode o migrate de novo."
        )

    ultima = Produto.objects.filter(categoria=categoria).aggregate(m=Max("ordem"))["m"]
    Produto.objects.create(
        categoria=categoria,
        ordem=(ultima + 1) if ultima is not None else 0,
        recorrente=False,
        **PRODUTO,
    )


def desfazer(apps, schema_editor):
    Produto = apps.get_model("catalogo", "Produto")
    ComprovanteVenda = apps.get_model("vendas", "ComprovanteVenda")

    produto = Produto.objects.filter(
        categoria__slug=CATEGORIA, slug=PRODUTO["slug"], fluxo=FLUXO
    ).first()
    if produto is None:
        return

    vendido = ComprovanteVenda.objects.filter(
        valores__categoria_id=CATEGORIA, valores__produto_id=PRODUTO["slug"]
    ).exists()
    if vendido:
        raise RuntimeError(
            "O Eliteens tem venda emitida neste banco: apagá-lo deixaria o protocolo "
            "dela sem produto. Resolva à mão antes de descer esta migration."
        )
    produto.delete()


class Migration(migrations.Migration):

    dependencies = [
        ('catalogo', '0018_produto_casais_de_alta_performance'),
        ('vendas', '0005_fluxo_eliteens'),
    ]

    operations = [
        migrations.AlterField(
            model_name='produto',
            name='fluxo',
            field=models.CharField(blank=True, choices=[('dh', 'Formulário DH (Recrutamento e Seleção)'), ('dh_avaliacao', 'Formulário DH - Avaliação (PROFILER)'), ('casais', 'Formulário Casais de Alta Performance'), ('eliteens', 'Formulário Eliteens')], default='', help_text='Vazio = produto de tabela: tem preço aqui e o consultor segue o fluxo padrão. Preenchido, o produto NÃO tem preço — o consultor cai num formulário próprio e os valores saem de lá. Produto assim é somente leitura para a tela da diretoria.', max_length=20, verbose_name='fluxo próprio'),
        ),
        migrations.RunPython(aplicar, desfazer),
    ]
