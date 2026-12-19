"""Infinite black-and-white drawing canvas rendered with Atkinson dithering, built for Apple Pencil.

Services run from /home/user/workspace (the repo root). Conventions:

- Persistent state (anything written and read across runs -- cursors,
  caches, snapshots, user records): read and write it under ``DATA_DIR``
  (defined below), never a hardcoded ``data/.apps/dither/`` at the
  call site. ``DATA_DIR`` defaults to ``data/.apps/dither/`` but
  honors the ``DITHER_DATA_DIR`` env var, so an editing agent can point a
  throwaway instance at a *copy* of the data instead of the live store
  (see the update-app skill). Do NOT use ``Path(__file__)``-based
  paths for state -- the bug to avoid is one process writing to
  ``/home/user/workspace/data/.apps/...`` while another reads from
  ``/home/user/workspace/system/apps/<pkg>/data/...``.
- Static assets shipped alongside this file (templates, default
  configs, bundled JSON): ``Path(__file__).parent / "assets/..."`` is
  fine and is the right pattern.
- Listen port: bind ``PORT`` (defined below), which defaults to this
  app's assigned port but honors the ``DITHER_PORT`` env var, so
  an editing agent can boot a throwaway instance on a *spare* port
  alongside the live one (see the update-app skill). Never hardcode
  the port at the ``run_simple`` call.

This is a synchronous Flask app served by the threaded Werkzeug server.
The app owns its own browser origin (the forwarder routes
``http://dither.<workspace-host>/`` straight to this port), so it serves
at ``/`` and root-absolute URLs, cookies, and service workers all work
unmodified -- nothing rewrites anything. Use ``flask_sock`` if you need
WebSockets.
"""

import html
import json
import os
from pathlib import Path

from flask import Flask, Response, abort, jsonify, request, send_file

from dither.store import Invalid, NotFound, Store
from werkzeug.serving import run_simple

# Persistent state for this app lives under DATA_DIR. It defaults to
# ``data/.apps/dither/`` but is overridable via the ``DITHER_DATA_DIR`` env var
# so a throwaway instance can run against a *copy* of the data while editing --
# see the update-app skill. Always read/write state through DATA_DIR;
# never hardcode ``data/.apps/dither/`` at a call site, or the override is
# bypassed. A writing call site should ``DATA_DIR.mkdir(parents=True,
# exist_ok=True)`` before writing.
DATA_DIR = Path(os.environ.get("DITHER_DATA_DIR", "data/.apps/dither"))

# Listen port. Defaults to this app's assigned port but is overridable via
# the ``DITHER_PORT`` env var so an editing agent can boot a throwaway
# instance on a spare port next to the live one (see the update-app skill).
# Never hardcode the port at the ``run_simple`` call, or the override is bypassed.
PORT = int(os.environ.get("DITHER_PORT", "8085"))

# The browser-side modules the workspace shell builds and every app serves from
# its own origin: the app contract (how a page talks to the shell framing it) and
# the element context menu (the right-click menu whose last rows hand the
# clicked element to a chat). A module import is a fetch without cookies, which
# the forwarder refuses across origins, so they are served here rather than from
# the shell. Relative to the repo root the service runs from, like DATA_DIR.
SHELL_STATIC_MODULES_DIR = Path("system/apps/system_interface/imbue/system_interface/static/_static")
SHELL_STATIC_MODULE_NAMES = ('app_contract.js', 'context_menu.js')

# The script every page serves (keep it on every page): it connects the page to
# the shell, reports where the page is on the handshake so the shell can reopen
# this app's window at the same place, and installs the element context menu.
# A page visited outside the shell runs it harmlessly: nothing arrives, and the
# menu's Explain and Modify rows grey out.
SHELL_PAGE_SCRIPT = """<script type="module">
  import { connectToShell } from "/_static/app_contract.js";
  import { installElementContextMenu } from "/_static/context_menu.js";
  let handshake = null;
  const connection = connectToShell({
    onHandshake: (received) => {
      handshake = received;
      connection.location(location.pathname + location.search, document.title);
    },
  });
  installElementContextMenu({ connection, handshake: () => handshake });
</script>"""

app = Flask("dither", static_folder=None)
store = Store(DATA_DIR)


@app.errorhandler(NotFound)
def not_found(_error: NotFound) -> tuple[Response, int]:
    return jsonify(error="That drawing doesn't exist any more."), 404


@app.errorhandler(Invalid)
def invalid(error: Invalid) -> tuple[Response, int]:
    return jsonify(error=str(error)), 400


# ---- Drawings API -----------------------------------------------------------
@app.get("/api/drawings")
def list_drawings() -> Response:
    return jsonify(drawings=store.all())


@app.post("/api/drawings")
def create_drawing() -> tuple[Response, int]:
    body = request.get_json(silent=True) or {}
    return jsonify(store.create(body.get("name"), body.get("frame"))), 201


@app.get("/api/drawings/<drawing_id>")
def get_drawing(drawing_id: str) -> Response:
    return jsonify(store.get(drawing_id))


@app.patch("/api/drawings/<drawing_id>")
def update_drawing(drawing_id: str) -> Response:
    return jsonify(store.update(drawing_id, request.get_json(silent=True) or {}))


@app.delete("/api/drawings/<drawing_id>")
def delete_drawing(drawing_id: str) -> tuple[str, int]:
    store.delete(drawing_id)
    return "", 204


