"""Static dev server (127.0.0.1, port from argv, default 8737) that tells the browser never to
cache, so edited modules always load. Dev pages may also save results into dev/media (local,
not in git) with PUT /dev/media/<name>."""
import http.server, functools, os, sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
MEDIA = os.path.join(ROOT, 'dev', 'media')

class NoCache(http.server.SimpleHTTPRequestHandler):
    def end_headers(self):
        self.send_header('Cache-Control', 'no-store')
        super().end_headers()

    def do_PUT(self):
        name = self.path.split('?')[0]
        if not name.startswith('/dev/media/') or '/' in name[len('/dev/media/'):] or '..' in name:
            self.send_error(403)
            return
        n = int(self.headers.get('Content-Length', 0))
        with open(os.path.join(MEDIA, name[len('/dev/media/'):]), 'wb') as f:
            f.write(self.rfile.read(n))
        self.send_response(204)
        self.end_headers()

if __name__ == '__main__':
    handler = functools.partial(NoCache, directory=ROOT)
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8737
    http.server.ThreadingHTTPServer(('127.0.0.1', port), handler).serve_forever()
