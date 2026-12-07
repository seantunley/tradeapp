"""Serve the prototype folder with caching off, so the browser never shows stale CSS or JS.
Usage: python tools/serve.py <folder> <port> [host]   (host defaults to 127.0.0.1; use 0.0.0.0 only to test from a phone on your own network)"""
import sys, functools, http.server
root, port = sys.argv[1], int(sys.argv[2])
host = sys.argv[3] if len(sys.argv) > 3 else "127.0.0.1"
class H(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()
http.server.ThreadingHTTPServer((host, port), functools.partial(H, directory=root)).serve_forever()
