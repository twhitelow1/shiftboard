// The demo's recipes (server/app.js seeds them with SEED_DEMO, after seedDemo, so core/seed.js and the role-parity
// fingerprint don't change): invented cocktails, a spirit-free drink, a house syrup they use, a kitchen prep, and the bars
// they're served at. Nothing here is a real bar's.
import { uid } from './store.js';

const ing = (amount, unit, name, extra = {}) => ({ id: uid('ing'), amount, unit, name, note: '', recipeId: null, productId: null, batch: null, ...extra });

export function seedRecipesDemo(store, { now = new Date() } = {}) {
  if (store.list('recipes').length) return;
  const at = now.toISOString();
  const by = store.list('users', (u) => u.role === 'manager')[0]?.id || null;
  const add = (doc) => store.insert('recipes', { id: uid('rcp'), mark: '', glass: '', garnish: '', notes: '', yield: '', menuItemId: null, prices: [], method: [], ...doc, createdAt: at, createdBy: by, updatedAt: at, updatedBy: by });
  const syrup = add({
    name: 'Honey-ginger syrup', kind: 'beverage', section: 'Syrups & house-made', yield: 'About 3 cups',
    ingredients: [ing('2', 'cup', 'Honey'), ing('1', 'cup', 'Hot water'), ing('4', 'oz', 'Fresh ginger', { note: 'sliced thin' })],
    method: ['Stir the honey into the hot water until it dissolves.', 'Add the ginger and steep 20 minutes off the heat.', 'Strain, label, date and refrigerate up to 2 weeks.'],
  });
  add({
    name: 'Lantern Sour', kind: 'beverage', section: 'Cocktails', prices: [14], glass: 'Coupe', garnish: 'Lemon twist', mark: '@',
    ingredients: [ing('2', 'oz', 'Rye whiskey'), ing('.75', 'oz', 'Lemon juice'), ing('.5', 'oz', 'Orange liqueur'), ing('.5', 'oz', 'Honey-ginger syrup', { recipeId: syrup.id }), ing('', '', 'Egg white')],
    method: ['Dry shake.', 'Add ice, shake again and double strain.'],
  });
  add({
    name: 'Harbor Light', kind: 'beverage', section: 'Cocktails', prices: [13, 24], glass: 'Collins', garnish: 'Cucumber ribbon', notes: 'Can be made spirit-free',
    ingredients: [ing('1 1/2', 'oz', 'London dry gin'), ing('.75', 'oz', 'Elderflower liqueur'), ing('.5', 'oz', 'Lime juice'), ing('', 'top', 'Soda water')],
    method: ['Shake the gin, liqueur and lime with ice.', 'Strain over fresh ice and top with soda.'],
  });
  add({
    name: 'Night Garden', kind: 'beverage', section: 'Cocktails', prices: [15], glass: 'Rocks, large cube', garnish: 'Orange peel',
    ingredients: [ing('1', 'oz', 'Blanco tequila'), ing('1', 'oz', 'Joven mezcal'), ing('.5', 'oz', 'Sweet vermouth'), ing('.25', 'oz', 'Honey-ginger syrup', { recipeId: syrup.id }), ing('2', 'dash', 'Aromatic bitters')],
    method: ['Stir with ice until cold.', 'Strain over a large cube.'],
  });
  // Bar training (core/bar-training.js): a spirit-free drink, a muddled one, and the bars each is poured at. The rooms
  // are the demo's own (Settings → Rooms & positions), picked by place, so nothing here names a real room.
  const fizz = add({
    name: 'Citrus Bloom', kind: 'beverage', section: 'Spirit-free', prices: [9], glass: 'Highball', garnish: 'Grapefruit twist',
    ingredients: [ing('1', 'oz', 'Grapefruit cordial'), ing('.75', 'oz', 'Lemon juice'), ing('.25', 'oz', 'Rosemary syrup'), ing('', 'top', 'Tonic water')],
    method: ['Build over ice in the glass.', 'Top with tonic and stir once.'],
  });
  const smash = add({
    name: 'Orchard Meadow', kind: 'beverage', section: 'Cocktails', prices: [14], glass: 'Rocks', garnish: 'Mint sprig',
    ingredients: [ing('1 1/2', 'oz', 'Aquavit'), ing('.5', 'oz', 'Apricot liqueur'), ing('.75', 'oz', 'Lime juice'), ing('.5', 'oz', 'Demerara syrup'), ing('4', 'leaf', 'Mint', { note: 'muddled' })],
    method: ['Muddle the mint with the syrup.', 'Shake and strain over fresh ice.'],
  });
  const rooms = (store.get('settings', 'settings')?.areas || []).slice(1, 3);
  if (rooms.length === 2) {
    const names = store.list('recipes').reduce((m, r) => m.set(r.name, r.id), new Map());
    const put = (name, list) => { const id = names.get(name); if (id) store.update('recipes', id, { servedAt: list }); };
    put('Lantern Sour', [rooms[0]]); put('Night Garden', [rooms[1]]); put(smash.name, [rooms[0]]); put(fizz.name, [rooms[1]]);
  }
  add({
    name: 'Charred scallion salsa verde', kind: 'food', section: 'Kitchen preps', yield: '1 quart',
    ingredients: [ing('2', 'each', 'Scallion bunches', { note: 'charred' }), ing('1', 'cup', 'Parsley leaves'), ing('1', 'cup', 'Olive oil'), ing('2', 'tbsp', 'Capers'), ing('1', 'each', 'Lemon', { note: 'zest and juice' })],
    method: ['Char the scallions on the plancha.', 'Pulse everything to a coarse sauce; season with salt.', 'Label and date; use within 3 days.'],
  });
}
