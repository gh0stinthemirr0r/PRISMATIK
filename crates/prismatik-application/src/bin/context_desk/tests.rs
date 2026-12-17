//! Pure fixtures, temporary metadata stores and a fake HTTP port.
use super::*;
use prismatik_application::FileObservationStore;
use prismatik_determinism::{ContentHash, FrozenClock};
use prismatik_market_data::http::{HttpResponse, HttpTransport};
use std::sync::atomic::{AtomicUsize, Ordering};

const BODY: &str = r#"{"product_id":"BTC-USD","price":"42225.01","ignored":"redacted-note"}"#;
const THEN: i64 = 1_780_000_000;
const ID: &str = "coinbase";

struct Fake {
    id: &'static str,
    calls: AtomicUsize,
    status: u16,
    body: &'static str,
    revoke: Option<PathBuf>,
}

#[async_trait]
impl HttpTransport for Fake {
    async fn execute(&self, r: &HttpRequest) -> Result<HttpResponse, TransportError> {
        assert_eq!(r.method, HttpMethod::Get);
        assert_eq!(r.path, endpoints::spec(self.id).unwrap().path);
        assert!(r.headers.is_empty() && r.query.is_empty());
        self.calls.fetch_add(1, Ordering::Relaxed);
        if let Some(file) = &self.revoke {
            std::fs::write(file, "{}").unwrap();
        }
        if self.status == 0 {
            return Err(TransportError::Io(self.body.into()));
        }
        Ok(HttpResponse {
            status: self.status,
            headers: [("retry-after".into(), self.body.into())].into(),
            body: self.body.into(),
        })
    }
}

fn review() -> Value {
    json!({
        "sourceId": ID, "version": 1, "acquisition":"api", "retention":"metadata_only",
        "redistribution":"prohibited", "termsOwner":"fixture", "reviewReference":"local-only",
        "reviewedAt":"2026-01-01T00:00:00Z", "validFrom":"2026-01-02T00:00:00Z",
        "validUntil":"2027-01-02T00:00:00Z"
    })
}

fn setup(
    dir: &tempfile::TempDir,
    review: Value,
    status: u16,
    body: &'static str,
    revoke: bool,
) -> Result<(ContextProvider, Arc<Fake>), Failure> {
    fixture(ID, dir, review, status, body, revoke)
}

fn fixture(
    id: &'static str,
    dir: &tempfile::TempDir,
    review: Value,
    status: u16,
    body: &'static str,
    revoke: bool,
) -> Result<(ContextProvider, Arc<Fake>), Failure> {
    let spec = endpoints::spec(id).unwrap();
    let file = dir.path().join("policy.json");
    std::fs::write(&file, review.to_string()).unwrap();
    let transport = Arc::new(Fake {
        id,
        calls: AtomicUsize::new(0),
        status,
        body,
        revoke: revoke.then(|| file.clone()),
    });
    let bridge = Bridge::open(
        Arc::new(FrozenClock::new(
            OffsetDateTime::from_unix_timestamp(THEN).unwrap(),
        )),
        transport.clone(),
        file,
        id,
        spec.origin,
        dir.path(),
    )
    .map_err(ingest_error)?;
    // No test can write to the operator's actual history directory.
    Ok((
        ContextProvider::new(spec, bridge, |_, _, _, _| Ok(()))?,
        transport,
    ))
}

