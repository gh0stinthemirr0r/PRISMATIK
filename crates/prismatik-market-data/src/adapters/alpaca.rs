//! Alpaca market data for cassette replay and bounded IEX queries.

use crate::http::{HttpMethod, HttpRequest, HttpTransport, TransportError};
use crate::provider::{
    Capability, Entitlement, EntitlementSet, Provider, ProviderCapabilities, ProviderHealth,
};
use crate::request::{CostUnits, ProviderRequest};
use crate::types::EquityBar;
use async_trait::async_trait;
use prismatik_domain::ProviderId;
use serde::Deserialize;
use std::collections::BTreeMap;
use std::sync::Arc;
use thiserror::Error;
use time::OffsetDateTime;

/// Fixed legacy snapshot and bar universe, independent of quote-only lookups.
pub const IEX_SYMBOLS: [&str; 6] = ["AAPL", "MSFT", "NVDA", "TSLA", "SPY", "QQQ"];

/// A read-only IEX market request. Only its constructors can build the path.
#[derive(Debug)]
pub struct IexQuery {
    path: String,
    capability: Capability,
}

impl IexQuery {
    /// Latest trade and daily bar for each watchlist symbol.
    pub fn snapshots() -> Self {
        Self {
            path: format!(
                "/v2/stocks/snapshots?symbols={}&feed=iex",
                IEX_SYMBOLS.join(",")
            ),
            capability: Capability::EquitySnapshots,
        }
    }

    /// One IEX quote batch or an exact symbol lookup. Restrict tickers to
    /// uppercase ASCII plus an optional single-letter share class.
    pub fn watch(symbols: &[String]) -> Option<Self> {
        let mut unique = std::collections::BTreeSet::new();
        if !(1..=20).contains(&symbols.len()) {
            return None;
        }
        for symbol in symbols {
            let base = match symbol.split_once('.') {
                Some((base, suffix))
                    if suffix.len() == 1 && suffix.as_bytes()[0].is_ascii_uppercase() =>
                {
                    base
                },
                Some(_) => return None,
                None => symbol.as_str(),
            };
            if !(1..=5).contains(&base.len())
                || !base.bytes().all(|b| b.is_ascii_uppercase())
                || !unique.insert(symbol)
            {
                return None;
            }
        }
        Some(Self {
            path: format!(
                "/v2/stocks/snapshots?symbols={}&feed=iex",
                symbols.join(",")
            ),
            capability: Capability::EquitySnapshots,
        })
    }

    /// Parse a symbol-indexed snapshot response, rejecting duplicate symbols.
    pub fn snapshot_rows<T: serde::de::DeserializeOwned>(
        body: &str,
    ) -> Option<BTreeMap<String, T>> {
        Some(serde_json::from_str::<super::SymbolRows<T>>(body).ok()?.0)
    }

    /// One bounded page of raw intraday bars, newest first.
    pub fn bars(symbol: &str, minutes: u8, start: time::Date) -> Option<Self> {
        if !IEX_SYMBOLS.contains(&symbol) {
            return None;
        }
        let timeframe = match minutes {
            1 => "1Min",
            5 => "5Min",
            15 => "15Min",
            60 => "1Hour",
            _ => return None,
        };
        Some(Self {
            path: format!("/v2/stocks/bars?symbols={symbol}&timeframe={timeframe}&limit=180&sort=desc&feed=iex&adjustment=raw&start={start}"),
            capability: Capability::Bars,
        })
    }

    /// Credential-free request path, including the exact observation query.
    pub fn path(&self) -> &str {
        &self.path
    }
}

/// Alpaca market-data adapter errors.
#[derive(Debug, Error)]
pub enum AlpacaError {
    /// HTTP transport failed.
    #[error(transparent)]
    Transport(#[from] TransportError),
    /// Alpaca returned an unsuccessful response.
    #[error("Alpaca returned status {0}")]
    Status(u16),
    /// Response decoding failed.
    #[error("Alpaca decode: {0}")]
    Decode(String),
}

/// Read-only Alpaca-shaped equity bars adapter.
pub struct AlpacaAdapter {
    transport: Arc<dyn HttpTransport>,
    entitlements: EntitlementSet,
}

impl std::fmt::Debug for AlpacaAdapter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("AlpacaAdapter").finish_non_exhaustive()
    }
}

