//! Offline-only protocol fixtures. No test creates a live transport.

use super::*;
use prismatik_application::FileObservationStore;
use prismatik_determinism::FrozenClock;
use prismatik_market_data::http::{HttpMethod, HttpRequest, HttpResponse, HttpTransport};
use std::sync::atomic::{AtomicUsize, Ordering};
use std::sync::Arc;

const BUCKET: i64 = 978307200;
const REQUEST: &[u8] = br#"{"asset":"BTC","interval":5}"#;

fn at(seconds: i64) -> OffsetDateTime {
    OffsetDateTime::from_unix_timestamp(seconds).unwrap()
}

fn review() -> Value {
    json!({
        "sourceId": SOURCE, "version": 1,
        "termsOwner": "fixture", "reviewReference": "offline-test-only",
        "reviewedAt": "2000-12-31T00:00:00Z", "validFrom": "2001-01-01T00:00:00Z",
        "validUntil": "2001-01-02T00:00:00Z", "acquisition": "api",
        "retention": "metadata_only", "redistribution": "prohibited",
    })
}

fn ticks() -> Value {
    let mut payload = json!({"error": [], "result": {}});
    for pair in ["LINKUSD", "XETHZUSD", "SOLUSD", "XXBTZUSD", "AVAXUSD"] {
        payload["result"][pair] = json!({
            "c": ["11.1", "0.1"], "o": "10", "h": ["12", "13"],
            "l": ["10", "9"], "v": ["0.5", "33.3"],
        });
    }
    payload
}

fn directory() -> Value {
    let mut data = json!({"error": [], "result": {}});
    for (key, raw, base) in [
        ("XXBTZUSD", "XBT", "XXBT"),
        ("XDGUSD", "XDG", "XXDG"),
        ("ADAUSD", "ADA", "ADA"),
        ("1INCHUSD", "1INCH", "1INCH"),
        ("SLOWUSD", "SLOW", "SLOW"),
        ("BADUSD", "BAD", "BAD"),
        ("CROSSUSD", "CROSS", "CROSS"),
        ("OTHERUSD", "OTHER", "OTHER"),
        ("X&YUSD", "X&Y", "X&Y"),
        ("MISMATCHUSD", "FOO", "FOO"),
    ] {
        data["result"][key] = json!({
            "wsname":format!("{raw}/USD"),"altname":format!("{raw}USD"),
            "aclass_base":"currency","aclass_quote":"currency","base":base,
            "quote":"ZUSD","status":"online","ignored":"not-for-output",
        });
    }
    data["result"]["SLOWUSD"]["status"] = json!("cancel_only");
    data["result"]["BADUSD"]["altname"] = json!("ADAUSD&bad");
    data["result"]["CROSSUSD"]["wsname"] = json!("CROSS/EUR");
    data["result"]["OTHERUSD"]["aclass_base"] = json!("tokenized_asset");
    data
}

fn candles() -> Value {
    let rows: Vec<_> = (0..241)
        .rev()
        .map(|i| {
            json!([
                BUCKET - i * 300,
                "10.2",
                "11.5",
                "9.1",
                "11.1",
                "10.8",
                "0.1",
                1
            ])
        })
        .collect();
    json!({"error": [], "result": {"XXBTZUSD": rows, "last": BUCKET}})
}

#[derive(Default)]
struct Fake(AtomicUsize);

#[async_trait]
impl HttpTransport for Fake {
    async fn execute(&self, req: &HttpRequest) -> Result<HttpResponse, TransportError> {
        assert_eq!(req.method, HttpMethod::Get);
        assert!(req.headers.is_empty() && req.query.is_empty());
        self.0.fetch_add(1, Ordering::Relaxed);
        let body = match req.path.as_str() {
            "/0/public/AssetPairs" => directory(),
            "/0/public/Ticker?pair=XDGUSD,ADAUSD,XBTUSD" => {
                let q = ticks()["result"]["SOLUSD"].clone();
                json!({"error":[],"result":{"XXBTZUSD":q,"ADAUSD":q,"XDGUSD":q}})
            },
            "/0/public/Ticker?pair=XBTUSD,ETHUSD,SOLUSD,LINKUSD,AVAXUSD" => ticks(),
            "/0/public/OHLC?pair=XBTUSD&interval=5" => candles(),
            _ => panic!("unexpected provider request"),
        };
        Ok(HttpResponse {
            status: 200,
            body: body.to_string(),
            headers: Default::default(),
        })
    }
}

