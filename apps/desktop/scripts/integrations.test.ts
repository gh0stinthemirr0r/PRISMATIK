import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { destinations, hasSourcePath, marketLink, stocksDesk } from "../src/lib/destinations.ts";
import { contextProviders,contextSchema } from "../src/lib/context.ts";
import { missing,periods,readiness,verified,venue,type Readiness } from "../src/lib/feedPolicy.ts";
import {
  INTEGRATIONS,
  INTEGRATION_CHECKS_ENABLED,
  accessLabel,
  filterIntegrations,
  parseCheckHistory,
} from "../src/lib/integrations.ts";

describe("workspace source guard", () => {
  it("mounts only the market desk and integrations, even on deep links", () => {
    assert.ok(hasSourcePath("/workspace"));
    assert.ok(hasSourcePath("/workspace/integrations"));
    for (const route of [null, "/workspace/equity", "/workspace/equity/[id]", "/workspace/asset/[id]",
      "/workspace/instrument/[id]", "/workspace/integrations/unknown", "/workspace/new-view"]) {
      assert.equal(hasSourcePath(route), false);
    }
    for (const item of destinations) {
      assert.equal(hasSourcePath(item.href.split("?")[0]), ["equity", "crypto", "integrations"].includes(item.id));
    }
  });

  it("routes US stocks to the same desk as crypto with the market and symbol kept distinct", () => {
    assert.equal(stocksDesk, "/workspace?market=stocks&asset=AAPL");
    assert.equal(destinations.find((item) => item.id === "equity")?.href, stocksDesk);
    assert.equal(marketLink({ market: "crypto", symbol: "BTC" }), "/workspace?market=crypto&asset=BTC");
    assert.equal(marketLink({ market: "stocks", symbol: "A&B" }), "/workspace?market=stocks&asset=A%26B");
  });
});

