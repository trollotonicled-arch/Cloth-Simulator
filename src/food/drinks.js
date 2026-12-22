// What to call the thing in the glass. Looks at how much of each food and liquid went in: a few classics by name,
// everything else after its largest ingredients.
import { foodById } from './kinds.js';
import { liquidById } from './liquids.js';

// name, ingredients that must be there (a | b: either will do), and what else may be in it without spoiling the name
const CLASSICS = [
  ['Cola float', ['cola', 'icecream'], ['icecube']], ['Affogato', ['espresso|coffee', 'icecream'], []], ['Hazelnut spread', ['hazelnut', 'chocolate'], ['sugar', 'milk', 'oliveoil']],
  ['Alcohol-free pi\u00f1a colada', ['pineapple|pineapplejuice', 'coconut|coconutmilk|coconutwater'], ['icecube', 'cream', 'sugar', 'syrup', 'banana', 'bananapeeled']], ['Alcohol-free mojito', ['lime|limejuice', 'mintsyrup', 'sparkling|water'], ['icecube', 'sugar', 'syrup']],
  ['Strawberry daiquiri mix', ['strawberry', 'lime|limejuice'], ['icecube', 'sugar', 'syrup', 'water']], ['Sunrise', ['orange|juice', 'grenadine'], ['icecube']], ['Shandy', ['beer', 'lemonade'], ['icecube', 'lemon']], ['Sangria', ['wine', 'orange|apple|peach|lemon|juice'], ['icecube', 'sugar', 'greenapple', 'orange', 'apple', 'peach', 'lemon', 'lime', 'sparkling', 'lemonade', 'strawberry']],
  ['Gazpacho', ['tomato|cherrytomato', 'cucumber', 'pepper|yellowpepper|greenpepper'], ['onion', 'redonion', 'garlic', 'oliveoil', 'bread', 'baguette', 'water', 'tomatojuice', 'chilli', 'icecube']], ['Guacamole', ['avocado', 'lime|limejuice|lemon|lemonjuice'], ['onion', 'redonion', 'tomato', 'cherrytomato', 'chilli', 'garlic']], ['Salsa', ['tomato|cherrytomato', 'onion|redonion', 'chilli'], ['lime', 'limejuice', 'garlic', 'pepper']],
  ['Lemonade', ['lemon|lemonjuice', 'water|sparkling', 'sugar|syrup|honey'], ['icecube']], ['Hot chocolate', ['chocolate|cocoa', 'milk'], ['marshmallow', 'cream', 'sugar']], ['Mayonnaise', ['egg', 'oliveoil'], ['lemon', 'lemonjuice', 'mustard']], ['Pancake batter', ['egg', 'milk', 'batter|bread'], ['sugar', 'meltedbutter', 'butter']], ['Eggnog', ['egg', 'milk|cream', 'sugar|syrup|honey'], ['icecube', 'vanillamilk']],
  ['Milky coffee', ['coffee|espresso', 'milk|oatmilk|almondmilk'], ['icecube', 'sugar', 'syrup']], ['Mocha', ['coffee|espresso', 'chocolate|cocoa|chocomilk', 'milk|oatmilk|almondmilk|chocomilk'], ['icecube', 'sugar', 'cream']], ['Iced tea', ['tea|greentea', 'icecube'], ['lemon', 'lemonjuice', 'peach', 'sugar', 'syrup', 'honey']], ['Tea with lemon', ['tea|greentea', 'lemon|lemonjuice'], ['sugar', 'honey', 'syrup']],
  ['Vinaigrette', ['oliveoil', 'lemonjuice|lemon|mustard'], ['honey', 'garlic']], ['Carrot and ginger juice', ['carrot|carrotjuice', 'ginger'], ['orange', 'juice', 'icecube', 'water', 'apple', 'greenapple']],
];
const MILKY = new Set(['milk', 'cream', 'yoghurt', 'oatmilk', 'almondmilk', 'coconutmilk', 'vanillamilk', 'chocomilk']), PLAIN = new Set(['icecube', 'water', 'sparkling', 'hotwater', 'sugar']);
const short = (s) => s.toLowerCase().replace('chocolate chip ', '').replace('chocolate bar', 'chocolate').replace(/^(peeled|cherry|spanish) /, ''), list = (a) => (a.length < 2 ? a.join('') : `${a.slice(0, -1).join(', ')} and ${a.at(-1)}`), up = (s) => s[0].toUpperCase() + s.slice(1);

// mix: [{ id, name, ml, type }]; returns { name, parts: [[name, ml]] } or null while nothing has been mixed
export function drinkOf(mix) {
  const all = mix.filter((q) => q.ml > 1).sort((a, b) => b.ml - a.ml), total = all.reduce((s, q) => s + q.ml, 0); if (!all.length) return null;
  const parts = all.map((q) => [q.name, q.ml]), has = new Set(all.filter((q) => q.ml > total * 0.01).map((q) => q.id)), say = (name) => ({ name, parts });
  if (all.length === 1) return say(all[0].type === 'liquid' ? all[0].name : `${all[0].name} pur\u00e9e`);
  for (const [name, need, may] of CLASSICS) { const got = need.map((n) => n.split('|').filter((id) => has.has(id))); if (got.every((g) => g.length) && [...has].every((id) => may.includes(id) || got.some((g) => g.includes(id)))) return say(name); }
  const foods = all.filter((q) => q.type === 'food' && !PLAIN.has(q.id) && q.id !== 'icecream'), group = (q) => foodById(q.id).group, main = foods.filter((q) => q.ml > foods[0].ml * 0.1).slice(0, 3).map((q) => short(q.name)), wet = all.filter((q) => q.type === 'liquid'), milky = wet.some((q) => MILKY.has(q.id)), cold = has.has('icecube');
  if (!foods.length) {
    if (has.has('icecream')) return say(milky ? 'Vanilla milkshake' : `${up(short(wet[0]?.name || 'ice cream'))} float`); const w = wet.filter((q) => !PLAIN.has(q.id) && q.ml > total * 0.06).slice(0, 3); if (!w.length) return say(cold ? 'Iced water' : 'Water');
    return say(w.length === 1 ? (cold ? `Iced ${short(w[0].name)}` : wet.length > 1 ? `Thinned ${short(w[0].name)}` : w[0].name) : up(list(w.map((q) => short(q.name)))));
  }
  const what = up(list(main)), solid = wet.reduce((s, q) => s + q.ml, 0) < total * 0.12, savoury = foods.some((q) => ['sausage', 'salmon', 'cheddar', 'swiss', 'brie'].includes(q.id)), greens = foods.every((q) => group(q) === 'Vegetables');
  if (savoury) return say(`${what} surprise`); if (has.has('icecream')) return say(`${what} milkshake`); if (solid) return say(greens ? `Crushed ${list(main)}` : `${what} pur\u00e9e`);
  if (greens) return say(wet.some((q) => q.id === 'hotwater') ? `${what} soup` : `${what} juice`); if (foods.some((q) => ['Bakery', 'Pantry', 'Dairy and eggs'].includes(group(q))) && foods.every((q) => group(q) !== 'Fruit')) return say(`${what} ${milky ? 'shake' : 'mix'}`);
  return say(`${what} ${wet.some((q) => q.id === 'yoghurt') ? 'lassi' : 'smoothie'}`);
}
export const liquidDot = (id) => liquidById(id).col;
