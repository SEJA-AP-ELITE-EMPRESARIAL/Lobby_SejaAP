# Lobby SejaAP — Conecta AP

Lobby interno de produtos do consultor SejaAP. A partir de uma grade de
categorias, o consultor abre um fluxo de cadastro e contratação do cliente
(Produto → Empresa → Pagamento → Resumo) que reutiliza os **webhooks n8n**
reais da página de pré-contrato.

> Ativas hoje: **Elite** (6 planos), **APN** (fluxo próprio, valor negociado) e
> **Produtos** (Recrutamento e Seleção, com o Formulário DH; DH - Avaliação,
> Casais de Alta Performance e Eliteens, cada um com formulário próprio — ver
> abaixo).
> Treinamentos aparece como **"Em implementação"** (travada) até ser liberada — e
> liberar é desmarcar no `/django-admin/`, não deploy.

## Arquivos

| Arquivo | Descrição |
|---|---|
| **`index.html`** | **Página funcional** — o lobby do consultor. Autossuficiente (React 18 + Babel via CDN, tokens e logo embutidos). Não tem build. |
| **`backend/`** | API em Django: o catálogo, a publicação da tabela e a autorização de negociação. |
| **`deploy/`** | Dockerfiles do nginx e do túnel do banco, mais o vhost do host. |
| **`docker-compose.yml`** | A stack como ela roda na `prod.solucoes`. |
| ~~`functions/`~~ | **Removida.** Era a implementação anterior em Cloudflare Pages Functions, com senha compartilhada e catálogo em KV. Nunca foi ao ar. Ficava no repo como referência, mas a documentação passou a mandar editar a APN lá — então virou armadilha. Está no histórico: `git show 338e932 -- functions/`. |
| `Lobby de Produtos.dc.html` | Fonte de design (protótipo no framework DC). Apenas referência visual. |
| `_ds/` | Design system Conecta AP (tokens de cor/tipografia). Referência. |
| `glitchtip/` | Erros do navegador no GlitchTip (TSK-1142): o SDK, com versão fixa, e a limpeza do evento (`lobby.js`). Servidos pelo próprio Lobby, carregados antes do React. |
| `assets/logo-sejaap.svg` | Logo (também já embutido inline na página funcional). |
| `support.js` | Runtime do protótipo DC (só usado pelo `.dc.html`). |

## Login para usar, papel para negociar

Esta é a regra que atravessa o projeto inteiro (desde a TSK-1513, decisão do dono
de 14/11/2026; até então o lobby era anônimo):

> **Toda conta ativa do Conecta entra no Lobby e cota, cadastra e envia a venda.**
> Quem abre `lobby.sejaap.com.br` sem sessão vê a tela de login (e-mail e senha
> do Conecta, com "esqueci minha senha") antes de qualquer coisa. Entrar não dá
> permissão nenhuma: o primeiro login cria a conta local **sem papel** — salvo o
> papel que o acesso cadastrado no Conecta já trouxer (`config_do_app.papel`,
> semeado uma vez, como antes; ver *Dar acesso a alguém*).

O que exige **papel** é **negociar** — alterar valor de produto ou cronograma de
parcelas — e **publicar a tabela de preços**. São coisas diferentes, com pessoas
diferentes e mecanismos diferentes:

|   | O que é | Quem pode | Onde | Como a credencial funciona |
|---|---|---|---|---|
| **Valor de tabela** | O preço padrão que todo consultor vê. | **Diretoria** | Admin Lobby do Conecta | Login do Conecta; o Lobby atende pela asserção (ver *Administração pelo Conecta*). |
| **Valor negociado** | O desconto de UMA venda. Não altera a tabela. | **Gerente** ou diretoria | No próprio lobby | Autorização pontual, **válida só para aquela venda**. |

### Por que a autorização de negociação não é a sessão

O gerente digita a credencial **no aparelho do consultor**, no meio de um
atendimento. Valer pela sessão significaria que a primeira autorização do dia
libera todas as vendas seguintes naquele tablet, sem ninguém perceber.

Por isso ela vive só na memória da página e morre ao: enviar o cadastro, trocar
de produto, voltar ao lobby, ou clicar em "Encerrar autorização". Recarregar a
página também encerra — a autorização nunca vai ao `sessionStorage` (a sessão de
quem vende vai; ver *A sessão do Lobby*, abaixo).

**Gerente ou diretoria logado** autoriza com a própria sessão, mas por uma ação
explícita: o modal oferece "Autorizar com a minha conta", e a autorização segue
presa àquela venda. Estar logado como gerente não destrava nada sozinho. Quem não
autoriza continua chamando o gerente, que digita a senha no modal (o pedido vai
com `"para": "negociacao"`, e conta sem papel recebe o 403 de sempre).

### A sessão do Lobby (TSK-1513)

- **Onde fica:** `sessionStorage` da aba, com `{token, exp, nome, email, papel,
  podeAutorizarNegociacao}`. Fechar a aba encerra; o tablet do balcão não
  amanhece no nome de quem vendeu ontem. Dura o `LOBBY_JWT_MINUTOS` (480).
- **Ao abrir:** conferida pelo `exp` e por `GET /api/sessao/atual` (que também
  traz o papel de hoje). Vencida ou derrubada, volta à tela de login com o motivo
  ("Sua sessão expirou", ou a frase do servidor).
- **Toda chamada à API** leva o `Authorization` (`apiFetch` no `index.html`). O
  401 derruba a sessão e volta ao login; rede e 5xx não: o lobby segue com o
  catálogo embutido e a venda sem comprovante, como sempre. Antes de CNPJ, CEP e
  Pix (webhooks do n8n chamados direto pelo navegador), o lobby confere a sessão
  em `/api/sessao/atual`, e só o 401 barra. O token nunca vai aos webhooks.
- **Sair** limpa a sessão, a autorização e a venda. Sair (ou cair) com uma venda
  a caminho descarta o que estava pendente: o comprovante que volta depois não
  vai ao n8n, e o login do gerente que responde depois de o modal fechar não
  destrava nada. Se a sessão caiu e a **mesma** pessoa entra de novo, a venda
  volta como estava; se entra **outra**, o atendimento recomeça do zero.
- **A venda cujo POST ao n8n já partiu** é a exceção: ela existe. Se a sessão
  cai nesse meio-tempo, a tela fica em "Enviando…" e a resposta do n8n volta para
  quem entrar de novo (a mesma pessoa vê o protocolo, em vez de reenviar a venda
  com outro). O Sair, nesse momento, avisa que a venda já saiu.
- **Rotas abertas** (sem sessão): só `POST /api/sessao`, `senha/esqueci` e
  `senha/definir` — e as que têm credencial própria: `/api/venda/validar` (o
  segredo do n8n), `/api/integracao/*` (a asserção do Conecta), `/metrics` (o
  token do Prometheus) e `/saude` (o healthcheck, sem caminho público). O resto
  responde 401 sem sessão; o teste `SuperficieAbertaTest` varre a tabela de rotas.
- **Sair não revoga o token no servidor** (JWT, sem lista de revogação, como já
  era o `/admin`): ele some do aparelho, e no servidor vale até o `exp` ou até o
  Conecta desativar a pessoa.

### Quem está com a tela aberta: o sinal de presença (TSK-1520)

O painel **"Uso em tempo real"** do Conecta (só SuperAdmin) mostra quem está
online agora em cada sistema, e em qual tela. Regras do dono (16/11/2026):
**online** = sinal nos últimos 2 min; **parado** = sem clique nem digitação há
mais de 3 min. Cada sistema manda o seu sinal; o Conecta guarda só o estado de
agora, e o Lobby **não guarda nada** (sem model, sem migration, sem cache
próprio; o teste prova que o caminho não faz INSERT, UPDATE nem DELETE).

```text
index.html ──POST /api/presenca (sessão)──► Lobby ──enviar_presenca (AppKey)──► Conecta
  1 por minuto, na troca de tela          204 sempre que       cliente 1.6.0
  e na volta à aba                        o corpo vale
```

- **Quando sai** (`criaSinalDePresenca`, no `index.html`): só com a pessoa logada
  e o lobby aberto. Um por minuto, também com a aba em segundo plano; um na troca
  de tela, depois de 500 ms (a troca que leva a outra logo atrás manda um só, o
  da tela onde a pessoa ficou), e o minuto recomeça dali; um na volta à aba, se o
  último saiu há 30 s ou mais. Nada na tela de login, no "Abrindo o lobby…", nas
  telas de senha nem no `/django-admin/`. Com a aba escondida o sinal é marcado
  a cada 55 s: escondida há mais de 5 min, o Chrome só confere os timers uma vez
  por minuto, e o marcado para 60 s perderia a conferência seguinte por
  milissegundos e sairia a cada 2 min (a pessoa piscaria offline no painel).
- **A última interação** é o último clique, tecla, gesto de rolagem (roda ou
  dedo) ou Voltar/Avançar do navegador, em `new Date(ts).toISOString()`. O evento
  `scroll` não conta: a página rola sozinha na troca de etapa. Antes do primeiro,
  vale a abertura da página.
- **Várias abas, ou o tablet e o notebook:** cada aba manda a sua tela e a sua
  última interação, e quem junta é o Conecta (`apps/presenca/regras.py`, no
  ConectaAP): uma linha por pessoa no sistema, a última interação só avança, e a
  tela é a do sinal com a interação mais nova. A aba esquecida aberta mantém a
  pessoa online, mas não tira a tela da que está em uso nem a faz parecer parada
  (o e2e prova com duas abas, com o Conecta falso seguindo a mesma regra).
- **O texto de cada tela** (`telaDaPresenca`): o módulo é a categoria da venda,
  a tela é a etapa do stepper, com o produto quando já há um. Só rótulos do
  catálogo e das etapas — nada do cliente. Cortado em 60 e 120 caracteres, como o
  Conecta grava.

  | Onde a pessoa está | Módulo · tela |
  |---|---|
  | Grade de categorias | `Lobby · Categorias` |
  | Elite, etapa *Empresa*, sem plano escolhido | `Elite · Empresa` |
  | Elite, etapa *Pagamento*, plano ELITE PRO | `Elite · Pagamento · ELITE PRO` |
  | APN (Cliente, Pagamento, Resumo) | `APN · Cliente` … |
  | Produtos, escolhendo | `Produtos · Produto` |
  | Produtos, Recrutamento e Seleção, *Quadro comercial* | `Produtos · Quadro comercial · Recrutamento e Seleção` |
  | Produtos, DH - Avaliação, *Itens* | `Produtos · Itens · DH - Avaliação` |
  | Produtos, Casais de Alta Performance, *Casal* | `Produtos · Casal · Casais de Alta Performance` |
  | Produtos, Eliteens, *Turma* | `Produtos · Turma · Eliteens` |
  | Modal do gerente aberto | `Elite · Autorização de negociação · ELITE PRO` |
  | Tela de sucesso | `APN · Venda enviada` |

  Categoria nova, etapa nova ou produto novo aparecem sozinhos: o texto sai do
  catálogo e das listas `STEPS_*`.
- **O erro nunca aparece:** o sinal não passa pelo `apiFetch`, então o 401 dele
  não derruba a sessão nem leva ao login (quem cuida da sessão são as chamadas da
  própria tela). Sem aviso, sem nova tentativa (o próximo minuto manda outro),
  corte em 10 s. Depois de um 401, o mesmo token não manda mais.
- **Só a tela conta:** a rota aceita só a sessão do lobby (`JWTRevalidado`,
  declarado nela). A asserção do Conecta leva 403 `ROTA_NAO_LIBERADA`; o segredo
  do n8n, o token do Prometheus e a sessão do `/django-admin/`, 401; o cabeçalho
  `X-Lobby-Autorizacao` nem é lido — e nenhum chega ao `enviar_presenca`.
- **A rota:** `POST /api/presenca` com `{modulo, tela, ultima_interacao}`
  (`apps/contas/presenca.py`). 204 sempre que o corpo vale, inclusive com o
  Conecta fora, em manutenção ou recusando (o cliente nunca levanta, tem teto de
  2 s e pausa o processo por 60 s depois de uma falha); 400 para o corpo que não
  é sinal; 401 sem sessão. Teto por pessoa: `LOBBY_RATE_PRESENCA` (20/min).
- **O freio do Conecta lento:** o repasse é dentro da requisição, e o backend
  tem 3 workers síncronos. Com o Conecta lento mas respondendo não há falha, e o
  cliente não pausaria: cada sinal prenderia um worker, e o catálogo e o
  comprovante entrariam na fila. Por isso o repasse que leva mais de 1 s faz o
  processo ficar 60 s sem repassar (`LENTO_DEMAIS`, em `presenca.py`), com uma
  linha no log; a tela recebe 204 do mesmo jeito.
- **Deploy:** nenhuma variável nova obrigatória. O cliente 1.6.0 manda com a
  `IDENTIDADE_APP_KEY` de sempre, e o Conecta reconhece o sistema pela chave
  (`lobby`). O `LOBBY_RATE_PRESENCA` é opcional (sem ele, 20/min).
- **Ponta a ponta:** `tests/e2e/rodar-presenca.sh` sobe um Conecta falso, o
  backend com SQLite descartável e o papel do nginx, cada um numa porta conferida
  livre antes, e roda o Playwright contra a tela real (na primeira vez: `npm ci`
  em `tests/e2e/` e `npx playwright install chromium`; `PYTHON=` aponta outro
  interpretador). Ele é o `tests/e2e/rodar-e2e.sh presenca.spec.mjs`: o
  `rodar-e2e.sh` sozinho roda todos os specs (desde a TSK-1622 há também o do
  Casais de Alta Performance, e desde a TSK-1840 o do Eliteens, que desde a TSK-1850 sobe também um Eliteens falso, na
  `PORTA_ELITEENS`). Os prints de cada rodada vão para `tests/e2e/prints-da-rodada/`
  (fora do git); os de referência, versionados, estão em `tests/e2e/prints/`
  (`E2E_PRINTS=tests/e2e/prints` os renova). Fora do CI: precisa da CDN do
  React, como a página em produção.

