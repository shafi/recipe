import unittest
from io import BytesIO
from copy import deepcopy
from urllib.error import HTTPError
from app.agent import call, rpc, social_tools
from app.social import Social, Invalid
from app.ranking import place, scores, set_score, interpolate
from app.favorites import account_key

A, B, C = [dict(subject=n, name=n) for n in ("A", "B", "C")]
R = "a" * 32
S = "b" * 32


class Store:
    def __init__(self):
        self.docs = {}
        self.conflict = None

    def __call__(self, path, data=None, method=None):
        if path == "_search":
            hits = [deepcopy(d) for d in self.docs.values() if "owner" in d["_source"]]
            return dict(hits=dict(total=dict(value=len(hits)), hits=hits))
        key = path.split("?")[0].split("/")[1]
        if method != "PUT":
            if key not in self.docs:
                raise HTTPError("", 404, "", None, BytesIO())
            return deepcopy(self.docs[key])
        if self.conflict:
            fn, self.conflict = self.conflict, None
            fn()
            raise HTTPError("", 409, "", None, BytesIO())
        self.docs[key] = dict(_source=deepcopy(data), _seq_no=1, _primary_term=1)


class RankingTests(unittest.TestCase):
    def test_bands(self):
        for band, n in zip(("liked", "fine", "disliked"), (8.5, 5.5, 2.5)):
            self.assertEqual(interpolate([{}], band), [n])
        for target in range(51):
            order = {"Pasta": {"liked": [dict(id=str(i)) for i in range(50)]}}
            answers = []
            while True:
                result = place(
                    order,
                    dict(id="x", tags="Pasta"),
                    dict(reaction="liked", comparisons=answers),
                )
                if result["status"] == "placed":
                    break
                other = result["compareWith"]["id"]
                answers.append(
                    dict(
                        recipeId=other,
                        answer="new" if int(other) >= target else "existing",
                    )
                )
                self.assertLessEqual(len(answers), 6)
            self.assertEqual(result["rank"], target + 1)

    def test_example(self):
        order = {"Pasta": {"liked": [dict(id=i) for i in "abc"]}}
        place(
            order,
            dict(id="x", tags="Pasta"),
            dict(
                reaction="liked",
                comparisons=[
                    dict(recipeId="b", answer="new"),
                    dict(recipeId="a", answer="existing"),
                ],
            ),
        )
        self.assertEqual([r["score"] for r in scores(order).values()], [10, 9, 8, 7])
        self.assertEqual(set_score(order, "x", 5.9)["reaction"], "fine")
        set_score(order, "c", 9.4)
        place(
            order,
            dict(id="z", tags="Pasta"),
            dict(
                reaction="liked", comparisons=[dict(recipeId="c", answer="too_close")]
            ),
        )
        self.assertEqual(scores(order)["c"]["score"], 9.4)
        self.assertEqual(scores(order)["z"]["rank"], 3)
        self.assertFalse(set_score(order, "c", None)["manual"])


