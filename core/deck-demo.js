// The demo's stand-in for the AI behind "Create with AI → Flashcards" (the demo has no server and no AI): sample cards
// made from the same package the AI would get (core/decks.js deckPackage), in the AI's answer shape, so the demo shows
// the whole flow (draft, edit, publish). Never used by the hosted app.
const join = (arr) => arr.filter(Boolean).join(', ');

/** pkg: { source, count, focus, content: [{ ref, name, description?, ingredients, allergens }] } → the AI's JSON. */
export function demoDeckAnswer(pkg) {
  const focus = String(pkg.focus || '').toLowerCase();
  const allergensFirst = /allerg|alérg/.test(focus);
  const cards = [];
  for (const c of pkg.content) {
    const ing = join(c.ingredients || []);
    const all = join(c.allergens || []);
    const a = ing && { ref: c.ref, front_en: `What's in ${c.name}?`, back_en: ing, front_es: `¿Qué lleva ${c.name}?`, back_es: ing };
    const b = { ref: c.ref, front_en: `Allergens in ${c.name}?`, back_en: all || 'None of the 9 major allergens', front_es: `¿Alérgenos de ${c.name}?`, back_es: all || 'Ninguno de los 9 alérgenos principales' };
    cards.push(...(allergensFirst ? [b, a] : [a, b]).filter(Boolean));
  }
  return { title_en: pkg.source === 'recipes' ? 'Recipe flashcards' : 'Menu flashcards', title_es: pkg.source === 'recipes' ? 'Tarjetas de recetas' : 'Tarjetas del menú', cards: cards.slice(0, pkg.count) };
}
