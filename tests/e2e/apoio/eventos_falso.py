"""
Plataforma de Eventos de mentira para o e2e do Lobby (TSK-1763). Só a biblioteca
padrão; escuta só em 127.0.0.1.

Responde à rota da TSK-1762 como o contrato versionado em
`backend/tests/contratos/eventos/`:

- `POST /api/integracoes/lobby/participante/` com `Authorization: Bearer
  <CHAVE>`: o 200 de `participante_200.json` para o código `K7XM` (maiúscula
  ou minúscula, com espaço ou hífen) e para o `TOKEN` (cru ou no link do
  ingresso); 404 para o resto; 401 sem a chave; 400 sem um, e só um, dos dois;
  503 depois de `POST /_cair` (a plataforma fora), até `POST /_voltar`.

E portas para o teste olhar o que chegou, que a de verdade não tem:

- `GET /_consultas` (JSON): o campo de cada pergunta (`token` ou `codigo`) e se
  a chave veio certa — nunca o valor;
- `POST /_consultas/limpar`, `POST /_cair` e `POST /_voltar`.

Uso: python eventos_falso.py <porta>.
"""
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

CONTRATOS = Path(__file__).resolve().parents[3] / "backend" / "tests" / "contratos" / "eventos"
# A mesma do `settings_e2e.py`. Inventada, só para o e2e.
CHAVE = "chave-de-integracao-do-e2e-0123456789"
CODIGO = "K7XM"
TOKEN = "tk_RTJFRG9Mb2JieURhVHNrMTc2Mw"
CAMINHO = "/api/integracoes/lobby/participante/"

_trava = threading.Lock()
_consultas = []
_estado = {"fora": False}


def _contrato(nome):
    return json.loads((CONTRATOS / f"{nome}.json").read_text(encoding="utf-8"))


class Plataforma(BaseHTTPRequestHandler):
    def _responder(self, status, corpo=None):
        bruto = b"" if corpo is None else json.dumps(corpo).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(bruto)))
        self.end_headers()
        if bruto:
            self.wfile.write(bruto)

    def do_GET(self):
        if self.path == "/_consultas":
            with _trava:
                return self._responder(200, list(_consultas))
        return self._responder(404, _contrato("erro_404"))

    def do_POST(self):
        tamanho = int(self.headers.get("Content-Length") or 0)
        corpo = self.rfile.read(tamanho) if tamanho else b""
        if self.path == "/_consultas/limpar":
            with _trava:
                _consultas.clear()
            return self._responder(204)
        if self.path in ("/_cair", "/_voltar"):
            _estado["fora"] = self.path == "/_cair"
            return self._responder(204)
        if self.path != CAMINHO:
            return self._responder(404, _contrato("erro_404"))

        autorizado = self.headers.get("Authorization") == f"Bearer {CHAVE}"
        try:
            dados = json.loads(corpo)
        except ValueError:
            dados = None
        campos = [k for k in ("token", "codigo") if isinstance(dados, dict) and isinstance(dados.get(k), str)]
        with _trava:
            _consultas.append({"campo": campos[0] if len(campos) == 1 else None, "autorizado": autorizado})
        if _estado["fora"]:
            return self._responder(503, {"erro": "indisponivel", "mensagem": "Fora do ar."})
        if not autorizado:
            return self._responder(401, _contrato("erro_401"))
        if len(campos) != 1 or len(dados) != 1:
            return self._responder(400, _contrato("erro_400"))
        valor = dados[campos[0]]
        if campos[0] == "codigo":
            achou = valor.replace(" ", "").replace("-", "").upper() == CODIGO
        else:
            achou = valor in (TOKEN, f"https://eventos.sejaap.com.br/ingresso/{TOKEN}")
        if achou:
            return self._responder(200, _contrato("participante_200"))
        return self._responder(404, _contrato("erro_404"))

    def log_message(self, formato, *args):
        sys.stderr.write("eventos: " + formato % args + "\n")


if __name__ == "__main__":
    porta = int(sys.argv[1])
    servidor = ThreadingHTTPServer(("127.0.0.1", porta), Plataforma)
    print(f"plataforma de eventos falsa em http://127.0.0.1:{porta}", flush=True)
    servidor.serve_forever()
