import json
import threading
import time
from http.client import HTTPSConnection, HTTPException
from pathlib import Path

TOKEN = Path("/secret/FEEDBACK_TOKEN")
_recent = {}
_lock = threading.Lock()


def submit(subject, data):
    if not isinstance(data, dict):
        return "Invalid feedback", 400
    title, details = data.get("title"), data.get("details")
    if not all(isinstance(s, str) and s.strip() for s in (title, details)):
        return "Enter a title and details.", 400
    if len(title) > 120 or len(details) > 4000 or len(title.splitlines()) > 1:
        return "Use a single line up to 120 characters and up to 4000 characters of details.", 400
    token = TOKEN.read_text().strip() if TOKEN.is_file() else ""
    if not token:
        return {"manual": True}, 200

    with _lock:
        now = time.monotonic()
        for key in list(_recent):
            if now - _recent[key] >= 30:
                del _recent[key]
        if subject in _recent:
            return "Please wait 30 seconds between reports.", 429
        _recent[subject] = now

    # Render feedback as plain text so user input cannot embed remote images.
    payload = {"title": "[Feedback] " + title.strip(),
               "body": "\n".join("    " + line for line in details.strip().splitlines())}
    github = HTTPSConnection("api.github.com", timeout=12)
    try:
        github.request("POST", "/repos/shafi/recipe/issues", json.dumps(payload), {
            "Authorization": "Bearer " + token,
            "User-Agent": "Saffron-feedback",
            "Content-Type": "application/json",
        })
        response = github.getresponse()
        if response.status == 201:
            number = json.load(response)["number"]
            if type(number) is int:
                return {"number": number}, 201
    except (HTTPException, OSError, ValueError, KeyError, TypeError):
        pass
    finally:
        github.close()
    return "Couldn’t confirm submission. Check GitHub Issues before trying again.", 502
