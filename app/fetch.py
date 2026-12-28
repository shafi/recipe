"""Download a photo from a public https URL without reaching internal addresses."""

import http.client, ipaddress, socket, ssl, time
from urllib.parse import urljoin, urlsplit

if __package__:
    from .ranking import Invalid
else:
    from ranking import Invalid

LIMIT = 10 * 1024 * 1024
TIMEOUT = 5
DEADLINE = 15
REDIRECTS = 3
NAT64 = ipaddress.ip_network("64:ff9b::/96")


def public(address):
    ip = ipaddress.ip_address(address.split("%", 1)[0])
    if ip.version == 6:
        if ip.ipv4_mapped:
            ip = ip.ipv4_mapped
        elif ip.sixtofour or ip.teredo or ip in NAT64:
            return False
    return ip.is_global and not ip.is_multicast


def resolve(host):
    try:
        found = socket.getaddrinfo(host, 443, type=socket.SOCK_STREAM)
    except (socket.gaierror, UnicodeError):
        raise Invalid("Photo link host could not be found.")
    addresses = list(dict.fromkeys(info[4][0] for info in found))
    if not addresses or not all(public(a) for a in addresses):
        raise Invalid("Photo link must point to a public website.")
    return addresses[0]


class Pinned(http.client.HTTPSConnection):
    """Connect to an already checked address, verifying TLS against the hostname."""

    def __init__(self, host, address):
        super().__init__(
            host, 443, timeout=TIMEOUT, context=ssl.create_default_context()
        )
        self.address = address

    def connect(self):
        sock = socket.create_connection((self.address, 443), self.timeout)
        self.sock = self._context.wrap_socket(sock, server_hostname=self.host)


def target(url):
    try:
        parts = urlsplit(url)
        port = parts.port
    except ValueError:
        raise Invalid("Photo link is not a valid URL.")
    if parts.scheme != "https" or not parts.hostname:
        raise Invalid("Photo link must start with https://.")
    if parts.username is not None or parts.password is not None:
        raise Invalid("Photo link must not contain a username or password.")
    if port not in (None, 443):
        raise Invalid("Photo link must use the standard https port.")
    path = (parts.path or "/") + ("?" + parts.query if parts.query else "")
    return parts.hostname, path


def request(host, address, path):
    conn = Pinned(host, address)
    conn.request(
        "GET",
        path,
        headers={
            "User-Agent": "Saffron photo fetcher",
            "Accept": "image/jpeg, image/png, image/webp",
        },
    )
    return conn, conn.getresponse()


def download(url):
    """Return the image bytes at url, following up to three checked redirects."""
    start = time.monotonic()
    for _ in range(REDIRECTS + 1):
        if time.monotonic() - start > DEADLINE:
            raise Invalid("Photo download took too long.")
        host, path = target(url)
        address = resolve(host)
        try:
            conn, res = request(host, address, path)
        except (OSError, http.client.HTTPException):
            raise Invalid("Photo link could not be downloaded.")
        try:
            if res.status in (301, 302, 303, 307, 308):
                location = res.getheader("Location")
                if not location:
                    raise Invalid("Photo link redirected without a destination.")
                url = urljoin(url, location)
                continue
            if res.status != 200:
                raise Invalid(f"Photo link returned HTTP {res.status}.")
            kind = (res.getheader("Content-Type") or "").split(";")[0].strip().lower()
            if kind not in ("image/jpeg", "image/png", "image/webp"):
                raise Invalid("Photo link must be a JPEG, PNG or WebP image.")
            size = res.getheader("Content-Length")
            if size and size.isdigit() and int(size) > LIMIT:
                raise Invalid("Photo is larger than 10 MB.")
            body = bytearray()
            while chunk := res.read1(65536):
                body += chunk
                if len(body) > LIMIT:
                    raise Invalid("Photo is larger than 10 MB.")
                if time.monotonic() - start > DEADLINE:
                    raise Invalid("Photo download took too long.")
            return bytes(body)
        except (OSError, http.client.HTTPException):
            raise Invalid("Photo link could not be downloaded.")
        finally:
            conn.close()
    raise Invalid("Photo link redirected too many times.")
