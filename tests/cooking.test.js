const test = require("node:test"),
  assert = require("node:assert/strict");
const { adapt, parse, ratioFor, direction } = require("../app/cooking");
const recipe = [
  "1 lb chicken",
  "1 tsp paprika",
  "1 1/2 cups stock",
  "salt to taste",
];
test("anchor drives all amounts and instructions", () => {
  const k = ratioFor(parse(recipe[0]), "32 oz");
  assert.equal(k, 2);
  const a = adapt(recipe, k, "original", true, 0);
  assert.deepEqual(
    a.map((v) => v.line),
    ["2 lb chicken", "1.5 tsp paprika", "3 cups stock", "salt to taste"],
  );
  assert.equal(
    direction(
      "Mix chicken with 1 tsp paprika. Add 1/2 cup stock for 15 minutes at 350°F.",
      a,
      "original",
    ),
    "Mix chicken (2 lb) with 1.5 tsp paprika. Add 1 cup stock for 15 minutes at 350°F.",
  );
  assert.equal(direction("Use {{1}}.", a, "original"), "Use 2 lb chicken.");
  assert.equal(
    direction("Add remaining stock.", a, "original"),
    "Add remaining stock.",
  );
});
test("units and fractions", () => {
  assert.equal(parse("1½ cups milk").amount, 1.5);
  assert.equal(parse("200g butter").amount, 200);
  assert.equal(ratioFor(parse("1 lb chicken"), "2 cups"), null);
  assert.equal(parse("1-2 cloves garlic"), null);
  assert.equal(parse("1/0 tsp salt"), null);
  assert.deepEqual(
    adapt(["1 lb chicken", "1 cup stock"], 1, "metric", true).map(
      (x) => x.text,
    ),
    ["453.6 g", "236.6 ml"],
  );
  assert.equal(adapt(["453.59237 g flour"], 1, "us", true)[0].text, "1 lb");
});
test("preserve baking ratios, manual selection, and linear mode", () => {
  assert.equal(
    adapt([...recipe, "1 tsp baking powder"], 2, "original", true)[1].text,
    "2 tsp",
  );
  assert.equal(adapt(recipe, 2, "original", true, 1)[1].text, "2 tsp");
  assert.equal(adapt(recipe, 2, "original", false)[1].text, "2 tsp");
});

test("named sections preserve separate ingredients, steps and global references", () => {
  const { sections, sectionText } = require("../app/cooking");
  const r = {
    ingredients: "## Dough\n2 cups flour\n1 tsp salt\n## Filling\n2 tsp salt",
    steps: "## Dough\nMix salt\n## Filling\nAdd salt and {{1}}",
  };
  const parts = sections(r);
  assert.equal(parts.length, 2);
  for (const field of ["ingredients", "steps"])
    assert.equal(sectionText(parts, field), r[field]);
  const items = adapt(
    parts.flatMap((p) => p.ingredients),
    2,
    "original",
    false,
  );
  assert.equal(
    direction(parts[1].steps[0], items.slice(2), "original", items),
    "Add salt (4 tsp) and 4 cups flour",
  );
  assert.equal(
    sections({ ingredients: "Sauce:\n1 tsp salt", steps: "Stir" })[1].name,
    "Method",
  );
  assert.equal(sections({ ingredients: "1 egg", steps: "Mix" })[0].name, "");
});
test("cook mode finds timers in step text", () => {
  const { timers } = require("../app/cooking");
  assert.deepEqual(timers("Simmer for 10-12 minutes, stirring."), [
    { seconds: 600, label: "10–12 min" },
  ]);
  assert.deepEqual(timers("Bake 1 hour 15 minutes."), [
    { seconds: 4500, label: "1 hr 15 min" },
  ]);
  assert.deepEqual(
    timers("Rest 30 seconds, then cook 1 1/2 hours.").map((t) => t.seconds),
    [30, 5400],
  );
  assert.deepEqual(timers("Boil ½ hour")[0].seconds, 1800);
  assert.deepEqual(timers("Cook about a minute")[0].seconds, 60);
  assert.deepEqual(timers("Cook 5 minutes. Stir, then 5 minutes more.").length, 1);
  assert.deepEqual(timers("Add 2 cups stock and 350°F oven"), []);
  assert.deepEqual(timers("Marinate 48 hours"), []);
});
test("cook mode lists the ingredients a step uses", () => {
  const { adapt, uses } = require("../app/cooking");
  const items = adapt(["1 lb chicken", "1 tsp paprika", "2 cups stock", "1 onion"], 1, "original", true);
  assert.deepEqual(uses("Rub chicken with paprika.", items), [0, 1]);
  assert.deepEqual(uses("Pour in {{3}}.", items), [2]);
  assert.deepEqual(uses("Rest.", items), []);
  // A section's items map back to their place in the whole recipe.
  assert.deepEqual(uses("Dice the onion.", items.slice(3), items, 3), [3]);
});
test("cook mode guesses the meal from the start time", () => {
  const { meal } = require("../app/cooking");
  const at = (h) => meal(new Date(2026, 0, 1, h, 30));
  assert.deepEqual([at(7), at(12), at(18), at(23), at(2)], [
    "breakfast",
    "lunch",
    "dinner",
    "snack/dessert",
    "snack/dessert",
  ]);
});
test("instructions match loosely written ingredient names", () => {
  const lines = [
    "1 lb gound beef",
    "1 med size  onion chopped",
    "10-12 mini carrots chopped",
    "1 tsp minced garlic",
    "1 tsp minced ginger",
    "4-5 small green chilis chopped finely",
    "1  can  tomato sauce",
    "1 tsp vanilla extract",
    "0.5 teaspoons onion powder",
    "0.5 tablespoons soy sauce",
    "1 tsp cayenne pepper",
    "1 tsp black pepper",
  ];
  const items = adapt(lines, 1, "original", true);
  assert.equal(
    direction(
      "Saute onions. Add carrots, green chillies, and garlic/ginger. Add minced beef, then tomato sauce and vanilla.",
      items,
      "original",
    ),
    "Saute onions (1). Add carrots (10-12), green chillies (4-5), and garlic (1 tsp)/ginger (1 tsp). Add minced beef (1 lb), then tomato sauce (1 can) and vanilla (1 tsp).",
  );
  // Shared or vague words stay unmatched, and stated amounts aren't repeated.
  assert.equal(
    direction("Season with pepper. Pour the sauce over green onions. Add 6 small diced onions.", items, "original"),
    "Season with pepper. Pour the sauce over green onions. Add 6 small diced onions.",
  );
});

