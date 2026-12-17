use prismatik_domain::ProviderId;
use prismatik_market_data::{
    adapters::{
        alpaca::{demo_cassette_json as alpaca_cassette, AlpacaAdapter},
        cftc::{demo_cassette_json as cftc_cassette, CftcAdapter},
        finnhub::{demo_cassette_json as finnhub_cassette, FinnhubAdapter},
        fred::{demo_cassette_json as fred_cassette, FredAdapter},
        sec_edgar::{demo_cassette_json as sec_cassette, SecEdgarAdapter},
    },
    Capability, CassetteTransport, CostUnits, EndpointId, Entitlement, Provider, ProviderRequest,
};
use std::sync::Arc;
use time::{Date, Month, OffsetDateTime};

#[tokio::test]
async fn sec_edgar_replays_all_wave_2a_endpoints() {
    let adapter = SecEdgarAdapter::new(
        Arc::new(CassetteTransport::from_json(sec_cassette()).unwrap()),
        "Mythos-PRISMATIK/0.1 contact:contact@example.invalid",
    )
    .unwrap();
    assert_eq!(adapter.id(), ProviderId::SEC_EDGAR);
    assert!(adapter.entitlements().contains(&Entitlement::SecEdgar));
    assert!(adapter.capabilities().contains(&Capability::CompanyFacts));
    assert_eq!(
        adapter.cost_of(&ProviderRequest {
            provider: adapter.id(),
            endpoint: EndpointId("submissions".into()),
            query_key: "offline".into(),
        }),
        CostUnits::new(1)
    );

    let filings = adapter.submissions(320193).await.unwrap();
    assert_eq!(filings[0].form, "10-K");
    let facts = adapter.company_facts(320193).await.unwrap();
    assert!(facts.iter().any(|fact| fact.concept == "Revenues"));
    let hits = adapter.filing_index("AAPL", "4").await.unwrap();
    assert_eq!(hits[0].form, "4");
}

#[test]
fn sec_edgar_rejects_an_undeclared_user_agent() {
    let transport = Arc::new(CassetteTransport::from_json(sec_cassette()).unwrap());
    assert!(SecEdgarAdapter::new(transport, "generic-client").is_err());
}

#[tokio::test]
async fn cftc_fred_and_alpaca_cassettes_normalize() {
    let cftc = CftcAdapter::new(Arc::new(
        CassetteTransport::from_json(cftc_cassette()).unwrap(),
    ));
    let cot = cftc.commitments("067651").await.unwrap();
    assert_eq!(cot.market_code, "067651");
    assert!(cot.published_at.date() > cot.as_of);

    let fred = FredAdapter::new(
        Arc::new(CassetteTransport::from_json(fred_cassette()).unwrap()),
        "demo",
    );
    let points = fred.observations("GDP").await.unwrap();
    assert_eq!(
        points[0].available_at,
        Date::from_calendar_date(2024, Month::April, 25).unwrap()
    );

    let alpaca = AlpacaAdapter::new(Arc::new(
        CassetteTransport::from_json(alpaca_cassette()).unwrap(),
    ));
    let bars = alpaca
        .bars("AAPL", "1Day", OffsetDateTime::UNIX_EPOCH)
        .await
        .unwrap();
    assert_eq!(bars[0].symbol, "AAPL");
    assert_eq!(bars[0].provider, ProviderId::ALPACA);
    assert!(bars[0].volume > 0);
}

#[tokio::test]
async fn finnhub_cassette_normalizes_equity_bars() {
    let adapter = FinnhubAdapter::new(
        Arc::new(CassetteTransport::from_json(finnhub_cassette()).unwrap()),
        "demo",
    );
    assert_eq!(adapter.id(), ProviderId::FINNHUB);
    assert!(adapter.entitlements().contains(&Entitlement::Finnhub));
    assert!(adapter.capabilities().contains(&Capability::Bars));
    assert_eq!(
        adapter.cost_of(&ProviderRequest {
            provider: adapter.id(),
            endpoint: EndpointId("stock_candle".into()),
            query_key: "offline".into(),
        }),
        CostUnits::new(1)
    );

    let bars = adapter
        .bars(
            "aapl",
            "D",
            1_721_606_400,
            1_721_692_800,
            OffsetDateTime::UNIX_EPOCH,
        )
        .await
        .unwrap();
    assert_eq!(bars.len(), 2);
    assert_eq!(bars[0].symbol, "AAPL");
    assert_eq!(bars[0].provider, ProviderId::FINNHUB);
    assert_eq!(bars[0].close, "43.25");
    assert!(bars[0].volume > 0);
    assert!(bars[0].trade_count.is_none());
    assert!(bars[0].vwap.is_none());
}

#[tokio::test]
async fn equity_primary_and_fallback_preserve_ohlcv_and_provenance() {
    // The current chain contract has no built-in equity defaults. Exercise
    // both cassette adapters for the intended primary and fallback roles.
    let primary = AlpacaAdapter::new(Arc::new(
        CassetteTransport::from_json(alpaca_cassette()).unwrap(),
    ));
    let fallback = FinnhubAdapter::new(
        Arc::new(CassetteTransport::from_json(finnhub_cassette()).unwrap()),
        "demo",
    );
    assert_eq!(primary.id(), ProviderId::ALPACA);
    assert_eq!(fallback.id(), ProviderId::FINNHUB);
    for capability in [Capability::Bars, Capability::Ohlcv] {
        assert!(primary.capabilities().contains(&capability));
        assert!(fallback.capabilities().contains(&capability));
    }
    let observed = OffsetDateTime::from_unix_timestamp(1_722_000_000).unwrap();
    let left = primary.bars("AAPL", "1Day", observed).await.unwrap();
    let right = fallback
        .bars("AAPL", "D", 1_721_606_400, 1_721_692_800, observed)
        .await
        .unwrap();
    assert_eq!(left.len(), 2);
    assert_eq!(right.len(), left.len());
    for (a, b) in left.iter().zip(&right) {
        assert_eq!(a.provider, primary.id());
        assert_eq!(b.provider, fallback.id());
        assert_eq!(a.retrieved_at, observed);
        assert_eq!(b.retrieved_at, observed);
        assert_eq!(a.bar_start.date(), b.bar_start.date());
        assert_eq!(a.symbol, b.symbol);
        assert_eq!(a.open, b.open);
        assert_eq!(a.high, b.high);
        assert_eq!(a.low, b.low);
        assert_eq!(a.close, b.close);
        assert_eq!(a.volume, b.volume);
    }
}
