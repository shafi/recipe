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
  function matcher(items) {
    // Match only unambiguous ingredient names. Explicit references use one-based line numbers.
    const names = new Map();
    items.forEach((v, i) => {
      if (!v.p) return;
      const key = v.p.name
        .split(",")[0]
        .replace(/^of /i, "")
        .toLowerCase()
        .trim();
      if (key.length > 1) names.set(key, names.has(key) ? -1 : i);
    });
    const keys = [...names.keys()]
      .filter((k) => names.get(k) >= 0)
      .sort((a, b) => b.length - a.length);
    const expr = new RegExp(
      "\\{\\{(\\d+)\\}\\}" +
        (keys.length
          ? "|(?<![\\w/])(?:(" +
            number +
            ")\\s*(" +
            unitNames +
            ")?\\.?\\s+(?:of )?)?(" +
            keys.map(escape).join("|") +
            ")(?!\\w)"
          : ""),
      "gi",
    );
    return { names, expr };
  }
  function direction(step, items, system, allItems = items) {
    const { names, expr } = matcher(items);
    return step.replace(expr, (all, id, n, u, name, offset) => {
      if (id) return allItems[Number(id) - 1]?.line || all;
      const v = items[names.get(name.toLowerCase())];
      if (n) {
        const part = parse(n + (u ? " " + u : ""));
        if (!part || part.unit?.dimension !== v.p.unit?.dimension) return all;
        return measure(part, v.factor, system).text + " " + name;
      }
      const before = step.slice(0, offset);
      if (
        /(?:\d|[¼½¾]|remaining|reserved|half|rest of|some|more|of|divided|additional|pinch|handful|cups?|tsp|tbsp|tablespoons?|teaspoons?)\s+(?:the\s+)?$/i.test(
          before,
        )
      )
        return all;
      return name + " (" + v.text + ")";
    });
  }
  // Indexes into allItems of the ingredients a step mentions. items start at offset in allItems.
  function uses(step, items, allItems = items, offset = 0) {
    const { names, expr } = matcher(items);
    const found = new Set();
    for (const m of step.matchAll(expr)) {
      if (m[1]) {
        if (allItems[Number(m[1]) - 1]) found.add(Number(m[1]) - 1);
      } else found.add(offset + names.get(m[4].toLowerCase()));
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
  // Keep sections in the two existing text fields for search, imports, MCP and backups.
  function sections(recipe) {
    const parts = [];
    for (const field of ["ingredients", "steps"]) {
      const used = new Set();
      let part;
      for (const raw of String(recipe[field] || "").split("\n")) {
        const line = raw.trim();
        if (!line) continue;
        const heading =
          line.match(/^##\s+(.+)$/) || line.match(/^([^:]{1,64}):$/);
        if (heading || !part) {
          const name = heading
            ? heading[1].trim()
            : field === "steps" && parts.length && !parts.some((p) => !p.name)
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
