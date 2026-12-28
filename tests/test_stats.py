import json
import unittest
from app.agent import call, rpc
from app.favorites import account_key
from app.social import Social, Invalid
from app.stats import ingredient, ingredient_names
from tests.test_social import Store, A, B, C

PASTA, SOUP, GONE = "a" * 32, "b" * 32, "c" * 32


class Recipes:
    def __init__(self):
        self.docs = {
            PASTA: dict(
                kind="recipe",
                title="Carbonara",
                tags="Pasta",
                addedById="A",
                ingredients="## Sauce\n2 eggs\n1 cup grated parmesan\nSalt to taste\n"
                "Pasta:\n1 lb spaghetti\n3 cloves garlic, minced",
            ),
            SOUP: dict(
                kind="recipe",
                title="Tomato soup",
                tags="Soup, Dinner",
                addedById="B",
                ingredients="1 (14 oz) can diced tomatoes\n2 garlic cloves\n1 egg",
            ),
        }

    def __call__(self, path, data=None, method=None):
        if path == "_search":
            hits = [
                dict(_id=k, _source=v)
                for k, v in self.docs.items()
                if v["kind"] == "recipe"
            ][data.get("from", 0) :][: data["size"]]
            return dict(hits=dict(hits=hits))
        return dict(_source=self.docs[path.split("/")[1].split("?")[0]])


class IngredientTests(unittest.TestCase):
    def test_names(self):
        cases = {
            "2 cloves garlic, minced": "garlic",
            "1 (14 oz) can diced tomatoes": "tomato",
            "½ cup extra-virgin olive oil": "olive oil",
            "3 large eggs": "egg",
            "1-2 tsp red pepper flakes": "red pepper flake",
            "1 1/2 cups all-purpose flour": "all-purpose flour",
            "a pinch of salt": "salt",
            "Salt to taste": "salt",
            "cream of tartar": "cream of tartar",
            "4 potatoes, peeled and cubed": "potato",
            "2 cups fresh basil leaves": "basil leaf",
            "## Filling": None,
            "Dough:": None,
            "2": None,
        }
        for line, name in cases.items():
            self.assertEqual(ingredient(line), name, line)

    def test_once_per_recipe(self):
        self.assertEqual(
            ingredient_names("2 eggs\n1 egg yolk\n1 egg\n## Top\n"),
            ["egg", "egg yolk"],
        )


