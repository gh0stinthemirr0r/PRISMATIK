//! Read-only Kraken spot snapshots. Only directory-backed USD quotes extend
//! beyond the five bar instruments. The application controls HTTP and budget.
//! Wire schemas: <https://docs.kraken.com/api-reference/market-data/get-ticker-information>
//! and <https://docs.kraken.com/api-reference/market-data/get-ohlc-data>.

use crate::http::{HttpMethod, HttpRequest, HttpTransport, TransportError};
use crate::{
    AcquisitionMethod, Capability, CostUnits, Entitlement, EntitlementSet, HealthStatus,
    PayloadRetention, Provider, ProviderCapabilities, ProviderHealth, ProviderRequest,
    RedistributionPolicy, SourcePolicy,
};
use async_trait::async_trait;
use prismatik_determinism::Clock;
use prismatik_domain::ProviderId;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use time::OffsetDateTime;

/// Source key used by the operator's reviewed policy.
pub const SOURCE: &str = "kraken-spot-public";
/// Fixed HTTPS origin for the public spot REST API.
pub const ORIGIN: &str = "https://api.kraken.com";

// Display symbol, query pair, legacy response key.
const PAIRS: [(&str, &str, &str); 5] = [
    ("BTC", "XBTUSD", "XXBTZUSD"),
    ("ETH", "ETHUSD", "XETHZUSD"),
    ("SOL", "SOLUSD", "SOLUSD"),
    ("LINK", "LINKUSD", "LINKUSD"),
    ("AVAX", "AVAXUSD", "AVAXUSD"),
];

/// An allowlisted request with a canonical source URI.
#[derive(Debug)]
pub struct KrakenQuery {
    path: String,
    kind: Kind,
}

#[derive(Debug)]
enum Kind {
    Directory,
    Quotes(Vec<Pair>),
    Candle(usize, u8),
}

#[derive(Clone, Debug)]
struct Pair {
    symbol: String,
    ticker: String,
    response: String,
}

#[derive(Deserialize)]
struct Envelope<T> {
    #[serde(rename = "error")]
    _no_errors: [serde::de::IgnoredAny; 0],
    result: super::SymbolRows<T>,
}

/// A validated projection of online spot USD markets. Only the exchange's
/// exact pair aliases can be used to form subsequent ticker requests.
#[derive(Debug)]
pub struct KrakenDirectory(BTreeMap<String, Pair>);

impl KrakenDirectory {
    /// Canonical display symbols in stable ASCII order.
    pub fn symbols(&self) -> Vec<&str> {
        self.0.keys().map(String::as_str).collect()
    }

    /// Resolve a small, distinct set of quote-only symbols without accepting
    /// client-supplied pair keys or allowing custom candle subscriptions.
    pub fn watch(&self, symbols: &[String]) -> Option<KrakenQuery> {
        if !(1..=20).contains(&symbols.len()) {
            return None;
        }
        let mut seen = BTreeSet::new();
        let mut pairs = Vec::with_capacity(symbols.len());
        for symbol in symbols {
            if !seen.insert(symbol) {
                return None;
            }
            pairs.push(self.0.get(symbol)?.clone());
        }
        Some(KrakenQuery::quotes(pairs))
    }

    // https://docs.kraken.com/api-reference/market-data/get-tradable-asset-pairs
    fn decode(body: &str) -> Option<Self> {
        #[derive(Deserialize)]
        struct Row {
            status: Option<String>,
            altname: Option<String>,
            wsname: Option<String>,
            aclass_base: Option<String>,
            aclass_quote: Option<String>,
            base: Option<String>,
            quote: Option<String>,
        }
        let data: Envelope<Row> = serde_json::from_str(body).ok()?;
        let mut directory = BTreeMap::new();
        let mut aliases = BTreeSet::new();
        for (response, row) in data.result.0 {
            let (Some(ticker), Some(ws), Some(base), Some(quote)) =
                (row.altname, row.wsname, row.base, row.quote)
            else {
                continue;
            };
            let Some(raw) = ws.strip_suffix("/USD") else {
                continue;
            };
            if row.status.as_deref() != Some("online")
                || row.aclass_base.as_deref() != Some("currency")
                || row.aclass_quote.as_deref() != Some("currency")
                || !matches!(quote.as_str(), "ZUSD" | "USD")
                || !(1..=12).contains(&raw.len())
                || !raw
                    .bytes()
                    .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
                || matches!(raw, "BTC" | "DOGE" | "USD")
                || ticker != format!("{raw}USD")
                || (base != raw && base.strip_prefix(['X', 'Z']) != Some(raw))
                || (response != ticker && response != format!("{base}{quote}"))
            {
                continue;
            }
            // Keep the provider's REST alias on the wire only.
            let symbol = match raw {
                "XBT" => "BTC",
                "XDG" => "DOGE",
                _ => raw,
            }
            .to_owned();
            if directory.len() >= 4096
                || !aliases.insert(ticker.clone())
                || (response != ticker && !aliases.insert(response.clone()))
            {
                return None;
            }
            directory.insert(
                symbol.clone(),
                Pair {
                    symbol,
                    ticker,
                    response,
                },
            );
        }
        (!directory.is_empty()).then_some(Self(directory))
    }
}

