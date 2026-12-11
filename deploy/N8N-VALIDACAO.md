# Validação da venda no n8n

Alteração proposta no fluxo **`Elite - Orquestrador`** (`9hJqeQFGo42GwZ6u`).

## Por que

O payload da venda é montado no navegador do consultor e postado **direto** no
webhook público. O webhook não valida nada. Até aqui, o cadeado na tela impedia
o clique, não a venda: bastava abrir o DevTools, mudar `valor_total` e postar.

Nenhuma mudança no Lobby resolve isso sozinha — o código roda na máquina de quem
se quer impedir. O Lobby agora **assina** os valores, mas a assinatura só serve
se alguém a conferir. Esse alguém é o n8n.

**Enquanto esta mudança não for aplicada, a brecha continua aberta.**

## Como o fluxo está hoje

```
Webhook - Recebe Onboarding   (POST, responseMode = responseNode)
  └→ Preparar Dados           (code — lê $input.first().json.body)
     └→ Execution Data
        └→ HTTP Request
           └→ Enriquecer e Classificar Segmento
              └→ Supabase - Criar Registro Onboarding
                 ├→ Expandir Sistemas → Switch → Omie | Conecta | D4Sign | Desconhecido
                 └→ Responder Recebido   (respondToWebhook)
```

Dois detalhes que condicionam a alteração:

1. **`Preparar Dados` lê `$input.first().json.body`** — ou seja, a saída do nó
   imediatamente anterior. Inserir qualquer coisa entre ele e o Webhook faz
   `.body` virar `undefined` e o fluxo quebra **em silêncio**.
2. **O webhook está em `responseNode`.** Todo caminho precisa chegar a um nó de
   resposta. Um ramo sem resposta deixa a requisição pendurada até o timeout, e
   o consultor vê "Falha de conexão ao enviar o cadastro" depois de esperar.

## O que o payload passou a trazer

| Campo | Conteúdo |
|---|---|
| `comprovante` | `"<uuid>.<hmac>"`, ou `null` se o Lobby não respondeu |
| `comprovante_valores` | o bloco exato que foi assinado — repasse como veio. Desde a TSK-1846 traz também o `cnpj` do contratante (só dígitos; `null` na PF), que **não** é assinado: serve para o Lobby recusar a venda com CNPJ de teste |
| `comprovante_erro` | `null`, ou o motivo de não ter comprovante |

## Passo 0 — credencial (não use `$env`)

Nesta instância, acesso a `$env` nas expressões está **bloqueado** (padrão do
n8n 2.26.8, e `N8N_BLOCK_ENV_ACCESS_IN_NODE` não está definido). Use uma
credencial, que é o padrão já adotado aqui (`Conecta Financeiro - x-sync-secret`,
`Easyflow-key`).

Credenciais → novo → **Header Auth**, nome `lobby-n8n-token`:

| Campo | Valor |
|---|---|
| Name | `Authorization` |
| Value | `Bearer <conteúdo de LOBBY_N8N_TOKEN>` |

O token está em `/opt/conecta/env/lobby.env` na prod.solucoes.

## Passo 1 — blindar o `Preparar Dados` (fazer ANTES de inserir qualquer nó)

Primeira linha do nó `Preparar Dados`:

```diff
- const body = $input.first().json.body;
+ const body = $('Webhook - Recebe Onboarding').first().json.body;
```

Referência explícita ao webhook, em vez de "o que veio antes". Passa a não
importar o que se insere no meio — o que é melhor mesmo sem esta alteração.

## Passo 2 — nó HTTP Request "Validar venda"

Entre `Webhook - Recebe Onboarding` e `Preparar Dados`:

| Campo | Valor |
|---|---|
| Method | `POST` |
| URL | `https://lobby.sejaap.com.br/api/venda/validar` |
| Authentication | Generic Credential → Header Auth → `lobby-n8n-token` |
| Send Body | ativado, JSON |
| Body (expressão) | `={{ { comprovante: $json.body.comprovante, valores: $json.body.comprovante_valores } }}` |
| Settings → On Error | **Continue (using regular output)** |

