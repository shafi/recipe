"""Pure placement and score interpolation. Scores are computed in tenths."""

from copy import deepcopy
from decimal import Decimal, ROUND_HALF_UP

BANDS = {"liked": (70, 100), "fine": (40, 69), "disliked": (10, 39)}


class Invalid(ValueError):
    pass


def require(condition, message):
    if not condition:
        raise Invalid(message)


def score_band(value):
    require(
        type(value) in (float, int) and 1 <= value <= 10 and round(value, 1) == value,
        "Use a score from 1 to 10 with at most one decimal.",
    )
    return next(k for k, (low, _) in BANDS.items() if value * 10 >= low)


def interpolate(items, band):
    if not items:
        return []
    lo, hi = BANDS[band]
    anchors = {0: hi, len(items) - 1: lo}
    if len(items) == 1:
        anchors[0] = Decimal(lo + hi) / 2
    anchors.update(
        {i: round(r["manual"] * 10) for i, r in enumerate(items) if "manual" in r}
    )
    scores = [None] * len(items)
    prev = 0
    for end in sorted(anchors):
        for i in range(prev, end + 1):
            value = Decimal(anchors[prev]) + Decimal(
                (anchors[end] - anchors[prev]) * (i - prev)
            ) / max(1, end - prev)
            scores[i] = float(value.quantize(Decimal(1), rounding=ROUND_HALF_UP)) / 10
        prev = end
    return scores


def scores(order):
    result = {}
    for category, bands in order.items():
        rank = 0
        for band in BANDS:
            items = bands.get(band, [])
            for row, value in zip(items, interpolate(items, band)):
                rank += 1
                result[row["id"]] = dict(
                    category=category,
                    reaction=band,
                    score=value,
                    rank=rank,
                    manual="manual" in row,
                )
    return result


def remove(order, rid):
    for bands in order.values():
        for items in bands.values():
            items[:] = [r for r in items if r["id"] != rid]


def set_score(order, rid, value):
    old = scores(order).get(rid)
    require(old, "Log this recipe first.")
    if value is None:
        for row in order[old["category"]][old["reaction"]]:
            if row["id"] == rid:
                row.pop("manual", None)
    else:
        band = score_band(value)
        before = scores(order)
        remove(order, rid)
        items = order[old["category"]].setdefault(band, [])
        pos = sum(before[row["id"]]["score"] >= value for row in items)
        items.insert(pos, dict(id=rid, manual=value))
    return scores(order)[rid]


def place(order, recipe, args):
    rid = recipe["id"]
    choices = list(
        dict.fromkeys(
            x.strip() for x in str(recipe.get("tags") or "").split(",") if x.strip()
        )
    ) or ["Uncategorized"]
    old = scores(order).get(rid)
    same = old and old["category"] in choices
    cat = args.get("category") or (old["category"] if same else None)
    if not cat and (len(choices) > 1 or old):
        return dict(status="choose_category", categories=choices)
    cat = cat or choices[0]
    require(
        cat in choices and (not same or cat == old["category"]),
        "Choose a valid recipe category.",
    )
    band = args.get("reaction")
    answers = args.get("comparisons", [])
    require(
        isinstance(answers, list) and len(answers) <= 64,
        "Supply a list of comparisons.",
    )
    if not band:
        require(not answers, "Give a reaction before comparing.")
        if same:
            require("score" not in args, "Use set_recipe_score or give a new reaction.")
            return dict(status="repeat", **old)
        return dict(status="needs_reaction", category=cat)
    require(isinstance(band, str) and band in BANDS, "Choose liked, fine or disliked.")
    votes = {}
    for a in answers:
        require(
            isinstance(a, dict)
            and isinstance(a.get("recipeId"), str)
            and a.get("answer") in ("new", "existing", "too_close"),
            "Answer each comparison with new, existing or too_close.",
        )
        votes[a["recipeId"]] = a["answer"]
    draft = deepcopy(order)
    remove(draft, rid)
    items = draft.setdefault(cat, {}).setdefault(band, [])
    lo, hi = 0, len(items)
    while lo < hi:
        mid = (lo + hi) // 2
        other = items[mid]["id"]
        answer = votes.get(other)
        if not answer:
            return dict(
                status="needs_comparison", category=cat, compareWith=dict(id=other)
            )
        if answer == "too_close":
            lo = mid + 1
            break
        if answer == "new":
            hi = mid
        else:
            lo = mid + 1
    items.insert(lo, dict(id=rid))
    suggestion = scores(draft)[rid]
    if "score" in args:
        set_score(draft, rid, args["score"])
    order.clear()
    order.update(draft)
    return dict(
        status="placed", suggestedScore=suggestion["score"], **scores(order)[rid]
    )
