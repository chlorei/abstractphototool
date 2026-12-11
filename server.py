"""Local launcher: serves the app and the photos in the folder that contains it.

Listens on 127.0.0.1 only and never modifies the photos. Resized copies are
cached in a temporary folder. Projects are saved in `projects/`, one folder each;
finished images go to `exports/` next to the photos. Uses macOS `sips` for
resizing and HEIC; without it the original files are served and the browser
decodes them.
"""
import hashlib
import json
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

APP = Path(__file__).resolve().parent
PHOTOS = APP.parent
PROJECTS = APP / "projects"
EXPORTS = PHOTOS / "exports"
CACHE = Path(tempfile.gettempdir()) / "carousel-collage-cache"
TYPES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png",
         ".webp": "image/webp", ".heic": "image/heic", ".heif": "image/heif"}
SIZES = {"thumb": 240, "photo": 2400}
SIPS = shutil.which("sips")
PAGE = APP / "dist"  # the built page, see package.json
LISTS = {"/api/styles": APP / "styles.json",  # the user's own styles
         "/api/taste": APP / "taste.json"}    # variants they liked
FEED = APP / "feed"  # earlier posts for the feed preview, newest name last
TRASH = shutil.which("trash")
MAX_BODY = 40_000_000
MAX_IMAGE = 400_000_000  # an eight-slide panorama as PNG is large
slots = threading.Semaphore(6)  # sips processes at once


def list_photos():
    files = [p for p in PHOTOS.iterdir()
             if p.is_file() and p.suffix.lower() in TYPES and not p.name.startswith(".")]
    return sorted(files, key=lambda p: p.name.lower())


def resized(path, size):
    """JPEG copy of `path`, or None if it cannot be made."""
    if not SIPS:
        return None
    key = f"{path}:{path.stat().st_mtime_ns}:{size}"
    out = CACHE / (hashlib.sha1(key.encode()).hexdigest() + ".jpg")
    if out.exists():
        return out
    CACHE.mkdir(exist_ok=True)
    part = out.with_name(f"{out.stem}-{threading.get_ident()}.part.jpg")
    with slots:
        done = subprocess.run(
            [SIPS, "-s", "format", "jpeg", "-s", "formatOptions", "90",
             "-Z", str(size), str(path), "--out", str(part)], capture_output=True)
    if done.returncode or not part.exists():
        return None
    part.replace(out)
    return out


def list_projects():
    found = []
    for folder in PROJECTS.glob("*/project.json"):
        try:
            data = json.loads(folder.read_text("utf-8"))
        except (OSError, ValueError):
            continue  # one damaged project must not hide the others
        found.append({"id": folder.parent.name, "name": data.get("name", "Untitled"),
                      "photos": len(data.get("photos", [])),
                      "updated": folder.stat().st_mtime,
                      "preview": (folder.parent / "preview.jpg").exists()})
    return sorted(found, key=lambda p: -p["updated"])


def write(path, body):
    """Write through a temporary file, so a crash cannot leave half a project."""
    path.parent.mkdir(parents=True, exist_ok=True)
    part = path.with_name(f".{path.name}.{threading.get_ident()}.part")
    part.write_bytes(body)
    part.replace(path)


def project_file(path):
    """Map /api/projects/<id>[/preview.jpg | /photos/<hash>.jpg] to a file, or None."""
    m = re.fullmatch(r"/api/projects/([a-z0-9]{4,40})(?:/(preview\.jpg|photos/[a-f0-9]{8,64}\.jpg))?", path)
    return PROJECTS / m[1] / (m[2] or "project.json") if m else None


def export_folder(query):
    """Folder for a project's finished images, or None if the name is unsafe."""
    name = query.get("project", [""])[0]
    if not name or name.startswith(".") or re.search(r"[/\\:\x00-\x1f]", name):
        return None
    return EXPORTS / name


def next_version(folder):
    """Every save gets the next number, so earlier ones are never replaced."""
    found = [re.match(r"v(\d+) ", p.name) for p in folder.glob("v*")]
    return max((int(m[1]) for m in found if m), default=0) + 1


def feed_file(path):
    m = re.fullmatch(r"/api/feed/(\d{1,16}\.jpg)", path)
    return FEED / m[1] if m else None