O "On Error: Continue" não é detalhe: se o Lobby estiver fora do ar, o fluxo tem
que seguir para o ramo de conferência, não morrer.

## Passo 3 — nó Switch "Resultado da validação"

Três saídas. A divisão importa: nem toda recusa tem a mesma gravidade.

| # | Saída | Condição | Vai para |
|---|---|---|---|
| 0 | **Aprovada** | `{{ $json.valido }}` é `true` | `Preparar Dados` |
| 1 | **Conferir** | `{{ $json.motivo }}` é `comprovante_ausente` **ou** `comprovante_expirado` **ou** `{{ $json.valido }}` está vazio | `Preparar Dados` **e** nó de notificação |
| 2 | **Bloquear** | qualquer outro caso (fallback) | notificação + `Respond to Webhook` |

`{{ $json.valido }}` vazio significa que o próprio HTTP falhou — o Lobby não
respondeu. É o mesmo caso de `comprovante_ausente`.

### Por que a saída 1 deixa a venda passar

Foi decisão de produto: consultor em campo não pode perder venda porque a
infraestrutura piscou. A venda entra normalmente e alguém confere depois.

### Por que a saída 2 bloqueia

`valores_adulterados`, `assinatura_invalida`, `comprovante_desconhecido` e
`comprovante_ja_usado` **não têm causa inocente**. O payload que chegou não é o
que o servidor assinou. Isso é alerta imediato, não fila.

O ramo precisa terminar num **Respond to Webhook** próprio, senão a requisição
fica pendurada (ver detalhe 2 lá em cima):

```text
respondWith: json
responseBody: ={{ { received: false, motivo: $json.motivo } }}
```

## A tabela de motivos

| `motivo` | Leitura | Ação |
|---|---|---|
| `comprovante_ausente` | O Lobby não respondeu no envio | Conferir o valor e seguir |
| `comprovante_expirado` | Mais de 15 min entre montar e enviar; costuma ser aba esquecida | Conferir e seguir |
| `comprovante_ja_usado` | O mesmo comprovante chegou duas vezes | Bloquear e investigar |
| `valores_adulterados` | **O payload não é o que foi assinado** | Bloquear e alertar |
| `assinatura_invalida` | Comprovante forjado | Bloquear e alertar |
| `comprovante_desconhecido` | Id que nunca foi emitido | Bloquear e alertar |
| `valores_invalidos` | Os valores nem têm a forma de uma venda — no Casais de Alta Performance, um valor fora dos dois fixos; no Eliteens, um pagamento que não fecha; desde a TSK-1846, em qualquer fluxo, um **CNPJ de teste** em qualquer lugar do corpo (vem com `detalhe`) | Bloquear e alertar |
| `elite_nao_confirmado` | Casais de Alta Performance: o valor do Elite Empresarial numa PJ (conferido na emissão ou, desde a TSK-1640, marcado à mão pelo consultor com o Conecta fora) que o Conecta, reconsultado agora, diz não ser cliente ativo | Bloquear e conferir o cliente no Conecta |

## Quando `valido` é `true`

```json
{
  "valido": true,
  "protocolo": "PRO-260806012345",
  "fluxo": "elite",
  "negociado": true,
  "autorizado_por": "gerente@sejaap.com.br",
  "papel": "gerente",
  "emitido_em": "2026-08-07T11:20:00-03:00"
}
```

`autorizado_por` é a resposta confiável para "quem liberou este desconto": vem
do servidor. O `edicao_autorizada` que já existe no payload continua lá, mas é
auditoria montada no cliente — **não confie nele.**

## Como testar sem fechar uma venda de verdade

