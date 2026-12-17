import { instruments, type Market } from "./markets.ts";
import { validSymbol } from "./watchWire.ts";

export type WatchItem = { market: Market; symbol: string };
export type WatchList = { id: string; name: string; items: WatchItem[] };
export type WatchState = { lists: WatchList[]; active: string; ephemeral: boolean; subscription?: string };
export const maxItems = 200, maxLists = 20, maxName = 40;
const favorite = "favorites";
const storageKey = "prismatik:watchlists:v2";
const legacyKey = "prismatik:watchlist:v1";
export const watchId = (item: WatchItem) => item.market + ":" + item.symbol;
const known = new Map(instruments.map(item => [watchId(item), item]));
export const activeList = (state: WatchState) => state.lists.find(list => list.id === state.active) ?? state.lists[0];
export const emptyWatch = (): WatchState => ({
  lists: [{ id: favorite, name: "Favorites", items: [] }], active: favorite, ephemeral: false,
});
function itemId(value: unknown): WatchItem | null {
  if (typeof value !== "string") return null;
  const [market, symbol, extra] = value.split(":");
  if (extra !== undefined || (market !== "crypto" && market !== "stocks") || !validSymbol(market, symbol)) return null;
  return { market, symbol };
}
function cleanName(input: string) {
  if (typeof input !== "string" || input.length > maxName || /[\p{Cc}\p{Bidi_Control}]/u.test(input)) return "";
  return input.trim().replace(/\s+/gu, " ");
}
const folded = (s: string) => s.normalize("NFKC").toLowerCase();
function contains(list: WatchList, key: string) {
  return list.items.some(item => watchId(item) === key);
}
function fixedStars(state: WatchState) {
  return state.lists[0].items.filter(item => known.has(watchId(item))).map(item => item.symbol);
}

// Rank only supplied candidates. The local desk's known names are a search
// aid, never evidence that a provider currently lists an instrument.
export function searchWatch(query: string, items: readonly WatchItem[], limit = 60): WatchItem[] {
  if (!Number.isSafeInteger(limit) || limit <= 0) return [];
  const text = query.trim().toUpperCase();
  const found = new Set<string>();
  const matches: { item: WatchItem; rank: number }[] = [];
  for (const item of items) {
    if (!item || !validSymbol(item.market, item.symbol)) continue;
    const key = watchId(item);
    if (found.has(key)) continue;
    found.add(key);
    const name = known.get(key)?.name.toUpperCase() ?? "";
    const alias = item.market !== "crypto" ? "" : item.symbol === "BTC" ? "XBT" : item.symbol === "DOGE" ? "XDG" : "";
    const rank = !text || item.symbol === text || alias === text ? 0
      : item.symbol.startsWith(text) || alias.startsWith(text) ? 1
      : name.startsWith(text) ? 2 : item.symbol.includes(text) || name.includes(text) ? 3 : -1;
    if (rank >= 0) matches.push({ item, rank });
  }
  return matches.sort((a, b) => a.rank - b.rank).slice(0, limit).map(({ item }) => item);
}

function restore(raw: string | null): WatchState {
  const fallback = emptyWatch();
  if (!raw || raw.length > 128_000) return fallback;
  let value;
  try { value = JSON.parse(raw); } catch { return fallback; }
  if (!Array.isArray(value?.lists)) return fallback;
  const names = new Set([folded(fallback.lists[0].name)]);
  const ids = new Set<string>();
  for (const row of value.lists.slice(0, maxLists)) {
    if (typeof row?.id !== "string" || ids.has(row.id) || !Array.isArray(row.ids)) continue;
    const name = row.id === favorite ? "Favorites" : cleanName(row.name);
    if (row.id !== favorite && (!/^list-[a-f0-9]{32}$/.test(row.id) || !name ||
        names.has(folded(name)) || fallback.lists.length >= maxLists)) continue;
    ids.add(row.id);
    names.add(folded(name));
    const items: WatchItem[] = [];
    for (const key of new Set(row.ids.slice(0, maxItems))) {
      const item = itemId(key);
      if (item) items.push(item);
    }
    if (row.id === favorite) fallback.lists[0].items = items;
    else fallback.lists.push({ id: row.id, name, items });
  }
  if (ids.has(value.active)) {
    fallback.active = value.active;
    if (value.subscription === value.active && activeList(fallback).items.length) fallback.subscription = value.active;
  }
  return fallback;
}
function serialize(state: WatchState) {
  return JSON.stringify({
    active: state.active, subscription: state.subscription, lists: state.lists.map(list => ({
      id: list.id, name: list.name, ids: list.items.map(watchId),
    })),
  });
}
// The legacy home stars identify only the original eleven desk instruments.
// Preserve every other favorite, including same-symbol assets on other venues.
function mergeStars(state: WatchState, raw: string | null) {
  if (!raw || raw.length > 4096) return;
  let stars;
  try { stars = JSON.parse(raw); } catch { return; }
  if (!Array.isArray(stars)) return;
  const list = state.lists[0];
  list.items = list.items.filter(item => !known.has(watchId(item)) || stars.includes(item.symbol));
  for (const symbol of stars) {
    if (list.items.length >= maxItems) break;
    const found = instruments.find(item => item.symbol === symbol);
    if (found && !contains(list, watchId(found))) list.items.push({ market: found.market, symbol });
  }
}

