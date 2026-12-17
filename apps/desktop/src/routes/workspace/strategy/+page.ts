import { redirect } from "@sveltejs/kit";
import type { PageLoad } from "./$types";

// Deep links must enter the same observation-backed lab as the command menu.
export const load: PageLoad = ({ url }) => {
  const query = new URLSearchParams({ view: "strategy" });
  for (const name of ["market", "asset", "interval"]) {
    const value = url.searchParams.get(name);
    if (value) query.set(name, value);
  }
  redirect(307, "/workspace?" + query);
};