#[tokio::test]
async fn keyed_probe_stores_only_the_public_uri_and_returns_the_canonical_date() {
    let dir = tempfile::tempdir().unwrap();
    let mut policy = review();
    policy["sourceId"] = "fred".into();
    let body = r#"{"observations":[{"date":"2026-02-02","value":"4.25"}],"contact":"unexpected"}"#;
    let (mut p, _) = fixture("fred", &dir, policy, 200, body, false).unwrap();
    let reply = p.probe().await.unwrap();
    assert_eq!(reply["value"], 4.25);
    assert_eq!(reply["asOf"], "2026-02-02");
    assert!(!reply.to_string().contains("unexpected"));
    drop(p);
    let store = FileObservationStore::open(dir.path().join("fred")).unwrap();
    let records = store.iter().unwrap();
    assert_eq!(records.len(), 1);
    let uri = records[0].source_uri();
    assert!(uri.starts_with("https://api.stlouisfed.org/fred/series/observations?series_id=DGS10"));
    assert!(!uri.contains("api_key"));
    assert!(store
        .read_payload(&records[0].payload_hash())
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn event_sources_have_distinct_reviews_public_evidence_and_no_raw_archive() {
    const NEWS: &str = r#"[
        {"id":3,"datetime":1779998400,"url":"discarded"},
        {"id":2,"datetime":1779996000,"headline":"discarded","summary":"discarded"},
        {"id":1,"datetime":1779994799,"source":"discarded"}
    ]"#;
    const CPI: &str = r#"{"status":"REQUEST_SUCCEEDED","message":[],"Results":{"series":[{
        "seriesID":"CUUR0000SA0","data":[{"year":"2026","period":"M04","value":"324.125"}]
    }]}}"#;
    const SEC: &str = r#"{"cik":"0000320193","name":"discarded","filings":{"recent":{
        "form":["8-K"],"filingDate":["2026-05-14"],"accessionNumber":["0000320193-26-000001"]
    }}}"#;
    let dir = tempfile::tempdir().unwrap();
    for (id, other, body, uri, metric, unit, value, as_of, pid) in [
        (
            "finnhub-news",
            "finnhub",
            NEWS,
            "https://finnhub.io/api/v1/news?category=general",
            "Market news",
            "articles",
            1.0,
            "2026-05-28T19:00:00Z",
            ProviderId::FINNHUB,
        ),
        (
            "finnhub-crypto",
            "finnhub-news",
            NEWS,
            "https://finnhub.io/api/v1/news?category=crypto",
            "Crypto news",
            "articles",
            1.0,
            "2026-05-28T19:00:00Z",
            ProviderId::FINNHUB,
        ),
        (
            "bls-cpi",
            "fred",
            CPI,
            "https://api.bls.gov/publicAPI/v1/timeseries/data/CUUR0000SA0",
            "US CPI-U",
            "index",
            324.125,
            "2026-04-01",
            ProviderId(15),
        ),
        (
            "sec-filings",
            "sec-edgar",
            SEC,
            "https://data.sec.gov/submissions/CIK0000320193.json",
            "Apple 8-K",
            "filings",
            1.0,
            "2026-05-14",
            ProviderId::SEC_EDGAR,
        ),
    ] {
        let mut policy = review();
        policy["sourceId"] = other.into();
        assert!(matches!(
            fixture(id, &dir, policy.clone(), 200, body, false),
            Err(Failure::Policy)
        ));
        policy["sourceId"] = id.into();
        let (mut p, fake) = fixture(id, &dir, policy, 200, body, false).unwrap();
        assert_eq!(p.id(), pid);
        assert!(p.capabilities().is_empty());
        assert_ne!(
            p.spec.env_prefix(),
            endpoints::spec(other).unwrap().env_prefix()
        );
        assert_eq!(
            p.cost_of(&ProviderRequest {
                provider: pid,
                endpoint: EndpointId(other.into()),
                query_key: endpoints::spec(other).unwrap().path.into(),
            }),
            CostUnits(u32::MAX)
        );
        p.record = |_, _, _, _| panic!("a non-GDELT source must never enter the history archive");
        let hash = hex::encode(ContentHash::from_bytes(body.as_bytes()).as_bytes());
        assert_eq!(
            p.probe().await.unwrap(),
            json!({"provider":id,"observedAt":THEN*1000,"hash":hash,
                "metric":metric,"value":value,"unit":unit,"asOf":as_of})
        );
        assert_eq!(fake.calls.load(Ordering::Relaxed), 1);
        drop(p);
        let store = FileObservationStore::open(dir.path().join(id)).unwrap();
        let records = store.iter().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].source_uri(), uri);
        assert!(store
            .read_payload(&records[0].payload_hash())
            .unwrap()
            .is_none());
    }
}

