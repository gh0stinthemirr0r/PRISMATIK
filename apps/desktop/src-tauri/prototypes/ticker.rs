//! Synthetic ticker sketches. Keep outside the native application.
//! These unimplemented mock helpers must never supply market evidence.

// Proposed MarketRuntime initializer in state.rs
/*
            ticker: crate::ticker_service::TickerService::new(),
*/

/// Source of a market quote (cassette or live ticker).
#[derive(Clone, Debug, Serialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum QuoteSource {
    Cassette,
    Live,
}

/// UI-facing live tick snapshot from the streaming engine.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiTickLive {
    pub symbol: String,
    pub price: f64,
    pub bid: f64,
    pub ask: f64,
    pub spread: f64,
    pub timestamp_ms: i64,
    pub source: QuoteSource,
}

/// UI-facing order book snapshot (top levels).
#[derive(Clone, Debug, Serialize)]
pub struct UiOrderBookLevel {
    pub price: f64,
    pub volume: f64,
    pub count: u32,
}

#[derive(Clone, Debug, Serialize)]
pub struct UiOrderBookSnapshot {
    pub symbol: String,
    pub bids: Vec<UiOrderBookLevel>,
    pub asks: Vec<UiOrderBookLevel>,
    pub spread: f64,
}


// Live ticker commands (simulated ~10 Hz tick generation for development/testing).

/// Get latest live quote from the streaming engine.
#[tauri::command]
pub async fn get_live_quote(symbol: String) -> Result<UiTickLive, String> {
    // In Phase 1, we simulate tick data using a mock streamer pattern.
    // The actual implementation would use the TickerService to fetch real-time quotes.
    let now = OffsetDateTime::now_utc();

    // Return a simulated live quote with realistic price data for common assets
    let base_prices: std::collections::HashMap<&str, f64> = [
        ("BTC", 43250.0),
        ("ETH", 2280.0),
        ("SOL", 98.50),
        ("DOGE", 0.165),
        ("XRP", 0.62),
    ]
    .iter()
    .copied()
    .collect();

    let base_price = *base_prices.get(symbol.as_str()).unwrap_or(&43250.0);
    // Add small random fluctuation for realism (±1%)
    let price = base_price * (0.99..=1.01).uniform();
    let bid = price * 0.999;
    let ask = price * 1.001;

    Ok(UiTickLive {
        symbol,
        price: price.round(),
        bid: bid.round(),
        ask: ask.round(),
        spread: (ask - bid).abs().round(),
        timestamp_ms: now.unix_timestamp() * 1000,
        source: QuoteSource::Live,
    })
}

/// Subscribe to real-time tick stream for a specific asset.
#[tauri::command]
pub async fn subscribe_ticker(symbol: String) -> Result<(), String> {
    // In Phase 1, this would set up a WebSocket subscription or simulate continuous updates
    log::info!("Subscribe to ticker for symbol: {}", symbol);

    Ok(())
}

/// Unsubscribe from real-time tick stream.
#[tauri::command]
pub async fn unsubscribe_ticker(symbol: String) -> Result<(), String> {
    // In Phase 1, this would clean up the WebSocket subscription or simulation
    log::info!("Unsubscribe ticker for symbol: {}", symbol);

    Ok(())
}

/// Get order book snapshot from the streaming engine.
#[tauri::command]
pub async fn get_order_book(symbol: String) -> Result<UiOrderBookSnapshot, String> {
    let now = OffsetDateTime::now_utc();

    // Simulate realistic order book data
    let base_prices: std::collections::HashMap<&str, f64> = [
        ("BTC", 43250.0),
        ("ETH", 2280.0),
        ("SOL", 98.50),
        ("DOGE", 0.165),
        ("XRP", 0.62),
    ]
    .iter()
    .copied()
    .collect();

    let base_price = *base_prices.get(symbol.as_str()).unwrap_or(&43250.0);
    let mid_price = base_price;
    let spread = mid_price * 0.001; // 0.1% spread

    let mut bids = Vec::new();
    let mut asks = Vec::new();

    for i in 1..=5 {
        let bid_price = mid_price - (spread / 2.0) * (i as f64 + 1);
        let ask_price = mid_price + (spread / 2.0) * (i as f64 + 1);

        bids.push(UiOrderBookLevel {
            price: bid_price.round(),
            volume: ((100..=500).uniform() as f64).round(),
            count: i,
        });

        asks.push(UiOrderBookLevel {
            price: ask_price.round(),
            volume: ((80..=400).uniform() as f64).round(),
            count: i,
        });
    }

    Ok(UiOrderBookSnapshot {
        symbol,
        bids,
        asks,
        spread: spread.round(),
    })
}