Desde a TSK-1513 o comprovante pede a **sessão de quem vende**: entre no Lobby com
uma conta do Conecta (qualquer uma, sem papel serve) e copie o token da aba —
no console do navegador, `JSON.parse(sessionStorage.getItem('lobby.sessao')).token`.
Sem ele, o passo 1 responde 401. Para a venda negociada, o token de quem autoriza
(gerente ou diretoria) vai noutro cabeçalho, `X-Lobby-Autorizacao: Bearer <token
dele>`; é ele que vira o `autorizado_por`.

```bash
# 1. Emite um comprovante (venda a preço de tabela)
curl -s -X POST https://lobby.sejaap.com.br/api/venda/comprovante \
  -H 'Authorization: Bearer <SESSÃO>' \
  -H 'Content-Type: application/json' \
  -d '{"fluxo":"elite","categoria_id":"elite","produto_id":"pro",
       "negociado":false,"valor_total":155964,"valor_mensal":12997,
       "entrada":12997,"cronograma":[12997,12997,12997,12997,12997,12997,
       12997,12997,12997,12997,12997],"protocolo":"TESTE-1"}'

# 2. Valida — depois repita a MESMA chamada: tem que vir comprovante_ja_usado
curl -s -X POST https://lobby.sejaap.com.br/api/venda/validar \
  -H 'Authorization: Bearer <TOKEN>' -H 'Content-Type: application/json' \
  -d '{"comprovante":"<COMPROVANTE>","valores":{ ...o mesmo bloco... }}'
```

E tente emitir com valor abaixo da tabela (com a mesma `<SESSÃO>`, sem
`X-Lobby-Autorizacao`): tem que vir **422**, dizendo que precisa de autorização
de um gerente. Sem a sessão vem 401, e isso não testa a trava.

---

## À parte: o webhook da APN não faz nada

O fluxo `lobby-apn` é o **`My workflow 5`** (`4MLj6lPUuDY7TQUd`). Ele está ativo
e tem **exatamente um nó** — o Webhook, sem nenhuma ligação de saída. Pior: o
`httpMethod` não está definido, então vale o padrão **GET**, e o Lobby posta com
**POST**.

Ou seja: **venda de APN enviada pelo Lobby não chega a lugar nenhum hoje.**
Última alteração do fluxo em 31/07, bem antes desta migração — não é regressão
desta entrega.

Não faz sentido acrescentar validação num fluxo que ainda não existe. O
comprovante da APN já é emitido pelo Lobby e vai no payload; quando o fluxo for
construído, ele valida do mesmo jeito descrito acima, trocando o nome do nó de
webhook nas expressões.

---

## À parte: o fluxo do DH - Avaliação (TSK-1056)

O DH - Avaliação (o antigo Avaliações, sigla LBA) manda a venda para um webhook
próprio, `https://n8n.sejaap.com.br/webhook/2a894c98-b3f1-465f-8719-45706cad8f30`, desde 14/10/2026
(`DH_AVALIACAO_SEND_WEBHOOK_URL` no `index.html`). O fluxo dele valida como
descrito acima, com **uma conferência a mais**.

O payload traz os itens em dois lugares:

- `itens`, no topo — o JSON combinado (`modalidade`, `quantidade`,
  `valor_unitario`, `observacoes`);
- `comprovante_valores.itens` — os mesmos itens, sem as observações, que é o que
  o Lobby ASSINOU.

O `/api/venda/validar` confere só o segundo (é ele que vai em `valores`). Um POST
montado à mão, com um comprovante legítimo e outro `valor_unitario` no topo,
sai `valido: true`. É ali, no topo, que o valor fixo da diretoria pode ser
burlado. Então, no fluxo:

1. Fature a partir de `comprovante_valores.itens`; **ou**
2. antes de faturar, compare `itens` com `comprovante_valores.itens`, modalidade a
   modalidade (`quantidade` e `valor_unitario` iguais), e **bloqueie** quando
   divergirem — a saída 2, *Bloquear*, e não a 1, *Conferir*, que deixa a venda
   entrar. Divergência não tem causa inocente: o Lobby monta os dois blocos dos
   mesmos itens. É o `valores_adulterados` da tabela de motivos.

