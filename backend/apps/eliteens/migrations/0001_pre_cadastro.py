"""
O pré-cadastro do aluno no Eliteens (TSK-1850): a tabela nova, vazia.

Só cria; nada de dado existente. Desfazer (`migrate eliteens zero`) apaga a
tabela e o que estiver nela — os pendentes de envio junto: ver o RUNBOOK antes.
"""

from django.db import migrations, models


class Migration(migrations.Migration):

    initial = True

    dependencies = [
    ]

    operations = [
        migrations.CreateModel(
            name='PreCadastroEliteens',
            fields=[
                ('id', models.BigAutoField(auto_created=True, primary_key=True, serialize=False, verbose_name='ID')),
                ('protocolo', models.CharField(help_text='O número da venda (ELT-AAMMDDPRRRRR), o mesmo do comprovante e do n8n.', max_length=40, unique=True, verbose_name='protocolo')),
                ('comprovante', models.UUIDField(verbose_name='comprovante da venda')),
                ('corpo', models.JSONField(help_text='Vazio depois de enviado.', verbose_name='corpo enviado ao Eliteens')),
                ('situacao', models.CharField(choices=[('pendente_envio', 'pendente de envio'), ('enviado', 'enviado'), ('erro', 'erro')], db_index=True, default='pendente_envio', max_length=20, verbose_name='situação')),
                ('tentativas', models.PositiveIntegerField(default=0, verbose_name='tentativas')),
                ('ultimo_erro', models.CharField(blank=True, default='', max_length=500, verbose_name='último erro')),
                ('enviado_em', models.DateTimeField(blank=True, null=True, verbose_name='enviado em')),
                ('id_no_eliteens', models.PositiveBigIntegerField(blank=True, null=True, verbose_name='id no Eliteens')),
                ('criado_em', models.DateTimeField(auto_now_add=True, verbose_name='criado em')),
                ('atualizado_em', models.DateTimeField(auto_now=True, verbose_name='atualizado em')),
            ],
            options={
                'verbose_name': 'pré-cadastro do Eliteens',
                'verbose_name_plural': 'pré-cadastros do Eliteens',
                'ordering': ('-criado_em',),
            },
        ),
    ]
