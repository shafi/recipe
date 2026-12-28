const Social = (() => {
  const request = (action, args = {}) => api("social", { action, args });
  const bands = {
    liked: "I liked it",
    fine: "It was fine",
    disliked: "I didn’t like it",
  };
  const meals = {
    breakfast: "Breakfast",
    lunch: "Lunch",
    dinner: "Dinner",
    "snack/dessert": "Snack/dessert",
    "": "Anytime",
  };
  const band = (s) => (s >= 7 ? "liked" : s >= 4 ? "fine" : "disliked");
  let feed,
    mode = "Feed",
    cursor,
    version = 0;
  const button = (label, action, id = "", cls = "") =>
    `<button type="button" class="${cls}" data-social="${action}" data-key="${esc(id)}">${esc(label)}</button>`;
  const recipeTitle = (l) => find(l.recipeId)?.title || l.recipeTitle;
  const scoreInput = (value) =>
    `<label>Score out of 10<input type="number" id="personalScore" min="1" max="10" step="0.1" required value="${value.toFixed(1)}"></label><p id="scoreHint" aria-live="polite"></p>`;
  function watchScore(reaction) {
    const input = $("#personalScore");
    input.oninput = () => {
      const next = band(+input.value);
      $("#scoreHint").textContent =
        input.validity.valid && next !== reaction
          ? "This moves it to “" + bands[next] + "”."
          : "";
    };
  }
  async function startLog(
    recipe,
    draft = { recipeId: recipe.id, requestId: crypto.randomUUID() },
    result,
  ) {
    const { photos, ...ranking } = draft;
    result ??= await request("preview_ranking", ranking);
    const step = (title, html) =>
      modal(`<small>${esc(recipe.title)}</small><h2>${title}</h2>${html}`);
    const choose = (title, choices, select) => {
      step(
        title,
        `<div class="logChoices">${choices.map(([key, label]) => `<button value="${esc(key)}">${esc(label)}</button>`).join("")}</div>`,
      );
      for (const b of panel.querySelectorAll(".logChoices button"))
        b.onclick = () => select(b.value);
    };
    const next = (patch) => startLog(recipe, { ...draft, ...patch });
    const react = () =>
      choose("How was it?", Object.entries(bands), (reaction) =>
        next({ reaction, comparisons: [] }),
      );
    if (result.status === "choose_category")
      return choose(
        "Where should this rank?",
        result.categories.map((c) => [c, c]),
        (category) => next({ category }),
      );
    if (result.status === "repeat")
      return choose(
        "Has your opinion changed?",
        [
          ["no", "No, keep my " + result.score.toFixed(1)],
          ["yes", "Yes, rank again"],
        ],
        (v) => (v === "yes" ? react() : details(recipe, draft)),
      );
    if (result.status === "needs_reaction") return react();
    const answers = draft.comparisons || [];
    const back = () =>
      answers.length ? next({ comparisons: answers.slice(0, -1) }) : react();
    if (result.status === "needs_comparison") {
      const other = result.compareWith;
      step(
        "Which did you like more?",
        `<div class="duel">${[recipe, other].map((r) => `<button value="${r.id}">${find(r.id)?.hasPhoto ? `<img src="/photo/${r.id}" alt="">` : ""}${esc(r.title)}</button>`).join("")}</div><div class="between"><button id="undoVote">Back</button><button id="tie">Too close to call</button></div>`,
      );
      const vote = (answer) =>
        next({ comparisons: [...answers, { recipeId: other.id, answer }] });
      for (const b of panel.querySelectorAll(".duel button"))
        b.onclick = () => vote(b.value === recipe.id ? "new" : "existing");
      $("#tie").onclick = () => vote("too_close");
      $("#undoVote").onclick = back;
      return;
    }
    step(
      "Your suggested score",
      `<p class="rankLine">${result.suggestedScore.toFixed(1)} / 10 · #${result.rank} in ${esc(result.category)}</p><form id="scoreForm">${scoreInput(result.suggestedScore)}<div class="between"><button type="button" id="undoVote">Back</button><button class="primary">Continue</button></div></form>`,
    );
    watchScore(result.reaction);
    $("#undoVote").onclick = back;
    $("#scoreForm").onsubmit = (e) => {
      e.preventDefault();
      const score = +$("#personalScore").value;
      details(
        recipe,
        score === result.suggestedScore ? draft : { ...draft, score },
      );
    };
  }
  async function details(recipe, draft, log) {
    const { members, labels, me } = await request("search_members");
    const previous = log || draft;
    const selected = new Set(previous.companionIds || []);
    const existing = Array.from({ length: log?.photoCount || 0 }, (_, i) => i);
    modal(`<h2>${esc(recipe.title)}</h2><p>Shared with all Saffron members. Details are optional.</p>
<form id="cookLog">
<div class="row"><label>Date cooked<input type="date" name="cookedOn" value="${previous.cookedOn || date()}" required max="${date()}"></label>
<label>Meal<select name="mealType">${["", ...Object.keys(meals).filter(Boolean)].map((m) => `<option value="${m}" ${previous.mealType === m ? "selected" : ""}>${meals[m]}</option>`).join("")}</select></label></div>
<label>Who was with you?<input id="memberSearch" type="search" placeholder="Find a member"></label><div class="row" id="companions"></div>
<label>Pictures · up to six${draft.photos?.length ? " · " + draft.photos.length + " retained unless replaced" : ""}<input id="cookPhotos" type="file" accept="image/*" multiple></label>
<div class="row">${existing.map((i) => `<label><img width="74" alt="" src="/log-photo/${log.owner}/${log.id}/${i}"><input type="checkbox" checked value="${i}"> Keep</label>`).join("")}</div>
<label>Labels<input name="labels" maxlength="500" list="pastLabels" placeholder="Weeknight, quick" value="${esc(previous.labels)}"></label>
<datalist id="pastLabels">${labels.map((l) => `<option value="${esc(l)}"></option>`).join("")}</datalist>
<label>Notes<textarea name="notes" maxlength="2000">${esc(previous.notes)}</textarea></label>
<button class="primary">Save</button></form>`);
    const filter = $("#memberSearch");
    function choices() {
      $("#companions").innerHTML = members
        .filter(
          (m) =>
            m.id !== me &&
            m.name.toLowerCase().includes(filter.value.toLowerCase()),
        )
        .map(
          (m) =>
            `<button type="button" value="${m.id}" aria-pressed="${selected.has(m.id)}" class="${selected.has(m.id) ? "active" : ""}">${esc(m.name)}</button>`,
        )
        .join("");
    }
    filter.oninput = choices;
    $("#companions").onclick = (e) => {
      const id = e.target.value;
      if (id) {
        selected.has(id) ? selected.delete(id) : selected.add(id);
        choices();
      }
    };
    choices();
    const form = $("#cookLog");
    form.onsubmit = async (e) => {
      e.preventDefault();
      const save = form.querySelector(".primary");
      if (save.disabled) return;
      save.disabled = true;
      try {
        const files = [...$("#cookPhotos").files];
        const photos = [...form.querySelectorAll(":checked")]
          .filter((b) => b.type === "checkbox")
          .map((b) => +b.value);
        if (!files.length && draft.photos) photos.push(...draft.photos);
        if (files.length + photos.length > 6)
          throw Error("Choose up to six pictures.");
        const data = {
          ...draft,
          ...Object.fromEntries(new FormData(form)),
          utcOffset: -new Date().getTimezoneOffset(),
          companionIds: [...selected],
          photos,
        };
        for (const file of files) photos.push(await resizePhoto(file));
        const saved = await request(log ? "update_log" : "log_recipe", data);
        if (saved.status) {
          message("Your rankings changed. Finish comparing to save this log.");
          const { score, ...rest } = data;
          return startLog(recipe, rest, saved);
        }
        dialog.close();
        tab = "social";
        mode = "Feed";
        render();
        window.scrollTo(0, 0);
        message(log ? "Log updated" : "Saved to Social");
      } finally {
        save.disabled = false;
      }
    };
  }
  function logCard(l, detail = false) {
    const { members, me } = detail ? l : feed;
    const mine = l.owner === me;
    const hearted = detail ? l.hearts.includes(me) : l.hearted;
    return `<section class="logCard">
<div class="between"><strong>${esc(l.name)}</strong><small>${l.cookedOn} · ${meals[l.mealType]}</small></div>
<div class="between">${detail && !find(l.recipeId) ? "<strong>" + esc(l.recipeTitle) + "</strong>" : button(recipeTitle(l), detail ? "recipe" : "open", detail ? l.recipeId : l.id, "logTitle")}${l.score ? `<b class="scorePill">${l.score.toFixed(1)} / 10</b>` : ""}</div>
${l.companionIds.length ? `<p>With ${l.companionIds.map((k) => esc(members[k])).join(", ")}</p>` : ""}
<div class="cookPictures">${Array.from({ length: l.photoCount }, (_, i) => `<img loading="lazy" src="/log-photo/${l.owner}/${l.id}/${i}" alt="Cooking photo ${i + 1}">`).join("")}</div>
${l.labels ? `<small>${esc(l.labels)}</small>` : ""}<p class="plain">${esc(l.notes)}</p>
<div class="row">${mine ? "♥ " + l.heartCount : button((hearted ? "♥ " : "♡ ") + l.heartCount, "heart", l.id, hearted ? "active" : "")}${button(l.commentCount + " comment" + (l.commentCount === 1 ? "" : "s"), "thread", l.id)}
${!detail ? button("View log", "open", l.id) : ""}</div></section>`;
  }
  async function openLog(id, focus = false) {
    const l = await request("get_log", { logId: id });
    const mine = l.owner === l.me;
    modal(`${logCard(l, true)}<p>${l.hearts.length ? "Loved by " + l.hearts.map((k) => esc(l.members[k])).join(", ") : ""}</p>
<div class="row">${mine ? button("Edit log", "edit", id) + button("Delete log", "delete", id) : ""}${l.companionIds.includes(l.me) ? button("Remove my tag", "untag", id) : ""}</div>
${mine && l.score ? `<h3>#${l.rank} in ${esc(l.category)}</h3><form id="editScore">${scoreInput(l.score)}<div class="row"><button>Update score</button>${l.manual ? button("Use suggested score", "resetScore", l.recipeId) : ""}</div></form>` : ""}
<h3>Comments</h3>${l.comments.map((c) => `<div class="item"><strong>${esc(l.members[c.author])}</strong><p class="plain">${esc(c.text)}</p>${mine || c.author === l.me ? button("Delete comment", "deleteComment", c.id) : ""}</div>`).join("")}
<form id="reply"><label>Add a comment<textarea maxlength="1000" required></textarea></label><button class="primary">Post comment</button></form>`);
    panel.dataset.log = id;
    history.replaceState(null, "", "/?log=" + id);
    if ($("#editScore")) {
      watchScore(l.reaction);
      $("#editScore").onsubmit = (e) => {
        e.preventDefault();
        return change(
          "set_recipe_score",
          { recipeId: l.recipeId, score: +$("#personalScore").value },
          id,
        );
      };
    }
    $("#reply").onsubmit = async (e) => {
      e.preventDefault();
      const b = $("#reply button");
      b.disabled = true;
      try {
        await change(
          "comment_on_log",
          { logId: id, text: $("#reply textarea").value },
          id,
          true,
        );
      } finally {
        b.disabled = false;
      }
    };
    if (focus) $("#reply textarea").focus();
  }
  async function change(action, args, id, focus) {
    await request(action, args);
    if (id && dialog.open) await openLog(id, focus);
    if (tab === "social") await load(true);
  }
  const local = (d) => new Date(d + "T12:00:00");
  function shift(d, n, month = false) {
    const dt = local(d);
    if (month) dt.setMonth(dt.getMonth() + n, 1);
    else dt.setDate(dt.getDate() + n);
    return [
      dt.getFullYear(),
      String(dt.getMonth() + 1).padStart(2, "0"),
      String(dt.getDate()).padStart(2, "0"),
    ].join("-");
  }
  function calendar() {
    cursor ??= date();
    const month = mode === "Month",
      week = mode === "Week";
    const first = month
      ? cursor.slice(0, 8) + "01"
      : week
        ? shift(cursor, -local(cursor).getDay())
        : cursor;
    const count = month
      ? local(shift(shift(first, 1, true), -1)).getDate()
      : week
        ? 7
        : 1;
    const title = month
      ? local(first).toLocaleDateString(undefined, {
          month: "long",
          year: "numeric",
        })
      : week
        ? first + " – " + shift(first, 6)
        : first;
    let html = `<div class="between"><div class="row">${button("←", "shift", "-1")}${button("Today", "today")}${button("→", "shift", "1")}</div><strong>${title}</strong></div>`;
    if (month)
      html += `<div class="cookMonth">${["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"].map((s) => "<b>" + s + "</b>").join("")}${"<span></span>".repeat(local(first).getDay())}`;
    const order = Object.keys(meals);
    for (let i = 0; i < count; i++) {
      const day = shift(first, i);
      const items = feed.logs
        .filter((l) => l.cookedOn === day)
        .sort((a, b) => order.indexOf(a.mealType) - order.indexOf(b.mealType));
      if (month)
        html += `<div>${button(String(i + 1), "day", day, day === date() ? "active" : "")}${items
          .slice(0, 3)
          .map((l) =>
            button(l.name + " · " + recipeTitle(l), "open", l.id, "miniCook"),
          )
          .join(
            "",
          )}${items.length > 3 ? button("+" + (items.length - 3) + " more", "day", day) : ""}</div>`;
      else
        html += `<h3>${local(day).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" })}</h3>${items.map((l) => logCard(l)).join("") || "<small>No cooks logged</small>"}`;
    }
    return html + (month ? "</div>" : "");
  }
  function paint() {
    content.innerHTML = `<div class="between socialTabs"><div class="row">${["Feed", "Day", "Week", "Month"].map((m) => button(m, "mode", m, mode === m ? "active" : "")).join("")}</div>${button("Refresh", "refresh")}</div><div class="cookStream">${mode === "Feed" ? feed.logs.map((l) => logCard(l)).join("") || "<h3>What’s cooking?</h3><p>Open a recipe and choose Log recipe to share your first cook.</p>" : calendar()}</div>`;
  }
  async function load(quiet = false) {
    const token = ++version;
    if (!quiet) content.textContent = "Loading cooking logs…";
    try {
      const result = await request("list_logs");
      if (token !== version || tab !== "social") return;
      feed = result;
      paint();
    } catch (e) {
      if (token === version && tab === "social")
        content.innerHTML = `<p>${esc(e.message)}</p>${button("Try again", "refresh")}`;
    }
  }
  document.addEventListener("click", async (e) => {
    const b = e.target.closest("[data-social]");
    if (!b || b.disabled) return;
    const { social: action, key } = b.dataset;
    const logId = panel.dataset.log;
    b.disabled = true;
    try {
      switch (action) {
        case "new":
          return await startLog(current);
        case "mode":
          mode = key;
          return paint();
        case "refresh":
          return await load();
        case "shift":
          cursor = shift(
            cursor,
            +key * (mode === "Week" ? 7 : 1),
            mode === "Month",
          );
          return paint();
        case "today":
          cursor = date();
          return paint();
        case "day":
          mode = "Day";
          cursor = key;
          return paint();
        case "open":
        case "thread":
          return await openLog(key, action === "thread");
        case "recipe":
          return show(find(key));
        case "heart":
          return await change(
            "heart_log",
            { logId: key, heart: !b.classList.contains("active") },
            key,
          );
        case "untag":
          return await change("remove_my_tag", { logId: key }, key);
        case "resetScore":
          return await change(
            "set_recipe_score",
            { recipeId: key, suggested: true },
            logId,
          );
        case "deleteComment":
          if (confirm("Delete this comment?"))
            await change("delete_comment", { logId, commentId: key }, logId);
          break;
        case "delete":
          if (confirm("Delete this log, hearts and comments?")) {
            await request("delete_log", { logId: key });
            dialog.close();
            render();
          }
          break;
        case "edit": {
          const l = await request("get_log", { logId: key });
          return await details({ title: recipeTitle(l) }, { logId: key }, l);
        }
      }
    } finally {
      b.disabled = false;
    }
  });
  return { load, openLog };
})();
