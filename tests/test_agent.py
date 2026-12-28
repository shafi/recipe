from unittest import TestCase
from unittest.mock import Mock
from app.agent import rpc, call


class AgentTest(TestCase):
    def test_protocol(self):
        for method in ("initialize", "tools/list", "ping"):
            self.assertIn(
                "result", rpc(dict(method=method, jsonrpc="2.0", id=1), None, None)
            )
        self.assertIsNone(
            rpc(dict(method="notifications/initialized", jsonrpc="2.0"), None, None)
        )

    def test_fields(self):
        es = Mock()
        call(
            "add_recipe",
            dict(
                title="Soup",
                ingredients="1 cup water",
                steps="Heat",
                tags="quick",
                categories="lunch",
            ),
            es,
            None,
        )
        self.assertEqual(es.call_args.args[1]["labels"], "quick")
        self.assertEqual(es.call_args.args[1]["tags"], "lunch")
        result = call(
            "search_recipes",
            {},
            None,
            lambda q: [
                dict(kind="recipe", title="Soup", labels="quick", photo="data"),
                dict(kind="meal"),
            ],
        )
        self.assertEqual(
            result["recipes"], [dict(title="Soup", tags="quick", categories="")]
        )

    def test_boundaries(self):
        es = Mock(return_value={"_source": {"kind": "grocery"}})
        with self.assertRaises(ValueError):
            call("get_recipe", {"id": "a" * 32}, es, None)
        with self.assertRaises(ValueError):
            call("get_recipe", {"id": "../"}, es, None)
        with self.assertRaises(KeyError):
            call("update_recipe", dict(id="a" * 32, kind="meal"), es, None)
        self.assertEqual(es.call_count, 1)

    def test_photos(self):
        import base64, io
        from PIL import Image
        from app.ranking import Invalid

        def url(img, fmt, **kw):
            out = io.BytesIO()
            img.save(out, fmt, **kw)
            return f"data:image/{fmt.lower()};base64," + base64.b64encode(out.getvalue()).decode()

        def stored(es):
            raw = base64.b64decode(es.call_args.args[1]["photo"].split(",", 1)[1])
            return Image.open(io.BytesIO(raw))

        base = dict(title="Soup", ingredients="1 cup water", steps="Heat")
        exif = Image.Exif()
        exif[0x0112] = 6  # rotated 90 degrees
        exif[0x8825] = {2: (51.0, 30.0, 0.0)}  # GPS latitude
        jpeg = url(Image.new("RGB", (2000, 1000), "red"), "JPEG", exif=exif)
        es = Mock()
        call("add_recipe", dict(base, photo=jpeg), es, None)
        self.assertIs(es.call_args.args[1]["hasPhoto"], True)
        img = stored(es)
        self.assertEqual((img.format, img.size), ("JPEG", (480, 960)))
        self.assertFalse(img.getexif())

        png = url(Image.new("RGBA", (100, 50), (0, 0, 0, 0)), "PNG")
        es = Mock()
        call("add_recipe", dict(base, photo=png), es, None)
        img = stored(es)
        self.assertEqual((img.format, img.size), ("JPEG", (100, 50)))
        self.assertGreater(min(img.getpixel((0, 0))), 240)

        es = Mock()
        call("add_recipe", dict(base, photo=""), es, None)
        self.assertNotIn("photo", es.call_args.args[1])
        self.assertNotIn("hasPhoto", es.call_args.args[1])

        small = url(Image.new("RGB", (10, 10)), "JPEG")
        bad = (
            "data:image/png;base64," + small.split(",", 1)[1],
            "data:image/gif;base64,R0lGODlh",
            "data:image/jpeg;base64,!!!",
            small[:-40],
            url(Image.new("1", (8000, 6000)), "PNG"),
            "data:image/jpeg;base64,/9j/" + "A" * 480000,
        )
        for photo in bad:
            es = Mock()
            with self.assertRaises(Invalid):
                call("add_recipe", dict(base, photo=photo), es, None)
            es.assert_not_called()

        record = {"_source": {"kind": "recipe", "photo": small}, "_seq_no": 1, "_primary_term": 1}
        es = Mock(return_value=record)
        call("update_recipe", dict(id="a" * 32, photo=""), es, None)
        self.assertEqual(es.call_args.args[1], dict(doc=dict(photo="", hasPhoto=False)))
        result = call("get_recipe", dict(id="a" * 32), es, None)
        self.assertTrue(result["hasPhoto"])
        self.assertNotIn("photo", result)

    def test_photo_link(self):
        import os
        from unittest.mock import patch

        base = dict(title="Soup", ingredients="1 cup water", steps="Heat")
        with patch.dict(os.environ, {"APP_ORIGIN": "https://example.test"}):
            result = call("add_recipe", base, Mock(), None)
            self.assertEqual(result["photoUrl"], "https://example.test/?photo=" + result["id"])
            record = {"_source": {"kind": "recipe"}, "_seq_no": 1, "_primary_term": 1}
            result = call("update_recipe", dict(id="a" * 32, title="Stew"), Mock(return_value=record), None)
            self.assertEqual(result, {"id": "a" * 32, "photoUrl": "https://example.test/?photo=" + "a" * 32, "hasPhoto": False})