#[tokio::test]
async fn failed_attempts_consume_the_same_persistent_provider_budget() {
    let dir = tempfile::tempdir().unwrap();
    let (mut p, fake) = setup(&dir, review(), 500, "", false).unwrap();
    assert_eq!(p.probe().await, Err(Failure::Upstream.into()));
    assert_eq!(p.probe().await, Err(Failure::Upstream.into()));
    assert_eq!(p.probe().await, Err(Failure::Busy.into()));
    assert_eq!(fake.calls.load(Ordering::Relaxed), 2);
}

#[tokio::test]
async fn one_call_one_metric_and_metadata_only() {
    let dir = tempfile::tempdir().unwrap();
    let (mut provider, fake) = setup(&dir, review(), 200, BODY, false).unwrap();
    let reply = provider.probe().await.unwrap();
    assert_eq!(fake.calls.load(Ordering::Relaxed), 1);
    assert_eq!(reply["value"], 42225.01);
    assert_eq!(reply["provider"], ID);
    assert_eq!(reply["observedAt"], THEN * 1000);
    assert_eq!(
        reply["hash"],
        hex::encode(ContentHash::from_bytes(BODY.as_bytes()).as_bytes())
    );
    assert!(!reply.to_string().contains("redacted-note"));
    assert_eq!(reply.as_object().unwrap().len(), 6);
    assert!(provider.capabilities().is_empty());
    assert_eq!(provider.health().await.status, HealthStatus::Healthy);
    drop(provider);
    let store = FileObservationStore::open(dir.path().join(ID)).unwrap();
    let records = store.iter().unwrap();
    assert_eq!(records.len(), 1);
    let spec = endpoints::spec(ID).unwrap();
    assert_eq!(
        records[0].source_uri(),
        format!("{}{}", spec.origin, spec.path)
    );
    assert!(store
        .read_payload(&records[0].payload_hash())
        .unwrap()
        .is_none());
}

#[tokio::test]
async fn policy_scope_and_revocation_are_enforced_before_and_after_fetch() {
    let dir = tempfile::tempdir().unwrap();
    for (field, v) in [
        ("sourceId", json!("fred")),
        ("version", json!(0)),
        ("acquisition", json!("bulk")),
        ("validUntil", json!("2026-01-03T00:00:00Z")),
        ("retention", json!("raw_payload_permitted")),
        ("redistribution", json!("permitted_metadata_only")),
    ] {
        let mut invalid = review();
        invalid[field] = v;
        assert!(matches!(
            setup(&dir, invalid, 200, BODY, false),
            Err(Failure::Policy)
        ));
    }
    let (mut p, fake) = setup(&dir, review(), 200, BODY, false).unwrap();
    std::fs::remove_file(dir.path().join("policy.json")).unwrap();
    assert_eq!(p.probe().await, Err(Failure::Policy.into()));
    assert_eq!(fake.calls.load(Ordering::Relaxed), 0);
    drop(p);
    let (mut p, fake) = setup(&dir, review(), 200, BODY, true).unwrap();
    assert_eq!(p.probe().await, Err(Failure::Policy.into()));
    assert_eq!(fake.calls.load(Ordering::Relaxed), 1);
}