#[tokio::test]
async fn directory_and_watch_have_separate_metadata_and_share_the_existing_budget() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    let bridge = open(&dir, &fake, review()).unwrap();
    let mut cache = None;
    let watch = br#"{"action":"watch","symbols":["DOGE","ADA","BTC"]}"#;
    assert_eq!(
        command(&bridge, &mut cache, watch).await.unwrap_err(),
        "Kraken directory required"
    );
    let catalog = command(&bridge, &mut cache, br#"{"action":"discover"}"#)
        .await
        .unwrap();
    assert_eq!(catalog["symbols"], json!(["1INCH", "ADA", "BTC", "DOGE"]));
    assert_eq!(catalog["evidence"][0]["path"], "/0/public/AssetPairs");
    assert!(!catalog.to_string().contains("not-for-output"));
    assert!(catalog.get("quotes").is_none());
    let result = command(&bridge, &mut cache, watch).await.unwrap();
    assert_eq!(result["quotes"][0]["symbol"], "DOGE");
    assert_eq!(result["quotes"][1]["symbol"], "ADA");
    assert_eq!(result["quotes"][2]["symbol"], "BTC");
    assert_eq!(
        result["evidence"][0]["path"],
        "/0/public/Ticker?pair=XDGUSD,ADAUSD,XBTUSD"
    );
    assert!(result.get("bars").is_none() && result.get("asset").is_none());
    assert!(command(&bridge, &mut cache, watch)
        .await
        .unwrap_err()
        .contains("budget"));
    assert_eq!(fake.0.load(Ordering::Relaxed), 2);
    drop(bridge);
    let store = FileObservationStore::open(dir.path().join(SOURCE)).unwrap();
    let records = store.iter().unwrap();
    assert_eq!(records.len(), 2);
    for (record, answer) in records.iter().zip([catalog, result]) {
        assert_eq!(answer["provider"], "Kraken");
        assert_eq!(answer["retrievedAt"], (BUCKET + 1) * 1000);
        assert_eq!(answer["evidence"][0]["observedAt"], answer["retrievedAt"]);
        assert_eq!(
            answer["evidence"][0]["hash"],
            hex::encode(record.payload_hash().as_slice())
        );
        assert!(store
            .read_payload(&record.payload_hash())
            .unwrap()
            .is_none());
    }
}

#[tokio::test]
async fn stale_or_revoked_directory_and_bad_inputs_do_not_make_requests() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    let bridge = open(&dir, &fake, review()).unwrap();
    let mut cache = None;
    let discover = br#"{"action":"discover"}"#;
    let watch = br#"{"action":"watch","symbols":["BTC"]}"#;
    command(&bridge, &mut cache, discover).await.unwrap();
    for line in [
        r#"{"action":"discover","symbol":"XBT"}"#,
        r#"{"action":"watch","symbols":[]}"#,
        r#"{"action":"watch","symbols":["ADA","ADA"]}"#,
        r#"{"action":"watch","symbols":["XBT"]}"#,
        r#"{"action":"watch","symbols":["XDG"]}"#,
        r#"{"action":"watch","symbols":["BTC&pair=XDGUSD"]}"#,
        r#"{"action":"watch","symbols":["ADA"],"interval":5}"#,
        r#"{"asset":"ADA","interval":5}"#,
        r#"{"action":"watch","symbols":["SLOW"]}"#,
        r#"{"action":"watch","symbols":["btc"]}"#,
    ] {
        assert!(
            command(&bridge, &mut cache, line.as_bytes()).await.is_err(),
            "{line}"
        );
    }
    cache.as_mut().unwrap().observed_at -= 86_400_000;
    assert_eq!(
        command(&bridge, &mut cache, watch).await.unwrap_err(),
        "Kraken directory required"
    );
    assert!(cache.is_none());
    command(&bridge, &mut cache, discover).await.unwrap();
    let mut changed = review();
    changed["version"] = json!(2);
    std::fs::write(dir.path().join("policy.json"), changed.to_string()).unwrap();
    assert_eq!(
        command(&bridge, &mut cache, watch).await.unwrap_err(),
        "Kraken directory required"
    );
    assert!(cache.is_none());
    std::fs::write(dir.path().join("policy.json"), "{}").unwrap();
    assert!(command(&bridge, &mut cache, discover)
        .await
        .unwrap_err()
        .contains("policy"));
    assert_eq!(fake.0.load(Ordering::Relaxed), 2);
}

