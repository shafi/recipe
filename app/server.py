import feedback
from social import Social, Invalid
from agent import rpc
from sharing import REGISTRY, attach_links
from favorites import preference, prepare, visible
from personal import Tokens
from identity import Identity, attribute
from pathlib import Path
import gzip, io, time
import base64, hashlib, hmac, json, os, re, ssl, threading, urllib.request, uuid
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.error import HTTPError
from urllib.parse import unquote
from imports import mac, clip

ctx = ssl.create_default_context(cafile=os.getenv("CA", "/secret/ca.crt"))
url = os.getenv("ES", "https://localhost:9200") + "/family-recipes/"
slots = threading.BoundedSemaphore(6)


def es(path, data=None, method=None):
    return request_index(url, os.environ["API_KEY"], path, data, method)


def token_index(path, data=None, method=None):
    base = os.getenv("ES", "https://localhost:9200") + "/saffron-tokens/"
    key = Path("/secret/TOKEN_API_KEY")
    return request_index(
        base,
        key.read_text().strip() if key.is_file() else os.environ["TOKEN_API_KEY"],
        path,
        data,
        method,
    )


tokens = Tokens(token_index)


def request_index(url, key, path, data, method):
    body = json.dumps(data, ensure_ascii=False).encode() if data is not None else None
    req = urllib.request.Request(
        url + path,
        body,
        {
            "Authorization": "ApiKey " + key,
            "Content-Type": "application/json",
        },
        method=method,
    )
    return json.load(urllib.request.urlopen(req, timeout=45, context=ctx))


def log_index(path, data=None, method=None):
    base = os.getenv("ES", "https://localhost:9200") + "/saffron-logs/"
    return request_index(
        base, Path("/secret/LOG_API_KEY").read_text().strip(), path, data, method
    )


social = Social(log_index, es)


def validate(r):
    r.pop("shareSlug", None)
    if (
        r.get("kind") not in ("recipe", "meal", "grocery", "pantry")
        or not str(r.get("title") or "").strip()
    ):
        raise ValueError()
    if not isinstance(r.get("title"), str):
        raise ValueError()
    if "photo" in r:
        r["hasPhoto"] = bool(r["photo"])
    if len(json.dumps(r)) > 12000000:
        raise ValueError()
    return r


def restore(body, user):
    items = (
        json.loads(body)
        if body.lstrip().startswith(b"[")
        else (dict(r, kind="recipe") for r in mac(bytes(body)))
    )
    added = skipped = 0
    for item in items:
        if item.get("kind") in ("social", "socialPhoto"):
            skipped += 1
            continue
        attribute(item, user, False)
        prepare(item, user, True)
        ident = (
            item.pop("id", None)
            or hashlib.sha256(json.dumps(item, sort_keys=True).encode()).hexdigest()
        )
        try:
            if not isinstance(ident, str) or not re.fullmatch("[a-f0-9]{32,64}", ident):
                raise ValueError()
            es("_create/" + ident, validate(attribute(item, user, True)), "PUT")
            added += 1
            last, last_kind = ident, item["kind"]
        except HTTPError as e:
            if e.code != 409:
                raise
            skipped += 1
        except ValueError:
            skipped += 1
    if not added + skipped:
        raise ValueError()
    if added:
        # Wait for a searchable refresh without granting index management privileges.
        es(
            "_update/" + last + "?refresh=true",
            {"doc": {"kind": last_kind}, "detect_noop": False},
        )
    return dict(added=added, skipped=skipped)


def search(q, backup=False):
    result = []
    query = (
        {
            "multi_match": {
                "query": q,
                "fields": [
                    "title^4",
                    "ingredients^2",
                    "tags^3",
                    "labels^3",
                    "notes",
                    "steps",
                ],
                "fuzziness": "AUTO",
                "operator": "and",
            }
        }
        if q
        else {"match_all": {}}
    )
    while True:
        opts = dict(
            query={
                "bool": {"must": [query], "must_not": [{"ids": {"values": [REGISTRY]}}]}
            },
            size=100 if backup else 500,
            _source=True if backup else {"excludes": ["photo"]},
            sort=["_doc"],
        )
        if result:
            opts["from"] = len(result)
        hits = es("_search", opts)["hits"]["hits"]
        result.extend(dict(h["_source"], id=h["_id"]) for h in hits)
        if len(hits) < opts["size"]:
            break
    return result


uploads = {}
upload_lock = threading.Lock()


