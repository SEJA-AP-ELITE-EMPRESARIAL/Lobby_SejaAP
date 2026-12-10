"""
O Eliteens de mentira, no loopback, para a suíte (TSK-1850).

Responde à rota da TSK-1849 como o contrato de lá: 201 `{id}` na venda nova, 200
com o mesmo id quando o `numero_venda` repete, 401 sem a `Chave` certa, 413 com
o corpo acima de 16 KB e 400 com CPF, RG ou endereço em `aluno`. O teste pode
trocar a resposta (`responde`) e a demora, e lê o que chegou em `recebidas`.

Fora do padrão `test*.py` de propósito: não tem teste, só ajuda.
"""
import http.server
import json
import threading
import time

from django.test import override_settings

CHAVE = "chave-do-eliteens-do-teste-0123456789abcdef"
CAMINHO = "/api/integracoes/lobby/pre-cadastros/"
MAX_CORPO = 16 * 1024


class _Eliteens(http.server.BaseHTTPRequestHandler):
    resposta = None  # (status, corpo) que vale para tudo, ou None
    demora = 0
    recebidas = []
    vendas = {}

    def _do_contrato(self, corpo):
        if self.path != CAMINHO:
            return 404, {"detail": "Not found."}
        if self.headers.get("Authorization") != f"Chave {CHAVE}":
            return 401, {"erro": "chave_invalida", "mensagem": "Chave da integração ausente ou errada."}
        if len(corpo) > MAX_CORPO:
            return 413, {"erro": "corpo_grande", "mensagem": "O corpo passa de 16 KB."}
        try:
            dados = json.loads(corpo)
        except ValueError:
            return 400, {"erro": "dados_invalidos", "mensagem": "Envie um objeto JSON.", "campos": {"corpo": "x"}}
        aluno = dados.get("aluno") if isinstance(dados, dict) else None
        proibidos = [k for k in (aluno or {}) if k.lower() in ("cpf", "rg") or k.lower().startswith("endereco")]
        if proibidos:
            return 400, {"erro": "dados_invalidos", "mensagem": "Confira os campos.", "campos": {"aluno": "proibido"}}
        numero = dados.get("numero_venda")
        if numero in type(self).vendas:
            return 200, {"id": type(self).vendas[numero]}
        type(self).vendas[numero] = len(type(self).vendas) + 1
        return 201, {"id": type(self).vendas[numero]}

    def do_POST(self):
        tamanho = int(self.headers.get("Content-Length") or 0)
        corpo = self.rfile.read(tamanho) if tamanho else b""
        try:
            json_recebido = json.loads(corpo)
        except ValueError:
            json_recebido = None
        type(self).recebidas.append({
            "metodo": self.command,
            "caminho": self.path,
            "cabecalhos": {k.lower(): v for k, v in self.headers.items()},
            "corpo": json_recebido,
            "tamanho": len(corpo),
        })
        if type(self).demora:
            time.sleep(type(self).demora)
        status, dados = type(self).resposta or self._do_contrato(corpo)
        bruto = dados if isinstance(dados, bytes) else json.dumps(dados).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(bruto)))
        if 300 <= status < 400:
            self.send_header("Location", "https://outro-lugar.exemplo.invalid/")
        self.end_headers()
        try:
            self.wfile.write(bruto)
        except BrokenPipeError:
            pass  # o lento: quem perguntou já desistiu

    do_GET = do_POST

    def log_message(self, *args):
        pass


class ComEliteensFalso:
    """Mixin de `TestCase`: o Eliteens falso no ar e o Lobby apontado para ele."""

    @classmethod
    def setUpClass(cls):
        super().setUpClass()
        cls.servidor = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _Eliteens)
        threading.Thread(target=cls.servidor.serve_forever, daemon=True).start()
        cls.url_do_eliteens = f"http://127.0.0.1:{cls.servidor.server_address[1]}"

    @classmethod
    def tearDownClass(cls):
        cls.servidor.shutdown()
        cls.servidor.server_close()
        super().tearDownClass()

    def setUp(self):
        super().setUp()
        _Eliteens.resposta = None
        _Eliteens.demora = 0
        _Eliteens.recebidas = []
        _Eliteens.vendas = {}
        configuracao = override_settings(ELITEENS_URL=self.url_do_eliteens, ELITEENS_INTEGRACAO_CHAVE=CHAVE)
        configuracao.enable()
        self.addCleanup(configuracao.disable)

    def responde(self, status, dados):
        """Troca a resposta do Eliteens, para todo POST, até o fim do teste (ou `None` para o contrato)."""
        _Eliteens.resposta = None if status is None else (status, dados)

    def demora(self, segundos):
        _Eliteens.demora = segundos

    @property
    def recebidas(self):
        return _Eliteens.recebidas