### Quem confere a senha

O **[Conecta ID](https://github.com/SEJA-AP-ELITE-EMPRESARIAL/conecta-id)**, o
serviço de identidade da empresa — o mesmo login do kanban, do CRM e do
financeiro. Nenhuma senha mora neste repositório nem chega ao navegador.

Os papéis (`gerente` / `diretoria`) são **deste app**, não do Conecta ID: lá o
acesso é binário, e quem guarda permissão de negócio é cada sistema.

#### Dar acesso a alguém — dois passos, nesta ordem

**1.** A pessoa precisa entrar no Lobby pelo **login central**. Desde a TSK-1512
(Conecta) o app `lobby` está marcado lá como **"aberto a toda conta ativa"**: todo
`Usuario` ativo do Conecta entra, sem acesso cadastrado um a um. Quem cria login
é o Conecta, e nenhum app faz isso (decisão do dono de 23/10/2026; o cliente 1.5
nem tem mais esses métodos). O primeiro login cria a conta local, sem papel —
sem ele o comando abaixo não encontra ninguém.

**2.** Dê o papel, aqui:

```bash
docker exec lobby-backend python manage.py promover_no_lobby \
    fulano@sejaap.com.br --papel diretoria     # ou --papel gerente
```

O comando imprime a transição (`sem papel → diretoria`), é seguro rodar de novo e
serve como consulta. Para tirar o papel: `--papel ""`.

| Papel | Autoriza negociação | Publica a tabela | Entra no `/django-admin/` |
|---|---|---|---|
| *(vazio)* | não | não | não |
| `gerente` | sim | não | não |
| `diretoria` | sim | sim | sim |

Ninguém nasce com papel — herdar permissão por padrão é o tipo de default que vira
incidente.

> ⚠️ **`AUTH_CENTRAL_ATIVO=false` não é rollback, é tranca.** Não há senha local
> neste app; desligar tira todo mundo, inclusive a diretoria.

#### Desativou no login central, caiu aqui; manutenção não derruba ninguém

Cliente 1.5 (`backend/identidade_client.py`, cópia do Conecta — não se edita
aqui), desde a TSK-1238; hoje na 1.6.0 (TSK-1520), que só acrescentou o sinal de
presença, com o sha256 conferido no `ClienteCopiadoTest`:

- **Desativar a pessoa** (ou revogar o acesso dela ao Lobby) no login central
  derruba a sessão e a autorização já emitidas em até 5 minutos: o token é
  conferido de novo a cada requisição (`apps/contas/autenticacao.py`,
  `JWTRevalidado`), com a resposta guardada por 5 minutos por pessoa. No lobby, a
  próxima ação volta à tela de login com a frase do servidor ("Sessão
  encerrada."); a venda negociada com a autorização de quem caiu volta a pedir
  autorização. O mesmo vale para a sessão do `/django-admin/`.
- **Login central fora do ar ou em manutenção nunca derruba** quem já está
  logado ou autorizado.
- **Em manutenção**, o login, o esqueci e o definir senha respondem `503
  {erro: "manutencao", mensagem, previsao}`, e as telas (a de login do lobby
  inclusive) mostram "Temporariamente indisponível / Em manutenção", com o texto
  do aviso e a previsão de volta. Quem já está logado segue vendendo; quem não
  está espera o login voltar.

#### Rotacionar a chave de aplicação

O Conecta ID admite **2 chaves ativas** por app, o que permite rotacionar sem
janela: emita a nova (`cadastrar_aplicacao lobby --emitir-chave`), atualize
`IDENTIDADE_APP_KEY` em `/opt/conecta/env/lobby.env`, recrie o backend, confirme
que o login funciona e **só então** revogue a antiga. Detalhe em
[`deploy/RUNBOOK.md`](deploy/RUNBOOK.md).

> **Não edite mais preços no `index.html`.** O array `CATS` lá continua existindo,
> mas é só uma **rede de segurança**: se a API falhar depois do login (rede, 5xx),
> o lobby abre com aqueles valores em vez de quebrar no meio de um evento. A fonte
> de verdade é o banco. (Limitação aceita na TSK-1513: com isso a tabela segue
> legível no código-fonte da página, mesmo sem login.)

### Como o catálogo chega na página

```text
index.html  --GET /api/catalogo-->  Postgres `lobby` (db-sejaap, via túnel SSH)
 (com a sessão)                                ^
                                               |  POST /api/integracao/... (asserção)
                                        Admin Lobby do Conecta
```

Cada publicação grava uma linha em `PublicacaoCatalogo` com o catálogo inteiro, o
resumo do que mudou e **quem publicou** — algo que a implementação anterior, em KV,
nunca teve. Essa trilha é lida na aba **Histórico** do Admin Lobby (`GET
/api/publicacoes`, só diretoria), ao lado da linha do tempo de valores. São
perguntas diferentes, e por isso as duas tabelas: a linha do tempo responde
*"quanto custava em março"*, a lista de publicações responde *"quem mexeu na
tabela"* — inclusive quando a publicação não mudou valor nenhum, caso em que não
existe vigência para registrar.

### Departamentos: vêm do Omie, de hora em hora

O Elite e a APN pedem o **departamento** da venda no fim da etapa de dados do
cliente. A lista é do Omie e muda sem deploy, por isso não mora no `index.html`:

```text
Omie ──ListarDepartamentos──► lobby-departamentos (laço, a cada 1 h) ──► Postgres `lobby`
                                                                              │
index.html ◄──── GET /api/departamentos (com a sessão, só os ativos) ─────────┘
```

- **O navegador nunca fala com o Omie.** A chave de lá (`OMIE_APP_KEY` /
  `OMIE_APP_SECRET`) é do ERP inteiro e vive só no `.env` do servidor.
- **O Omie nunca está no caminho da venda.** Se ele cair, a lista fica congelada
  na última sincronização boa — não some. Listagem vazia conta como falha, não
  como "todos foram removidos".
- **Página aberta há horas.** O front reconsulta a cada 5 minutos, ao voltar para
  a aba e logo antes de enviar, e troca a lista no lugar. Não pede para recarregar:
  isso apagaria a venda em andamento, que só existe no estado do React. Se o
  departamento escolhido saiu do Omie, a seleção é limpa e aparece um aviso na
  etapa do cliente; se sair no instante do envio, o envio para e volta para lá.
- **Sem lista nenhuma** (backend fora, ou antes da 1ª sincronização), a venda
  segue sem departamento, com aviso na tela — pelo mesmo motivo do catálogo
  embutido: consultor em campo não perde venda por infra.
- Departamento que sai do Omie vira **inativo** no banco, nunca é apagado: o
  código pode estar em vendas já enviadas. O `/django-admin/` mostra a lista,
  somente leitura.
- **Departamento fixo** (desde 17/09/2026, TSK-585). Na aba **Departamentos** do
  `/admin`, a diretoria escolhe entre a lista completa e um departamento fixo. Com
  fixo, o `GET /api/departamentos` devolve `modo: "fixo"` e um item só, e o lobby
  mostra o campo preenchido e travado. Quem filtra é o backend, então um lobby com
  o HTML antigo ainda aberto vê uma lista de um item e continua vendendo certo.
  Cada gravação é uma linha nova em `ConfiguracaoDepartamento`, com autor, e sem
  linha nenhuma vale a lista. Se o fixo for inativado no Omie, o consultor volta a
  ver a lista (a aba avisa), e o fixo volta a valer sozinho quando o Omie o reativa.
- **Por categoria** (desde 15/10/2026, TSK-1059). Elite, APN e Produtos têm cada
  uma a sua escolha (lista ou fixo), e a regra do fixo inativo vale para cada uma.
  O `GET /api/departamentos` manda `categorias: {slug: {modo, departamentos}}`, e
  o lobby usa a da categoria da venda. O `/admin` de hoje continua salvando uma
  escolha só, que vale para todas; quem configura por categoria é o Admin Lobby do
  Conecta.
- Para trazer uma mudança do Omie na hora, sem esperar a rodada:
  `docker exec lobby-backend python manage.py sincronizar_departamentos`.

### Categoria financeira: só na APN, ao lado do departamento

Desde a TSK-877 (01/10/2026) a APN pede também a **categoria** da venda, num
cartão ao lado do departamento e no mesmo estilo. No código ela se chama
**categoria financeira** (`apps/categorias_financeiras`, `categoria_financeira`
no payload), porque "categoria" já é o card do catálogo — a própria APN é uma.

```text
Omie ──ListarCategorias──► lobby-categorias (laço, a cada 1 h) ──► Postgres `lobby`
                                                                       │
index.html ◄── GET /api/categorias-financeiras (sessão, só as ativas) ───┘
```

O desenho é o do departamento, item por item: o navegador nunca fala com a
fonte, nada é apagado, listagem vazia é falha, a tela aberta reconsulta sozinha,
e a aba **Categorias** do `/admin` escolhe entre a lista completa e uma categoria
fixa (`ConfiguracaoCategoriaFinanceira`, uma linha por gravação). O que muda:

- **Só a APN.** O Elite não pede categoria.
- **Sem nenhuma sincronização, o campo não existe.** Enquanto a rota responder
  `sincronizado_em: null`, o lobby não mostra o cartão e a venda segue como
  antes (é o que vale também se a chave do Omie faltar).
- **Só o grupo APN do plano de contas** (TSK-879, 14/10/2026). O
  `ListarCategorias` do Omie devolve o plano inteiro, receitas e despesas. Entram
  só as categorias sob `CATEGORIAS_FINANCEIRAS_PREFIXOS` (padrão `1.10`, o grupo
  "APN", com uma categoria por turma: "APN 107 FLORIANÓPOLIS"…), sem a
  totalizadora. Turma nova criada no Omie debaixo do grupo aparece sozinha. A
  rota é de todo consultor logado, então o resto do plano de contas não vai para
  o navegador.
  Mesma chave dos departamentos (`OMIE_APP_KEY`/`OMIE_APP_SECRET`).
- Para sincronizar na hora:
  `docker exec lobby-backend python manage.py sincronizar_categorias_financeiras`.

### DH - Avaliação: valores de Relatório e Devolutiva

Desde a TSK-1056 (14/10/2026) o antigo **Avaliações** (slug `avaliacoes`, que
vendia pelo fluxo de tabela a R$ 1.500 à vista, sigla AVL) é o **DH - Avaliação**:
sigla **LBA**, `fluxo='dh_avaliacao'` e formulário próprio — Produto → Contratante
(PJ ou PF) → Itens → Pagamento → Resumo. A troca de nome, sigla e fluxo é a
migration `catalogo/0012`; vendas antigas com protocolo AVL não mudam.

O consultor vende **itens**: quantos Relatórios e quantas Devolutivas, e o valor
unitário de cada um, que ele digita. A diretoria decide, na aba **DH - Avaliação**
do `/admin`, com que valor cada modalidade abre e se ele fica **fixo**:

```text
admin.html ──PUT /api/dh-avaliacao/valores/configuracao (diretoria)──► ConfiguracaoValores
                                                                          │ (uma linha por gravação)
index.html ◄── GET /api/dh-avaliacao/valores (com a sessão) ──────────────┘
```

- É o desenho do departamento fixo: cada gravação é uma linha nova, com autor e
  data, e vale a mais recente. Sem linha nenhuma valem os iniciais do pedido —
  **Relatório R$ 150 e Devolutiva R$ 450, livres**.
- **Quem aplica a trava é o backend.** A rota pública devolve `fixo: true` e o
  lobby mostra o campo travado; e o comprovante (`/api/venda/comprovante`)
  **recusa** valor diferente do fixo, mesmo com autorização de gerente — o
  formulário não tem negociação.
- A tela aberta reconsulta os valores como reconsulta os departamentos (a cada
  5 minutos, ao voltar para a aba e antes de enviar). Se a diretoria fixar o
  valor de uma modalidade vendida com a venda aberta, o campo trava no valor
  novo e aparece um aviso na etapa Itens; no envio, a venda volta para lá.
- Backend fora do ar: os campos abrem com os valores iniciais, livres, e a venda
  segue — pelo motivo do `CATS` embutido.

### Casais de Alta Performance: dois valores, e o Conecta decide na PJ

Desde a TSK-1622 (25/11/2026) a categoria Produtos vende o **Casais de Alta
Performance**: sigla **CAP**, `fluxo='casais'`, criado pela migration
`catalogo/0018`, sem preço de tabela. Formulário próprio, no molde do DH -
Avaliação — Produto → Contratante (PJ ou PF: nome, CNPJ ou CPF, e-mail, telefone
e endereço completo) → Casal (nome e CPF dos dois participantes, que não podem
ser o mesmo) → Pagamento (Pix e boleto à vista, cartão em até 12×, data) →
Resumo. O "Continuar" com algo faltando não avança: a etapa lista o que falta.

**O valor é um de dois fixos**, decisão do dono no mesmo dia, e é ele que vale
no contrato: **R$ 39.997,00** (preço cheio) ou **R$ 35.000,00** (Elite
Empresarial). Não estão no catálogo nem no Admin Lobby: moram em
`apps/casais/servicos.py` e no `index.html` (`CASAIS_VALOR_*`). Quem escolhe:

| Contratante | Quem decide | Sem resposta |
|---|---|---|
| **PJ** | o **Conecta**: o CNPJ é cliente ativo (status 1 ou 7)? Ativo → Elite; não → cheio. A tela mostra o valor travado, sem controle para trocar. | Conecta fora, lento, 429, 503 ou falha de rede: o **consultor**, na mesma caixa da PF, com o aviso de que o Conecta não pôde conferir e um "Conferir de novo" (TSK-1640, decisão do dono de 26/11/2026). O servidor pergunta de novo no comprovante e na validação do n8n: se o Conecta responder, vale o que ele disser. |
| **PF** | o **consultor**: a caixa "paga o valor do Elite Empresarial" | — (o Conecta não é perguntado) |

A caixa da PJ só aparece quando o **backend** diz que foi o Conecta que não
respondeu (`consultor_decide` no `/api/casais/elite`): 5xx, rede ou lento
(`indisponivel`), 429 (`limite`) ou manutenção. Não a abrem, e fica o cheio
como antes: a integração errada (chave recusada, o 404 da rota ausente, uma
resposta fora do contrato, redirecionamento), que liberaria o Elite para toda PJ
até alguém ler o log; um defeito do próprio Lobby; o Lobby fora do ar (a tela
não sabe se o Conecta respondeu); o teto da rota; e o teto de perguntas do
próprio consultor (`LOBBY_CASAIS_CONSULTAS_POR_HORA`: o Conecta nem foi
perguntado, e esgotar o teto não pode virar o jeito de vender o Elite sem ele).
A marca é do CNPJ: trocar o CNPJ, a caixa sumir (o Conecta responder num
"Conferir de novo" ou na pergunta que a tela refaz ao Finalizar, ou o backend
deixar de abri-la) a desfaz, e o valor passa a ser o que vale, com o aviso.

```text
index.html ──POST /api/casais/elite {cnpj} (sessão)──► Lobby ──POST /api/v1/clientes/ativo (AppKey lobby)──► Conecta
  uma vez por CNPJ por venda                          resposta guardada 10 min por CNPJ         (TSK-1621)
index.html ──POST /api/venda/comprovante──► Lobby: pergunta de novo (a guardada, ou o Conecta) e só assina
                                                    o que ele mesmo concluiu
n8n ──POST /api/venda/validar──► Lobby: valor fora dos dois → recusa; o Elite de uma PJ → reconsulta
```

- **O navegador nunca fala com o Conecta.** A pergunta é do servidor
  (`apps/casais/conecta.py`), com o `IDENTIDADE_URL` e a `IDENTIDADE_APP_KEY` do
  login e da presença, `User-Agent` próprio, o CNPJ no corpo e sem seguir
  redirecionamento. O `identidade_client.py` não muda (é cópia byte a byte).
- **O que a tela mostra não vale sozinho.** O comprovante assina, junto do valor,
  o bloco `casais` (tipo de pessoa, o CNPJ sem máscara na PJ — na PF o CPF não é
  guardado, porque não decide o valor —, `tabela` e `elite_conferido_no_conecta`),
  e o servidor só assina se a tela disser o mesmo que ele concluiu: Elite com o CNPJ ativo; cheio com o CNPJ não ativo; com o
  Conecta sem resposta também para o servidor, o que o consultor marcou, sem
  conferência (o navegador dizer que o Conecta estava fora não basta: é a
  pergunta do servidor que tem de ficar sem resposta). Discordou, 422 com a
  frase, e a tela pergunta de novo e mostra o valor que vale. Na validação do
  n8n, o Elite de uma PJ é reconsultado (o marcado à mão também): o Conecta
  dizendo que não é ativa, `elite_nao_confirmado`. Atenção: dentro da pausa
  depois de uma falha (60 s, ou o `Retry-After`, até 1 h) a reconsulta não vai
  até o Conecta, e o marcado à mão passa sem ninguém ter conferido o CNPJ —
  quase sempre é o caso, porque a validação chega segundos depois do envio. O
  controle de verdade dessa venda é o aviso no n8n (`deploy/N8N-VALIDACAO.md`). O CNPJ no hash, e o n8n
  conferindo o contratante do topo contra o bloco que o `/api/venda/validar`
  devolve, é o que impede o comprovante do Elite de um cliente (ou o de uma PF)
  servir para outra empresa.
- **O balde do Conecta é um só** (30 por minuto, 120 por hora, para o Lobby
  inteiro). Por isso: a resposta (sim ou não) fica guardada por CNPJ por 10
  minutos (a chave é um HMAC do CNPJ com a `SECRET_KEY`, e não o CNPJ); um CNPJ
  é perguntado por uma requisição de cada vez (as outras esperam a resposta
  dela); uma falha pausa as perguntas de todos (o `Retry-After` do 429, ou
  60 s), sem laço; e cada pessoa tem um teto de
  perguntas que vão de fato até lá, somando a tela e o comprovante
  (`LOBBY_CASAIS_CONSULTAS_POR_HORA`, 20 por hora cheia). A rota tem ainda o teto
  por pessoa de sempre (`LOBBY_RATE_CASAIS_ELITE`, 60/h). Sem Redis, cada
  processo tem o seu, como os outros tetos.
- **O número do contrato** é o protocolo da venda (`CAP-AAMMDDPRRRRR`, de
  `buildProtocol`). Nasce ao chegar ao Resumo, para aparecer lá, e é o mesmo do
  POST ao n8n e da tela de sucesso.
- **O webhook** é `onboarding-cliente-casais` (o payload está em *Integrações*,
  abaixo). Em 25/11/2026 o fluxo do n8n ainda não estava ativo: ver o RUNBOOK,
  *Casais de Alta Performance*, antes de publicar.

### Eliteens: o responsável contrata, o jovem participa (TSK-1840)

Desde a TSK-1840 (09/12/2026) a categoria Produtos vende o **Eliteens**: sigla
**ELT** (nova: sigla emitida em protocolo fica queimada), `fluxo='eliteens'`,
criado pela migration `catalogo/0019` (com a `vendas/0005`, que só põe o fluxo
na lista do comprovante), sem preço de tabela. Formulário próprio, no molde do
Casais — Produto → Contratante → Participante → Turma → Pagamento → Resumo. O
"Continuar" com algo faltando não avança: a etapa lista o que falta.

- **Contratante:** empresa ou pessoa física (desde a TSK-1848), no seletor do
  Casais e com o mesmo padrão: abre em **Empresa**.
  - *Pessoa física* — o responsável pelo jovem: nome, nacionalidade (abre
    "brasileira"), estado civil (a lista da tela: `ESTADOS_CIVIS`), profissão,
    RG, CPF, e-mail, telefone e endereço completo, com a busca do CEP. O
    telefone aparece como "Telefone (WhatsApp)": é o WhatsApp do responsável no
    pré-cadastro do Eliteens. Um fixo não trava a venda (a regra da PF não
    mudou), mas a tela avisa que ele não parece celular.
  - *Empresa* — CNPJ com o **Validar CNPJ** (a mesma consulta do n8n do Elite e
    do Casais, que preenche a razão social e o endereço), razão social, e-mail,
    telefone e endereço. Nacionalidade, estado civil, profissão e RG não
    aparecem. **Não há conferência do Elite no Conecta** (a do Casais): o
    Eliteens não pergunta nada ao Conecta. CNPJ, razão social e endereço são os
    campos do Elite, do DH e do Casais. A consulta do CNPJ que chega depois de
    o consultor trocar para pessoa física fica de fora: não passa por cima do
    endereço digitado para a PF. E o CNPJ tem de passar pela consulta para a
    etapa avançar: trocar os dígitos depois de validar pede a consulta de novo
    (senão a razão social e o endereço seriam os da empresa anterior); a
    consulta que falha deixa seguir com o que o consultor digitar.
  - Trocar o tipo não apaga nada: o e-mail, o telefone e o endereço valem para
    os dois e ficam. Se já havia algum deles, a tela avisa para conferir se
    valem para o tipo novo.
- **Participante** (desde a TSK-1866, 11/12/2026): **só o nome completo** do
  jovem (obrigatório, "Como deve aparecer no contrato e no Eliteens."; até 120
  letras, o teto do Eliteens, e o do contratante ou a razão social até 200: o
  backend recusaria o pré-cadastro depois do n8n, com o link já no contrato), o aviso
  "O resto a família preenche." e a autorização de uso de imagem no Instagram,
  que abre desmarcada ("não"). Igual na PF e na PJ. O resto (nascimento,
  contato, documentos, endereço e o **responsável pelo jovem**) a família
  preenche na **ficha do participante**, no Eliteens, pelo link que vai ao
  contratante junto com o contrato (abaixo); a coordenação do Eliteens confere
  tudo antes da matrícula. Saíram da tela o CPF, o RG, a nacionalidade, a data de
  nascimento, o e-mail, o telefone, o endereço e o "Mesmo endereço do
  contratante" do jovem, e o responsável que a empresa contratando pedia (o da
  TSK-1848). O Resumo mostra o nome, "Demais dados: Pela ficha do Eliteens…" e o
  "Uso de imagem"; a tela de sucesso ganha a linha "O link da ficha do
  participante vai ao contratante junto com o contrato." (menos na venda que o
  n8n bloqueou).
