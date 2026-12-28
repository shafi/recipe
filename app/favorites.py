"""Keep each account's preference private while sharing recipe content."""
import hashlib


def account_key(user):
    return hashlib.sha256(user["subject"].encode()).hexdigest()


def preference(user, value):
    if not user or type(value) is not bool:
        raise ValueError("Favorites require a personal account and a boolean")
    # Elasticsearch partial updates merge object keys, preserving other users.
    return {"favoriteBy": {account_key(user): value}}


def prepare(item, user, creating):
    """Never accept a preference map or let ordinary edits change favorites."""
    item.pop("favoriteBy", None)
    value = item.pop("favorite", False)
    if creating and item.get("kind") == "recipe" and value is True:
        item.update(preference(user, True))
    return item


def visible(item, user):
    result = dict(item)
    by_user = result.pop("favoriteBy", {})
    result.pop("favorite", None)
    if user and item.get("kind") == "recipe":
        result["favorite"] = by_user.get(account_key(user)) is True
    return result