class SocialTests(unittest.TestCase):
    def setUp(self):
        self.db = Store()
        self.tags = "Pasta"
        self.service = Social(
            self.db,
            lambda p: dict(_source=dict(title="Penne", kind="recipe", tags=self.tags)),
        )
        for actor in (A, B, C):
            self.service.register(actor)
        self.args = dict(
            recipeId=R, requestId="one", reaction="liked", cookedOn="2025-01-01"
        )

    def tool(self, name, user=A, **args):
        return call(name, args, None, None, user, self.service)

    def test_flow(self):
        before = deepcopy(self.db.docs)
        self.tags = "Pasta, Dinner"
        self.assertEqual(
            self.tool("preview_ranking", recipeId=R)["categories"], ["Pasta", "Dinner"]
        )
        self.assertEqual(before, self.db.docs)
        self.tags = "Pasta"
        member = self.tool("search_members", query="B")["members"][0]["id"]
        args = dict(self.args, companionIds=[member])
        log = self.tool("log_recipe", **args)
        self.assertEqual(log, self.tool("log_recipe", **args))
        key = dict(logId=log["id"])
        with self.assertRaises(Invalid):
            self.tool("update_log", B, **key, notes="x")
        self.tool("update_log", **key, notes="Hi")
        self.tool("remove_my_tag", B, **key)
        with self.assertRaises(Invalid):
            self.tool("heart_log", **key, heart=True)
        self.db.conflict = lambda: self.tool("heart_log", C, **key, heart=True)
        for _ in range(2):
            self.tool("heart_log", B, **key, heart=True)
        self.assertEqual(self.tool("get_log", **key)["heartCount"], 2)
        self.tool("heart_log", B, **key, heart=False)
        self.db.conflict = lambda: self.tool("comment_on_log", C, **key, text="first")
        self.tool("comment_on_log", B, **key, text="<img>")
        detail = self.tool("get_log", **key)
        self.assertEqual(detail["companionIds"], [])
        self.assertEqual(detail["notes"], "Hi")
        self.assertEqual(detail["hearts"], [account_key(C)])
        self.assertEqual([c["text"] for c in detail["comments"]], ["first", "<img>"])
        delete = dict(key, commentId=detail["comments"][0]["id"])
        with self.assertRaises(Invalid):
            self.service.call("delete_comment", delete, B)
        self.service.call("delete_comment", delete, A)
        self.tool("set_recipe_score", recipeId=R, score=4.2)
        self.assertEqual(self.tool("list_logs")["logs"][0]["score"], 4.2)
        with self.assertRaises(Invalid):
            self.service.call("delete_log", key, C)
        self.service.call("delete_log", key, A)
        self.assertEqual(self.tool("list_logs")["logs"], [])
        self.assertEqual(
            self.tool("preview_ranking", recipeId=R)["status"], "needs_reaction"
        )

    def test_conflict(self):
        self.db.conflict = lambda: self.tool("log_recipe", **self.args)
        other = dict(self.args, recipeId=S, requestId="two")
        self.assertEqual(self.tool("log_recipe", **other)["status"], "needs_comparison")
        self.assertEqual(len(self.tool("list_logs")["logs"]), 1)
        self.tool("log_recipe", **other, comparisons=[dict(recipeId=R, answer="new")])
        self.tool("log_recipe", recipeId=S, cookedOn="2025-03-01", requestId="three")
        self.assertEqual(
            [l["score"] for l in self.tool("list_logs")["logs"]], [10, 10, 7]
        )
        self.service.delete_recipe(S)
        self.assertNotIn("score", self.tool("list_logs")["logs"][0])
        self.assertEqual(self.tool("preview_ranking", recipeId=R)["score"], 8.5)

    def test_invalid(self):
        for patch in [
            dict(cookedOn="9999-01-01"),
            dict(notes="a" * 2001),
            dict(score=0),
            dict(mealType="x"),
            dict(companionIds=["x"]),
        ]:
            with self.assertRaises(Invalid):
                self.tool("log_recipe", **dict(self.args, **patch))
        self.assertEqual(self.tool("list_logs")["logs"], [])
        for spec in social_tools:
            args = {k: "x" for k in spec["inputSchema"]["required"]}
            result = rpc(
                dict(
                    id=1,
                    jsonrpc="2.0",
                    method="tools/call",
                    params=dict(name=spec["name"], arguments=args),
                ),
                None,
                None,
                None,
                self.service,
            )["result"]
            self.assertIn("personal", result["content"][0]["text"])

    def test_photos_and_backup(self):
        log = self.service.call(
            "log_recipe", dict(self.args, photos=["data:image/jpeg;base64,/9j/AA=="]), A
        )
        self.assertEqual(
            self.service.photo(log["owner"], log["id"], 0), bytes.fromhex("ffd8ff00")
        )
        self.assertNotIn("photos", log)
        self.assertIn("socialPhoto", [r["kind"] for r in self.service.backup()])
        with self.assertRaises(Invalid):
            self.tool("update_log", logId=log["id"], photos=[])
        self.service.call("update_log", dict(logId=log["id"], photos=[]), A)
        self.assertEqual(self.tool("list_logs")["logs"][0]["photoCount"], 0)
        self.assertIsNone(self.service.photo(log["owner"], log["id"], 0))
        self.assertIsNone(self.service.photo(log["owner"], "0" * 64, 0))

    def test_date_without_offset(self):
        from datetime import datetime, timedelta, timezone

        east = (datetime.now(timezone.utc) + timedelta(hours=14)).date()
        args = dict(self.args, requestId="east", cookedOn=east.isoformat())
        self.assertEqual(
            self.service.call("log_recipe", args, A)["cookedOn"], args["cookedOn"]
        )
        late = (east + timedelta(days=1)).isoformat()
        with self.assertRaises(Invalid):
            self.service.call("log_recipe", dict(args, requestId="x", cookedOn=late), A)
        with self.assertRaises(Invalid):
            self.service.call(
                "log_recipe", dict(args, requestId="y", utcOffset=-720), A
            )

    def test_category_change_and_manual_order(self):
        self.tool("log_recipe", **self.args)
        self.tags = "Dinner"
        self.assertEqual(
            self.tool("preview_ranking", recipeId=R)["status"], "choose_category"
        )
        self.assertEqual(self.tool("list_logs")["logs"][0]["category"], "Pasta")
        order = {"Dinner": {"liked": [dict(id=i) for i in "abc"]}}
        self.assertEqual(set_score(order, "a", 8.9)["rank"], 1)
        self.assertEqual(set_score(order, "b", 8.9)["rank"], 2)
