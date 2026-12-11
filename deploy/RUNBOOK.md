# RUNBOOK — Lobby Seja AP

Operação do Lobby na **prod.solucoes (187.77.48.164)**.

> **Estado: no ar.** A stack foi provisionada entre 06 e 07/08/2026 e
> `lobby.sejaap.com.br` sai da VPS, não mais do Cloudflare Pages. Para publicar
> uma mudança, vá direto para [Deploy do dia a dia](#deploy-do-dia-a-dia) — a
> seção de primeiro deploy é o roteiro de reprovisionamento, não o que fazer hoje.

## Topologia

| | |
|---|---|
| App | `prod.solucoes.sejaap` — **187.77.48.164**, `/opt/conecta/app/Lobby_SejaAP` |
| Banco | `lobby` no Postgres da **db-sejaap** — 179.197.237.95:**5437**, por túnel SSH |
| Domínio | <https://lobby.sejaap.com.br> — Cloudflare **proxied**, SSL Full (strict) |
| Porta de loopback | **8095** (front, é a que o vhost do host encaminha) |
| Coleta de métricas | **8096** (backend direto, só o Prometheus — sem caminho público) |
| Identidade | Conecta ID, por `identidade-api:8000` na rede `identidade-net` |
| Departamentos | `lobby-departamentos` — traz a lista do Omie para o dropdown do Elite e da APN, de hora em hora; sem porta |
| Categorias | `lobby-categorias` — traz as categorias financeiras para o campo Categoria da APN, de hora em hora, pelo `ListarCategorias` do Omie com a mesma chave dos departamentos; sem porta |
| Redis (TSK-1068) | `lobby-redis` — `redis:7-alpine` próprio do Lobby, com senha, só na rede interna do compose (sem porta no host, fora da `identidade-net`). Guarda o `jti` da asserção do Conecta e os tetos de chamada. É cache: não persiste. Ver [Redis do Lobby](#redis-do-lobby-tsk-1068) |
| GlitchTip (TSK-1142) | Exceção não tratada do backend e do navegador vai ao projeto `lobby` (id 3) de <https://erros.sejaap.com.br>, sem dado pessoal. Liga com `SENTRY_DSN` no `lobby.env`; o release é o `GIT_COMMIT` do build. Ver [GlitchTip](#glitchtip-tsk-1142-erros-do-back-e-do-front) |
| Conecta (TSK-1059) | O Admin Lobby do Conecta chama `/api/integracao/*` e algumas rotas de administração com a asserção `X-Conecta-Assercao` (ADR-002 §13). Precisa de `CONECTA_ASSERCAO_CHAVES` e de `LOBBY_REDIS_URL`; sem eles, 503 `INTEGRACAO_DESLIGADA` e nada mais muda |

Portas vizinhas já tomadas nesta VPS — confira antes de mexer:
8090 conecta-crm · 8091 kanban-frontend · 8092 kanban-mcp · 8093 formularios ·
8094 identidade-api (admin, só por túnel SSH).

As duas portas do Lobby não são intercambiáveis. A **8095** é o container do
front, e o vhost do host manda `location /` inteiro para ela — tudo que responde
ali é público. A **8096** é o backend direto e existe só para o Prometheus
alcançar o `/metrics`; expor o `/metrics` pela 8095 o publicaria em
`lobby.sejaap.com.br/metrics`.

Portas de banco na db-sejaap: 5433 kanban · 5434 CRM · 5435 formulários ·
5436 identidade · **5437 lobby**.

## Primeiro deploy (já executado — roteiro de reprovisionamento)

Estes oito passos já rodaram. Ficam registrados para reconstruir a stack do zero
(VPS nova, disaster recovery) e para explicar de onde veio cada arquivo em
`/opt/conecta/env/`. Não repita nada daqui num deploy comum.

### 1. Banco na db-sejaap

```sql
CREATE USER lobby_app WITH PASSWORD '<senha forte>';
CREATE DATABASE lobby OWNER lobby_app;
```

O container `lobby-postgres` precisa escutar em `127.0.0.1:5437`, como os irmãos.

### 2. Chave do túnel

Par de chaves dedicado, com a autorização restrita no destino — `restrict` sozinho
**não** impede execução de comando, quem faz isso é o `command="/bin/false"`:

```
restrict,port-forwarding,permitopen="127.0.0.1:5437",command="/bin/false" ssh-ed25519 AAAA...
```

Na VPS do app, em `/opt/conecta/env/`, modo 600:

- `lobby_db_tunnel_key` — a chave privada
- `lobby_db_known_hosts` — a host key da db-sejaap (fixada, sem `ssh-keyscan` no deploy)

### 3. Aplicação no Conecta ID

No container do Conecta ID:

```bash
docker exec identidade-api python manage.py cadastrar_aplicacao lobby \
    --nome "Lobby Seja AP" --emitir-chave
```

**Sem `--gestao`.** Dar gestão ao Lobby significaria dar a ele leitura da base
inteira de identidades da empresa. O segredo aparece **uma única vez** — guarde.

Depois, marque o app `lobby` como **"aberto a toda conta ativa"** no Conecta
(TSK-1512): desde a TSK-1513 todo uso do Lobby pede a conta do Conecta, e sem a
marca só entra quem tiver acesso cadastrado um a um. Quem não tem acesso recebe
uma mensagem própria no login, não "senha incorreta".

### 4. `.env`

```bash
cp .env.example /opt/conecta/env/lobby.env   # chmod 600
ln -s /opt/conecta/env/lobby.env /opt/conecta/app/Lobby_SejaAP/.env
```

Preencha `DJANGO_SECRET_KEY`, `DATABASE_URL`, `IDENTIDADE_APP_KEY`, a senha do
Redis (`LOBBY_REDIS_SENHA` e `LOBBY_REDIS_URL`, gerados como em
[Redis do Lobby](#redis-do-lobby-tsk-1068) — sem a senha o compose não sobe nada)
e, para os departamentos, `OMIE_APP_KEY` e `OMIE_APP_SECRET`.

### 5. Subir

```bash
cd /opt/conecta/app/Lobby_SejaAP
GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build   # o commit é o release do GlitchTip
docker compose exec backend python manage.py migrate     # à mão, sempre
```

A `0002_semear_catalogo` planta a tabela de preços que está em produção hoje. Ela é
idempotente (`get_or_create` por slug), então rodar de novo não duplica nada.

### 6. Primeira pessoa da diretoria

Não existe login local — nem para superusuário. Sem este passo, ninguém alcança o
`/django-admin/`:

```bash
docker exec lobby-backend python manage.py promover_no_lobby \
    fulano@sejaap.com.br --papel diretoria
```

### 7. nginx do host

```bash
cp deploy/nginx-host-lobby.conf /etc/nginx/sites-available/lobby.conf
ln -s /etc/nginx/sites-available/lobby.conf /etc/nginx/sites-enabled/lobby.conf
nginx -t && systemctl reload nginx
```

O nginx desta VPS é anterior ao 1.25.1 — a sintaxe é `listen 443 ssl http2;`.

### 8. DNS

`lobby.sejaap.com.br` → **A** → 187.77.48.164, **Proxied**. Registro já virado —
o domínio serve a VPS.

**Não apague o projeto no Pages junto.** Ele é o rollback enquanto a migração não
estabilizar — basta reapontar o DNS de volta.

## Deploy do dia a dia

**Não existe deploy automático.** Não há GitHub Actions neste repo: push em `main`
publica no GitHub e mais nada. Enquanto ninguém rodar os comandos abaixo,
produção continua servindo o build anterior.

**Qual dos três roteiros usar** — a diferença é só se há migration nova:

| Mudou | Roteiro |
|---|---|
| Só `index.html` / `admin.html` | [Só o front](#só-o-front) |
| Backend, **sem** migration nova | [Front + backend](#front--backend) |
| Backend, **com** migration nova | [Com migration](#com-migration-a-ordem-importa) — a ordem é outra, e importa |

Os três começam no mesmo lugar:

```bash
ssh prod.solucoes.sejaap
cd /opt/conecta/app/Lobby_SejaAP
```

**O `sudo` não é opcional** em nenhum deles. O `.env` é um link para
`/opt/conecta/env/lobby.env`, que é `root:600` — sem sudo o compose morre com
`permission denied` antes de construir qualquer coisa. O usuário `deploy` está no
grupo sudo e passa sem senha.

**O `GIT_COMMIT=$(git rev-parse --short HEAD)` vai em todo comando que constrói**
(TSK-1142): é gravado na imagem e vira o `release` dos erros no GlitchTip. Sem
ele a imagem sobe igual, mas os eventos chegam sem release e não dá para saber
de qual deploy é o erro. Não o ponha no `lobby.env`: lá ele ficaria parado no
commit de quando foi escrito.

### Só o front

```bash
git pull --ff-only origin main
sudo GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build --no-deps frontend
```

O `--no-deps` evita recriar backend e túnel por nada. E o `--build` é obrigatório:
os dois HTML são **copiados para dentro da imagem** (`deploy/frontend/Dockerfile`),
não montados por volume — editar o arquivo na VPS não muda o que o nginx serve.

### Front + backend

```bash
git pull --ff-only origin main
sudo GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build
```

### Com migration: a ordem importa

Migrations **nunca** rodam no boot. É o padrão da casa, e existe para que uma
migration ruim não suba junto com o container num horário movimentado. O que
segue é COMO rodá-las sem derrubar o lobby no meio.

```bash
git pull --ff-only origin main

# 1. Rede de segurança: nomeie as imagens que estão no ar ANTES de sobrescrevê-las
sudo docker tag lobby-sejaap-backend:latest  lobby-sejaap-backend:$(git rev-parse --short HEAD@{1})
sudo docker tag lobby-sejaap-frontend:latest lobby-sejaap-frontend:$(git rev-parse --short HEAD@{1})
# A imagem do sincronizador só existe depois do primeiro deploy com ele (TSK-503).
sudo docker tag lobby-sejaap-departamentos:latest lobby-sejaap-departamentos:$(git rev-parse --short HEAD@{1})
# A do sincronizador de categorias, só depois do primeiro deploy com ele (TSK-877).
sudo docker tag lobby-sejaap-categorias:latest lobby-sejaap-categorias:$(git rev-parse --short HEAD@{1})

# 2. Construir SEM trocar o que está servindo
sudo GIT_COMMIT=$(git rev-parse --short HEAD) docker compose build

# 3. Migrar com a imagem NOVA, ainda sem trocar os containers
sudo docker compose run --rm --no-deps backend python manage.py migrate

# 4. Só agora trocar
sudo docker compose up -d
```

**Por que não é `up -d --build` e depois `migrate`.** Essa ordem — que este
runbook mandou fazer até 25/08/2026 — põe o **código novo servindo tráfego contra
o schema velho**. Basta o código novo ler uma coluna que a migration ainda não
criou para `GET /api/catalogo` responder 500 **para todo consultor em campo** até
o migrate terminar. Aconteceria na entrega do Formulário DH, que acrescentou
`Produto.fluxo` e o lê no serializer.

**E por que não dá para migrar antes do `build`.** O `compose exec backend` roda
o código da imagem que está no ar — a **velha**, que não contém as migrations
novas. Daí o `compose run` do passo 3: ele sobe um container efêmero **com a
imagem recém-construída**, aplica as migrations e sai, sem tocar no que está
servindo. O `--rm` remove o container ao fim; o `--no-deps` evita recriar o túnel,
que já está de pé (e é dele que o backend precisa para achar o banco).

**O passo 1 não é zelo.** O `build` sobrescreve o `:latest`; sem taguear antes, a
imagem anterior vira dangling e o rollback vira caça por ID. `HEAD@{1}` é o commit
em que a VPS estava **antes** do `pull` (conferido na VPS em 25/08/2026: depois
do pull para `8fea667`, ele resolvia para `795853f`) — se preferir não depender
do reflog, use o SHA que o `git log --oneline -1` mostrava antes.

**Rollback não desfaz migration.** Voltar a imagem devolve o código anterior, não
o schema. Migration com `desfazer` (as deste repo têm) se reverte à mão:
`sudo docker compose run --rm --no-deps backend python manage.py migrate <app> <número anterior>`.
Confira o `desfazer` antes: algumas se recusam a reverter de propósito — a
`catalogo/0007` não recria o produto que apagou, e a `0010` para se achar venda.
A `vendas/0003` (TSK-1056) alarga a coluna `fluxo` do comprovante para caber
`dh_avaliacao`; o desfazer a estreita de volta e o Postgres recusa enquanto
houver comprovante do DH - Avaliação — de propósito, não apague comprovante para
reverter. A `catalogo/0018` (TSK-1622) apaga o Casais de Alta Performance no
desfazer, mas para se ele tiver venda emitida; a `vendas/0004` só mexe nas
`choices` e desce sem tocar no banco. O mesmo para o Eliteens (TSK-1840): a
`catalogo/0019` apaga o produto no desfazer e para se ele tiver venda; a
`vendas/0005` só mexe nas `choices`.

**Migration que confere dado antes de mexer no schema** é comum aqui, e é
deliberado: ela para com a mensagem em português em vez de deixar o Postgres
reclamar de um índice sem dizer qual linha é o problema. Nada fica pela metade
(é uma transação). Duas que fazem isso:

- `catalogo/0003` procura sigla de produto repetida antes de criar o índice único;
- `catalogo/0010` procura venda emitida na categoria `palestras` antes de
  renomear o slug dela para `produtos`;
- `catalogo/0012` (TSK-1056) converte o Avaliações (`avaliacoes`) em DH - Avaliação
  e para se a sigla LBA já estiver em uso, se houver dois produtos `avaliacoes`,
  ou se ele não for o avulso esperado (com outro fluxo, ou recorrente). Banco sem
  o produto: não faz nada.
- `catalogo/0018` (TSK-1622) cria o Casais de Alta Performance e para se a sigla
  CAP já estiver em uso (produto ou categoria), se já houver outro produto
  `casais-alta-performance` em Produtos que não seja o formulário, ou se a
  categoria `produtos` não existir. Já criado com o fluxo certo: não faz nada.
- `catalogo/0019` (TSK-1840) cria o Eliteens com as mesmas conferências da
  `0018`: a sigla ELT em uso, outro produto `eliteens` em Produtos que não seja o
  formulário, ou a categoria `produtos` ausente.

Nesses casos: corrija o dado (pelo `/django-admin/`) e rode o `migrate` de novo.

### DH - Avaliação (TSK-1056)

> **No ar desde 14/10/2026.** O webhook foi preenchido no mesmo dia, e o
> `CATS` embutido foi alinhado com o `exportar_cats_do_front` de produção. Os
> passos abaixo ficam como registro de como foi.

O Avaliações vendia pelo fluxo de tabela, com o webhook do Elite. Depois deste
deploy ele é o DH - Avaliação, com webhook próprio — e a constante
`DH_AVALIACAO_SEND_WEBHOOK_URL` do `index.html` nasce **vazia**, porque o fluxo do
n8n ainda não existe. Enquanto ela estiver vazia, o consultor abre e preenche,
mas não consegue finalizar a venda. **Combine a data com o dono antes de
publicar.**

1. Roteiro [Com migration](#com-migration-a-ordem-importa): ele aplica
   `catalogo/0012`, `dh_avaliacao/0001` e `vendas/0003` antes de trocar os
   containers. Front e backend sobem juntos: um front antigo não sabe abrir um
   produto `dh_avaliacao`.
2. Confira a conversão:

   ```bash
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.catalogo.models import Produto as P; p=P.objects.get(slug='avaliacoes'); print(p.nome, p.sigla, p.fluxo, p.valor)"
   # DH - Avaliação LBA dh_avaliacao None
   ```

3. O `CATS` embutido no `index.html` traz o DH - Avaliação com descrição, duração
   e ícone escritos na TSK-1056, sem acesso ao banco de produção. Gere o bloco de
   verdade com `manage.py exportar_cats_do_front` e, se diferir, cole-o no
   `index.html` num deploy só de front.
4. Quando o n8n tiver o fluxo: preencha `DH_AVALIACAO_SEND_WEBHOOK_URL` e publique
   [Só o front](#só-o-front). Os valores de Relatório e Devolutiva (R$ 150 e
   R$ 450, livres, até alguém salvar) ficam na aba **DH - Avaliação** do `/admin`.

### Casais de Alta Performance (TSK-1622)

Produto novo em Produtos, de formulário próprio (`fluxo='casais'`), com o valor
num de dois fixos: R$ 39.997,00 ou R$ 35.000,00 (Elite Empresarial). Na PJ, quem
diz qual vale é o Conecta, pela rota `POST /api/v1/clientes/ativo` (TSK-1621);
ver o README, *Casais de Alta Performance*.

**Antes, fora daqui** (sem isso não publique):

- o ConectaAP com a TSK-1621 no ar. Sem a rota, a pergunta dá 404, e toda PJ
  fica no preço cheio com o aviso (nada quebra, mas o Elite nunca sai). Isso
  segue assim desde a TSK-1640: o 404 (`rota_ausente`), como a chave recusada,
  não abre a caixa do consultor, que é só para o Conecta fora;
- o IP do servidor do Lobby na lista da aplicação `lobby` do Conecta (é o mesmo
  do login e da presença: se o login funciona, já está);
- o fluxo do n8n ativo em `onboarding-cliente-casais`, em POST e com CORS para
  `https://lobby.sejaap.com.br`. Em 25/11/2026 ele ainda **não existia** (a
  preflight dava 500 e o GET, "not registered"). Confira sem mandar venda:

  ```bash
  curl -s -i -X OPTIONS https://n8n.sejaap.com.br/webhook/onboarding-cliente-casais \
    -H 'Origin: https://lobby.sejaap.com.br' \
    -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type' | head -8
  # HTTP/2 204, com access-control-allow-origin: https://lobby.sejaap.com.br
  ```

  Sem o 204, o consultor preenche tudo e a venda para no "Falha de conexão ao
  enviar o cadastro".

**O deploy:**

1. Roteiro [Com migration](#com-migration-a-ordem-importa): ele aplica
   `vendas/0004` e `catalogo/0018` antes de trocar os containers. Front e
   backend sobem juntos: um front antigo mostra o produto sem preço e não sabe
   abri-lo, e um front novo sem a migration recusa a venda no comprovante.
   Nenhuma variável nova obrigatória: a pergunta ao Conecta usa o
   `IDENTIDADE_URL` e a `IDENTIDADE_APP_KEY` de sempre. Opcionais:
   `LOBBY_RATE_CASAIS_ELITE` (60/h) e `LOBBY_CASAIS_CONSULTAS_POR_HORA` (20).
2. Confira o produto:

   ```bash
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.catalogo.models import Produto as P; p=P.objects.get(slug='casais-alta-performance'); print(p.nome, p.sigla, p.fluxo, p.valor, p.ordem)"
   # Casais de Alta Performance CAP casais None <a última ordem de Produtos>
   ```

3. Confira a pergunta ao Conecta de dentro do backend, com um CNPJ que se sabe
   cliente ativo (sem venda nenhuma: só lê):

   ```bash
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.casais import conecta; print(conecta.cliente_ativo('<CNPJ de um cliente ativo>'))"
   # True. SemResposta('nao_autorizado') = IP ou chave; SemResposta('rota_ausente') = Conecta sem a TSK-1621 (404)
   ```

4. O `CATS` embutido traz o Casais como a migration o cria; se a diretoria mudar
   o texto, gere o bloco com `exportar_cats_do_front` num deploy só de front.

**Caminho de volta:** a imagem anterior (o passo 1 do roteiro) e, se for o caso,
`migrate catalogo 0017` (apaga o produto; para se ele tiver venda — e apaga
também o que alguém tenha criado à mão com o mesmo identificador e o fluxo
`casais`, caso em que a ida não fez nada) e `migrate vendas 0003`. Só o front de volta, com a migration aplicada, deixa o
produto na lista sem abrir: volte os dois.

#### O Elite marcado à mão com o Conecta fora (TSK-1640)

Desde 26/11/2026 (decisão do dono), a PJ com o Conecta sem resposta não fica
mais presa no preço cheio: a tela mostra a caixa "paga o valor do Elite
Empresarial", e o consultor decide. O servidor confere de novo no comprovante
e na validação do n8n (o Conecta respondendo "não" recusa, com
`elite_nao_confirmado`), e o payload diz quem decidiu em `elite_decidido_por`.
README, *Casais de Alta Performance*, e `deploy/N8N-VALIDACAO.md`.

- **Deploy:** roteiro [Front + backend](#front--backend), os dois juntos. Sem
  migration e sem variável nova. Antes, nomeie as imagens no ar para a volta
  (como no passo 1 do [Com migration](#com-migration-a-ordem-importa)). Um
  comprovante emitido antes vale depois (o que é assinado não mudou), e uma aba
  aberta com o front de antes segue vendendo como antes (sem a caixa; a frase do
  aviso já fala da caixa, até a pessoa recarregar).
- **Antes, fora daqui — o aviso no n8n:** para a venda passar, nada muda no
  fluxo; a chave nova só se acrescenta (no payload e ao lado do bloco `casais`
  do `/api/venda/validar`, que segue igual ao assinado). Mas o Elite marcado à
  mão (`tabela: "elite"` com `elite_decidido_por: "consultor_sem_conecta"`)
  precisa de um aviso (não bloqueio) para alguém conferir o CNPJ depois
  (`deploy/N8N-VALIDACAO.md`, Casais, item 3): é ele o controle dessa venda,
  porque com o Conecta fora a reconsulta da validação quase sempre cai na pausa
  e não chega até ele. Sem o aviso, nenhuma dessas vendas é conferida: monte-o
  antes de publicar, ou registre que o dono aceita a venda sem ele.
- **Conferir depois do deploy**, sem vender nada. Não é só leitura: a pergunta
  vai ao Conecta e gasta o balde dele, a resposta fica guardada 10 minutos (como
  a da tela) e, se ele falhar, grava a pausa de todos (60 s). Rode uma vez:

  ```bash
  sudo docker compose exec backend python manage.py shell -c \
    "from apps.casais import servicos; c=servicos.conferir_cnpj('<CNPJ de um cliente ativo, só dígitos>'); print(c.cliente_ativo, c.consultor_decide)"
  # True False   ← com o Conecta respondendo, a caixa não aparece
  # None True    ← o Conecta fora: a tela mostraria a caixa (veja o log)
  # None False   ← sem resposta por outro motivo (chave, rota, contrato): o cheio; o log diz qual
  ```
- **Caminho de volta:** as imagens de antes, ou o commit anterior com
  `sudo GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build`.
  Sem migration para desfazer. Um comprovante do Elite marcado à mão emitido
  antes da volta segue sendo validado pelo código de antes (que também
  reconsulta o Conecta na validação); emitir um novo assim, o código de antes
  recusa.

### Eliteens (TSK-1840)

Produto novo em Produtos, de formulário próprio (`fluxo='eliteens'`), com o
valor total livre (o consultor digita; sem tabela e sem gerente). O responsável
contrata e o jovem participa; ver o README, *Eliteens*. Não pergunta nada ao
Conecta.

**O deploy** (exige migration):

1. Roteiro [Com migration](#com-migration-a-ordem-importa): ele aplica
   `vendas/0005` e `catalogo/0019` antes de trocar os containers. Front e
   backend sobem juntos: um front antigo mostra o produto sem preço e não sabe
   abri-lo, e um front novo sem a migration abre o formulário pelo catálogo
   embutido, mas o comprovante recusaria a venda. Nenhuma variável nova.
2. Confira o produto:

   ```bash
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.catalogo.models import Produto as P; p=P.objects.get(slug='eliteens'); print(p.nome, p.sigla, p.fluxo, p.valor, p.ordem)"
   # Eliteens ELT eliteens None <a última ordem de Produtos>
   ```

3. Naquela entrega o *Finalizar* ficava desabilitado no Resumo, à espera do
   webhook. Desde a TSK-1850 o envio está ligado (abaixo, *Webhook ligado e o
   pré-cadastro no Eliteens*).

**Ligar o envio** (feito na TSK-1850; fica como referência, se o endereço do
webhook mudar um dia):

- o fluxo do n8n ativo, em POST e com CORS para `https://lobby.sejaap.com.br`,
  validando a venda pelo `/api/venda/validar` e comparando o `pagamento` do
  topo com o que ele devolve (`deploy/N8N-VALIDACAO.md`, *Eliteens*). Confira
  sem mandar venda:

  ```bash
  curl -s -i -X OPTIONS https://n8n.sejaap.com.br/webhook/<o caminho do Eliteens> \
    -H 'Origin: https://lobby.sejaap.com.br' \
    -H 'Access-Control-Request-Method: POST' -H 'Access-Control-Request-Headers: content-type' | head -8
  # HTTP/2 204, com access-control-allow-origin: https://lobby.sejaap.com.br
  ```

  Sem o 204, o consultor preenche tudo e a venda para no "Falha de conexão ao
  enviar o cadastro";
- a URL no `ELITEENS_SEND_WEBHOOK_URL` e, no mesmo commit, os testes que a
  conferem: o `tests/front/eliteens.test.mjs` (a linha da constante) e o
  `n8nFalso` do `tests/e2e/eliteens.spec.mjs` (o caminho que ele responde).

**Caminho de volta:** a imagem anterior (o passo 1 do roteiro) e, se for o caso,
`migrate catalogo 0018` (apaga o produto; para se ele tiver venda emitida — e
apaga também o que alguém tenha criado à mão com o mesmo identificador e o fluxo
`eliteens`, caso em que a ida não fez nada) e `migrate vendas 0004`. Só o front
de volta, com a migration aplicada, deixa o produto na lista sem abrir: volte os
dois.

#### Turma automática, origem e modalidade, contratante PF ou PJ (TSK-1848)

O código da turma passou a ser automático (`ELT-AAAA-MM`, o mês da venda em
Brasília) e travado; a etapa Turma pede a origem (Elite Pro ou Externo) e a
modalidade (completa, online ou presencial), que **não** vão ao n8n; o
contratante pode ser empresa (o seletor e o *Validar CNPJ* do Casais, sem a
conferência do Elite no Conecta) e, na empresa, a etapa Participante pedia o
responsável pelo jovem (nome, WhatsApp e e-mail; saiu na TSK-1866, abaixo).
Ver o README, *Eliteens*.

**O deploy** é o roteiro [Só o front](#só-o-front) (o `index.html`): **sem migration**, sem
variável nova, e o backend não muda (o comprovante assina só o dinheiro e
nunca olhou o contratante, então aceita a empresa como está). Naquela entrega o
*Finalizar* seguia travado no Resumo (o webhook foi ligado na TSK-1850).
Confira depois de publicar, em Produtos →
Eliteens: a etapa Contratante abre em *Empresa*, e a etapa Turma mostra o
código do mês corrente (`ELT-AAAA-MM`) sem campo para digitá-lo.

**Para quem for ligar o envio** (o passo *Ligar o envio* acima): o JSON do
n8n ganhou `contratante.tipo_pessoa`, `contratante.cnpj` e
`participante.responsavel`, e na PJ `cpf`, `rg`, `nacionalidade`,
`estado_civil` e `profissao` vão `null` (o README, *Integrações*, "Venda
Eliteens", tem os dois exemplos). O fluxo do n8n tem de aceitar os dois tipos
antes da URL entrar no `index.html`.

**O pré-cadastro do aluno no Eliteens** (`preCadastroDoEliteens`) é enviado
desde a TSK-1850 (abaixo).

**Caminho de volta:** a imagem anterior do front (o código da turma volta a
ser digitado, e o contratante volta a ser só PF). Nada no banco para desfazer.

#### Webhook ligado e o pré-cadastro no Eliteens (TSK-1850)

O `ELITEENS_SEND_WEBHOOK_URL` passa a ser
`https://n8n.sejaap.com.br/webhook/onboarding-cliente-eliteens` (a preflight foi
conferida em 10/12/2026: 204, com a origem do lobby, POST e o `content-type`), e
a venda do Eliteens sai. Depois do sucesso no n8n, a tela manda ao backend o
pré-cadastro do aluno com o comprovante da venda, e o **backend** o manda ao
Eliteens (`POST {ELITEENS_URL}/api/integracoes/lobby/pre-cadastros/`, a rota da
TSK-1849), gravando antes uma linha `PreCadastroEliteens`. Ver o README,
*Integrações*, "Pré-cadastro no Eliteens".

**Antes do deploy:**

- o fluxo do n8n ativo (confira a preflight de novo no dia: o comando está em
  *Ligar o envio*, acima, com o caminho `onboarding-cliente-eliteens`);
- a chave da integração: o **mesmo valor** que o Eliteens tem na
  `LOBBY_INTEGRACAO_CHAVE` dele (no mínimo 32 letras; sem ela lá, o Eliteens
  responde 503 e tudo fica pendente). Quem põe o valor é o dono; ela nunca vai
  ao navegador nem ao repositório.

**O deploy** exige migration (`eliteens/0001`, só cria a tabela) e **duas
variáveis novas** no `lobby.env`:

| Variável | Valor |
|---|---|
| `ELITEENS_URL` | a URL base do Eliteens, em https, sem barra no fim |
| `ELITEENS_INTEGRACAO_CHAVE` | a chave acima |
| `LOBBY_RATE_ELITEENS_PRE_CADASTRO` | opcional (padrão `60/hour`, por pessoa) |

1. As variáveis no `lobby.env` (com o editor, como root: o valor da chave não
   passa pela linha de comando).
2. Roteiro [Com migration](#com-migration-a-ordem-importa): front e backend
   **juntos**. Um front novo com o backend antigo manda a venda e recebe 404 no
   pré-cadastro: a tela de sucesso mostra "não foi registrado: avise a
   coordenação", e nada fica gravado para reenviar.
3. Confira:

   ```bash
   sudo docker compose exec backend python manage.py showmigrations eliteens        # [X] 0001_pre_cadastro
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.eliteens.cliente import configuracao; print('ligada' if configuracao() else 'DESLIGADA')"
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://lobby.sejaap.com.br/api/venda/eliteens/pre-cadastro   # 401: pede sessão
   sudo docker compose exec backend python manage.py reenviar_pre_cadastros_eliteens --listar   # 0 pendente(s)…
   # A chave vale? Um corpo vazio, que o Eliteens confere a chave e recusa sem gravar nada:
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.eliteens import cliente; print(cliente.enviar({}, 'teste-da-chave'))"
   ```

   O teste da chave deve dar `tipo='erro'` com `HTTP 400 dados_invalidos…` (a
   chave passou; o corpo vazio é que foi recusado, e nada foi gravado lá).
   `HTTP 401 chave_invalida` é a chave errada, `HTTP 503 integracao_desligada`
   é o Eliteens sem a chave dele, e `HTTP 3xx` é a URL errada: acerte antes da
   primeira venda. (O teste deixa um ERROR `recusado` no log, com o protocolo
   `teste-da-chave`: é ele.)

   Sem a chave (o "DESLIGADA"), a venda sai do mesmo jeito: o pré-cadastro
   fica gravado como `pendente_envio`, com o aviso `pré-cadastro do Eliteens …
   gravado e pendente de envio` no log, e vai quando a chave entrar (o reenvio,
   abaixo). **Sem a `ELITEENS_URL`, desde a TSK-1866 a venda do Eliteens não
   sai**: o link da ficha não é reservado, e o *Finalizar* para antes do n8n
   (ver *Só o nome do participante e o link da ficha*, abaixo).

**O reenvio (cron).** O que o Eliteens não recebeu na hora (5xx, 408, 429,
lento, fora, ou um 200 sem o `id` do contrato) fica `pendente_envio`; o comando
manda de novo, até o teto de 48 tentativas, depois vira `erro`. A linha do
cron, **instalada noutro card** (de operação), em
`/etc/cron.d/lobby-reenvio-eliteens`:

```cron
*/30 * * * * root cd /opt/conecta/app/Lobby_SejaAP && flock -n /run/lobby-reenvio-eliteens.lock docker compose exec -T backend python manage.py reenviar_pre_cadastros_eliteens >> /var/log/lobby-reenvio-eliteens.log 2>&1
```

O `flock` impede duas passadas juntas; o `-T` é porque o cron não tem
terminal. A saída leva o protocolo, a situação e o motivo, nunca dado do aluno.
Sem as variáveis, o comando avisa e sai com 0 (não manda nada; só apaga as
reservas vencidas, desde a TSK-1866).

**Até o cron entrar, nada reenvia sozinho**, e a tela de sucesso já diz "O
cadastro no Eliteens será reenviado." para o `pendente_envio`. O ideal é
instalá-lo junto com este deploy; se ficar para depois, rode o comando à mão
(sem o `--listar`) uma vez por dia, ou sempre que o `--listar` mostrar
pendentes.

**Ver os pendentes de envio:**

```bash
sudo docker compose exec backend python manage.py reenviar_pre_cadastros_eliteens --listar
# ELT-261210312345  pendente_envio  3 tentativa(s)  criado em 10/12/2026 09:00  HTTP 503 integracao_desligada
# 1 pendente(s) de envio, 0 com erro, 12 enviado(s), 0 reserva(s) do link sem a venda confirmada.
```

Ou no `/django-admin/` → *Eliteens* → *pré-cadastros do Eliteens* (só
leitura, filtro por situação; o corpo e o token da ficha não aparecem, por
serem dado de menor, e saem da linha quando o Eliteens o recebe).

**Os `erro`** não são reenviados sozinhos. O recusado na hora apareceu ao
consultor como "O Eliteens recusou o cadastro: avise a coordenação."; o que
virou `erro` pelo teto ninguém viu (o consultor leu "será reenviado"): só o
`--listar` e o log o mostram. **Um caminho só para cada aluno:** o que vai pelo
`--incluir-erros` não é cadastrado à mão, e vice-versa — senão o Eliteens
recebe o pré-cadastro de um aluno que já está lá, e aprová-lo renova o
contrato. Antes de cadastrar à mão, a coordenação confere o motivo no
`--listar` com quem opera. O motivo decide:

- **Configuração, vai pelo `--incluir-erros` (nada à mão):**
  - `HTTP 401 chave_invalida`: a chave dos dois lados não bate. Acerte a
    `ELITEENS_INTEGRACAO_CHAVE` (ou a `LOBBY_INTEGRACAO_CHAVE` do Eliteens),
    recrie o backend (`sudo docker compose up -d backend`), confira com o teste
    da chave (acima) e rode uma vez `reenviar_pre_cadastros_eliteens
    --incluir-erros`;
  - `HTTP 3xx (redirecionamento…)`: a `ELITEENS_URL` está errada (outro
    domínio, um caminho a mais). Mesmo caminho: corrija, recrie,
    `--incluir-erros`. (Uma URL em `http` nem chega a ser usada: a integração
    fica DESLIGADA, com um ERROR no log, e tudo fica `pendente_envio`.);
  - `desistiu depois de 48 tentativas`: o Eliteens ficou fora por mais de um
    dia. Com ele de volta, `--incluir-erros`. Se a última foi `HTTP 200 sem o
    id do contrato`, quem respondeu talvez nem seja o Eliteens: confira a
    `ELITEENS_URL` antes.
- **Dado, vai à mão:** `HTTP 400 dados_invalidos: <campos>` (um e-mail, a
  idade) e `HTTP 413 corpo_grande`. A coordenação cadastra o aluno à mão no
  Eliteens; a linha fica como registro. O `--incluir-erros` **não** a manda de
  novo (deixa de fora os 400 e 413). Se um dia for o caso de mandar uma delas
  (o Eliteens passou a aceitar, e ninguém a cadastrou à mão), só pelo número:
  `reenviar_pre_cadastros_eliteens --protocolo ELT-…` (repetível).

**A venda que o n8n bloqueou** (o ramo *Bloquear* do
[N8N-VALIDACAO](N8N-VALIDACAO.md), que responde 200 com `received: false`)
não manda o pré-cadastro: a tela mostra "Venda enviada!" (o título é comum
aos fluxos) com a linha "A venda ficou para conferência, e o cadastro no
Eliteens não foi feito: avise a coordenação.", e o Lobby não guarda nada dela.
Se a investigação liberar a venda, o aluno não está no Eliteens: a coordenação
o cadastra à mão (ou a venda é refeita no Lobby).

**WARNING `não passou pela validação do n8n`** no log: o pré-cadastro chegou
com um comprovante que o n8n não validou (o `/api/venda/validar`). Ou o n8n
deixou a venda passar sem a validação (o Lobby fora na hora, a saída
*Conferir*), ou alguém com sessão chamou a rota sem mandar a venda. A linha foi
gravada e enviada mesmo assim (o contrato pede só o comprovante assinado, do
Eliteens e do mesmo número): confira no n8n se a venda com aquele protocolo
existe e avise a coordenação se não existir. Se aparecer em **toda** venda, o
fluxo do n8n não está validando antes de responder.

**Outra venda com o mesmo número** (ERROR `outra venda com o mesmo número` no
log, e a tela mostrou "não foi registrado: avise a coordenação"): duas vendas
sortearam os mesmos cinco dígitos do protocolo no mesmo dia e na mesma forma de
pagamento. O Lobby não grava a segunda (o Eliteens também não a aceitaria, com
o mesmo `numero_venda`): a coordenação cadastra o segundo aluno à mão.

**Caminho de volta**, nesta ordem:

1. Com o backend novo ainda no ar, liste o que não foi
   (`reenviar_pre_cadastros_eliteens --listar`) e anote os protocolos.
2. Decida o destino desses alunos — **um só**:
   - **a volta é passageira** (esta entrega volta logo): mantenha a tabela e
     **não** cadastre ninguém à mão; o reenvio do próximo deploy os entrega;
   - **a volta é para ficar:** apague a tabela AGORA, ainda com o backend novo
     (`sudo docker compose exec backend python manage.py migrate eliteens
     zero`), e a coordenação cadastra à mão os anotados. Com a imagem
     anterior o comando não roda mais (`App 'eliteens' does not have
     migrations`: o app existe lá, mas sem as migrations).
3. A imagem anterior de front **e** backend (o passo 1 do roteiro). Com o
   front de antes, o *Finalizar* do Eliteens volta a ficar travado no Resumo.
4. Se o cron já estiver instalado, comente a linha de
   `/etc/cron.d/lobby-reenvio-eliteens` (com o código de antes ela só dá
   `Unknown command` a cada 30 minutos); descomente quando esta entrega
   voltar.

As duas variáveis podem ficar no `lobby.env`: o código de antes não as lê.

#### Só o nome do participante e o link da ficha (TSK-1866)

A etapa Participante pede **só o nome completo** do jovem (e a autorização de
imagem), na PF e na PJ: o resto (nascimento, contato, documentos, endereço e o
responsável) a família preenche na **ficha do participante**, no Eliteens, por
um link que vai ao contratante junto com o contrato. No *Finalizar*, antes do
n8n, o backend do Lobby **reserva** o link (`POST /api/venda/eliteens/ficha`:
uma linha `PreCadastroEliteens` na situação nova `reservado`, com o token e a
validade de 30 dias) e o devolve à tela, que o põe no `participante` do JSON do
n8n. Depois do n8n, o pré-cadastro confirma a reserva e vai ao Eliteens no
contrato da TSK-1865 (o aluno só com o nome, o contratante e a `ficha`). Ver o
README, *Eliteens* e *Integrações*, "Venda Eliteens" e "Pré-cadastro no
Eliteens".

**Antes do deploy** (nesta ordem):

- **O Eliteens com a TSK-1865 no ar** (a página `/ficha/<token>` e a rota de
  pré-cadastro aceitando a `ficha` e o `contratante`). Sem ela, o link do
  contrato não abre, e o pré-cadastro novo vira `erro` (o Eliteens de antes o
  recusa com 400, e um 400 não é reenviado).
- **O fluxo do n8n ajustado ao `participante` novo**: `{nome, ficha_url,
  ficha_expira_em, autorizacao_instagram}`. Saíram `nacionalidade`,
  `data_nascimento`, `rg`, `cpf`, `email`, `telefone`,
  `mesmo_endereco_contratante`, `endereco` e `responsavel`; o contrato que o
  n8n gera tem de levar o `ficha_url` ao contratante. O resto do JSON
  (contratante, turma, pagamento, comprovante) não mudou. O Lobby **não** mexe
  no n8n: combine a troca com quem cuida dele, e publique os dois juntos (o
  Lobby novo com o n8n antigo manda o participante sem os dados que o fluxo
  lia).
- **A `ELITEENS_URL` no `lobby.env`** (já está desde a TSK-1850): agora é
  **obrigatória** para a venda do Eliteens. Sem ela (ou fora de https), a
  reserva responde 503 e a tela mostra "O link da ficha do Eliteens não está
  configurado neste servidor (ELITEENS_URL). A venda não foi enviada: avise a
  equipe técnica." — e a venda não sai. A chave não é preciso para o link, só
  para o pré-cadastro, como antes.

**O deploy** exige migration (`eliteens/0002`: só acrescenta cinco colunas
vazias — o token, a validade, quem reservou, o atendimento da tela e os
comprovantes das tentativas — e a situação `reservado`; as linhas da TSK-1850
ficam como estão) e
**nenhuma variável obrigatória nova**:

| Variável | Valor |
|---|---|
| `LOBBY_RATE_ELITEENS_FICHA` | opcional (padrão `60/hour`, por pessoa): o teto da reserva do link |

1. Roteiro [Com migration](#com-migration-a-ordem-importa): front e backend
   **juntos**. Um front novo com o backend antigo recebe 404 na reserva, e a
   venda do Eliteens não sai ("Não foi possível reservar o link da ficha…").
   Um backend novo com uma **aba antiga** aberta: a aba manda a venda ao n8n
   sem o link (o participante no formato de antes), e o pré-cadastro dela
   responde 409 (`pré-cadastro do Eliteens … sem a reserva do link da ficha` no
   log; a tela mostra "não foi registrado: avise a coordenação"), sem gravar
   nada: a coordenação cadastra esse aluno à mão. **Peça aos consultores que
   recarreguem o Lobby** (F5) logo depois do deploy. E no minuto entre a
   migration (passo 3 do roteiro) e a troca dos containers (passo 4), o backend
   antigo não consegue gravar o pré-cadastro (as colunas novas não têm valor
   padrão no banco): a venda do Eliteens feita nesse minuto sai, mas a tela
   mostra "não foi registrado: avise a coordenação", e o aluno vai à mão. Faça
   o deploy fora do horário de vendas, ou confira o log desse minuto.
2. Confira:

   ```bash
   sudo docker compose exec backend python manage.py showmigrations eliteens        # [X] 0001_pre_cadastro  [X] 0002_reserva_da_ficha
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.eliteens.cliente import url_base; print('link ligado' if url_base() else 'SEM ELITEENS_URL: a venda do Eliteens não sai')"
   curl -s -o /dev/null -w '%{http_code}\n' -X POST https://lobby.sejaap.com.br/api/venda/eliteens/ficha   # 401: pede sessão
   sudo docker compose exec backend python manage.py reenviar_pre_cadastros_eliteens --listar   # … 0 reserva(s) do link sem a venda confirmada.
   ```

   E, em Produtos → Eliteens, a etapa Participante só com o nome e o aviso "O
   resto a família preenche.".

**As reservas (`reservado`).** Nascem no *Finalizar* e viram `pendente_envio`
quando o pré-cadastro chega, logo depois do n8n. A que fica `reservado` é a
venda que não terminou: o n8n bloqueou (`received: false`) ou falhou, o
consultor fechou a aba, a confirmação não chegou ao Lobby. Ela **nunca vai ao
Eliteens** (nem pelo `--protocolo`), aparece no `--listar` (com 0 tentativas) e
no `/django-admin/` (filtro *reservado*, sem o token), e o reenvio do cron a
**apaga** depois de 30 dias ("N reserva(s) do link da ficha com mais de 30
dias, sem a venda confirmada, apagada(s)."). Uma `reservado` de uma venda que
o n8n **aceitou** (a confirmação não chegou: o Lobby fora na hora) é um contrato
com um link que o Eliteens não conhece: a tela mostrou "não foi registrado:
avise a coordenação", e a coordenação cadastra o aluno à mão. O `--listar` a
marca pelos comprovantes da reserva (de qualquer tentativa), quando o n8n
validou um deles:

```text
ELT-261210312345  reservado  0 tentativa(s)  criado em 10/12/2026 09:00  o n8n validou a venda: o contrato pode ter saído com o link, e o Eliteens não o conhece (confira no n8n; o aluno vai à mão)
```

(A validação é o passo do n8n antes de responder à tela: confira no n8n se a
venda daquele número seguiu.) As `reservado` sem a marca são vendas que não
passaram pela validação (bloqueadas, abandonadas, o n8n fora).

**No log, os ERRORs novos:**

- `reserva da ficha do Eliteens sem ELITEENS_URL (ou fora de https)`: a
  variável falta ou está errada; nenhuma venda do Eliteens sai até corrigir
  (e recriar o backend: `sudo docker compose up -d backend`).
- `reserva da ficha do Eliteens <protocolo>: o número já é de outra venda`:
  duas vendas sortearam o mesmo número (de pessoas diferentes, ou da mesma
  pessoa em atendimentos diferentes), ou alguém repetiu o número de uma venda.
  Nada muda: a tela troca o número do contrato e pede para finalizar de novo.
- `pré-cadastro do Eliteens <protocolo> sem a reserva do link da ficha`: uma
  aba de antes do deploy (acima). O aluno vai à mão.
- `reserva da ficha do Eliteens <protocolo> apagada com 30 dias, mas o n8n
  validou a venda`: a limpeza do cron apagou uma reserva marcada no
  `--listar` que ninguém tratou. O contrato pode ter saído com um link que o
  Eliteens não conhece (e que já venceu): confira com a coordenação se o
  aluno foi cadastrado à mão.
- `reserva da ficha do Eliteens <protocolo>: N tentativas do mesmo número`: o
  mesmo número passou de 50 *Finalizar*; a venda não sai (a tela pede para
  avisar a equipe técnica). Confira no n8n se alguma das tentativas chegou.
  Se nenhuma chegou, o consultor **recarrega a página** (F5; a venda é
  digitada de novo e sai com outro número e outro atendimento) ou troca a
  forma de pagamento (o número muda). Voltar e entrar de novo no Eliteens
  não basta: o número e o atendimento ficam.
- `ELITEENS_URL tem de ser só o endereço base`: a variável tem `?`, `#` ou
  usuário e senha. Corrija (só `https://<host>[/caminho]`) e recrie o
  backend; até lá, nenhuma venda do Eliteens sai.

O token da ficha nunca vai a log, a mensagem de erro, ao `--listar` nem ao
admin: só sai na resposta da reserva, dentro do `ficha_url`.

**Caminho de volta**, nesta ordem e num horário sem vendas do Eliteens:

1. Com o backend novo ainda no ar, liste (`reenviar_pre_cadastros_eliteens
   --listar`) e anote os `reservado` marcados "o n8n validou a venda": esses
   alunos a coordenação cadastra à mão.
2. Ainda com o backend novo, apague as reservas e desfaça a migration (com
   linhas `reservado`, a situação ficaria fora da lista do código de antes):

   ```bash
   sudo docker compose exec backend python manage.py shell -c \
     "from apps.eliteens.models import PreCadastroEliteens as P; print(P.objects.filter(situacao='reservado').delete())"
   sudo docker compose exec backend python manage.py migrate eliteens 0001
   ```

   Os `pendente_envio` e `erro` ficam, com o corpo da TSK-1865 (o Eliteens
   novo o aceita), e o reenvio de antes os manda como estão.
3. A imagem anterior de front **e** backend (o passo 1 do roteiro): a etapa
   Participante volta com os campos de antes, e o n8n volta a receber o
   participante de antes — **o fluxo do n8n tem de voltar junto**.
4. Peça aos consultores que recarreguem o Lobby.

A `LOBBY_RATE_ELITEENS_FICHA`, se entrou, pode ficar no `lobby.env`: o código
de antes não a lê.

### Venda com CNPJ de teste (TSK-1846)

A venda com um CNPJ da lista de teste (a mesma do Conecta, TSK-1844: três
falsos, `11.111.111/1000-00`, `22.222.222/2000-00` e `33.333.333/3000-00`, e um
real, de uma empresa do dono do sistema) **não sai do Lobby**: nenhum webhook de
envio do n8n é chamado, e a tela mostra "Venda de TESTE: nada foi enviado" com o
payload que teria saído. O pré-cadastro do Eliteens (TSK-1850), que o backend
manda ao Eliteens depois da venda, também não: a tela não o pede, a rota o
recusa (422) sem gravar, e nem o reenvio do cron manda corpo com CNPJ de teste.
Ver o README, *Venda com CNPJ de teste*. A lista mora em
`backend/apps/vendas/cnpjs_de_teste.py`; mudou no Conecta, muda lá (e o deploy
é este mesmo).

**O deploy** é o roteiro [Front + backend](#front--backend): **sem migration**,
sem variável nova, e **nada no n8n**. Os dois sobem juntos de propósito: a tela
nova pede a lista ao backend (`GET /api/venda/cnpjs-de-teste`) ao abrir; com o
backend velho, a rota dá 404, os falsos voltam a ser "CNPJ inválido" e o real
voltaria a ser uma venda de verdade. Esta entrega não traz migration nem
variável; se a TSK-1850 (o pré-cadastro do Eliteens, com a migration
`eliteens/0001` e as variáveis `ELITEENS_*`) ainda não estiver no ar, o deploy
das duas juntas é o roteiro [Com migration](#com-migration-a-ordem-importa) e o
da seção dela, acima.

**Depois de publicar:**

1. A rota responde só com sessão:

   ```bash
   curl -s -o /dev/null -w '%{http_code}\n' https://lobby.sejaap.com.br/api/venda/cnpjs-de-teste
   # 401
   ```

2. A validação do n8n recusa a venda de teste (o `<TOKEN>` é o
   `LOBBY_N8N_TOKEN`, como no `deploy/N8N-VALIDACAO.md`):

   ```bash
   curl -s -X POST https://lobby.sejaap.com.br/api/venda/validar \
     -H 'Authorization: Bearer <TOKEN>' -H 'Content-Type: application/json' \
     -d '{"comprovante":null,"valores":{"fluxo":"elite","cnpj":"11111111100000"}}'
   # {"valido":false,"motivo":"valores_invalidos","detalhe":"CNPJ de teste: …"}
   ```

3. No navegador, **recarregue a aba** (a de antes do deploy não tem a lista) e,
   com o DevTools aberto na aba *Rede* filtrada por `n8n.sejaap.com.br`, faça
   uma venda Elite com `11.111.111/1000-00` até o *Finalizar cadastro*: a razão
   social vem "Empresa Teste 1" sem chamar o `brasilapi-cnpj`, um aviso amarelo
   "Venda de TESTE" acompanha a venda, e o fim é "Venda de TESTE: nada foi
   enviado" com o payload. A aba *Rede* não mostra chamada ao n8n (a lupa do
   CEP, se usada, chama o `busca-cep`: é consulta, não envio). Um
   `44.444.444/4000-00` continua "CNPJ inválido".

4. O Eliteens, com a empresa `22.222.222/2000-00` (endereço digitado), até o
   *Finalizar cadastro*, com a aba *Rede* filtrada por `pre-cadastro` e depois
   por `n8n.sejaap.com.br`: nada nas duas. A tela de teste mostra o payload do
   n8n e, abaixo, "O pré-cadastro do aluno no Eliteens, que também não saiu".
   E a rota recusa o pré-cadastro de teste sem gravar (o `<SESSÃO>` é o token
   da aba, como no `deploy/N8N-VALIDACAO.md`):

   ```bash
   curl -s -X POST https://lobby.sejaap.com.br/api/venda/eliteens/pre-cadastro \
     -H 'Authorization: Bearer <SESSÃO>' -H 'Content-Type: application/json' \
     -d '{"comprovante":null,"pre_cadastro":{"empresa":{"cnpj":"22222222200000"}}}'
   # {"erro":"CNPJ de teste: o pré-cadastro não vai ao Eliteens."}  (HTTP 422)
   ```

5. Só se a TSK-1850 já estava no ar antes deste deploy: depois da primeira
   passada do cron, o `reenviar_pre_cadastros_eliteens --listar` (seção dela,
   acima). Uma linha com o motivo "CNPJ de teste: o pré-cadastro não vai ao
   Eliteens." é uma venda com o CNPJ real feita antes desta regra. Ela não vai
   mais ao Eliteens por caminho nenhum: o envio a recusa sem POST. Um `erro` de
   antes, com outro motivo (um 401, por exemplo), ganha esse motivo na primeira
   tentativa do `--incluir-erros`, ainda sem POST, e depois fica de fora. Não a
   reenvie nem cadastre o aluno à mão. O corpo fica na linha, como em todo
   `erro`. A que a TSK-1850 já **enviou** não aparece no `--listar`, porque o
   Lobby apaga o corpo no envio: essa se procura no Eliteens.

**Aba aberta antes do deploy:** ela não conhece a lista. Os falsos já são
"CNPJ inválido" nela; o real passaria como venda de verdade, salvo no Casais
(o comprovante dele leva o documento, e o servidor recusa com 422). No Eliteens
PJ, a venda com o real também sai ao n8n, mas o pré-cadastro leva o 422 e a tela
diz "O cadastro no Eliteens não foi registrado: avise a coordenação.". É a venda
de teste que escapou pela aba antiga: não cadastre o aluno à mão. Antes de
testar com o real, recarregue. Com o backend fora do ar, a tela usa a última
lista que guardou na aba; sem ela, fica sem lista: **sem o aviso amarelo "Venda
de TESTE" na tela, não finalize** uma venda com o real.

**Caminho de volta:** a imagem anterior do front e do backend (as duas: só o
front de volta fica sem a recusa na tela; só o backend de volta deixa a tela
nova sem a lista, e o real volta a sair). Nada no banco para desfazer. Mas, com
o backend de volta, **não rode o `--incluir-erros` sem olhar o `--listar`**: o
reenvio de antes desta entrega não conhece a recusa do CNPJ de teste e mandaria
ao Eliteens as linhas em `erro` com esse motivo. Se houver uma, o comando de
antes não tem como deixá-la de fora, e o `/django-admin/` não a apaga (é só
leitura): tente as outras, uma a uma, com `--protocolo`.

### Redis do Lobby (TSK-1068)

O compose tem um serviço `redis` (container `lobby-redis`): `redis:7-alpine`, com
senha, **só na rede `default` deste compose** — sem porta no host e fora da
`identidade-net`. O backend o usa por `LOBBY_REDIS_URL`, para duas coisas:

| Alias do cache | Para quê | Redis fora do ar |
|---|---|---|
| `assercao` | o `jti` da asserção do Conecta, contra repetição | falha **fechado**: a integração responde 503 |
| `default` | os tetos de chamada (`LOBBY_RATE_*`) | falha **aberto**: o lobby vende, só sem contar |

Por que um Redis próprio, e não o `identidade-redis` do Conecta ID: aquele vive na
rede fechada `identidade_interna` e não tem senha; pô-lo na `identidade-net`
o abriria a todo app dela (decisão do Mathias, 15/10/2026).

Como ele está configurado, e por quê (os detalhes estão no `docker-compose.yml`):

- **Senha** (`requirepass`) lida de `LOBBY_REDIS_SENHA`, entregue ao Redis por um
  arquivo dentro do container, nunca na linha de comando (o argv de container
  aparece no `ps` do host). O `LOBBY_REDIS_URL` leva a mesma senha.
- **Sem persistência** (`save ""`, sem AOF). Reiniciar o Redis zera os tetos e
  os `jti`. Uma asserção já usada e ainda no prazo passaria de novo, então o
  backend guarda no Redis quando ele começou a contar e, com o Redis recém-vazio,
  **fecha a integração por 130 s contados da primeira chamada do Conecta depois
  que ele volta** (503 e `cache do jti recém-esvaziado` no log; `MARCO_DO_CACHE`
  em `autenticacao_conecta.py`): é a vida máxima de uma asserção, 70 s, mais duas
  vezes o teto da tolerância de relógio. O 503 não queima a asserção: o Conecta
  pode repeti-la depois.
- **64 MB e `noeviction`.** Nem `volatile-ttl` nem `allkeys-lru`: os dois
  descartariam primeiro justamente o `jti` (o de prazo mais curto, ~70 s, e o
  que nunca é lido depois de gravado), e `jti` descartado antes do `exp` é
  asserção que pode ser repetida. Com `noeviction`, memória cheia vira erro de
  escrita — o mesmo que Redis fora: integração em 503, tetos abertos. Toda chave
  dali tem prazo (menos o marco de uma linha do item acima), então a memória se
  limpa sozinha.
- **`healthcheck`** (`redis-cli ping` autenticado), e o backend só sobe com ele
  `healthy`. Se o Redis cair **depois**, o backend continua servindo.

**`sudo docker compose config` imprime a senha.** Não cole a saída dele em
chamado, PR nem chat.

**Nunca rode a suíte (`manage.py test`) dentro de um container de produção.** Ela
esvazia o Redis apontado em `LOBBY_REDIS_URL` (`cache.clear()` é FLUSHDB): os
`jti` somem, o que abre uma janela de repetição de ~1 min, e os tetos zeram.

#### Primeiro deploy com o Redis

Uma vez só. Sem migration: é o roteiro [Front + backend](#front--backend), com a
senha e os tetos gravados ANTES — o compose novo **recusa subir qualquer serviço**
sem `LOBBY_REDIS_SENHA`, inclusive o `--no-deps frontend`.

```bash
ssh prod.solucoes.sejaap
cd /opt/conecta/app/Lobby_SejaAP

# 1. Cópia do lobby.env de hoje: é o caminho de volta.
sudo cp -p /opt/conecta/env/lobby.env /opt/conecta/env/lobby.env.antes-tsk1068

# 2. Senha nova, gerada e gravada dentro de um `sh -c` do root: o valor nunca
#    aparece na tela, no histórico do shell (o que fica lá é este texto, sem a
#    senha) nem no argv de processo (`printf` é builtin do sh). Hexadecimal: nada
#    a escapar na URL. Recusa rodar se a senha ou a URL já tiverem valor; as
#    linhas VAZIAS (as do .env.example) ele apaga e escreve de novo.
sudo sh -c '
  f=/opt/conecta/env/lobby.env
  if grep -Eq "^LOBBY_REDIS_(SENHA|URL)=." "$f"; then echo "LOBBY_REDIS_* já preenchido em $f: confira à mão"; exit 1; fi
  sed -i -E "/^LOBBY_REDIS_(SENHA|URL)=$/d" "$f"
  umask 077
  s=$(openssl rand -hex 32)
  printf "\nLOBBY_REDIS_SENHA=%s\nLOBBY_REDIS_URL=redis://:%s@redis:6379/0\n" "$s" "$s" >> "$f"
  echo "gravado"
'
sudo grep -c '^LOBBY_REDIS_' /opt/conecta/env/lobby.env     # 2 (conta as linhas, não mostra)
sudo stat -c '%U %a' /opt/conecta/env/lobby.env              # root 600

# 3. Tetos. Primeiro, o que está lá hoje (não é segredo):
sudo grep '^LOBBY_RATE_' /opt/conecta/env/lobby.env
```

O alvo é **3× o que estiver lá hoje** (veja *Os tetos* abaixo). Se o `grep`
mostrou os valores padrão do `.env.example` antigo (ou nenhum), este comando os
grava. Se algum estiver diferente do padrão antigo, **não rode o bloco**: ele
sobrescreve sem perguntar. Edite o arquivo à mão, com o triplo de cada valor.

```bash
sudo sh -c '
  f=/opt/conecta/env/lobby.env
  for par in CATALOGO=720/hour LOGIN=360/hour COMPROVANTE=360/hour DEFINIR_SENHA=60/hour \
             DEPARTAMENTOS=1800/hour CATEGORIAS_FINANCEIRAS=1800/hour DH_AVALIACAO=1800/hour; do
    nome=LOBBY_RATE_${par%%=*}
    if grep -q "^$nome=" "$f"; then sed -i "s|^$nome=.*|$nome=${par#*=}|" "$f"
    else printf "%s\n" "$nome=${par#*=}" >> "$f"; fi
  done
'
sudo grep '^LOBBY_RATE_' /opt/conecta/env/lobby.env
sudo stat -c '%U %a' /opt/conecta/env/lobby.env              # root 600, de novo

# 4. Código novo, com as imagens de hoje tagueadas para o caminho de volta.
git log --oneline -1                                         # anote: é o ANTES
git pull --ff-only origin main
for s in backend frontend departamentos categorias; do
  sudo docker tag lobby-sejaap-$s:latest lobby-sejaap-$s:$(git rev-parse --short HEAD@{1})
done
sudo docker compose pull redis
sudo docker compose build

# 5. O Redis primeiro, e só com ele healthy o resto.
sudo docker compose up -d redis
sudo docker compose ps redis                                 # (healthy) em ~10 s
sudo docker compose up -d                                    # recria backend, departamentos, categorias
```

Conferir:

```bash
sudo docker compose ps                                       # backend, frontend, redis healthy
sudo docker port lobby-redis                                 # vazio: nenhuma porta no host
sudo docker inspect -f '{{range $k, $v := .NetworkSettings.Networks}}{{$k}} {{end}}' lobby-redis
#   lobby-sejaap_default        (só ela: nada de identidade-net)
sudo docker compose exec redis redis-cli ping                # PONG (autentica pelo REDISCLI_AUTH)
sudo docker compose exec redis env -u REDISCLI_AUTH redis-cli ping     # NOAUTH: sem senha, não entra
sudo docker compose exec backend python manage.py shell -c \
  "from django.core.cache import caches; c=caches['assercao']; c.set('tsk1068', 1, 10); print(type(c).__name__, c.get('tsk1068'))"
#   RedisCache 1
sudo docker compose logs backend | grep "integração com o Conecta"
#   integração com o Conecta DESLIGADA: ...   ← certo: as CONECTA_ASSERCAO_* seguem vazias
curl -s -o /dev/null -w '%{http_code}\n' https://lobby.sejaap.com.br/api/catalogo   # 200
```

**Guarde a cópia `lobby.env.antes-tsk1068` até decidir que não vai mais voltar**
(uma semana de Redis no ar sem incidente, por exemplo): o "Voltar tudo" abaixo
depende dela. Ela é `root:600` como o original e tem os mesmos segredos (menos a
senha do Redis). Só então: `sudo rm /opt/conecta/env/lobby.env.antes-tsk1068`.

#### Os tetos

Até aqui cada um dos 3 workers do gunicorn contava sozinho (`LocMemCache`), e o
teto real era ~3× o escrito. Com o Redis ele passa a valer o número exato e
sobrevive a deploy. Os valores que **mantêm o comportamento de hoje** são o
triplo — e são os do `.env.example`:

| Variável | Antes (escrito) | No `lobby.env` agora |
|---|---|---|
| `LOBBY_RATE_CATALOGO` | 240/hour | **720/hour** |
| `LOBBY_RATE_LOGIN` | 120/hour | **360/hour** |
| `LOBBY_RATE_COMPROVANTE` | 120/hour | **360/hour** |
| `LOBBY_RATE_DEFINIR_SENHA` | 20/hour (padrão do código) | **60/hour** |
| `LOBBY_RATE_DEPARTAMENTOS` | 600/hour | **1800/hour** |
| `LOBBY_RATE_CATEGORIAS_FINANCEIRAS` | 600/hour | **1800/hour** |
| `LOBBY_RATE_DH_AVALIACAO` | 600/hour | **1800/hour** |
| `LOBBY_RATE_INTEGRACAO_*` | 120/min, 30/min, 60/min | **iguais**: nasceram para o Redis |

Esquecer este passo não quebra nada na hora, mas aperta 3× de uma vez: num evento
com vários consultores atrás do mesmo IP, o catálogo responde 429 e o `index.html`
cai no catálogo EMBUTIDO — vende com preço possivelmente velho, sem erro na tela.
(Desde a TSK-1513 os tetos das rotas do consultor são por pessoa, e o IP do
escritório não é mais um balde só; ver [Login para todo uso](#login-para-todo-uso-tsk-1513-o-conecta-primeiro).)
O padrão do código (`settings.py`) segue o antigo; quem manda é o `lobby.env`.
O de definir senha é baixo de propósito: se quiser o teto exato de 20/hora, deixe
`LOBBY_RATE_DEFINIR_SENHA=20/hour`.

#### Caminho de volta

**Só desligar o Redis do backend** (o código fica): comente a linha
`LOBBY_REDIS_URL` no `lobby.env` e `sudo docker compose up -d --no-deps backend`.
O `--no-deps` é o que deixa o backend subir mesmo com o Redis `unhealthy` (o
`depends_on` exigiria ele saudável); o túnel já está de pé. O backend
volta ao `LocMemCache` — a integração fica em 503, como antes. Os tetos então
voltam a ser por worker: volte também os `LOBBY_RATE_*` à tabela "Antes", senão o
teto real vira 9× o antigo. **Não apague `LOBBY_REDIS_SENHA`**: sem ela o compose
novo não sobe nada.

**Voltar tudo** (código, `.env` e containers):

```bash
cd /opt/conecta/app/Lobby_SejaAP
sudo cp -p /opt/conecta/env/lobby.env.antes-tsk1068 /opt/conecta/env/lobby.env
# Sem a cópia (já apagada): apague à mão as linhas LOBBY_REDIS_SENHA e
# LOBBY_REDIS_URL do lobby.env e volte os LOBBY_RATE_* à coluna "Antes" da
# tabela de Os tetos. Nenhum outro valor mudou neste deploy.
git checkout --detach <o SHA do ANTES>
# --build é obrigatório: sem ele o compose reaproveita o :latest, que é a imagem
# NOVA do passo 4, e o código "voltado" seguiria no ar.
sudo docker compose up -d --build --remove-orphans   # o compose velho não conhece o redis: ele sai
sudo docker compose ps                                # sem lobby-redis
```

Se o build do código velho falhar, use as imagens tagueadas no passo 4 em vez de
construir: para cada serviço (`backend`, `frontend`, `departamentos`,
`categorias`), `sudo docker tag lobby-sejaap-<serviço>:<SHA> lobby-sejaap-<serviço>:latest`,
e então `sudo docker compose up -d --no-build --remove-orphans`. Depois,
`git checkout main` antes do próximo `git pull`.

### Dia do vencimento liga/desliga e criar produto fora do Conecta (TSK-1077)

Roteiro [Com migration](#com-migration-a-ordem-importa): construir, migrar com a
imagem nova, só então subir. **Front e backend juntos** (o `up -d` do passo 4 já
troca os dois): é o `index.html` novo que sabe montar o cronograma com o dia fixo
desligado.

| Migration | O que faz | Desfazer |
|---|---|---|
| `catalogo/0017` | Esquema e dado: `PoliticaCobranca.dia_fixo`, **ligado** em toda regra que existe (a geral, cada categoria, cada exceção), com o padrão também no banco; abre a linha do tempo do `dia_fixo` em "sim", sem autor, na data de início de cada regra | Sim. Apaga a coluna e toda a linha do tempo do `dia_fixo`. Regra que estiver **desligada** volta a cobrar no dia do vencimento guardado |

No dia do deploy **nenhuma venda muda**: tudo nasce ligado, e ligado é o
comportamento de hoje. Para conferir, antes e depois:

```bash
curl -s https://lobby.sejaap.com.br/api/catalogo | python3 -c "import json,sys; d=json.load(sys.stdin); [print(c['id'], c['cobranca']) for c in d['cats']]; [print(' ', c['id'], p['id'], p['cobranca']) for c in d['cats'] for p in c['products'] if 'cobranca' in p]"
# depois: os mesmos valores de antes, cada um com 'dia_fixo': True a mais
```

Duas coisas mudam para o Conecta, e nada para o consultor:

- `GET`/`PUT /api/cobranca` e o `cobranca` do catálogo levam `dia_fixo` em cada
  categoria e em cada exceção. É o Admin Lobby (TSK-1078) quem o desliga. **Não
  desligue antes de o `index.html` novo estar no ar**: o antigo ignora o campo e
  seguiria cobrando no dia fixo. O HTML é servido com `no-cache`, mas uma aba
  aberta antes do deploy só pega o novo ao recarregar.
- `POST /api/produtos` saiu da lista liberada: com a asserção, 403
  `ROTA_NAO_LIBERADA`. O `/admin` antigo continua criando, com o JWT de sessão.

O `/admin` antigo não mostra o campo e, ao salvar, não o muda — nem nas
categorias (a regra única dele não leva o `dia_fixo`) nem nas exceções.

**Volta só de imagem** (sem desfazer a migration) é segura: o backend de antes
não lê a coluna, e o padrão no banco deixa ele criar exceção. Só que ele não
sabe do dia desligado — todo produto volta ao dia fixo enquanto a imagem antiga
estiver no ar. E exceção que ele criar ou remover nesse meio-tempo fica sem a
linha do tempo do `dia_fixo` (ou com ela aberta): só o histórico sai torto — a
primeira mudança depois mostra "dia do vencimento fixo: ligado" sem o "de" —,
as datas não.

### Integração com o Conecta (TSK-1059): deploy, e só depois ligar

São dois momentos, e o primeiro não liga nada:

**1. Deploy do código** — roteiro [Com migration](#com-migration-a-ordem-importa)
(construir, migrar, só então subir). Front e backend juntos: o `index.html` novo
monta o cronograma e o departamento pela categoria do produto, e o backend novo
é quem manda a regra de cada categoria. As migrations, em ordem:

| Migration | O que faz | Desfazer |
|---|---|---|
| `catalogo/0013` | Esquema: `Vigencia.encerrado_por`, `Vigencia.chave` de 40 para 60, campo `travada`; `PublicacaoCatalogo.alvos` | Sim. Recusa se já houver `Vigencia.chave` com mais de 40 caracteres (só existe se alguma categoria tiver slug com mais de 30) |
| `catalogo/0014` | Esquema: `PoliticaCobranca.categoria` e a constraint de três casos | Sim |
| `catalogo/0015` | Dado: copia a regra geral de cobrança para **cada** categoria, com a linha do tempo aberta na data da vigência da geral | Sim. Com todas as categorias iguais, a regra delas volta para a geral; com regras diferentes, a geral fica como está e as categorias voltam a segui-la (o que foi configurado por categoria se perde) |
| `catalogo/0016` | Dado: abre a linha do tempo da trava (`travada`) de cada categoria | Sim. Apaga a linha do tempo da trava |
| `departamentos/0003` | Esquema: `ConfiguracaoDepartamento.categoria` e `copiada_de` | Sim |
| `departamentos/0004` | Dado: a última escolha de departamento de hoje vira a de **cada** categoria, com o mesmo autor e a mesma data | Sim. Com todas as categorias iguais, a escolha delas vira uma gravação sem categoria; com escolhas diferentes, volta a valer a última de antes do deploy |

No dia do deploy **nenhuma venda muda**: cada categoria nasce com a regra geral e
com a escolha de departamento de hoje. Para conferir, antes e depois:

```bash
curl -s https://lobby.sejaap.com.br/api/departamentos | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['versao'], d['modo'])"
# a mesma versão antes e depois: nenhum lobby aberto acha que a lista mudou
curl -s https://lobby.sejaap.com.br/api/catalogo | python3 -c "import json,sys; d=json.load(sys.stdin); print(d['cobranca']); [print(c['id'], c['cobranca']) for c in d['cats']]"
# toda categoria com a mesma regra do `cobranca` do envelope
```

O `/admin` de hoje segue funcionando com o corpo de sempre — e o backend aplica o
que ele salva a **todas** as categorias. Quando as categorias divergem (o Conecta
mudou uma), a aba avisa e salvar unifica.

**2. Ligar a integração** — quando o Conecta tiver a chave (o par nasce no
servidor do Conecta, nunca aqui) e a TSK-1060 estiver pronta para chamar:

1. **Redis.** Já resolvido pela TSK-1068: o Lobby tem o próprio, e o
   `LOBBY_REDIS_URL` já está no `lobby.env` — ver
   [Redis do Lobby](#redis-do-lobby-tsk-1068), que também traz os `LOBBY_RATE_*`
   revistos. Confira que o backend o enxerga antes de ligar (o `shell -c` da
   conferência de lá deve imprimir `RedisCache 1`): sem ele a integração fica
   em 503 mesmo com a chave.
2. **Chave pública.** `CONECTA_ASSERCAO_CHAVES` no `.env` (formato no
   `.env.example`: conjunto JWK, um `kid` por chave). Nunca a privada: o Lobby
   recusa um JWK com `d`.
3. `sudo docker compose up -d backend` e, no log da subida:

   ```bash
   sudo docker compose logs backend | grep "integração com o Conecta"
   # integração com o Conecta ligada; kids aceitos: conecta-AAAAMM-a
   # ou: integração com o Conecta DESLIGADA: <motivo>
   ```

4. Do lado do Conecta, `GET /api/integracao/saude` com uma asserção válida
   responde `{"kids": [...], "emissor": "conecta", "audiencia": "lobby"}`.

**Troca de chave** é a do ADR-002 §8.2: as duas públicas juntas em
`CONECTA_ASSERCAO_CHAVES`, reiniciar, conferir o `saude`, virar o assinador no
Conecta, esperar 5 minutos, tirar a antiga. **Vazamento** (§8.3): tirar o `kid`
comprometido daqui e reiniciar vem PRIMEIRO.

**Log.** Uma linha por chamada no logger `lobby.integracao`, com `kid`, `jti`,
`sub`, url, método, status, `codigo`, tempo e IP — nunca a asserção. Recusa de
relógio traz a diferença medida (`detalhe=venceu há 75s`): arrume o NTP, não a
tolerância.

### GlitchTip (TSK-1142): erros do back e do front

O backend (o gunicorn e os dois laços do Omie) e as três páginas do navegador
mandam a exceção NÃO tratada ao projeto `lobby` (id 3) do GlitchTip da SEJA AP,
<https://erros.sejaap.com.br>, organização `seja-ap`. É o desenho do Conecta
(TSK-1136): sem dado pessoal (CNPJ, CPF, e-mail, telefone, senha, token,
Authorization, cookie, corpo e query string saem mascarados ou nem saem), sem
tracing, sem sessões e sem log virando evento. O IP de quem usa quem tira é o
`scrub_config` do projeto, no servidor do GlitchTip.

| Variável | Onde | Efeito |
|---|---|---|
| `SENTRY_DSN` | `lobby.env` | DSN do projeto `lobby`. Vale para o backend (pelo `env_file`) e para o front (o compose o repassa ao container do nginx, que escreve o `/glitchtip/config.js` na subida). **Vazio = nada é enviado**, de lado nenhum. DSN fora do formato: o backend avisa `[GLITCHTIP] desligado: SENTRY_DSN inválido` e segue; o front avisa `front desligado: SENTRY_DSN fora do formato de DSN` e segue |
| `SENTRY_ENVIRONMENT` | `lobby.env`, opcional | `production` se ausente |
| `GIT_COMMIT` | **comando do deploy**, nunca no `lobby.env` | Gravado nas imagens pelo build: é o `release`. Ver [Deploy do dia a dia](#deploy-do-dia-a-dia) |

O DSN de front é público por natureza: vai para o navegador de qualquer
visitante, em `/glitchtip/config.js`. É o mesmo DSN do backend porque o projeto é
um só; o evento do navegador chega com `platform: javascript`.

**O front não tem build**, então não há source map: a pilha do erro do navegador
aponta para o `index.html` (o código roda inline, transpilado pelo Babel). O SDK
do navegador é o `glitchtip/sentry-browser-11.8.0.min.js`, servido pelo próprio
Lobby, com versão fixa e sha256 conferido no teste
(`tests/front/glitchtip.test.mjs`). O Lobby não tem CSP, então nada a liberar
para `erros.sejaap.com.br`.

**Ligar** (o deploy é o de [Front + backend](#front--backend), sem migration):

```bash
# 0. ANTES do DSN: no GlitchTip, projeto lobby, confira que o scrub_config que
#    tira o IP está ligado (o mesmo dos outros projetos da seja-ap, TSK-1136).
#    O SDK não manda IP, mas o servidor grava o da conexão; sem o scrub_config,
#    o primeiro erro do navegador já guarda o IP de quem vende.

# 1. O DSN no lobby.env (o valor vem do GlitchTip, projeto lobby > Settings >
#    Client Keys). Uma linha: SENTRY_DSN=https://<chave>@erros.sejaap.com.br/3
sudoedit /opt/conecta/env/lobby.env

# 2. Construir e subir com o commit
git pull --ff-only origin main
sudo GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build

# 3. Ligou?
sudo docker compose logs backend | grep GLITCHTIP          # [GLITCHTIP] ligado (release=<commit>), um por worker
sudo docker compose logs frontend | grep GLITCHTIP         # [GLITCHTIP] front ligado (release=<commit>)
curl -s https://lobby.sejaap.com.br/glitchtip/config.js    # o DSN, o commit e production
```

**Conferir o backend** (passo 3 do contrato). A rota
`POST /api/diagnostico/erro-de-teste` levanta `ErroDeTesteDoGlitchTip` de
propósito; só superusuário (`is_superuser`), que nenhum fluxo do Lobby dá — a
diretoria é só `is_staff`. Por isso o roteiro cria um usuário de diagnóstico sem
senha, tira um token de 5 minutos para ele e o apaga no fim:

```bash
TOKEN=$(sudo docker compose exec -T backend python manage.py shell -c "
from datetime import timedelta
from django.contrib.auth.models import User
from rest_framework_simplejwt.tokens import AccessToken
u, _ = User.objects.get_or_create(username='diagnostico-glitchtip')
u.is_superuser = True; u.is_active = True; u.set_unusable_password(); u.save()
t = AccessToken.for_user(u); t.set_exp(lifetime=timedelta(minutes=5)); print(t)" | tail -1)

curl -s -o /dev/null -w '%{http_code}\n' -X POST \
  -H "Authorization: Bearer $TOKEN" \
  "https://lobby.sejaap.com.br/api/diagnostico/erro-de-teste?cnpj=12.345.678/0001-95"   # 500

sudo docker compose exec -T backend python manage.py shell -c "
from django.contrib.auth.models import User
User.objects.filter(username='diagnostico-glitchtip').delete()
print('sobrou', User.objects.filter(username='diagnostico-glitchtip').count())"   # sobrou 0
```

Se a sessão cair entre o primeiro e o último comando, rode só o último: o
`diagnostico-glitchtip` não tem senha, mas é superusuário e não deve ficar.

No GlitchTip, projeto `lobby`: uma issue `ErroDeTesteDoGlitchTip` com **release =
o commit do deploy** e environment `production`. Abra o evento: a URL sem a query
(sem o CNPJ), nenhum `Authorization`, cookie, e-mail ou token, e sem bloco de
usuário. Teto: 10 por hora por pessoa. Outra conta leva 403; sem token, 401.

**Conferir o front.** Em <https://lobby.sejaap.com.br>, no console do navegador:
`lobbyErroDeTesteGlitchtip()`. Chega uma issue `Error: Erro de teste do GlitchTip
(TSK-1142), disparado no console`, com o mesmo release, `platform: javascript`,
sem IP (o `scrub_config`) e sem query na URL. A função só existe com o SDK ligado:
"is not defined" no console quer dizer `config.js` sem DSN. **IP no evento** (no
bloco de usuário) quer dizer `scrub_config` desligado no projeto: desligue o envio
(abaixo), apague o evento no GlitchTip e só religue depois de ajustar o projeto.

**Desligar**: apague o `SENTRY_DSN` do `lobby.env` e
`sudo docker compose up -d --force-recreate backend departamentos categorias frontend`.
Nada mais muda; a rota de diagnóstico continua respondendo 500, só sem o envio.

**Rollback pela Cloudflare Pages**: lá não existe o `/glitchtip/config.js` (é
escrito pelo container), então o console mostra um erro de script ou de tipo
MIME nessa URL. É inofensivo: a página segue e nada é enviado.

### Login para todo uso (TSK-1513): o Conecta primeiro

Desde a TSK-1513 (decisão do dono de 14/11/2026) o Lobby pede a conta do Conecta
para qualquer uso: quem abre sem sessão vê a tela de login, e catálogo,
departamentos, categorias, valores do DH - Avaliação e comprovante respondem 401
sem sessão. O papel (`gerente`, `diretoria`) continua sendo daqui e só destrava
negociação e publicação. Sem migration.

**A ordem importa, e o Conecta vem primeiro:**

1. **No Conecta, o app `lobby` marcado "aberto a toda conta ativa"** (TSK-1512,
   já no ar do lado de lá). Confira a marca ANTES de subir este Lobby. Sem ela,
   quem não tem acesso cadastrado ao `lobby` leva "Sua conta não tem acesso ao
   Lobby" no login — e, desde esta tarefa, fica de fora do Lobby inteiro, não só
   da negociação.
2. **Front e backend juntos**, roteiro [Front + backend](#front--backend):
   `sudo GIT_COMMIT=$(git rev-parse --short HEAD) docker compose up -d --build`.
   Nunca o front sozinho: o `index.html` novo com o backend velho recusaria (403)
   o login de toda conta sem papel. E a aba aberta ANTES do deploy roda o
   `index.html` velho contra o backend novo: o catálogo leva 401 e ela cai no
   embutido, e o comprovante leva 401 e a venda sai para o n8n sem ele
   (`comprovante_erro: "http_401"`, a regra degradada de antes). Na venda
   negociada é pior: a aba velha manda o token do gerente no lugar da sessão, e
   o backend novo responde 422 "exigem a autorização de um gerente" com o gerente
   ao lado. Avise para recarregarem a página: o HTML é `no-cache`, e a recarga já
   abre o login.

**O que muda no compose:** só o healthcheck do backend. Ele batia no `GET
/api/catalogo`, que agora responde 401 sem sessão e deixaria o backend
`unhealthy` para sempre; passou ao `GET /saude`, que confere o Django e o banco
sem sessão e fica fora de `/api/` (o nginx do container não o encaminha: em
`lobby.sejaap.com.br/saude` quem responde é o `index.html`).

**Conferir:**

```bash
sudo docker compose ps                                     # backend healthy (o healthcheck agora é o /saude)
curl -s -H 'X-Forwarded-Proto: https' http://127.0.0.1:8096/saude                      # {"ok": true}
for r in catalogo departamentos categorias-financeiras dh-avaliacao/valores sessao/atual; do
  curl -s -o /dev/null -w "$r %{http_code}\n" https://lobby.sejaap.com.br/api/$r      # 401 em todas
done
curl -s -o /dev/null -w '%{http_code}\n' -X POST -H 'Content-Type: application/json' -d '{}' \
  https://lobby.sejaap.com.br/api/sessao                                               # 400: responde sem sessão
```

Depois, numa janela anônima: a tela de login aparece, e nada do catálogo. Entre
com uma conta **sem papel**: o lobby abre, cota e envia; "Editar valor" continua
pedindo o gerente. O payload que chega ao n8n traz o campo novo `enviado_por:
{nome, email}` (o n8n o ignora até alguém mapeá-lo; nenhum campo de antes saiu).

**Os tetos.** `LOBBY_RATE_CATALOGO`, `_DEPARTAMENTOS`, `_CATEGORIAS_FINANCEIRAS`,
`_DH_AVALIACAO` e `_COMPROVANTE` passaram a contar **por pessoa** (antes, por IP),
com os mesmos valores do `lobby.env` — folgados agora, porque o escritório não
divide mais um balde. A asserção do Conecta não conta neles (tem a cota dela).
`LOBBY_RATE_LOGIN` e `_DEFINIR_SENHA` seguem por IP. Se quiser apertar, olhe o log
de 429 primeiro.

**O teto do login é o que pode faltar.** Agora todo consultor faz login (e cada
aba nova é um login: a sessão é do `sessionStorage`), não só o gerente. O
`LOBBY_RATE_LOGIN` é por IP (360/hora no `lobby.env`), e o 429 do login não tem
modo degradado: ninguém entra até a janela andar. Num evento com muita gente no
mesmo Wi-Fi, acompanhe o log (`Too Many Requests: /api/sessao`) e suba o número
se precisar. A cota por app do Conecta (60/min, do lado de lá) também passa a
receber o login de todo mundo.

**Voltar:** sem migration, é só a imagem de antes, front e backend juntos
(`git checkout --detach <SHA de antes>` e `sudo docker compose up -d --build`).
A marca do `lobby` no Conecta pode ficar: com o Lobby velho, quem não tem papel
continua recebendo o 403 de sempre no modal.

## Verificações

```bash
sudo docker compose ps                                                           # backend, frontend e redis healthy + db-tunnel, departamentos e categorias running
sudo docker compose logs --tail 3 departamentos                                  # "Departamentos sincronizados: N ativos…"
sudo docker compose logs --tail 3 categorias                                     # "Categorias financeiras sincronizadas: N ativas…"
curl -s -o /dev/null -w '%{http_code}\n' https://lobby.sejaap.com.br/            # 200 (a tela de login)
curl -s -H 'X-Forwarded-Proto: https' http://127.0.0.1:8096/saude                # {"ok": true} — o healthcheck
curl -s -o /dev/null -w '%{http_code}\n' https://lobby.sejaap.com.br/api/catalogo # 401: pede sessão (TSK-1513)
curl -s -o /dev/null -w '%{http_code}\n' -X PUT https://lobby.sejaap.com.br/api/catalogo  # 401
```

As listas e o catálogo pedem sessão desde a TSK-1513. Para ler o que o consultor
recebe (departamentos, categorias da APN, o catálogo), entre no lobby ou leia pelo
backend: `sudo docker compose exec backend python manage.py shell -c "from
apps.departamentos.servicos import estado_publico; print(estado_publico())"`.

Com migration nova, confirme também que ela subiu. Aqui o `exec` é o certo — o
container que está no ar já é o da imagem nova:

```bash
sudo docker compose exec backend python manage.py showmigrations catalogo vendas | tail -5
# o campo novo aparece? (o catálogo pede sessão desde a TSK-1513: leia pelo backend)
sudo docker compose exec backend python manage.py shell -c \
  "from apps.catalogo.views import CatalogoView; import json; print(json.dumps(CatalogoView._cats())[:300])"
```

A segunda linha vale mais que a primeira: `showmigrations` diz o que a tabela
`django_migrations` registra, e o que interessa é o que a aplicação **responde**.

**Confirme que o build novo está no ar**, e não o anterior. Container saudável
não quer dizer HTML novo — a imagem pode ter sido construída antes do `git pull`:

```bash
curl -s https://lobby.sejaap.com.br/ | grep -c '<trecho que você acabou de mudar>'
```

Se der `0`, foi cache do navegador que enganou você ou o `--build` não pegou. O
`/` responde `Cache-Control: no-cache` e a Cloudflare devolve `cf-cache-status:
DYNAMIC`, então HTML velho no `curl` é problema de servidor, não de borda.

O `GET /api/catalogo` **pede a sessão** desde a TSK-1513 (até então tinha de ser
anônimo, e esta linha dizia isso). Abertas, sem sessão, ficam só as rotas de entrar
e de senha (`/api/sessao`, `senha/esqueci`, `senha/definir`) — mais as de
credencial própria: `/api/venda/validar`, `/api/integracao/*`, `/metrics` e o
`/saude` do healthcheck. O teste `SuperficieAbertaTest` varre a tabela de rotas:
rota nova que nascer aberta quebra a suíte. Se o healthcheck voltar a bater numa
rota do consultor, o backend fica `unhealthy` para sempre.

## Monitoramento

O Lobby expõe `/metrics` para o Prometheus, fechado por token
(`LOBBY_METRICS_TOKEN`). **Sem o token configurado o endpoint responde 404** — é
o padrão, e é deliberado: aberto, ele entrega o volume de vendas e quantas
pessoas podem autorizar desconto.

A coleta é pela **8096** (backend direto), nunca pela 8095 — ver *Topologia*.

```bash
# na prod.solucoes, com o token que está em /opt/conecta/env/lobby.env
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8096/metrics | head -5
```

O arquivo de token do Prometheus (`/opt/monitoring/prometheus/lobby_token`) tem
que ser **644**. O container roda como `nobody`: com 600 do root ele não abre o
arquivo, o alvo fica DOWN com *permission denied* e o alerta de "fora do ar"
toca com o Lobby de pé.

Instalação, na ordem — os alertas antes do job fazem o Telegram tocar à toa,
porque o "fora do ar" trata NoData como alerta:

1. `deploy/monitoramento/prometheus-job-lobby.yml` → `prometheus.yml`, e reiniciar
2. Conferir em *Status > Targets* que `lobby` está **UP**
3. `deploy/monitoramento/alertas-lobby.yml` →
   `/opt/monitoring/grafana/provisioning/alerting/lobby.yml`, e reiniciar o Grafana

Seis alertas: fora do ar, catálogo vazio, o n8n parou de validar, ninguém na
diretoria, segredo do n8n ausente e departamentos sem sincronizar com o Omie há
mais de 3 horas. Os dois que ninguém adivinharia sozinho são
o **catálogo vazio** (o front não quebra — cai na tabela embutida e vende com
preço velho) e a **validação parada** (o comprovante continua sendo assinado e
ninguém confere).

## Incidentes

**Conecta ID fora do ar** → ninguém novo entra no lobby, ninguém autoriza negociação
e ninguém entra no `/admin`. Quem já estava logado segue vendendo a preço de tabela:
a revalidação da sessão nunca derruba ninguém por o Conecta estar fora. O login
responde **503**, nunca "senha incorreta" — se todo mundo lesse "senha incorreta"
ao mesmo tempo, a leitura natural seria vazamento de credenciais.

**Backend fora do ar** → o lobby continua de pé, servindo o HTML. Quem já estava
logado segue cotando com o catálogo embutido (`/api/catalogo` devolve 502 e o lobby
captura) e a venda sai sem comprovante, na regra degradada. Quem não estava logado
não entra: o login passa pelo backend (TSK-1513). O nginx resolve o backend a cada
requisição, de propósito: com o nome resolvido só na inicialização, ele recusaria
subir sem o backend e derrubaria o lobby junto.

**Omie fora do ar, ou chave do Omie revogada** → o lobby segue vendendo, e o
dropdown de departamento fica com a última lista sincronizada — nada some. O
motivo está no log do sincronizador (é a `faultstring` do Omie):
`sudo docker compose logs --tail 20 departamentos`. Chave nova vai em
`/opt/conecta/env/lobby.env` (`OMIE_APP_KEY` / `OMIE_APP_SECRET`) e entra com
`sudo docker compose up -d --force-recreate --no-deps departamentos` — ele
sincroniza na subida. Para trazer uma mudança do Omie na hora, sem esperar a
rodada: `sudo docker compose exec backend python manage.py sincronizar_departamentos`.

O mesmo vale para o **campo Categoria da APN**, que usa a mesma chave: ele fica
com a última lista sincronizada. O motivo está em
`sudo docker compose logs --tail 20 categorias`, e a rodada na hora é
`sudo docker compose exec backend python manage.py sincronizar_categorias_financeiras`.
Se nenhuma rodada deu certo ainda, o campo nem aparece na APN. "Nenhuma das N
categorias do Omie está sob 1.10" quer dizer que o grupo APN foi renumerado no
Omie: ajuste `CATEGORIAS_FINANCEIRAS_PREFIXOS` no `lobby.env` e recrie o
container `categorias`.

**Redis do Lobby fora do ar** (`lobby-redis` parado ou `unhealthy`) → o lobby
segue vendendo: os tetos de chamada falham abertos, com um aviso por minuto no log
(`Redis indisponível no cache default`). A integração com o Conecta responde 503
`INTEGRACAO_DESLIGADA` (ERROR no log) até ele voltar — e depois 503
`INTEGRACAO_REINICIANDO` (WARNING) por mais 130 s a partir da primeira chamada do
Conecta, porque ele volta vazio (ver *Sem persistência* em [Redis do Lobby](#redis-do-lobby-tsk-1068)).
A janela passa sozinha; o Admin Lobby mostra "reiniciando" com o "Tentar de novo".
`sudo docker compose up -d redis` o traz de volta, e o backend reconecta sozinho,
sem reiniciar. Só a SUBIDA do
backend depende dele: com o Redis fora, um `up` que recrie o backend falha com
`dependency failed to start` — e o backend que já estava no ar continua de pé.
`NOAUTH`/`WRONGPASS` no log é a senha das duas linhas do `lobby.env` divergindo.

**`AUTH_CENTRAL_ATIVO=false` não é rollback, é tranca.** Não há senha local neste app;
desligar tira todo mundo, inclusive a diretoria.

## Rotação da chave de aplicação

Máximo **2 chaves ativas** por app no Conecta ID — é o que permite rotacionar sem
janela de indisponibilidade:

1. `cadastrar_aplicacao lobby --emitir-chave` (a antiga continua valendo)
2. Atualize `IDENTIDADE_APP_KEY` no `.env` e reinicie o backend
3. Revogue a antiga no admin do Conecta ID

## Pendências conhecidas

- **Tetos de chamada exatos desde a TSK-1068.** Com o Redis do Lobby os
  `LOBBY_RATE_*` passaram a valer o número escrito para os 3 workers juntos; os
  do `lobby.env` foram triplicados para manter o comportamento de antes (ver
  [Os tetos](#os-tetos)). Se o tráfego mostrar que dá para apertar, aperte
  olhando o log de 429, não de cabeça.
- **Os 64 MB do Redis do Lobby podem encher de propósito.** Uma enxurrada de IPs distintos (ver o item abaixo: a origem
  aceita `CF-Connecting-IP` de quem contorna a Cloudflare) pode encher os 64 MB
  de baldes de teto; aí os tetos falham abertos e a integração fica em 503 até as
  chaves vencerem (no máximo 1 h). É de propósito (`noeviction`, ver
  [Redis do Lobby](#redis-do-lobby-tsk-1068)) e some com o fecho da 443.
- **A origem aceita conexão de fora da Cloudflare** (medido em 21/09/2026, TSK-195).
  O IP do visitante vem do `CF-Connecting-IP` (`backend/config/real_ip.py`), e ele só é
  confiável quando a requisição passou pela Cloudflare. Mas a 443 da .164 responde a
  qualquer um (`ufw`: `443 ALLOW Anywhere`; nenhuma lista de ranges no nginx), então
  quem bater direto no IP da VPS com `Host: lobby.sejaap.com.br` escolhe o próprio IP
  — para o throttle e para o que vai ao Conecta ID. Com isso ele foge do próprio balde
  e também consegue encher o balde de outro IP público (o de um escritório, por
  exemplo). Endereço de dentro (loopback, rede privada) é recusado no header, então o
  balde do healthcheck fica fora do alcance. O fecho é de infra, igual ao da
  TSK-286 no ConectaAP: aceitar na 443 só os ranges da Cloudflare (`geo` sobre
  `$realip_remote_addr`, nunca `allow`/`deny` junto de `set_real_ip_from`).
- **Não tire a nuvem laranja do `lobby.sejaap.com.br` sem antes configurar `real_ip`
  no nginx do host** (TSK-195). Sem a Cloudflare na frente, o `CF-Connecting-IP` some
  e o `real_ip.py` não tem outro header confiável para usar: o `X-Real-IP` é o gateway
  do docker. Todo visitante passa a ter o IP do container do nginx, e isso vale para
  o throttle (um balde só para todo mundo) e para o login: o Conecta ID passa a ver um
  IP só, e o bloqueio por origem de lá vira bloqueio geral, com um consultor errando a
  senha trancando os outros.
- **A trava do valor por venda ainda não tem efeito — mas o motivo mudou.** O lado do
  servidor está pronto e no ar: `/api/venda/comprovante` assina os valores e
  `/api/venda/validar` recusa comprovante forjado, reusado ou adulterado. Só que
  **o fluxo do n8n ainda não chama `/api/venda/validar`**, então a assinatura é
  emitida e ignorada. O `LOBBY_N8N_TOKEN` já existe no `.env` do servidor e falta
  ser inserido no fluxo pelo responsável pelo n8n — passo a passo em
  `N8N-VALIDACAO.md`. Enquanto isso, o alerta *"O n8n parou de validar as vendas"*
  fica calado de propósito: ele só toca depois da primeira validação bem-sucedida,
  para não nascer disparado.
- **`functions/` foi removida** (era a implementação anterior em Cloudflare Pages
  Functions, com senha compartilhada e catálogo em KV; nunca foi ao ar). Vários
  comentários do `backend/apps/catalogo/` ainda a citam, de propósito, porque
  explicam de onde cada regra veio — leia com `git show 338e932 -- functions/`.
