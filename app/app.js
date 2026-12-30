const $ = (s) => document.querySelector(s);
const esc = (v) =>
  String(v ?? "").replace(
    /[&<>"']/g,
    (c) =>
      ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[
        c
      ],
  );
const tabs = {
  recipe: "Recipes",
  meal: "Meal plan",
  grocery: "Groceries",
  pantry: "Pantry",
  social: "Social",
};
const dialog = $("dialog"),
  panel = $("article"),
  search = $("[type=search]"),
  content = $("#content");
let viewer;
let rows = [],
  tab = "recipe",
  favorites = false,
  matches = null,
  debounce,
  notice,
  offset = 0,
  current,
  servings = 1,
  scale = 1;
const date = (n = 0) => {
  const d = new Date();
  d.setDate(d.getDate() + n);
  return [
    d.getFullYear(),
    String(d.getMonth() + 1).padStart(2, "0"),
    String(d.getDate()).padStart(2, "0"),
  ].join("-");
};
const split = (v) =>
  String(v || "")
    .split("\n")
    .map((x) => x.trim())
    .filter(Boolean);
const tags = (r) =>
  String(r.tags || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const labels = (r) =>
  tags({ tags: r.labels })
    .map((t) => t.replace(/^#+/, "").trim().toLowerCase())
    .filter(Boolean);
let tagFilter = new Set();
let tagCounts = new Map(),
  creatorCounts = new Map(),
  creatorNames = new Map(),
  creator = "",
  categoryCounts = new Map(),
  category = "";
const find = (id) => rows.find((r) => r.id === id);
const recipes = () =>
  rows
    .filter((r) => r.kind === "recipe")
    .sort((a, b) => a.title.localeCompare(b.title));
const btn = (name, label, id = "", cls = "") =>
  `<button type="button" data-action="${name}" data-id="${esc(id)}" class="${cls}">${esc(label)}</button>`;
function message(text) {
  let box = $("[role=status]");
  (dialog.open ? panel : document.body).append(box);
  box.textContent = text;
  box.hidden = false;
  clearTimeout(notice);
  notice = setTimeout(() => (box.hidden = true), 4500);
}
async function resizePhoto(file) {
  let img = await createImageBitmap(file);
  let c = document.createElement("canvas"),
    k = Math.min(1, 960 / Math.max(img.width, img.height));
  c.width = img.width * k;
  c.height = img.height * k;
  c.getContext("2d").drawImage(img, 0, 0, c.width, c.height);
  img.close();
  return c.toDataURL("image/jpeg", 0.78);
}
async function api(path, data) {
  let body =
    data === undefined
      ? null
      : data instanceof Blob
        ? data
        : new Blob([JSON.stringify(data)]);
  if (body?.size > 96000000) throw Error("Split into files under 96 MB");
  if (body?.size > 32768 && window.CompressionStream) {
    const compressed = await new Response(
      body.stream().pipeThrough(new CompressionStream("gzip")),
    ).blob();
    if (compressed.size < body.size) body = compressed;
  }
  if (body?.size > 32768) {
    const token = crypto.randomUUID();
    let result;
    for (let i = 0; i < body.size; i += 32768) {
      const last = i + 32768 >= body.size;
      if (path === "import")
        $("#file")
          ?.parentElement.querySelector("[data-action=import]")
          ?.replaceChildren(
            last ? "Saving…" : Math.floor((100 * i) / body.size) + "% uploaded",
          );
      result = await api(
        ["chunk", path, token, i, Number(last)].join("/"),
        body.slice(i, i + 32768),
      );
    }
    return result;
  }
  const res = await fetch(
    "/" + path,
    body ? { method: "POST", headers: { "X-Recipe": "1" }, body } : {},
  );
  if (!res.ok)
    throw Error(
      res.status === 401
        ? "Refresh to sign in."
        : await res.json().catch(() => "Request failed. Try a smaller file."),
    );
  return res.json();
}
window.addEventListener("unhandledrejection", (e) => message(e.reason.message));
function modal(html) {
  document.body.append($("[role=status]"), $("#timer"));
  panel.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  dialog.append($("#timer"));
  dialog.scrollTop = 0;
}
$("#close").onclick = () => dialog.close();
dialog.onclose = () => {
  if (
    location.pathname.startsWith("/share/") ||
    new URLSearchParams(location.search).has("log") ||
    new URLSearchParams(location.search).has("recipe") ||
    new URLSearchParams(location.search).has("photo")
  )
    history.replaceState(null, "", "/");
  if ($("#personalToken")) $("#personalToken").value = "";
  document.body.append($("[role=status]"));
  lock?.release();
};
let lock;
function creatorKey(r) {
  if (r.addedById) return "id:" + r.addedById;
  return r.addedBy ? "name:" + r.addedBy : "unknown";
}
function byline(r) {
  return r.addedBy ? "Added by " + r.addedBy : "Creator unknown";
}
function sourceLabel(r) {
  const source = String(r.source || "").trim();
  if (/^https?:\/\//i.test(source)) {
    try {
      return new URL(source).hostname.replace(/^www\./, "");
    } catch {}
  }
  return source.length > 60 ? source.slice(0, 59) + "…" : source;
}
function card(r) {
  return `<div class="card"><button class="open" data-action="show" data-id="${r.id}">
    ${r.hasPhoto ? `<img loading="lazy" class="picture" src="/photo/${r.id}" alt="">` : `<span class="picture placeholder">${esc(r.title[0])}</span>`}
    <span class="copy"><span class="tag">${esc(tags(r)[0] || "Recipe")}</span><span class="title">${esc(r.title)}</span>
    <span class="meta">${esc([r.time, r.servings && "Serves " + r.servings, r.rating && "★ " + r.rating].filter(Boolean).join("  ·  ") || "View recipe")}</span>${sourceLabel(r) ? `<small class="byline">${esc(sourceLabel(r))}</small>` : ""}</span></button>
    <button type="button" class="heart" data-action="favorite" data-id="${r.id}" aria-label="Favorite ${esc(r.title)}" aria-pressed="${!!r.favorite}" title="${r.favorite ? "Remove from my favorites" : "Add to my favorites"}">${r.favorite ? "♥" : "♡"}</button></div>`;
}
async function reload() {
  rows = await api("list?");
  tagCounts = new Map();
  categoryCounts = new Map();
  creatorCounts = new Map();
  creatorNames = new Map();
  for (const recipe of recipes()) {
    const key = creatorKey(recipe);
    creatorCounts.set(key, (creatorCounts.get(key) || 0) + 1);
    creatorNames.set(
      key,
      key === "id:" + viewer.subject
        ? viewer.name + " (you)"
        : recipe.addedBy || "Creator unknown",
    );
    for (const cat of new Set(tags(recipe)))
      categoryCounts.set(cat, (categoryCounts.get(cat) || 0) + 1);
    for (const tag of new Set(labels(recipe))) {
      tagCounts.set(tag, (tagCounts.get(tag) || 0) + 1);
    }
  }
  for (const tag of tagFilter) if (!tagCounts.has(tag)) tagFilter.delete(tag);
  const seenNames = new Map();
  for (const key of [...creatorNames.keys()].sort()) {
    const name = creatorNames.get(key);
    const n = (seenNames.get(name) || 0) + 1;
    seenNames.set(name, n);
    if (n > 1) creatorNames.set(key, name + " (" + n + ")");
  }
  if (!creatorCounts.has(creator)) creator = "";
  if (!categoryCounts.has(category)) category = "";
  await filter();
}
async function filter() {
  const q = search.value.trim();
  const result = q
    ? new Set((await api("list?" + encodeURIComponent(q))).map((r) => r.id))
    : null;
  if (search.value.trim() !== q) return;
  if (result) for (const id of localMatches(q)) result.add(id);
  matches = result;
  render();
  if (tagDialog.open) updateTagPreview();
}
function localMatches(query) {
  const terms = query.toLowerCase().split(/\s+/);
  return recipes()
    .filter((r) => {
      const haystack = [
        r.title,
        r.tags,
        r.labels,
        r.ingredients,
        r.steps,
        r.notes,
        r.addedBy,
        creatorNames.get(creatorKey(r)),
      ]
        .join(" ")
        .toLowerCase();
      return terms.every((t) => haystack.includes(t));
    })
    .map((r) => r.id);
}
search.oninput = () => {
  clearTimeout(debounce);
  matches = new Set(localMatches(search.value.trim()));
  render();
  debounce = setTimeout(filter, 140);
};

$("#favorites").onclick = () => {
  favorites = !favorites;
  render();
};
function matchingRecipes(selected, cat = category, author = creator) {
  const required = [...selected];
  return recipes().filter((r) => {
    if (
      (matches && !matches.has(r.id)) ||
      (favorites && !r.favorite) ||
      (author && creatorKey(r) !== author) ||
      (cat && !tags(r).includes(cat))
    )
      return false;
    if (!required.length) return true;
    const available = labels(r);
    return required.every((tag) => available.includes(tag));
  });
}
const recipeCount = (n) => n + " recipe" + (n === 1 ? "" : "s");
const tagSort = new Intl.Collator(undefined, { numeric: true });
const tagDialog = $("#tagDialog"),
  tagChoices = $("#tagChoices"),
  tagQuery = $("#tagQuery");
let draftTags, draftCategory, draftCreator;
function updateTagPreview() {
  const count = matchingRecipes(draftTags, draftCategory, draftCreator).length;
  $("#applyTags").textContent = "Show " + recipeCount(count);
  $("#resetTags").disabled =
    !draftTags.size && !draftCategory && !draftCreator && !tagQuery.value;
}
function showTagChoices() {
  const q = tagQuery.value.trim().toLowerCase().replace(/^#/, "");
  function options(counts, name, selection) {
    const selected = (t) =>
      name === "tags" ? selection.has(t) : selection === t;
    const label = (t) => (name === "creator" ? creatorNames.get(t) : t);
    return [...counts.keys()]
      .filter((t) => label(t).toLowerCase().includes(q))
      .sort(
        (a, b) =>
          Number(selected(b)) - Number(selected(a)) ||
          tagSort.compare(label(a), label(b)),
      )
      .map(
        (t) =>
          `<label><input type="${name === "tags" ? "checkbox" : "radio"}" name="${name}" value="${esc(t)}" ${selected(t) ? "checked" : ""}><span>${esc(label(t))}</span><small>${counts.get(t)}</small></label>`,
      )
      .join("");
  }
  const categories = options(categoryCounts, "category", draftCategory),
    creators = options(creatorCounts, "creator", draftCreator),
    choices = options(tagCounts, "tags", draftTags);
  tagChoices.innerHTML = `<details open><summary>Added by</summary>
    <label><input type="radio" name="creator" value="" ${!draftCreator ? "checked" : ""}><span>Everyone</span><small>${recipes().length}</small></label>
    ${creators || '<p class="meta">No matching creators.</p>'}</details>
    <details open><summary>Categories</summary>
    <label><input type="radio" name="category" value="" ${!draftCategory ? "checked" : ""}><span>All categories</span><small>${recipes().length}</small></label>
    ${categories || '<p class="meta">No matching categories.</p>'}</details>
    <details open><summary>Tags</summary>
    <small>Match all selected tags</small>
    ${choices || '<p class="meta">No matching tags.</p>'}</details>`;
  tagChoices.scrollTop = 0;
  updateTagPreview();
}
$("#pickTags").onclick = () => {
  draftCreator = creator;
  draftCategory = category;
  draftTags = new Set(tagFilter);
  tagQuery.value = "";
  showTagChoices();
  tagDialog.showModal();
  tagChoices.scrollTop = 0;
};
tagDialog.onclick = (e) => {
  if (
    e.target === tagDialog &&
    e.clientX > tagDialog.getBoundingClientRect().right
  )
    tagDialog.close();
};
tagQuery.oninput = showTagChoices;
tagChoices.onchange = ({ target }) => {
  if (target.name === "creator") draftCreator = target.value;
  else if (target.name === "category") draftCategory = target.value;
  else if (target.checked) draftTags.add(target.value);
  else draftTags.delete(target.value);
  updateTagPreview();
};
$("#cancelTags").onclick = () => tagDialog.close();
$("#resetTags").onclick = () => {
  draftCreator = "";
  draftCategory = "";
  draftTags.clear();
  tagQuery.value = "";
  showTagChoices();
};
$("#tagForm").onsubmit = (e) => {
  e.preventDefault();
  creator = draftCreator;
  category = draftCategory;
  tagFilter = draftTags;
  tagDialog.close();
  render();
};
$("#clearFilters").onclick = () => {
  clearTimeout(debounce);
  tagFilter.clear();
  search.value = "";
  matches = null;
  favorites = false;
  creator = "";
  category = "";
  render();
  search.focus();
};
function render() {
  $("nav").innerHTML = Object.entries(tabs)
    .map(([k, v]) => btn("tab", v, k, k === tab ? "active" : ""))
    .join("");
  $("h1").textContent = tabs[tab];
  $("#filters").hidden = tab !== "recipe";
  $("#add").textContent =
    "＋ " +
    {
      recipe: "New recipe",
      meal: "Plan meal",
      grocery: "Add item",
      pantry: "Add item",
    }[tab];
  $("#favorites").classList.toggle("active", favorites);
  $("#favorites").setAttribute("aria-pressed", favorites);
  const count =
    tagFilter.size + Number(Boolean(category)) + Number(Boolean(creator));
  $("#pickTags").classList.toggle("active", count > 0);
  $("#tagCount").hidden = !count;
  $("#tagCount").textContent = count;
  $("#tagbar").hidden =
    tab !== "recipe" ||
    !(
      tagFilter.size ||
      favorites ||
      search.value.trim() ||
      category ||
      creator
    );
  $("#add").hidden = tab === "social";
  if (tab === "social") return Social.load();
  let list = rows.filter((r) => r.kind === tab);
  if (tab === "recipe") {
    list = matchingRecipes(tagFilter);
    $("#resultCount").textContent = recipeCount(list.length);
    $("#selectedTags").innerHTML =
      (creator
        ? btn(
            "removeCreator",
            (creator === "unknown"
              ? "Creator unknown"
              : "By " + creatorNames.get(creator)) + " ×",
          )
        : "") +
      (category ? btn("removeCategory", category + " ×") : "") +
      [...tagFilter].map((t) => btn("tag", "#" + t + " ×", t)).join("");
    content.innerHTML = list.length
      ? `<div class="grid">${list.map(card).join("")}</div>`
      : recipes().length
        ? "<h3>No matching recipes</h3><p>Try clearing your filters or searching for an ingredient.</p>"
        : `<div class="welcome"><svg viewBox="0 0 200 115" width="190" aria-hidden="true">
      <ellipse fill="#d9dfcc" cx="101" cy="100" rx="85" ry="7"/>
      <g transform="rotate(-16 59 74)"><rect x="32" y="13" width="68" height="85" rx="6" fill="#23523c"/><path d="M42 14v82" stroke="#97af85" stroke-width="2"/>
      <path d="M58 51c-8-18 9-20 12-14 13-12 22 5 12 12l-1 12H60z" fill="#fff6d9"/><path d="M58 70h25" stroke="#edc286" stroke-width="3"/></g>
      <path d="M123 75Q95 48 113 27Q134 44 123 75M127 76Q127 22 165 16Q165 53 127 76M128 79Q155 48 182 57Q166 80 128 79" fill="#72945e"/>
      <circle cx="97" cy="72" r="22" fill="#e48d32"/><circle cx="134" cy="75" r="21" fill="#c64c2b"/><path d="M134 58l-14 7 9 1-2 6 9-6 12 4-7-9 5-5-10 2-5-9z" fill="#284d32"/>
      <path d="M56 73h118q-7 22-35 28H89Q62 93 56 73" fill="#fbf8e9" stroke="#b67443" stroke-width="2"/><path d="M61 80h108" stroke="#b67443" stroke-width="3"/></svg>
      <h3>Start your family cookbook</h3><p>Bring over your MacGourmet collection or save a recipe from the web.</p>
      <div class="row">${btn("tools", "Import a collection", "", "primary")}${btn("web", "Paste a recipe URL")}</div></div>`;
  } else if (tab === "meal") {
    content.innerHTML =
      `<div class="between">${btn("prev", "← Week")}${btn("today", "Today")}${btn("next", "Week →")}</div>` +
      Array.from({ length: 7 }, (_, i) => {
        let d = date(i + offset);
        return `<div class="between item"><strong>${new Date(d + "T12:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" })}</strong>
      <div class="grow">${list
        .filter((r) => r.day === d)
        .map(
          (r) =>
            btn("show", r.slot + " · " + r.title, r.ref) +
            btn("remove", "×", r.id),
        )
        .join(" ")}</div>${btn("plan", "＋", d)}</div>`;
      }).join("");
  } else {
    list.sort(
      (a, b) =>
        Number(!!a.done) - Number(!!b.done) || a.title.localeCompare(b.title),
    );
    content.innerHTML =
      list
        .map(
          (r) =>
            `<div class="item"><label class="row grow ${r.done ? "done" : ""}"><input type="checkbox" data-action="check" data-id="${r.id}" ${r.done ? "checked" : ""}><span>${esc(r.title)} ${r.expiry ? "<small> · " + esc(r.expiry) + "</small>" : ""}</span></label>${btn("move", tab === "grocery" ? "To pantry" : "Buy", r.id)}${btn("remove", "×", r.id)}</div>`,
        )
        .join("") ||
      "<p>Your list is empty. Add items here or from a recipe.</p>";
  }
}
function field(name, label, value = "", type = "text", extra = "") {
  return `<label>${label}${type === "area" ? `<textarea name="${name}">${esc(value)}</textarea>` : `<input type="${type}" name="${name}" value="${esc(value)}" ${extra}>`}</label>`;
}
function form(title, html, submit) {
  modal(
    `<h2>${esc(title)}</h2><form>${html}<br><button class="primary">Save</button></form>`,
  );
  const f = panel.querySelector("form");
  f.onsubmit = async (e) => {
    e.preventDefault();
    const b = f.querySelector(".primary");
    b.disabled = true;
    try {
      await submit(Object.fromEntries(new FormData(f)));
    } finally {
      b.disabled = false;
    }
  };
}
async function save(r) {
  const id = await api("save", r);
  dialog.close();
  await reload();
  return id;
}
function partEditor(part = { name: "", ingredients: [], steps: [] }) {
  return `<fieldset class="part-editor">
    <legend>Recipe section</legend>
    <div class="part-tools">${btn("part-up", "Move up")}${btn("part-down", "Move down")}${btn("part-remove", "Remove", "", "danger")}</div>
    ${field("partName", "Section name", part.name, "text", 'placeholder="e.g. Dough, filling or sauce"')}
    ${field("ingredients", "Ingredients · one per line", part.ingredients.join("\n"), "area")}
    <div class="split-tools">${btn("split-part", "Split at cursor")}<small>Move this ingredient line and all lines below it to a new section.</small></div>
    ${field("steps", "Directions · one step per line", part.steps.join("\n"), "area")}
  </fieldset>`;
}
function refreshEditors() {
  const parts = [...panel.querySelectorAll(".part-editor")];
  parts.forEach((part, i) => {
    part.querySelector("legend").textContent = "Section " + (i + 1);
    part.querySelector(".part-tools").hidden = parts.length === 1;
    part.querySelector('[data-action="part-up"]').disabled = i === 0;
    part.querySelector('[data-action="part-down"]').disabled =
      i === parts.length - 1;
    const name = part.querySelector("[name=partName]");
    name.required = i > 0;
    name.pattern = i > 0 ? ".*\\S.*" : ".*";
  });
}
function readParts() {
  return [...panel.querySelectorAll(".part-editor")].map((part) => ({
    name: part.querySelector("[name=partName]").value.trim(),
    ingredients: split(part.querySelector("[name=ingredients]").value),
    steps: split(part.querySelector("[name=steps]").value),
  }));
}
function edit(r = {}) {
  form(
    r.id ? "Edit recipe" : "New recipe",
    `<p class="byline">${esc(r.id ? byline(r) : "Adding as " + viewer.name)}</p>` +
      (!r.title ? btn("web", "Import from a website") : "") +
      field("title", "Recipe name", r.title, "text", "required") +
      field("tags", "Categories · comma separated", r.tags) +
      field(
        "labels",
        "Tags · comma separated",
        r.labels,
        "text",
        'placeholder="weeknight, spicy, freezer"',
      ) +
      '<div class="row">' +
      field(
        "servings",
        "Servings",
        r.servings || 2,
        "number",
        'min="1" required',
      ) +
      field("time", "Total time", r.time) +
      field("rating", "Stars", r.rating, "number", 'min="1" max="5"') +
      "</div>" +
      `<label class="fixed-amounts"><input type="checkbox" name="fixedQuantities" ${r.fixedQuantities === true ? "checked" : ""}><span>Keep ingredient quantities fixed when servings change</span></label>` +
      '<div id="editParts">' +
      Cooking.sections(r).map(partEditor).join("") +
      "</div>" +
      btn("add-part", "＋ Add section") +
      '<p class="meta">Group ingredients and steps for each part of the dish. Use {{1}} for the first ingredient in the recipe, {{2}} for the second, and so on. Check these numbers after moving sections.</p>' +
      field("notes", "Notes", r.notes, "area") +
      field("source", "Source", r.source) +
      '<label>Photo<input type="file" accept="image/*" name="photo"></label>',
    async (data) => {
      const parts = readParts();
      delete data.partName;
      data.ingredients = Cooking.sectionText(parts, "ingredients");
      data.steps = Cooking.sectionText(parts, "steps");
      data.fixedQuantities = data.fixedQuantities === "on";
      const file = data.photo;
      delete data.photo;
      data.labels = [...new Set(labels(data))].join(", ");
      tagFilter.clear();
      if (file.size) {
        data.photo = await resizePhoto(file);
        data.hasPhoto = true;
      }
      search.value = "";
      favorites = false;
      creator = "";
      category = "";
      const id = await save({ ...r, ...data, kind: "recipe" });
      show(find(id));
    },
  );
  refreshEditors();
}
function plan(day = date(offset), ref = "") {
  if (!recipes().length) return message("Add a recipe first.");
  form(
    "Plan a meal",
    field("day", "Date", day, "date", "required") +
      '<label>Meal<select name="slot"><option>Breakfast</option><option>Lunch</option><option selected>Dinner</option><option>Snack</option></select></label>' +
      '<label>Recipe<select name="ref">' +
      recipes()
        .map(
          (r) =>
            `<option value="${r.id}" ${r.id === ref ? "selected" : ""}>${esc(r.title)}</option>`,
        )
        .join("") +
      "</select></label>",
    async (d) => {
      tab = "meal";
      offset = (Date.parse(d.day) - Date.parse(date())) / 86400000;
      await save({ ...d, kind: "meal", title: find(d.ref).title });
    },
  );
}
$("#add").onclick = () =>
  tab === "recipe"
    ? edit()
    : tab === "meal"
      ? plan()
      : form(
          "Add item",
          field("title", "Item and quantity", "", "text", "required") +
            (tab === "pantry" ? field("expiry", "Use by", "", "date") : ""),
          (d) => save({ ...d, kind: tab }),
        );
let adapted = [],
  anchor = -1;
function updateGroceryButtons() {
  const count = document.querySelectorAll("#ingredients input:checked").length;
  const busy = $("#groceryActions").getAttribute("aria-busy") === "true";
  $("#addSelected").textContent = "Add selected (" + count + ")";
  $("#addSelected").disabled = busy || count === 0;
  $("#addAll").disabled = busy || !adapted.length;
  for (const section of panel.querySelectorAll(".recipe-part")) {
    const control = section.querySelector("[data-action=select-part]");
    if (control)
      control.textContent = section.querySelector("input:not(:checked)")
        ? "Select section"
        : "Clear section";
  }
}
async function addGroceries(all) {
  const actions = $("#groceryActions");
  if (actions.getAttribute("aria-busy") === "true") return;
  const checks = document.querySelectorAll("#ingredients input");
  const requested = adapted
    .filter((_, i) => all || checks[i].checked)
    .map((v) => v.line);
  if (!requested.length) return;
  actions.setAttribute("aria-busy", "true");
  updateGroceryButtons();
  let added = 0;
  try {
    const latest = await api("list?");
    const existing = new Set(
      latest
        .filter((x) => x.kind === "grocery" && !x.done)
        .map((x) => x.title.trim().toLowerCase()),
    );
    for (const title of requested) {
      const key = title.trim().toLowerCase();
      if (existing.has(key)) continue;
      await api("save", { title, kind: "grocery" });
      existing.add(key);
      added++;
    }
    message(
      added
        ? "Added " +
            added +
            (added === 1 ? " item" : " items") +
            " to Groceries"
        : "Already on your grocery list",
    );
  } finally {
    try {
      await reload();
    } finally {
      actions.removeAttribute("aria-busy");
      if (actions.isConnected) updateGroceryButtons();
    }
  }
}
async function shareRecipe(r) {
  const url = location.origin + "/share/" + encodeURIComponent(r.shareSlug);
  if (navigator.share) {
    try {
      await navigator.share({ title: r.title, url });
      return;
    } catch (error) {
      if (error.name === "AbortError") return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    message("Link copied for Saffron members");
  } catch {
    window.prompt("Copy this link for Saffron members", url);
  }
}
function show(r) {
  if (!r) return message("Recipe unavailable.");
  current = r;
  servings = Number(r.servings) || 1;
  scale = 1;
  anchor = -1;
  modal(`<h2>${esc(r.title)}</h2><p class="byline">${esc(byline(r))}</p><p class="meta">${esc([r.tags, r.time, ...labels(r).map((t) => "#" + t)].filter(Boolean).join(" · "))}</p>
 ${r.hasPhoto ? `<img class="picture" src="/photo/${r.id}" alt="">` : ""}
 <div class="row"><button type="button" class="share" data-action="share" title="Share link with Saffron members"><svg aria-hidden="true" width="17" height="17" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 15V2m-5 5 5-5 5 5M6 10H4v11h16V10h-2"/></svg>Share</button><button type="button" class="primary" data-social="new">Log recipe</button>${btn("edit", "Edit")}${btn("planRecipe", "Plan meal")}${btn("cook", "Cook mode")}${btn("print", "Print")}</div>
 <h3 id="ingredientHeading">Ingredients</h3><div class="row">${btn("less", "−")}<span id="serves"></span>${btn("more", "＋")}${btn("reset", "Reset")}</div>
 <div class="row"><label>Units<select id="units"><option value="original">Original</option><option value="metric">Metric</option><option value="us">US customary</option></select></label>
 <label>Scaling<select id="scaling"><option value="smart">Gentle seasoning</option><option value="linear">Proportional</option></select></label></div>
 <small>${r.fixedQuantities === true ? "Changing servings keeps amounts fixed. " : ""}Tap a quantity to scale the whole recipe. Check ingredients to add just those items to Groceries.</small>
 <div class="row" id="partLinks"></div><div id="ingredients"></div><p id="advice" class="meta"></p><div id="groceryActions">
 <strong>Add to groceries</strong>
 <div class="row"><button type="button" id="addSelected" class="primary" data-action="shop" disabled>Add selected (0)</button>
 <button type="button" id="addAll" data-action="shopAll">Add all</button></div></div>
 <div id="flatDirections"><h3>Directions</h3><div id="directions"></div></div>
 <p>${esc(r.notes)}</p><p>${esc(r.source)}</p>${btn("remove", "Delete recipe", r.id, "danger")}`);
  $("#ingredients").onchange = updateGroceryButtons;
  $("#units").onchange = $("#scaling").onchange = () => portions(0);
  portions(0);
}
function portions(delta) {
  const base = Number(current.servings) || 1;
  if (delta) {
    servings = Math.max(1, servings + delta);
    if (current.fixedQuantities !== true) {
      anchor = -1;
      scale = servings / base;
    }
  }
  const system = $("#units").value;
  const checks = [...document.querySelectorAll("#ingredients input")].map(
    (e) => e.checked,
  );
  const done = [...panel.querySelectorAll(".step")].map((e) =>
    e.classList.contains("done"),
  );
  const parts = Cooking.sections(current);
  adapted = Cooking.adapt(
    parts.flatMap((p) => p.ingredients),
    scale,
    system,
    $("#scaling").value === "smart",
    anchor,
  );
  $("#serves").textContent = "Serves " + Cooking.format(servings);
  const grouped = parts.length > 1 || Boolean(parts[0].name);
  $("#partLinks").innerHTML =
    parts.length > 1
      ? parts.map((p, i) => btn("jump-part", p.name || "Main", i)).join("")
      : "";
  $("#ingredientHeading").textContent = grouped
    ? "Recipe sections"
    : "Ingredients";
  let ingredientIndex = 0,
    stepIndex = 0;
  function ingredientRow(v) {
    const i = ingredientIndex++;
    return `<div class="item"><input id="ingredient-${i}" type="checkbox" aria-label="Select ${esc(v.line)}" ${checks[i] ? "checked" : ""}>${v.p ? btn("quantity", v.text, i, i === anchor ? "active" : "") : ""}<label for="ingredient-${i}">${esc(v.p ? v.p.name : v.line)}${v.gentle ? " <small>· to taste</small>" : ""}</label></div>`;
  }
  function stepsFor(part, items) {
    return part.steps
      .map((s) => {
        const i = stepIndex++;
        return `<div class="step ${done[i] ? "done" : ""}" data-action="step"><b>${i + 1}</b>${esc(Cooking.direction(s, items.length ? items : adapted, system, adapted))}</div>`;
      })
      .join("");
  }
  $("#ingredients").innerHTML = parts
    .map((part, index) => {
      const items = adapted.slice(
        ingredientIndex,
        ingredientIndex + part.ingredients.length,
      );
      const rows = items.map(ingredientRow).join("");
      if (!grouped) return rows;
      return `<section class="recipe-part" id="part-${index}">
     <div class="between"><h3>${esc(part.name || "Main")}</h3>${items.length ? btn("select-part", "Select section", index) : ""}</div>
     ${rows}
     ${part.steps.length ? "<h4>Directions</h4>" + stepsFor(part, items) : ""}
    </section>`;
    })
    .join("");
  $("#flatDirections").hidden = grouped;
  $("#directions").innerHTML = grouped ? "" : stepsFor(parts[0], adapted);
  updateGroceryButtons();
  const advice = [];
  if (adapted.some((v) => v.gentle))
    advice.push(
      "Start with less seasoning and adjust to taste. At double the yield, marked herbs and spices use 1½ times the original amount.",
    );
  if (scale !== 1)
    advice.push(
      "Check pan size, evaporation and cooking time separately. Review unmeasured ingredients and divided amounts.",
    );
  $("#advice").textContent = advice.join(" ");
}
$("#tools").onclick = () =>
  modal(`<h2>Import & export</h2>${btn("web", "From a website")}
  <h3>MacGourmet or backup</h3><small>Importing as ${esc(viewer.name)}</small><p>Choose a MacGourmet property list export or Saffron JSON backup. Existing IDs are skipped. Limit 96 MB per file.</p>
  <input type="file" id="file"><p>${btn("import", "Import file", "", "primary")}</p><a class="btn" href="/backup" download="saffron.json">Download full backup</a>`);
let countdown;
function timer() {
  const minutes = Number(prompt("Set timer in minutes", "10"));
  if (!(minutes > 0)) return;
  clearInterval(countdown);
  const end = Date.now() + minutes * 60000,
    t = $("#timer");
  t.hidden = false;
  t.onclick = () => {
    clearInterval(countdown);
    t.hidden = true;
  };
  function tick() {
    const left = Math.ceil((end - Date.now()) / 1000);
    t.textContent =
      left > 0
        ? Math.floor(left / 60) +
          ":" +
          String(left % 60).padStart(2, "0") +
          " ×"
        : "Time’s up! ×";
    if (left <= 0) {
      clearInterval(countdown);
      navigator.vibrate?.(300);
    }
  }
  tick();
  countdown = setInterval(tick, 500);
}
dialog.addEventListener("close", () => document.body.append($("#timer")));
document.addEventListener("click", async (e) => {
  const el = e.target.closest("[data-action]");
  if (!el) return;
  const { action, id } = el.dataset,
    r = find(id);
  switch (action) {
    case "tab":
      tab = id;
      render();
      break;
    case "prev":
      offset -= 7;
      render();
      break;
    case "next":
      offset += 7;
      render();
      break;
    case "today":
      offset = 0;
      render();
      break;
    case "show":
      show(r);
      break;
    case "share":
      await shareRecipe(current);
      break;
    case "split-part": {
      const part = el.closest(".part-editor");
      const input = part.querySelector("[name=ingredients]");
      const start = input.selectionStart;
      const at = input.value.slice(0, start).lastIndexOf("\n") + 1;
      const before = input.value.slice(0, at).trimEnd();
      const ingredients = split(input.value.slice(at));
      if (!before.trim() || !ingredients.length) {
        input.focus();
        message(
          "Place the cursor on the first ingredient of the next section.",
        );
        break;
      }
      part.insertAdjacentHTML(
        "afterend",
        partEditor({ name: "", ingredients, steps: [] }),
      );
      input.value = before;
      refreshEditors();
      part.nextElementSibling.querySelector("[name=partName]").focus();
      break;
    }
    case "add-part": {
      $("#editParts").insertAdjacentHTML("beforeend", partEditor());
      refreshEditors();
      $("#editParts").lastElementChild.querySelector("[name=partName]").focus();
      break;
    }
    case "part-up":
    case "part-down":
    case "part-remove": {
      const part = el.closest(".part-editor");
      if (action === "part-remove") {
        if (
          [...part.querySelectorAll("input,textarea")].some((x) =>
            x.value.trim(),
          ) &&
          !confirm("Remove this section and its ingredients and directions?")
        )
          break;
        part.remove();
      } else {
        if (action === "part-up") part.previousElementSibling.before(part);
        else part.nextElementSibling.after(part);
        part.scrollIntoView({ block: "nearest" });
      }
      refreshEditors();
      break;
    }
    case "jump-part":
      $("#part-" + id).scrollIntoView({ block: "start" });
      break;
    case "select-part": {
      const inputs = [...$("#part-" + id).querySelectorAll("input")];
      const select = inputs.some((x) => !x.checked);
      inputs.forEach((x) => (x.checked = select));
      updateGroceryButtons();
      break;
    }
    case "edit":
      edit(current);
      break;
    case "step":
      el.classList.toggle("done");
      break;
    case "removeCreator":
      creator = "";
      render();
      break;
    case "removeCategory":
      category = "";
      render();
      break;
    case "tag":
      tagFilter.delete(id);
      render();
      break;
    case "reset":
      anchor = -1;
      scale = 1;
      servings = Number(current.servings) || 1;
      $("#units").value = "original";
      portions(0);
      break;
    case "quantity": {
      const v = adapted[Number(id)];
      const input = prompt(
        "How much " +
          v.p.name +
          "? Include a compatible unit or enter a number in the displayed unit.",
        v.text,
      );
      if (input === null || input === v.text) break;
      const value = Cooking.parse(input);
      const ratio =
        value &&
        Cooking.ratioFor(
          v.p,
          input + (!value.unit && v.unit ? " " + v.unit.name : ""),
        );
      if (!ratio)
        return message("Enter a positive quantity in compatible units.");
      anchor = Number(id);
      scale = ratio;
      servings = ratio * (Number(current.servings) || 1);
      portions(0);
      break;
    }
    case "less":
      portions(-1);
      break;
    case "more":
      portions(1);
      break;
    case "print":
      window.print();
      break;
    case "plan":
      plan(id);
      break;
    case "planRecipe":
      plan(date(), current.id);
      break;
    case "favorite":
      el.disabled = true;
      try {
        const favorite = !r.favorite;
        await api("favorite", { id: r.id, favorite });
        r.favorite = favorite;
        render();
      } finally {
        el.disabled = false;
      }
      break;
    case "check":
      await save({ ...r, done: el.checked });
      break;
    case "move":
      await save({
        ...r,
        kind: tab === "grocery" ? "pantry" : "grocery",
        done: false,
      });
      break;
    case "remove":
      if (confirm("Remove " + r.title + "?")) {
        for (const x of rows.filter((x) => x.ref === id || x.id === id))
          await api("delete", { id: x.id });
        dialog.close();
        await reload();
      }
      break;
    case "shop":
    case "shopAll":
      await addGroceries(action === "shopAll");
      break;
    case "cook":
      try {
        lock = await navigator.wakeLock.request("screen");
      } catch {}
      panel.prepend($("#timer"));
      el.textContent = "Set timer";
      el.dataset.action = "timer";
      $("#ingredients").scrollIntoView();
      break;
    case "timer":
      timer();
      break;
    case "tokens":
      await tokenPage();
      break;
    case "copy": {
      const box = document.getElementById(id);
      try {
        await navigator.clipboard.writeText(box.value);
        message(
          id === "personalToken" ? "Token copied" : "Instructions copied",
        );
      } catch {
        box.focus();
        box.select();
        message("Select Copy to copy the text.");
      }
      break;
    }
    case "revoke":
      if (
        confirm(
          "Revoke this token? Any AI using it will lose access immediately.",
        )
      ) {
        await api("tokens/revoke", { id });
        await tokenPage();
        message("Token revoked");
      }
      break;
    case "feedback":
      feedbackForm();
      break;
    case "logout":
      await api("logout", {});
      location.replace("/signed-out");
      break;
    case "tools":
      $("#tools").click();
      break;
    case "web":
      form(
        "Import from web",
        field(
          "url",
          "Recipe URL",
          "",
          "url",
          'required placeholder="https://"',
        ),
        async (d) => edit(await api("clip", d.url)),
      );
      panel.querySelector("form .primary").textContent = "Preview recipe";
      break;
    case "import": {
      const file = $("#file").files[0];
      if (!file) return message("Choose a file first.");
      el.disabled = true;
      el.textContent = "Importing…";
      try {
        const result = await api("import", file);
        dialog.close();
        tab = "recipe";
        tagFilter.clear();
        search.value = "";
        favorites = false;
        creator = "";
        category = "";
        await reload();
        message(result.added + " added · " + result.skipped + " skipped");
      } finally {
        el.disabled = false;
        el.textContent = "Import file";
      }
    }
  }
});

const setupPrompt = `Register a remote MCP server named "saffron" in this AI client if you have permission to configure it. Use Streamable HTTP at ${location.origin}/mcp. Use Bearer authentication with my personal Saffron token. Let me enter the token through a secure credential field or an environment variable named SAFFRON_TOKEN. Never ask me to paste the token into chat or put it in a URL or a config file.

If you cannot register servers directly, walk me through this client's settings. If it requires OAuth or cannot send a bearer token, tell me that limitation. After setup, list the available tools and verify search_recipes with a read-only search. Ask before adding or editing recipes. If the server returns a Cloudflare challenge, tell me to check my homelab connection.`;
const expiry = (seconds) =>
  new Date(seconds * 1000).toLocaleDateString(undefined, {
    dateStyle: "medium",
  });
function feedbackForm() {
  const issues = "https://github.com/shafi/recipe/issues";
  modal(`<h2>Send feedback</h2>
    <p>Your title and details will be public on <a href="${issues}" target="_blank" rel="noopener">GitHub Issues</a>. Leave out private recipes, personal information and passwords.</p>
    <form id="feedbackForm">
      <label>Title<input name="title" required maxlength="120" autofocus></label>
      <label>Details<textarea name="details" required maxlength="4000" rows="6" placeholder="Describe a problem or suggest an improvement."></textarea></label>
      <button class="primary">Create public issue</button>
      <div role="alert"></div>
    </form>`);
  const form = $("#feedbackForm");
  const submit = form.querySelector("button");
  const status = form.querySelector("[role=alert]");
  form.onsubmit = async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const data = Object.fromEntries(new FormData(form));
    submit.disabled = true;
    submit.textContent = "Sending…";
    status.textContent = "";
    try {
      const result = await api("feedback", data);
      if (!form.isConnected || !dialog.open) return;
      if (result.manual) {
        const params = new URLSearchParams({
          title: data.title,
          body: data.details,
        });
        status.innerHTML = `Direct submission isn’t configured. <a target="_blank" rel="noopener">Review and submit on GitHub</a> with your GitHub account.`;
        status.querySelector("a").href = issues + "/new?" + params;
        form.oninput = () => (status.textContent = "");
        return;
      }
      modal(`<h2>Thanks for your feedback</h2>
        <p><a href="${issues}/${result.number}" target="_blank" rel="noopener">View issue #${result.number} on GitHub</a></p>`);
    } catch (error) {
      status.textContent = error.message;
    } finally {
      submit.disabled = false;
      submit.textContent = "Create public issue";
    }
  };
}

function instructions() {
  return `<h3>Connect your AI</h3>
 <p>Copy these instructions into your AI chat. Enter your token separately in the client’s secure settings.</p>
 <textarea id="setupPrompt" aria-label="AI setup instructions" readonly>${esc(setupPrompt)}</textarea>
 ${btn("copy", "Copy instructions", "setupPrompt")}
 <p class="meta">Requires a client that supports Streamable HTTP and bearer tokens. If Cloudflare blocks the connection, try the homelab network or contact your administrator.</p>`;
}
async function tokenPage() {
  modal(`<h2>Personal MCP tokens</h2>
 <p>Each token can read, add and edit recipes in the shared cookbook as <strong>${esc(viewer.name)}</strong>. Create a separate token for each AI client.</p>
 <form id="tokenForm">
 <div class="row"><label>Token name<input name="name" placeholder="e.g. Laptop" required maxlength="64"></label>
 <label>Expires after<select name="days"><option value="7">7 days</option><option value="30">30 days</option><option value="90" selected>90 days</option><option value="365">1 year</option></select></label></div>
 <button class="primary" disabled>Create token</button></form>
 <h3>Active tokens</h3><div id="tokenList">Loading…</div>${instructions()}`);
  const form = $("#tokenForm"),
    list = $("#tokenList"),
    submit = form.querySelector("button");
  const items = await api("tokens");
  if (!dialog.open || !form.isConnected) return;
  list.innerHTML =
    items
      .map(
        (item) =>
          `<div class="item"><span>${esc(item.name)}<br><small>Expires ${expiry(item.expires)}</small></span>${btn("revoke", "Revoke", item.id, "danger")}</div>`,
      )
      .join("") || '<p class="meta">No active tokens.</p>';
  if (items.length >= 20) {
    list.insertAdjacentHTML(
      "afterbegin",
      "<p>Revoke a token to create another.</p>",
    );
    return;
  }
  submit.disabled = false;
  form.onsubmit = async (event) => {
    event.preventDefault();
    const name = form.elements.name.value.trim();
    if (!name) return message("Enter a token name.");
    submit.disabled = true;
    try {
      const data = await api("tokens", {
        name,
        days: Number(form.elements.days.value),
      });
      if (!dialog.open || !form.isConnected) return;
      modal(`<h2>Token created</h2><p><strong>${esc(name)}</strong> · Expires ${expiry(data.expires)}</p>
   <label>Personal token<input id="personalToken" readonly autocomplete="off" spellcheck="false"></label>
   <p class="danger">Copy it now. You won’t see it again. Never paste it into chat.</p>
   <div class="row">${btn("copy", "Copy token", "personalToken", "primary")}${btn("tokens", "Done")}</div>${instructions()}`);
      $("#personalToken").value = data.token;
    } finally {
      submit.disabled = false;
    }
  };
}

$("#profile").onclick = () =>
  modal(
    `<h2>Your account</h2><p>Signed in as <strong>${esc(viewer.name)}</strong> through Keycloak.</p><div class="row"><button type="button" class="primary" data-social="stats">My cooking stats</button>${btn("tokens", "Personal MCP tokens")}${btn("feedback", "Send feedback")}${btn("logout", "Sign out of Saffron")}</div>`,
  );
async function start() {
  viewer = await api("me");
  $("#profile").textContent = Array.from(viewer.name)[0].toUpperCase();
  $("#profile").title = viewer.name;
  $("#profile").disabled = false;
  await reload();
  const log = new URLSearchParams(location.search).get("log");
  if (log) {
    tab = "social";
    render();
    return Social.openLog(log);
  }
  const photo = new URLSearchParams(location.search).get("photo");
  if (photo) {
    const recipe = find(photo);
    if (recipe?.kind !== "recipe") {
      history.replaceState(null, "", "/");
      return message("This recipe is no longer available.");
    }
    edit(recipe);
    const input = panel.querySelector('input[name="photo"]');
    input.scrollIntoView({ block: "center" });
    return input.focus();
  }
  const shared = new URLSearchParams(location.search).get("recipe");
  if (shared || location.pathname.startsWith("/share/")) {
    let recipe;
    if (location.pathname.startsWith("/share/")) {
      const path = location.pathname.replace(/\/$/, "");
      recipe = rows.find(
        (r) =>
          r.kind === "recipe" &&
          path === "/share/" + encodeURIComponent(r.shareSlug),
      );
    } else recipe = find(shared);
    if (recipe?.kind === "recipe") show(recipe);
    else {
      history.replaceState(null, "", "/");
      message("This recipe is no longer available.");
    }
  }
}
window.addEventListener("pageshow", (event) => {
  if (event.persisted) location.reload();
});
start();
