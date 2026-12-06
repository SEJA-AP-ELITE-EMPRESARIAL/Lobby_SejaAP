from django.urls import path

from . import views

urlpatterns = [
    # Sem barra final, como as outras rotas do Lobby (ver apps/catalogo/urls.py).
    path("eventos/integracao", views.integracao, name="eventos-integracao"),
    path("eventos/participante/busca", views.busca, name="eventos-participante-busca"),
    path("eventos/participante/confirmacao", views.confirmacao, name="eventos-participante-confirmacao"),
]
