"""OIDC authorization code flow for the single-replica cookbook."""

import re
import base64, hashlib, hmac, json, secrets, time
from http.cookies import SimpleCookie
from threading import Lock
from urllib.parse import urlencode, parse_qs, urlsplit, quote, unquote
from urllib.request import Request, urlopen
import jwt

COOKIE = "__Host-saffron"
FLOW = "__Host-saffron-login"
PUBLIC_FILES = {
    "/theme.js": "text/javascript",
    "/style.css": "text/css",
    "/favicon.ico": "image/x-icon",
    "/favicon.svg": "image/svg+xml",
    "/apple-touch-icon.png": "image/png",
}


def recipe_target(path):
    url = urlsplit(path)
    if url.scheme or url.netloc:
        return None
    if url.path == "/":
        log = parse_qs(url.query).get("log", [""])[0]
        if re.fullmatch("[0-9a-f]{64}", log):
            return "/?log=" + log
        ident = parse_qs(url.query).get("recipe", [""])[0]
        if re.fullmatch("[a-f0-9]{32,64}", ident):
            return "/?recipe=" + ident
    if url.path.startswith("/share/"):
        slug = unquote(url.path[7:].removesuffix("/"))
        if re.fullmatch(r"[\w-]{1,100}", slug):
            return "/share/" + quote(slug)
    return None


def cookie(name, value, seconds):
    return f"{name}={value}; Path=/; Max-Age={seconds}; Secure; HttpOnly; SameSite=Lax"


def read_cookie(handler, name):
    cookies = SimpleCookie(handler.headers.get("Cookie", ""))
    return cookies[name].value if name in cookies else ""


def fetch(url, form=None):
    req = Request(url, urlencode(form).encode() if form else None)
    with urlopen(req, timeout=10) as response:
        return json.load(response)


