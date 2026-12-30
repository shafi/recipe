// Step-by-step cooking with timers, notes and photos, then a prefilled log.
// The cook lives on the server so a member's devices share it. Each device applies a
// change at once, queues it in localStorage, sends queued changes in batches and polls
// for changes made elsewhere. The server applies batches in order, so none are lost.
const CookMode = (() => {
  let state = null,
    base = null,
    pending = [],
    inflight = null,
    seen = "",
    ticker = null,
    polling = null,
    lock = null,
    audio = null;
  const view = document.createElement("dialog");
  view.id = "cookMode";
  view.setAttribute("aria-label", "Cook mode");
  document.body.append(view);
  const banner = document.createElement("button");
  banner.id = "cookBanner";
  banner.hidden = true;
  document.body.append(banner);
  const recipe = () => state && find(state.recipeId);

  // Local copy: the last server state plus changes not yet confirmed.
  const key = () => "saffron-cook-sync:" + (viewer?.subject || "");
  const copy = (x) => (x ? JSON.parse(JSON.stringify(x)) : null);
  function persist() {
    try {
      localStorage.setItem(key(), JSON.stringify({ base, pending }));
      return true;
    } catch {
      return false;
    }
  }
  function restore() {
    try {
      ({ base = null, pending = [] } = JSON.parse(localStorage.getItem(key())) || {});
    } catch {
      base = null;
      pending = [];
    }
  }

  // Mirrors apply() in app/cooks.py so the screen updates before the server answers.
  function reduce(s, op) {
    if (op.op === "start")
      return s && s.requestId === op.cook
        ? s
        : {
            recipeId: op.recipeId,
            requestId: op.cook,
            started: op.started,
            finished: null,
            servings: op.servings,
            scale: op.scale,
            anchor: op.anchor,
            system: op.system,
            smart: op.smart,
            step: -1,
            checked: [],
            notes: [],
            photos: [],
            timers: [],
            reviewNotes: null,
          };
    if (!s || op.cook !== s.requestId) return s;
    const without = (list) => list.filter((x) => x.id !== op.id);
    switch (op.op) {
      case "discard":
        return null;
      case "step":
        s.step = op.value;
        break;
      case "check":
        s.checked = op.on
          ? [...new Set([...s.checked, op.index])].sort((a, b) => a - b)
          : s.checked.filter((n) => n !== op.index);
        break;
      case "note":
        if (!s.notes.some((n) => n.id === op.id))
          s.notes.push({ id: op.id, step: op.step, text: op.text.trim() });
        break;
      case "dropNote":
        s.notes = without(s.notes);
        break;
      case "timer":
        if (!s.timers.some((t) => t.id === op.id))
          s.timers.push({ id: op.id, label: op.label, end: op.end, rang: false });
        break;
      case "clearTimer":
        s.timers = without(s.timers);
        break;
      case "rang":
        for (const t of s.timers) if (t.id === op.id) t.rang = true;
        break;
      case "photo":
        if (!s.photos.some((p) => p.id === op.id))
          s.photos.push({ id: op.id, data: op.data });
        break;
      case "dropPhoto":
        s.photos = without(s.photos);
        break;
      case "finish":
        s.finished = op.at;
        break;
      case "reviewNotes":
        s.reviewNotes = op.text;
        break;
    }
    return s;
  }
  const replay = () => pending.reduce(reduce, copy(base));

  function change(op) {
    op = { ...op, cook: op.cook ?? state?.requestId };
    pending.push(op);
    state = reduce(copy(state), op);
    if (!persist()) {
      pending.pop();
      state = replay();
      persist();
      message("This device is out of space for that change.");
    }
    refresh();
    flush();
  }
  // Keep changes through network and sign-in problems. Drop ones the server rejects.
  const retryable = (e) =>
    e instanceof TypeError || /sign in|busy|try again|unavailable/i.test(e.message);
  async function flush() {
    if (inflight || !pending.length) return;
    inflight = pending;
    pending = [];
    let retry = false;
    try {
      base = (await api("social", { action: "update_cook", args: { ops: inflight } })).cook;
    } catch (e) {
      retry = retryable(e);
      if (retry) pending = inflight.concat(pending);
      else message(e.message);
    } finally {
      inflight = null;
      state = replay();
      persist();
      refresh();
    }
    if (pending.length && !retry) flush();
  }
  async function poll() {
    if (document.visibilityState !== "visible") return;
    if (inflight || pending.length) return flush();
    try {
      const { cook } = await api("social", { action: "get_cook", args: {} });
      if (inflight || pending.length) return;
      base = cook;
      state = replay();
      persist();
      refresh();
    } catch {}
  }
  // Check every 4 seconds during a cook, otherwise every 15 to spot one started elsewhere.
  let cadence = 0;
  function schedule() {
    clearTimeout(polling);
    cadence = state ? 4000 : 15000;
    polling = setTimeout(loop, cadence);
  }
  async function loop() {
    await poll();
    schedule();
  }

  // Bring the screen in line with the latest state, whichever device changed it.
  function refresh() {
    const now = JSON.stringify(state);
    const changed = now !== seen;
    seen = now;
    if (polling && cadence !== (state ? 4000 : 15000)) schedule();
    if (!state || !recipe()) {
      clearInterval(ticker);
      ticker = null;
      if (view.open) {
        close();
        message(state ? "This recipe is no longer available." : "Cooking ended on another device.");
      }
      if (document.getElementById("cookReview")) dialog.close();
    } else {
      ticker ??= setInterval(tick, 1000);
      if (state.finished && view.open) {
        close();
        review();
      } else if (!state.finished && document.getElementById("cookReview")) {
        dialog.close();
        open();
      } else if (view.open && changed) render();
    }
    updateBanner();
  }

  function plan(r) {
    const parts = Cooking.sections(r);
    const adapted = Cooking.adapt(
      parts.flatMap((p) => p.ingredients),
      state.scale,
      state.system,
      state.smart,
      state.anchor,
    );
    const steps = [];
    let offset = 0;
    for (const part of parts) {
      const items = adapted.slice(offset, offset + part.ingredients.length);
      const scope = items.length ? items : adapted;
      for (const text of part.steps)
        steps.push({
          section: part.name,
          text: Cooking.direction(text, scope, state.system, adapted),
          uses: Cooking.uses(text, scope, adapted, items.length ? offset : 0),
          timers: Cooking.timers(text),
        });
      offset += part.ingredients.length;
    }
    const first = adapted.length ? -1 : 0;
    const last = Math.max(steps.length - 1, 0);
    const step = Math.min(Math.max(state.step, first), last);
    return { parts, adapted, steps, first, last, step };
  }

  const two = (n) => String(n).padStart(2, "0");
  function hms(ms) {
    const s = Math.max(0, Math.floor(ms / 1000));
    const h = Math.floor(s / 3600);
    return (h ? h + ":" + two(Math.floor(s / 60) % 60) : Math.floor(s / 60)) + ":" + two(s % 60);
  }
  const at = (ms) =>
    new Date(ms).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  const localDate = (ms) => {
    const d = new Date(ms);
    return [d.getFullYear(), two(d.getMonth() + 1), two(d.getDate())].join("-");
  };
  const stepName = (i) => (i < 0 ? "Prep" : "Step " + (i + 1));
  // Photos not yet uploaded show from this device; uploaded ones come from the server.
  const picture = (p) => p.data || "/cook-photo/" + p.key;

  function chime() {
    navigator.vibrate?.([300, 150, 300]);
    try {
      audio ??= new AudioContext();
      for (const delay of [0, 0.35, 0.7]) {
        const o = audio.createOscillator(),
          g = audio.createGain();
        o.frequency.value = 880;
        g.gain.setValueAtTime(0.2, audio.currentTime + delay);
        g.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + delay + 0.3);
        o.connect(g).connect(audio.destination);
        o.start(audio.currentTime + delay);
        o.stop(audio.currentTime + delay + 0.3);
      }
    } catch {}
  }
  function tick() {
    if (!state) return;
    const now = Date.now();
    const elapsed = view.querySelector("#cookElapsed");
    if (elapsed) elapsed.textContent = hms((state.finished || now) - state.started);
    const rang = [];
    for (const t of state.timers) {
      const left = t.end - now;
      if (left <= 0 && !t.rang) rang.push(t);
      const chip = view.querySelector(`[data-timer="${t.id}"] span`);
      if (chip) chip.textContent = left > 0 ? hms(left) : "Done!";
      view.querySelector(`[data-timer="${t.id}"]`)?.classList.toggle("rung", left <= 0);
    }
    if (rang.length) {
      chime();
      for (const t of rang) {
        notify(t);
        change({ op: "rang", id: t.id });
      }
    }
    updateBanner();
  }
  async function awake() {
    try {
      lock = await navigator.wakeLock?.request("screen");
    } catch {}
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState !== "visible") return;
    if (view.open) awake();
    poll();
  });

  function ingredientList(parts, adapted) {
    let i = 0;
    return parts
      .map((part) => {
        const rows = part.ingredients
          .map(() => {
            const n = i++,
              v = adapted[n];
            return `<label class="item"><input type="checkbox" data-cook="check" value="${n}" ${state.checked.includes(n) ? "checked" : ""}><span>${esc(v.line)}</span></label>`;
          })
          .join("");
        return rows && (part.name ? `<h4>${esc(part.name)}</h4>` : "") + rows;
      })
      .join("");
  }

  function render() {
    const r = recipe();
    if (!r) return;
    const { parts, adapted, steps, first, last, step } = plan(r);
    const s = steps[step];
    // Changes from another device re-render, so keep whatever is being typed here.
    const typing = [...view.querySelectorAll("input[name]:not([type=checkbox])")].map((i) => [i.name, i.value]);
    const focused = view.contains(document.activeElement) && document.activeElement.name;
    const scrolled = view.scrollTop;
    const body =
      step < 0
        ? `<p class="cookSection">Get ready</p><h2>Gather your ingredients</h2><p class="meta">Tick things off as you set them out. Serves ${Cooking.format(state.servings)}.</p><div class="cookPrep">${ingredientList(parts, adapted)}</div>`
        : s
          ? `${s.section ? `<p class="cookSection">${esc(s.section)}</p>` : ""}<p class="cookStep">${esc(s.text)}</p>
${s.uses.length ? `<div class="cookUses"><strong>You'll need</strong><ul>${s.uses.map((n) => `<li>${esc(adapted[n].line)}</li>`).join("")}</ul></div>` : ""}
${s.timers.map((t) => `<button type="button" data-cook="suggested" data-seconds="${t.seconds}" data-label="${esc(t.label)}">⏱ Start ${esc(t.label)} timer</button>`).join(" ")}`
          : `<p class="cookStep">This recipe has no directions. Cook it your way, then tap LET'S EAT!</p>`;
    const progress = steps.length ? ((step + 1) / steps.length) * 100 : 100;
    view.innerHTML = `<header class="between"><div><small>${esc(r.title)}</small><div class="cookClock">⏱ <span id="cookElapsed"></span></div></div>
<div class="row"><button type="button" data-cook="minimize">Minimize</button><button type="button" data-cook="cancel">Stop</button></div></header>
<div class="cookProgress" role="progressbar" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${Math.max(step + 1, 0)}" aria-label="${step < 0 ? "Prep" : `Step ${step + 1} of ${steps.length}`}"><span style="width:${step < 0 ? 0 : progress}%"></span></div>
<p class="meta">${step < 0 ? "Prep" : steps.length ? `Step ${step + 1} of ${steps.length}` : "Cooking"}</p>
<section class="cookBody" aria-live="polite">${body}</section>
<div class="cookTimers">${state.timers.map((t) => `<button type="button" class="chip" data-timer="${t.id}" data-cook="clearTimer" title="Remove timer">${esc(t.label)} · <span></span> ×</button>`).join("")}
<form id="cookTimerForm" class="row"><input type="number" name="minutes" min="0.5" max="1440" step="0.5" placeholder="Minutes" aria-label="Timer minutes" required><button>Add timer</button></form></div>
<form id="cookNoteForm" class="row"><input name="note" maxlength="300" placeholder="Quick note" aria-label="Quick note for ${stepName(step).toLowerCase()}" required><button>Add note</button>
<label class="btn" title="Add a photo">📷 Photo<input type="file" accept="image/*" capture="environment" id="cookPhoto" hidden></label></form>
<details class="cookAll"${step < 0 ? " hidden" : ""}><summary>All ingredients (${adapted.length})</summary>${ingredientList(parts, adapted)}</details>
<details class="cookAll"${state.notes.length ? " open" : ""}><summary>Notes (${state.notes.length}) and photos (${state.photos.length})</summary>
<ul class="cookNotes">${state.notes.map((n) => `<li><small>${stepName(n.step)}</small> ${esc(n.text)} <button type="button" data-cook="dropNote" value="${esc(n.id)}" aria-label="Remove note">×</button></li>`).join("")}</ul>
<div class="row">${state.photos.map((p, i) => `<span class="cookThumb"><img src="${esc(picture(p))}" alt="Cooking photo ${i + 1}" width="64"><button type="button" data-cook="dropPhoto" value="${esc(p.id)}" aria-label="Remove photo ${i + 1}">×</button></span>`).join("")}</div></details>
<footer class="between"><button type="button" data-cook="back" ${step <= first ? "disabled" : ""}>← Back</button>
${step >= last ? `<button type="button" class="primary eat" data-cook="eat">LET'S EAT!</button>` : `<button type="button" class="primary" data-cook="next">Next →</button>`}</footer>`;
    for (const [name, value] of typing) {
      const input = view.querySelector(`input[name="${name}"]`);
      if (input) input.value = value;
    }
    if (focused) view.querySelector(`[name="${focused}"]`)?.focus();
    view.scrollTop = scrolled;
    view.querySelector("#cookNoteForm").onsubmit = (e) => {
      e.preventDefault();
      const text = e.target.note.value.trim();
      if (!text) return;
      e.target.note.value = "";
      change({ op: "note", id: crypto.randomUUID(), step, text });
      view.querySelector("#cookNoteForm input")?.focus();
    };
    view.querySelector("#cookTimerForm").onsubmit = (e) => {
      e.preventDefault();
      const minutes = Number(e.target.minutes.value);
      e.target.minutes.value = "";
      if (minutes > 0) addTimer(Math.round(minutes * 60), stepName(step));
    };
    view.querySelector("#cookPhoto").onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      if (state.photos.length >= 6) return message("Logs keep up to six pictures.");
      change({ op: "photo", id: crypto.randomUUID(), data: await resizePhoto(file) });
    };
    if (!view.open) view.showModal();
    tick();
  }

  // Notifications go through the service worker, which Android Chrome requires.
  const worker = navigator.serviceWorker
    ?.register("/sw.js")
    .then(() => navigator.serviceWorker.ready)
    .catch(() => null);
  navigator.serviceWorker?.addEventListener("message", (e) => {
    if (e.data?.cook === "open" && state) state.finished ? review() : open();
  });
  async function notify(t) {
    // Only when you might not see the screen: tab hidden or Cook mode minimized.
    if (document.visibilityState === "visible" && view.open) return;
    if (window.Notification?.permission !== "granted") return;
    const title = "⏰ Timer done";
    const options = {
      body: `${recipe()?.title || "Cook mode"} · ${t.label}`,
      tag: t.id,
      requireInteraction: true,
      vibrate: [300, 150, 300],
    };
    try {
      const registration = await worker;
      if (registration) return await registration.showNotification(title, options);
      new Notification(title, options);
    } catch {}
  }
  function askToNotify() {
    if (window.Notification?.permission === "default")
      Notification.requestPermission().catch(() => {});
  }
  function addTimer(seconds, label) {
    askToNotify();
    try {
      audio ??= new AudioContext();
    } catch {}
    change({ op: "timer", id: crypto.randomUUID(), label, end: Date.now() + seconds * 1000 });
  }

  view.addEventListener("click", (e) => {
    const el = e.target.closest("[data-cook]");
    if (!el || !state || !recipe()) return;
    const { step } = plan(recipe());
    switch (el.dataset.cook) {
      case "next":
        return change({ op: "step", value: step + 1 });
      case "back":
        return change({ op: "step", value: step - 1 });
      case "check":
        return change({ op: "check", index: Number(el.value), on: el.checked });
      case "suggested":
        return addTimer(Number(el.dataset.seconds), stepName(step) + " · " + el.dataset.label);
      case "clearTimer":
        return change({ op: "clearTimer", id: el.dataset.timer });
      case "dropNote":
        return change({ op: "dropNote", id: el.value });
      case "dropPhoto":
        return change({ op: "dropPhoto", id: el.value });
      case "minimize":
        return minimize();
      case "cancel":
        if (confirm("Stop cooking and discard this cook's notes, photos and times on all your devices?"))
          change({ op: "discard" });
        return;
      case "eat":
        return change({ op: "finish", at: Date.now() });
    }
  });
  view.addEventListener("keydown", (e) => {
    if (e.target.closest("input, textarea, select")) return;
    const target =
      e.key === "ArrowRight"
        ? view.querySelector("[data-cook=next]")
        : e.key === "ArrowLeft"
          ? view.querySelector("[data-cook=back]:not(:disabled)")
          : null;
    if (target) {
      e.preventDefault();
      target.click();
    }
  });
  view.addEventListener("cancel", (e) => {
    // Cancelling the photo picker fires a bubbling cancel event from the file input.
    if (e.target !== view) return;
    // Escape minimizes instead of closing, so nothing is lost.
    e.preventDefault();
    minimize();
  });

  function close() {
    view.close();
    lock?.release();
    lock = null;
  }
  // Back to the recipe being cooked, which offers Resume cooking.
  function minimize() {
    close();
    updateBanner();
    if (recipe()) show(recipe());
  }
  function updateBanner() {
    const r = recipe();
    banner.hidden = !r || view.open;
    if (banner.hidden) return;
    const ringing = state.timers.some((t) => t.rang && Date.now() - t.end < 600000);
    banner.classList.toggle("ringing", ringing);
    banner.textContent = state.finished
      ? `Finish logging ${r.title} →`
      : `${ringing ? "⏰ Timer done · " : ""}Cooking ${r.title} · ${hms(Date.now() - state.started)} · Resume →`;
  }
  banner.onclick = () => (state?.finished ? review() : open());

  function open() {
    if (!recipe()) return;
    try {
      audio ??= new AudioContext();
    } catch {}
    awake();
    render();
  }

  // Start from the recipe page, keeping its servings, units and scaling.
  function start(r) {
    if (state && state.recipeId !== r.id) {
      const other = recipe();
      if (other && !confirm(`Stop cooking ${other.title} and start ${r.title}? Its notes and photos will be discarded on all your devices.`))
        return;
    }
    dialog.close();
    if (state && state.recipeId === r.id) {
      if (state.finished) change({ op: "finish", at: null });
    } else
      change({
        op: "start",
        cook: crypto.randomUUID(),
        recipeId: r.id,
        started: Date.now(),
        servings,
        scale,
        anchor,
        system: $("#units")?.value || "original",
        smart: ($("#scaling")?.value || "smart") === "smart",
      });
    open();
  }

  function review() {
    const r = recipe();
    if (!r) return;
    const minutes = Math.min(1440, Math.max(1, Math.round((state.finished - state.started) / 60000)));
    const notes =
      state.reviewNotes ?? state.notes.map((n) => `${stepName(n.step)}: ${n.text}`).join("\n");
    modal(`<small>${esc(r.title)}</small><h2 class="eat">LET'S EAT!</h2>
<p>You cooked for <strong>${Cooking.clock(minutes * 60)}</strong>, ${at(state.started)} to ${at(state.finished)}.</p>
<form id="cookReview">
<label>Minutes spent cooking<input type="number" name="minutes" min="0" max="1440" value="${minutes}" required></label>
<label>Cook notes · tidy them up before saving<textarea name="notes" maxlength="2000" rows="6">${esc(notes)}</textarea></label>
${state.photos.length ? `<p>Photos to attach</p><div class="row">${state.photos.map((p, i) => `<label class="cookThumb"><img src="${esc(picture(p))}" alt="Cooking photo ${i + 1}" width="74"><input type="checkbox" name="keep" value="${i}" checked> Keep</label>`).join("")}</div>` : ""}
<div class="between"><button type="button" id="backToCooking">Back to cooking</button><button class="primary">Rate and log</button></div></form>`);
    const form = $("#cookReview");
    let typed;
    const remember = () => {
      clearTimeout(typed);
      if (state && form.notes.value !== (state.reviewNotes ?? notes))
        change({ op: "reviewNotes", text: form.notes.value });
    };
    form.notes.oninput = () => {
      clearTimeout(typed);
      typed = setTimeout(remember, 800);
    };
    $("#backToCooking").onclick = () => {
      remember();
      change({ op: "finish", at: null });
    };
    form.onsubmit = async (e) => {
      e.preventDefault();
      remember();
      const keep = new Set([...form.querySelectorAll("[name=keep]:checked")].map((b) => +b.value));
      const photos = await Promise.all(state.photos.filter((_, i) => keep.has(i)).map(dataUrl));
      Social.startLog(r, {
        recipeId: r.id,
        requestId: state.requestId,
        cookMinutes: Math.min(1440, Math.max(0, Math.round(+form.minutes.value || 0))),
        cookedOn: localDate(state.started),
        mealType: Cooking.meal(new Date(state.started)),
        notes: form.notes.value.trim(),
        photos,
      });
    };
  }
  async function dataUrl(p) {
    if (p.data) return p.data;
    const blob = await (await fetch(picture(p))).blob();
    return new Promise((done) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.readAsDataURL(blob);
    });
  }

  // Called when a log saves, so a finished cook doesn't linger on any device.
  function logged(requestId) {
    if (state && state.requestId === requestId) change({ op: "discard" });
  }

  // Show this device's copy at once, then catch up with the server.
  async function resume() {
    restore();
    state = replay();
    refresh();
    await poll();
    // Opened from a timer notification with no Saffron tab left.
    if (state && new URLSearchParams(location.search).has("cook")) {
      history.replaceState(null, "", "/");
      state.finished ? review() : open();
    }
    schedule();
  }
  const active = (id) => Boolean(state && state.recipeId === id);
  return { start, resume, logged, active };
})();
