from django.urls import path

from .views import pre_cadastro

urlpatterns = [
    # Sem barra final, como as outras rotas do Lobby; ao lado das da venda.
    path("venda/eliteens/pre-cadastro", pre_cadastro, name="venda-eliteens-pre-cadastro"),
]