impl AlpacaAdapter {
    /// Construct the adapter using an injected transport.
    pub fn new(transport: Arc<dyn HttpTransport>) -> Self {
        Self {
            transport,
            entitlements: [Entitlement::AlpacaMarketData].into_iter().collect(),
        }
    }

    /// Fetch one budget-admitted IEX response for hashing and normalization.
    /// The application transport supplies authentication only at the HTTP boundary.
    pub async fn fetch_iex(&self, query: &IexQuery) -> Result<String, AlpacaError> {
        if !self.entitlements().contains(&Entitlement::AlpacaMarketData)
            || !self.capabilities().contains(&query.capability)
        {
            return Err(TransportError::Io("IEX access unavailable".into()).into());
        }
        let response = self
            .transport
            .execute(&HttpRequest {
                method: HttpMethod::Get,
                path: query.path.clone(),
                query: BTreeMap::new(),
                headers: BTreeMap::new(),
            })
            .await?;
        if response.status != 200 {
            return Err(AlpacaError::Status(response.status));
        }
        Ok(response.body)
    }

    /// Fetch OHLCV bars for one symbol.
    pub async fn bars(
        &self,
        symbol: &str,
        timeframe: &str,
        retrieved_at: OffsetDateTime,
    ) -> Result<Vec<EquityBar>, AlpacaError> {
        let mut query = BTreeMap::new();
        query.insert("timeframe".into(), timeframe.into());
        let response = self
            .transport
            .execute(&HttpRequest {
                method: HttpMethod::Get,
                path: format!("/v2/stocks/{symbol}/bars"),
                query,
                headers: BTreeMap::new(),
            })
            .await?;
        if response.status != 200 {
            return Err(AlpacaError::Status(response.status));
        }
        let envelope: BarsEnvelope = serde_json::from_str(&response.body)
            .map_err(|error| AlpacaError::Decode(error.to_string()))?;
        envelope
            .bars
            .into_iter()
            .map(|row| {
                Ok(EquityBar {
                    symbol: symbol.to_uppercase(),
                    bar_start: OffsetDateTime::parse(
                        &row.t,
                        &time::format_description::well_known::Rfc3339,
                    )
                    .map_err(|error| AlpacaError::Decode(error.to_string()))?,
                    open: row.o.to_string(),
                    high: row.h.to_string(),
                    low: row.l.to_string(),
                    close: row.c.to_string(),
                    volume: row.v,
                    trade_count: row.n,
                    vwap: row.vw.map(|value| value.to_string()),
                    provider: ProviderId::ALPACA,
                    retrieved_at,
                })
            })
            .collect()
    }
}

#[async_trait]
impl Provider for AlpacaAdapter {
    fn id(&self) -> ProviderId {
        ProviderId::ALPACA
    }

    fn capabilities(&self) -> ProviderCapabilities {
        [
            Capability::Bars,
            Capability::Ohlcv,
            Capability::EquitySnapshots,
        ]
        .into_iter()
        .collect()
    }

    fn entitlements(&self) -> &EntitlementSet {
        &self.entitlements
    }

    fn cost_of(&self, _request: &ProviderRequest) -> CostUnits {
        CostUnits::new(1)
    }

    async fn health(&self) -> ProviderHealth {
        ProviderHealth::healthy()
    }
}

#[derive(Deserialize)]
struct BarsEnvelope {
    bars: Vec<AlpacaBar>,
}

#[derive(Deserialize)]
struct AlpacaBar {
    t: String,
    o: serde_json::Number,
    h: serde_json::Number,
    l: serde_json::Number,
    c: serde_json::Number,
    v: u64,
    n: Option<u64>,
    vw: Option<serde_json::Number>,
}

/// Built-in Wave 2 AAPL daily-bars cassette.
pub fn demo_cassette_json() -> &'static str {
    include_str!("../../cassettes/alpaca/demo.json")
}
