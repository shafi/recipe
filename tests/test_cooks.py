import base64, io, unittest
from copy import deepcopy
from urllib.error import HTTPError

from app.cooks import apply
from app.ranking import Invalid
from app.social import Social

A, B = dict(subject="a", name="A"), dict(subject="b", name="B")
R = "c" * 32
JPEG = "data:image/jpeg;base64," + base64.b64encode(b"\xff\xd8\xff\xe0photo").decode()


class Versioned:
    """Elasticsearch-like store: conditional writes fail with 409 on a stale version."""

    def __init__(self):
        self.docs, self.before_write = {}, None

    def __call__(self, path, data=None, method=None):
        if path == "_search":
            hits = [deepcopy(d) for d in self.docs.values() if "owner" in d["_source"]]
            return dict(hits=dict(total=dict(value=len(hits)), hits=hits))
        key, _, query = path.partition("?")
        kind, key = key.split("/", 1)
        if method != "PUT":
            if key not in self.docs:
                raise HTTPError("", 404, "", None, io.BytesIO())
            return deepcopy(self.docs[key])
        if self.before_write:
            hook, self.before_write = self.before_write, None
            hook()
        current = self.docs.get(key)
        if kind == "_create" and current:
            raise HTTPError("", 409, "", None, io.BytesIO())
        if "if_seq_no=" in query:
            seq = int(query.split("if_seq_no=")[1].split("&")[0])
            if not current or current["_seq_no"] != seq:
                raise HTTPError("", 409, "", None, io.BytesIO())
        self.docs[key] = dict(
            _source=deepcopy(data),
            _seq_no=(current["_seq_no"] + 1) if current else 0,
            _primary_term=1,
        )


def begin(cook="r1", **extra):
    return dict(op="start", cook=cook, recipeId=R, started=1000, servings=4, scale=1, anchor=-1, system="original", smart=True, **extra)


class CookTests(unittest.TestCase):
    def setUp(self):
        self.db = Versioned()
        self.social = Social(self.db, None)

    def update(self, user, *ops):
        return self.social.call("update_cook", dict(ops=list(ops)), user)["cook"]

    def test_devices_share_one_cook(self):
        self.update(A, begin(), dict(op="step", cook="r1", value=2))
        # A second device reads the same cook and adds to it.
        self.assertEqual(self.social.call("get_cook", {}, A)["cook"]["step"], 2)
        cook = self.update(
            A,
            dict(op="note", cook="r1", id="n1", step=2, text=" more garlic "),
            dict(op="timer", cook="r1", id="t1", label="Simmer", end=5000),
            dict(op="check", cook="r1", index=3, on=True),
        )
        self.assertEqual(cook["notes"], [dict(id="n1", step=2, text="more garlic")])
        self.assertEqual(cook["timers"][0]["label"], "Simmer")
        self.assertEqual(cook["checked"], [3])
        # Other members have their own cook and can't see this one.
        self.assertIsNone(self.social.call("get_cook", {}, B)["cook"])

    def test_concurrent_devices_keep_both_changes(self):
        self.update(A, begin())

        def phone_writes_first():
            self.update(A, dict(op="note", cook="r1", id="phone", step=0, text="from phone"))

        self.db.before_write = phone_writes_first
        cook = self.update(A, dict(op="note", cook="r1", id="laptop", step=0, text="from laptop"))
        self.assertEqual([n["id"] for n in cook["notes"]], ["phone", "laptop"])

    def test_repeated_and_stale_changes(self):
        self.update(A, begin())
        note = dict(op="note", cook="r1", id="n1", step=0, text="once")
        self.update(A, note, note)
        self.assertEqual(len(self.update(A, note)["notes"]), 1)
        # Starting the same cook again keeps it; a change for an old cook is ignored.
        self.assertEqual(len(self.update(A, begin())["notes"]), 1)
        self.update(A, begin("r2"))
        cook = self.update(A, dict(op="note", cook="r1", id="late", step=0, text="old cook"))
        self.assertEqual((cook["requestId"], cook["notes"]), ("r2", []))
        self.assertIsNone(self.update(A, dict(op="discard", cook="r2")))
        self.assertIsNone(self.update(A, dict(op="step", cook="r2", value=1)))

    def test_finish_review_and_timers(self):
        self.update(A, begin(), dict(op="timer", cook="r1", id="t1", label="Rest", end=9))
        cook = self.update(
            A,
            dict(op="rang", cook="r1", id="t1"),
            dict(op="finish", cook="r1", at=60000),
            dict(op="reviewNotes", cook="r1", text="Tidy notes"),
        )
        self.assertTrue(cook["timers"][0]["rang"])
        self.assertEqual((cook["finished"], cook["reviewNotes"]), (60000, "Tidy notes"))
        cook = self.update(A, dict(op="finish", cook="r1", at=None), dict(op="clearTimer", cook="r1", id="t1"))
        self.assertEqual((cook["finished"], cook["timers"]), (None, []))

    def test_photos_are_private_to_the_cook(self):
        cook = self.update(A, begin(), dict(op="photo", cook="r1", id="p1", data=JPEG))
        key = cook["photos"][0]["key"]
        self.assertTrue(key.startswith("photo-"))
        self.assertEqual(self.social.cooks.photo(A, key), base64.b64decode(JPEG.split(",")[1]))
        self.assertIsNone(self.social.cooks.photo(B, key))
        self.update(A, dict(op="dropPhoto", cook="r1", id="p1"))
        self.assertIsNone(self.social.cooks.photo(A, key))

    def test_cooks_stay_out_of_member_lists_and_backups(self):
        self.update(A, begin(), dict(op="note", cook="r1", id="n1", step=0, text="secret"))
        self.assertEqual(self.social.records(), {})
        self.assertEqual(list(self.social.backup()), [])

    def test_rejects_bad_changes(self):
        self.update(A, begin())
        for ops in (
            [],
            [dict(op="unknown", cook="r1")],
            [dict(op="step", cook="r1", value=True)],
            [dict(op="note", cook="r1", id="bad id!", step=0, text="x")],
            [dict(op="note", cook="r1", id="n", step=0, text="x" * 301)],
            [dict(op="photo", cook="r1", id="p", data="data:image/png;base64,AAAA")],
            [dict(begin("r3"), recipeId="../etc")],
            [dict(begin("r3"), system="imperial")],
        ):
            with self.assertRaises(Invalid, msg=ops):
                self.update(A, *ops)
        many = [dict(op="note", cook="r1", id=f"n{i}", step=0, text="x") for i in range(50)]
        self.update(A, *many)
        self.update(A, *[dict(op="note", cook="r1", id=f"m{i}", step=0, text="x") for i in range(50)])
        with self.assertRaises(Invalid):
            self.update(A, dict(op="note", cook="r1", id="over", step=0, text="x"))

    def test_apply_ignores_changes_without_a_cook(self):
        self.assertIsNone(apply(None, dict(op="note", cook="r1", id="n", step=0, text="x"), None))