def discard(path, bin_):
    """Deleted things stay recoverable: macOS Trash, else a hidden folder."""
    if not TRASH or subprocess.run([TRASH, str(path)], capture_output=True).returncode:
        bin_.mkdir(exist_ok=True)
        path.rename(bin_ / f"{int(time.time())}-{path.name}")


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(PAGE), **kwargs)

    def do_GET(self):
        if not self.local():
            return self.send_error(403)
        url = urlparse(self.path)
        if url.path == "/api/projects":
            return self.reply(json.dumps({"app": str(APP), "projects": list_projects()}).encode(),
                              "application/json")
        if url.path in LISTS:
            file = LISTS[url.path]
            return self.reply(file.read_bytes() if file.is_file() else b"[]", "application/json")
        if url.path == "/api/feed":
            posts = sorted(FEED.glob("*.jpg"), key=lambda p: int(p.stem) if p.stem.isdigit() else 0)
            return self.reply(json.dumps({"posts": [p.name for p in reversed(posts)]}).encode(), "application/json")
        if url.path == "/api/exports":
            folder = export_folder(parse_qs(url.query))
            if not folder:
                return self.send_error(400)
            return self.reply(json.dumps({"version": next_version(folder)}).encode(), "application/json")
        if url.path.startswith("/api/projects/"):
            file = project_file(url.path)
            if not file or not file.is_file():
                return self.send_error(404)
            return self.reply(file.read_bytes(),
                              "image/jpeg" if file.suffix == ".jpg" else "application/json")
        if url.path == "/api/photos":
            names = [p.name for p in list_photos()]
            return self.reply(json.dumps({"folder": PHOTOS.name, "photos": names}).encode(),
                              "application/json")
        kind = url.path.removeprefix("/api/")
        if kind in SIZES:
            name = parse_qs(url.query).get("name", [""])[0]
            # Only names from the listing are accepted, so paths cannot escape.
            path = next((p for p in list_photos() if p.name == name), None)
            if not path:
                return self.send_error(404)
            copy = resized(path, SIZES[kind])
            return self.reply((copy or path).read_bytes(),
                              "image/jpeg" if copy else TYPES[path.suffix.lower()])
        return super().do_GET()

    def local(self):
        """Refuse other host names and origins, so no website can reach this server."""
        host = self.headers.get("Host", "")
        origin = self.headers.get("Origin")
        return host.split(":")[0] in ("127.0.0.1", "localhost") and origin in (None, f"http://{host}")

    def save_export(self, query):
        folder, name = export_folder(query), query.get("file", [""])[0]
        size = int(self.headers.get("Content-Length") or 0)
        if not self.local() or not folder or not re.fullmatch(r"v\d+ (слайд \d+( (фото|вариант|слой) \d+[\w -]{0,40})?|панорама)\.(png|jpg)|v\d+ видео (слайд \d+|проезд)\.mp4", name):
            return self.send_error(403)
        if not 0 < size <= MAX_IMAGE:
            return self.send_error(413)
        body = self.rfile.read(size)
        if len(body) != size:
            return self.send_error(400)
        if (folder / name).exists():
            return self.send_error(409)
        write(folder / name, body)
        self.reply(b"{}", "application/json")

    def reveal_export(self, query):
        """Show a project's images in Finder, with the newest save selected."""
        folder = export_folder(query)
        if not self.local() or not folder:
            return self.send_error(403)
        if not folder.is_dir():
            return self.send_error(404)
        last = sorted(folder.glob(f"v{next_version(folder) - 1:02d} *"))
        done = subprocess.run(["open", "-R", *map(str, last)] if last else ["open", str(folder)],
                              capture_output=True)
        if done.returncode:
            return self.send_error(500)
        self.reply(b"{}", "application/json")

    def do_PUT(self):
        url = urlparse(self.path)
        if url.path == "/api/exports":
            return self.save_export(parse_qs(url.query))
        file = LISTS.get(url.path) or feed_file(url.path) or project_file(url.path)
        size = int(self.headers.get("Content-Length") or 0)
        if not self.local() or not file:
            return self.send_error(403)
        if not 0 < size <= MAX_BODY:
            return self.send_error(413)
        body = self.rfile.read(size)
        if file.suffix == ".json":
            try:
                json.loads(body)
            except ValueError:
                return self.send_error(400)
        write(file, body)
        self.reply(b"{}", "application/json")

    def do_POST(self):
        """Copy a project: /api/projects/<id>/copy?to=<new id>&name=<name>"""
        url = urlparse(self.path)
        query = parse_qs(url.query)
        if url.path == "/api/exports/reveal":
            return self.reveal_export(query)
        src = project_file(url.path.removesuffix("/copy"))
        dst = project_file("/api/projects/" + query.get("to", [""])[0])
        if not self.local() or not url.path.endswith("/copy") or not src or not dst:
            return self.send_error(403)
        if not src.is_file() or dst.parent.exists():
            return self.send_error(409)
        shutil.copytree(src.parent, dst.parent)
        data = json.loads(dst.read_text("utf-8"))
        data["name"] = query.get("name", [data.get("name", "Untitled")])[0]
        write(dst, json.dumps(data, ensure_ascii=False).encode())
        self.reply(b"{}", "application/json")

    def do_DELETE(self):
        path = urlparse(self.path).path
        post = feed_file(path)
        if post and self.local() and post.is_file():
            discard(post, FEED / ".deleted")
            return self.reply(b"{}", "application/json")
        file = project_file(path)
        if not self.local() or not file or file.name != "project.json":
            return self.send_error(403)
        if not file.is_file():
            return self.send_error(404)
        discard(file.parent, PROJECTS / ".deleted")
        self.reply(b"{}", "application/json")

    def reply(self, body, content_type):
        self.send_response(200)
        self.send_header("Content-Type", content_type)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


class Server(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        # A closed tab drops its connections mid-download; that is not an error.
        if not isinstance(sys.exc_info()[1], ConnectionError):
            super().handle_error(request, client_address)


def already_running(port):
    try:
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/projects", timeout=2) as res:
            return json.load(res).get("app") == str(APP)
    except (OSError, ValueError, AttributeError):
        return False


def main():
    for port in range(8123, 8143):
        try:
            server = Server(("127.0.0.1", port), Handler)
            break
        except OSError:
            if already_running(port):
                print("Студия уже запущена, открываю.")
                if "--no-open" not in sys.argv:
                    webbrowser.open(f"http://127.0.0.1:{port}/")
                return
    else:
        sys.exit("Нет свободного порта от 8123 до 8142.")
    url = f"http://127.0.0.1:{port}/"
    print(f"Студия: {url}\nФото из папки: {PHOTOS}\nЧтобы выключить, закрой это окно.", flush=True)
    if "--no-open" not in sys.argv:
        webbrowser.open(url)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
