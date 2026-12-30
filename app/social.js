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
  const duration = (m) =>
    m >= 60
      ? Math.floor(m / 60) + " h" + (m % 60 ? " " + (m % 60) + " min" : "")
      : m + " min";
  function timeFields(minutes) {
    return `<div class="row">${button("Duration", "timeMode", "duration", "active")}${button("Start and finish", "timeMode", "range")}</div>
<div id="timeDuration" class="row"><label>Hours<input id="cookHours" type="number" min="0" max="24" step="1" inputmode="numeric" value="${minutes ? Math.floor(minutes / 60) : ""}"></label><label>Minutes<input id="cookMins" type="number" min="0" max="59" step="1" inputmode="numeric" value="${minutes ? minutes % 60 : ""}"></label></div>
<div id="timeRange" class="row" hidden><label>Started<input id="cookStart" type="time"></label><label>Finished<input id="cookEnd" type="time"></label></div>
<p id="timeHint" aria-live="polite"></p>`;
  }
  // Minutes spent cooking, 0 when left blank. Throws a message to show the cook.
  function readTime() {
    if (!$("#timeRange").hidden) {
      const start = $("#cookStart").value,
        end = $("#cookEnd").value;
      if (!start && !end) return 0;
      if (!start || !end) throw Error("Enter both the start and finish times.");
      const at = (t) => +t.slice(0, 2) * 60 + +t.slice(3, 5);
      const minutes = (at(end) - at(start) + 1440) % 1440;
      if (!minutes) throw Error("The finish time must differ from the start.");
      return minutes;
    }
    const hours = +$("#cookHours").value || 0,
      mins = +$("#cookMins").value || 0;
    if (![hours, mins].every(Number.isInteger) || hours < 0 || mins < 0 || mins > 59)
      throw Error("Use whole hours and 0–59 minutes.");
    if (hours * 60 + mins > 1440) throw Error("Use at most 24 hours.");
    return hours * 60 + mins;
  }
  function watchTime() {
    const update = () => {
      let text = "";
      try {
        const m = readTime();
        const overnight =
          !$("#timeRange").hidden && $("#cookEnd").value < $("#cookStart").value;
        if (m) text = duration(m) + (overnight ? ", finishing the next day" : "");
      } catch (e) {
        text = e.message;
      }
      $("#timeHint").textContent = text;
    };
    for (const id of ["#cookHours", "#cookMins", "#cookStart", "#cookEnd"])
      $(id).oninput = update;
    return update;
  }
  let refreshTime = () => {};
  function timeMode(mode) {
    // Clear the hidden fields so a stale invalid value can't block submission.
    for (const [id, show] of [
      ["#timeDuration", mode === "duration"],
      ["#timeRange", mode === "range"],
    ]) {
      $(id).hidden = !show;
      if (!show) for (const input of $(id).querySelectorAll("input")) input.value = "";
    }
    for (const b of panel.querySelectorAll("[data-social=timeMode]")) {
      b.classList.toggle("active", b.dataset.key === mode);
      b.setAttribute("aria-pressed", b.dataset.key === mode);
    }
    refreshTime();
  }
  async function startLog(
    recipe,
    draft = { recipeId: recipe.id, requestId: crypto.randomUUID() },
    result,
  ) {
    if (!("cookMinutes" in draft)) {
      modal(
        `<small>${esc(recipe.title)}</small><h2>How long did you spend cooking?</h2><p>Optional. Enter a duration or when you started and finished.</p><form id="timeForm">${timeFields(0)}<div class="between"><button type="button" id="skipTime">Skip</button><button class="primary">Continue</button></div></form>`,
      );
      refreshTime = watchTime();
      $("#skipTime").onclick = () => startLog(recipe, { ...draft, cookMinutes: 0 });
      $("#timeForm").onsubmit = (e) => {
        e.preventDefault();
        return startLog(recipe, { ...draft, cookMinutes: readTime() });
      };
      return;
    }
    const { photos, cookMinutes, ...ranking } = draft;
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
${log ? `<fieldset><legend>Time spent cooking</legend>${timeFields(log.cookMinutes)}</fieldset>` : ""}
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
    if (log) refreshTime = watchTime();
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
        if (log) draft = { ...draft, cookMinutes: readTime() };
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
        if (!log) CookMode.logged(data.requestId);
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
<div class="between"><strong>${esc(l.name)}</strong><small>${l.cookedOn} · ${meals[l.mealType]}${l.cookMinutes ? " · " + duration(l.cookMinutes) : ""}</small></div>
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
  const ranges = [
    ["all", "All time"],
    ["year", "This year"],
    ["30", "Last 30 days"],
  ];
  function bars(title, items, label = (i) => i.label, action) {
    if (!items.some((i) => i.count)) return "";
    const max = Math.max(...items.map((i) => i.count));
    return `<h3>${title}</h3>${items
      .map(
        (i) =>
          `<div class="statBar"><span>${action && find(i.key) ? button(label(i), action, i.key, "linkish") : esc(label(i))}</span><b>${i.count}</b><i class="s1" style="width:${(100 * i.count) / max}%"></i></div>`,
      )
      .join("")}`;
  }
  // Charts: hues in fixed slot order by all-time category rank; marks carry
  // data-tip for the hover layer, and each chart has a table view.
  const niceMax = (v) => {
    if (v <= 0) return 1;
    const unit = 10 ** Math.floor(Math.log10(v));
    return [1, 1.5, 2, 3, 4, 5, 6, 8, 10].find((k) => k * unit >= v) * unit;
  };
  const slot = (keys, key) =>
    key === "Other" ? "sOther" : "s" + (keys.indexOf(key) + 1);
  const shortMonth = (m) =>
    local(m + "-01").toLocaleDateString(undefined, { month: "short" });
  const longMonth = (m) =>
    local(m + "-01").toLocaleDateString(undefined, {
      month: "long",
      year: "numeric",
    });
  function columns(rows, keys, axis, whole = false) {
    const totals = rows.map((r) => r.parts.reduce((a, p) => a + p.value, 0));
    const max = niceMax(Math.max(...totals));
    const step = rows.length <= 12 ? 44 : 30,
      height = 150,
      top = 10,
      left = 40,
      base = top + height;
    const width = left + rows.length * step + 6;
    // Counts get a middle tick only when it is a whole number.
    const ticks = whole && max % 2 ? [0, max] : [0, max / 2, max];
    const every = Math.ceil(rows.length / 12);
    const y = (v) => base - (v / max) * height;
    let svg = "";
    for (const t of ticks)
      svg += `<line class="${t ? "grid" : "axis"}" x1="${left}" x2="${width}" y1="${y(t)}" y2="${y(t)}"/><text x="${left - 6}" y="${y(t) + 4}" text-anchor="end">${esc(axis(t))}</text>`;
    rows.forEach((r, i) => {
      const x = left + i * step + 4,
        w = step - 8;
      let y0 = base;
      const parts = r.parts.filter((p) => p.value > 0);
      parts.forEach((p, j) => {
        const h = (p.value / max) * height;
        const last = j === parts.length - 1;
        const seg = Math.max(0, h - (last ? 0 : 2));
        const yt = y0 - h + (last ? 0 : 2);
        const rad = last ? Math.min(4, seg, w / 2) : 0;
        svg += `<path class="${slot(keys, p.key)}" d="M${x},${y0}V${yt + rad}q0,-${rad} ${rad},-${rad}H${x + w - rad}q${rad},0 ${rad},${rad}V${y0}Z"/>`;
        y0 -= h;
      });
      if (i % every === 0)
        svg += `<text x="${x + w / 2}" y="${base + 16}" text-anchor="middle">${esc(r.short)}</text>`;
      if (i === 0 || r.month.endsWith("-01"))
        svg += `<text x="${x + w / 2}" y="${base + 30}" text-anchor="middle">${r.month.slice(0, 4)}</text>`;
      svg += `<rect class="hit" x="${x - 4}" y="${top}" width="${step}" height="${height}" tabindex="0" data-tip="${esc(r.tip)}" aria-label="${esc(r.tip)}"/>`;
    });
    return `<div class="vizScroll"><svg width="${width}" height="${base + 36}" role="img">${svg}</svg></div>`;
  }
  function legend(keys) {
    return keys.length < 2
      ? ""
      : `<div class="vizLegend">${keys.map((k) => `<span><i class="${slot(keys, k)}"></i>${esc(k)}</span>`).join("")}</div>`;
  }
  function table(head, rows) {
    return `<details class="vizTable"><summary>Show as table</summary><table><thead><tr>${head.map((h) => `<th>${esc(h)}</th>`).join("")}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c) => `<td>${esc(String(c))}</td>`).join("")}</tr>`).join("")}</tbody></table></details>`;
  }
  function monthlyCooks(s) {
    const keys = s.monthlyKeys;
    const rows = s.monthly.map((m) => ({
      month: m.month,
      short: shortMonth(m.month),
      parts: keys.map((k) => ({ key: k, value: m.categories[k] || 0 })),
      tip:
        longMonth(m.month) +
        ": " +
        m.cooks +
        (m.cooks === 1 ? " cook" : " cooks") +
        keys
          .filter((k) => m.categories[k])
          .map((k) => "\n" + k + ": " + m.categories[k])
          .join(""),
    }));
    return `<h3>Cooks by month</h3>${legend(keys)}${columns(rows, keys, String, true)}${table(
      ["Month", ...keys, "Total"],
      s.monthly.map((m) => [
        longMonth(m.month),
        ...keys.map((k) => m.categories[k] || 0),
        m.cooks,
      ]),
    )}`;
  }
  function monthlyTime(s) {
    if (!s.monthly.some((m) => m.minutes)) return "";
    const rows = s.monthly.map((m) => ({
      month: m.month,
      short: shortMonth(m.month),
      parts: [{ key: "time", value: m.minutes / 60 }],
      tip:
        longMonth(m.month) +
        ": " +
        (m.minutes ? duration(m.minutes) : "no time recorded"),
    }));
    return `<h3>Time cooking by month</h3>${columns(rows, ["time"], (t) => Math.round(t * 10) / 10 + " h")}${table(
      ["Month", "Time cooking"],
      s.monthly.map((m) => [longMonth(m.month), m.minutes ? duration(m.minutes) : "—"]),
    )}`;
  }
  function recipeBars(s) {
    if (!s.mostCooked.length) return "";
    const max = Math.max(...s.mostCooked.map((r) => r.count));
    return `<h3>Recipes you made</h3><div class="vizBars">${s.mostCooked
      .map((r) => {
        const tip = r.label + ": " + r.count + (r.count === 1 ? " cook" : " cooks");
        return `<div class="statBar" data-tip="${esc(tip)}"><span>${find(r.key) ? button(r.label, "recipe", r.key, "linkish") : esc(r.label)}</span><b>${r.count}</b><i class="s1" style="width:${(100 * r.count) / max}%"></i></div>`;
      })
      .join("")}</div>`;
  }
  function tip(e) {
    const box = $("#vizTip");
    const mark = e.target.closest?.("[data-tip]");
    if (!box) return;
    if (!mark || e.type === "pointerout" || e.type === "focusout") {
      box.hidden = true;
      return;
    }
    box.textContent = mark.dataset.tip;
    box.hidden = false;
    const r = mark.getBoundingClientRect();
    const x = e.clientX ?? r.left + r.width / 2,
      y = e.clientY ?? r.top;
    box.style.left = Math.min(x + 12, innerWidth - box.offsetWidth - 8) + "px";
    box.style.top = Math.max(8, y - box.offsetHeight - 12) + "px";
  }
  for (const type of ["pointerover", "pointermove", "pointerout", "focusin", "focusout"])
    document.addEventListener(type, tip);
  async function stats(range = "all") {
    const args =
      range === "year"
        ? { from: date().slice(0, 4) + "-01-01", to: date() }
        : range === "30"
          ? { from: date(-29), to: date() }
          : { to: date() };
    const tabs = `<div class="row">${ranges
      .map(([k, v]) => button(v, "stats", k, k === range ? "active" : ""))
      .join("")}</div>`;
    modal(`<h2>My cooking stats</h2>${tabs}<p>Loading your stats…</p>`);
    let s;
    try {
      s = await request("get_my_stats", args);
    } catch (e) {
      return modal(
        `<h2>My cooking stats</h2>${tabs}<p>${esc(e.message)}</p>${button("Try again", "stats", range)}`,
      );
    }
    if (!dialog.open) return;
    if (!s.cooks)
      return modal(
        `<h2>My cooking stats</h2>${tabs}<h3>Nothing cooked yet</h3><p>Open a recipe and choose Log recipe. Your stats appear here once you log a cook${range === "all" ? "" : " in this period"}.</p>`,
      );
    const month = (m) =>
      local(m + "-01").toLocaleDateString(undefined, {
        month: "long",
        year: "numeric",
      });
    const tile = (label, value) =>
      value === null || value === undefined
        ? ""
        : `<div class="statTile"><b>${esc(String(value))}</b><small>${esc(label)}</small></div>`;
    modal(`<h2>My cooking stats</h2>${tabs}