#[test]
fn watch_batch_limit_and_response_identity_are_strict() {
    let mut data = directory();
    let symbols: Vec<_> = (0..21).map(|i| format!("COIN{i}")).collect();
    for symbol in &symbols {
        data["result"][format!("{symbol}USD")] = json!({
            "wsname":format!("{symbol}/USD"),"altname":format!("{symbol}USD"),
            "aclass_base":"currency","aclass_quote":"currency","base":symbol,
            "quote":"ZUSD","status":"online",
        });
    }
    let now = at(BUCKET + 1);
    let Some(KrakenData::Directory(rows)) = KrakenQuery::discover().decode(&data.to_string(), now)
    else {
        panic!("fixture must be accepted");
    };
    assert!(rows.watch(&symbols).is_none());
    assert!(rows.watch(&symbols[..20]).is_some());
    let query = rows.watch(&["ADA".into()]).unwrap();
    let quote = ticks()["result"]["SOLUSD"].clone();
    for payload in [
        json!({"error":[],"result":{"SOLUSD":quote}}).to_string(),
        json!({"error":[],"result":{"ADAUSD":quote,"XDGUSD":quote}}).to_string(),
        format!(r#"{{"error":[],"result":{{"ADAUSD":{quote},"ADAUSD":{quote}}}}}"#),
    ] {
        assert!(query.decode(&payload, now).is_none());
    }
}

fn open(dir: &tempfile::TempDir, fake: &Arc<Fake>, policy: Value) -> Result<Bridge, &'static str> {
    let file = dir.path().join("policy.json");
    std::fs::write(&file, policy.to_string()).unwrap();
    Bridge::open(
        Arc::new(FrozenClock::new(at(BUCKET + 1))),
        fake.clone(),
        file,
        SOURCE,
        ORIGIN,
        dir.path(),
    )
}

#[tokio::test]
async fn emits_numeric_snapshot_and_exact_metadata_without_payloads() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    let bridge = open(&dir, &fake, review()).unwrap();
    let result = snapshot(&bridge, REQUEST).await.unwrap();
    assert_eq!(fake.0.load(Ordering::Relaxed), 2);
    assert_eq!(result["retrievedAt"], (BUCKET + 1) * 1000);
    assert_eq!(
        result["quotes"][0],
        json!({
            "symbol":"BTC", "price":11.1, "open":10.0, "high":13.0, "low":9.0, "volume":33.3,
        })
    );
    assert_eq!(result["bars"].as_array().unwrap().len(), 240);
    assert_eq!(result["bars"][239]["time"], BUCKET);
    assert_eq!(result["bars"][239]["close"], 11.1);
    drop(bridge);
    let store = FileObservationStore::open(dir.path().join(SOURCE)).unwrap();
    let observations = store.iter().unwrap();
    assert_eq!(observations.len(), 2);
    for (i, obs) in observations.iter().enumerate() {
        let evidence = &result["evidence"][i];
        assert_eq!(evidence["observedAt"], (BUCKET + 1) * 1000);
        assert_eq!(evidence["hash"], hex::encode(obs.payload_hash().as_slice()));
        assert_eq!(
            obs.source_uri(),
            format!("{ORIGIN}{}", evidence["path"].as_str().unwrap())
        );
        assert!(store.read_payload(&obs.payload_hash()).unwrap().is_none());
    }
}

#[tokio::test]
async fn malformed_requests_and_revoked_policies_never_reach_transport() {
    let dir = tempfile::tempdir().unwrap();
    let fake = Arc::new(Fake::default());
    for (field, value) in [
        ("sourceId", json!("other")),
        ("version", json!(0)),
        ("validUntil", json!("2001-01-01T00:00:01Z")),
        ("reviewedAt", json!("2001-01-01T00:00:02Z")),
        ("termsOwner", json!("")),
        ("reviewReference", json!(" ")),
        ("acquisition", json!("bulk")),
        ("retention", json!("raw_payload_permitted")),
        ("redistribution", json!("permitted_metadata_only")),
    ] {
        let mut policy = review();
        policy[field] = value;
        assert!(open(&dir, &fake, policy).is_err());
    }
    let bridge = open(&dir, &fake, review()).unwrap();
    for line in [
        r#"{"asset":"BTC","interval":2}"#,
        r#"{"asset":"BTC&extra=1","interval":1}"#,
        r#"{"asset":"BTC","interval":1,"url":"https://example.test/"}"#,
    ] {
        assert!(snapshot(&bridge, line.as_bytes()).await.is_err());
    }
    std::fs::write(dir.path().join("policy.json"), "{}").unwrap();
    assert!(snapshot(&bridge, REQUEST).await.is_err());
    assert_eq!(fake.0.load(Ordering::Relaxed), 0);
}

#[test]
fn malformed_stale_and_cross_asset_responses_are_rejected() {
    let now = at(BUCKET + 1);
    let ticker = KrakenQuery::ticker();
    let mut payload = ticks();
    payload["result"]["XXBTZUSD"]["c"][0] = json!("NaN");
    assert!(ticker.decode(&payload.to_string(), now).is_none());
    assert!(ticker.decode(r#"{"error":["failure"]}"#, now).is_none());
    let bars = KrakenQuery::ohlc("BTC", 5).unwrap();
    let mut history = candles();
    assert!(bars
        .decode(&history.to_string(), at(BUCKET + 300))
        .is_none());
    assert!(bars.decode(&history.to_string(), at(BUCKET - 1)).is_none());
    assert!(KrakenQuery::ohlc("ETH", 5)
        .unwrap()
        .decode(&history.to_string(), now)
        .is_none());
    history["result"]["XXBTZUSD"][240][0] = json!(BUCKET - 300);
    assert!(bars.decode(&history.to_string(), now).is_none());
}