Venda que chega sem comprovante (o Lobby fora do ar no envio) segue pela saída
1, como nos outros fluxos, por decisão de produto: nesse caso nada foi
assinado, e a trava do valor fixo não tem como valer.

É o mesmo desenho do Elite com o `valor_total`. O que muda aqui é que o valor
unitário é digitado pelo consultor, salvo o que a diretoria fixou.

---

## À parte: o fluxo do Casais de Alta Performance (TSK-1622)

O Casais de Alta Performance manda a venda para um webhook próprio,
`https://n8n.sejaap.com.br/webhook/onboarding-cliente-casais`
(`CASAIS_SEND_WEBHOOK_URL` no `index.html`). O JSON, chave a chave, está no
README (*Integrações*, "Venda Casais de Alta Performance"). Em 25/11/2026 o fluxo
ainda não existia no n8n (preflight 500, GET "not registered"): ele precisa
estar ativo, em POST e com CORS para `https://lobby.sejaap.com.br`, antes do
deploy do Lobby (RUNBOOK, *Casais de Alta Performance*).

O valor é um de dois fixos: **R$ 39.997,00** (`tabela: "cheio"`) ou
**R$ 35.000,00** (`tabela: "elite"`, o do Elite Empresarial). Na PJ, quem decide
é o Conecta (o CNPJ é cliente ativo?) e, quando ele não responde (fora do ar,
lento, 429, 503, rede), o consultor, numa caixa que a tela mostra só nesse caso
(TSK-1640, desde 26/11/2026; a integração errada, como a chave recusada ou o 404
da rota, não abre a caixa); na PF, o consultor. O payload diz qual foi em
`elite_decidido_por`: `"conecta"`, `"consultor"` (PF) ou
`"consultor_sem_conecta"`. O fluxo valida como descrito acima, com o mesmo nó
"Validar venda" e o mesmo Switch, e mais isto:

1. **O que o Lobby assina** está em `comprovante_valores`: o `valor_total` e o
   bloco `casais` — `tipo_pessoa`, `documento` (o CNPJ na PJ; vazio na PF),
   `tabela` e `elite_conferido_no_conecta`. O `/api/venda/validar` confere só
   ele, e no Casais o `valido: true` **devolve o que foi assinado** (o bloco
   `casais`, igual ao do `comprovante_valores`) e, ao lado dele, o
   `elite_decidido_por` (TSK-1640; não é assinado: sai do `tipo_pessoa` e do
   `elite_conferido_no_conecta`):

   ```json
   { "valido": true, "fluxo": "casais", "protocolo": "CAP-261125112345",
     "valor_total": "35000.00",
     "casais": { "tipo_pessoa": "PJ", "documento": "22122190000152",
                 "tabela": "elite", "elite_conferido_no_conecta": true },
     "elite_decidido_por": "conecta",
     "negociado": false, "autorizado_por": null, "papel": null, "emitido_em": "…" }
   ```

   **Obrigatório, antes de faturar** (não é alternativa): o valor sai daqui
   (`valor_total`), e o contratante do topo tem de bater com o `casais`
   devolvido — `contratante.tipo_pessoa` com `casais.tipo_pessoa` e, na PJ, os
   dígitos de `contratante.documento` com `casais.documento`. Confira também
   `valor`, `tabela` e `elite_conferido_no_conecta` do topo. Divergiu,
   **bloqueie** (a saída 2, *Bloquear*): a tela monta os dois do mesmo estado,
   e o caso que isto fecha é real — um comprovante legítimo da PF a R$ 35.000
   (lá quem decide é o consultor) postado com o topo dizendo que quem contrata
   é uma PJ. O hash bate, porque o Lobby nunca vê o topo; só esta comparação o
   pega. Na PF o CPF não é assinado (o Lobby não o guarda: não decide o valor).

   Num nó IF logo depois da saída 0 (*Aprovada*), com o topo lido do webhook
   (`$('Webhook - …').first().json.body`, trocando pelo nome do nó do fluxo):

   ```text
   v = $json                       (a resposta do /api/venda/validar)
   b = $('Webhook - …').first().json.body
   Number(b.valor) === Number(v.valor_total)          ← o topo é número (35000); o Lobby devolve texto ("35000.00")
   b.tabela === v.casais.tabela
   b.elite_conferido_no_conecta === v.casais.elite_conferido_no_conecta
   b.contratante.tipo_pessoa === v.casais.tipo_pessoa
   e, se v.casais.tipo_pessoa === "PJ":
     b.contratante.documento.replace(/[^0-9A-Za-z]/g, '').toUpperCase() === v.casais.documento
                                                      ← sem pontuação e em maiúsculas: o CNPJ alfanumérico da Receita mantém as letras
   ```

   Tudo verdadeiro: fature (com o `valor_total`). Qualquer um falso: *Bloquear*.
   **Não** compare o `elite_decidido_por` do topo com o devolvido: ele sai do
   `tipo_pessoa` e do `elite_conferido_no_conecta`, que já estão aí, e uma aba
   aberta com o front de antes da TSK-1640 (ou uma volta de versão) manda a
   venda sem a chave — a comparação bloquearia uma venda legítima. Para decidir
   o aviso do item 3, leia o devolvido (`v.elite_decidido_por`).