- **Turma** (TSK-1848): o **código é automático e travado**, `ELT-AAAA-MM`, com
  o ano e o mês da **data da venda** no fuso de Brasília (venda em 10/12/2026 →
  `ELT-2026-12`; `codigoDaTurmaEliteens`). A tela o mostra só para leitura; o
  consultor digita a data de início e escolhe a **origem** do aluno (*Elite
  Pro* ou *Externo*: o Evo e o Gestão têm a vaga inclusa e não passam pela
  venda) e a **modalidade** (*completa*, *online* ou *presencial*), as três
  obrigatórias e no Resumo. Origem e modalidade **não vão ao n8n**: são do
  pré-cadastro do aluno no Eliteens (abaixo). O Resumo guarda a turma que
  mostrou ao abrir, junto com o número do contrato: se o mês virar com ele
  aberto, o *Finalizar* para e mostra a turma nova, como já fazia com o número
  quando o dia vira. O número do contrato (o `AAMMDD`) segue a data do aparelho,
  como em todo o Lobby; a turma, a de Brasília — num aparelho em outro fuso, os
  dois podem discordar perto da meia-noite do último dia do mês.
- **Pagamento:** o valor total é **livre** — o consultor digita, sem tabela, sem
  gerente e sem autorização (nem no catálogo, nem no Admin Lobby). Pix à vista,
  boleto à vista, boleto parcelado (2 a 12×) ou cartão (1 a 12×; o 1× é à
  vista). Parcelado pede o dia de vencimento (1 a 28) e o primeiro vencimento; à
  vista, só a data. A parcela é o total ÷ parcelas, no centavo, com o
  arredondamento do resto do Lobby (`round2`).
- **O número do contrato** é o protocolo (`ELT-AAMMDDPRRRRR`, de
  `buildProtocol`): nasce no Resumo e é o mesmo do POST e da tela de sucesso.
- **O que o servidor assina** é o dinheiro: o total e o pagamento (modalidade,
  forma, parcelas e valor da parcela, no bloco `eliteens`). Pessoas, turma e
  datas não entram no comprovante. O `/api/venda/comprovante` recusa o total
  zero ou negativo, a fração de centavo, parcelas fora de 1 a 12, o Pix
  parcelado, o à vista com mais de uma parcela, o parcelado com menos de duas e
  a parcela que não é o total ÷ parcelas (tolerância de R$ 0,01). O Conecta não é
  perguntado. O `/api/venda/validar` refaz essas contas (`valores_invalidos`) e,
  na venda que passa, devolve o bloco assinado (ver *Integrações*).
  O contratante (PF ou PJ) também não entra: o comprovante aceita a empresa sem
  mudança no backend.
- **O webhook** é o `onboarding-cliente-eliteens` do n8n
  (`ELITEENS_SEND_WEBHOOK_URL`, ligado na TSK-1850, 10/12/2026; ver
  *Integrações*). A tela de sucesso diz **"Venda enviada!"**.
- **O link da ficha do participante** (TSK-1866): no *Finalizar*, depois do
  comprovante e **antes** do POST ao n8n, a tela pede ao backend do Lobby a
  reserva do link (`POST /api/venda/eliteens/ficha`, `reservaFichaEliteens`, o
  `antesDoPost` do `enviaVenda`). O backend devolve o `ficha_url`
  (`{ELITEENS_URL}/ficha/<token>`) e a `ficha_expira_em` (30 dias da venda), que
  vão no `participante` do JSON do n8n: o contrato leva o link à família. O
  mesmo número de contrato devolve sempre o mesmo link (o *Finalizar* repetido
  depois de o n8n falhar não troca o link). **Sem o link, a venda não vai ao
  n8n**: a tela mostra o erro ("… A venda não foi enviada …") e o *Finalizar*
  pode ser repetido. O link é do Eliteens, mas o navegador nunca fala com ele.
  Ver *Integrações*, "Pré-cadastro no Eliteens".
- **O pré-cadastro do aluno no Eliteens** (TSK-1848, enviado desde a TSK-1850,
  no contrato da TSK-1865 desde a TSK-1866): `preCadastroDoEliteens(d,
  protocolo)` no `index.html` devolve o `nome` do jovem (só ele),
  `contratante: {tipo, nome, endereco}` (o endereço numa linha,
  `enderecoEmLinhaEliteens`; na PF, também `telefone` e `email`), `empresa:
  {cnpj, nome}` (na PJ; `null` na PF), `origem` (`pro` ou `externo`),
  `modalidade` (`completa`, `online` ou `presencial`), `inicio` (a data de
  início), `turma` (o código) e `numero_venda` (o protocolo). Telefone e CNPJ só
  com dígitos. O token da ficha **não** vai daqui: o backend o tem desde a
  reserva. **Depois do sucesso da venda no n8n**, a tela o manda ao backend do
  Lobby com o comprovante da venda, e o backend o manda ao Eliteens — o
  navegador nunca fala com o Eliteens. Falha aqui nunca desfaz, trava nem
  reenvia a venda: a tela de sucesso só ganha uma linha discreta. Ver
  *Integrações*, "Pré-cadastro no Eliteens".
