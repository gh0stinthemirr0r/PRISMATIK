//! Core market runtime primitives for live tick streaming.
//!
//! This module provides:
//! - `MarketAsset`: identifies a tradable instrument (symbol, exchange, pair)
//! - `Tick`: single price snapshot with full order book data
//! - `OrderBook`: aggregated bid/ask levels
//! - `MockStreamer`: generates simulated ticks for development/testing

use std::fmt;

/// Unique identifier for a market asset.
#[derive(Clone, Debug, PartialEq)]
pub struct MarketAsset {
    pub symbol: String,          // e.g. "BTC" or "ETH"
    pub exchange: String,        // e.g. "binance", "kraken"
    pub pair: Option<String>,    // e.g. Some("BTC/USD") — for forex/stocks
}

impl fmt::Display for MarketAsset {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        write!(f, "{} ({}{})", self.symbol, self.exchange, self.pair.as_deref().unwrap_or(""))
    }
}

/// A single price snapshot from a market data feed.
#[derive(Clone, Debug)]
pub struct Tick {
    /// Asset this tick belongs to.
    pub asset: MarketAsset,

    /// Unix timestamp in seconds when the tick was captured.
    pub ts_sec: u64,

    /// Best ask price (lowest sell order).
    pub ask_price_usd: f64,

    /// Best bid price (highest buy order).
    pub bid_price_usd: f64,

    /// Spread in USD between best ask and best bid.
    #[cfg_attr(feature = "serde", derive(serde::Serialize))]
    #[cfg_attr(feature = "serde", serde(rename = "spread"))]
    pub spread_usd: f64,

    /// 24-hour high price.
    pub high_24h_usd: Option<f64>,

    /// 24-hour low price.
    pub low_24h_usd: Option<f64>,

    /// 24-hour change in percent (positive = up).
    #[cfg_attr(feature = "serde", derive(serde::Serialize))]
    #[cfg_attr(feature = "serde", serde(rename = "change_pct_24h"))]
    pub change_pct_24h: Option<f64>,

    /// 24-hour volume in USD.
    #[cfg_attr(feature = "serde", derive(serde::Serialize))]
    #[cfg_attr(feature = "serde", serde(rename = "volume_24h_usd"))]
    pub volume_24h_usd: Option<f64>,

    /// Market cap in USD (for spot assets).
    #[cfg_attr(feature = "serde", derive(serde::Serialize))]
    #[cfg_attr(feature = "serde", serde(rename = "market_cap_usd"))]
    pub market_cap_usd: Option<f64>,

    /// Number of active subscribers for this asset.
    #[cfg_attr(feature = "serde", skip_serializing)]
    pub subscribers: u32,
}

impl Tick {
    /// Convert to a UI-friendly price string (formatted with 2 decimal places).
    pub fn price_str(&self) -> String {
        format!("{:.2}", self.ask_price_usd)
    }

    /// Whether the asset is in an uptrend during this tick.
    pub fn is_up_trending(&self) -> bool {
        self.change_pct_24h.unwrap_or(0.0) > 1.0
    }

    /// Whether the spread is healthy (< 0.5% of ask price).
    pub fn has_good_spread(&self) -> bool {
        if self.ask_price_usd == 0.0 { return true; }
        (self.spread_usd / self.ask_price_usd) * 100.0 < 0.5
    }
}

/// Snapshot of bid/ask levels for an asset at a point in time.
#[derive(Clone, Debug)]
pub struct OrderBook {
    pub asset: MarketAsset,
    /// Timestamp when this order book was captured (unix seconds).
    pub ts_sec: u64,
    /// Aggregate depth by price level.
    #[cfg_attr(feature = "serde", derive(serde::Serialize))]
    pub levels: Vec<OrderBookLevel>,
}

/// A single price level in an order book.
#[derive(Clone, Debug)]
pub struct OrderBookLevel {
    pub price_usd: f64,
    /// Volume at this level (in USD).
    #[cfg_attr(feature = "serde", derive(serde::Serialize))]
    #[cfg_attr(feature = "serde", serde(rename = "volume"))]
    pub volume_usd: f64,

    /// Count of orders at this price.
    #[cfg_attr(feature = "serde", derive(serde::Serialize))]
    pub count: u32,
}

impl OrderBook {
    /// Best ask level (lowest price).
    pub fn best_ask(&self) -> Option<&OrderBookLevel> {
        self.levels.iter().min_by_key(|l| l.price_usd)
    }

    /// Best bid level (highest price).
    pub fn best_bid(&self) -> Option<&OrderBookLevel> {
        self.levels.iter().max_by_key(|l| l.price_usd)
    }

    /// Spread in USD between best ask and best bid.
    pub fn spread(&self) -> f64 {
        match (self.best_ask(), self.best_bid()) {
            (Some(ask), Some(bid)) => ask.price_usd - bid.price_usd,
            _ => 0.0,
        }
    }

