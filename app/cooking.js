const Cooking = (() => {
  const units = {};
  function unit(name, dimension, factor, aliases) {
    for (const alias of [name, ...aliases.split("|")])
      units[alias] = { name, dimension, factor };
  }
  unit("g", "mass", 1, "gram|grams");
  unit("kg", "mass", 1000, "kilogram|kilograms");
  unit("oz", "mass", 28.349523125, "ounce|ounces");
  unit("lb", "mass", 453.59237, "lbs|pound|pounds");
  unit("ml", "volume", 1, "milliliter|milliliters|millilitre|millilitres");
  unit("l", "volume", 1000, "liter|liters|litre|litres");
  unit("cup", "volume", 236.5882365, "cups|c");
  unit("tbsp", "volume", 14.78676478125, "tablespoon|tablespoons|tbs");
  unit("tsp", "volume", 4.92892159375, "teaspoon|teaspoons");
  unit("fl oz", "volume", 29.5735295625, "fluid ounce|fluid ounces");
  unit("pt", "volume", 473.176473, "pint|pints");
  unit("qt", "volume", 946.352946, "quart|quarts");
  unit("gal", "volume", 3785.411784, "gallon|gallons");
  const fractions = {
    "¼": "1/4",
    "½": "1/2",
    "¾": "3/4",
    "⅓": "1/3",
    "⅔": "2/3",
    "⅛": "1/8",
    "⅜": "3/8",
    "⅝": "5/8",
    "⅞": "7/8",
  };
  const number =
    "(?:[0-9]+[ -])?[0-9]+/[0-9]+|[0-9]*[¼½¾⅓⅔⅛⅜⅝⅞]|[0-9]*[.]?[0-9]+";
  const unitNames = Object.keys(units)
    .sort((a, b) => b.length - a.length)
    .join("|");
  const pattern = new RegExp(
    "^(" + number + ")(?:\\s*(" + unitNames + ")\\.?(?=\\s|$))?(?=\\s|$)",
    "i",
  );
  function parse(s) {
    const m = s.trim().match(pattern);
    if (!m) return null;
    const name = s.trim().slice(m[0].length).trim();
    if (/^(?:to\s+\d|[-–—]|\d+\/)/i.test(name)) return null;
    const amount = m[1]
      .replace(/[¼½¾⅓⅔⅛⅜⅝⅞]/g, (c) => " " + fractions[c])
      .trim()
      .split(/[ -]/)
      .reduce((sum, v) => {
        const [a, b = 1] = v.split("/");
        return sum + a / b;
      }, 0);
    if (!Number.isFinite(amount) || amount <= 0) return null;
    return {
      name,
      amount,
      unit: units[m[2]?.toLowerCase()] || null,
      raw: m[0],
    };
  }
  function format(n) {
    return String(Number(n.toPrecision(4)));
  }
  function measure(p, ratio, system) {
    let amount = p.amount * ratio,
      u = p.unit;
    if (u && system !== "original") {
      const value = amount * u.factor;
      const target =
        u.dimension === "mass"
          ? system === "metric"
            ? value >= 1000
              ? "kg"
              : "g"
            : value >= units.lb.factor
              ? "lb"
              : "oz"
          : system === "metric"
            ? value >= 1000
              ? "l"
              : "ml"
            : value >= units.cup.factor
              ? "cup"
              : value >= units.tbsp.factor
                ? "tbsp"
                : "tsp";
      u = units[target];
      amount = value / u.factor;
    }
    const text =
      ratio === 1 && system === "original"
        ? p.raw
        : format(amount) +
          (u ? " " + u.name + (u.name === "cup" && amount > 1 ? "s" : "") : "");
    return { text, amount, unit: u };
  }
  function ratioFor(p, target) {
    const t = parse(target);
    if (!t || t.name || (t.unit && t.unit.dimension !== p.unit?.dimension))
      return null;
    const r =
      (t.amount * (t.unit?.factor || p.unit?.factor || 1)) /
      (p.amount * (p.unit?.factor || 1));
    return Number.isFinite(r) && r > 0 ? r : null;
  }
  function adapt(lines, ratio, system, smart, anchor = -1) {
    const baking =
      /\b(yeast|baking (powder|soda)|sourdough|bread flour)\b/i.test(
        lines.join(" "),
      );
    return lines.map((line, i) => {
      const p = parse(line);
      if (!p || !p.name) return { line };
      const spice =
        /^(?:(?:fresh|dried|chopped|ground|smoked|crushed|finely|of|sweet|hot) )*(?:cayenne(?: pepper)?|black pepper|white pepper|cinnamon|paprika|cumin|chili powder|red pepper flakes|oregano|thyme|basil|rosemary|nutmeg|turmeric|cardamom|garam masala|dill|sage|coriander)(?:,|$)/i.test(
          p.name,
        );
      const gentle = smart && !baking && spice && i !== anchor && ratio > 1;
      const factor = gentle ? ratio ** Math.log2(1.5) : ratio;
      const m = measure(p, factor, system);
      return { p, ...m, gentle, factor, line: m.text + " " + p.name };
    });
  }
  const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  // Words that describe size, prep or packaging rather than the ingredient itself.
  const filler = new Set(
    "small sm med medium large lg mini baby big size sized chopped finely roughly coarsely minced diced sliced crushed grated ground fresh freshly dried boiled squeezed peeled cubed shredded softened melted whole boneless skinless raw cooked frozen thawed can cans jar jars package packages pkg bunch bunches clove cloves sprig sprigs head heads stalk stalks piece pieces slice slices of about plus optional and".split(
      " ",
    ),
  );
  // Counted units worth keeping in the amount, as in "garlic (3 cloves)".
  const counted =
    /^(cans?|jars?|cloves?|bunch(?:es)?|packages?|pkgs?|sprigs?|heads?|stalks?|pieces?|slices?)\b/i;
  // Forms that are still the same ingredient, so "vanilla extract" also answers to "vanilla".
  // Powders, pastes, sauces, oils and stocks are different products and stay whole.
  const generic = new Set("extract flake flakes seed seeds".split(" "));
  const varieties = new Set(
    "green red yellow white black brown purple spring sweet hot bell baby wild".split(" "),
  );
  // Too vague to stand for one ingredient: "the sauce" isn't the soy sauce.
  const vague = new Set(
    "powder paste sauce oil stock juice broth water mix seasoning milk".split(" "),
  );
  // One spelling for plurals and doubled letters: chilli, chilies and chilis all become "chil".
  const stem = (w) =>
    w
      .toLowerCase()
      .replace(/[^a-z]/g, "")
      .replace(/(.)\1+/g, "$1")
      .replace(/(?:ies|s)$/, "")
      .replace(/e$/, "")
      .replace(/[yi]$/, "");
  const loose = (word) =>
    stem(word)
      .split("")
      .map((c) => escape(c) + "+")
      .join("") + "(?:i?es|e?s|[eyi]s?)?";
  // Lines like "10-12 mini carrots" don't parse or scale, but their names still match.
  function item(v) {
    if (v.p) return { name: v.p.name, text: v.text, unit: v.unit };
    const m = v.line.trim().match(/^(\d+(?:\.\d+)?\s*[-–]\s*\d+(?:\.\d+)?)\s+(.+)$/);
    return m && { name: m[2], text: m[1].replace(/\s+/g, ""), range: true };
  }
  function names(p) {
    const words = p.name
      .split(",")[0]
      .split(/\s+or\s+/i)[0]
      .replace(/\([^)]*\)/g, " ")
      .toLowerCase()
      .split(/[^a-z]+/)
      .filter((w) => w.length > 1 && !filler.has(w));
    if (!words.length) return [];
    const keys = [words];
    const last = words[words.length - 1];
    if (words.length > 1 && generic.has(last)) keys.push(words.slice(0, -1));
    else if (words.length > 1 && !vague.has(last)) keys.push([last]);
    return keys;
  }
  function matcher(items) {
    // Match only unambiguous ingredient names. Explicit references use one-based line numbers.
    const found = new Map();
    items.forEach((v, i) => {
      const p = item(v);
      if (!p) return;
      for (const words of names(p)) {
        const id = stem(words.join(""));
        if (id.length < 2) continue;
        const prior = found.get(id);
        if (prior && prior.index !== i) prior.index = -1;
        else if (!prior) found.set(id, { index: i, words });
      }
    });
    const keys = [...found.values()]
      .filter((k) => k.index >= 0)
      .map((k) => k.words.map(loose).join("[\\s-]*"))
      .sort((a, b) => b.length - a.length);
    const expr = new RegExp(
      "\\{\\{(\\d+)\\}\\}" +
        (keys.length
          ? "|(?<!\\w)(?:(" +
            number +
            ")\\s*(" +
            unitNames +
            ")?\\.?\\s+(?:of )?)?(" +
            keys.join("|") +
            ")(?![a-z])"
          : ""),
      "gi",
    );
    const lookup = (name) => {
      const k = found.get(stem(name));
      return k && k.index >= 0 ? k.index : undefined;
    };
    return { lookup, expr };
  }
  function direction(step, items, system, allItems = items) {
    const { lookup, expr } = matcher(items);
    return step.replace(expr, (all, id, n, u, name, offset) => {
      if (id) return allItems[Number(id) - 1]?.line || all;
      const v = items[lookup(name)];
      if (!v) return all;
      const p = item(v);
      if (n) {
        if (p.range) return all;
        const part = parse(n + (u ? " " + u : ""));
        if (!part || part.unit?.dimension !== v.p.unit?.dimension) return all;
        return measure(part, v.factor, system).text + " " + name;
      }
      // "green onions" isn't the recipe's plain onion.
      const previous = step.slice(0, offset).match(/([a-z]+)\s+$/i)?.[1].toLowerCase();
      if (varieties.has(previous) && !p.name.toLowerCase().includes(previous))
        return all;
      // Look past descriptions, so "6 small diced tomatoes" counts as already measured.
      const before = step
        .slice(0, offset)
        .replace(/(?:\b[a-z]+\s+)+$/i, (words) =>
          words
            .trim()
            .split(/\s+/)
            .every((w) => filler.has(w.toLowerCase()) && w.toLowerCase() !== "of")
            ? ""
            : words,
        );
      if (
        /(?:\d|[¼½¾]|remaining|reserved|half|rest of|some|more|of|divided|additional|pinch|handful|cups?|tsp|tbsp|tablespoons?|teaspoons?)\s+(?:the\s+)?$/i.test(
          before,
        )
      )
        return all;
      const count = !p.unit && p.name.match(counted)?.[1];
      return name + " (" + p.text + (count ? " " + count : "") + ")";
    });
  }
  // Indexes into allItems of the ingredients a step mentions. items start at offset in allItems.
  function uses(step, items, allItems = items, offset = 0) {
    const { lookup, expr } = matcher(items);
    const found = new Set();
    for (const m of step.matchAll(expr)) {
      if (m[1]) {
        if (allItems[Number(m[1]) - 1]) found.add(Number(m[1]) - 1);
      } else if (lookup(m[4]) !== undefined) {
        const p = item(items[lookup(m[4])]);
        const previous = step.slice(0, m.index).match(/([a-z]+)\s+$/i)?.[1].toLowerCase();
        if (varieties.has(previous) && !p.name.toLowerCase().includes(previous)) continue;
        found.add(offset + lookup(m[4]));
      }
    }
    return [...found].sort((a, b) => a - b);
  }
  const amount = (v) => {
    v = v.trim().toLowerCase();
    if (/^(a|an|one)$/.test(v)) return 1;
    const frac = { "½": 0.5, "¼": 0.25, "¾": 0.75 };
    let total = 0;
    for (const part of v.replace(/([\d])([½¼¾])/, "$1 $2").split(/\s+/))
      total += frac[part] ?? (part.includes("/") ? fraction(part) : Number(part));
    return total;
  };
  const fraction = (f) => {
    const [n, d] = f.split("/").map(Number);
    return d ? n / d : NaN;
  };
  function clock(seconds) {
    const h = Math.floor(seconds / 3600),
      m = Math.floor((seconds % 3600) / 60),
      sec = seconds % 60;
    return [h && h + " hr", m && m + " min", sec && sec + " sec"]
      .filter(Boolean)
      .join(" ");
  }
  // Durations a step mentions, such as "simmer 10-12 minutes" or "1 hour 15 minutes".
  function timers(step) {
    const qty = "(\\d+(?:\\.\\d+)?(?:\\s+\\d+\\/\\d+)?|\\d+\\/\\d+|\\d*[½¼¾]|an?|one)";
    const unit = { h: 3600, m: 60, s: 1 };
    const unitRe = "(hours?|hrs?|minutes?|mins?|seconds?|secs?)";
    const expr = new RegExp(
      "(?<![\\w/])" + qty + "(?:\\s*(?:-|–|to)\\s*" + qty + ")?\\s*" + unitRe +
        "(?:,?\\s*(?:and\\s+)?(\\d+)\\s*(minutes?|mins?))?(?!\\w)",
      "gi",
    );
    const found = [];
    for (const m of step.matchAll(expr)) {
      const base = unit[m[3][0].toLowerCase()];
      let seconds = Math.round(amount(m[1]) * base);
      if (m[4]) seconds += Number(m[4]) * 60;
      if (!(seconds > 0) || seconds > 86400) continue;
      const label = m[2] && !m[4]
        ? m[1].trim() + "–" + m[2].trim() + " " + clock(base).replace(/^1 /, "")
        : clock(seconds);
      if (!found.some((t) => t.seconds === seconds))
        found.push({ seconds, label });
    }
    return found;
  }
  // A starting guess for the log's meal from the local time cooking began.
  function meal(when) {
    const h = when.getHours();
    if (h >= 4 && h < 11) return "breakfast";
    if (h >= 11 && h < 16) return "lunch";
    if (h >= 16 && h < 22) return "dinner";
    return "snack/dessert";
  }
  // Old exports used typographic dividers instead of structured sections.
  // Normalize them for display only. Explicit section names take precedence.
  function ingredientLines(text) {
    const lines = text
      .split("\n")
      .map((s) => s.trim())
      .filter(Boolean);
    const explicit = lines.some((s) => /^##\s+/.test(s));
    // A short list of standalone labels avoids turning ingredients such as
    // SOY SAUCE, GARAM MASALA or CHICKEN BROTH into section names.
    const component = /^(?:MARINADE|MARINATION|RUB|MASALA|SAUCE|SALAD|CRUST|DOUGH|BATTER|BROTH|FILLING|TOPPING|GLAZE|ICING|FROSTING|DRESSING|GARNISH|SALSA|SLAW|CAKE|MEATBALLS|FOR FRYING|FOR BRUSHING|(?:DRY|WET|YEAST) MIX|[A-Z '&-]+ (?:MARINADE|MARINATION|RUB|DOUGH|BATTER|FILLING|LAYER|GLAZE|SLAW|FRENCH TOAST))$/;
    const hasComponent = lines.some((s) => component.test(s));
    const result = [];
    let divider = false,
      groups = 0;
    for (const [index, line] of lines.entries()) {
      if (/^[-=–—]{3,}$/.test(line)) {
        divider = true;
        continue;
      }
      if (/^##\s+/.test(line)) {
        result.push(line);
        groups++;
        divider = false;
        continue;
      }
      const marked = line.match(/^(?:#{1,6}\s+|[-=–—]{3,}\s*)(.+)$/)
        || line.match(/^(?:\*\*|__)([a-zA-Z][^*]{0,63}?)(?:\*\*|__):?$/);
      const colon = line.match(/^([^:]{1,64}):$/);
      let name = marked?.[1] || colon?.[1];
      if (!name && !explicit && index + 1 < lines.length && line.length <= 64) {
        if (
          component.test(line) ||
          (hasComponent && /^(RICE|OTHER|[A-Z '&-]+ SAUCE)$/.test(line) &&
            !/^(SOY|FISH|HOT|TOMATO|OYSTER|WORCESTERSHIRE|CHILI|BBQ) SAUCE$/.test(line)) ||
          /^for the [a-z][a-z '&-]*$/i.test(line)
        )
          name = line;
      }
      if (name) {
        result.push("## " + name.replace(/:$/, "").trim());
        groups++;
      } else {
        if (divider && result.length && !result.at(-1).startsWith("## ")) {
          groups++;
          result.push(
            "## Section " + (groups + (result[0].startsWith("## ") ? 0 : 1)),
          );
        }
        result.push(line);
      }
      divider = false;
    }
    return result;
  }

  // Keep sections in the two existing text fields for search, imports, MCP and backups.
  function sections(recipe) {
    const parts = [];
    for (const field of ["ingredients", "steps"]) {
      const used = new Set();
      let part;
      const text = String(recipe[field] || "");
      const lines =
        field === "ingredients" ? ingredientLines(text) : text.split("\n");
      const sharedMethod =
        field === "steps" &&
        parts.length > 1 &&
        !lines.some((s) => /^##\s+|^[^:]{1,64}:$/.test(s.trim()));
      for (const raw of lines) {
        const line = raw.trim();
        if (!line) continue;
        const heading =
          line.match(/^##\s+(.+)$/) || line.match(/^([^:]{1,64}):$/);
        if (heading || !part) {
          const name = heading
            ? heading[1].trim()
            : sharedMethod ||
                (field === "steps" &&
                  parts.length &&
                  !parts.some((p) => !p.name))
              ? "Method"
              : "";
          part = parts.find(
            (p) => !used.has(p) && p.name.toLowerCase() === name.toLowerCase(),
          );
          if (!part) {
            part = { name, ingredients: [], steps: [] };
            if (!name) parts.unshift(part);
            else parts.push(part);
          }
          used.add(part);
        }
        if (!heading) part[field].push(line);
      }
    }
    return parts.length ? parts : [{ name: "", ingredients: [], steps: [] }];
  }

  function sectionText(parts, field) {
    return parts
      .map((p) =>
        [p.name ? "## " + p.name : "", ...p[field]].filter(Boolean).join("\n"),
      )
      .filter(Boolean)
      .join("\n");
  }
  return {
    parse,
    adapt,
    ratioFor,
    direction,
    uses,
    timers,
    clock,
    meal,
    format,
    sections,
    sectionText,
  };
})();
if (typeof module !== "undefined") module.exports = Cooking;