impl KrakenQuery {
    /// Query only Kraken's public tradable asset pair directory.
    pub fn discover() -> Self {
        Self {
            path: "/0/public/AssetPairs".into(),
            kind: Kind::Directory,
        }
    }

    /// One batched ticker request for the original five pairs, in stable order.
    pub fn ticker() -> Self {
        Self::quotes(
            PAIRS
                .map(|(symbol, ticker, response)| Pair {
                    symbol: symbol.into(),
                    ticker: ticker.into(),
                    response: response.into(),
                })
                .to_vec(),
        )
    }

    fn quotes(pairs: Vec<Pair>) -> Self {
        let query = pairs
            .iter()
            .map(|pair| pair.ticker.as_str())
            .collect::<Vec<_>>()
            .join(",");
        Self {
            path: format!("/0/public/Ticker?pair={query}"),
            kind: Kind::Quotes(pairs),
        }
    }

    /// Validate pair and interval before initiating either network request.
    pub fn ohlc(asset: &str, interval: u8) -> Option<Self> {
        let index = PAIRS.iter().position(|p| p.0 == asset)?;
        if !matches!(interval, 1 | 5 | 15 | 60) {
            return None;
        }
        Some(Self {
            path: format!("/0/public/OHLC?pair={}&interval={interval}", PAIRS[index].1),
            kind: Kind::Candle(index, interval),
        })
    }

    /// Path and exact query string without credentials.
    pub fn path(&self) -> &str {
        &self.path
    }

    /// Parse a successful HTTP body. An API error, missing pair, non-finite
    /// value, out-of-order series or stale open candle invalidates the snapshot.
    pub fn decode(&self, body: &str, observed: OffsetDateTime) -> Option<KrakenData> {
        if !body.trim_start().starts_with('{') {
            return None;
        }
        if matches!(self.kind, Kind::Directory) {
            return KrakenDirectory::decode(body).map(KrakenData::Directory);
        }
        let envelope: Envelope<Value> = serde_json::from_str(body).ok()?;
        let mut result = envelope.result.0;
        if let Kind::Quotes(pairs) = &self.kind {
            if result.len() != pairs.len() {
                return None;
            }
            let mut quotes = Vec::with_capacity(pairs.len());
            for pair in pairs {
                let row = result
                    .remove(&pair.response)
                    .or_else(|| result.remove(&pair.ticker))?;
                quotes.push(KrakenQuote {
                    symbol: pair.symbol.clone(),
                    price: price(&row["c"][0])?,
                    open: price(&row["o"])?,
                    high: price(&row["h"][1])?,
                    low: price(&row["l"][1])?,
                    volume: quantity(&row["v"][1])?,
                });
                let quote = quotes.last()?;
                if !(quote.low..=quote.high).contains(&quote.price) {
                    return None;
                }
            }
            return Some(KrakenData::Quotes(quotes));
        }
        let Kind::Candle(idx, minutes) = self.kind else {
            return None;
        };
        let (_, pair, legacy) = PAIRS[idx];
        let rows = result
            .get(legacy)
            .or_else(|| result.get(pair))?
            .as_array()?;
        if rows.is_empty() || rows.len() > 721 {
            return None;
        }
        let step = i64::from(minutes) * 60;
        let now = observed.unix_timestamp();
        let mut bars: Vec<KrakenBar> = Vec::with_capacity(rows.len().min(240));
        for row in &rows[rows.len().saturating_sub(240)..] {
            let cells = row.as_array()?;
            if cells.len() != 8 {
                return None;
            }
            let bar = KrakenBar {
                time: cells[0].as_i64()?,
                open: price(&cells[1])?,
                high: price(&cells[2])?,
                low: price(&cells[3])?,
                close: price(&cells[4])?,
                volume: quantity(&cells[6])?,
            };
            if bar.time <= 0
                || bar.time > now
                || bar.time % step != 0
                || !(bar.low..=bar.high).contains(&bar.open)
                || !(bar.low..=bar.high).contains(&bar.close)
                || bars.last().is_some_and(|prev| bar.time - prev.time != step)
            {
                return None;
            }
            bars.push(bar);
        }
        // Kraken always includes the provisional current bucket.
        if now - bars.last()?.time >= step {
            return None;
        }
        Some(KrakenData::Bars(bars))
    }
}

