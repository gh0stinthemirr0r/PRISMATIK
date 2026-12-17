/** Header display only. This preference is independent of market and ledger time. */
export type ClockMode = "local" | "utc" | "alternate";
export const clockKey = "prismatik:clock:v1";

// Anchor to wall-clock boundaries so background tabs and navigation don't drift.
export function shownZone(mode: ClockMode, ms: number): "local" | "utc" {
  if (mode !== "alternate") return mode;
  return Math.floor(ms / 5000) % 2 === 0 ? "local" : "utc";
}

/** Omit the zone to follow the device. Resolve the abbreviation and offset at
 * the requested instant so a seasonal clock change needs no manual update. */
export function clockFormatter(timeZone?: string) {
  const local = new Intl.DateTimeFormat("en-US", {
    timeZone, hourCycle: "h23", hour: "2-digit", minute: "2-digit", second: "2-digit", timeZoneName: "short",
  });
  const zone = local.resolvedOptions().timeZone;
  const offset = new Intl.DateTimeFormat("en-US", { timeZone: zone, timeZoneName: "longOffset" });
  return (ms: number) => {
    const parts = local.formatToParts(ms);
    const field = (key: string) => parts.find(part => part.type === key)?.value ?? "";
    const raw = offset.formatToParts(ms).find(part => part.type === "timeZoneName")?.value ?? "";
    const time = [field("hour"), field("minute"), field("second")].join(":");
    const abbreviation = zone === "UTC" ? "UTC" : field("timeZoneName");
    return { time, abbreviation, zone, offset: raw === "GMT" ? "UTC+00:00" : raw.replace(/^GMT/, "UTC") };
  };
}

export function clockPreference(host: Window, update: (mode: ClockMode) => void) {
  function restore() {
    try {
      const mode = host.localStorage.getItem(clockKey);
      update(mode === "utc" || mode === "alternate" ? mode : "local");
    } catch { /* The current in-memory selection still works when storage is blocked. */ }
  }
  function sync(event: StorageEvent) {
    if (event.key === clockKey || event.key === null) restore();
  }
  restore();
  host.addEventListener("storage", sync);
  return {
    select(mode: ClockMode) {
      update(mode);
      try { host.localStorage.setItem(clockKey, mode); } catch { /* Session only. */ }
    },
    destroy() { host.removeEventListener("storage", sync); },
  };
}