def chunk(path, body):
    _, _, target, token, position, last = path.split("/")
    now = time.monotonic()
    with upload_lock:
        for key in list(uploads):
            if now - uploads[key][0] > 120:
                del uploads[key]
        if position == "0":
            if len(uploads) >= 10:
                del uploads[min(uploads, key=lambda k: uploads[k][0])]
            uploads[token] = (now, bytearray())
        _, buf = uploads[token]
        if (
            len(buf) != int(position)
            or len(body) > 32768
            or len(buf) + len(body) > 96000000
            or sum(len(v[1]) for v in uploads.values()) + len(body) > 192000000
        ):
            raise ValueError()
        buf.extend(body)
        if last == "1":
            del uploads[token]
            return "/" + target, buf
        uploads[token] = (now, buf)
        return None, None


class App(BaseHTTPRequestHandler):
    timeout = 30

    def log_message(self, *args):
        pass

    def redirect(self, location, *cookies):
        self.send_response(303)
        self.send_header("Location", location)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Length", "0")
        for value in cookies:
            self.send_header("Set-Cookie", value)
        self.end_headers()

    def send(
        self, data, status=200, mime="application/json", challenge=False, cookies=()
    ):
        if not isinstance(data, bytes):
            data = json.dumps(data).encode()
        self.send_response(status)
        if challenge == "bearer":
            self.send_header("WWW-Authenticate", 'Bearer realm="Saffron"')
        for value in cookies:
            self.send_header("Set-Cookie", value)
        self.send_header("Referrer-Policy", "no-referrer")
        self.send_header("Content-Type", mime)
        self.send_header("Cache-Control", "no-store")
        self.send_header("Content-Length", str(len(data)))
        self.send_header(
            "Content-Security-Policy",
            "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'",
        )
        self.send_header("X-Content-Type-Options", "nosniff")
        self.end_headers()
        self.wfile.write(data)

    def do_GET(self):
        p = self.path
        if p == "/mcp":
            origin = self.headers.get("Origin")
            if origin and origin != os.getenv(
                "MCP_ORIGIN", "https://recipes.shafi.org"
            ):
                return self.send(False, 403)
            tokenfile = Path("/secret/MCP_TOKEN")
            token = (
                tokenfile.read_text().strip()
                if tokenfile.is_file()
                else os.getenv("MCP_TOKEN", "")
            )
            if not slots.acquire(False):
                return self.send("Busy", 503)
            try:
                header = self.headers.get("Authorization", "")
                actor = None
                if not token or not hmac.compare_digest(
                    header.encode(), ("Bearer " + token).encode()
                ):
                    try:
                        actor = tokens.authenticate(header)
                    except Exception:
                        return self.send("Token service unavailable", 503)
                    if not actor:
                        return self.send(False, 401, challenge="bearer")
                if self.command != "POST":
                    return self.send(False, 405)
                size = int(self.headers.get("Content-Length", "0"))
                if not 0 < size <= 512000:
                    return self.send(False, 413)
                if self.headers.get_content_type() != "application/json":
                    return self.send(False, 415)
                result = rpc(
                    json.loads(self.rfile.read(size)), es, search, actor, social
                )
                if result is None:
                    return self.send(b"", 202)
                return self.send(result)
            except ValueError:
                return self.send(
                    {
                        "jsonrpc": "2.0",
                        "id": None,
                        "error": {"code": -32700, "message": "Parse error"},
                    },
                    400,
                )
            finally:
                slots.release()
        if p == "/health":
            return self.send(True)
        if p.startswith(("/?", "/share/")):
            p = "/"
        user = self.server.identity.route(self)
        if user is None:
            return
        if not slots.acquire(False):
            return self.send("Busy, try again", 503)
        try:
            if self.command == "POST":
                if self.headers.get("X-Recipe") != "1":
                    return self.send(False, 403)
                size = int(self.headers["Content-Length"])
                if size > 96000000:
                    return self.send("Split into files under 96 MB", 413)
                body = self.rfile.read(size)
                if len(body) != size:
                    raise ValueError()
                if re.fullmatch(
                    "/chunk/(save|import|social)/[a-f0-9-]{36}/[0-9]+/[01]", p
                ):
                    p, body = chunk(p, body)
                    if p is None:
                        return self.send(True)
                if body.startswith(b"\x1f\x8b"):
                    with gzip.GzipFile(fileobj=io.BytesIO(body)) as stream:
                        body = stream.read(96000001)
                        if len(body) > 96000000:
                            raise ValueError()
                if p == "/import":
                    return self.send(restore(body, user))
                data = json.loads(body)
                if p == "/social":
                    return self.send(social.call(data["action"], data["args"], user))
                if p == "/feedback":
                    return self.send(*feedback.submit(user["subject"], data))
                if p == "/tokens":
                    return self.send(tokens.create(user, data["name"], data["days"]))
                if p == "/tokens/revoke":
                    if not tokens.revoke(user, data["id"]):
                        return self.send("Token not found", 404)
                    return self.send(True)
                if p == "/clip":
                    return self.send(clip(data))
                ident = data.pop("id", None)
                creating = ident is None
                if creating:
                    ident = uuid.uuid4().hex
                if not re.fullmatch("[a-f0-9]{32,64}", ident):
                    raise ValueError()
                if p == "/delete":
                    if (
                        es("_doc/" + ident + "?_source_includes=kind")["_source"].get(
                            "kind"
                        )
                        == "recipe"
                    ):
                        social.delete_recipe(ident)
                    return self.send(
                        es("_doc/" + ident + "?refresh=true", method="DELETE")
                    )
                if p == "/favorite":
                    if creating:
                        raise ValueError()
                    patch = preference(user, data["favorite"])
                    if (
                        es("_doc/" + ident + "?_source_includes=kind")["_source"].get(
                            "kind"
                        )
                        != "recipe"
                    ):
                        raise ValueError()
                    es(
                        "_update/" + ident + "?refresh=true&retry_on_conflict=5",
                        dict(doc=patch),
                    )
                    return self.send(True)
                if p == "/save":
                    prepare(data, user, creating)
                    validate(attribute(data, user, creating))
                    if creating:
                        es("_create/" + ident + "?refresh=true", data, "PUT")
                    else:
                        es("_update/" + ident + "?refresh=true", dict(doc=data))
                    return self.send(ident)
            elif p in (
                "/",
                "/app.js",
                "/social.js",
                "/cooking.js",
                "/cookmode.js",
                "/sw.js",
                "/style.css",
            ):
                file, mime = {
                    "/": ("index.html", "text/html"),
                    "/cooking.js": ("cooking.js", "text/javascript"),
                    "/cookmode.js": ("cookmode.js", "text/javascript"),
                    "/sw.js": ("sw.js", "text/javascript"),
                    "/social.js": ("social.js", "text/javascript"),
                    "/app.js": ("app.js", "text/javascript"),
                    "/style.css": ("style.css", "text/css"),
                }[p]
                return self.send(open(file, "rb").read(), mime=mime + "; charset=utf-8")
            elif p == "/tokens":
                return self.send(tokens.list(user))
            elif p.startswith("/list?"):
                rows = [visible(r, user) for r in search(unquote(p[6:]))]
                return self.send(attach_links(rows, es) if not p[6:] else rows)
            elif p == "/backup":
                return self.send(
                    [visible(r, user) for r in search("", True)] + list(social.backup())
                )
            elif re.fullmatch("/log-photo/[0-9a-f]{64}/[0-9a-f]{64}/[0-5]", p):
                photo = social.photo(*p.split("/")[2:4], int(p[-1]))
                if photo is None:
                    return self.send(False, 404)
                return self.send(photo, mime="image/jpeg")
            elif re.fullmatch("/cook-photo/photo-[0-9a-f]{64}", p):
                photo = social.cooks.photo(user, p[12:])
                if photo is None:
                    return self.send(False, 404)
                return self.send(photo, mime="image/jpeg")
            elif re.fullmatch("/photo/[a-f0-9]{32,64}", p):
                photo = es("_doc/" + p[7:])["_source"].get("photo", "")
                if photo.startswith("data:image/"):
                    return self.send(
                        base64.b64decode(photo.split(",", 1)[1]),
                        mime=(
                            "image/png"
                            if photo.startswith("data:image/png")
                            else "image/jpeg"
                        ),
                    )
                return self.send(b"", 204)
            self.send(False, 404)
        except Invalid as err:
            self.send(str(err), 400)
        except Exception as err:
            print(type(err).__name__, getattr(err, "code", ""), flush=True)
            self.send(
                (
                    "Could not read recipe. Try pasting the ingredients and steps."
                    if p == "/clip"
                    else (
                        "Import failed. Check the file format and reload to see any saved recipes."
                        if p == "/import"
                        else "Request failed. Refresh and try again."
                    )
                ),
                400,
            )
        finally:
            slots.release()

    do_POST = do_GET


if __name__ == "__main__":
    identity = Identity(
        os.environ["OIDC_ISSUER"],
        os.environ["APP_ORIGIN"],
        os.environ["OIDC_CLIENT_ID"],
        os.environ["OIDC_CLIENT_SECRET"],
    )
    identity.register_member = social.register
    server = ThreadingHTTPServer(("", 8080), App)
    server.identity = identity
    server.serve_forever()
