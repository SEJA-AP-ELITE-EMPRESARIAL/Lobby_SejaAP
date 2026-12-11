from django.urls import path

from .views import ficha, pre_cadastro

urlpatterns = [
    # Sem barra final, como as outras rotas do Lobby; ao lado das da venda.
    # A reserva do link da ficha (TSK-1866) vem ANTES do n8n; o pré-cadastro, depois.
    path("venda/eliteens/ficha", ficha, name="venda-eliteens-ficha"),
    path("venda/eliteens/pre-cadastro", pre_cadastro, name="venda-eliteens-pre-cadastro"),
]
