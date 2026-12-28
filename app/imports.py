import base64, html, http.client, ipaddress, json, plistlib, re, socket
from urllib.parse import urlsplit, urljoin


def lines(value, keys):
    if isinstance(value, str):
        return value
    return "\n".join(
        (
            " ".join(str(x[k]) for k in keys.split() if x.get(k))
            if isinstance(x, dict)
            else str(x)
        )
        for x in value or []
    )


def mac_ingredients(items):
    if isinstance(items, str):
        return items
    result = []
    for item in items or []:
        if isinstance(item, dict) and (
            "DIVIDER_INGREDIENT" in item or item.get("IS_DIVIDER")
        ):
            divider = item.get("DIVIDER_INGREDIENT", item)
            name = divider.get("DESCRIPTION") if isinstance(divider, dict) else divider
            if name:
                result.append("## " + str(name))
            if item.get("INGREDIENTS"):
                result.append(mac_ingredients(item["INGREDIENTS"]))
        else:
            result.append(lines([item], "QUANTITY MEASUREMENT DESCRIPTION DIRECTION"))
    return "\n".join(result)


def mac(data):
    items = plistlib.loads(data)
    if isinstance(items, dict):
        items = items.get("RECIPES", [items])
    for r in items:
        g = r.get
        photo = g("IMAGE")
        yield dict(
            title=g("NAME") or g("TITLE"),
            ingredients=mac_ingredients(g("INGREDIENTS_TREE") or g("INGREDIENTS")),
            steps=lines(
                g("DIRECTIONS_LIST") or g("DIRECTIONS"), "LABEL_TEXT DIRECTION_TEXT"
            ),
            tags=", ".join(
                filter(
                    None,
                    [
                        g("COURSE_NAME"),
                        lines(g("CATEGORIES"), "NAME").replace("\n", ", "),
                    ],
                )
            ),
            notes="\n".join(
                str(x)
                for x in [
                    g("SUMMARY"),
                    g("YIELD"),
                    g("NOTE") or lines(g("NOTES_LIST"), "NOTE_TEXT"),
                    g("NUTRITION"),
                ]
                if x
            ),
            source=g("URL") or g("SOURCE"),
            servings=g("SERVINGS") or 1,
            photo=(
                "data:image/jpeg;base64," + base64.b64encode(photo).decode()
                if isinstance(photo, bytes) and photo
                else ""
            ),
        )


def fetch(url):
    for _ in range(5):
        p = urlsplit(url)
        if p.scheme != "https" or p.port not in (None, 443) or not p.hostname:
            raise ValueError()
        ip = socket.getaddrinfo(p.hostname, 443, socket.AF_INET, socket.SOCK_STREAM)[0][
            4
        ][0]
        addr = ipaddress.ip_address(ip)
        if not addr.is_global or addr.is_multicast:
            raise ValueError()
        c = http.client.HTTPSConnection(p.hostname, timeout=8)
        c._create_connection = lambda *a, **kw: socket.create_connection((ip, 443), 8)
        try:
            c.request(
                "GET",
                (p.path or "/") + ("?" + p.query if p.query else ""),
                headers={"User-Agent": "RecipeBook/1.0"},
            )
            res = c.getresponse()
            if res.status in (301, 302, 303, 307, 308):
                url = urljoin(url, res.getheader("Location"))
                continue
            if res.status == 200:
                return res.read(5000000).decode(errors="replace")
            break
        finally:
            c.close()
    raise ValueError()


def walk(x):
    if isinstance(x, list):
        for child in x:
            yield from walk(child)
    elif isinstance(x, dict):
        yield x
        for child in x.values():
            yield from walk(child)


def clip(url):
    for raw in re.findall(
        r"<script[^>]*application/ld\+json[^>]*>(.*?)</script>", fetch(url), re.S | re.I
    ):
        try:
            data = json.loads(raw)
        except ValueError:
            continue
        for x in walk(data):
            if "Recipe" not in str(x.get("@type")) or not x.get("recipeIngredient"):
                continue
            steps = x.get("recipeInstructions", [])
            if isinstance(steps, list):
                steps = "\n".join(
                    (
                        i
                        if isinstance(i, str)
                        else (
                            ("## " + i["name"] + "\n")
                            if isinstance(i, dict)
                            and i.get("@type") == "HowToSection"
                            and i.get("name")
                            else ""
                        )
                        + "\n".join(n["text"] for n in walk(i) if n.get("text"))
                    )
                    for i in steps
                )
            return dict(
                title=html.unescape(x["name"]),
                steps=html.unescape(steps),
                source=url,
                ingredients=html.unescape(lines(x["recipeIngredient"], "")),
                tags=lines(x.get("recipeCategory"), ""),
                servings=re.search(r"\d+", str(x.get("recipeYield")) + " 1")[0],
                notes=html.unescape(x.get("description") or ""),
            )
    raise ValueError()
