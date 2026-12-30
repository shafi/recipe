"""One versioned document per cook keeps log and ranking updates atomic."""

import base64, hashlib, os, re, uuid
from datetime import date, datetime, timezone, timedelta
from urllib.error import HTTPError

if __package__:
    from .cooks import Cooks
    from .favorites import account_key
    from .ranking import Invalid, require, place, remove, scores, set_score
    from .stats import compute, ingredient_names
else:
    from cooks import Cooks
    from favorites import account_key
    from ranking import Invalid, require, place, remove, scores, set_score
    from stats import compute, ingredient_names


def day(value):
    try:
        d = date.fromisoformat(value)
        require(d.isoformat() == value, "Use YYYY-MM-DD.")
        return d
    except (TypeError, ValueError):
        raise Invalid("Use a calendar date in YYYY-MM-DD format.")


def now():
    return datetime.now(timezone.utc).isoformat()


def empty(owner, name):
    return dict(owner=owner, name=name, order={}, logs={})


def validate_details(args, members, owner):
    patch = {}
    if "cookMinutes" in args:
        minutes = args["cookMinutes"]
        require(
            type(minutes) == int and 0 <= minutes <= 1440,
            "Use cookMinutes from 1 to 1440, or 0 for not recorded.",
        )
        patch["cookMinutes"] = minutes or None
    if "cookedOn" in args:
        # Without the cook's offset, accept any date that is today somewhere.
        offset = args.get("utcOffset", 840)
        require(type(offset) == int and -720 <= offset <= 840, "Invalid time zone.")
        require(
            day(args["cookedOn"])
            <= (datetime.now(timezone.utc) + timedelta(minutes=offset)).date(),
            "Choose today or a past date.",
        )
        patch["cookedOn"] = args["cookedOn"]
    if "mealType" in args:
        require(
            args["mealType"] in ("", "breakfast", "lunch", "dinner", "snack/dessert"),
            "Choose breakfast, lunch, dinner, snack/dessert or an empty string.",
        )
        patch["mealType"] = args["mealType"]
    for field, limit in (("notes", 2000), ("labels", 500)):
        if field in args:
            value = args[field]
            require(
                isinstance(value, str) and len(value) <= limit,
                f"Use at most {limit} characters for {field}.",
            )
            patch[field] = value.strip()
    if "companionIds" in args:
        ids = args["companionIds"]
        require(
            isinstance(ids, list)
            and all(isinstance(i, str) and i in members and i != owner for i in ids),
            "Select other members using search_members.",
        )
        patch["companionIds"] = list(dict.fromkeys(ids))
    return patch


def view(doc, log, ratings, detail=False):
    result = {
        k: v
        for k, v in log.items()
        if k not in ("comments", "hearts", "photos", "ingredients")
    }
    result.update(
        owner=doc["owner"],
        name=doc["name"],
        photoCount=len(log["photos"]),
        heartCount=len(log["hearts"]),
        commentCount=len(log["comments"]),
        **ratings.get(log["recipeId"], {}),
    )
    if detail:
        result.update(hearts=log["hearts"], comments=log["comments"])
    return result


def backfill(doc, recipes, ratings):
    """Snapshot ingredients and category on logs saved before stats existed."""
    changed = False
    for log in doc["logs"].values():
        recipe = recipes.get(log["recipeId"], {})
        if "ingredients" not in log:
            log["ingredients"] = ingredient_names(recipe.get("ingredients"))
            changed = True
        if "category" not in log:
            tags = [t.strip() for t in str(recipe.get("tags") or "").split(",")]
            log["category"] = ratings.get(log["recipeId"], {}).get("category") or next(
                (t for t in tags if t), "Uncategorized"
            )
            changed = True
    return changed