class StatsTests(unittest.TestCase):
    def setUp(self):
        self.db, self.recipes = Store(), Recipes()
        self.service = Social(self.db, self.recipes)
        for user in (A, B, C):
            self.service.register(user)

    def log(self, user, rid, req, cooked, **extra):
        args = dict(recipeId=rid, requestId=req, cookedOn=cooked, **extra)
        result = self.service.call("log_recipe", args, user)
        if result.get("status") == "choose_category":
            result = self.service.call(
                "log_recipe", dict(args, category=result["categories"][0]), user
            )
        while result.get("status") == "needs_comparison":
            other = result["compareWith"]["id"]
            args.setdefault("comparisons", []).append(
                dict(recipeId=other, answer="new")
            )
            result = self.service.call("log_recipe", args, user)
        return result

    def stats(self, user=A, **args):
        return call("get_my_stats", args, None, None, user, self.service)

    def test_empty(self):
        s = self.stats()
        self.assertEqual(s["cooks"], 0)
        self.assertIsNone(s["favoriteWeekday"])
        self.assertEqual(s["topIngredients"], [])

    def test_metrics(self):
        first = self.log(
            A,
            PASTA,
            "1",
            "2026-11-30",
            reaction="liked",
            mealType="dinner",
            companionIds=[account_key(B)],
            labels="Weeknight, quick",
        )
        self.log(A, PASTA, "2", "2026-12-07", mealType="dinner", labels="weeknight")
        self.log(A, SOUP, "3", "2026-12-08", reaction="fine", mealType="lunch")
        self.log(A, SOUP, "4", "2026-12-22")
        other = self.log(B, PASTA, "5", "2026-12-10", reaction="liked")
        self.log(
            C, SOUP, "6", "2026-12-11", reaction="liked", companionIds=[account_key(A)]
        )
        self.service.call("heart_log", dict(logId=first["id"], heart=True), B)
        self.service.call("heart_log", dict(logId=other["id"], heart=True), A)
        self.service.call("comment_on_log", dict(logId=first["id"], text="Yum"), B)
        self.service.call("comment_on_log", dict(logId=first["id"], text="Thanks"), A)
        self.service.call("comment_on_log", dict(logId=other["id"], text="Nice"), A)

        s = self.stats()
        self.assertEqual((s["cooks"], s["recipes"]), (4, 2))
        self.assertEqual((s["newRecipes"], s["repeats"]), (2, 2))
        self.assertEqual(
            {c["key"]: c["count"] for c in s["byCategory"]}, {"Pasta": 2, "Soup": 2}
        )
        self.assertEqual(
            {m["key"]: m["count"] for m in s["byMeal"]},
            {"breakfast": 0, "lunch": 1, "dinner": 2, "snack/dessert": 0, "": 1},
        )
        top = {i["key"]: i["count"] for i in s["topIngredients"]}
        self.assertEqual(top["egg"], 4)
        self.assertEqual(top["garlic"], 4)
        self.assertEqual(top["spaghetti"], 2)
        self.assertNotIn("sauce", top)
        self.assertEqual(s["distinctIngredients"], 6)
        self.assertEqual(s["ingredientUses"], 2 * 5 + 2 * 3)
        self.assertEqual(s["longestWeeklyStreak"], 2)
        self.assertEqual(s["favoriteWeekday"], "Monday")
        self.assertEqual(s["busiestMonth"], "2026-12")
        self.assertEqual(s["mostCooked"][0]["count"], 2)
        self.assertEqual(s["averageScore"], round((8.5 + 5.5) / 2, 1))
        self.assertEqual(s["reactions"], dict(liked=1, fine=1, disliked=0))
        self.assertEqual(
            [(t["category"], t["title"]) for t in s["topByCategory"]],
            [("Pasta", "Carbonara"), ("Soup", "Tomato soup")],
        )
        self.assertEqual(
            s["firstCooked"][0], dict(category="Pasta", cookedOn="2026-11-30", new=True)
        )
        self.assertEqual(
            s["companions"], [dict(key=account_key(B), label="B", count=1)]
        )
        self.assertEqual((s["sharedCooks"], s["taggedCooks"]), (1, 1))
        self.assertEqual((s["heartsReceived"], s["heartsGiven"]), (1, 1))
        self.assertEqual((s["commentsReceived"], s["commentsGiven"]), (1, 1))
        self.assertEqual((s["recipesAdded"], s["cookedByOthers"]), (1, 1))
        self.assertEqual(
            s["topLabels"][0], dict(key="weeknight", label="weeknight", count=2)
        )

        december = self.stats(**{"from": "2026-12-01", "to": "2026-12-31"})
        self.assertEqual((december["cooks"], december["newRecipes"]), (3, 1))
        self.assertEqual([c["new"] for c in december["firstCooked"]], [False, True])
        with self.assertRaises(Invalid):
            self.stats(**{"from": "December"})

    def test_cooking_time_and_months(self):
        first = self.log(A, PASTA, "1", "2026-09-14", reaction="liked", cookMinutes=40)
        self.log(A, SOUP, "2", "2026-11-02", reaction="fine", cookMinutes=95)
        self.log(A, PASTA, "3", "2026-11-20")
        with self.assertRaises(Invalid):
            self.log(A, PASTA, "4", "2026-11-21", cookMinutes=1441)
        with self.assertRaises(Invalid):
            call(
                "log_recipe",
                dict(
                    recipeId=PASTA,
                    requestId="5",
                    cookedOn="2026-11-21",
                    cookMinutes=1.5,
                ),
                None,
                None,
                A,
                self.service,
            )
        s = self.stats(to="2026-12-28")
        self.assertEqual((s["cookMinutes"], s["timedCooks"]), (135, 2))
        self.assertEqual(s["averageCookMinutes"], 68)
        self.assertEqual(s["longestCook"]["title"], "Tomato soup")
        self.assertEqual(
            [(m["month"], m["cooks"], m["minutes"]) for m in s["monthly"]],
            [
                ("2026-09", 1, 40),
                ("2026-10", 0, 0),
                ("2026-11", 2, 95),
                ("2026-12", 0, 0),
            ],
        )
        self.assertEqual(s["monthly"][2]["categories"], {"Pasta": 1, "Soup": 1})
        self.assertEqual(s["monthlyKeys"], ["Pasta", "Soup"])
        november = self.stats(**{"from": "2026-11-01", "to": "2026-11-30"})
        self.assertEqual([m["month"] for m in november["monthly"]], ["2026-11"])
        self.assertEqual(november["monthlyKeys"], s["monthlyKeys"])
        self.service.call("update_log", dict(logId=first["id"], cookMinutes=0), A)
        self.assertEqual(self.stats()["cookMinutes"], 95)

    def test_other_category_folds(self):
        for i in range(7):
            rid = f"{i}" * 32
            self.recipes.docs[rid] = dict(kind="recipe", title=f"R{i}", tags=f"C{i}")
            for n in range(7 - i):
                self.log(A, rid, f"{i}-{n}", "2026-12-01", reaction="liked")
        s = self.stats()
        self.assertEqual(s["monthlyKeys"], ["C0", "C1", "C2", "C3", "C4", "Other"])
        self.assertEqual(s["monthly"][0]["categories"]["Other"], 2 + 1)

    def test_weekday_tie_uses_week_order(self):
        self.log(A, PASTA, "1", "2026-12-04", reaction="liked")  # Friday
        self.log(A, PASTA, "2", "2026-12-07")  # Monday
        self.assertEqual(self.stats()["favoriteWeekday"], "Monday")

    def test_snapshot_survives_recipe_changes(self):
        self.log(A, PASTA, "1", "2026-12-01", reaction="liked")
        before = self.stats()
        self.recipes.docs[PASTA]["ingredients"] = "1 cup rice"
        self.recipes.docs[PASTA]["tags"] = "Rice"
        del self.recipes.docs[PASTA]
        after = self.stats()
        self.assertEqual(before["topIngredients"], after["topIngredients"])
        self.assertEqual(after["byCategory"][0]["key"], "Pasta")

    def test_backfills_older_logs(self):
        self.log(A, PASTA, "1", "2026-12-01", reaction="liked")
        self.recipes.docs[GONE] = dict(kind="recipe", title="Old", tags="")
        self.log(A, GONE, "2", "2026-12-02", reaction="fine")
        del self.recipes.docs[GONE]
        doc = self.db.docs[account_key(A)]["_source"]
        for log in doc["logs"].values():
            del log["ingredients"], log["category"]
        s = self.stats()
        self.assertEqual(
            {c["key"] for c in s["byCategory"]}, {"Pasta", "Uncategorized"}
        )
        self.assertIn("egg", {i["key"] for i in s["topIngredients"]})
        saved = self.db.docs[account_key(A)]["_source"]["logs"].values()
        self.assertTrue(all("ingredients" in l and "category" in l for l in saved))

    def test_private_and_same_over_mcp(self):
        self.log(A, PASTA, "1", "2026-12-01", reaction="liked")
        self.assertEqual(self.stats(B)["cooks"], 0)
        req = dict(
            jsonrpc="2.0",
            id=1,
            method="tools/call",
            params=dict(name="get_my_stats", arguments={}),
        )
        result = rpc(req, None, None, A, self.service)["result"]
        self.assertEqual(json.loads(result["content"][0]["text"]), self.stats())
        shared = rpc(req, None, None, None, self.service)["result"]
        self.assertTrue(shared["isError"])
        self.assertIn("personal", shared["content"][0]["text"])
        self.assertNotIn(
            "ingredients", self.service.call("list_logs", {}, B)["logs"][0]
        )


if __name__ == "__main__":
    unittest.main()