@app.get("/api/drawings/<drawing_id>/tiles")
def get_tiles(drawing_id: str) -> Response:
    return Response(store.tiles(drawing_id), mimetype="application/octet-stream")


@app.put("/api/drawings/<drawing_id>/tiles/<int(signed=True):tx>/<int(signed=True):ty>")
def put_tile(drawing_id: str, tx: int, ty: int) -> tuple[str, int]:
    store.put_tile(drawing_id, tx, ty, request.get_data())
    return "", 204


@app.delete("/api/drawings/<drawing_id>/tiles/<int(signed=True):tx>/<int(signed=True):ty>")
def delete_tile(drawing_id: str, tx: int, ty: int) -> tuple[str, int]:
    store.delete_tile(drawing_id, tx, ty)
    return "", 204


@app.put("/api/drawings/<drawing_id>/thumbnail.png")
def put_thumbnail(drawing_id: str) -> tuple[str, int]:
    store.put_thumbnail(drawing_id, request.get_data())
    return "", 204


@app.get("/api/drawings/<drawing_id>/thumbnail.png")
def get_thumbnail(drawing_id: str) -> Response:
    response = send_file(store.thumbnail_path(drawing_id).absolute(), mimetype="image/png")
    response.cache_control.no_cache = True
    return response


ASSETS = Path(__file__).parent / "assets"
APP_PAGE = ASSETS / "app.html"
STATIC_DIR = ASSETS / "static"
FONT_NAMES = ("geist.woff2",)
STATIC_TYPES = {".js": "text/javascript", ".css": "text/css", ".png": "image/png"}

# What iPadOS reads when Dither is added to the Home Screen.
WEB_MANIFEST = {
    "name": "Dither",
    "short_name": "Dither",
    "start_url": "/",
    "scope": "/",
    "display": "standalone",
    "background_color": "#ffffff",
    "theme_color": "#ffffff",
    "icons": [
        {"src": "/static/icon-192.png", "sizes": "192x192", "type": "image/png"},
        {"src": "/static/icon-512.png", "sizes": "512x512", "type": "image/png"},
    ],
}


def build_stamp() -> int:
    """When the app's own files last changed. Identifies the version the iPad is running."""
    files = [APP_PAGE, *STATIC_DIR.iterdir()]
    return int(max(f.stat().st_mtime for f in files if f.is_file()))


@app.route("/")
def index() -> Response:
    stamp = build_stamp()
    page = APP_PAGE.read_text().replace("</body>", SHELL_PAGE_SCRIPT + "</body>")
    # Every script and stylesheet URL names the version, so Safari can never keep
    # running an older copy after an update.
    for name in ("app.css", "dither.js", "app.js"):
        page = page.replace(f'/static/{name}"', f'/static/{name}?v={stamp}"')
    page = page.replace("{{BUILD}}", str(stamp))
    # Link previews need full addresses, so name this page and its preview picture
    # by the address the visitor used (the share gateway passes it through).
    scheme = request.headers.get("X-Forwarded-Proto", request.scheme)
    root = f"{scheme}://{request.host}"
    page = page.replace("{{PAGE_URL}}", html.escape(root + "/", quote=True))
    page = page.replace("{{SHARE_IMAGE}}", html.escape(f"{root}/static/share.png?v={stamp}", quote=True))
    response = Response(page, mimetype="text/html")
    response.cache_control.no_store = True
    return response


@app.route("/manifest.webmanifest")
def manifest() -> Response:
    return Response(json.dumps(WEB_MANIFEST), mimetype="application/manifest+json")


@app.route("/apple-touch-icon.png")
def apple_touch_icon() -> Response:
    return send_file((STATIC_DIR / "icon-180.png").absolute(), mimetype="image/png")


@app.route("/version")
def version() -> Response:
    response = jsonify(build=build_stamp())
    response.cache_control.no_store = True
    return response


@app.route("/static/<name>")
def static_file(name: str) -> Response:
    # The app's own scripts and stylesheet: a flat folder, served by exact name.
    path = STATIC_DIR / name
    if "/" in name or path.suffix not in STATIC_TYPES or not path.is_file():
        abort(404)
    response = send_file(path, mimetype=STATIC_TYPES[path.suffix])
    response.cache_control.no_cache = True
    return response


@app.route("/fonts/<name>")
def font(name: str) -> Response:
    # Fonts ship inside the app so it keeps its lettering offline on the iPad.
    if name not in FONT_NAMES:
        abort(404)
    response = send_file(ASSETS / "fonts" / name, mimetype="font/woff2")
    response.cache_control.max_age = 31536000
    return response


@app.route("/_static/<basename>")
def shell_module(basename: str) -> Response:
    # The two shell-built modules and nothing else: a name that is not one of
    # them is a 404, so this route can never read outside that directory.
    if basename not in SHELL_STATIC_MODULE_NAMES:
        abort(404)
    module_path = SHELL_STATIC_MODULES_DIR / basename
    if not module_path.is_file():
        abort(404)
    # Flask resolves a relative path against the app's own directory, not the cwd.
    return send_file(module_path.absolute(), mimetype="text/javascript")


@app.route("/health")
def health() -> Response:
    return Response('{"status": "ok"}', mimetype="application/json")


def main() -> None:
    run_simple(
        "127.0.0.1", PORT, app, threaded=True, use_reloader=False, use_debugger=False
    )


if __name__ == "__main__":
    main()
