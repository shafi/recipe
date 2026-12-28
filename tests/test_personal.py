import unittest
from unittest.mock import Mock, patch
from app.personal import Tokens
from app.agent import call


class PersonalTests(unittest.TestCase):
    def setUp(self):
        self.db = Mock(return_value={"hits": {"hits": []}})
        self.tokens = Tokens(self.db)
        self.user = dict(subject="pat", name="Pat")
        self.created = self.tokens.create(self.user, "Phone", 30)
        self.record = self.db.call_args.args[1]
        self.header = "Bearer " + self.created["token"]
        self.db.return_value = {"_source": self.record}

    def test_token(self):
        self.assertNotIn(self.created["token"], str(self.record))
        self.assertEqual(self.tokens.authenticate(self.header), self.user)
        self.assertIsNone(self.tokens.authenticate(self.header[:-2] + "!"))
        suffix = "x" if self.header[-1] != "x" else "y"
        self.assertIsNone(self.tokens.authenticate(self.header[:-1] + suffix))
        with patch("app.personal.time.time", return_value=self.record["expires"]):
            self.assertIsNone(self.tokens.authenticate(self.header))

    def test_legacy_token_denied(self):
        del self.record["group"]
        self.assertIsNone(self.tokens.authenticate(self.header))

    def test_owner(self):
        self.assertFalse(self.tokens.revoke({"subject": "sam"}, self.created["id"]))
        self.assertTrue(self.tokens.revoke(self.user, self.created["id"]))
        self.assertEqual(self.db.call_args.kwargs["method"], "DELETE")
        self.db.return_value = {
            "hits": {"hits": [dict(_id=self.created["id"], _source=self.record)]}
        }
        visible = self.tokens.list(self.user)
        self.assertEqual(set(visible[0]), {"id", "name", "created", "expires"})
        self.assertEqual(
            self.db.call_args.args[1]["query"]["bool"]["filter"][0],
            {"term": {"owner": "pat"}},
        )

    def test_agent_credit(self):
        call(
            "add_recipe",
            dict(title="Rice", ingredients="rice", steps="Steam"),
            self.db,
            None,
            self.user,
        )
        self.assertEqual(self.db.call_args.args[1]["addedBy"], "Pat")
        self.assertEqual(self.db.call_args.args[1]["addedById"], "pat")
