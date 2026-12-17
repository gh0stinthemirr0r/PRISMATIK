#[derive(Debug, Clone)]
pub enum AssetType {
    Stock,
    Crypto,
    Forex,
    Commodity,
}

#[derive(Debug, Clone)]
pub struct MarketAsset {
    pub symbol: String,
    pub asset_type: AssetType,
    pub exchange: String,
    pub precision: u32,
}

#[derive(Debug, Clone)]
pub struct Tick {
    pub asset: MarketAsset,
    /// Synthetic samples must never be ingested as market observations.
    pub synthetic: bool,
    pub price: f64,
    pub volume: f64,
    pub timestamp: u64,
    pub bid: Option<f64>,
    pub ask: Option<f64>,
}

pub trait TickStreamer {
    fn next_tick(&mut self) -> Option<Tick>;
}

pub struct MockStreamer {
    pub asset: MarketAsset,
    pub current_price: f64,
    sample_index: u64,
}

impl MockStreamer {
    pub fn new(asset: MarketAsset, initial_price: f64) -> Self {
        Self {
            asset,
            current_price: initial_price,
            sample_index: 0,
        }
    }
}

impl TickStreamer for MockStreamer {
    fn next_tick(&mut self) -> Option<Tick> {
        // Replay a fixed synthetic fixture. The timestamp is elapsed fixture
        // seconds starting at zero, never a live observation time.
        const STEPS: [(f64, f64); 4] = [(0.25, 10.0), (-0.125, 20.0), (-0.25, 15.0), (0.125, 5.0)];
        let timestamp = self.sample_index;
        let (change, volume) = STEPS[(timestamp % STEPS.len() as u64) as usize];
        self.sample_index = self.sample_index.checked_add(1)?;
        self.current_price += change;
        Some(Tick {
            asset: self.asset.clone(),
            synthetic: true,
            price: self.current_price,
            volume,
            timestamp,
            bid: Some(self.current_price - 0.1),
            ask: Some(self.current_price + 0.1),
        })
    }
}

#[test]
fn mock_ticks_replay_independently_of_poll_order() {
    let asset = MarketAsset {
        symbol: "TEST".into(),
        asset_type: AssetType::Stock,
        exchange: "FIXTURE".into(),
        precision: 3,
    };
    let mut left = MockStreamer::new(asset.clone(), 100.0);
    let mut right = MockStreamer::new(asset, 100.0);
    let samples: Vec<_> = (0..8).map(|_| left.next_tick().unwrap()).collect();
    for (i, sample) in samples.iter().enumerate() {
        let replay = right.next_tick().unwrap();
        assert!(sample.synthetic && replay.synthetic);
        assert_eq!(replay.timestamp, i as u64);
        assert_eq!(replay.price, sample.price);
        assert_eq!(replay.volume, sample.volume);
    }
}

pub struct DataManager {
    pub assets: Vec<MarketAsset>,
    pub streams: Vec<Box<dyn TickStreamer>>,
}

impl DataManager {
    pub fn new() -> Self {
        Self {
            assets: Vec::new(),
            streams: Vec::new(),
        }
    }

    pub fn add_asset(&mut self, asset: MarketAsset) {
        self.assets.push(asset);
    }

    pub fn add_streamer(&mut self, streamer: Box<dyn TickStreamer>) {
        self.streams.push(streamer);
    }

    pub fn update_all_ticks(&mut self) -> Vec<Tick> {
        let mut ticks = Vec::new();
        for streamer in &mut self.streams {
            if let Some(tick) = streamer.next_tick() {
                ticks.push(tick);
            }
        }
        ticks
    }
}
