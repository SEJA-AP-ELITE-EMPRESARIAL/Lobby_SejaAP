"""
O Eliteens de mentira para o e2e do Lobby (TSK-1850). Só a biblioteca padrão;
escuta só em 127.0.0.1. Quem fala com ele é o backend local (o navegador nunca
fala com o Eliteens).

Responde à rota da TSK-1849 como o contrato de lá:

- `POST /api/integracoes/lobby/pre-cadastros/` com `Authorization: Chave
  <CHAVE>`: 201 `{id}` na venda nova, 200 com o mesmo id quando o
  `numero_venda` repete; 401 sem a chave certa; 400 com CPF, RG ou endereço em
  `aluno`; 503 depois de `POST /_cair` (o Eliteens fora), até `POST /_voltar`;
  400 `dados_invalidos` depois de `POST /_recusar` (o dado recusado lá).

E portas para o teste olhar o que chegou, que o de verdade não tem:

- `GET /_recebidos` (JSON): cada POST, com o corpo e os cabeçalhos
  `authorization` e `user-agent`;
- `POST /_limpar`: esquece o que chegou e volta a responder normalmente.

Uso: python eliteens_falso.py <porta>.
"""
import json
import sys
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

# A mesma do `settings_e2e.py`. Inventada, só para o e2e.
CHAVE = "chave-do-eliteens-do-e2e-0123456789abcdef"
CAMINHO = "/api/integracoes/lobby/pre-cadastros/"

_trava = threading.Lock()
_recebidos = []
_vendas = {}
_estado = {"fora": False, "recusar": False}


class Eliteens(BaseHTTPRequestHandler):
    def _responder(self, status, corpo=None):
        bruto = b"" if corpo is None else json.dumps(corpo).encode()
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(bruto)))
        self.end_headers()
        if bruto:
            self.wfile.write(bruto)

    def do_GET(self):
        if self.path == "/_recebidos":
            with _trava:
                return self._responder(200, list(_recebidos))
        return self._responder(404, {"detail": "Not found."})

    def do_POST(self):
        tamanho = int(self.headers.get("Content-Length") or 0)
        corpo = self.rfile.read(tamanho) if tamanho else b""
        if self.path == "/_limpar":
            with _trava:
                _recebidos.clear()
                _vendas.clear()
                _estado["fora"] = False
                _estado["recusar"] = False
            return self._responder(204)
        if self.path in ("/_cair", "/_voltar"):
            _estado["fora"] = self.path == "/_cair"
            return self._responder(204)
        if self.path == "/_recusar":
            _estado["recusar"] = True
            return self._responder(204)
        if self.path != CAMINHO:
            return self._responder(404, {"detail": "Not found."})

        try:
            dados = json.loads(corpo)
        except ValueError:
            dados = None
        with _trava:
            _recebidos.append({
                "corpo": dados,
                "authorization": self.headers.get("Authorization"),
                "user-agent": self.headers.get("User-Agent"),
            })
        if _estado["fora"]:
            return self._responder(503, {"erro": "integracao_desligada", "mensagem": "Fora do ar."})
        if self.headers.get("Authorization") != f"Chave {CHAVE}":
            return self._responder(401, {"erro": "chave_invalida", "mensagem": "Chave ausente ou errada."})
        if _estado["recusar"]:
            return self._responder(400, {"erro": "dados_invalidos", "mensagem": "Confira os campos.",
                                         "campos": {"aluno.nascimento": "Fora da idade do Eliteens."}})
        aluno = dados.get("aluno") if isinstance(dados, dict) else None
        if not isinstance(aluno, dict) or any(
            k.lower() in ("cpf", "rg") or k.lower().startswith("endereco") for k in aluno
        ):
            return self._responder(400, {"erro": "dados_invalidos", "mensagem": "Confira os campos.",
                                         "campos": {"aluno": "x"}})
        numero = dados.get("numero_venda")
        with _trava:
            if numero in _vendas:
                return self._responder(200, {"id": _vendas[numero]})
            _vendas[numero] = len(_vendas) + 1
            return self._responder(201, {"id": _vendas[numero]})

    def log_message(self, formato, *args):
        sys.stderr.write("eliteens: " + formato % args + "\n")


if __name__ == "__main__":
    porta = int(sys.argv[1])
    servidor = ThreadingHTTPServer(("127.0.0.1", porta), Eliteens)
    print(f"Eliteens falso em http://127.0.0.1:{porta}", flush=True)
    servidor.serve_forever()
