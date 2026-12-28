import json
import unittest
from unittest.mock import patch
from app import feedback


class FeedbackTests(unittest.TestCase):
    def setUp(self):
        feedback._recent.clear()

    @patch.object(feedback, "TOKEN")
    @patch.object(feedback, "HTTPSConnection")
    def test_submit(self, connection, token):
        token.read_text.return_value = "test"
        client = connection.return_value
        response = client.getresponse.return_value
        response.status = 201
        response.read.return_value = b'{"number": 42}'
        data = dict(title="Idea", details="More\noptions", name="private")
        self.assertEqual(feedback.submit("pat", data), ({"number": 42}, 201))
        method, path, body, headers = client.request.call_args.args
        self.assertEqual((method, path), ("POST", "/repos/shafi/recipe/issues"))
        self.assertEqual(headers["Authorization"], "Bearer test")
        self.assertEqual(json.loads(body), dict(title="[Feedback] Idea", body="    More\n    options"))
        self.assertEqual(feedback.submit("pat", data)[1], 429)
        response.status = 403
        self.assertEqual(feedback.submit("other", data)[1], 502)

    @patch.object(feedback, "TOKEN")
    def test_validation_and_manual(self, token):
        token.is_file.return_value = False
        for title in (" ", "a\nb", "x" * 121, None):
            self.assertEqual(feedback.submit("pat", dict(title=title, details="d"))[1], 400)
        self.assertEqual(feedback.submit("pat", dict(title="t", details="d")), ({"manual": True}, 200))