test("legacy cooking groups exclude headings and separators from shopping and scaling", () => {
  const { sections, sectionText } = require("../app/cooking");
  const parts = sections({
    ingredients:
      "CHICKEN MARINADE\n1 tbsp oil\n----\nSALAD\n1 cucumber\nSAUCE\n2 tbsp oil",
    steps: "Mix {{3}}.",
  });
  assert.deepEqual(
    parts.map((p) => p.name),
    ["CHICKEN MARINADE", "SALAD", "SAUCE", "Method"],
  );
  const items = adapt(
    parts.flatMap((p) => p.ingredients),
    2,
    "original",
    false,
  );
  assert.equal(items.length, 3);
  assert.equal(
    direction(parts[3].steps[0], items, "original", items),
    "Mix 4 tbsp oil.",
  );
  assert.deepEqual(
    sections({
      ingredients: sectionText(parts, "ingredients"),
      steps: sectionText(parts, "steps"),
    }),
    parts,
  );
});
test("unnamed dividers and pasted section headings keep shared directions last", () => {
  const { sections } = require("../app/cooking");
  const parts = sections({
    ingredients:
      "1 egg\n---------\n1 onion\n--------- Dressing:\n1 tsp oil\n**Sauce:**\n1 lime\nFor the marinade\n1 lemon",
    steps: "Stir.",
  });
  assert.deepEqual(
    parts.map((p) => p.name),
    ["", "Section 2", "Dressing", "Sauce", "For the marinade", "Method"],
  );
  assert.deepEqual(parts.at(-1).steps, ["Stir."]);
  assert.deepEqual(
    sections({ ingredients: "SALT\nRICE\nOIL\n1 egg" })[0].ingredients,
    ["SALT", "RICE", "OIL", "1 egg"],
  );
  assert.deepEqual(
    sections({ ingredients: "## Main\nSAUCE\n1 egg" })[0].ingredients,
    ["SAUCE", "1 egg"],
  );
});
test("uppercase ingredient names stay in their group", () => {
  const { sections } = require("../app/cooking");
  const items = ["SOY SAUCE", "GARAM MASALA", "CHICKEN BROTH", "1 egg"];
  const parts = sections({ ingredients: ["MARINADE", ...items].join("\n") });
  assert.deepEqual(parts[0].ingredients, items);
});
