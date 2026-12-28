from unittest import TestCase
from unittest.mock import Mock
from urllib.error import HTTPError

from app.identity import recipe_target
from app.sharing import attach_links, slugify


class SharingTests(TestCase):
    def test_readable_names(self):
        self.assertEqual(slugify("Apple Pie!"), "apple-pie")
        self.assertEqual(slugify("Mom’s Crème Brûlée"), "moms-creme-brulee")
        self.assertEqual(slugify("🍲"), "recipe")
        self.assertEqual(slugify("寿司"), "寿司")
        self.assertEqual(recipe_target("/share/apple-pie/?ref=x"), "/share/apple-pie")
        self.assertIsNone(recipe_target("/share/..%2Fadmin"))
        self.assertIsNone(recipe_target("//example.org/share/apple-pie"))

    def test_duplicate_and_renamed(self):
        missing = HTTPError("", 404, "missing", None, None)
        es = Mock(side_effect=[missing, {}])
        rows = [dict(id=str(i), kind="recipe", title="Apple Pie") for i in range(2)]
        attach_links(rows, es)
        self.assertEqual([r["shareSlug"] for r in rows], ["apple-pie", "apple-pie-2"])
        registry = es.call_args.args[1]
        es = Mock(return_value={"_source": registry, "_seq_no": 1, "_primary_term": 1})
        rows[1]["title"] = "Pear Pie"
        attach_links(rows[1:], es)
        self.assertEqual(rows[1]["shareSlug"], "apple-pie-2")
        self.assertEqual(es.call_count, 1)
        new = [dict(id="3", kind="recipe", title="Apple Pie")]
        attach_links(new, es)
        self.assertEqual(new[0]["shareSlug"], "apple-pie-3")

    def test_competing_claim(self):
        es = Mock(
            side_effect=[
                HTTPError("", 404, "missing", None, None),
                HTTPError("", 409, "conflict", None, None),
                {
                    "_source": {"links": {"other": "pie"}},
                    "_seq_no": 1,
                    "_primary_term": 1,
                },
                {},
            ]
        )
        rows = attach_links([dict(id="1", kind="recipe", title="Pie")], es)
        self.assertEqual(rows[0]["shareSlug"], "pie-2")