#[tokio::test]
async fn failed_responses_never_create_metrics_or_records() {
    for (status, expected) in [
        (200, Failure::Data),
        (403, Failure::Denied),
        (429, Failure::Busy),
        (408, Failure::Timeout),
        (500, Failure::Upstream),
        (504, Failure::Upstream),
        (404, Failure::Unavailable),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let (mut p, _) = setup(
            &dir,
            review(),
            status,
            r#"{"error":"sensitive-body"}"#,
            false,
        )
        .unwrap();
        assert_eq!(p.probe().await, Err(expected.into()));
        drop(p);
        assert!(FileObservationStore::open(dir.path().join(ID))
            .unwrap()
            .iter()
            .unwrap()
            .is_empty());
    }
}

#[tokio::test]
async fn sanitized_transport_failures_are_distinct_from_provider_statuses() {
    for (status, detail, expected) in [
        (0, "Context request timed out", "timeout"),
        (0, "sensitive-url?token=never-echo", "network"),
        (503, "sensitive-body", "upstream"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let (mut p, _) = setup(&dir, review(), status, detail, false).unwrap();
        let error = p.probe().await.unwrap_err();
        assert_eq!(json!(error), json!({"error": expected}));
        drop(p);
        assert!(FileObservationStore::open(dir.path().join(ID))
            .unwrap()
            .iter()
            .unwrap()
            .is_empty());
    }
}

// Frozen observation time is 2026-05-28 20:26:40 UTC.
const TIMELINE: &str = r#"{"timeline":[{"data":[
        {"date":"20260528T193000Z","value":2,"norm":100},
        {"date":"20260528T194500Z","value":3,"norm":200},
        {"date":"20260528T200000Z","value":7,"norm":120},
        {"date":"20260528T201500Z","value":99,"norm":150}
    ]}]}"#;

const TONE: &str = r#"{"timeline":[{"series":"Average Tone","data":[
    {"date":"20260528T200000Z","value":-1.75},
    {"date":"20260528T201500Z","value":2.3}
]}]}"#;

#[tokio::test]
async fn only_eligible_gdelt_failures_forward_a_bounded_retry_after_to_stdout() {
    for (id, status, value, expected) in [
        (
            "gdelt",
            429,
            "123",
            json!({"error":"busy","retryAfter":123}),
        ),
        (
            "gdelt-us-weather-tone",
            503,
            "Thu, 28 May 2026 20:28:45 GMT",
            json!({"error":"upstream","retryAfter":125}),
        ),
        (
            "gdelt-us-trade",
            429,
            "90000",
            json!({"error":"busy","retryAfter":86400}),
        ),
        (
            "gdelt",
            429,
            "18446744073709551616",
            json!({"error":"busy","retryAfter":86400}),
        ),
        (
            "gdelt-us-trade-tone",
            503,
            "000000000000000000000000000000000004321",
            json!({"error":"upstream","retryAfter":4321}),
        ),
        (
            "gdelt",
            429,
            "18446744073709551616s",
            json!({"error":"busy"}),
        ),
        (
            "gdelt",
            503,
            "Thu, 28 May 2026 19:26:40 GMT",
            json!({"error":"upstream"}),
        ),
        ("gdelt", 503, "sensitive-body", json!({"error":"upstream"})),
        ("gdelt", 429, "-8", json!({"error":"busy"})),
        ("gdelt", 429, "1.5", json!({"error":"busy"})),
        ("gdelt", 502, "60", json!({"error":"upstream"})),
        ("coinbase", 429, "30", json!({"error":"busy"})),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let mut policy = review();
        policy["sourceId"] = id.into();
        let (mut provider, fake) = fixture(id, &dir, policy, status, value, false).unwrap();
        let mut out = Vec::new();
        emit(&mut out, provider.probe().await).unwrap();
        assert_eq!(serde_json::from_slice::<Value>(&out).unwrap(), expected);
        assert_eq!(fake.calls.load(Ordering::Relaxed), 1);
    }
}