2. **O Lobby já recusa** o que não pode passar: valor fora dos dois
   (`valores_invalidos`), o valor trocado num comprovante do cheio
   (`valores_adulterados`), o CNPJ trocado (`valores_adulterados`: o documento
   está no hash) e o Elite de uma PJ que o Conecta, reconsultado na validação,
   diz não ser ativa (`elite_nao_confirmado`) — o conferido na emissão e o
   marcado à mão. Com o Conecta sem resposta na hora da validação, vale a
   emissão: o Lobby só assina o Elite numa PJ com o Conecta dizendo "ativo" ou,
   marcado à mão, com ele sem resposta também para o servidor. Dentro da pausa
   depois de uma falha (60 s, ou o `Retry-After` do Conecta, até 1 h), o Lobby
   nem pergunta: a validação chega segundos depois do envio e, com o Conecta
   fora, quase sempre cai nela.
3. **O Elite marcado à mão numa PJ** (`tabela: "elite"`,
   `elite_conferido_no_conecta: false`, `elite_decidido_por:
   "consultor_sem_conecta"`) passa com `valido: true` quando o Conecta segue
   fora: é a decisão do dono (o consultor não perde a venda porque o Conecta
   caiu), e o `enviado_por` diz quem marcou. Ninguém conferiu o CNPJ — nem o
   Lobby, sem resposta na emissão e na validação (o item 2 só pega o "não" do
   Conecta passada a pausa). Não bloqueie; o controle desta venda é uma
   notificação para alguém conferir depois no Conecta se o CNPJ é cliente ativo
   do Elite Empresarial (se não for, o contrato era de R$ 39.997,00): com
   `v.casais.tipo_pessoa === "PJ"`, `v.casais.tabela === "elite"` e
   `v.elite_decidido_por === "consultor_sem_conecta"`. Com `tabela: "cheio"`, o
   `consultor_sem_conecta` também cobre o cheio que ninguém escolheu (a caixa
   nem apareceu); aí não há o que conferir.
4. **Venda sem comprovante** (o Lobby fora do ar no envio) segue pela saída 1,
   *Conferir*, como nos outros fluxos — e aqui a conferência tem um ponto a
   mais: com `contratante.tipo_pessoa: "PJ"` e `tabela: "elite"`, ninguém
   conferiu o CNPJ no Conecta. Confira se ele é cliente ativo do Elite
   Empresarial antes de faturar os R$ 35.000,00; se não for, o contrato é de
   R$ 39.997,00.

