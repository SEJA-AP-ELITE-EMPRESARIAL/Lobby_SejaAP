"""
A reserva do link da ficha do Eliteens (TSK-1866): a situação nova `reservado`
e cinco colunas vazias (o token, a validade, quem reservou, o atendimento da
tela e os comprovantes das tentativas).

Só acrescenta: as linhas que já existem (da TSK-1850) ficam como estão, com as
colunas novas em branco, e o reenvio as trata como antes. Desfazer
(`migrate eliteens 0001`) tira as colunas; as linhas `reservado` que houver
ficam com uma situação fora da lista (apague-as antes: ver o RUNBOOK).
"""
import django.db.models.deletion
from django.conf import settings
from django.db import migrations, models


class Migration(migrations.Migration):

    dependencies = [
        ('eliteens', '0001_pre_cadastro'),
        migrations.swappable_dependency(settings.AUTH_USER_MODEL),
    ]

    operations = [
        migrations.AddField(
            model_name='precadastroeliteens',
            name='atendimento',
            field=models.CharField(blank=True, default='', max_length=64, verbose_name='atendimento da reserva'),
        ),
        migrations.AddField(
            model_name='precadastroeliteens',
            name='comprovantes',
            field=models.JSONField(blank=True, default=list, verbose_name='comprovantes das tentativas'),
        ),
        migrations.AddField(
            model_name='precadastroeliteens',
            name='ficha_expira_em',
            field=models.DateTimeField(blank=True, null=True, verbose_name='link da ficha vale até'),
        ),
        migrations.AddField(
            model_name='precadastroeliteens',
            name='ficha_token',
            field=models.CharField(blank=True, default='', max_length=128, verbose_name='token da ficha'),
        ),
        migrations.AddField(
            model_name='precadastroeliteens',
            name='reservado_por',
            field=models.ForeignKey(blank=True, null=True, on_delete=django.db.models.deletion.SET_NULL, related_name='+', to=settings.AUTH_USER_MODEL, verbose_name='reservado por'),
        ),
        migrations.AlterField(
            model_name='precadastroeliteens',
            name='corpo',
            field=models.JSONField(help_text='Vazio na reserva e depois de enviado.', verbose_name='corpo enviado ao Eliteens'),
        ),
        migrations.AlterField(
            model_name='precadastroeliteens',
            name='situacao',
            field=models.CharField(choices=[('reservado', 'reservado (link da ficha, antes do n8n)'), ('pendente_envio', 'pendente de envio'), ('enviado', 'enviado'), ('erro', 'erro')], db_index=True, default='pendente_envio', max_length=20, verbose_name='situação'),
        ),
    ]
