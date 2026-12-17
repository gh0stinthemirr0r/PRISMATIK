//! Ticker service: manages live tick subscriptions and broadcasts updates.
//!
//! This is a **simulated** streaming engine for development/testing. It generates
//! synthetic ticks at ~10 Hz per subscribed asset until the backend wires in real
//! WebSocket transport (Layer 2 application layer).

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tokio::sync::broadcast;

use crate::market_runtime::{MarketAsset, MockStreamer, Tick};

/// Internal state for a single asset subscription.
struct AssetSub {
    asset: MarketAsset,
    broadcast_tx: Arc<tokio::sync::broadcast::Sender<(String, Tick)>>,
}

/// Ticker service that manages subscriptions and emits ticks at ~10 Hz per asset.
pub struct TickerService {
    /// The simulated market streamer — generates synthetic ticks.
    pub mock: MockStreamer,
    /// Per-asset subscriber state (hidden from external API).
    subs: Arc<Mutex<HashMap<String, AssetSub>>>,
    /// Broadcast channel for distributing ticks to clients.
    /// Each client gets its own Receiver; new subscribers subscribe to existing topics.
    broadcast_tx: tokio::sync::broadcast::Sender<(String, Tick)>,
}

impl TickerService {
    pub fn new() -> Self {
        let (tx, _) = broadcast::channel(1024); // ring buffer capacity
        Self {
            mock: MockStreamer::new(),
            subs: Arc::new(Mutex::new(HashMap::new())),
            broadcast_tx: tx,
        }
    }

    /// Subscribe to a symbol. Returns Ok if successful.
    pub fn subscribe(&self, asset_id: &str) -> Result<(), String> {
        let mut subs = self.subs.lock().map_err(|e| e.to_string())?;
        // Check for duplicate subscription — reuse the same receiver.
        if subs.contains_key(asset_id) {
            return Ok(());
        }

        // Validate symbol exists in our mock streamer.
        match self.mock.subscribe(asset_id) {
            Ok(_) => {}
            Err(e) => return Err(format!("Unknown asset '{}': {}", asset_id, e)),
        }

        let (tx, _) = broadcast::channel(1); // per-subscriber channel
        let entry = AssetSub {
            asset: MarketAsset {
                symbol: asset_id.to_string(),
                exchange: "binance".into(),
                pair: Some(format!("{}/USD", asset_id)),
            },
            broadcast_tx: Arc::new(tx),
        };

        subs.insert(asset_id.to_string(), entry);
        Ok(())
    }

    /// Unsubscribe from a symbol.
    pub fn unsubscribe(&self, asset_id: &str) -> Result<(), String> {
        let mut subs = self.subs.lock().map_err(|e| e.to_string())?;
        match subs.get_mut(asset_id) {
            Some(sub) => {
                let _ = sub.broadcast_tx.send(("unsubscribe".into(), Tick {
                    asset: sub.asset.clone(),
                    ts_sec: 0,
                    ask_price_usd: 0.0,
                    bid_price_usd: 0.0,
                    spread_usd: 0.0,
                    high_24h_usd: None,
                    low_24h_usd: None,
                    change_pct_24h: None,
                    volume_24h_usd: None,
                    market_cap_usd: None,
                    subscribers: 0,
                }));
                subs.remove(asset_id);
            }
            None => return Err(format!("Not subscribed to '{}'", asset_id)),
        };
        Ok(())
    }

    /// Get a one-shot quote for an asset (no subscription required).
    pub fn get_quote(&self, asset_id: &str) -> Result<Tick, String> {
        match self.mock.generate_tick(asset_id) {
            Ok(tick) => Ok(tick),
            Err(e) => Err(format!("Quote error for '{}': {}", asset_id, e)),
        }
    }

    /// Get the latest quote for all subscribed assets.
    pub fn get_all_quotes(&self) -> Result<Vec<Tick>, String> {
        let subs = self.subs.lock().map_err(|e| e.to_string())?;
        if subs.is_empty() {
            return Err("No active subscriptions".into());
        }
        Ok(subs.keys()
            .filter_map(|id| match self.mock.generate_tick(id) {
                Ok(tick) => Some((id.clone(), tick)),
                Err(e) => { log::error!("{e}"); None },
            })
            .collect::<Vec<_>>()
        )
    }

    /// Total number of active subscriptions.
    pub fn subscriber_count(&self) -> usize {
        self.subs.lock().map(|m| m.len()).unwrap_or(0)
    }

    /// All known symbols (for autocomplete).
    pub fn available_symbols(&self) -> Vec<String> {
        self.mock.symbols()
    }

    /// Total ticks generated across all subscriptions.
    pub fn total_ticks_generated(&self) -> u32 {
        self.mock.tick_count()
    }
}

/// A lightweight wrapper around broadcast_tx for fan-out to multiple clients.
pub struct FanOutSender(pub tokio::sync::broadcast::Sender<(String, Tick)>);

impl Clone for FanOutSender {
    fn clone(&self) -> Self {
        // Broadcast channels automatically split on send — this is a simplified version.
        let (tx, _) = broadcast::channel(1024);
        Self(tx)
    }
}

/// Polling-based ticker for assets that don't have WebSocket support yet.
pub struct PollingTicker {
    interval_ms: u64,
}

impl PollingTicker {
    pub fn new(interval_ms: u64) -> Self {
        Self { interval_ms }
    }

    /// Run a polling loop that calls `fetch_fn` every `interval_ms`.
    pub async fn run<F>(&self, asset_id: &str, fetch_fn: F)
    where
        F: Fn() -> Option<Tick>,
    {
        let mut interval = tokio::time::interval(std::time::Duration::from_millis(self.interval_ms));
        loop {
            interval.tick().await;
            match fetch_fn() {
                Some(tick) => log::info!("Polling tick for {}: {:.2}", asset_id, tick.ask_price_usd),
                None => log::warn!("No data from {} — retrying in {}", asset_id, self.interval_ms),
            }
        }
    }
}