<div class="statGrid">${[
      tile("Cooks", s.cooks),
      tile("Recipes", s.recipes),
      tile("New recipes tried", s.newRecipes),
      tile("Repeat cooks", s.repeats),
      tile("Favorite cooking day", s.favoriteWeekday),
      tile("Busiest month", month(s.busiestMonth)),
      tile(
        "Longest weekly streak",
        s.longestWeeklyStreak +
          (s.longestWeeklyStreak === 1 ? " week" : " weeks"),
      ),
      tile("Average score", s.averageScore?.toFixed(1)),
      tile("Categories", s.categoriesCooked),
      tile("Different ingredients", s.distinctIngredients),
      tile("Ingredients used", s.ingredientUses),
      tile("Pictures", s.pictures),
      tile("Time cooking", s.cookMinutes ? duration(s.cookMinutes) : null),
      tile(
        "Average cook",
        s.averageCookMinutes ? duration(s.averageCookMinutes) : null,
      ),
    ].join("")}</div>
${s.longestCook ? `<p>Longest cook: ${esc(s.longestCook.title)}, ${duration(s.longestCook.minutes)} on ${s.longestCook.cookedOn}${s.timedCooks < s.cooks ? ` · ${s.timedCooks} of ${s.cooks} cooks have a time` : ""}</p>` : ""}
<div class="viz"><div id="vizTip" role="tooltip" hidden></div>
${recipeBars(s)}
${monthlyCooks(s)}
${monthlyTime(s)}
${bars("By category", s.byCategory)}
${bars("By meal", s.byMeal, (i) => meals[i.key])}
${bars("Favorite ingredients", s.topIngredients)}
${bars("By day of the week", s.byWeekday, (i) => i.key)}
${
  s.topByCategory.length
    ? `<h3>Top recipe in each category</h3>${s.topByCategory
        .map(
          (t) =>
            `<div class="item"><span>${esc(t.category)}</span>${find(t.recipeId) ? button(t.title, "recipe", t.recipeId, "linkish") : esc(t.title)} <b class="scorePill">${t.score.toFixed(1)}</b></div>`,
        )
        .join("")}<p>${Object.entries(bands)
        .map(([k, v]) => esc(v) + ": " + s.reactions[k])
        .join(" · ")}</p>`
    : ""
}
<h3>Categories you've cooked</h3>${s.firstCooked
      .map(
        (c) =>
          `<div class="item"><span>${esc(c.category)}</span><small>First cooked ${c.cookedOn}${c.new && range !== "all" ? " · New" : ""}</small></div>`,
      )
      .join("")}
<h3>Cooking together</h3><div class="statGrid">${[
      tile("Cooks with company", s.sharedCooks),
      tile("Tagged by others", s.taggedCooks),
      tile("Hearts received", s.heartsReceived),
      tile("Hearts given", s.heartsGiven),
      tile("Comments received", s.commentsReceived),
      tile("Comments given", s.commentsGiven),
    ].join("")}</div>
${bars("Cooked with most", s.companions)}
${bars("Your labels", s.topLabels)}
<h3>Your cookbook</h3><div class="statGrid">${[
      tile("Recipes you added (all time)", s.recipesAdded),
      tile("Cooks of them by others", s.cookedByOthers),
    ].join("")}</div>
${bars("Your recipes others cook most", s.popularAdded, (i) => i.label, "recipe")}</div>`);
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
        case "timeMode":
          return timeMode(key);
        case "stats":
          return await stats(key || "all");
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
  return { load, openLog, stats, startLog };
})();