fn quantity(cell: &Value) -> Option<f64> {
    let value = cell.as_str()?.parse::<f64>().ok()?;
    (value.is_finite() && value >= 0.0).then_some(value)
}

fn price(cell: &Value) -> Option<f64> {
    quantity(cell).filter(|value| *value > 0.0)
}

/// Last trade, midnight UTC open, rolling 24-hour high, low and base volume.
#[derive(Debug, Serialize)]
pub struct KrakenQuote {
    symbol: String,
    price: f64,
    open: f64,
    high: f64,
    low: f64,
    volume: f64,
}

/// UTC candle in quote currency with volume in the base asset.
#[derive(Debug, Serialize)]
pub struct KrakenBar {
    /// Bucket opening time in Unix seconds.
    pub time: i64,
    open: f64,
    high: f64,
    low: f64,
    close: f64,
    volume: f64,
}

/// Validated transient display data. No raw response or credentials cross IPC.
#[derive(Debug)]
pub enum KrakenData {
    /// Online USD spot symbols bound to the exchange's ticker aliases.
    Directory(KrakenDirectory),
    /// All requested tickers in their original order.
    Quotes(Vec<KrakenQuote>),
    /// Most recent candles including the unfinished last candle.
    Bars(Vec<KrakenBar>),
}

/// Kraken spot adapter. Construct only for an active, metadata-only API policy.
pub struct KrakenAdapter {
    transport: Arc<dyn HttpTransport>,
    clock: Arc<dyn Clock>,
    policy: SourcePolicy,
    entitlements: EntitlementSet,
}

impl std::fmt::Debug for KrakenAdapter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("KrakenAdapter").finish_non_exhaustive()
    }
}

impl KrakenAdapter {
    /// No access is granted for an unreviewed, expired or broader policy.
    pub fn new(
        transport: Arc<dyn HttpTransport>,
        clock: Arc<dyn Clock>,
        policy: &SourcePolicy,
    ) -> Option<Self> {
        if policy.source_id().as_str() != SOURCE
            || policy.payload_retention() != PayloadRetention::MetadataOnly
            || policy.redistribution() != RedistributionPolicy::Prohibited
            || policy
                .authorize_acquisition(AcquisitionMethod::Api, clock.now())
                .is_err()
        {
            return None;
        }
        Some(Self {
            transport,
            clock,
            policy: policy.clone(),
            entitlements: [Entitlement::KrakenSpotPublic].into(),
        })
    }

    /// Execute a single previously budgeted GET. Recheck the authorization
    /// window at the transport boundary, even for long-lived adapters.
    pub async fn fetch(&self, query: &KrakenQuery) -> Result<String, TransportError> {
        self.policy
            .authorize_acquisition(AcquisitionMethod::Api, self.clock.now())
            .map_err(|_| TransportError::Io("Kraken policy inactive".into()))?;
        let response = self
            .transport
            .execute(&HttpRequest {
                method: HttpMethod::Get,
                path: query.path.clone(),
                headers: Default::default(),
                query: Default::default(),
            })
            .await?;
        if response.status != 200 {
            return Err(TransportError::Io("Kraken request rejected".into()));
        }
        Ok(response.body)
    }
}

#[async_trait]
impl Provider for KrakenAdapter {
    fn id(&self) -> ProviderId {
        ProviderId::KRAKEN
    }
    fn capabilities(&self) -> ProviderCapabilities {
        [Capability::CryptoMarkets, Capability::Ohlcv].into()
    }
    fn entitlements(&self) -> &EntitlementSet {
        &self.entitlements
    }
    fn cost_of(&self, _: &ProviderRequest) -> CostUnits {
        CostUnits::new(1)
    }
    async fn health(&self) -> ProviderHealth {
        // No standalone probe: an unmeasured feed must not be marked healthy.
        ProviderHealth {
            status: HealthStatus::Degraded,
            ..Default::default()
        }
    }
}
