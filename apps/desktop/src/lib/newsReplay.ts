import { contextSchema, isNews, readContext, type ContextReading, type NewsId } from "./context.ts";
import { advanceMark,advanceEquity, attention,emptyStudy, type Study } from "./newsStudy.ts";
import type {NewsEvent} from "./newsReactions.ts";

const maxBytes = 2 * 1024 * 1024;
const maxRows = 10_000;
const tickerFields = ["source", "observedAt", "price"];
const equityFields = [...tickerFields,"eventTime"];
const attentionFields = ["source", "observedAt", "asOf", "value", "coverage"];

function exact(row: object, fields: string[]) {
  return Object.keys(row).length === fields.length && fields.every(key => Object.hasOwn(row, key));
}

// JSON.parse keeps only the last occurrence of a property. Each colon outside
// a string in a syntactically valid file must correspond to one retained field.
// This also catches repeated escaped keys in the nested coverage object.
export function keyCount(text: string) {
  let quoted = false, count = 0;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted && ch === "\\") i++;
    else if (ch === '"') quoted = !quoted;
    else if (!quoted && ch === ":") count++;
  }
  return count;
}

export type ImportedNews="gdelt"|"finnhub"|"alpha-vantage";
export async function replayFile(buffer: ArrayBuffer, now: number,topic:NewsId="gdelt",source:ImportedNews="gdelt"): Promise<{study: Study; hash: string; rows: number;events:NewsEvent[]}> {
  if (!isNews(topic)||!["gdelt","finnhub","alpha-vantage"].includes(source))throw Error("Unknown news series.");
  const series=source==="gdelt"?topic:topic.replace("gdelt",source)+(topic==="gdelt"?"-btc":"");
  if (!Number.isSafeInteger(now) || now <= 0 || now > 8_640_000_000_000_000) throw Error("Invalid replay cutoff.");
  if (!(buffer instanceof ArrayBuffer) || !buffer.byteLength || buffer.byteLength > maxBytes) {
    throw Error("Choose a nonempty file of at most 2 MiB.");
  }
  let text: string;
  let rows: unknown;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    rows = JSON.parse(text);
  } catch { throw Error("Expected a UTF-8 JSON file."); }
  if (!Array.isArray(rows) || !rows.length || rows.length > maxRows) {
    throw Error("Expected a JSON array of 1 to 10,000 observations.");
  }

  // This digest identifies the supplied file, not any provider's response.
  const digest = await crypto.subtle.digest("SHA-256", buffer);
  const hash = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, "0")).join("");
  let study = emptyStudy();
  const events:NewsEvent[]=[];
  let news: ContextReading | undefined;
  let last = 0, fields = 0;
  for (const [i, row] of rows.entries()) {
    const label = "Row " + (i + 1);
    if (!row || typeof row !== "object" || Array.isArray(row)) throw Error(label + " must be an observation.");
    const at = row.observedAt;
    if (!Number.isSafeInteger(at) || at <= last || at > now) {
      throw Error(label + " needs an increasing UTC millisecond timestamp at or before the cutoff.");
    }
    last = at;
    if (row.source === series && exact(row, attentionFields)) {
      const { metric, unit } = contextSchema[topic];
      // Validate freshness against the recorded observation time. The real
      // cutoff above only bounds the file, never the age of an earlier signal.
      const current = readContext({
        provider: topic, observedAt: at, hash, metric, unit,
        asOf: row.asOf, value: row.value, coverage: row.coverage,
      }, topic, at);
      if (!current?.coverage) throw Error(label + " has invalid news coverage or timing.");
      fields += attentionFields.length + Object.keys(current.coverage).length;
      news = current;
      const signal=attention(news,at);
      if(signal)events.push({topic,at:signal.bin,observedAt:at,hash,ratio:signal.ratio});
    } else if (topic==="gdelt" && row.source === "kraken" && exact(row, tickerFields)) {
      if (!Number.isFinite(row.price) || row.price <= 0) throw Error(label + " needs a positive BTC price.");
      fields += tickerFields.length;
      study = advanceMark(study, news, { at, price: row.price, hash }, at);
    } else if(topic!=="gdelt" && row.source==="alpaca-iex-spy" && exact(row,equityFields)){
      if(!Number.isFinite(row.price)||row.price<=0||!Number.isSafeInteger(row.eventTime)||row.eventTime<=0||row.eventTime>at)throw Error(label+" needs a positive SPY price and valid trade time.");
      fields+=equityFields.length;
      study=advanceEquity(study,news,{at,price:row.price,hash},row.eventTime,at);
    } else {
      throw Error(label + " contains unsupported fields or a different source. Expected "+series+" and "+(topic==="gdelt"?"kraken":"alpaca-iex-spy")+".");
    }
  }
  if (keyCount(text) !== fields) throw Error("Duplicate fields are not allowed.");
  return { study, hash, rows: rows.length, events };
}
