import base64, io
from unittest import TestCase
from unittest.mock import Mock, patch

from PIL import Image

from app import fetch
from app.agent import call
from app.ranking import Invalid

PUBLIC = "https://93.184.215.14"


def image(fmt="PNG", size=(40, 20)):
    out = io.BytesIO()
    Image.new("RGB", size, "blue").save(out, fmt)
    return out.getvalue()


class Response:
    def __init__(self, status=200, body=b"", **headers):
        self.status = status
        self.headers = {k.replace("_", "-").lower(): v for k, v in headers.items()}
        self.body = io.BytesIO(body)

    def getheader(self, name):
        return self.headers.get(name.lower())

    def read1(self, n):
        return self.body.read(min(n, 1000))


def serve(*responses):
    """Patch request() to return responses in order and record each hop."""
    hops = []
    queue = list(responses)

    def request(host, address, path):
        hops.append((host, address, path))
        return Mock(), queue.pop(0)

    return patch.object(fetch, "request", request), hops


class FetchTest(TestCase):
    def test_addresses(self):
        for address in (
            "127.0.0.1",
            "10.1.2.3",
            "172.16.0.1",
            "192.168.1.1",
            "169.254.169.254",
            "100.64.0.1",
            "0.0.0.0",
            "224.0.0.1",
            "::1",
            "fc00::1",
            "fe80::1%eth0",
            "::ffff:127.0.0.1",
            "::ffff:10.0.0.1",
            "2002:7f00:1::",
            "64:ff9b::a00:1",
        ):
            self.assertFalse(fetch.public(address), address)
        for address in ("93.184.215.14", "8.8.8.8", "2606:4700:4700::1111"):
            self.assertTrue(fetch.public(address), address)

    def test_url_rules(self):
        for url in (
            "http://example.com/a.jpg",
            "https://example.com:8443/a.jpg",
            "https://user:pw@example.com/a.jpg",
            "https:///a.jpg",
            "https://[::1/a.jpg",
            "file:///etc/passwd",
        ):
            with self.assertRaises(Invalid, msg=url):
                fetch.target(url)
        self.assertEqual(
            fetch.target("https://Example.com/a b.jpg?x=1"), ("example.com", "/a b.jpg?x=1")
        )

    def test_blocks_private_hosts_without_connecting(self):
        mock, hops = serve()
        with mock:
            for url in ("https://127.0.0.1/a.png", "https://[::1]/a.png", "https://0x7f.1/a.png"):
                with self.assertRaises(Invalid, msg=url):
                    fetch.download(url)
        self.assertEqual(hops, [])

    def test_resolver_mixing_public_and_private_is_blocked(self):
        found = [(2, 1, 6, "", ("93.184.215.14", 443)), (2, 1, 6, "", ("10.0.0.5", 443))]
        with patch.object(fetch.socket, "getaddrinfo", return_value=found):
            with self.assertRaises(Invalid):
                fetch.resolve("rebind.example")

    def test_downloads_and_pins_checked_address(self):
        raw = image()
        mock, hops = serve(Response(body=raw, Content_Type="image/png"))
        with mock:
            self.assertEqual(fetch.download(PUBLIC + "/a.png?v=2"), raw)
        self.assertEqual(hops, [("93.184.215.14", "93.184.215.14", "/a.png?v=2")])

    def test_redirects_are_rechecked(self):
        mock, hops = serve(Response(302, Location="https://127.0.0.1/admin"))
        with mock, self.assertRaises(Invalid):
            fetch.download(PUBLIC + "/a.png")
        self.assertEqual(len(hops), 1)

        mock, hops = serve(Response(301, Location="http://93.184.215.14/a.png"))
        with mock, self.assertRaises(Invalid):
            fetch.download(PUBLIC + "/a.png")

        raw = image()
        mock, hops = serve(
            Response(307, Location="/b.png"),
            Response(body=raw, Content_Type="image/png; charset=binary"),
        )
        with mock:
            self.assertEqual(fetch.download(PUBLIC + "/a.png"), raw)
        self.assertEqual(hops[1][2], "/b.png")

        mock, hops = serve(*[Response(302, Location="/again")] * 5)
        with mock, self.assertRaises(Invalid):
            fetch.download(PUBLIC + "/a.png")
        self.assertEqual(len(hops), 4)

    def test_rejects_bad_responses(self):
        big = fetch.LIMIT + 1
        for response in (
            Response(404),
            Response(body=b"<html>", Content_Type="text/html"),
            Response(body=b"GIF89a", Content_Type="image/gif"),
            Response(body=b"", Content_Type="image/png", Content_Length=str(big)),
            Response(body=b"x" * big, Content_Type="image/png"),
        ):
            mock, _ = serve(response)
            with mock, self.assertRaises(Invalid):
                fetch.download(PUBLIC + "/a.png")

    def test_deadline(self):
        mock, _ = serve(Response(body=b"x" * 5000, Content_Type="image/png"))
        clock = iter(range(0, 1000, 10))
        with mock, patch.object(fetch.time, "monotonic", lambda: next(clock)):
            with self.assertRaises(Invalid):
                fetch.download(PUBLIC + "/a.png")


class SourceUrlTest(TestCase):
    base = dict(title="Soup", ingredients="1 cup water", steps="Heat")

    def test_add_with_webp_link(self):
        es = Mock()
        with patch.object(fetch, "download", return_value=image("WEBP", (2000, 1000))) as get:
            result = call("add_recipe", dict(self.base, photoSourceUrl=PUBLIC + "/a.webp"), es, None)
        get.assert_called_once_with(PUBLIC + "/a.webp")
        self.assertTrue(result["hasPhoto"])
        saved = es.call_args.args[1]
        self.assertNotIn("photoSourceUrl", saved)
        self.assertIs(saved["hasPhoto"], True)
        img = Image.open(io.BytesIO(base64.b64decode(saved["photo"].split(",", 1)[1])))
        self.assertEqual((img.format, img.size), ("JPEG", (960, 480)))

    def test_rejections_write_nothing(self):
        cases = (
            (dict(photoSourceUrl=PUBLIC + "/a.png", photo=""), image()),
            (dict(photoSourceUrl=" "), image()),
            (dict(photoSourceUrl=PUBLIC + "/a.gif"), b"GIF89a" + b"\0" * 20),
            (dict(photoSourceUrl=PUBLIC + "/a.png"), b"\x89PNG\r\n\x1a\nbroken"),
        )
        for extra, raw in cases:
            es = Mock()
            with patch.object(fetch, "download", return_value=raw):
                with self.assertRaises(Invalid, msg=extra):
                    call("add_recipe", dict(self.base, **extra), es, None)
            es.assert_not_called()

    def test_has_photo_on_update(self):
        record = {"_source": {"kind": "recipe", "photo": "data:image/jpeg;base64,/9j/"}, "_seq_no": 1, "_primary_term": 1}
        result = call("update_recipe", dict(id="a" * 32, title="Stew"), Mock(return_value=record), None)
        self.assertTrue(result["hasPhoto"])
        result = call("update_recipe", dict(id="a" * 32, photo=""), Mock(return_value=record), None)
        self.assertFalse(result["hasPhoto"])
        self.assertFalse(call("add_recipe", self.base, Mock(), None)["hasPhoto"])
