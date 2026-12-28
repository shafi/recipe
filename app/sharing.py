"""Stable cookbook links. Deleted recipes keep their names reserved."""

import re
import unicodedata
from urllib.error import HTTPError

REGISTRY = "saffron-share-links"


def slugify(title):
    text = unicodedata.normalize("NFKD", title.casefold())
    text = "".join(c for c in text if not unicodedata.combining(c))
    text = text.replace("'", "").replace("’", "")
    return re.sub(r"[\W_]+", "-", text)[:80].strip("-") or "recipe"


def attach_links(rows, es):
    recipes = [row for row in rows if row.get("kind") == "recipe"]
    if not recipes:
        return rows
    # Assign names in one conditional write, even for an entire imported library.
    for attempt in range(5):
        try:
            doc = es("_doc/" + REGISTRY)
            links = doc["_source"]["links"]
            path = (
                f"_doc/{REGISTRY}?if_seq_no={doc['_seq_no']}"
                f"&if_primary_term={doc['_primary_term']}"
            )
        except HTTPError as exc:
            if exc.code != 404:
                raise
            links = {}
            path = "_create/" + REGISTRY
        original_size = len(links)
        used = set(links.values())
        for row in recipes:
            key = row["id"]
            if key not in links:
                base = slugify(row["title"])
                slug = base
                suffix = 2
                while slug in used:
                    slug = f"{base}-{suffix}"
                    suffix += 1
                links[key] = slug
                used.add(slug)
            row["shareSlug"] = links[key]
        if len(links) == original_size:
            return rows
        try:
            es(path, {"links": links}, "PUT")
            return rows
        except HTTPError as exc:
            if exc.code != 409 or attempt == 4:
                raise
