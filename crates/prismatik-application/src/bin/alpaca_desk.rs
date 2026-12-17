//! Read-only local IEX desk. Each line requests one snapshot. Only response
//! metadata and payload hashes are retained under a reviewed source policy.
//! Endpoint contracts: <https://docs.alpaca.markets/us/reference/stocksnapshots-1>
//! and <https://docs.alpaca.markets/us/reference/stockbars>.

#![forbid(unsafe_code)]

#[path = "market_desk/shared.rs"]
mod shared;

use async_trait::async_trait;
use prismatik_application::{ingest::FetchedPayload, PayloadFetcher};
use prismatik_determinism::Clock;
use prismatik_market_data::{
    adapters::alpaca::{AlpacaAdapter, AlpacaError, IexQuery, IEX_SYMBOLS},
    http::{HttpRequest, HttpResponse, HttpTransport, TransportError},
    SourcePolicy,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::sync::{Arc, OnceLock};
use time::{Duration, OffsetDateTime};

const SOURCE: &str = "alpaca-us-stocks";
const ORIGIN: &str = "https://data.alpaca.markets";
const PATHS: &[&str] = &["/v2/stocks/snapshots", "/v2/stocks/bars"];
const INVALID: &str = "Unsupported equity symbol or interval.";
const CREDENTIALS: &str = "Configure the Alpaca market data keys in the local server environment.";
const EMPTY: &str = "Alpaca returned no IEX data for this selection.";

fn status_message(status: u16) -> &'static str {
    match status {
        401 => "Alpaca rejected the API key pair.",
        403 => "Alpaca denied IEX market data access.",
        429 => "Alpaca request limit reached. Retry later.",
        _ => "Alpaca market data unavailable.",
    }
}