describe("integration directory", () => {
  it("keeps diagnostics disabled and gives every provider distinct, comparable details", () => {
    assert.equal(INTEGRATION_CHECKS_ENABLED, false);
    assert.equal(INTEGRATIONS.length, 21);
    assert.equal(new Set(INTEGRATIONS.map((provider) => provider.id)).size, INTEGRATIONS.length);
    assert.equal(new Set(INTEGRATIONS.map((provider) => provider.code)).size, INTEGRATIONS.length);
    for (const provider of INTEGRATIONS) {
      assert.ok(provider.scope && provider.nextStep && provider.cadence);
      assert.equal(new URL(provider.docsUrl).protocol, "https:");
      assert.equal(accessLabel(provider) === "Public", provider.credentialFields.length === 0);
    }
  });

  it("distinguishes the two price feeds from nineteen isolated contextual offerings", () => {
    const [kraken] = INTEGRATIONS.filter((p) => p.availability === "Public API");
    assert.equal(kraken.id, "kraken");
    assert.deepEqual(kraken.credentialFields, []);
    assert.equal(kraken.probe, undefined);
    assert.match(kraken.scope, /operator policy/);
    const [alpaca] = filterIntegrations("IEX", "Market data", false);
    assert.equal(alpaca.id, "alpaca");
    assert.equal(alpaca.availability, "IEX only");
    assert.equal(alpaca.probe, undefined);
    assert.match(alpaca.nextStep, /Paper keys stay in the local connector/);
    assert.deepEqual(INTEGRATIONS.filter(p=>p.availability==="Context feed").map(p=>p.id),contextProviders);
    assert.equal(contextProviders.length,19);
    for(const id of contextProviders){
      const item=INTEGRATIONS.find(p=>p.id===id)!;
      assert.equal(venue(id),null);
      assert.equal(item.probe,contextSchema[id].metric);
      assert.equal(item.credentialFields.length>0,contextSchema[id].keyed);
      assert.ok(periods[id]>=5);
    }
  });
  it("only unlocks on recent successful observations for this provider",()=>{
    const now=1_800_000_000_000;
    assert.equal(verified("kraken",now),false);
    assert.equal(verified("alpaca",now,{at:now-1,issue:"credentials"}),false);
    assert.equal(verified("kraken",now,{at:now+1}),false);
    assert.equal(verified("kraken",now,{at:now-45_000}),false);
    assert.equal(verified("kraken",now,{at:now-44_999}),true);
    const reading={provider:"coinbase",metric:"BTC-USD spot",unit:"USD",value:45000,observedAt:now,hash:"f".repeat(64)};
    const result={on:false,attempt:now,reading};
    assert.equal(verified("coinbase",now,undefined,result),true);
    assert.equal(verified("fred",now,undefined,result),false);
    assert.equal(verified("coinbase",now,undefined,{...result,issue:"policy"}),false);
    assert.equal(verified("coinbase",now+45_000,undefined,result),false);
    assert.equal(verified("coinbase",now+45_000,undefined,{...result,on:true}),true);
    assert.equal(verified("coinbase",now+300_000,undefined,{...result,on:true}),false);
  });
  it("local configuration is never a positive provider check",()=>{
    const providers=Object.fromEntries(contextProviders.map(id=>[id,{policy:true,credentials:true}])) as Readiness["providers"];
    const info={offline:false,store:true,built:true,providers};
    assert.equal(readiness(info),info);
    assert.equal(readiness({...info,providers:{}}),null);
    assert.equal(missing("fred",info),"");
    assert.equal(verified("fred",Date.now()),false);
    providers.fred.credentials=false;
    assert.match(missing("fred",info),/Key/);
    assert.match(missing("fred",{...info,offline:true}),/Offline/);
    providers.gdelt.policy=false;
    assert.match(missing("gdelt",info),/policy/);
  });

  it("combines category, public access and multi-term search without changing the catalog", () => {
    assert.deepEqual(filterIntegrations("  vInTaGe   FrEd ", "Macro & filings", false).map((p) => p.id), ["fred"]);
    assert.deepEqual(filterIntegrations("", "All", true).map((p) => p.id), ["kraken", "coinbase", "cftc", ...contextProviders.filter(s=>s.startsWith("gdelt")), "bls-cpi"]);
    assert.equal(filterIntegrations("US news", "Information", true).length,7);
    assert.deepEqual(filterIntegrations("spot", "Market data", true).map((p) => p.id), ["kraken","coinbase"]);
    assert.deepEqual(filterIntegrations("positioning", "Macro & filings", true).map((p) => p.id), ["cftc"]);
    assert.deepEqual(filterIntegrations("product", "Market data", true).map((p) => p.id), ["coinbase"]);
    assert.deepEqual(filterIntegrations("xbrl", "Macro & filings", true), []);
    assert.deepEqual(filterIntegrations("IBM", "Broker", false), []);
    assert.deepEqual(filterIntegrations("", "All", false), INTEGRATIONS);
  });
});

describe("stored check history", () => {
  const check = {
    providerId: "fred",
    status: "connected",
    mode: "public",
    connectedAt: "2026-06-25T00:00:00.000Z",
  };

  it("ignores unknown records and drops messages, credentials and untrusted evidence", () => {
    const raw = JSON.stringify({
      fred: { ...check, apiSecret: "never retain", evidence: "untrusted", message: "active" },
      alpaca: { ...check, providerId: "alpaca", mode: "paper" },
      unknown: { ...check, providerId: "unknown" },
      kraken: { ...check, providerId: "kraken", mode: "public" },
    });
    assert.deepEqual(parseCheckHistory(raw), { fred: check });
  });

  it("rejects malformed storage, invalid modes, wrong providers and undated claims", () => {
    for (const raw of [null, "{", "[]", "null", "42", '{"fred":null}']) {
      assert.deepEqual(parseCheckHistory(raw), {});
    }
    for (const change of [
      { mode: "paper" }, { providerId: "coingecko" }, { status: "active" },
      { connectedAt: undefined }, { connectedAt: "2026-02-30T00:00:00.000Z" },
    ]) {
      assert.deepEqual(parseCheckHistory(JSON.stringify({ fred: { ...check, ...change } })), {});
    }
  });
});
