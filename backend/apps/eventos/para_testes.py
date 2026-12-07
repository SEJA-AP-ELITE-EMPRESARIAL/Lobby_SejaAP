"""
A plataforma de eventos de mentira, no loopback, para a suíte (TSK-1763).

Responde com os corpos do contrato versionado (`backend/tests/contratos/eventos/`):
o 200 para o código `K7XM` e para o `TOKEN`, o 404 para o resto, o 401 sem a
chave certa e o 400 sem um, e só um, dos dois campos. O teste pode trocar a
resposta (`responde`) e a demora, e lê o que chegou em `recebidas`.

Fora do padrão `test*.py` de propósito: não tem teste, só ajuda.
"""
import http.server
import json
import threading
import time
from pathlib import Path

from django.conf import settings
from django.core.cache import cache, caches
from django.test import override_settings

CONTRATOS = Path(settings.BASE_DIR) / "tests" / "contratos" / "eventos"
CHAVE = "chave-de-integracao-do-teste-0123456789"
CODIGO = "K7XM"
TOKEN = "tk_Q2hhdmVEb0luZ3Jlc3NvRGVUZXN0ZQ"


def contrato(nome):
    return json.loads((CONTRATOS / f"{nome}.json").read_text(encoding="utf-8"))


class _Plataforma(http.server.BaseHTTPRequestHandler):
    resposta = None  # (status, corpo, cabeçalhos) que vale para tudo, ou None
    demora = 0
    recebidas = []

    def _do_contrato(self, corpo):
        if self.headers.get("Authorization") != f"Bearer {CHAVE}":
            return 401, contrato("erro_401"), {}
        try:
            dados = json.loads(corpo)
        except ValueError:
            dados = None
        campos = [k for k in ("token", "codigo") if isinstance(dados, dict) and isinstance(dados.get(k), str)]
        if len(campos) != 1 or len(dados) != 1:
            return 400, contrato("erro_400"), {}
        valor = dados[campos[0]]
        if campos[0] == "codigo":
            valor = valor.replace(" ", "").replace("-", "").upper()
            achou = valor == CODIGO
        else:
            achou = valor in (TOKEN, f"https://eventos.sejaap.com.br/ingresso/{TOKEN}")
        return (200, contrato("participante_200"), {}) if achou else (404, contrato("erro_404"), {})

    def do_POST(self):
        tamanho = int(self.headers.get("Content-Length") or 0)
        corpo = self.rfile.read(tamanho) if tamanho else b""
        type(self).recebidas.append({
            "metodo": self.command,
            "caminho": self.path,
            "cabecalhos": {k.lower(): v for k, v in self.headers.items()},
            "corpo": corpo,
        })
        if type(self).demora:
            time.sleep(type(self).demora)
        status, dados, extras = type(self).resposta or self._do_contrato(corpo)
        bruto = dados if isinstance(dados, bytes) else json.dumps(dados).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        for nome, valor in extras.items():
            self.send_header(nome, valor)
        self.send_header("Content-Length", str(len(bruto)))
        self.end_headers()
        try:
            self.wfile.write(bruto)
        except BrokenPipeError:
            pass  # o lento: quem perguntou já desistiu

    do_GET = do_POST

    def log_message(self, *args):
        pass


class ComPlataformaFalsa:
    """Mixin de `TestCase`: a plataforma falsa no ar e o Lobby apontado para ela."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.servidor = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Plataforma)
        threading.Thread(target=cls.servidor.serve_forever, daemon=True).start()
        cls.url = f"http://127.0.0.1:{cls.servidor.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.servidor.shutdown()
        cls.servidor.server_close()
        super().tearDownClass()

    def setUp(self):
        super().setUp()
        _Plataforma.resposta = None
        _Plataforma.demora = 0
        _Plataforma.recebidas = []
        cache.clear()
        caches["pendencias"].clear()
        configuracao = override_settings(EVENTOS_API_URL=self.url, LOBBY_INTEGRACAO_CHAVE=CHAVE)
        configuracao.enable()
        self.addCleanup(configuracao.disable)

    def responde(self, status, dados, **extras):
        """Troca a resposta da plataforma, para toda pergunta, até o fim do teste."""
        _Plataforma.resposta = (status, dados, extras)

    def demora(self, segundos):
        _Plataforma.demora = segundos

    @property
    def recebidas(self):
        return _Plataforma.recebidas