fn empty_response(body: &str) -> bool {
    if body.trim().is_empty() {
        return true;
    }
    let Ok(value) = serde_json::from_str::<Value>(body) else {
        return false;
    };
    let data = value.get("bars").unwrap_or(&value);
    data.is_null()
        || data.as_object().is_some_and(|rows| {
            rows.values()
                .all(|item| item.is_null() || item.as_array().is_some_and(Vec::is_empty))
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Selection {
    asset: String,
    interval: u8,
}

#[derive(Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum WatchRequest {
    Discover { symbol: String },
    Watch { symbols: Vec<String> },
}

// Only the fixed-origin, non-redirecting application transport sees these values.
struct Authenticated {
    inner: Arc<dyn HttpTransport>,
    key_id: String,
    secret: String,
}

impl Authenticated {
    fn from_env(inner: Arc<dyn HttpTransport>) -> Result<Self, &'static str> {
        let key = |name| {
            std::env::var(name)
                .ok()
                .filter(|v| {
                    !v.is_empty() && v.len() <= 256 && v.bytes().all(|b| b.is_ascii_graphic())
                })
                .ok_or(CREDENTIALS)
        };
        Ok(Self {
            inner,
            key_id: key("APCA_API_KEY_ID")?,
            secret: key("APCA_API_SECRET_KEY")?,
        })
    }
}

#[async_trait]
impl HttpTransport for Authenticated {
    async fn execute(&self, request: &HttpRequest) -> Result<HttpResponse, TransportError> {
        let mut request = request.clone();
        request
            .headers
            .insert("APCA-API-KEY-ID".into(), self.key_id.clone());
        request
            .headers
            .insert("APCA-API-SECRET-KEY".into(), self.secret.clone());
        self.inner.execute(&request).await
    }
}

#[derive(Deserialize)]
struct Trade {
    #[serde(with = "time::serde::rfc3339")]
    t: OffsetDateTime,
    p: f64,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Snapshot {
    latest_trade: Option<Trade>,
    daily_bar: Option<WireBar>,
}

#[derive(Deserialize)]
struct WireBar {
    #[serde(with = "time::serde::rfc3339")]
    t: OffsetDateTime,
    o: f64,
    h: f64,
    l: f64,
    c: f64,
    v: u64,
}

impl WireBar {
    fn valid(&self, observed: OffsetDateTime) -> bool {
        self.t <= observed
            && self.t >= observed - Duration::days(8)
            && self.l > 0.0
            && self.h.is_finite()
            && (self.l..=self.h).contains(&self.o)
            && (self.l..=self.h).contains(&self.c)
            && self.v < (1 << 53)
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Quote {
    symbol: String,
    price: f64,
    open: f64,
    high: f64,
    low: f64,
    volume: u64,
    event_time: i64,
}

fn quotes(body: &str, observed: OffsetDateTime) -> Option<Vec<Quote>> {
    let result = watch_quotes(body, observed, &IEX_SYMBOLS.map(String::from))?;
    (result.len() == IEX_SYMBOLS.len()).then_some(result)
}

// Some equities have no recent IEX activity. Missing rows stay absent.
// A cross-symbol response or malformed snapshot invalidates the entire batch.
fn watch_quotes(body: &str, observed: OffsetDateTime, symbols: &[String]) -> Option<Vec<Quote>> {
    let mut rows = IexQuery::snapshot_rows::<Option<Snapshot>>(body)?;
    if rows.keys().any(|key| !symbols.contains(key)) {
        return None;
    }
    let mut result = Vec::with_capacity(symbols.len());
    for symbol in symbols {
        let Some(Snapshot {
            daily_bar: Some(bar),
            latest_trade: Some(trade),
        }) = rows.remove(symbol).flatten()
        else {
            continue;
        };
        // Daily aggregates and latest trades have distinct clocks. Never
        // substitute an old daily close for a missing or expired trade.
        if trade.t < observed - Duration::days(7) || bar.t < observed - Duration::days(8) {
            continue;
        }
        if !bar.valid(observed) || trade.t > observed || trade.p <= 0.0 || !trade.p.is_finite() {
            return None;
        }
        result.push(Quote {
            symbol: symbol.clone(),
            price: trade.p,
            open: bar.o,
            high: bar.h,
            low: bar.l,
            volume: bar.v,
            event_time: (trade.t.unix_timestamp_nanos() / 1_000_000) as i64,
        });
    }
    (!result.is_empty()).then_some(result)
}

#[derive(Deserialize)]
struct History {
    bars: BTreeMap<String, Vec<WireBar>>,
}

#[derive(Serialize)]
struct Bar {
    time: i64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: u64,
}

fn bars(body: &str, observed: OffsetDateTime, selection: &Selection) -> Option<Vec<Bar>> {
    let mut history: History = serde_json::from_str(body).ok()?;
    if history.bars.len() != 1 {
        return None;
    }
    let rows = history.bars.remove(&selection.asset)?;
    if rows.is_empty() || rows.len() > 180 {
        return None;
    }
    let mut result = Vec::with_capacity(rows.len());
    for row in rows {
        if !row.valid(observed) || row.t.nanosecond() != 0 || row.t.second() != 0 {
            return None;
        }
        result.push(Bar {
            time: row.t.unix_timestamp(),
            open: row.o,
            high: row.h,
            low: row.l,
            close: row.c,
            volume: row.v,
        });
    }
    result.sort_unstable_by_key(|row| row.time);
    // Preserve session gaps and sparse trading. Reject duplicate or overlapping bars.
    let step = i64::from(selection.interval) * 60;
    if result
        .windows(2)
        .any(|pair| pair[1].time - pair[0].time < step)
    {
        return None;
    }
    Some(result)
}

// Hand the exact body to IngestCommand. The decoded projection leaves this
// process only after policy, governor, append and audit have all succeeded.
struct Fetch<'a, F, T> {
    adapter: &'a AlpacaAdapter,
    query: &'a IexQuery,
    clock: &'a dyn Clock,
    decode: F,
    projection: OnceLock<T>,
    failure: OnceLock<&'static str>,
}

#[async_trait]
impl<F, T> PayloadFetcher for Fetch<'_, F, T>
where
    F: Fn(&str, OffsetDateTime) -> Option<T> + Send + Sync,
    T: Send + Sync,
{
    async fn fetch(&self) -> Result<FetchedPayload, TransportError> {
        let body = self.adapter.fetch_iex(self.query).await.map_err(|error| {
            if let AlpacaError::Status(status) = error {
                let _ = self.failure.set(status_message(status));
            }
            TransportError::Io("IEX request failed".into())
        })?;
        let malformed = || TransportError::Decode("Invalid IEX response".into());
        let data = (self.decode)(&body, self.clock.now()).ok_or_else(|| {
            if empty_response(&body) {
                let _ = self.failure.set(EMPTY);
            }
            malformed()
        })?;
        self.projection.set(data).map_err(|_| malformed())?;
        Ok(FetchedPayload {
            bytes: body.into_bytes(),
            media_type: "application/json".into(),
            event_time: None,
            publication_time: None,
            publisher_record_id: None,
        })
    }
}

async fn read<T: Send + Sync>(
    bridge: &shared::Bridge,
    policy: &SourcePolicy,
    adapter: &AlpacaAdapter,
    query: &IexQuery,
    decode: impl Fn(&str, OffsetDateTime) -> Option<T> + Send + Sync,
) -> Result<(T, shared::Evidence), &'static str> {
    let fetch = Fetch {
        adapter,
        query,
        clock: &*bridge.clock,
        decode,
        projection: OnceLock::new(),
        failure: OnceLock::new(),
    };
    let evidence = bridge
        .ingest(policy, query.path(), &fetch)
        .await
        .map_err(|error| fetch.failure.get().copied().unwrap_or(error))?;
    Ok((
        fetch.projection.into_inner().ok_or("Missing IEX data.")?,
        evidence,
    ))
}

async fn snapshot(
    bridge: &shared::Bridge,
    adapter: &AlpacaAdapter,
    line: &[u8],
) -> Result<Value, &'static str> {
    if line.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err(INVALID);
    }
    if let Ok(request) = serde_json::from_slice::<WatchRequest>(line) {
        // The master asset list lives on a different origin. Discovery here
        // means an exact, data-only lookup on the existing IEX snapshots API.
        let (discover, symbols) = match request {
            WatchRequest::Discover { symbol } => (true, vec![symbol]),
            WatchRequest::Watch { symbols } => (false, symbols),
        };
        let query = IexQuery::watch(&symbols).ok_or(INVALID)?;
        let policy = bridge.policy()?;
        let (quotes, evidence) = read(bridge, &policy, adapter, &query, |body, observed| {
            watch_quotes(body, observed, &symbols)
        })
        .await?;
        let mut result = json!({
            "provider":"Alpaca IEX", "retrievedAt":evidence.observed_at, "evidence":[evidence],
        });
        if discover {
            result["symbols"] = json!(symbols);
        } else {
            result["quotes"] = json!(quotes);
        }
        return Ok(result);
    }
    let selection: Selection = serde_json::from_slice(line).map_err(|_| INVALID)?;
    let start = (bridge.clock.now() - Duration::days(7)).date();
    let history = IexQuery::bars(&selection.asset, selection.interval, start).ok_or(INVALID)?;
    let policy = bridge.policy()?;
    let (quotes, ticker) = read(bridge, &policy, adapter, &IexQuery::snapshots(), quotes).await?;
    let (bars, candles) = read(bridge, &policy, adapter, &history, |body, observed| {
        bars(body, observed, &selection)
    })
    .await?;
    Ok(json!({
        "provider": "Alpaca IEX", "asset": selection.asset, "interval": selection.interval,
        "retrievedAt": candles.observed_at,
        "bars": bars, "quotes": quotes, "evidence": [ticker, candles],
    }))
}