#[tokio::test]
async fn every_tone_source_requires_a_distinct_policy_and_has_no_volume_coverage() {
    for base in GDELT_SOURCES {
        let dir = tempfile::tempdir().unwrap();
        let spec = endpoints::spec(&format!("{base}-tone")).unwrap();
        assert!(spec.gdelt());
        assert_eq!(
            spec.env_prefix(),
            format!("{}_TONE", endpoints::spec(base).unwrap().env_prefix())
        );
        let mut policy = review();
        policy["sourceId"] = base.into();
        assert!(matches!(
            fixture(spec.id, &dir, policy.clone(), 200, TONE, false),
            Err(Failure::Policy)
        ));
        policy["sourceId"] = spec.id.into();
        assert!(matches!(
            fixture(base, &dir, policy.clone(), 200, TIMELINE, false),
            Err(Failure::Policy)
        ));
        let (mut provider, _) = fixture(spec.id, &dir, policy, 200, TONE, false).unwrap();
        let reply = provider.probe().await.unwrap();
        assert_eq!(reply["provider"], spec.id);
        assert_eq!(reply["metric"], "News tone");
        assert_eq!(reply["unit"], "score");
        assert_eq!(reply["value"], -1.75);
        assert_eq!(reply["asOf"], "2026-05-28T20:00:00Z");
        assert!(reply.get("coverage").is_none());
    }
}

#[tokio::test]
async fn post_ingestion_history_is_bound_to_verified_response_and_fails_closed() {
    let dir = tempfile::tempdir().unwrap();
    let mut policy = review();
    policy["sourceId"] = "gdelt-us-tech-tone".into();
    let (mut p, _) = fixture("gdelt-us-tech-tone", &dir, policy.clone(), 200, TONE, false).unwrap();
    p.record = |id, observed, hash, bins| {
        assert_eq!(id, "gdelt-us-tech-tone");
        assert_eq!(observed, THEN * 1000);
        assert_eq!(
            hash,
            hex::encode(ContentHash::from_bytes(TONE.as_bytes()).as_bytes())
        );
        assert_eq!(
            bins,
            vec![endpoints::HistoryBin {
                at: 1_779_998_400_000,
                value: -1.75,
                total: None
            }]
        );
        Err(Failure::Unavailable)
    };
    assert_eq!(p.probe().await, Err(Failure::Unavailable.into()));
    drop(p);
    let store = FileObservationStore::open(dir.path().join("gdelt-us-tech-tone")).unwrap();
    assert_eq!(store.iter().unwrap().len(), 1);
    drop(store);
    let (mut revoked, _) = fixture("gdelt-us-tech-tone", &dir, policy, 200, TONE, true).unwrap();
    revoked.record = |_, _, _, _| panic!("history invoked after policy revocation");
    assert_eq!(revoked.probe().await, Err(Failure::Policy.into()));
}

#[tokio::test]
async fn each_fixed_gdelt_topic_has_its_own_review_evidence_and_completed_bins() {
    let dir = tempfile::tempdir().unwrap();
    let mut prefixes = std::collections::BTreeSet::new();
    let mut paths = std::collections::BTreeSet::new();
    for id in GDELT_SOURCES {
        let mut policy = review();
        policy["sourceId"] = id.into();
        let (mut p, fake) = fixture(id, &dir, policy, 200, TIMELINE, false).unwrap();
        assert_eq!(p.id(), ProviderId(14));
        assert!(p.entitlements().is_empty());
        assert!(prefixes.insert(p.spec.env_prefix()));
        assert!(paths.insert(p.spec.path));
        assert_eq!(p.spec.origin, "https://api.gdeltproject.org");
        assert!(matches!(p.spec.auth, Auth::None));
        for other in GDELT_SOURCES {
            let offered = endpoints::spec(other).unwrap();
            let cost = p.cost_of(&ProviderRequest {
                provider: p.id(),
                endpoint: EndpointId(offered.id.into()),
                query_key: offered.path.into(),
            });
            assert_eq!(cost.0 == 1, id == other);
        }
        let reply = p.probe().await.unwrap();
        assert_eq!(fake.calls.load(Ordering::Relaxed), 1);
        assert_eq!(reply["provider"], id);
        assert_eq!(reply["value"], 7.0);
        assert_eq!(reply["asOf"], "2026-05-28T20:00:00Z");
        assert_eq!(
            reply["coverage"],
            json!({
                "total":120,"priorHits":5,"priorTotal":300,"bins":2,"minutes":15
            })
        );
        let expected = format!("{}{}", p.spec.origin, p.spec.path);
        drop(p);
        let store = FileObservationStore::open(dir.path().join(id)).unwrap();
        let records = store.iter().unwrap();
        assert_eq!(records.len(), 1);
        assert_eq!(records[0].source_uri(), expected);
        assert!(store
            .read_payload(&records[0].payload_hash())
            .unwrap()
            .is_none());
    }
    assert!(prefixes.contains("PRISMATIK_GDELT"));
    assert!(prefixes.contains("PRISMATIK_GDELT_US_WEATHER"));
}

