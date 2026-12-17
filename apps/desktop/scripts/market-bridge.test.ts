import assert from "node:assert/strict";
import { mkdtemp, rmdir } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createServer, type RequestListener } from "node:http";
import { once } from "node:events";
import { test } from "node:test";
import { marketBridge } from "../market-bridge.ts";
import type { ViteDevServer } from "vite";

// Isolated test worker. No provider policy, secret, or real connector is used.
test("market desk accepts only the local UI and fixed market selections", async t => {
  const root = await mkdtemp(join(tmpdir(), "prismatik-market-test-"));
  process.env.USERPROFILE = process.env.HOME = root;
  assert.equal(homedir(),root);
  t.after(() => rmdir(root));
  delete process.env.PRISMATIK_KRAKEN_POLICY;
  delete process.env.PRISMATIK_MARKET_STORE;
  process.env.PRISMATIK_OFFLINE = "0";
  const httpServer = createServer();
  const install = marketBridge().configureServer;
  assert.equal(typeof install, "function");
  if(typeof install !== "function") throw new Error("Missing market bridge");
  const server = {
    httpServer,
    middlewares: {use(handler: RequestListener) { httpServer.on("request", handler); }},
  };
  await install.call({} as never, server as unknown as ViteDevServer);
  httpServer.listen(0,"127.0.0.1");
  await once(httpServer,"listening");
  t.after(()=>httpServer.close());
  const address = httpServer.address();
  assert.ok(address && typeof address !== "string");
  const origin = "http://127.0.0.1:" + address.port;
  const headers = {origin,"X-Prismatik-Desk":"1"};
  const request = (path:string,options:RequestInit={})=>fetch(origin+"/__market/"+path,
    {method:"POST",headers,...options});
  const crypto = "crypto/BTC/5";
  assert.equal((await request(crypto,{method:"GET"})).status,403);
  assert.equal((await request(crypto,{headers:{origin}})).status,403);
  assert.equal((await request(crypto,{headers:{...headers,origin:"https://example.invalid"}})).status,403);
  assert.equal((await request(crypto,{body:"arbitrary input"})).status,403);
  for (const path of ["crypto/AAPL/5","stocks/BTC/5","crypto/BTC/3","crypto/BTC/5?other=1"]) {
    assert.equal((await request(path)).status,400);
  }
  const blocked = await request(crypto);
  assert.equal(blocked.status,503);
  assert.equal(blocked.headers.get("cache-control"),"no-store");
  assert.deepEqual(await blocked.json(),{error:"policy"});
  const setup = await (await request("setup/alpaca")).json();
  assert.deepEqual(Object.keys(setup).sort(),["built","session"]);
  assert.ok(Object.values(setup).every(v=>typeof v==="boolean"));
  process.env.PRISMATIK_OFFLINE = "1";
  for(const path of [crypto,"stocks/AAPL/1","setup/alpaca"]) {
    assert.deepEqual(await (await request(path)).json(),{error:"offline"});
  }
});