- **Testes:** `tests/front/eliteens.test.mjs` (o payload chave a chave, PF e PJ,
  o código da turma, o pré-cadastro e o webhook ligado; roda no CI),
  `tests/front/sessao.test.mjs` (a reserva do link antes do n8n e o envio do
  pré-cadastro ao backend),
  `backend/apps/vendas/tests_comprovante_eliteens.py`,
  `backend/apps/eliteens/tests_pre_cadastro.py` (a reserva, a rota, o envio ao
  Eliteens, o reenvio e a limpeza das reservas, contra um Eliteens falso no
  loopback),
  `backend/apps/catalogo/tests_eliteens.py` e o e2e
  `tests/e2e/rodar-e2e.sh eliteens.spec.mjs` (o relógio do navegador parado em
  10/12/2026; o n8n respondido pelo teste e um Eliteens falso,
  `tests/e2e/apoio/eliteens_falso.py`, que confere o contrato da TSK-1865;
  prints 31 a 53 e 64 a 68 em `tests/e2e/prints/`, PF e PJ, computador e
  celular; os 33 e 43, do CPF repetido e do responsável na PJ, saíram com as
  telas na TSK-1866).

### Participante de evento no passo Empresa: o QR do crachá ou o código (TSK-1763)

No evento, a venda precisa ser rápida, e quem compra já deixou pessoa e empresa na
inscrição. No passo **Empresa** (Elite e produtos de tabela), o cartão
**"Participante de evento"** puxa esses dados da Plataforma de Eventos:

- **no celular** (dedo na tela, ou até 760 px), o botão **"Ler crachá do evento"**
  abre a câmera de trás e lê o QR do crachá ou do ingresso. Lê com o
  `BarcodeDetector` do navegador; sem ele (Safari do iPhone, Chrome do Linux), com o
  **jsQR 1.4.0**, baixado da unpkg (a CDN do React) só quando precisa, com hash de
  integridade (`JSQR_URL` e `JSQR_INTEGRIDADE`). A câmera precisa de HTTPS;
- **em todo aparelho**, o campo **"Código do crachá"** (4 letras ou números, sem
  diferença de maiúscula; espaço e hífen são aceitos) com o **Buscar**. É o caminho
  do computador, e o do celular sem câmera.

**A confirmação antes dos documentos** (decisão do dono, 06/12/2026). O código vale
para qualquer evento e data, e um caractere errado pode cair em outra pessoa. Por
isso a busca mostra **só o nome, a empresa (razão social) e o evento**, com **"É
você?"**. O CPF, o e-mail, o telefone e o CNPJ só chegam ao navegador depois do
**"Sim, sou eu"**; no **"Não sou eu"**, nada vem, nada é preenchido e o código volta
a ser digitado.

```text
index.html ──POST /api/eventos/participante/busca {codigo | qr} (sessão)──► Lobby ──POST /api/integracoes/lobby/participante/──► Plataforma
   ◄── {consulta, nome, empresa, evento, validade}                         (Bearer LOBBY_INTEGRACAO_CHAVE)   (TSK-1762)
                                                     a ficha espera o sim no Redis, 10 min
index.html ──POST /api/eventos/participante/confirmacao {consulta, confirmado}──► Lobby
   ◄── sim: {pessoa {nome, email, telefone, cpf}, empresa {cnpj, razao_social}, evento}   não: 204
```

- **O navegador nunca fala com a plataforma nem vê a chave.** Quem pergunta é o
  backend (`apps/eventos/plataforma.py`), com `User-Agent` próprio, o token ou o
  código no corpo, sem seguir redirecionamento, em https e com teto de 5 s. O token
  do QR também libera a vaga no evento: passa pelo backend só para ir à plataforma,
  e não é guardado, mostrado nem posto em log. Do link do ingresso
  (`https://eventos.sejaap.com.br/ingresso/<token>`) vai só o token; um QR que não é
  de ingresso nem vai à plataforma.
- **A `consulta`** é um identificador opaco (32 bytes aleatórios) que vale **10
  minutos**, **só para quem buscou** e **uma vez só** (o sim e o não a gastam; a de
  outra pessoa é recusada sem ser gasta). Vencida, usada, de outra pessoa ou
  inventada: a mesma resposta.
- **Onde a ficha espera o sim:** no cache `pendencias`, o Redis do Lobby
  (`LOBBY_REDIS_URL`), o mesmo para os 3 workers do gunicorn. Com prazo, nunca em
  tabela nem em log, e a chave é o sha256 da `consulta`. Guarda só o que o passo
  preenche: o RG e as perguntas da inscrição não entram (o passo não tem campo para
  eles). Redis fora: a busca avisa como a plataforma fora. Sem `LOBBY_REDIS_URL` o
  cache é por processo, o que só serve para rodar local com um processo.
- **O preenchimento:** CNPJ e razão social (empresa); nome, CPF, e-mail e telefone
  (representante; o telefone é o `whatsapp` da inscrição sem o +55, e número de fora
  do Brasil fica de fora). Campo que já tinha outra coisa digitada não é trocado sem
  perguntar ("Substituir" ou "Manter o digitado"). O "Manter o digitado" deixa
  inteiro o bloco que tem conflito (a empresa, ou o representante): o CNPJ de uma
  empresa não ganha a razão social de outra. O CNPJ novo segue para a busca do n8n,
  como se tivesse sido digitado; trocar um CNPJ que já estava no campo apaga o
  endereço e a inscrição estadual da empresa anterior, que vêm de novo da Receita
  (se a busca falhar, ficam vazios para digitar). O cartão mostra de qual evento
  vieram os dados. Tudo segue editável.
- **Não achou:** "Não achei esse participante.", sem detalhe. **Plataforma fora**
  (tempo esgotado, 5xx, 429, chave recusada): o aviso no cartão, e o consultor
  digita à mão. Depois de uma falha, ninguém pergunta por 30 s (ou o `Retry-After`
  do 429, até 5 min): com 3 workers síncronos, uma plataforma pendurada prenderia o
  backend.
- **Só com login** (`JWTRevalidado` declarado nas três rotas: sem sessão, 401 sem
  chamar a plataforma) e com **teto por pessoa**: `LOBBY_RATE_EVENTOS_BUSCA` e
  `LOBBY_RATE_EVENTOS_CONFIRMACAO`, 20/min cada (a plataforma limita a 60/min para o
  Lobby inteiro).
- **No log**, só "consulta do participante: achou / não achou" e o motivo de uma
  falha. Nem token, nem código, nem chave, nem dado da pessoa.
- **Desligada** (sem `LOBBY_INTEGRACAO_CHAVE`): o cartão mostra só o aviso, e
  ninguém chama a plataforma (`GET /api/eventos/integracao` diz `{"ligada": false}`).
- **O contrato** da plataforma está versionado em `backend/tests/contratos/eventos/`
  (o 200, os erros e as duas respostas do Lobby), e é com ele que a plataforma falsa
  dos testes (`apps/eventos/para_testes.py`) e a do e2e
  (`tests/e2e/apoio/eventos_falso.py`) respondem. O e2e
  (`tests/e2e/rodar-e2e.sh participante.spec.mjs`) lê o QR com a câmera falsa do
  Chromium, a 390 px, e digita o código a 1366 px.

### Venda com CNPJ de teste: não sai do Lobby (TSK-1846)

Pedido do dono: vender pelo Lobby para testar os fluxos **sem gerar
contrato, sem cadastrar no Omie e no Conecta, sem entrar nas métricas e sem mexer
no n8n**. Quem faz tudo isso é o n8n, e quem posta no n8n é o navegador do Lobby:
a barreira que não toca no n8n é o Lobby não postar.

