import { redirect } from "@sveltejs/kit";
import { stocksDesk } from "$lib/destinations";

// Preserve direct links without mounting the previous embedded chart.
export function load() {
  redirect(307, stocksDesk);
}
