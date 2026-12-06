# Contrato da Plataforma de Eventos (TSK-1763)

A rota `POST /api/integracoes/lobby/participante/` da plataforma de eventos (TSK-1762,
no ar desde 06/12/2026), como o Lobby a entende. A plataforma falsa dos testes
(`apps/eventos/tests_plataforma.py` e `tests_rotas.py`) responde com estes corpos, e o
`tests/e2e/apoio/eventos_falso.py` também. Mudou o contrato lá, muda aqui — e o diff do PR
mostra.

- `participante_200.json`: a resposta 200 (dados inventados; CPF e CNPJ gerados, de dígito
  válido, de ninguém);
- `erro_*.json`: o corpo `{"erro", "mensagem"}` de cada erro (400, 401, 404, 429). Toda
  resposta da plataforma vem com `Cache-Control: no-store`; o 429, com `Retry-After`.

E as respostas do próprio Lobby ao navegador, conferidas campo a campo:

- `lobby_busca_200.json`: o que a busca devolve antes do "É você?" (a `consulta` muda a
  cada chamada e é comparada só pelo formato);
- `lobby_confirmacao_200.json`: a ficha que preenche o passo Empresa depois do sim.