type Host = {
  read: (key: string) => string | null;
  write: (key: string, value: string) => void;
  listen: (callback: (key: string | null) => void) => () => void;
};
type Listener = (state: WatchState) => void;
function controller(host: Host | undefined) {
  const subscribers = new Set<Listener>();
  let state = emptyWatch();
  let unsubscribe: (() => void) | undefined;
  function publish(next: WatchState) {
    state = next;
    for (const cb of subscribers) cb(state);
  }
  function refresh(key?: string | null) {
    if (!host || state.ephemeral || (key && key !== legacyKey && key !== storageKey)) return;
    try {
      const next = restore(host.read(storageKey));
      const stars = host.read(legacyKey);
      mergeStars(next, key === legacyKey && stars === null ? "[]" : stars);
      if (!activeList(next).items.length) delete next.subscription;
      if (serialize(state) !== serialize(next)) publish(next);
    } catch { publish({ ...state, ephemeral: true }); }
  }
  function save(next: WatchState) {
    // Store a single list ID atomically with its membership. A later switch
    // back to a former list must not silently reactivate a paused subscription.
    if (next.subscription !== next.active || !activeList(next).items.length) delete next.subscription;
    if (host && !state.ephemeral) {
      try {
        const stars = JSON.stringify(fixedStars(next));
        host.write(storageKey, serialize(next));
        if (stars !== JSON.stringify(fixedStars(state))) host.write(legacyKey, stars);
      } catch { next.ephemeral = true; }
    }
    publish(next);
    return "";
  }
  function nameProblem(name: string, except?: string) {
    if (!name) return "Choose a name of 1 to 40 characters without control characters.";
    return state.lists.some(list => list.id !== except && folded(list.name) === folded(name))
      ? "That list name is already in use." : "";
  }
  function toggle(item: WatchItem, id = state.active) {
    if (!item || !validSymbol(item.market, item.symbol)) return "Invalid instrument.";
    const list = state.lists.find(row => row.id === id);
    if (!list) return "Select a list first.";
    const key = watchId(item);
    const remove = contains(list, key);
    if (!remove && list.items.length >= maxItems) return "This list already has 200 instruments.";
    const items = remove ? list.items.filter(other => watchId(other) !== key)
      : [...list.items, { market: item.market, symbol: item.symbol }];
    return save({ ...state, lists: state.lists.map(row => row === list ? { ...row, items } : row) });
  }
  return {
    mount(cb: Listener) {
      if (!subscribers.size) {
        refresh();
        unsubscribe = host?.listen(refresh);
      }
      subscribers.add(cb);
      cb(state);
      return () => {
        subscribers.delete(cb);
        if (!subscribers.size) { unsubscribe?.(); unsubscribe = undefined; }
      };
    },
    create(input: string) {
      const name = cleanName(input);
      const issue = nameProblem(name);
      if (issue) return issue;
      if (state.lists.length >= maxLists) return "You can keep up to 20 lists.";
      const id = "list-" + Array.from(crypto.getRandomValues(new Uint8Array(16)),
        n => n.toString(16).padStart(2, "0")).join("");
      return save({ ...state, active: id, lists: [...state.lists, { id, name, items: [] }] });
    },
    rename(input: string) {
      if (state.active === favorite) return "Favorites has a fixed name.";
      const name = cleanName(input);
      const issue = nameProblem(name, state.active);
      if (issue) return issue;
      return save({ ...state, lists: state.lists.map(row => row.id === state.active ? { ...row, name } : row) });
    },
    removeList() {
      if (state.active === favorite) return "Favorites cannot be deleted.";
      return save({ ...state, active: favorite, lists: state.lists.filter(row => row.id !== state.active) });
    },
    select(id: string) {
      if (!state.lists.some(list => list.id === id)) return "Unknown list.";
      return id === state.active ? "" : save({ ...state, active: id });
    },
    setSubscription(id: string, on: boolean) {
      if (id !== state.active || !activeList(state).items.length || typeof on !== "boolean") return "Select a nonempty list first.";
      const subscription = on ? id : undefined;
      return state.subscription === subscription ? "" : save({ ...state, subscription });
    },
    toggle: (item: WatchItem) => toggle(item),
    star(symbol: string) {
      const asset = instruments.find(item => item.symbol === symbol);
      return asset ? toggle(asset, favorite) : "Unknown desk instrument.";
    },
  };
}

// A single in-tab owner keeps both views synchronized even when persistence
// is denied. No shared state is allocated across server-rendered requests.
let browserBook: ReturnType<typeof controller> | undefined;
export function createWatchlists(host?: Host) {
  if (host || typeof window === "undefined") return controller(host);
  return browserBook ??= controller({
    read: key => localStorage.getItem(key),
    write: (key, value) => localStorage.setItem(key, value),
    listen(callback) {
      const listener = (e: StorageEvent) => callback(e.key);
      window.addEventListener("storage", listener);
      return () => window.removeEventListener("storage", listener);
    },
  });
}
export function watchFavorites(callback: (symbols: string[], ephemeral: boolean) => void) {
  return createWatchlists().mount(state => callback(fixedStars(state), state.ephemeral));
}
export const toggleFavorite = (symbol: string) => createWatchlists().star(symbol);
