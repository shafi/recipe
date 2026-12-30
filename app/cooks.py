"""Each member's in-progress Cook mode session, shared by all their devices.

Devices send small changes ("ops") rather than whole states, and each batch is applied to
the latest stored version with a conditional write, so two devices can't overwrite each
other. The document key starts with "cook-" and has no "owner" field, so member lists and
backups never include it.
"""

import base64, re
from urllib.error import HTTPError

if __package__:
    from .favorites import account_key
    from .ranking import Invalid, require
else:
    from favorites import account_key
    from ranking import Invalid, require

HEX = re.compile(r"^[0-9a-f]{32,64}$")
ID = re.compile(r"^[A-Za-z0-9-]{1,64}$")
SYSTEMS = ("original", "metric", "us")
TIME = 10**14  # Milliseconds; far beyond any real date.


def text(value, limit, name, empty=False):
    require(
        isinstance(value, str) and len(value) <= limit and (empty or value.strip()),
        f"Use a {name} of up to {limit} characters.",
    )
    return value.strip() if not empty else value


def integer(value, low, high, name):
    require(type(value) == int and low <= value <= high, f"Invalid {name}.")
    return value


def number(value, low, high, name):
    require(
        type(value) in (int, float) and low < value <= high, f"Invalid {name}."
    )
    return value


def ident(op):
    value = op.get("id")
    require(isinstance(value, str) and ID.match(value), "Invalid id.")
    return value


def start(op):
    require(HEX.match(str(op.get("recipeId", ""))), "Invalid recipe.")
    require(op.get("system", "original") in SYSTEMS, "Invalid units.")
    require(type(op.get("smart", True)) == bool, "Invalid scaling.")
    return dict(
        recipeId=op["recipeId"],
        requestId=text(op.get("cook"), 128, "requestId"),
        started=integer(op.get("started"), 0, TIME, "start time"),
        finished=None,
        servings=number(op.get("servings", 1), 0, 100000, "servings"),
        scale=number(op.get("scale", 1), 0, 1000, "scale"),
        anchor=integer(op.get("anchor", -1), -1, 999, "anchor"),
        system=op.get("system", "original"),
        smart=op.get("smart", True),
        step=-1,
        checked=[],
        notes=[],
        photos=[],
        timers=[],
        reviewNotes=None,
    )


def apply(state, op, store_photo):
    """Apply one change. Changes for an older cook are ignored rather than rejected,
    because another device may have stopped or replaced it."""
    require(isinstance(op, dict) and isinstance(op.get("op"), str), "Invalid change.")
    kind = op["op"]
    if kind == "start":
        if state and state["requestId"] == op.get("cook"):
            return state
        return start(op)
    if not state or op.get("cook") != state["requestId"]:
        return state
    if kind == "discard":
        return None
    if kind == "step":
        state["step"] = integer(op.get("value"), -1, 999, "step")
    elif kind == "check":
        index = integer(op.get("index"), 0, 999, "ingredient")
        require(type(op.get("on")) == bool, "Invalid checkbox.")
        state["checked"] = sorted(
            ({*state["checked"], index} if op["on"] else set(state["checked"]) - {index})
        )
    elif kind == "note":
        note = dict(
            id=ident(op),
            step=integer(op.get("step"), -1, 999, "step"),
            text=text(op.get("text"), 300, "note"),
        )
        if all(n["id"] != note["id"] for n in state["notes"]):
            require(len(state["notes"]) < 100, "Keep up to 100 notes.")
            state["notes"].append(note)
    elif kind == "dropNote":
        state["notes"] = [n for n in state["notes"] if n["id"] != op.get("id")]
    elif kind == "timer":
        timer = dict(
            id=ident(op),
            label=text(op.get("label"), 120, "timer name"),
            end=integer(op.get("end"), 0, TIME, "timer end"),
            rang=False,
        )
        if all(t["id"] != timer["id"] for t in state["timers"]):
            require(len(state["timers"]) < 20, "Keep up to 20 timers.")
            state["timers"].append(timer)
    elif kind == "clearTimer":
        state["timers"] = [t for t in state["timers"] if t["id"] != op.get("id")]
    elif kind == "rang":
        for t in state["timers"]:
            if t["id"] == op.get("id"):
                t["rang"] = True
    elif kind == "photo":
        pid = ident(op)
        if all(p["id"] != pid for p in state["photos"]):
            require(len(state["photos"]) < 6, "Logs keep up to six pictures.")
            state["photos"].append(dict(id=pid, key=store_photo(op.get("data"))))
    elif kind == "dropPhoto":
        state["photos"] = [p for p in state["photos"] if p["id"] != op.get("id")]
    elif kind == "finish":
        at = op.get("at")
        state["finished"] = None if at is None else integer(at, 0, TIME, "finish time")
    elif kind == "reviewNotes":
        state["reviewNotes"] = text(op.get("text"), 2000, "note", empty=True)
    else:
        raise Invalid("Unknown cook change.")
    return state


class Cooks:
    def __init__(self, social):
        self.social = social

    def load(self, key):
        try:
            return self.social.db("_doc/" + key)
        except HTTPError as e:
            e.close()
            if e.code != 404:
                raise
            return None

    def store_photo(self, data):
        return self.social.pictures([data], [])[0]

    def call(self, name, a, user):
        key = "cook-" + account_key(user)
        if name == "get_cook":
            hit = self.load(key)
            return dict(cook=hit["_source"]["cook"] if hit else None)
        ops = a.get("ops")
        require(isinstance(ops, list) and 0 < len(ops) <= 50, "Send 1 to 50 changes.")
        for _ in range(12):
            hit = self.load(key)
            state = hit["_source"]["cook"] if hit else None
            for op in ops:
                state = apply(state, op, self.store_photo)
            path = (
                f"_doc/{key}?if_seq_no={hit['_seq_no']}&if_primary_term={hit['_primary_term']}&refresh=true"
                if hit
                else f"_create/{key}?refresh=true"
            )
            try:
                self.social.db(path, dict(cookOwner=account_key(user), cook=state), "PUT")
                return dict(cook=state)
            except HTTPError as e:
                e.close()
                if e.code != 409:
                    raise
        raise Invalid("Another device is saving. Try again.")

    def photo(self, user, key):
        """A cook photo, only for the member whose cook includes it."""
        hit = self.load("cook-" + account_key(user))
        state = hit and hit["_source"]["cook"]
        if not state or key not in [p["key"] for p in state["photos"]]:
            return None
        return base64.b64decode(self.social.db("_doc/" + key)["_source"]["image"])
