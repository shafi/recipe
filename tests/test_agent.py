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
        import base64
        from app.ranking import Invalid

        jpeg = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff\xe0x").decode()
        png = "data:image/png;base64," + base64.b64encode(b"\x89PNG\r\n\x1a\nx").decode()
        base = dict(title="Soup", ingredients="1 cup water", steps="Heat")
        for photo in (jpeg, png):
            es = Mock()
            call("add_recipe", dict(base, photo=photo), es, None)
            self.assertEqual(es.call_args.args[1]["photo"], photo)
        es = Mock()
        call("add_recipe", dict(base, photo=""), es, None)
        self.assertNotIn("photo", es.call_args.args[1])
        bad = (
            "data:image/png;base64," + base64.b64encode(b"\xff\xd8\xff").decode(),
            "data:image/gif;base64,R0lGODlh",
            "data:image/jpeg;base64,!!!",
            "data:image/jpeg;base64,/9j/" + "A" * 480000,
        )
        for photo in bad:
            es = Mock()
            with self.assertRaises(Invalid):
                call("add_recipe", dict(base, photo=photo), es, None)
            es.assert_not_called()
        record = {"_source": {"kind": "recipe", "photo": jpeg}, "_seq_no": 1, "_primary_term": 1}
        es = Mock(return_value=record)
        call("update_recipe", dict(id="a" * 32, photo=""), es, None)
        self.assertEqual(es.call_args.args[1], dict(doc=dict(photo="")))
        result = call("get_recipe", dict(id="a" * 32), es, None)
        self.assertTrue(result["hasPhoto"])
        self.assertNotIn("photo", result)
