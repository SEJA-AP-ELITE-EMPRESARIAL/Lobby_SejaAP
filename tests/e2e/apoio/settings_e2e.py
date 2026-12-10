"""
Settings do backend no e2e do Lobby (TSK-1520, TSK-1622): os de sempre, isolados.

O `config/settings.py` lê o `backend/.env`, que numa máquina de desenvolvimento
pode apontar para o Postgres e o Conecta de PRODUÇÃO e trazer o DSN do
GlitchTip. O `load_dotenv` não sobrescreve o que já está no ambiente, então tudo
que importa é fixado AQUI, antes de importar o settings: banco SQLite numa pasta
descartável, sem Redis (cache local), sem n8n, sem Omie, sem GlitchTip, sem a
integração do Conecta, o login central apontado para o Conecta falso em
127.0.0.1, a Plataforma de Eventos para a falsa (TSK-1763) e o Eliteens para o
falso (TSK-1850). O `rodar-e2e.sh` é quem passa `E2E_BANCO`, `E2E_CONECTA`,
`E2E_EVENTOS` e `E2E_ELITEENS`.

O `LOBBY_N8N_TOKEN` é um de mentira (`N8N_DO_E2E`): é com ele que o e2e do Casais
faz o papel do n8n e chama o `/api/venda/validar` com o comprovante da venda.
"""
import os

N8N_DO_E2E = "token-do-n8n-do-e2e"

_conecta = os.environ["E2E_CONECTA"]
if not _conecta.startswith("http://127.0.0.1:"):
    raise SystemExit(f"E2E_CONECTA tem de ser o Conecta falso em 127.0.0.1, não {_conecta!r}")
# A Plataforma de Eventos falsa (TSK-1763), com a chave de mentira dela.
_eventos = os.environ["E2E_EVENTOS"]
if not _eventos.startswith("http://127.0.0.1:"):
    raise SystemExit(f"E2E_EVENTOS tem de ser a plataforma falsa em 127.0.0.1, não {_eventos!r}")

# O Eliteens falso (TSK-1850), com a chave de mentira dele.
_eliteens = os.environ["E2E_ELITEENS"]
if not _eliteens.startswith("http://127.0.0.1:"):
    raise SystemExit(f"E2E_ELITEENS tem de ser o Eliteens falso em 127.0.0.1, não {_eliteens!r}")

os.environ.update(
    DATABASE_URL="",
    LOBBY_DB_NAME="",
    DB_NAME="",
    LOBBY_REDIS_URL="",
    LOBBY_N8N_TOKEN=N8N_DO_E2E,
    LOBBY_METRICS_TOKEN="",
    OMIE_APP_KEY="",
    OMIE_APP_SECRET="",
    CONECTA_ASSERCAO_CHAVES="",
    SENTRY_DSN="",
    DJANGO_DEBUG="true",
    DJANGO_ALLOWED_HOSTS="127.0.0.1,localhost",
    SECURE_SSL_REDIRECT="false",
    AUTH_CENTRAL_ATIVO="true",
    IDENTIDADE_URL=_conecta,
    IDENTIDADE_APP_KEY="AppKey lobby:chave-do-e2e",
    IDENTIDADE_TIMEOUT="2",
    EVENTOS_API_URL=_eventos,
    LOBBY_INTEGRACAO_CHAVE="chave-de-integracao-do-e2e-0123456789",
    ELITEENS_URL=_eliteens,
    ELITEENS_INTEGRACAO_CHAVE="chave-do-eliteens-do-e2e-0123456789abcdef",
)

from config.settings import *  # noqa: E402,F401,F403

DATABASES = {
    "default": {"ENGINE": "django.db.backends.sqlite3", "NAME": os.environ["E2E_BANCO"]}
}
