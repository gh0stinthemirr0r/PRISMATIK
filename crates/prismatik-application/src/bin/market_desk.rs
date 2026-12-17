//! Local NDJSON bridge for a read-only, operator-authorized Kraken market desk.

#![forbid(unsafe_code)]

#[path = "market_desk/shared.rs"]
mod shared;
#[cfg(test)]
#[path = "market_desk/kraken_tests.rs"]
mod tests;

use async_trait::async_trait;
use prismatik_application::{ingest::FetchedPayload, PayloadFetcher};
use prismatik_determinism::Clock;
use prismatik_market_data::adapters::kraken::{
    KrakenAdapter, KrakenData, KrakenDirectory, KrakenQuery, ORIGIN, SOURCE,
};
use prismatik_market_data::http::TransportError;
use prismatik_market_data::SourcePolicy;
use serde::Deserialize;
use serde_json::{json, Value};
use shared::{Bridge, Evidence};
use std::sync::OnceLock;
use time::OffsetDateTime;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Request {
    asset: String,
    interval: u8,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum WatchRequest {
    Discover {},
    Watch { symbols: Vec<String> },
}

struct Directory {
    rows: KrakenDirectory,
    policy: SourcePolicy,
    observed_at: i64,
}

struct Fetch<'a> {
    adapter: &'a KrakenAdapter,
    clock: &'a dyn Clock,
    query: &'a KrakenQuery,
    data: OnceLock<KrakenData>,
}

#[async_trait]
impl PayloadFetcher for Fetch<'_> {
    async fn fetch(&self) -> Result<FetchedPayload, TransportError> {
        let body = self.adapter.fetch(self.query).await?;
        let invalid = || TransportError::Decode("Invalid Kraken snapshot".into());
        let data = self
            .query
            .decode(&body, self.clock.now())
            .ok_or_else(invalid)?;
        let event_time = match &data {
            KrakenData::Bars(bars) => bars
                .last()
                .and_then(|b| OffsetDateTime::from_unix_timestamp(b.time).ok()),
            KrakenData::Quotes(_) | KrakenData::Directory(_) => None,
        };
        self.data.set(data).map_err(|_| invalid())?;
        Ok(FetchedPayload {
            bytes: body.into_bytes(),
            media_type: "application/json".into(),
            event_time,
            publication_time: None,
            publisher_record_id: None,
        })
    }
}

async fn acquire(
    bridge: &Bridge,
    policy: &SourcePolicy,
    query: KrakenQuery,
) -> Result<(KrakenData, Evidence), &'static str> {
    let adapter = KrakenAdapter::new(bridge.transport.clone(), bridge.clock.clone(), policy)
        .ok_or("Kraken source policy unavailable.")?;
    let fetch = Fetch {
        adapter: &adapter,
        clock: bridge.clock.as_ref(),
        query: &query,
        data: OnceLock::new(),
    };
    let evidence = bridge.ingest(policy, query.path(), &fetch).await?;
    Ok((
        fetch
            .data
            .into_inner()
            .ok_or("No provider data received.")?,
        evidence,
    ))
}

async fn snapshot(bridge: &Bridge, line: &[u8]) -> Result<Value, &'static str> {
    let request: Request = serde_json::from_slice(line).map_err(|_| "Invalid market request.")?;
    let query = KrakenQuery::ohlc(&request.asset, request.interval)
        .ok_or("Unsupported symbol or interval.")?;
    let policy = bridge.policy()?;
    let (KrakenData::Quotes(quotes), ticker) =
        acquire(bridge, &policy, KrakenQuery::ticker()).await?
    else {
        return Err("Ticker unavailable.");
    };
    let (KrakenData::Bars(bars), candles) = acquire(bridge, &policy, query).await? else {
        return Err("Candles unavailable.");
    };
    Ok(json!({
        "provider":"Kraken", "retrievedAt": candles.observed_at,
        "asset":request.asset, "interval":request.interval,
        "bars":bars, "quotes":quotes, "evidence":[ticker,candles],
    }))
}

async fn command(
    bridge: &Bridge,
    directory: &mut Option<Directory>,
    line: &[u8],
) -> Result<Value, &'static str> {
    const REQUIRED: &str = "Kraken directory required";
    if line.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err("Invalid market request.");
    }
    let Ok(request) = serde_json::from_slice::<WatchRequest>(line) else {
        return snapshot(bridge, line).await;
    };
    // Invalidate on refresh failure or a lost review. Never fall back to a
    // user-supplied ticker spelling or retain any quotes across requests.
    if matches!(request, WatchRequest::Discover {}) {
        *directory = None;
    }
    let policy = bridge.policy().inspect_err(|_| *directory = None)?;
    match request {
        WatchRequest::Discover {} => {
            let (KrakenData::Directory(rows), evidence) =
                acquire(bridge, &policy, KrakenQuery::discover()).await?
            else {
                return Err(REQUIRED);
            };
            let result = json!({
                "provider":"Kraken", "retrievedAt":evidence.observed_at,
                "symbols":rows.symbols(), "evidence":[evidence],
            });
            *directory = Some(Directory {
                rows,
                policy,
                observed_at: evidence.observed_at,
            });
            Ok(result)
        },
        WatchRequest::Watch { symbols } => {
            let current = directory.as_ref().ok_or(REQUIRED)?;
            let now = bridge.clock.now().unix_timestamp_nanos() / 1_000_000;
            if current.policy != policy
                || !(0..86_400_000).contains(&(now - i128::from(current.observed_at)))
            {
                *directory = None;
                return Err(REQUIRED);
            }
            let query = current
                .rows
                .watch(&symbols)
                .ok_or("Unsupported watch symbols.")?;
            let (KrakenData::Quotes(quotes), evidence) = acquire(bridge, &policy, query).await?
            else {
                return Err("Ticker unavailable.");
            };
            Ok(json!({
                "provider":"Kraken", "retrievedAt":evidence.observed_at,
                "quotes":quotes, "evidence":[evidence],
            }))
        },
    }
}

fn main() -> std::io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let bridge = Bridge::new(
        "PRISMATIK_KRAKEN_POLICY",
        SOURCE,
        ORIGIN,
        &["/0/public/Ticker", "/0/public/OHLC", "/0/public/AssetPairs"],
    );
    let mut directory = None;
    shared::serve(|line| {
        runtime.block_on(command(
            bridge.as_ref().map_err(|e| *e)?,
            &mut directory,
            line,
        ))
    })
}