fn main() -> std::io::Result<()> {
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let desk =
        shared::Bridge::new("PRISMATIK_ALPACA_POLICY", SOURCE, ORIGIN, PATHS).and_then(|bridge| {
            let auth = Authenticated::from_env(bridge.transport.clone())?;
            Ok((bridge, AlpacaAdapter::new(Arc::new(auth))))
        });
    shared::serve(|line| {
        let (bridge, adapter) = desk.as_ref().map_err(|error| *error)?;
        runtime.block_on(snapshot(bridge, adapter, line))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use prismatik_determinism::{ContentHash, FrozenClock};
    use prismatik_market_data::http::HttpMethod;
    use std::fs;
    use time::macros::datetime;

    const NOW: OffsetDateTime = datetime!(2026-04-09 16:30 UTC);
    const REQUEST: &[u8] = br#"{"asset":"AAPL","interval":5}"#;

    fn sample_bar(t: &str) -> Value {
        json!({"t": t, "o": 12, "h": 14, "l": 11, "c": 13, "v": 729})
    }

    fn snapshots() -> Value {
        let mut rows = json!({});
        for symbol in IEX_SYMBOLS {
            rows[symbol] = json!({
                "latestTrade":{"p":12.75, "t":"2026-04-09T16:29:30.125987654Z"},
                "dailyBar":sample_bar("2026-04-09T04:00:00Z")
            });
        }
        rows
    }

    #[test]
    fn setup_errors_are_distinct_without_exposing_response_bodies() {
        assert_eq!(status_message(401), "Alpaca rejected the API key pair.");
        assert_eq!(status_message(403), "Alpaca denied IEX market data access.");
        assert_eq!(
            status_message(429),
            "Alpaca request limit reached. Retry later."
        );
        for body in ["{}", r#"{"bars":null}"#, r#"{"bars":{"AAPL":[]}}"#] {
            assert!(empty_response(body));
        }
        assert!(!empty_response(r#"{"message":"untrusted provider text"}"#));
    }

    #[test]
    fn only_fixed_iex_queries_are_representable() {
        for (minutes, timeframe) in [(1, "1Min"), (5, "5Min"), (15, "15Min"), (60, "1Hour")] {
            let query = IexQuery::bars("QQQ", minutes, NOW.date()).unwrap();
            assert_eq!(query.path(), format!("/v2/stocks/bars?symbols=QQQ&timeframe={timeframe}&limit=180&sort=desc&feed=iex&adjustment=raw&start=2026-04-09"));
        }
        assert!(IexQuery::bars("AAPL&feed=sip", 5, NOW.date()).is_none());
        assert!(IexQuery::bars("MSFT", 30, NOW.date()).is_none());
        assert!(serde_json::from_str::<Selection>(
            r#"{"asset":"AAPL","interval":5,"url":"other"}"#
        )
        .is_err());
    }

    #[test]
    fn reject_missing_or_future_trades_and_malformed_bars() {
        let mut data = snapshots();
        data["MSFT"]["latestTrade"]["t"] = json!("2026-04-09T17:00:00Z");
        assert!(quotes(&data.to_string(), NOW).is_none());
        data["MSFT"] = Value::Null;
        assert!(quotes(&data.to_string(), NOW).is_none());

        let selection = serde_json::from_slice(REQUEST).unwrap();
        let row = sample_bar("2026-04-09T16:25:00Z");
        let history = |rows: Value| json!({"bars":{"AAPL":rows}}).to_string();
        assert!(bars(&history(json!([row, row])), NOW, &selection).is_none());
        let mut bad = row.clone();
        bad["h"] = json!(10);
        assert!(bars(&history(json!([bad])), NOW, &selection).is_none());
        assert!(bars(&history(json!(vec![row; 181])), NOW, &selection).is_none());
    }

    struct OfflineTransport;

    #[async_trait]
    impl HttpTransport for OfflineTransport {
        async fn execute(&self, request: &HttpRequest) -> Result<HttpResponse, TransportError> {
            assert_eq!(request.method, HttpMethod::Get);
            assert_eq!(request.headers["APCA-API-KEY-ID"], "offline-id");
            assert_eq!(request.headers["APCA-API-SECRET-KEY"], "offline-secret");
            let body = match request.path.as_str() {
                "/v2/stocks/snapshots?symbols=AMD&feed=iex" => json!({"AMD":snapshots()["MSFT"]}),
                "/v2/stocks/snapshots?symbols=BRK.B,AMD,VOID&feed=iex" => json!({
                    "AMD":snapshots()["MSFT"],"BRK.B":snapshots()["AAPL"],"VOID":null
                }),
                "/v2/stocks/snapshots?symbols=AAPL,MSFT,NVDA,TSLA,SPY,QQQ&feed=iex" => snapshots(),
                "/v2/stocks/bars?symbols=AAPL&timeframe=5Min&limit=180&sort=desc&feed=iex&adjustment=raw&start=2026-04-02" => {
                    json!({"bars":{"AAPL":[
                        sample_bar("2026-04-09T16:25:00Z"),
                        sample_bar("2026-04-08T19:55:00Z")
                    ]}})
                },
                _ => panic!("unexpected market endpoint"),
            };
            Ok(HttpResponse {
                status: 200,
                headers: Default::default(),
                body: body.to_string(),
            })
        }
    }

    fn fixture(
        root: &tempfile::TempDir,
    ) -> (shared::Bridge, AlpacaAdapter, std::path::PathBuf, Value) {
        let policy = root.path().join("review.json");
        let review = json!({
            "sourceId": SOURCE, "version": 1, "termsOwner": "offline test",
            "reviewReference": "unit test only", "reviewedAt":"2026-04-01T00:00:00Z",
            "validFrom":"2026-04-01T00:00:00Z", "validUntil":"2026-05-01T00:00:00Z",
            "acquisition":"api", "retention":"metadata_only", "redistribution":"prohibited"
        });
        fs::write(&policy, review.to_string()).unwrap();
        let bridge = shared::Bridge::open(
            Arc::new(FrozenClock::new(NOW)),
            Arc::new(OfflineTransport),
            policy.clone(),
            SOURCE,
            ORIGIN,
            root.path(),
        )
        .unwrap();
        let adapter = AlpacaAdapter::new(Arc::new(Authenticated {
            inner: bridge.transport.clone(),
            key_id: "offline-id".into(),
            secret: "offline-secret".into(),
        }));
        (bridge, adapter, policy, review)
    }

    #[test]
    fn stock_watch_is_bounded_and_strictly_bound_to_requested_symbols() {
        for bad in [
            "",
            "amd",
            "ＡＭＤ",
            "ABCDEF",
            "A.BB",
            "AMD&feed=sip",
            "BRK/B",
            "AMD,QQQ",
        ] {
            assert!(IexQuery::watch(&[bad.into()]).is_none(), "{bad}");
        }
        assert!(IexQuery::watch(&[]).is_none());
        assert!(IexQuery::watch(&["AMD".into(), "AMD".into()]).is_none());
        let symbols: Vec<_> = ('A'..='U').map(|ch| ch.to_string()).collect();
        assert!(IexQuery::watch(&symbols[..20]).is_some());
        assert!(IexQuery::watch(&symbols).is_none());
        assert!(IexQuery::bars("AMD", 5, NOW.date()).is_none());
        let mut row = snapshots()["AAPL"].clone();
        let requested = ["AMD".into()];
        for unexpected in [
            json!({"AAPL":row}).to_string(),
            format!(r#"{{"AMD":{row},"AMD":{row}}}"#),
            json!({"AMD":row,"SPY":null}).to_string(),
        ] {
            assert!(watch_quotes(&unexpected, NOW, &requested).is_none());
        }
        row["latestTrade"]["t"] = json!("2026-04-09T17:00:00Z");
        assert!(watch_quotes(&json!({"AMD":row}).to_string(), NOW, &requested).is_none());
    }

    #[tokio::test]
    async fn lookup_and_partial_batch_are_governed_iex_snapshots_only() {
        let root = tempfile::tempdir().unwrap();
        let (bridge, adapter, policy, _) = fixture(&root);
        for invalid in [
            r#"{"action":"watch","symbols":["AMD"],"interval":5}"#,
            r#"{"action":"discover","symbol":"AMD","feed":"sip"}"#,
            r#"{"action":"discover","symbol":"AMD,MSFT"}"#,
            r#"{"action":"watch","symbols":["AMD","AMD"]}"#,
            r#"{"asset":"AMD","interval":5}"#,
        ] {
            assert!(
                snapshot(&bridge, &adapter, invalid.as_bytes())
                    .await
                    .is_err(),
                "{invalid}"
            );
        }
        let discover = br#"{"action":"discover","symbol":"AMD"}"#;
        let catalog = snapshot(&bridge, &adapter, discover).await.unwrap();
        assert_eq!(catalog["provider"], "Alpaca IEX");
        assert_eq!(catalog["retrievedAt"], NOW.unix_timestamp() * 1000);
        assert_eq!(catalog["symbols"], json!(["AMD"]));
        assert!(catalog.get("quotes").is_none() && catalog.get("bars").is_none());
        assert_eq!(
            catalog["evidence"][0]["path"],
            "/v2/stocks/snapshots?symbols=AMD&feed=iex"
        );
        let watch = br#"{"action":"watch","symbols":["BRK.B","AMD","VOID"]}"#;
        let batch = snapshot(&bridge, &adapter, watch).await.unwrap();
        assert_eq!(batch["quotes"].as_array().unwrap().len(), 2);
        assert_eq!(batch["quotes"][0]["symbol"], "BRK.B");
        assert_eq!(batch["quotes"][1]["symbol"], "AMD");
        assert_eq!(
            batch["quotes"][1]["eventTime"],
            NOW.unix_timestamp() * 1000 - 29875
        );
        assert!(batch.get("bars").is_none() && batch.get("asset").is_none());
        assert!(snapshot(&bridge, &adapter, watch)
            .await
            .unwrap_err()
            .contains("budget"));
        fs::write(policy, "{}").unwrap();
        assert!(snapshot(&bridge, &adapter, discover)
            .await
            .unwrap_err()
            .contains("policy"));
        let store = root.path().join(SOURCE);
        let ledger = fs::read_to_string(store.join("observations.jsonl")).unwrap();
        assert_eq!(ledger.lines().count(), 2);
        assert!(!ledger.contains("offline-secret") && !ledger.contains("latestTrade"));
        assert_eq!(fs::read_dir(store.join("payloads")).unwrap().count(), 0);
    }

    #[tokio::test]
    async fn offline_round_trip_sorts_bars_and_persists_only_metadata() {
        let root = tempfile::tempdir().unwrap();
        let (bridge, adapter, policy, review) = fixture(&root);
        let value = snapshot(&bridge, &adapter, REQUEST).await.unwrap();
        assert_eq!(value["provider"], "Alpaca IEX");
        assert_eq!(value["asset"], "AAPL");
        assert_eq!(value["interval"], 5);
        assert_eq!(value["retrievedAt"], NOW.unix_timestamp() * 1000);
        assert_eq!(value["quotes"].as_array().unwrap().len(), 6);
        assert_eq!(value["quotes"][0]["price"], 12.75);
        assert_eq!(
            value["quotes"][0]["eventTime"],
            NOW.unix_timestamp() * 1000 - 29875
        );
        assert_eq!(
            value["bars"][0]["time"],
            datetime!(2026-04-08 19:55 UTC).unix_timestamp()
        );
        assert_eq!(
            value["evidence"][0]["hash"],
            hex::encode(ContentHash::from_bytes(snapshots().to_string().as_bytes()).as_slice())
        );
        assert!(!value.to_string().contains("offline-secret"));

        let store = root.path().join(SOURCE);
        let ledger = fs::read_to_string(store.join("observations.jsonl")).unwrap();
        assert_eq!(ledger.lines().count(), 2);
        assert!(!ledger.contains("offline-secret") && !ledger.contains("latestTrade"));
        assert_eq!(fs::read_dir(store.join("payloads")).unwrap().count(), 0);

        let mut expired = review;
        expired["validUntil"] = json!("2026-04-09T16:30:00Z");
        fs::write(policy, expired.to_string()).unwrap();
        assert!(snapshot(&bridge, &adapter, REQUEST)
            .await
            .unwrap_err()
            .contains("policy"));
    }
}