Na PF, `tabela: "elite"` com `elite_conferido_no_conecta: false` (e
`elite_decidido_por: "consultor"`) é o normal: quem marcou "paga o valor do
Elite Empresarial" foi o consultor (decisão do dono), e o `enviado_por` diz
quem.

## À parte: o fluxo do Eliteens (TSK-1840)

Desde a TSK-1850 o Eliteens tem webhook: o `ELITEENS_SEND_WEBHOOK_URL` do
`index.html` é o `onboarding-cliente-eliteens`. O JSON, chave a chave, está no
README (*Integrações*, "Venda Eliteens"); trocar o endereço é o RUNBOOK,
*Eliteens*. O pré-cadastro do aluno no Eliteens **não passa pelo n8n**: depois
do sucesso no webhook, o backend do Lobby o manda direto ao Eliteens (README,
"Pré-cadastro no Eliteens"); o fluxo não precisa cadastrar o aluno lá. A venda
que o fluxo bloqueia (`received: false`) não manda o pré-cadastro: se a
investigação a liberar, o aluno tem de ser cadastrado à mão no Eliteens (RUNBOOK,
*Eliteens*). Desde a TSK-1848 o
contratante é pessoa física ou empresa (`contratante.tipo_pessoa`, `"PF"` ou
`"PJ"`; na PJ o `cnpj` vem preenchido, o CPF, o RG e os dados civis vêm `null`,
e o `participante.responsavel` trazia o responsável pelo jovem): o fluxo tem de
aceitar os dois. O contratante não é assinado, e o comprovante é o mesmo nos
dois. Desde a TSK-1866, o `participante` é só `{nome, ficha_url,
ficha_expira_em, autorizacao_instagram}`, na PF e na PJ: o contrato que o fluxo
gera tem de levar o `ficha_url` (o link da ficha do participante, no Eliteens,
válido até `ficha_expira_em`) ao contratante, que por ele preenche os dados do
jovem e do responsável. O `ficha_url` não é assinado nem precisa ser conferido
aqui: o Lobby só manda a venda ao fluxo depois de reservá-lo, e quem confere o
token é o Eliteens. O fluxo valida como descrito acima, com o mesmo nó "Validar venda" e o
mesmo Switch, e mais isto:

1. **O que o Lobby assina** é o dinheiro, em `comprovante_valores`: o
   `valor_total` e o bloco `eliteens` — `modalidade`, `forma`, `qtd_parcelas` e
   `valor_parcela`. Pessoas, turma e datas não são assinadas. O valor é livre
   (o consultor digita, sem tabela e sem gerente), então o Lobby não confere o
   total contra preço nenhum: confere que o pagamento fecha. O `valido: true`
   **devolve o que foi assinado**:

   ```json
   { "valido": true, "fluxo": "eliteens", "protocolo": "ELT-261209312345",
     "valor_total": "6564.00",
     "eliteens": { "modalidade": "parcelada", "forma": "boleto",
                   "qtd_parcelas": 12, "valor_parcela": "547.00" },
     "negociado": false, "autorizado_por": null, "papel": null, "emitido_em": "…" }
   ```

   **Obrigatório, antes de faturar:** o `pagamento` do topo tem de bater com o
   devolvido. Divergiu, **bloqueie** (a saída 2, *Bloquear*): o topo é montado
   no navegador, e o Lobby nunca o vê. Num nó IF logo depois da saída 0
   (*Aprovada*):

   ```text
   v = $json                       (a resposta do /api/venda/validar)
   b = $('Webhook - …').first().json.body
   Number(b.pagamento.valor_total) === Number(v.valor_total)     ← o topo é número (6564); o Lobby devolve texto ("6564.00")
   b.pagamento.modalidade === v.eliteens.modalidade
   b.pagamento.forma === v.eliteens.forma
   b.pagamento.qtd_parcelas === v.eliteens.qtd_parcelas
   Number(b.pagamento.valor_parcela) === Number(v.eliteens.valor_parcela)
   b.id_venda === v.protocolo
   b.numero_contrato === v.protocolo
   ```

   Tudo verdadeiro: fature com os valores devolvidos. Qualquer um falso:
   *Bloquear*.
