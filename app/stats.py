"""Personal cooking stats, shared by the app and MCP so both report the same numbers."""

import re
from collections import Counter
from datetime import date, timedelta

AMOUNT = r"(?:\d+[ -])?\d+/\d+|\d*[¼½¾⅓⅔⅛⅜⅝⅞]|\d*\.?\d+"
NUMBER = rf"(?:(?:{AMOUNT})\s*(?:[-–]|to)\s*)?(?:{AMOUNT})"
UNITS = (
    "g gram grams kg kilogram kilograms oz ounce ounces lb lbs pound pounds "
    "ml milliliter milliliters millilitre millilitres l liter liters litre litres "
    "cup cups c tbsp tbs tablespoon tablespoons tsp teaspoon teaspoons "
    "pt pint pints qt quart quarts gal gallon gallons "
    "clove cloves can cans package packages pkg stick sticks slice slices "
    "pinch pinches dash dashes handful handfuls bunch bunches sprig sprigs "
    "head heads piece pieces jar jars bottle bottles bag bags box boxes "
    "container containers stalk stalks fl"
).split()
# Preparation words are dropped anywhere in the name; descriptors only at the start.
PREP = (
    "chopped minced diced sliced grated shredded crushed softened melted peeled "
    "cubed halved quartered beaten trimmed rinsed drained"
).split()
DESCRIPTORS = (
    PREP
    + (
        "a an of about approximately large small medium fresh freshly finely roughly "
        "coarsely thinly dried boneless skinless unsalted salted extra-virgin extra "
        "virgin packed heaping level whole cold warm ripe raw cooked frozen"
    ).split()
)
TRAILING = re.compile(
    r"\s+(?:to taste|as needed|if desired|optional|for (?:serving|garnish)|divided)$"
)
LEADING = re.compile(
    r"^(?:"
    + NUMBER
    + r"|(?:"
    + "|".join(map(re.escape, UNITS + DESCRIPTORS))
    + r")\.?)(?=\s|$)\s*"
)
HEADING = re.compile(r"^##\s+.+$|^[^:]{1,64}:$")
MEALS = ("breakfast", "lunch", "dinner", "snack/dessert", "")
WEEKDAYS = (
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
)


def singular(word):
    if word == "leaves":
        return "leaf"
    if word.endswith("ies") and len(word) > 4:
        return word[:-3] + "y"
    if word.endswith("oes") and len(word) > 4:
        return word[:-2]
    if word.endswith("s") and not word.endswith(("ss", "us", "is")) and len(word) > 3:
        return word[:-1]
    return word


def ingredient(line):
    """Reduce an ingredient line to a comparable name, or None for headings."""
    line = line.strip()
    if not line or HEADING.match(line):
        return None
    name = re.sub(r"\([^)]*\)", " ", line.lower())
    name = re.split(r"[,;]", name)[0].strip()
    name = TRAILING.sub("", name)
    while True:
        stripped = LEADING.sub("", name, count=1).strip()
        if stripped == name:
            break
        name = stripped
    name = " ".join(w for w in name.split() if w not in PREP)
    words = name.split()
    while len(words) > 1 and words[-1] in UNITS:  # "garlic cloves"
        words.pop()
    if not words or not re.search("[a-z]", name):
        return None
    return " ".join(words[:-1] + [singular(words[-1])])


def ingredient_names(text):
    return sorted({n for n in map(ingredient, str(text or "").split("\n")) if n})


def week(day):
    return day - timedelta(days=day.weekday())


def ranked(counter, limit, label=lambda k: k):
    return [
        dict(key=k, label=label(k), count=n)
        for k, n in sorted(counter.items(), key=lambda kv: (-kv[1], label(kv[0])))[
            :limit
        ]
    ]