#[tokio::test]
async fn gdelt_policy_never_authorizes_a_different_topic_including_on_reload() {
    let dir = tempfile::tempdir().unwrap();
    for (i, id) in GDELT_SOURCES.into_iter().enumerate() {
        let mut wrong = review();
        wrong["sourceId"] = if i == 0 { GDELT_SOURCES[1] } else { "gdelt" }.into();
        assert!(matches!(
            fixture(id, &dir, wrong.clone(), 200, TIMELINE, false),
            Err(Failure::Policy)
        ));
        let mut authorized = review();
        authorized["sourceId"] = id.into();
        let (mut p, fake) = fixture(id, &dir, authorized, 200, TIMELINE, false).unwrap();
        wrong["sourceId"] = GDELT_SOURCES[(i + 1) % GDELT_SOURCES.len()].into();
        std::fs::write(dir.path().join("policy.json"), wrong.to_string()).unwrap();
        assert_eq!(p.probe().await, Err(Failure::Policy.into()));
        assert_eq!(fake.calls.load(Ordering::Relaxed), 0);
    }
}

#[test]
fn stream_recovers_after_invalid_oversized_and_injected_input() {
    for malformed in [
        r#"["coinbase"]"#,
        r#"{"provider":"fred","provider":"coinbase"}"#,
        r#"{"provider":"COINBASE"}"#,
        r#"{"provider":"gdelt-us-everything"}"#,
        r#"{"provider":"gdelt","topic":"stocks"}"#,
        r#"{"provider":"gdelt-tone","action":"history"}"#,
        r#"{"provider":"finnhub-news","category":"crypto"}"#,
        r#"{"provider":"sec-filings","cik":"0000320193"}"#,
        r#"{"provider":"bls-cpi","series":"CUUR0000SA0"}"#,
        r#"{"provider":"--history"}"#,
    ] {
        assert!(matches!(
            selection(malformed.as_bytes()),
            Err(Failure::Denied)
        ));
    }
    let wire = format!("{}\n{{\"provider\":\"coinbase\",\"url\":\"injected\"}}\n{{\"provider\":\"other\"}}\n{{\"provider\":\"coinbase\"}}\n", "z".repeat(1024));
    let mut out = Vec::new();
    let mut calls = 0;
    serve(wire.as_bytes(), &mut out, |spec| {
        calls += 1;
        assert_eq!(spec.id, ID);
        Err(Failure::Busy.into())
    })
    .unwrap();
    assert_eq!(calls, 1);
    let lines: Vec<Value> = std::str::from_utf8(&out)
        .unwrap()
        .lines()
        .map(|line| serde_json::from_str(line).unwrap())
        .collect();
    assert_eq!(
        lines,
        [
            json!({"error":"denied"}),
            json!({"error":"denied"}),
            json!({"error":"denied"}),
            json!({"error":"busy"})
        ]
    );
}
