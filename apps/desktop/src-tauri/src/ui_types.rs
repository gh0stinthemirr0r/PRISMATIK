//! UI-facing tick & orderbook types — JSON-serializable wrappers around the runtime primitives.

use serde::Serialize;

/// A single price snapshot, formatted for frontend consumption.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTick {
    pub symbol: String,
    pub exchange: String,
    pub pair: Option<String>,
    pub ask_price_usd: f64,
    pub bid_price_usd: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub spread_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub high_24h_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub low_24h_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub change_pct_24h: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "volume24hUsd")]
    pub volume_24h_usd: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none", rename = "marketCapUsd")]
    pub market_cap_usd: Option<f64>,
}

/// Order book level.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiOrderBookLevel {
    pub price_usd: f64,
    #[serde(rename = "volume")]
    pub volume_usd: f64,
    pub count: u32,
}

/// Full order book snapshot.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiOrderBook {
    pub symbol: String,
    pub exchange: String,
    #[serde(skip_serializing_if = "Option::is_none", rename = "pair")]
    pub pair: Option<String>,
    pub best_ask_usd: Option<f64>,
    pub best_bid_usd: Option<f64>,
    pub spread_usd: f64,
    #[serde(rename = "totalDepthUsd")]
    pub total_depth_usd: f64,
}
