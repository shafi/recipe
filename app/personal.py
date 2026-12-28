"""Per-client bearer tokens kept outside the shared cookbook."""

import hashlib
import hmac
import re
import secrets
import time
from urllib.error import HTTPError


def digest(value):
    return hashlib.sha256(value.encode()).hexdigest()


class Tokens:
    def __init__(self, db):
        self.db = db

    def lookup(self, ident):
        if not re.fullmatch("[a-f0-9]{32}", ident):
            return None
        try:
            return self.db("_doc/" + ident)["_source"]
        except HTTPError as exc:
            if exc.code != 404:
                raise
            return None

    def list(self, user):
        query = {
            "bool": {
                "filter": [
                    {"term": {"owner": user["subject"]}},
                    {"range": {"expires": {"gt": int(time.time())}}},
                ]
            }
        }
        rows = self.db(
            "_search",
            {
                "query": query,
                "size": 50,
                "sort": [{"created": "desc"}],
                "_source": ["name", "created", "expires"],
            },
        )
        return [
            dict(
                id=r["_id"],
                **{k: r["_source"][k] for k in ("name", "created", "expires")}
            )
            for r in rows["hits"]["hits"]
        ]

    def create(self, user, name, days):
        if (
            not isinstance(name, str)
            or not 1 <= len(name.strip()) <= 64
            or days not in (7, 30, 90, 365)
        ):
            raise ValueError("Invalid name or lifetime")
        if len(self.list(user)) >= 20:
            raise ValueError("Token limit")
        ident = secrets.token_hex(16)
        token = "saf_" + ident + "." + secrets.token_urlsafe(32)
        now = int(time.time())
        record = dict(
            name=name.strip(),
            owner=user["subject"],
            group="/saffron",
            creator=user["name"],
            created=now,
            expires=now + days * 86400,
            verifier=digest(token),
        )
        self.db("_create/" + ident + "?refresh=true", record, "PUT")
        return dict(id=ident, token=token, expires=record["expires"])

    def revoke(self, user, ident):
        record = self.lookup(ident)
        if not record or record["owner"] != user["subject"]:
            return False
        self.db("_doc/" + ident + "?refresh=true", method="DELETE")
        return True

    def authenticate(self, authorization):
        match = re.fullmatch(
            r"Bearer (saf_([a-f0-9]{32})\.[A-Za-z0-9_-]{43})", authorization
        )
        if not match:
            return None
        record = self.lookup(match[2])
        if (
            not record
            or record.get("group") != "/saffron"
            or record["expires"] <= time.time()
            or not hmac.compare_digest(record["verifier"], digest(match[1]))
        ):
            return None
        return dict(name=record["creator"], subject=record["owner"])
