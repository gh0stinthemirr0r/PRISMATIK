import { redirect } from "@sveltejs/kit";
import type { PageLoad } from "./$types";

// Never mount the legacy order form. Only simulated orders are available.
export const load: PageLoad = ({ url }) => {
  const query = new URLSearchParams({view:"paper"});
  for(const name of ["market","asset","interval"]){
    const value=url.searchParams.get(name);
    if(value)query.set(name,value);
  }
  redirect(307,"/workspace?"+query);
};
