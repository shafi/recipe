from unittest import TestCase
from unittest.mock import Mock

from app.agent import call
from app.favorites import preference, prepare, visible


class Favorites(TestCase):
    def setUp(self):
        self.alice = {"subject": "a", "name": "Pat"}
        self.bob = {"subject": "b", "name": "Pat"}
        self.recipe = dict(kind="recipe", title="Soup", **preference(self.alice, True))

    def test_personal_projection(self):
        alice = visible(self.recipe, self.alice)
        bob = visible(self.recipe, self.bob)
        self.assertEqual(alice, dict(kind="recipe", title="Soup", favorite=True))
        self.assertEqual(bob, dict(kind="recipe", title="Soup", favorite=False))
        self.assertTrue(
            visible(self.recipe, dict(subject="a", name="New name"))["favorite"]
        )
        self.assertNotIn("favorite", visible(self.recipe, None))

    def test_import_and_edit(self):
        supplied = dict(self.recipe, favorite=True)
        edit = prepare(supplied.copy(), self.bob, False)
        self.assertEqual(edit, dict(kind="recipe", title="Soup"))
        imported = prepare(supplied, self.bob, True)
        self.assertTrue(visible(imported, self.bob)["favorite"])
        self.assertFalse(visible(imported, self.alice)["favorite"])

    def test_mcp(self):
        args = {"id": "a" * 32}
        db = Mock(
            return_value={"_source": self.recipe, "_seq_no": 1, "_primary_term": 1}
        )
        self.assertFalse(call("get_recipe", args, db, None, self.bob)["favorite"])
        self.assertTrue(
            call("search_recipes", {}, db, lambda q: [self.recipe], self.alice)[
                "recipes"
            ][0]["favorite"]
        )
        self.assertNotIn("favorite", call("get_recipe", args, db, None))
        with self.assertRaises(ValueError):
            call("update_recipe", dict(args, favorite=True), db, None)
        call("update_recipe", dict(args, favorite=True), db, None, self.bob)
        self.assertEqual(db.call_args.args[1], {"doc": preference(self.bob, True)})
