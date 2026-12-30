// Step-by-step cooking with timers, notes and photos, then a prefilled log.
// The cook is kept in localStorage so a reload or locked phone doesn't lose it.
const CookMode = (() => {
  let state = null,
    ticker = null,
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

  const key = () => "saffron-cook:" + (viewer?.subject || "");
  function load() {
    try {
      return JSON.parse(localStorage.getItem(key()));
    } catch {
      return null;
    }
  }
  function store() {
    try {
      if (state) localStorage.setItem(key(), JSON.stringify(state));
      else localStorage.removeItem(key());
      return true;
    } catch {
      return false;
    }
  }
  const recipe = () => state && find(state.recipeId);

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
    return { parts, adapted, steps };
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
      if (left <= 0 && !t.rang) {
        t.rang = true;
        rang.push(t);
      }
      const chip = view.querySelector(`[data-timer="${t.id}"] span`);
      if (chip) chip.textContent = left > 0 ? hms(left) : "Done!";
      view.querySelector(`[data-timer="${t.id}"]`)?.classList.toggle("rung", left <= 0);
    }
    if (rang.length) {
      store();
      chime();
      for (const t of rang) notify(t);
    }
    updateBanner();
  }
  async function awake() {
    try {
      lock = await navigator.wakeLock?.request("screen");
    } catch {}
  }
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && view.open) awake();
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
    if (!r) {
      state = null;
      store();
      view.close();
      return message("This recipe is no longer available.");
    }
    const { parts, adapted, steps } = plan(r);
    const first = adapted.length ? -1 : 0;
    const last = Math.max(steps.length - 1, 0);
    state.step = Math.min(Math.max(state.step, first), last);
    const s = steps[state.step];
    const body =
      state.step < 0
        ? `<p class="cookSection">Get ready</p><h2>Gather your ingredients</h2><p class="meta">Tick things off as you set them out. Serves ${Cooking.format(state.servings)}.</p><div class="cookPrep">${ingredientList(parts, adapted)}</div>`
        : s
          ? `${s.section ? `<p class="cookSection">${esc(s.section)}</p>` : ""}<p class="cookStep">${esc(s.text)}</p>
${s.uses.length ? `<div class="cookUses"><strong>You'll need</strong><ul>${s.uses.map((n) => `<li>${esc(adapted[n].line)}</li>`).join("")}</ul></div>` : ""}
${s.timers.map((t) => `<button type="button" data-cook="suggested" data-seconds="${t.seconds}" data-label="${esc(t.label)}">⏱ Start ${esc(t.label)} timer</button>`).join(" ")}`
          : `<p class="cookStep">This recipe has no directions. Cook it your way, then tap LET'S EAT!</p>`;
    const progress = steps.length ? ((state.step + 1) / steps.length) * 100 : 100;
    view.innerHTML = `<header class="between"><div><small>${esc(r.title)}</small><div class="cookClock">⏱ <span id="cookElapsed"></span></div></div>
<div class="row"><button type="button" data-cook="minimize">Minimize</button><button type="button" data-cook="cancel">Stop</button></div></header>
<div class="cookProgress" role="progressbar" aria-valuemin="0" aria-valuemax="${steps.length}" aria-valuenow="${Math.max(state.step + 1, 0)}" aria-label="${state.step < 0 ? "Prep" : `Step ${state.step + 1} of ${steps.length}`}"><span style="width:${state.step < 0 ? 0 : progress}%"></span></div>
<p class="meta">${state.step < 0 ? "Prep" : steps.length ? `Step ${state.step + 1} of ${steps.length}` : "Cooking"}</p>
<section class="cookBody" aria-live="polite">${body}</section>
<div class="cookTimers">${state.timers.map((t) => `<button type="button" class="chip" data-timer="${t.id}" data-cook="clearTimer" title="Remove timer">${esc(t.label)} · <span></span> ×</button>`).join("")}
<form id="cookTimerForm" class="row"><input type="number" name="minutes" min="0.5" max="1440" step="0.5" placeholder="Minutes" aria-label="Timer minutes" required><button>Add timer</button></form></div>
<form id="cookNoteForm" class="row"><input name="note" maxlength="300" placeholder="Quick note" aria-label="Quick note for ${stepName(state.step).toLowerCase()}" required><button>Add note</button>
<label class="btn" title="Add a photo">📷 Photo<input type="file" accept="image/*" capture="environment" id="cookPhoto" hidden></label></form>
<details class="cookAll"${state.step < 0 ? " hidden" : ""}><summary>All ingredients (${adapted.length})</summary>${ingredientList(parts, adapted)}</details>
<details class="cookAll"${state.notes.length ? " open" : ""}><summary>Notes (${state.notes.length}) and photos (${state.photos.length})</summary>
<ul class="cookNotes">${state.notes.map((n, i) => `<li><small>${stepName(n.step)}</small> ${esc(n.text)} <button type="button" data-cook="dropNote" value="${i}" aria-label="Remove note">×</button></li>`).join("")}</ul>
<div class="row">${state.photos.map((p, i) => `<span class="cookThumb"><img src="${p}" alt="Cooking photo ${i + 1}" width="64"><button type="button" data-cook="dropPhoto" value="${i}" aria-label="Remove photo ${i + 1}">×</button></span>`).join("")}</div></details>
<footer class="between"><button type="button" data-cook="back" ${state.step <= first ? "disabled" : ""}>← Back</button>
${state.step >= last ? `<button type="button" class="primary eat" data-cook="eat">LET'S EAT!</button>` : `<button type="button" class="primary" data-cook="next">Next →</button>`}</footer>`;
    view.querySelector("#cookNoteForm").onsubmit = (e) => {
      e.preventDefault();
      const text = e.target.note.value.trim();
      if (!text) return;
      state.notes.push({ step: state.step, text });
      store();
      render();
      view.querySelector("#cookNoteForm input").focus();
    };
    view.querySelector("#cookTimerForm").onsubmit = (e) => {
      e.preventDefault();
      const minutes = Number(e.target.minutes.value);
      if (minutes > 0) addTimer(Math.round(minutes * 60), stepName(state.step));
    };
    view.querySelector("#cookPhoto").onchange = async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      if (state.photos.length >= 6) return message("Logs keep up to six pictures.");
      state.photos.push(await resizePhoto(file));
      if (!store()) {
        state.photos.pop();
        message("This device is out of space for more cooking photos.");
      }
      render();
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
    state.timers.push({
      id: crypto.randomUUID(),
      label,
      end: Date.now() + seconds * 1000,
    });
    store();
    render();
  }

  view.addEventListener("click", (e) => {
    const el = e.target.closest("[data-cook]");
    if (!el || !state) return;
    switch (el.dataset.cook) {
      case "next":
        state.step++;
        break;
      case "back":
        state.step--;
        break;
      case "check": {
        const n = Number(el.value);
        state.checked = el.checked
          ? [...new Set([...state.checked, n])]
          : state.checked.filter((x) => x !== n);
        store();
        for (const box of view.querySelectorAll(`[data-cook=check][value="${n}"]`))
          box.checked = el.checked;
        return;
      }
      case "suggested":
        return addTimer(
          Number(el.dataset.seconds),
          stepName(state.step) + " · " + el.dataset.label,
        );
      case "clearTimer":
        state.timers = state.timers.filter((t) => t.id !== el.dataset.timer);
        break;
      case "dropNote":
        state.notes.splice(Number(el.value), 1);
        break;
      case "dropPhoto":
        state.photos.splice(Number(el.value), 1);
        break;
      case "minimize":
        return minimize();
      case "cancel":
        if (!confirm("Stop cooking and discard this cook's notes, photos and times?")) return;
        return discard();
      case "eat":
        state.finished = Date.now();
        store();
        view.close();
        return review();
      default:
        return;
    }
    store();
    render();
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

  // Back to the recipe being cooked, which offers Resume cooking.
  function minimize() {
    view.close();
    lock?.release();
    lock = null;
    updateBanner();
    if (recipe()) show(recipe());
  }
  function discard() {
    state = null;
    store();
    clearInterval(ticker);
    ticker = null;
    view.close();
    lock?.release();
    lock = null;
    updateBanner();
  }
  function updateBanner() {
    const r = recipe();
    banner.hidden = !r || view.open;
    if (banner.hidden) return;
    const ringing = state.timers.some((t) => t.rang);
    banner.classList.toggle("ringing", ringing);
    banner.textContent = state.finished
      ? `Finish logging ${r.title} →`
      : `${ringing ? "⏰ Timer done · " : ""}Cooking ${r.title} · ${hms(Date.now() - state.started)} · Resume →`;
  }
  banner.onclick = () => (state?.finished ? review() : open());

  function open() {
    if (!recipe()) return discard();
    try {
      audio ??= new AudioContext();
    } catch {}
    awake();
    ticker ??= setInterval(tick, 1000);
    render();
  }

  // Start from the recipe page, keeping its servings, units and scaling.
  function start(r) {
    if (state && state.recipeId !== r.id) {
      const other = recipe();
      if (other && !confirm(`Stop cooking ${other.title} and start ${r.title}? Its notes and photos will be discarded.`))
        return;
    }
    if (!state || state.recipeId !== r.id)
      state = {
        recipeId: r.id,
        requestId: crypto.randomUUID(),
        started: Date.now(),
        servings,
        scale,
        anchor,
        system: $("#units")?.value || "original",
        smart: ($("#scaling")?.value || "smart") === "smart",
        step: -1,
        checked: [],
        notes: [],
        photos: [],
        timers: [],
      };
    state.finished = null;
    store();
    dialog.close();
    open();
  }

  function review() {
    const r = recipe();
    if (!r) return discard();
    const minutes = Math.min(
      1440,
      Math.max(1, Math.round((state.finished - state.started) / 60000)),
    );
    const notes =
      state.reviewNotes ??
      state.notes.map((n) => `${stepName(n.step)}: ${n.text}`).join("\n");
    modal(`<small>${esc(r.title)}</small><h2 class="eat">LET'S EAT!</h2>
<p>You cooked for <strong>${Cooking.clock(minutes * 60)}</strong>, ${at(state.started)} to ${at(state.finished)}.</p>
<form id="cookReview">
<label>Minutes spent cooking<input type="number" name="minutes" min="0" max="1440" value="${minutes}" required></label>
<label>Cook notes · tidy them up before saving<textarea name="notes" maxlength="2000" rows="6">${esc(notes)}</textarea></label>
${state.photos.length ? `<p>Photos to attach</p><div class="row">${state.photos.map((p, i) => `<label class="cookThumb"><img src="${p}" alt="Cooking photo ${i + 1}" width="74"><input type="checkbox" name="keep" value="${i}" checked> Keep</label>`).join("")}</div>` : ""}
<div class="between"><button type="button" id="backToCooking">Back to cooking</button><button class="primary">Rate and log</button></div></form>`);
    const form = $("#cookReview");
    const remember = () => {
      state.reviewNotes = form.notes.value;
      store();
    };
    form.notes.oninput = remember;
    $("#backToCooking").onclick = () => {
      remember();
      state.finished = null;
      store();
      dialog.close();
      open();
    };
    form.onsubmit = (e) => {
      e.preventDefault();
      remember();
      const keep = new Set([...form.querySelectorAll("[name=keep]:checked")].map((b) => +b.value));
      Social.startLog(r, {
        recipeId: r.id,
        requestId: state.requestId,
        cookMinutes: Math.min(1440, Math.max(0, Math.round(+form.minutes.value || 0))),
        cookedOn: localDate(state.started),
        mealType: Cooking.meal(new Date(state.started)),
        notes: form.notes.value.trim(),
        photos: state.photos.filter((_, i) => keep.has(i)),
      });
    };
  }

  // Called when a log saves, so a finished cook doesn't linger.
  function logged(requestId) {
    if (state && state.requestId === requestId) discard();
  }

  // Restore a cook left open in this browser.
  function resume() {
    state = load();
    if (state && !find(state.recipeId)) state = null;
    store();
    if (state && !state.finished) ticker ??= setInterval(tick, 1000);
    updateBanner();
    // Opened from a timer notification with no Saffron tab left.
    if (state && new URLSearchParams(location.search).has("cook")) {
      history.replaceState(null, "", "/");
      state.finished ? review() : open();
    }
  }
  const active = (id) => Boolean(state && state.recipeId === id);
  return { start, resume, logged, active };
})();