class Identity:
    def __init__(self, issuer, origin, client, secret):
        self.issuer = issuer.rstrip("/")
        self.origin = origin.rstrip("/")
        self.client = client
        self.secret = secret
        self.callback = self.origin + "/oidc/callback"
        self.pending = {}
        self.sessions = {}
        self.lock = Lock()
        if (
            not client
            or not secret
            or not all(x.startswith("https://") for x in (issuer, origin))
        ):
            raise ValueError("HTTPS OIDC configuration required")
        metadata = fetch(self.issuer + "/.well-known/openid-configuration")
        if metadata["issuer"] != self.issuer:
            raise ValueError("Wrong issuer")
        for field in ("authorization_endpoint", "token_endpoint", "jwks_uri"):
            if not metadata[field].startswith(self.issuer + "/"):
                raise ValueError("Unexpected provider URL")
        self.config = metadata
        self.keys = jwt.PyJWKClient(metadata["jwks_uri"], timeout=8)

    def store(self, table, value, ttl, limit):
        key = secrets.token_urlsafe(32)
        with self.lock:
            now = time.monotonic()
            for old in list(table):
                if table[old][0] <= now:
                    del table[old]
            if len(table) >= limit:
                del table[next(iter(table))]
            table[key] = (now + ttl, value)
        return key

    def lookup(self, table, key, consume=False):
        with self.lock:
            expiry, value = (table.pop if consume else table.get)(key, (0, None))
        return value if expiry > time.monotonic() else None

    def login(self, reauth=False, recipe=None):
        state = secrets.token_urlsafe(32)
        nonce = secrets.token_urlsafe(32)
        verifier = secrets.token_urlsafe(48)
        challenge = (
            base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest())
            .decode()
            .rstrip("=")
        )
        key = self.store(self.pending, (state, nonce, verifier, recipe), 600, 1024)
        query = urlencode(
            dict(
                client_id=self.client,
                response_type="code",
                scope="openid profile",
                redirect_uri=self.callback,
                state=state,
                nonce=nonce,
                code_challenge=challenge,
                code_challenge_method="S256",
            )
        )
        if reauth:
            query += "&prompt=login"
        return self.config["authorization_endpoint"] + "?" + query, cookie(
            FLOW, key, 600
        )

    def callback_user(self, path, flow):
        params = parse_qs(urlsplit(path).query)
        request = self.lookup(self.pending, flow, True)
        if not request:
            raise ValueError("Expired login")
        state, nonce, verifier, recipe = request
        if not hmac.compare_digest(state, params["state"][0]) or params.get(
            "iss", [self.issuer]
        ) != [self.issuer]:
            raise ValueError("Unexpected authorization response")
        tokens = fetch(
            self.config["token_endpoint"],
            dict(
                grant_type="authorization_code",
                code=params["code"][0],
                redirect_uri=self.callback,
                client_id=self.client,
                client_secret=self.secret,
                code_verifier=verifier,
            ),
        )
        token = tokens["id_token"]
        signing_key = self.keys.get_signing_key_from_jwt(token)
        claims = jwt.decode(
            token,
            signing_key.key,
            algorithms=["RS256"],
            issuer=self.issuer,
            audience=self.client,
            options={"require": ["exp", "iat", "iss", "sub", "aud", "nonce"]},
        )
        if claims.get("azp", self.client) != self.client or not hmac.compare_digest(
            nonce, claims["nonce"]
        ):
            raise ValueError("Invalid identity")
        groups = claims.get("saffron_groups")
        if not isinstance(groups, list) or "/saffron" not in groups:
            return None
        user = dict(
            subject=claims["sub"],
            name=claims.get("name") or claims["preferred_username"],
        )

        if recipe:
            user["recipe"] = recipe
        return user

    def route(self, h):
        path = urlsplit(h.path).path
        key = read_cookie(h, COOKIE)
        if path == "/signed-out":
            return h.send(
                b'<meta name="viewport" content="width=device-width"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><main><h2>Signed out of Saffron</h2><p>Your Keycloak session may still be active.</p><a class="btn" href="/login">Sign in again</a></main>',
                200,
                "text/html",
            )
        if path in PUBLIC_FILES and h.command == "GET":
            with open(path[1:], "rb") as asset:
                return h.send(asset.read(), mime=PUBLIC_FILES[path])
        if path == "/login" and h.command == "GET":
            location, flow = self.login(read_cookie(h, COOKIE) == "signed-out")
            return h.redirect(location, flow)
        if path == "/oidc/callback" and h.command == "GET":
            try:
                user = self.callback_user(h.path, read_cookie(h, FLOW))
            except Exception as exc:
                print("OIDC callback failed", type(exc).__name__, flush=True)
                return h.send(
                    b'Login failed or expired. <a href="/login">Try again</a>',
                    401,
                    "text/html",
                )
            if not user:
                self.lookup(self.sessions, key, True)
                return h.send(
                    b'<meta name="viewport" content="width=device-width"><script src="/theme.js"></script><link rel="stylesheet" href="/style.css"><main><h2>Approval required</h2><p>Ask the cookbook owner to add you to the saffron group in Keycloak.</p><a class="btn" href="/login">Use another account</a></main>',
                    403,
                    "text/html",
                    cookies=[cookie(FLOW, "", 0), cookie(COOKIE, "signed-out", 28800)],
                )
            recipe = user.pop("recipe", None)
            target = recipe or "/"
            ttl = 8 * 3600
            self.lookup(self.sessions, key, True)
            session = self.store(self.sessions, user, ttl, 2048)
            return h.redirect(target, cookie(FLOW, "", 0), cookie(COOKIE, session, ttl))
        if (
            path == "/logout"
            and h.command == "POST"
            and h.headers.get("X-Recipe") == "1"
        ):
            self.lookup(self.sessions, key, True)
            return h.send(True, cookies=[cookie(COOKIE, "signed-out", 28800)])
        user = self.lookup(self.sessions, key)
        if not user:
            if (path == "/" or path.startswith("/share/")) and h.command == "GET":
                recipe = recipe_target(h.path)
                if recipe:
                    location, flow = self.login(key == "signed-out", recipe)
                    return h.redirect(location, flow)
                return h.redirect("/login")
            return h.send("Sign in again", 401)
        if path == "/me":
            if hasattr(self, "register_member"):
                try:
                    self.register_member(user)
                except Exception as err:
                    print("Member registration failed", type(err).__name__, flush=True)
            return h.send({"name": user["name"], "subject": user["subject"]})
        return user


def attribute(item, user, creating):
    for key in ("addedBy", "addedById"):
        item.pop(key, None)
    if creating and item.get("kind") == "recipe":
        item.update(addedBy=user["name"], addedById=user["subject"])
    return item
