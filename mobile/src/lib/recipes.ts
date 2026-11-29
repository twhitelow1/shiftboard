// Recipes on the phone (app/(app)/recipes): small helpers shared by the list and a recipe.
import { money } from './training';

/** [14, 26] → '$14/$26' */
export const pricesText = (prices: number[]) => prices.map((p) => money(p)).join('/');