def compute(me, subject, docs, recipes, ratings, start="", end="9999-12-31"):
    """docs: member documents by owner. recipes: id -> recipe. ratings: my scores().

    Every metric covers my logs cooked within the range, except recipesAdded and
    firstCooked dates, which are all time because recipes have no creation date."""
    names = {k: d["name"] for k, d in docs.items()}
    mine = docs[me]["logs"].values()
    inside = lambda l: start <= l["cookedOn"] <= end
    titles = {
        l["recipeId"]: recipes.get(l["recipeId"], {}).get("title") or l["recipeTitle"]
        for d in docs.values()
        for l in d["logs"].values()
    }
    first = {}
    for l in sorted(mine, key=lambda l: (l["cookedOn"], l["createdAt"])):
        first.setdefault(l["recipeId"], l["id"])
    logs = [l for l in mine if inside(l)]
    others = [
        l for k, d in docs.items() if k != me for l in d["logs"].values() if inside(l)
    ]

    categories = Counter(l["category"] for l in logs)
    since = {}
    for l in mine:
        c = l["category"]
        since[c] = min(since.get(c, l["cookedOn"]), l["cookedOn"])
    ingredients = Counter(n for l in logs for n in l["ingredients"])
    days = [date.fromisoformat(l["cookedOn"]) for l in logs]
    weeks = sorted({week(d) for d in days})
    streak = best = 0
    for i, w in enumerate(weeks):
        streak = streak + 1 if i and w - weeks[i - 1] == timedelta(days=7) else 1
        best = max(best, streak)
    weekday = Counter(WEEKDAYS[d.weekday()] for d in days)
    month = Counter(d.isoformat()[:7] for d in days)

    cooked = {l["recipeId"] for l in logs}
    scored = {r: ratings[r] for r in cooked if r in ratings}
    top = {}
    for rid, s in scored.items():
        if s["category"] not in top or s["score"] > top[s["category"]]["score"]:
            top[s["category"]] = dict(recipeId=rid, title=titles[rid], score=s["score"])

    companions = Counter(k for l in logs for k in l["companionIds"])
    added = {rid for rid, r in recipes.items() if r.get("addedById") == subject}
    by_others = Counter(l["recipeId"] for l in others if l["recipeId"] in added)
    labels = Counter(
        x.strip().casefold() for l in logs for x in l["labels"].split(",") if x.strip()
    )
    new = sum(first[l["recipeId"]] == l["id"] for l in logs)
    timed = [l for l in logs if l.get("cookMinutes")]
    longest = max(timed, key=lambda l: (l["cookMinutes"], l["cookedOn"]), default=None)

    # Months run from the first log (or range start) to the range end, so gaps show.
    # Category colours follow all-time rank, so changing the range never repaints.
    ever = Counter(l["category"] for l in mine)
    keys = [c for c, _ in sorted(ever.items(), key=lambda kv: (-kv[1], kv[0]))[:5]]
    if len(ever) > 5:
        keys.append("Other")
    months = []
    if mine:
        cursor = max(min(l["cookedOn"] for l in mine), start)[:7]
        last = (
            end[:7]
            if end != "9999-12-31"
            else max(l["cookedOn"] for l in logs or mine)[:7]
        )
        while cursor <= last:
            rows = [l for l in logs if l["cookedOn"].startswith(cursor)]
            months.append(
                dict(
                    month=cursor,
                    cooks=len(rows),
                    minutes=sum(l.get("cookMinutes") or 0 for l in rows),
                    categories=dict(
                        Counter(
                            l["category"] if l["category"] in keys[:5] else "Other"
                            for l in rows
                        )
                    ),
                )
            )
            y, m = map(int, cursor.split("-"))
            cursor = f"{y + m // 12}-{m % 12 + 1:02d}"
    return dict(
        range={"from": start or None, "to": None if end == "9999-12-31" else end},
        cooks=len(logs),
        recipes=len(cooked),
        newRecipes=new,
        repeats=len(logs) - new,
        byCategory=ranked(categories, 50),
        byMeal=[
            dict(key=m, count=sum(l["mealType"] == m for l in logs)) for m in MEALS
        ],
        topIngredients=ranked(ingredients, 10),
        distinctIngredients=len(ingredients),
        ingredientUses=sum(ingredients.values()),
        longestWeeklyStreak=best,
        # Ties go to the earlier day of the week, Monday first.
        favoriteWeekday=max(WEEKDAYS, key=weekday.__getitem__) if logs else None,
        busiestMonth=ranked(month, 1)[0]["key"] if logs else None,
        byWeekday=[dict(key=d, count=weekday[d]) for d in WEEKDAYS],
        mostCooked=ranked(Counter(l["recipeId"] for l in logs), 10, titles.get),
        cookMinutes=sum(l["cookMinutes"] for l in timed),
        timedCooks=len(timed),
        averageCookMinutes=(
            round(sum(l["cookMinutes"] for l in timed) / len(timed)) if timed else None
        ),
        longestCook=longest
        and dict(
            recipeId=longest["recipeId"],
            title=titles[longest["recipeId"]],
            minutes=longest["cookMinutes"],
            cookedOn=longest["cookedOn"],
        ),
        monthlyKeys=keys,
        monthly=months,
        averageScore=(
            round(sum(s["score"] for s in scored.values()) / len(scored), 1)
            if scored
            else None
        ),
        reactions={
            r: sum(s["reaction"] == r for s in scored.values())
            for r in ("liked", "fine", "disliked")
        },
        topByCategory=[dict(category=c, **top[c]) for c in sorted(top)],
        categoriesCooked=len(categories),
        firstCooked=[
            dict(category=c, cookedOn=since[c], new=start <= since[c] <= end)
            for c in sorted(categories, key=lambda c: since[c])
        ],
        companions=ranked(companions, 5, lambda k: names.get(k, "Former member")),
        sharedCooks=sum(bool(l["companionIds"]) for l in logs),
        taggedCooks=sum(me in l["companionIds"] for l in others),
        heartsReceived=sum(len(l["hearts"]) for l in logs),
        heartsGiven=sum(me in l["hearts"] for l in others),
        commentsReceived=sum(c["author"] != me for l in logs for c in l["comments"]),
        commentsGiven=sum(c["author"] == me for l in others for c in l["comments"]),
        pictures=sum(len(l["photos"]) for l in logs),
        recipesAdded=len(added),
        cookedByOthers=sum(by_others.values()),
        popularAdded=ranked(by_others, 5, titles.get),
        topLabels=ranked(labels, 10),
    )