2. **O Lobby já recusa** o que não pode passar: o total zero ou negativo, o
   Pix parcelado, parcelas fora de 1 a 12, à vista com mais de uma parcela,
   parcelado com menos de duas e a parcela que não é o total ÷ parcelas (com
   R$ 0,01 de tolerância) são `valores_invalidos`, com o `detalhe`; o pagamento
   trocado num comprovante legítimo (outro total, outra forma, outras parcelas)
   é `valores_adulterados`. O Conecta não é perguntado.
3. **A divisão que não é exata:** `valor_parcela` é o total ÷ parcelas no
   centavo, e `valor_parcela × qtd_parcelas` pode diferir do `valor_total` em
   alguns centavos (R$ 1.000,00 em 3× = 3 de R$ 333,33). O JSON combinado não
   tem onde pôr a diferença: decida no fluxo em qual parcela ela fica (no
   cronograma do Elite, o Lobby a põe na última), e cobre o `valor_total`.
4. **Venda sem comprovante** (o Lobby fora do ar no envio) segue pela saída 1,
   *Conferir*, como nos outros fluxos: confira o valor e a forma de pagamento
   com o consultor (`enviado_por`) antes de faturar.

## À parte: a venda com CNPJ de teste (TSK-1846)

**Nada muda no n8n.** A venda com um CNPJ da lista de teste do Lobby (a mesma
do Conecta, TSK-1844; mora em `backend/apps/vendas/cnpjs_de_teste.py`) **não
sai do navegador**: nenhum dos seis webhooks de envio é chamado, nem o Pix. A
tela mostra o payload que teria saído, e acabou ali. O pré-cadastro do Eliteens
(TSK-1850), que vai pelo backend do Lobby e não passa pelo n8n, também não sai
(o README, *Venda com CNPJ de teste*).

Se uma chegar mesmo assim **com o CNPJ no `comprovante_valores`** (um POST
montado à mão com ele, ou o Casais de uma aba com a tela de antes do deploy,
pelo `casais.documento`), a validação a recusa como a qualquer venda que não
tem a forma de uma venda, **antes de olhar o comprovante** (sem ele, seria o
`comprovante_ausente`, que a saída 1 deixa passar):

```json
{ "valido": false, "motivo": "valores_invalidos",
  "detalhe": "CNPJ de teste: a venda de teste não sai do Lobby e não é processada." }
```

O Switch já manda o `valores_invalidos` para a saída 2, *Bloquear*. O Lobby
procura o CNPJ em **todo** o corpo (`comprovante_valores.cnpj`, que a tela manda
desde esta entrega sem assinar, e o `casais.documento`, que já ia), com ou sem
máscara. O comprovante, se veio, não é gasto, e nada é gravado.

**O que esta recusa não cobre**, porque o n8n só repassa o `comprovante_valores`
e não o compara com o topo do payload: o CNPJ de teste só no topo (um POST à
mão sem ele no bloco, ou Elite, APN, DH, DH - Avaliação e Eliteens de uma aba
com a tela de antes). Uma regra no n8n que recusasse o CNPJ do topo fecharia
isso, mas ficou fora desta entrega (que não muda o n8n); ver o README, *Venda
com CNPJ de teste*.

Para conferir (o mesmo token do passo 2; o CNPJ é um dos falsos da lista):

```bash
curl -s -X POST https://lobby.sejaap.com.br/api/venda/validar \
  -H 'Authorization: Bearer <TOKEN>' -H 'Content-Type: application/json' \
  -d '{"comprovante":null,"valores":{"fluxo":"elite","cnpj":"11111111100000"}}'
# → {"valido":false,"motivo":"valores_invalidos","detalhe":"CNPJ de teste: …"}
```
