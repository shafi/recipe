import plistlib, unittest
from unittest.mock import patch
from app.imports import mac, clip, fetch


class ImportTests(unittest.TestCase):
    def test_mac(self):
        data = [
            dict(
                NAME="Pasta",
                INGREDIENTS_TREE=[
                    dict(QUANTITY="2", MEASUREMENT="cups", DESCRIPTION="flour")
                ],
                DIRECTIONS_LIST=[dict(DIRECTION_TEXT="Mix")],
                CATEGORIES=[dict(NAME="Dinner")],
                SERVINGS=4,
            )
        ]
        for fmt in (plistlib.FMT_XML, plistlib.FMT_BINARY):
            (recipe,) = mac(plistlib.dumps(data, fmt=fmt))
            self.assertEqual(recipe["ingredients"], "2 cups flour")
            self.assertEqual(recipe["steps"], "Mix")
            self.assertEqual(recipe["tags"], "Dinner")

    def test_clip(self):
        page = '<script type="application/ld+json">{"@graph":[{"@type":"Recipe","name":"Soup","recipeIngredient":["water"],"recipeInstructions":[{"text":"Heat"}]}]}</script>'
        with patch("app.imports.fetch", return_value=page):
            self.assertEqual(clip("https://example.com")["steps"], "Heat")

    def test_private_url(self):
        for url in ["https://127.0.0.1", "http://example.com", "https://10.0.0.1"]:
            with self.assertRaises(ValueError):
                fetch(url)

    def test_mac_groups(self):
        group = {
            "DIVIDER_INGREDIENT": {"DESCRIPTION": "Sauce"},
            "INGREDIENTS": [
                {"QUANTITY": "1", "MEASUREMENT": "cup", "DESCRIPTION": "water"}
            ],
        }
        (recipe,) = mac(plistlib.dumps([dict(NAME="Pasta", INGREDIENTS_TREE=[group])]))
        self.assertEqual(recipe["ingredients"], "## Sauce\n1 cup water")
