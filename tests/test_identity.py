import unittest
from unittest.mock import patch, Mock
from urllib.parse import parse_qs, urlsplit
from app.identity import Identity


class Login(unittest.TestCase):
    def setUp(self):
        self.issuer = "https://login.example/realms/test"
        meta = dict(
            issuer=self.issuer,
            authorization_endpoint=self.issuer + "/auth",
            token_endpoint=self.issuer + "/token",
            jwks_uri=self.issuer + "/keys",
        )
        with patch("app.identity.fetch", return_value=meta):
            self.app = Identity(
                self.issuer, "https://recipes.example", "cook", "secret"
            )
        self.app.keys = Mock()
        url, cookie = self.app.login()
        self.key = cookie.split(";")[0].split("=")[1]
        self.params = parse_qs(urlsplit(url).query)
        self.path = "/oidc/callback?code=abc&state=" + self.params["state"][0]

    def test_missing_or_unrelated_group(self):
        claims = dict(
            sub="123", nonce=self.params["nonce"][0], preferred_username="Pat"
        )
        with patch("app.identity.fetch", return_value={"id_token": "test"}), patch(
            "app.identity.jwt.decode", return_value=claims
        ):
            for groups in (
                None,
                [],
                "/saffron",
                ["/other/saffron"],
                ["/saffron/guests"],
            ):
                claims["saffron_groups"] = groups
                url, cookie = self.app.login()
                params = parse_qs(urlsplit(url).query)
                claims["nonce"] = params["nonce"][0]
                key = cookie.split(";")[0].split("=")[1]
                self.assertIsNone(
                    self.app.callback_user(
                        "/oidc/callback?code=abc&state=" + params["state"][0], key
                    )
                )

    def test_unapproved_callback(self):
        handler = Mock(path="/oidc/callback", command="GET", headers={})
        with patch.object(self.app, "callback_user", return_value=None):
            self.app.route(handler)
        self.assertEqual(handler.send.call_args.args[1], 403)
        self.assertFalse(self.app.sessions)

    def test_approved_callback(self):
        handler = Mock(path="/oidc/callback", command="GET", headers={})
        with patch.object(self.app, "callback_user", return_value={"subject": "123"}):
            self.app.route(handler)
        self.assertEqual(handler.redirect.call_args.args[0], "/")
        self.assertEqual(len(self.app.sessions), 1)

    def test_shared_recipe_redirect(self):
        for target in ("/?recipe=" + "b" * 32, "/share/apple-pie"):
            with self.subTest(target=target):
                self.check_redirect(target)

    def check_redirect(self, target):
        handler = Mock(path=target, command="GET", headers={})
        self.app.route(handler)
        url, flow = handler.redirect.call_args.args
        params = parse_qs(urlsplit(url).query)
        handler.path = "/oidc/callback?code=test&state=" + params["state"][0]
        handler.headers = {"Cookie": flow.split(";")[0]}
        with patch("app.identity.fetch", return_value={"id_token": "test"}), patch(
            "app.identity.jwt.decode",
            return_value=dict(
                sub="1",
                name="Pat",
                nonce=params["nonce"][0],
                saffron_groups=["/saffron"],
            ),
        ):
            self.app.route(handler)
        self.assertEqual(handler.redirect.call_args.args[0], target)

    def test_untrusted_return_path_ignored(self):
        handler = Mock(path="/?recipe=https://example.org", command="GET", headers={})
        self.app.route(handler)
        handler.redirect.assert_called_once_with("/login")

    def test_state(self):
        with self.assertRaises(ValueError):
            self.app.callback_user(self.path + "bad", self.key)
        with self.assertRaises(ValueError):
            self.app.callback_user(self.path, "other")

    def test_login(self):
        with patch(
            "app.identity.fetch", return_value={"id_token": "test"}
        ) as fetch, patch(
            "app.identity.jwt.decode",
            return_value=dict(
                sub="123",
                nonce=self.params["nonce"][0],
                preferred_username="Pat",
                saffron_groups=["/other", "/saffron"],
            ),
        ) as decode:
            user = self.app.callback_user(self.path, self.key)
            self.assertEqual(user, dict(subject="123", name="Pat"))
            self.assertIn("code_verifier", fetch.call_args.args[1])
            self.assertEqual(decode.call_args.kwargs["audience"], "cook")
            self.assertEqual(decode.call_args.kwargs["issuer"], self.issuer)
            with self.assertRaises(ValueError):
                self.app.callback_user(self.path, self.key)

    def test_nonce(self):
        with patch("app.identity.fetch", return_value={"id_token": "test"}), patch(
            "app.identity.jwt.decode", return_value=dict(sub="123", nonce="wrong")
        ):
            with self.assertRaises(ValueError):
                self.app.callback_user(self.path, self.key)


class Attribution(unittest.TestCase):
    def test_creator_is_server_assigned(self):
        from app.identity import attribute

        user = {"subject": "abc", "name": "Pat"}
        payload = {"kind": "recipe", "addedBy": "Wrong", "addedById": "other"}
        created = attribute(payload.copy(), user, True)
        self.assertEqual((created["addedBy"], created["addedById"]), ("Pat", "abc"))
        self.assertEqual(attribute(payload, user, False), {"kind": "recipe"})