class Social:
    def __init__(self, db, recipes):
        self.db, self.recipes = db, recipes
        self.cooks = Cooks(self)

    def records(self):
        result = self.db(
            "_search",
            dict(
                size=10000,
                track_total_hits=True,
                seq_no_primary_term=True,
                query={"exists": {"field": "owner"}},
            ),
        )["hits"]
        require(
            len(result["hits"]) == result["total"]["value"],
            "Member index exceeds capacity.",
        )
        return {hit["_source"]["owner"]: hit for hit in result["hits"]}

    def commit(self, doc, hit):
        key = doc["owner"]
        path = (
            f"_doc/{key}?if_seq_no={hit['_seq_no']}&if_primary_term={hit['_primary_term']}&"
            if hit
            else f"_create/{key}?"
        )
        self.db(path + "refresh=true", doc, "PUT")

    def register(self, user):
        key = account_key(user)
        try:
            hit = self.db("_doc/" + key)
        except HTTPError as e:
            e.close()
            if e.code != 404:
                raise
            hit = None
        if not hit or hit["_source"]["name"] != user["name"]:
            doc = hit["_source"] if hit else empty(key, user["name"])
            doc["name"] = user["name"]
            self.commit(doc, hit)

    def delete_recipe(self, rid):
        for _ in range(10):
            try:
                for hit in self.records().values():
                    doc = hit["_source"]
                    if rid in scores(doc["order"]):
                        remove(doc["order"], rid)
                        self.commit(doc, hit)
                return
            except HTTPError as e:
                e.close()
                if e.code != 409:
                    raise
        raise Invalid("Recipe rankings changed. Retry deletion.")

    def recipe(self, rid):
        require(
            isinstance(rid, str) and re.fullmatch("[a-f0-9]{32,64}", rid),
            "Supply a valid recipeId.",
        )
        try:
            recipe = self.recipes(
                "_doc/" + rid + "?_source_includes=kind,title,tags,ingredients"
            )["_source"]
        except HTTPError as e:
            e.close()
            if e.code != 404:
                raise
            raise Invalid("Recipe no longer available.")
        require(recipe.get("kind") == "recipe", "Choose a recipe.")
        return dict(recipe, id=rid)

    def pictures(self, values, old):
        require(
            isinstance(values, list) and len(values) <= 6, "Choose up to six pictures."
        )
        keys = []
        for val in values:
            if type(val) == int and 0 <= val < len(old):
                keys.append(old[val])
                continue
            require(
                isinstance(val, str)
                and len(val) < 2000000
                and val.startswith("data:image/jpeg;base64,/9j/"),
                "Choose a smaller JPEG.",
            )
            raw = base64.b64decode(val.split(",")[1], validate=True)
            key = "photo-" + hashlib.sha256(raw).hexdigest()
            self.db("_doc/" + key, dict(image=val.split(",")[1]), "PUT")
            keys.append(key)
        return keys

    def photo(self, owner, lid, index):
        try:
            doc = self.db(
                "_doc/" + owner + "?_source_includes=logs." + lid + ".photos"
            )["_source"]
            key = doc["logs"][lid]["photos"][index]
            return base64.b64decode(self.db("_doc/" + key)["_source"]["image"])
        except HTTPError as e:
            e.close()
            if e.code != 404:
                raise
        except (KeyError, IndexError):
            pass
        return None

    def backup(self):
        for hit in self.records().values():
            doc = hit["_source"]
            yield dict(kind="social", data=doc)
            for log in doc["logs"].values():
                for key in log["photos"]:
                    yield dict(
                        kind="socialPhoto",
                        key=key,
                        data=self.db("_doc/" + key)["_source"],
                    )

    def call(self, name, args, user):
        require(user, "Social tools require a personal Saffron token.")
        require(isinstance(args, dict), "Supply named fields.")
        if name in ("get_cook", "update_cook"):
            return self.cooks.call(name, args, user)
        for _ in range(12):
            try:
                return self.run(name, args, user)
            except HTTPError as e:
                e.close()
                if e.code != 409:
                    raise
        raise Invalid("Another member is saving. Retry with the same requestId.")

    def run(self, name, a, user):
        me = account_key(user)
        hits = self.records()
        members = {k: h["_source"]["name"] for k, h in hits.items()}
        members.setdefault(me, user["name"])
        docs = {k: h["_source"] for k, h in hits.items()}
        doc = docs.setdefault(me, empty(me, user["name"]))
        if name in ("comment_on_log", "heart_log") and me not in hits:
            self.register(user)
        if name == "search_members":
            return dict(
                me=me,
                members=[
                    dict(id=k, name=v)
                    for k, v in members.items()
                    if a.get("query", "").casefold() in v.casefold()
                ],
                labels=sorted(
                    {
                        x.strip()
                        for l in doc["logs"].values()
                        for x in l["labels"].split(",")
                        if x.strip()
                    }
                ),
            )
        if name == "list_logs":
            logs = []
            for key in ("from", "to"):
                if key in a:
                    day(a[key])
            for owner, d in docs.items():
                if a.get("memberId", owner) != owner:
                    continue
                ratings = scores(d["order"])
                for l in d["logs"].values():
                    if a.get("recipeId", l["recipeId"]) == l["recipeId"] and a.get(
                        "from", ""
                    ) <= l["cookedOn"] <= a.get("to", "9999-12-31"):
                        logs.append(
                            dict(view(d, l, ratings), hearted=me in l["hearts"])
                        )
            logs.sort(
                key=lambda l: (l["cookedOn"], l["createdAt"], l["id"]), reverse=True
            )
            return dict(logs=logs, members=members, me=me)
        if name == "get_my_stats":
            for key in ("from", "to"):
                if key in a:
                    day(a[key])
            recipes = self.all_recipes()
            ratings = scores(doc["order"])
            if backfill(doc, recipes, ratings):
                self.commit(doc, hits.get(me))
            return compute(
                me,
                user["subject"],
                docs,
                recipes,
                ratings,
                a.get("from", ""),
                a.get("to", "9999-12-31"),
            )
        rid = a.get("recipeId")
        if name in ("preview_ranking", "log_recipe", "set_recipe_score"):
            order = doc["order"]
            if name == "set_recipe_score":
                require(
                    a.get("suggested") is True or "score" in a,
                    "Supply score or suggested=true.",
                )
                result = set_score(
                    order, rid, None if a.get("suggested") else a["score"]
                )
                self.commit(doc, hits.get(me))
                return result
            if name == "log_recipe":
                req = a.get("requestId")
                require(
                    isinstance(req, str) and 0 < len(req.strip()) <= 128,
                    "Use a unique requestId for each cook.",
                )
                lid = hashlib.sha256((me + req).encode()).hexdigest()
                if lid in doc["logs"]:
                    return self.saved(doc, lid)
                require("cookedOn" in a, "Supply cookedOn.")
            recipe = self.recipe(rid)
            result = place(order, recipe, a)
            if result["status"] == "needs_comparison":
                other = result["compareWith"]
                other["title"] = self.recipe(other["id"])["title"]
            if name == "preview_ranking":
                return result
            require(
                result["status"] != "needs_reaction",
                "Ask how it was and supply a reaction.",
            )
            if result["status"] not in ("placed", "repeat"):
                return result
            log = dict(
                id=lid,
                recipeId=rid,
                recipeTitle=recipe["title"],
                createdAt=now(),
                hearts=[],
                comments=[],
                labels="",
                notes="",
                companionIds=[],
                mealType="",
                cookMinutes=None,
                category=result["category"],
                ingredients=ingredient_names(recipe.get("ingredients")),
            )
            log.update(validate_details(a, members, me))
            log["photos"] = self.pictures(a.get("photos", []), [])
            doc["logs"][lid] = log
            self.commit(doc, hits.get(me))
            return self.saved(doc, lid)
        lid = a.get("logId")
        require(isinstance(lid, str), "Supply logId.")
        doc = next((d for d in docs.values() if lid in d["logs"]), None)
        require(doc, "Log no longer available.")
        owner = doc["owner"]
        log = doc["logs"][lid]
        if name == "get_log":
            return dict(
                view(doc, log, scores(doc["order"]), True), members=members, me=me
            )
        if name in ("delete_log", "update_log"):
            require(me == owner, "Only the cook can change this log.")
            if name == "delete_log":
                del doc["logs"][lid]
                if not any(
                    l["recipeId"] == log["recipeId"] for l in doc["logs"].values()
                ):
                    remove(doc["order"], log["recipeId"])
            else:
                log.update(validate_details(a, members, owner))
                if "photos" in a:
                    log["photos"] = self.pictures(a["photos"], log["photos"])
        elif name == "remove_my_tag":
            log["companionIds"] = [k for k in log["companionIds"] if k != me]
        elif name == "heart_log":
            require(me != owner, "You cannot heart your own log.")
            require(type(a.get("heart")) == bool, "Set heart to true or false.")
            log["hearts"] = [k for k in log["hearts"] if k != me] + (
                [me] if a["heart"] else []
            )
        elif name == "comment_on_log":
            text = a.get("text")
            require(
                isinstance(text, str) and text.strip() and len(text) <= 1000,
                "Enter a comment of 1–1000 characters.",
            )
            log["comments"].append(
                dict(id=uuid.uuid4().hex, author=me, text=text.strip(), createdAt=now())
            )
        elif name == "delete_comment":
            comment = next(
                (c for c in log["comments"] if c["id"] == a.get("commentId")), None
            )
            require(
                comment and me in (owner, comment["author"]),
                "Only the commenter or cook can delete this comment.",
            )
            log["comments"].remove(comment)
        else:
            raise Invalid("Unknown social action.")
        self.commit(doc, hits[owner])
        return (
            True if name == "delete_log" else view(doc, log, scores(doc["order"]), True)
        )

    def all_recipes(self):
        result = {}
        while True:
            hits = self.recipes(
                "_search",
                dict(
                    query={"term": {"kind": "recipe"}},
                    _source=["title", "tags", "ingredients", "addedById"],
                    size=500,
                    sort=["_doc"],
                    **({"from": len(result)} if result else {}),
                ),
            )["hits"]["hits"]
            result.update((h["_id"], h["_source"]) for h in hits)
            if len(hits) < 500:
                return result

    def saved(self, doc, lid):
        origin = os.getenv("APP_ORIGIN", "https://recipes.shafi.org")
        return dict(
            view(doc, doc["logs"][lid], scores(doc["order"])),
            url=origin + "/?log=" + lid,
        )