    /// Total visible depth in USD.
    pub fn total_depth(&self) -> f64 {
        self.levels.iter().map(|l| l.volume_usd).sum()
    }
}

/// Simulator for generating synthetic ticks and order books.
pub struct MockStreamer {
    assets: Vec<MarketAsset>,
    base_prices: Vec<f64>,
    tick_count: u32,
}

impl MockStreamer {
    /// Create a new mock streamer with default crypto symbols.
    pub fn new() -> Self {
        let assets = vec![
            MarketAsset { symbol: "BTC".into(), exchange: "binance".into(), pair: Some("BTC/USD".into()) },
            MarketAsset { symbol: "ETH".into(), exchange: "binance".into(), pair: Some("ETH/USD".into()) },
            MarketAsset { symbol: "SOL".into(), exchange: "binance".into(), pair: Some("SOL/USD".into()) },
            MarketAsset { symbol: "DOGE".into(), exchange: "binance".into(), pair: Some("DOGE/USD".into()) },
            MarketAsset { symbol: "XRP".into(), exchange: "kraken".into(), pair: Some("XRP/USD".into()) },
        ];

        let base_prices = vec![68000.0, 3450.0, 172.0, 0.24, 0.62];

        Self { assets, base_prices, tick_count: 0 }
    }

    /// Subscribe to a single asset — returns Ok if the asset is known, Err otherwise.
    pub fn subscribe(&mut self, symbol: &str) -> Result<&MarketAsset, String> {
        let idx = self.assets.iter().position(|a| a.symbol == symbol && a.exchange == "binance");
        match idx {
            Some(i) => Ok(&self.assets[i]),
            None => Err(format!("Unknown asset: {}", symbol)),
        }
    }

    /// Generate the next tick for an asset. Returns Ok on success, Err if unknown.
    pub fn generate_tick(&mut self, symbol: &str) -> Result<Tick, String> {
        let idx = match self.assets.iter().position(|a| a.symbol == symbol) {
            Some(i) => i,
            None => return Err(format!("Unknown asset: {}", symbol)),
        };

        let base_price = self.base_prices[idx];
        // Random walk with mean-reversion toward the base.
        let drift = (0.5..1.5).map(|_| 1.0).sum::<f64>() / 2.0; // ~1.0 on average
        let noise = ((-0.1)..0.1).map(|_| std::rand::Rng::gen_range((-0.1)..(0.1))).sum();
        let price = base_price * (1.0 + drift + noise);

        self.tick_count += 1;
        Ok(Tick {
            asset: self.assets[idx].clone(),
            ts_sec: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            ask_price_usd: price,
            bid_price_usd: price * 0.995, // 0.5% spread
            spread_usd: price * 0.005,
            high_24h_usd: Some(base_price * 1.03),
            low_24h_usd: Some(base_price * 0.97),
            change_pct_24h: Some((drift * 100.0).round()),
            volume_24h_usd: Some((base_price * 1e6) as f64 + (std::rand::Rng::gen_range(0..1000)) as f64),
            market_cap_usd: Some((price * 1e9) as f64),
            subscribers: 1, // placeholder; actual subscriber count is in the runtime.
        })
    }

    /// Generate a synthetic order book for an asset.
    pub fn generate_orderbook(&self, symbol: &str) -> Result<OrderBook, String> {
        let idx = match self.assets.iter().position(|a| a.symbol == symbol) {
            Some(i) => i,
            None => return Err(format!("Unknown asset: {}", symbol)),
        };

        let price = self.base_prices[idx];
        // Generate 20 levels around the midpoint.
        let mut levels = Vec::new();
        for delta in (-19..=19).rev() {
            let level_price = price * (1.0 + delta as f64 / 500.0);
            if level_price > 0.0 {
                let vol = ((std::rand::Rng::gen_range(0..20)) as f64) * 100.0; // $100-$1900 per level
                levels.push(OrderBookLevel {
                    price_usd: level_price,
                    volume_usd: vol,
                    count: (std::rand::Rng::gen_range(1..5)) as u32 + 1,
                });
            }
        }

        Ok(OrderBook {
            asset: self.assets[idx].clone(),
            ts_sec: std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
            levels,
        })
    }

    /// Total number of ticks generated across all subscriptions.
    pub fn tick_count(&self) -> u32 { self.tick_count }

    /// Number of subscribed assets.
    pub fn subscriber_count(&self) -> usize {
        // A more accurate implementation would track per-asset subscribers.
        self.assets.len()
    }

    /// Get all known symbols for autocompletion.
    pub fn symbols(&self) -> Vec<String> {
        self.assets.iter().map(|a| a.symbol.clone()).collect()
    }
}
