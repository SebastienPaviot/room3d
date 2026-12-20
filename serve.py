"""Petit serveur local : python serve.py [port] [--lan]
Par defaut, accessible depuis ce PC seulement. --lan l'ouvre au reseau local (telephone)."""
import sys, os
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
os.chdir(os.path.dirname(os.path.abspath(__file__)))
class H(SimpleHTTPRequestHandler):
    extensions_map = {**SimpleHTTPRequestHandler.extensions_map, '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.onnx': 'application/octet-stream'}
    def end_headers(self):
        # Isolation : autorise le calcul sur plusieurs coeurs (WebAssembly multithread).
        self.send_header('Cross-Origin-Opener-Policy', 'same-origin'); self.send_header('Cross-Origin-Embedder-Policy', 'require-corp')
        self.send_header('Cache-Control', 'no-cache'); super().end_headers()
args = [a for a in sys.argv[1:] if a != '--lan']; port = int(args[0]) if args else 8791
host = '0.0.0.0' if '--lan' in sys.argv else '127.0.0.1'
print(f'http://localhost:{port}', flush=True); ThreadingHTTPServer((host, port), H).serve_forever()