A lista é a mesma do Conecta (TSK-1844), só com dígitos: três **falsos**,
`11.111.111/1000-00` ("Empresa Teste 1"), `22.222.222/2000-00` ("Empresa Teste
2") e `33.333.333/3000-00` ("Empresa Teste 3"), e **um real**, de uma empresa do
dono do sistema. Mora num lugar só, `backend/apps/vendas/cnpjs_de_teste.py`
(mudou no Conecta, muda lá), e a tela a recebe do backend
(`GET /api/venda/cnpjs-de-teste`, com a sessão), ao abrir o lobby — o
`index.html` não a traz.

| Onde | O que acontece com um CNPJ da lista |
|---|---|
| Validação (tela e `normaliza_cnpj` do Casais) | Os três falsos passam **só por estarem na lista** (o dígito não fecha, de propósito). Qualquer outro CNPJ inválido segue recusado. |
| Consulta do CNPJ (`fetchCnpj`) | O falso **não chama** o webhook `brasilapi-cnpj`: a razão social vem "Empresa Teste N", e o endereço fica vazio, para digitar. O real segue a consulta normal. |
| Durante a venda | Um aviso amarelo, "Venda de TESTE", no alto de todos os passos, enquanto o CNPJ digitado for da lista (na PJ; na PF, que não manda o CNPJ, não aparece). |
| Finalizar (`enviaVenda`, o fim comum dos seis envios) | **Nada sai**: nem o POST ao webhook, nem o pedido do comprovante (nada é gravado, e as métricas, que contam os comprovantes, não veem a venda). A tela mostra **"Venda de TESTE: nada foi enviado"** e o payload que teria saído, com o `comprovante: null` e o `comprovante_erro: "venda_de_teste"`. Vale para Elite, APN, DH, DH - Avaliação, Casais e Eliteens. |
| Pré-cadastro do Eliteens (TSK-1850), que o **servidor** manda ao Eliteens depois da venda | **Nada sai, nada é gravado.** O *Finalizar* do Eliteens nem chama a rota na venda de teste, e a tela de teste mostra o pré-cadastro que teria ido (`{comprovante: null, pre_cadastro}`). Se chegar mesmo assim (uma aba antiga, um POST à mão), a rota `POST /api/venda/eliteens/pre-cadastro` responde **422** antes de olhar o comprovante, sem gravar e sem POST ao Eliteens. E o envio (`apps/eliteens/cliente.enviar`, por onde passam a rota e o reenvio do cron) não manda corpo com CNPJ de teste: a linha gravada antes desta regra vira `erro`, com o motivo "CNPJ de teste: …", e nem o `--incluir-erros` nem o `--protocolo` a mandam. Na PF do Eliteens (vendida por CPF) não há CNPJ: o pré-cadastro sai como sempre. A **reserva do link da ficha** (TSK-1866) também não é pedida na venda de teste: o payload que a tela mostra leva `participante.ficha_url` e `ficha_expira_em` `null`, e nada é reservado. |
| Pix da entrada (desligado hoje) | Não é gerado. |
| Comprovante (`POST /api/venda/comprovante`) | **422**, sem gravar nada e sem perguntar ao Conecta, quando o CNPJ vem no corpo (a tela de hoje nem pede; de uma aba com a tela de antes, só o Casais o traz, no `documento`). |
| Validação do n8n (`/api/venda/validar`) | Quando o CNPJ vem no `comprovante_valores` (o único bloco que o n8n repassa): `{"valido": false, "motivo": "valores_invalidos", "detalhe": "CNPJ de teste: …"}`, antes de olhar o comprovante (sem ele, seria o `comprovante_ausente`, que o n8n manda conferir e deixa passar). O n8n já bloqueia esse motivo: nada muda lá. |
| "Cliente ativo?" do Casais (`/api/casais/elite`) | **Igual**: a pergunta sai, e o Conecta responde pelo status do cadastro de teste. Gasta o teto de perguntas da pessoa (`LOBBY_CASAIS_CONSULTAS_POR_HORA`), como qualquer CNPJ. |

Para o servidor ver o CNPJ na validação do n8n, que só recebe o
`comprovante_valores`, o bloco leva desde esta entrega o **`cnpj`** do
contratante (só dígitos; `null` na PF), nos seis fluxos. Ele **não é assinado**:
o servidor o ignora no hash (um comprovante de antes do deploy vale depois dele)
e procura um CNPJ da lista em todo o corpo, inclusive no `casais.documento`.

**Onde a barreira é só a tela.** O servidor só vê o CNPJ que vem no
`comprovante_valores`. Não pega: (1) uma aba aberta **antes do deploy**, em
Elite, APN, DH, DH - Avaliação e Eliteens (o bloco dela não tem o `cnpj`; os
falsos já são "CNPJ inválido" nela, mas o real sairia como venda de verdade); (2)
um POST montado à mão no webhook com o CNPJ só no topo do payload; (3) a tela
nova **sem lista nenhuma**: o backend fora ao abrir e ao finalizar (a busca tem
prazo de 10 s, e estourado conta como fora, para não prender a abertura) **e**
sem a reserva da aba. A tela guarda no `sessionStorage` da aba a última lista
que a rota deu e a usa quando a rota não responde, então a aba recarregada com
o backend fora segue reconhecendo a lista. Cada *Finalizar* pergunta à rota de
novo, e a resposta dela é que decide (sem resposta, vale a lista que a aba já
tinha): o CNPJ que saiu da lista no servidor não fica preso como teste até
recarregar a página. Sem as duas, os falsos viram "CNPJ
inválido", e o real sai sem comprovante, pelo *Conferir* do n8n.
Fechar (1) e (2) pediria o n8n comparar o CNPJ do topo com o do bloco. Na
prática: **teste com o real só numa aba recarregada depois do deploy e com o
aviso amarelo "Venda de TESTE" na tela**; sem o aviso, não finalize.

Consequência: a venda de teste não cria o cliente no Conecta (quem cria é o
n8n). E o que fica de fora, de propósito: o produto vendido por
CPF, e a busca do CEP (a lupa ao lado do CEP chama o webhook `busca-cep` do n8n,
que só consulta; na venda de teste, digite o endereço). O e2e
(`tests/e2e/rodar-e2e.sh venda-de-teste.spec.mjs`) faz Elite, APN, Casais, DH,
DH - Avaliação e Eliteens PJ com o n8n bloqueado no navegador; no Eliteens, o
Eliteens falso confere que nenhum pré-cadastro chegou.

### Administração pelo Conecta (TSK-1059)

A tela de administração do Lobby passa a morar no Conecta (Admin Lobby, TSK-1060).
O servidor do Conecta chama o Lobby **em nome de uma pessoa**, com uma asserção
curta assinada em Ed25519 no cabeçalho `X-Conecta-Assercao` (ADR-002 §§4 e 13).
O Lobby confere a assinatura com a chave pública e atende como aquela pessoa —
com o papel que ela tem **aqui**: só a diretoria publica, como no `/admin`.

- **Não cria conta.** Sem conta no Lobby com aquele e-mail, 401 `SEM_CONTA`.
- **Não é passe geral.** Vale só numa lista fechada de rotas, conferida por nome e
  método (`apps/contas/autenticacao_conecta.py`, `ROTAS_LIBERADAS`). Fora dela,
  403 `ROTA_NAO_LIBERADA` — inclusive o `PUT /api/catalogo` e o `PATCH` de produto,
  que o Conecta substitui pela publicação abaixo. Venda, sessão e senha nunca.
  Criar produto (`POST /api/produtos`) também ficou fora, desde a TSK-1077: produto
  novo entra por desenvolvimento, e a rota segue só para o `/admin` antigo.
- **"Entrar como usuário"** (`imp`) só lê; escrever é 403.
- **Sem a chave pública, ou sem Redis em produção, fica desligada** (503
  `INTEGRACAO_DESLIGADA`) — e só para quem manda o cabeçalho. O consultor não
  percebe nada.
- **Cotas separadas** (TSK-1513): a chamada pela asserção gasta só a cota da
  integração, por pessoa; a leitura do catálogo pela sessão do lobby gasta só a
  do consultor (`LOBBY_RATE_CATALOGO`, também por pessoa). Abrir o Admin Lobby não
  tira o catálogo de ninguém.
- **Redis recém-reiniciado fecha por até 130 s** (503 `INTEGRACAO_REINICIANDO`), a
  contar do primeiro uso: o Redis não persiste, e a janela cobre a vida de uma
  asserção usada antes do reinício. Passa sozinha; o Admin Lobby pede para tentar
  de novo.

Rotas novas, sob `/api/integracao/`:

| Rota | Para quê |
|---|---|
| `GET quem-sou` | Quem é a pessoa e se ela publica (a tela abre em só leitura quando não) |
| `GET saude` | Quais `kid` o Lobby aceita, para a troca de chave |
| `POST catalogo/publicar` | Valores e textos dos produtos num clique, numa transação: uma `PublicacaoCatalogo` com autor e a lista de → para. Tudo ou nada |
| `PATCH categorias/<slug>` | `{"locked": bool}`: tira a categoria do Lobby ou a libera, com autor e histórico |
| `GET historico` | Histórico unificado — publicações, preços, cobrança (com quem removeu exceção), trava de categoria, departamento, categoria financeira e DH - Avaliação. Filtro por área, produto, categoria e autor; paginado |

Os corpos de resposta são contrato, em `backend/tests/contratos/integracao/`, e os
testes comparam com eles. Como ligar em produção: `deploy/RUNBOOK.md`, "Integração
com o Conecta".

### Expurgo do histórico de publicações

O KV apagava sozinho, com TTL de 90 dias e sem avisar. Aqui é um comando, que
alguém roda olhando — e que **por padrão não apaga nada**:

```bash
docker exec lobby-backend python manage.py expurgar_publicacoes --dias 365
docker exec lobby-backend python manage.py expurgar_publicacoes --dias 365 --confirmar
```

`--manter` (padrão 12) é um **piso**, e vence a idade: as N publicações mais
recentes ficam de pé mesmo velhas. Não é zelo decorativo — é da última publicação
que saem o `atualizadoEm` do catálogo e o *"Última alteração por X"* do painel;
esvaziar a tabela viraria um `—` na tela que ninguém saberia explicar. Por isso
`--manter 0` é recusado. O comando não toca na `Vigencia`: publicação é o arquivo
morto (pesado, carrega o catálogo inteiro em JSON), vigência é a resposta.

## Como rodar

```bash
cd backend
python -m venv .venv && ./.venv/Scripts/pip install -r requirements.txt   # Linux: .venv/bin/pip
./.venv/Scripts/python manage.py migrate      # cria o banco e semeia o catálogo
./.venv/Scripts/python manage.py test apps    # a suíte inteira
./.venv/Scripts/python manage.py runserver
```

Sem `.env`, sobe com SQLite e `DEBUG=true` — o suficiente para mexer em tudo menos
no login, que precisa de um Conecta ID alcançável (`AUTH_CENTRAL_ATIVO`). Desde a
TSK-1513 o lobby inteiro pede login: sem o Conecta, a página para na tela de
login (a suíte simula o Conecta, nunca o chama).

A stack completa, igual à de produção:

```bash
cp .env.example .env      # e preencha banco, IDENTIDADE_APP_KEY e a senha do Redis
docker compose up -d --build
# lobby: http://127.0.0.1:8095   (a administração é o Admin Lobby do Conecta)
```

A senha do Redis vai em duas linhas, `LOBBY_REDIS_SENHA` e `LOBBY_REDIS_URL`
(`redis://:<senha>@redis:6379/0`). Sem `LOBBY_REDIS_SENHA` o compose recusa subir
qualquer serviço.

A suíte contra um Redis de verdade, como o CI faz: com `LOBBY_REDIS_URL` no ambiente
roda também o `JtiEntreProcessosTest` (o `jti` repetido entre dois processos); sem
ele, esses 3 testes são pulados. **A suíte esvazia o Redis** (`cache.clear()` é
FLUSHDB): só aponte para um descartável.

Servir só o HTML (`npx serve .`) mostra só a tela de login desde a TSK-1513: sem
backend não há como entrar. Para mexer no layout do lobby, suba o backend (com um
Conecta alcançável) ou ponha à mão uma sessão no `sessionStorage` da aba
(`lobby.sessao`, ver *A sessão do Lobby*): com a API fora, o lobby abre com o
catálogo embutido.

## Integrações (webhooks n8n)

A página reutiliza, sem alterar o contrato, os webhooks da página de
pré-contrato (constantes no topo do `<script>` em `index.html`):

- **CNPJ** — `POST https://n8n.sejaap.com.br/webhook/brasilapi-cnpj` → `{ cnpj, cnpj_formatado }`
- **CEP** — `POST https://n8n.sejaap.com.br/webhook/busca-cep` → `{ cep, cep_formatado }`
- **Venda com CNPJ de teste** (TSK-1846): nenhum dos envios abaixo sai, nem o Pix; a consulta do CNPJ falso não chama o `brasilapi-cnpj`. Ver *Venda com CNPJ de teste*, acima.
- **Todos os seis envios** (Cadastro, APN, DH, DH - Avaliação, Casais de Alta Performance e Eliteens) levam, desde a TSK-1513, o campo novo **`enviado_por: {nome, email}`** — quem estava logado, da sessão conferida pelo backend. Nenhum campo de antes saiu, inclusive `autorizado_por` e os três do comprovante. É montado no navegador como o resto do payload, e o n8n não o confere (limitação aceita). O token da sessão nunca vai aos webhooks.
- **Cadastro** — `POST https://n8n.sejaap.com.br/webhook/onboarding-cliente-elite` → payload com `protocolo`, `departamento`, `empresa`, `representante`, `produto`, `pagamento`, `destino`, `aceites`, `metadata` (e `enviado_por`). Erros de negócio voltam em `faultstring`.
- **Venda APN** — `POST https://n8n.sejaap.com.br/webhook/lobby-apn` → payload próprio (sem cronograma nem destino), com o mesmo bloco `departamento` e, desde a TSK-877, a `categoria_financeira`.
  - `departamento` — `{ codigo, descricao, estrutura }` como está no Omie, ou `null` quando a lista não pôde ser carregada. O `codigo` é o que o Omie entende. **Os fluxos do n8n ainda não o leem:** até alguém mapear o campo do lado de lá, ele viaja e é ignorado.
  - `categoria_financeira` — só na APN: `{ codigo, descricao }` como o Omie os tem (o `codigo` do plano de contas, ex.: `1.10.99`), ou `null` quando o campo não apareceu (nenhuma sincronização ainda) ou a lista não pôde ser carregada. Não confundir com `categoria`, que é o card do catálogo (`{ id: "apn", nome: "APN" }`). **Também não é lida pelo n8n** até alguém mapear o campo.
- **Venda DH - Avaliação** — `POST https://n8n.sejaap.com.br/webhook/2a894c98-b3f1-465f-8719-45706cad8f30` (`DH_AVALIACAO_SEND_WEBHOOK_URL`, TSK-1056; endereço desde 14/10/2026). Se a constante ficar vazia, o fluxo abre e preenche, mas *Finalizar* fica desabilitado no Resumo com o aviso "Envio do DH - Avaliação ainda não configurado", como a APN e o DH fariam. O payload é o JSON combinado com o n8n — não renomeie nem tire chave:
  - `id_venda` (o protocolo, `LBA-YYMMDDPRRRRR`), `produto` (sempre `"PROFILER"`);
  - `contratante`: `tipo_pessoa` (`PJ`/`PF`), `nome` (razão social ou nome), `documento` (CNPJ ou CPF), `email`, `endereco` (`logradouro`, `numero`, `complemento`, `bairro`, `cidade`, `uf`, `cep`);
  - `representante`: `nome`, `cpf`, `email` — na PF, os dados do próprio contratante;
  - `itens`: um por modalidade com quantidade > 0 — `modalidade` (`relatorio`/`devolutiva`), `quantidade` (inteiro), `valor_unitario` (número), `observacoes`;
  - `pagamento`: `forma` (`pix`, `cartao` ou `boleto`), `parcelas` (inteiro; > 1 só no cartão, até 12), `data` (`AAAA-MM-DD`, vencimento da 1ª parcela).
  - Documento, CPF e CEP vão **mascarados** (`11.222.333/0001-81`, `529.982.247-25`, `88010-000`), como o lobby já manda nos outros fluxos.
  - A mais, só as três chaves do comprovante, como no DH: `comprovante`, `comprovante_valores` (com os `itens` assinados) e `comprovante_erro` — e, desde a TSK-1513, o `enviado_por`.
  - **Quem construir o fluxo no n8n:** o `/api/venda/validar` confere os itens de `comprovante_valores`, não os do topo. Fature a partir de `comprovante_valores.itens`, ou compare os dois antes e **bloqueie** a venda quando divergirem (não é caso de conferência: é payload adulterado) — ver [`deploy/N8N-VALIDACAO.md`](deploy/N8N-VALIDACAO.md).
- **Venda Casais de Alta Performance** — `POST https://n8n.sejaap.com.br/webhook/onboarding-cliente-casais` (`CASAIS_SEND_WEBHOOK_URL`, TSK-1622). Vazia, o *Finalizar* fica desabilitado no Resumo com aviso, como nos outros fluxos. O payload é o contrato com o n8n — não renomeie nem tire chave (montado em `payloadDoCasais`, no `index.html`; o teste `tests/front/casais.test.mjs` o confere chave a chave):

  ```json
  {
    "id_venda": "CAP-261125112345",
    "numero_contrato": "CAP-261125112345",
    "produto": "CASAIS_DE_ALTA_PERFORMANCE",
    "contratante": {
      "tipo_pessoa": "PJ",
      "nome": "Quintal Azul Comércio de Plantas Ltda",
      "documento": "22.122.190/0001-52",
      "email": "financeiro@quintalazul.com.br",
      "telefone": "(48) 99876-1234",
      "endereco": { "logradouro": "Rua das Acácias", "numero": "210", "complemento": "Sala 3",
                    "bairro": "Centro", "cidade": "Florianópolis", "uf": "SC", "cep": "88010-400" }
    },
    "participantes": [
      { "nome": "Helena Duarte Vasconcelos", "cpf": "294.199.881-04" },
      { "nome": "Otávio Brandão Lacerda", "cpf": "450.490.714-37" }
    ],
    "valor": 35000,
    "tabela": "elite",
    "elite_conferido_no_conecta": true,
    "elite_decidido_por": "conecta",
    "pagamento": { "forma": "cartao", "parcelas": 12, "data": "2026-12-10" },
    "comprovante": "<uuid>.<hmac>",
    "comprovante_valores": { "fluxo": "casais", "categoria_id": "produtos", "produto_id": "casais-alta-performance",
                             "negociado": false, "valor_total": 35000, "valor_mensal": null, "entrada": 35000,
                             "cronograma": [], "protocolo": "CAP-261125112345",
                             "casais": { "tipo_pessoa": "PJ", "documento": "22.122.190/0001-52",
                                         "tabela": "elite", "elite_conferido_no_conecta": true },
                             "cnpj": "22122190000152" },
    "comprovante_erro": null,
    "enviado_por": { "nome": "…", "email": "…" }
  }
  ```

  - `id_venda` e `numero_contrato`: o mesmo valor, o protocolo `CAP-AAMMDDPRRRRR` (o dígito `P` é a forma: Pix 0, cartão 1, boleto 3). É o número do contrato que a tela mostra no Resumo e no sucesso.
  - `produto`: sempre `"CASAIS_DE_ALTA_PERFORMANCE"` (código fixo, como o `"PROFILER"` do DH - Avaliação; o nome do catálogo pode ser reescrito pela diretoria).
  - `contratante`: `tipo_pessoa` (`PJ`/`PF`), `nome` (razão social ou nome), `documento` (CNPJ ou CPF), `email`, `telefone` e `endereco` (`logradouro`, `numero`, `complemento`, `bairro`, `cidade`, `uf`, `cep`). Sem representante.
  - `participantes`: sempre dois, `{nome, cpf}`, com CPFs válidos e diferentes.
  - `valor`: número, `35000` ou `39997`. `tabela`: `"elite"` ou `"cheio"`, a que deu o valor.
  - `elite_conferido_no_conecta`: `true` quando o Conecta respondeu sobre o CNPJ (sim ou não). Lido junto da `tabela`: PJ `elite` + `true` = o Conecta confirmou o cliente ativo; PJ `cheio` + `true` = o Conecta disse que não é; PJ `elite` + `false` = o Conecta não respondeu e o consultor marcou a caixa (desde a TSK-1640); PJ `cheio` + `false` = o Conecta não respondeu e a caixa ficou desmarcada (ou nem apareceu: o teto do consultor, a integração errada, o Lobby fora do ar); PF é sempre `false` (o consultor decidiu; `tabela` diz o quê).
  - `elite_decidido_por` (TSK-1640, a única chave nova; nenhuma saiu): quem decidiu entre o cheio e o Elite — `"conecta"` (PJ, ele respondeu), `"consultor"` (PF) ou `"consultor_sem_conecta"` (PJ sem a resposta do Conecta). Sai do `tipo_pessoa` e do `elite_conferido_no_conecta`, e por isso não entra no `comprovante_valores` (o que é assinado não mudou: comprovante de antes do deploy vale depois dele); o `/api/venda/validar` o devolve ao lado do bloco `casais`, que segue igual ao assinado. Por ser derivado, `consultor_sem_conecta` com `tabela: "cheio"` também cobre o cheio que ninguém escolheu (a caixa nem apareceu: o teto do consultor, a integração errada, o Lobby fora do ar); com `tabela: "elite"`, foi sempre o consultor que marcou.
  - `pagamento`: `forma` (`pix`, `cartao` ou `boleto`), `parcelas` (inteiro; > 1 só no cartão, até 12), `data` (`AAAA-MM-DD`, vencimento da 1ª parcela).
  - Documento, CPFs, telefone e CEP vão **mascarados**, como nos outros fluxos. A mais, as três chaves do comprovante e o `enviado_por`. No `comprovante_valores.casais`, o `documento` é o CNPJ na PJ e vazio na PF (o CPF não decide o valor, e o Lobby não o guarda). O `comprovante_valores.cnpj` (TSK-1846, como nos seis fluxos) são os dígitos do CNPJ na PJ e `null` na PF, e não é assinado.
  - **Quem construir o fluxo no n8n:** valide pelo `/api/venda/validar`, que no Casais devolve o que foi assinado (`valor_total` e o bloco `casais`) e, ao lado, o `elite_decidido_por`. O valor vem de lá, e o contratante do topo **tem de** bater com ele — `contratante.tipo_pessoa` com `casais.tipo_pessoa` e, na PJ, os dígitos de `contratante.documento` com `casais.documento` —, senão **bloqueie**: um comprovante legítimo da PF a R$ 35.000 não pode virar a venda de uma PJ. Ver [`deploy/N8N-VALIDACAO.md`](deploy/N8N-VALIDACAO.md).
- **Venda Eliteens** — `POST https://n8n.sejaap.com.br/webhook/onboarding-cliente-eliteens` (`ELITEENS_SEND_WEBHOOK_URL`, TSK-1840; ligado na TSK-1850, com a preflight conferida em 10/12/2026: 204, a origem do lobby, POST e o `content-type`). Vazia, o *Finalizar* fica desabilitado no Resumo com o aviso "Envio do Eliteens ainda não configurado.", como nos outros fluxos. O payload é o JSON combinado com o n8n — não renomeie nem tire chave (montado em `payloadDoEliteens`, no `index.html`; o teste `tests/front/eliteens.test.mjs` o confere chave a chave, e o e2e confere o POST):

  ```json
  {
    "id_venda": "ELT-261210312345",
    "numero_contrato": "ELT-261210312345",
    "produto": "ELITEENS",
    "contratante": {
      "tipo_pessoa": "PF",
      "nome": "Renata Fagundes Albuquerque",
      "nacionalidade": "brasileira",
      "estado_civil": "casado(a)",
      "profissao": "Arquiteta",
      "rg": "4.123.456",
      "cpf": "70693198869",
      "cnpj": null,
      "email": "renata.albuquerque@exemplo.invalid",
      "telefone": "48998761234",
      "endereco": { "logradouro": "Rua das Acácias", "numero": "210", "complemento": "Apto 302",
                    "bairro": "Centro", "cidade": "Florianópolis", "uf": "SC", "cep": "88010400" }
    },
    "participante": {
      "nome": "Caio Fagundes Albuquerque",
      "ficha_url": "https://eliteens.exemplo.invalid/ficha/<token>",
      "ficha_expira_em": "2027-01-09T09:00:12-03:00",
      "autorizacao_instagram": false
    },
    "turma": { "codigo": "ELT-2026-12", "data_inicio": "2027-02-01" },
    "pagamento": {
      "modalidade": "parcelada",
      "forma": "boleto",
      "dia_vencimento": 10,
      "primeiro_vencimento": "2027-02-10",
      "valor_total": 6564,
      "qtd_parcelas": 12,
      "valor_parcela": 547
    },
    "autorizacao_instagram": false,
    "comprovante": "<uuid>.<hmac>",
    "comprovante_valores": { "fluxo": "eliteens", "categoria_id": "produtos", "produto_id": "eliteens",
                             "negociado": false, "valor_total": 6564, "valor_mensal": null, "entrada": 6564,
                             "cronograma": [], "protocolo": "ELT-261210312345",
                             "eliteens": { "modalidade": "parcelada", "forma": "boleto",
                                           "qtd_parcelas": 12, "valor_parcela": 547 },
                             "cnpj": null },
    "comprovante_erro": null,
    "enviado_por": { "nome": "…", "email": "…" }
  }
  ```

  Com a **empresa** contratando (TSK-1848), muda só o `contratante`; o
  `participante` é o mesmo da PF (desde a TSK-1866, a PJ não pede mais o
  responsável pelo jovem: ele vem pela ficha). O resto é igual:

  ```json
  {
    "contratante": {
      "tipo_pessoa": "PJ",
      "nome": "Oficina Lume Educação Ltda",
      "nacionalidade": null,
      "estado_civil": null,
      "profissao": null,
      "rg": null,
      "cpf": null,
      "cnpj": "46821357000131",
      "email": "financeiro@oficinalume.exemplo.invalid",
      "telefone": "4832221100",
      "endereco": { "logradouro": "Rua Felipe Schmidt", "numero": "515", "complemento": "Sala 702",
                    "bairro": "Centro", "cidade": "Florianópolis", "uf": "SC", "cep": "88010001" }
    },
    "participante": { "…": "o mesmo da PF: nome, ficha_url, ficha_expira_em e autorizacao_instagram" }
  }
  ```

  - `id_venda` e `numero_contrato`: o mesmo valor, o protocolo `ELT-AAMMDDPRRRRR` (o dígito `P` é a forma: Pix 0, cartão 1, boleto 3). É o número do contrato que a tela mostra no Resumo e no sucesso. O `numero_contrato` é a única chave a mais do JSON combinado, como no Casais.
  - `produto`: sempre `"ELITEENS"` (código fixo; o nome do catálogo pode ser reescrito pela diretoria).
  - `contratante` (desde a TSK-1848, pessoa física ou empresa): `tipo_pessoa` é `"PF"` ou `"PJ"`. Na **PF**, tudo como antes — `estado_civil` é um de `solteiro(a)`, `casado(a)`, `união estável`, `divorciado(a)`, `separado(a)` e `viúvo(a)`; o `rg` vai como digitado — e `cnpj: null`. Na **PJ**, `nome` é a razão social, `cnpj` vai só com os 14 dígitos, e `cpf`, `rg`, `nacionalidade`, `estado_civil` e `profissao` vão `null`; `email`, `telefone` e `endereco` são os da empresa. O endereço tem a forma do Casais nos dois. Nenhuma chave saiu nem mudou de nome: as duas novas são `tipo_pessoa` e `cnpj`.
  - `participante` (desde a TSK-1866, 11/12/2026): **só quatro chaves**, `{nome, ficha_url, ficha_expira_em, autorizacao_instagram}`, na PF e na PJ.
    - `nome`: o nome completo do jovem, o único dado dele que a tela pede.
    - `ficha_url`: o link da ficha do participante no Eliteens, `{ELITEENS_URL}/ficha/<token>` (o token tem 43 letras de `[A-Za-z0-9_-]`). **Vai ao contratante junto com o contrato**: é por ele que a família preenche o resto (nascimento, contato, documentos, endereço e o responsável pelo jovem). O backend do Lobby o reserva no *Finalizar*, antes deste POST (*Pré-cadastro no Eliteens*, abaixo); o mesmo número de contrato tem sempre o mesmo link. Nunca é `null` numa venda que chega ao n8n (sem o link, a tela não manda a venda); `null` só no payload que a tela de **venda de teste** mostra.
    - `ficha_expira_em`: até quando o link vale, 30 dias da venda (a emissão do comprovante), em Brasília e com o fuso (`2027-01-09T09:00:12-03:00`).
    - `autorizacao_instagram`: o mesmo valor do `autorizacao_instagram` do topo (que continua, para o que o n8n já lê).
    - **Saíram** (a ficha os pede à família): `nacionalidade`, `data_nascimento`, `rg`, `cpf`, `email`, `telefone`, `mesmo_endereco_contratante`, `endereco` e `responsavel`. **O fluxo do n8n tem de ser ajustado** para o contrato usar o `nome` e o `ficha_url` (e não ler mais as chaves que saíram); o Lobby não mexe no n8n.
  - `turma`: `codigo` é automático, `ELT-AAAA-MM`, com o ano e o mês da data da venda no fuso de Brasília (TSK-1848; antes era digitado), e `data_inicio` (`AAAA-MM-DD`). A origem e a modalidade do aluno, escolhidas na mesma etapa, **não vão ao n8n**: são do pré-cadastro do Eliteens.
  - `pagamento`: `modalidade` `a_vista` ou `parcelada`; `forma` `pix`, `boleto` ou `cartao` (o Pix é só à vista; o boleto, à vista ou de 2 a 12; o cartão, de 1 a 12, e o 1× é `a_vista`). `qtd_parcelas` é 1 à vista, e aí `valor_parcela` é o próprio `valor_total`. Parcelado, `valor_parcela` é o total ÷ parcelas no centavo: quando a divisão não é exata, `valor_parcela × qtd_parcelas` difere do total em centavos (R$ 1.000,00 em 3× = 3 de R$ 333,33) — o JSON combinado não tem onde pôr a diferença, e quem fatura decide em qual parcela ela fica. `dia_vencimento` é o dia escolhido (1 a 28) no parcelado e o dia do `primeiro_vencimento` à vista. Valores em número (reais, com centavos), datas em `AAAA-MM-DD`.
  - `autorizacao_instagram`: `true` só com a caixa marcada (abre desmarcada). Vai no topo e, desde a TSK-1866, também dentro do `participante`, com o mesmo valor.
  - **CPF, CNPJ, telefone e CEP (do contratante) vão só com os dígitos** (o JSON combinado pede assim; no Casais e no DH - Avaliação eles vão mascarados). A mais, as três chaves do comprovante e o `enviado_por`. O `comprovante_valores` é o mesmo na PF e na PJ (o contratante não é assinado), salvo o `cnpj` (TSK-1846, não assinado): `null` na PF, os dígitos do CNPJ na PJ.
  - **Quem construir o fluxo no n8n:** valide pelo `/api/venda/validar`. No Eliteens o `valido: true` devolve o que foi assinado — `valor_total` (texto, `"6564.00"`) e o bloco `eliteens` (`modalidade`, `forma`, `qtd_parcelas`, `valor_parcela` em texto) —, e o `pagamento` do topo **tem de** bater com ele, senão **bloqueie**: o topo é montado no navegador. Ver [`deploy/N8N-VALIDACAO.md`](deploy/N8N-VALIDACAO.md).
  - O pré-cadastro do aluno no Eliteens **não** passa pelo n8n: é o backend do Lobby que o manda, depois (abaixo). O que passa pelo n8n é só o **link** da ficha, no `participante`.
- **Pré-cadastro no Eliteens** (TSK-1850, decisão do dono de 10/12/2026; com o link da ficha desde a TSK-1866) — o participante da venda entra no Eliteens como pré-cadastro **pendente**, e a coordenação o aprova lá; os dados dele a família preenche na ficha, pelo link que foi com o contrato. Vai **pelo servidor**, por dois motivos: a chave entre os apps não pode ir ao navegador, e o Eliteens guarda dado de menor.

  ```text
  navegador ──POST /api/venda/comprovante──► Lobby       (o comprovante da venda, como em todo fluxo)
     │
     ├──POST /api/venda/eliteens/ficha──► Lobby          (sessão + comprovante + numero_venda)   TSK-1866
     │      │ confere o comprovante, GRAVA a reserva (`reservado`, o token, a validade)
     │      └─► {ficha_url, ficha_expira_em}              sem o link, PARA AQUI: nada vai ao n8n
     │
     ├──POST webhook do n8n──► n8n                        (a venda, com o comprovante e o participante.ficha_url)
     │ sucesso (e não bloqueada)
     └──POST /api/venda/eliteens/pre-cadastro──► Lobby   (sessão + comprovante + preCadastroDoEliteens)
                                                   │ confere o comprovante e a reserva, monta o corpo, CONFIRMA
                                                   └──POST {ELITEENS_URL}/api/integracoes/lobby/pre-cadastros/──► Eliteens
                                                        Authorization: Chave <ELITEENS_INTEGRACAO_CHAVE>
                                                        User-Agent: Lobby/1.0
  ```

  - **A reserva do link** (`POST /api/venda/eliteens/ficha`, TSK-1866) pede a sessão e o comprovante **desta venda**: assinado por este backend, do fluxo `eliteens`, com o mesmo protocolo do `numero_venda` do corpo e **ainda na validade** (é o do *Finalizar* de agora). Corpo `{"comprovante": "<uuid>.<hmac>", "numero_venda": "ELT-…", "atendimento": "<id>"}` — o `atendimento` é um id que a tela sorteia a cada venda nova (`idDoAtendimentoEliteens`, 32 letras hexadecimais; o backend aceita `[A-Za-z0-9_-]{16,64}`, e sem ele é 400) e repete nos *Finalizar* da mesma venda. Cria a linha `PreCadastroEliteens` na situação **`reservado`**, com o token (`secrets.token_urlsafe(32)`: 43 letras de `[A-Za-z0-9_-]`), a validade (`ficha_expira_em`: 30 dias da emissão do comprovante), quem reservou (a sessão), o atendimento e a lista dos comprovantes das tentativas. Responde `{protocolo, ficha_url, ficha_expira_em}`, com `ficha_url = {ELITEENS_URL}/ficha/<token>`: 201 na primeira vez; 200 no mesmo protocolo de novo, **da mesma pessoa e do mesmo atendimento** e ainda `reservado` — o *Finalizar* repetido (o n8n fora, a rede) devolve o **mesmo** link e a mesma validade, e a linha passa a guardar o comprovante novo (é ele que vai ao n8n), sem esquecer os de antes (um *Finalizar* que a tela deu por perdido pode ter chegado ao n8n). Os erros, todos sem gravar nem mudar nada:

    | Resposta | Quando | A tela |
    |---|---|---|
    | 403 `O comprovante não é desta venda.` | o comprovante é de outro protocolo, de outro fluxo, adulterado, de outro servidor, vencido | mostra o erro, com "A venda não foi enviada." |
    | 409 `{"motivo": "numero_de_outra_venda"}` | o número já está reservado por **outra pessoa** ou por **outro atendimento** (outra venda da mesma pessoa), ou já foi confirmado (os cinco dígitos sorteados coincidiram): nunca o link de outra família, e um ERROR no log | troca o número do contrato e pede para conferir e finalizar de novo |
    | 422 `… passou do limite de tentativas de envio. A venda não foi enviada: avise a equipe técnica.` | o mesmo número passou de 50 *Finalizar* (a lista de comprovantes da reserva não descarta nenhum: qualquer um pode ter chegado ao n8n), e um ERROR no log | mostra o erro |
    | 503 `… (ELITEENS_URL). A venda não foi enviada: avise a equipe técnica.` | sem `ELITEENS_URL` neste servidor, fora de https, ou com `?`, `#` ou usuário e senha (que iriam no link à família) — a chave **não** é preciso para o link | mostra o erro |
    | 400 | o corpo fora da forma | mostra o erro |
    | 429 | o teto por pessoa, `LOBBY_RATE_ELITEENS_FICHA` (padrão `60/hour`) | mostra o erro |

    O backend sem responder (15 s), a resposta sem um `ficha_url` http(s) ou de outro protocolo, e a venda sem comprovante (o Lobby fora na hora): "Não foi possível reservar o link da ficha do participante: o Lobby não respondeu. A venda não foi enviada: tente de novo." Em **todos** esses casos, nada vai ao n8n, e o *Finalizar* pode ser repetido. O 401 derruba a sessão, como no comprovante.
  - **A rota do pré-cadastro** (`POST /api/venda/eliteens/pre-cadastro`, `backend/apps/eliteens/`) pede a sessão e o comprovante **desta venda**: assinado por este backend, do fluxo `eliteens` e com o mesmo protocolo do `numero_venda` (o comprovante já consumido pelo n8n vale). Sem isso, 403 e nada é gravado — sem essa trava, qualquer sessão criaria aluno pendente com o número de qualquer venda. Desde a TSK-1866, a venda **tem de ter a reserva** do link: sem ela (uma aba aberta antes da TSK-1866, que mandou a venda ao n8n sem o link), 409 `Esta venda não tem o link da ficha reservado: o cadastro no Eliteens é feito à mão.`, nada gravado e um ERROR no log. E o comprovante tem de ser um dos da reserva (o da última tentativa, ou o de uma anterior do mesmo atendimento, que talvez tenha sido o que chegou ao n8n); a linha fica com o que confirmou, e o pagamento e o `vendido_em` saem dele. A trava não prova que o n8n **aceitou** a venda (quem tem sessão pode emitir um comprovante e chamar a rota direto): o comprovante que o n8n não validou passa, como o contrato pede, com um WARNING `não passou pela validação do n8n` no log, com o protocolo e a sessão; e a coordenação ainda aprova cada pendente no Eliteens. O corpo fora da forma (tipos, datas, origem, modalidade, `ELT-AAAA-MM`) é 400, também sem gravar. Responde `{protocolo, situacao}`: 201 quando confirma a reserva (`reservado` → `pendente_envio`, com o corpo) e tenta o envio; 200 no mesmo protocolo de novo com o mesmo comprovante (a tela repetindo: sem outro POST ao Eliteens). O mesmo protocolo com um comprovante que **não é da reserva** é outra venda que sorteou os mesmos cinco dígitos: 409, nada gravado e um ERROR no log, para não calar o segundo aluno.
  - **O corpo** é montado no servidor, campo a campo, no contrato do Eliteens para a venda com a ficha (TSK-1865). O que a tela manda a mais (um `cpf`, um `nascimento`, um `endereco` do jovem, um `pagamento`) fica para trás: **do jovem, só o nome**. A `ficha` é a da reserva (o mesmo token que foi ao contrato pelo n8n, e a validade); o `pagamento` sai do que o comprovante **assinou**; o `consultor`, da sessão (nome e e-mail); o `vendido_em`, da emissão do comprovante, em Brasília. O `responsavel` não vai (a família o preenche na ficha):

    ```json
    {"numero_venda": "ELT-261210312345", "vendido_em": "2026-12-10T09:00:12-03:00",
     "consultor": {"nome": "Carla Consultora", "email": "carla.consultora@exemplo.invalid"},
     "aluno": {"nome": "Caio Fagundes Albuquerque"},
     "contratante": {"tipo": "PF", "nome": "Renata Fagundes Albuquerque",
                     "endereco": "Rua das Acácias, 210 - Apto 302 - Centro - Florianópolis/SC - 88010-400",
                     "telefone": "48998761234", "email": "renata.albuquerque@exemplo.invalid"},
     "ficha": {"token": "<o token da reserva>", "expira_em": "2027-01-09T09:00:12-03:00"},
     "empresa": null,
     "origem": "pro", "modalidade": "completa", "turma": "ELT-2026-12", "inicio": "2027-02-01",
     "pagamento": {"forma": "boleto", "qtd_parcelas": 12, "valor_parcela": 547, "valor_total": 6564}}
    ```

    Na **PF**, o `contratante` leva o `telefone` e o `email` quando a venda os tem. Na **PJ**, o `contratante` é `{tipo: "PJ", nome (a razão social), endereco}`, sem telefone nem e-mail (o Eliteens não os lê na PJ), e `empresa` leva `{cnpj, nome}` (só dígitos e a razão social). O `endereco` é o do contratante numa linha, cortado em 300 letras.
  - **Gravar antes de enviar:** cada venda vira uma linha `PreCadastroEliteens` (migrations `eliteens/0001` e, com a reserva, `0002`) com o protocolo (único), o id do comprovante, o corpo, a `situacao`, as `tentativas`, o `ultimo_erro`, o `enviado_em` e, desde a TSK-1866, o `ficha_token`, a `ficha_expira_em`, o `reservado_por`, o `atendimento` e os `comprovantes` (os das tentativas). A linha nasce `reservado` (sem corpo) no *Finalizar*; a confirmação depois do n8n grava o corpo e a passa a `pendente_envio`. Só depois vem o POST (timeout de 5 s, sem seguir redirecionamento). O que o Eliteens responde decide a situação:

    | Eliteens | Situação | Reenvio |
    |---|---|---|
    | 201 `{id}` (nova) ou 200 `{id}` (o mesmo `numero_venda`) | `enviado` (e o corpo e o token da ficha saem da linha: dali em diante, quem gera link novo é o Eliteens) | — |
    | 400 (validação), 401 (chave), 413 (corpo > 16 KB), outro 4xx, 3xx | `erro`, com o motivo (o status, o código e os NOMES dos campos) | não. A chave, a URL: corrija e use `--incluir-erros`. O dado (400, 413): o aluno vai à mão |
    | 5xx (o 503 é o Eliteens sem a chave dele), 408, 429, timeout, rede, ou um 200/201 sem o `id` (talvez nem seja o Eliteens) | `pendente_envio` | sim, pelo cron |
    | sem `ELITEENS_INTEGRACAO_CHAVE` no ambiente (sem a `ELITEENS_URL`, a reserva nem acontece, e a venda não sai) | `pendente_envio`, sem contar tentativa, com um aviso no log | sim, quando configurar |

  - **Reenvio:** `python manage.py reenviar_pre_cadastros_eliteens` manda de novo os `pendente_envio` (o mesmo corpo gravado), até o teto de tentativas (`--teto`, padrão 48: um dia com o cron a cada 30 minutos); no teto, vira `erro`. `--incluir-erros` dá uma tentativa a cada `erro` de configuração (depois de corrigir a chave de um 401, por exemplo; os de dado, 400 e 413, ficam de fora, porque a coordenação os cadastra à mão), `--protocolo ELT-…` escolhe linhas pelo número (qualquer uma não enviada), e `--listar` só mostra (sem mandar nem apagar nada) os pendentes, os com erro e as reservas, marcando a reserva cujo comprovante o n8n validou. A linha do cron e como ver os pendentes estão no RUNBOOK, *Eliteens*. O Eliteens não duplica o mesmo `numero_venda`: reenviar é seguro, e vai com o mesmo token.
  - **A reserva nunca confirmada** (TSK-1866: a venda que o n8n bloqueou, a que não saiu, a aba fechada no meio) fica `reservado` e **nunca vai ao Eliteens**: nem pelo cron, nem pelo `--protocolo`, nem pelo `--incluir-erros`. Cada passada do reenvio (não o `--listar`) **apaga** as `reservado` com mais de 30 dias, mesmo sem a integração configurada ("N reserva(s) do link da ficha com mais de 30 dias, sem a venda confirmada, apagada(s)."): o link já venceu, e o token não serve a ninguém. A que tinha um comprovante validado pelo n8n (o contrato pode ter saído com o link, e o `--listar` a marcava) deixa antes um ERROR no log, com o protocolo, para a coordenação conferir se o aluno foi cadastrado à mão.
  - **A tela:** a venda é "Venda enviada!" em qualquer caso. Se o pré-cadastro não chegou, uma linha discreta: **"O cadastro no Eliteens será reenviado."** quando o Lobby gravou e ficou `pendente_envio` (o Eliteens fora ou lento; o reenvio cuida); **"O Eliteens recusou o cadastro: avise a coordenação."** quando ficou `erro` (ninguém reenvia sozinho); e **"O cadastro no Eliteens não foi registrado: avise a coordenação."** quando nem o Lobby gravou (o backend sem responder depois de três tentativas, sessão que caiu, os 409 — inclusive o da venda sem reserva): aí ninguém reenvia. O 401 desta chamada não derruba a sessão (ela não passa pelo `apiFetch`, como o sinal de presença). Enquanto o pré-cadastro vai (segundos), o botão é "Registrando no Eliteens…" e o *Novo cadastro* espera: trocar de atendimento descartaria a resposta, e com ela o aviso. A venda que o n8n **bloqueou** (`received: false`, o ramo *Bloquear* do [`N8N-VALIDACAO`](deploy/N8N-VALIDACAO.md)) não manda o pré-cadastro, e a linha é **"A venda ficou para conferência, e o cadastro no Eliteens não foi feito: avise a coordenação."**
  - **Venda com CNPJ de teste** (TSK-1846): o pré-cadastro com um CNPJ da lista não é gravado nem enviado, nem pelo cron (ver *Venda com CNPJ de teste*, acima). A rota responde 422.
  - **Dado de menor:** nada do corpo vai ao log (só o protocolo, a situação e o motivo), o `/django-admin/` mostra a linha sem o corpo e sem o token (só a validade do link), e o corpo e o token são apagados da linha quando o Eliteens o recebe: só os pendentes e os com erro os guardam (e as reservas, o token). **O token da ficha nunca vai a log nem a mensagem de erro**: só sai na resposta da reserva, dentro do `ficha_url`.
- **Formulário DH** — `POST https://n8n.sejaap.com.br/webhook/lobby-dh` → payload do Recrutamento e Seleção: `contratante` (empresa, representante, endereço, e-mail) e `quadro_comercial`, uma entrada por vaga (`cargo`, `quantidade`, `salario_referencia`, `adiantamento`, `adiantamento_calculado`, `adiantamento_negociado`, `data_pagamento`, `tipo_pagamento`), mais `totais` (com `percentual_adiantamento`), `autorizado_por` e o `comprovante`. O adiantamento é **50% do salário de referência**, calculado pelo formulário e travado — só a autorização de um gerente/diretoria (Conecta ID) libera a edição, e ela vale só para aquela venda.
  - `protocolo` — código da venda gerado no cliente e exibido como **Protocolo** na tela de sucesso. Formato `SSS-YYMMDDPRRRRR`: `SSS` = sigla de 3 letras do produto (`PRO`/`GES`/`EVO`…), `YYMMDD` = data da venda, `P` = dígito da forma de pagamento da entrada (Pix=0, cartão crédito=1, cartão débito=2, boleto=3, permuta=4, link=5, recorrência=6), `RRRRR` = 5 dígitos aleatórios. Ex.: `PRO-260701005821`.
- **Pix (entrada)** — `POST https://n8n.sejaap.com.br/webhook/907bbfb8-…`. Contrato esperado:
  - `{ acao: "gerar", valor, valor_centavos, cnpj, razao_social, email, telefone, endereco{…} }` → responde **na hora** com `{ orderId|txid, pix_copia_cola | qr_base64 | qr_url }` (sem segurar a conexão).
  - `{ acao: "status", orderId|txid }` → `{ status: "pendente" }` … `{ status: "pago" }`.

> Os webhooks precisam responder com cabeçalhos **CORS** para a chamada do navegador funcionar.

### O comprovante de venda

O webhook do n8n é público e não valida nada — então, até agosto de 2026, todo o
controle de valor era cosmético: bastava abrir o DevTools, mudar `valor_total` e
postar. Nenhuma mudança no front resolve isso; o código roda na máquina de quem se
quer impedir.

Hoje o servidor **assina** os valores antes do envio:

```text
navegador ──POST /api/venda/comprovante──► Lobby   (assina se os valores se sustentam:
  Authorization: Bearer <sessão de quem vende>      ou batem com a tabela, ou vêm com
  X-Lobby-Autorizacao: Bearer <quem autorizou>      a credencial de quem autorizou)
          ◄──── { comprovante, expira_em } ────┘
navegador ──POST──► webhook do n8n         (o comprovante vai junto no payload)
n8n ──POST /api/venda/validar──► Lobby     (confere a assinatura, confere que os
                                            valores não mudaram, consome o nonce)
```

Fecha três coisas: **forjar** (precisa da chave), **reusar** (nonce de uso único) e
**adulterar** (a assinatura cobre o hash dos valores). Validade de 15 minutos.

O `cnpj` do `comprovante_valores` (TSK-1846) vai junto e **não** é assinado: é só
para o servidor recusar a venda com CNPJ de teste, no comprovante e na validação
(ver *Venda com CNPJ de teste*).

Desde a TSK-1513 a rota pede a **sessão de quem vende** (`Authorization`). O token
de **quem autorizou** a negociação vai noutro cabeçalho, `X-Lobby-Autorizacao`, e
é ele — nunca a sessão — que vira o `autorizado_por` do comprovante: token ruim,
vencido ou de quem o Conecta desativou é "sem autorização" (o 422 de sempre). O
401 da sessão **para** a venda e leva ao login; ela nunca vai ao n8n sem
comprovante por causa disso. O teto (`LOBBY_RATE_COMPROVANTE`) é por pessoa, para
o endpoint não virar oráculo de valores.

> ⚠️ **O efeito só existe depois do n8n.** Enquanto o fluxo não chamar
> `/api/venda/validar`, a assinatura é emitida e ignorada. Passo a passo em
> [`deploy/N8N-VALIDACAO.md`](deploy/N8N-VALIDACAO.md). Para saber se já está
> ligado, olhe o tile *"Vendas validadas pelo n8n"* no painel do Grafana.

## Personalização rápida

> **Desde a TSK-1062 o `/admin` do Lobby não existe mais:** o endereço leva ao
> Admin Lobby do Conecta (https://conecta.sejaap.com.br/lobby-admin), e o `admin.html` saiu do repositório.
> A tabela abaixo descreve as abas que ele tinha; o Admin Lobby cobre as mesmas
> configurações, **menos criar produto**, que desde a TSK-1077 entra por
> desenvolvimento (ou, para conserto, pelo `/django-admin/`).

A antiga tela de configuração da diretoria tinha sete abas — e tudo o que se
fazia por lá ficava registrado com autor e período:

| Aba | O que configura |
|---|---|
| **Valores** | Mensalidade / valor à vista de cada produto. |
| **Departamentos** | Se o consultor escolhe o departamento da venda (Elite e APN) na lista do Omie ou se toda venda sai com um departamento fixo. |
| **Categorias** | A mesma escolha para a categoria financeira da venda da APN: lista completa ou categoria fixa. |
| **DH - Avaliação** | O valor com que Relatório e Devolutiva abrem na venda do DH - Avaliação, e se cada um fica livre ou fixo (travado no lobby e recusado pelo comprovante se vier diferente). |
| **Cobrança** | Dia do vencimento, mês da 1ª parcela, prazo da entrada — por categoria (desde a TSK-1059) e por produto. A exceção do produto vence a da categoria; categoria nova começa pela regra geral. Pelo `/admin` de hoje, a regra salva vale para todas as categorias. O dia fixo (`dia_fixo`, TSK-1077) se desliga pelo Admin Lobby do Conecta (ou, para conserto, pelo `/django-admin/`, que também registra quem mudou): desligado, as parcelas vencem no dia do mês da venda (no último dia, em mês que não o tem); salvar aqui não o muda. |
| **Produtos** | Criar e editar produto (nome, sigla, valores, vigência, ícone). |
| **Histórico** | O que valeu, de quando até quando — e, abaixo, cada publicação com quem apertou o botão e o que mudou. |

- **Preços e datas:** no **Admin Lobby do Conecta**, com a credencial da diretoria. Não mexa no
  `CATS` nem nas constantes do `index.html` (veja *Login para usar, papel para
  negociar*, acima).
- **Categorias novas, ou destravar uma:** ainda pelo **`/django-admin/`**, sem
  deploy — desmarque *em implementação*. A APN é a única CATEGORIA com `fluxo`
  preenchido, o que a torna somente leitura para o `/admin` e manda o consultor
  para o wizard curto.
- **Fluxo próprio de PRODUTO:** o `Produto.fluxo` é outra coisa, e mais nova
  (25/08/2026). Ele não tira a categoria da tabela de preços — tira só aquele
  produto. Hoje existem quatro, na categoria Produtos: o **Recrutamento e Seleção**
  (`fluxo='dh'`), que abre o **Formulário DH** em vez do cronograma de parcelas,
  o **DH - Avaliação** (`fluxo='dh_avaliacao'`, desde 14/10/2026), com os itens
  de Relatório e Devolutiva, o **Casais de Alta Performance**
  (`fluxo='casais'`, desde 25/11/2026), com os dois participantes e um de dois
  valores fixos, e o **Eliteens** (`fluxo='eliteens'`, desde 09/12/2026), com o
  responsável, o jovem, a turma e o valor livre. Produto assim não tem preço, é somente leitura no
  `/admin`, e **só nasce no `/django-admin/` (ou numa migration) junto com o
  deploy do front**: cada fluxo é um formulário escrito no `index.html`, e a
  linha sem o formulário do outro lado é um produto que não abre.
- **Produtos:** pelo `/admin` → aba Produtos. O `/django-admin/` também cria, mas
  **por fora do histórico** — use-o só para conserto.
  A `sigla` de 3 letras é **única no catálogo inteiro** (é o `SSS` do protocolo da
  venda): o sistema recusa repetida, inclusive contra a sigla da APN.
  O `CATS` do `index.html` é só o fallback offline — para sincronizá-lo, gere o
  bloco com `manage.py exportar_cats_do_front` em vez de transcrever à mão.
- **Valor por evento/negociação:** na etapa *Produto*, **"Editar valor"** libera a
  mensalidade (recorrentes) ou o valor à vista (avulsos); o total e o cronograma
  recalculam sozinhos. Pede autorização de um gerente ou da diretoria.
- **Pagamento:** na etapa *Pagamento*, **"Editar valores"** libera entrada, número de
  parcelas, valores, vencimentos e formas, com o total como âncora. Também pede
  autorização.
- **Vencimento das parcelas:** travado no **dia 15** (`DIA_VENCIMENTO`). A entrada é
  no dia da venda e cobre aquele mês; a 1ª parcela cai no dia 15 do **mês seguinte**
  e as demais seguem uma por mês — um pagamento por mês, sempre. Sem autorização o
  consultor não edita esse campo: vê a data travada. Com o dia fixo **desligado**
  na regra do produto (TSK-1077), as parcelas vencem no dia do mês da venda — venda
  em 14/10, parcelas em 14/11, 14/12…; venda em 31/01, em 28/02 (29/02 no
  bissexto), 31/03, 30/04… —, e a entrada segue o prazo dela.
- **Quantas parcelas:** o padrão é entrada + `vigência − 1` parcelas (`mesesDeCobranca`),
  ou seja, uma cobrança por mês de contrato. Nos planos Elite de 12 meses são as
  conhecidas 11; um plano de 24 meses abre com 23.

## Deploy

Roda na **prod.solucoes (187.77.48.164)**, ao lado do kanban, do CRM, do formulário
financeiro e do Conecta ID. Mesmo desenho dos vizinhos:

```text
Cloudflare (proxied, Full strict)
   └── nginx do HOST  ── TLS com o Origin Certificate curinga *.sejaap.com.br
          └── 127.0.0.1:8095  →  container lobby-frontend (nginx)
                 ├── /            index.html  (/admin → Admin Lobby do Conecta)
                 └── /api/        →  lobby-backend (Django + gunicorn)
                                        ├── db-tunnel → Postgres na db-sejaap:5437
                                        └── lobby-redis (sem porta, só na rede do compose)
   lobby-departamentos (sem porta) ── a cada 1 h: Omie → db-tunnel
   lobby-categorias    (sem porta) ── a cada 1 h: Omie (ListarCategorias) → db-tunnel
```

- **Domínio:** <https://lobby.sejaap.com.br>. O DNS **precisa ficar proxiado** — em
  "DNS only" o navegador fala direto com a VPS e recusa o Origin Certificate.
- **Portas de loopback:** **8095** (container do front — é a que o vhost encaminha,
  então tudo que responde ali é público) e **8096** (backend direto, só para o
  Prometheus coletar o `/metrics`; sem caminho público). As vizinhas já estão
  tomadas: 8090 CRM, 8091 kanban, 8092 kanban-mcp, 8093 formulários,
  8094 identidade-api. **As duas do Lobby não são intercambiáveis.**
- **Rede:** o backend entra na `identidade-net`, criada pela stack do Conecta ID, para
  alcançar `identidade-api:8000`. Ela é `external: true` — se o Conecta ID não estiver
  de pé, o `up` falha alto, e isso é proposital.
- **Redis próprio (TSK-1068):** `lobby-redis`, `redis:7-alpine` com senha, só na
  rede interna do compose — sem porta no host e fora da `identidade-net`. Guarda o
  `jti` da asserção do Conecta (sem ele, a integração fica em 503) e os tetos de
  chamada (sem ele, falham abertos e o lobby vende igual). É cache: não persiste.
  Variáveis novas no `lobby.env`: `LOBBY_REDIS_SENHA` e `LOBBY_REDIS_URL`; os
  `LOBBY_RATE_*` das rotas do consultor foram triplicados para manter o teto real
  de antes. Ordem do primeiro deploy e caminho de volta: RUNBOOK, "Redis do Lobby".
- **Plataforma de Eventos (TSK-1763):** `LOBBY_INTEGRACAO_CHAVE` (a chave que a
  plataforma deu ao Lobby; vazia, o participante de evento fica desligado) e
  `EVENTOS_API_URL` (`https://eventos.sejaap.com.br` se ausente). O backend precisa
  sair para a internet em https até a plataforma. Sem migration.
- **Migrations não rodam sozinhas.** Aplique à mão antes de trocar o container, como
  nos outros apps da casa.

Passo a passo, portas, chaves de túnel e o procedimento de rotação da chave de
aplicação ficam em [`deploy/RUNBOOK.md`](deploy/RUNBOOK.md).

> **Não há CD.** `git push` na `main` não publica nada — o deploy é manual por SSH,
> como no CRM e no formulário financeiro.

### Monitoramento

O backend expõe `/metrics` ao Prometheus, fechado por token
(`LOBBY_METRICS_TOKEN`). **Sem o token o endpoint responde 404**, que é o padrão:
aberto, ele entrega o volume de vendas e quantas pessoas podem autorizar desconto.

Seis alertas no Grafana (pasta *Infra SEJA AP*, grupo `lobby`) e o painel
**Lobby — vendas e catálogo**. Os três alertas que ninguém adivinharia sozinho:

- **Catálogo vazio** — o front *não* quebra: cai na tabela embutida e segue
  vendendo com preço velho. Degradar em silêncio é pior que quebrar.
- **O n8n parou de validar** — o comprovante continua sendo assinado e ninguém
  confere.
- **Departamentos sem sincronizar há 3 h** — o dropdown do Elite e da APN segue
  com a última lista boa, e departamento criado no Omie não aparece.

Arquivos versionados em [`deploy/monitoramento/`](deploy/monitoramento/). Instalar
**nesta ordem**: job de coleta → confirmar o alvo UP → alertas. Ao contrário, o
alerta de "fora do ar" trata NoData como alerta e o Telegram toca à toa.

### Erros no GlitchTip

Desde a TSK-1142, a exceção não tratada do backend e das páginas do navegador vai
ao projeto `lobby` do GlitchTip da SEJA AP (<https://erros.sejaap.com.br>), com o
commit do deploy como release, pelo mesmo desenho do Conecta: sem dado pessoal
(CNPJ, CPF, e-mail, senha, token, Authorization, cookie, corpo e query string
saem mascarados ou nem saem), sem tracing e sem log virando evento. Liga com
`SENTRY_DSN` no `.env`; vazio, nada é enviado, e a suíte nunca liga. A limpeza
do backend mora em `backend/config/glitchtip.py`, a do navegador em
`glitchtip/lobby.js` — mudou uma, mude a outra. Para conferir depois do deploy
há a rota `POST /api/diagnostico/erro-de-teste` (só superusuário) e, no console
do navegador, `lobbyErroDeTesteGlitchtip()`. Roteiro em
[`deploy/RUNBOOK.md`](deploy/RUNBOOK.md), "GlitchTip".

### Se o backend cair

O nginx resolve o backend a cada requisição (não na inicialização), então ele sobe
e serve o HTML mesmo sem a API. Desde a TSK-1513, o que isso dá depende de quem já
estava logado:

- **Quem já tinha a sessão aberta segue vendendo.** O `/api/catalogo` devolve 502,
  o lobby captura e abre com o catálogo embutido; a venda sai sem comprovante (a
  regra degradada de sempre). Só não consegue negociar, porque não há como
  autorizar.
- **Quem não tinha não entra**: o login passa pelo backend. A tela de login diz
  "não foi possível entrar" até a API voltar.

O healthcheck do compose bate no `/saude` (TSK-1513), que confere o Django e o
banco sem sessão; antes era o `GET /api/catalogo`, que agora pede login.
