//! Prismatik configuration.
//! Author: gh0stinthemirr0r · Version 0.1.0 · 2026-07-07
//!
//! Archive configuration keeps local research settings only. No authorizations
//! or broker credentials are loaded by this source snapshot.

use serde::Serialize;
use std::env;

pub const VERSION: &str = env!("CARGO_PKG_VERSION");

#[derive(Clone, Debug, Serialize)]
pub struct CostModel {
    /// Taker fee as a fraction of traded notional.
    pub fee_rate: f64,
    /// Modeled adverse fill as a fraction of traded notional.
    pub slippage_rate: f64,
}

impl CostModel {
    pub fn per_turnover(&self) -> f64 {
        self.fee_rate + self.slippage_rate
    }
}

#[derive(Clone, Debug, Serialize)]
pub struct RiskLimits {
    /// Never above fully invested.
    pub max_position_weight: f64,
    /// Halt a session at this drawdown.
    pub max_drawdown_kill: f64,
    /// Absolute exposure cap in USD.
    pub max_notional_usd: f64,
    /// Per-order cap in USD, the last line before any broker call.
    pub max_order_usd: f64,
}

impl RiskLimits {
    pub fn validate(&self) -> Result<(), String> {
        if !(self.max_position_weight > 0.0 && self.max_position_weight <= 1.0) {
            return Err("max_position_weight must be in (0, 1]".into());
        }
        if !(self.max_drawdown_kill > 0.0 && self.max_drawdown_kill < 1.0) {
            return Err("max_drawdown_kill must be in (0, 1)".into());
        }
        if self.max_notional_usd <= 0.0 || self.max_order_usd <= 0.0 {
            return Err("notional caps must be positive".into());
        }
        Ok(())
    }
}

/// Historical status shape, permanently disabled in the archive.
#[derive(Clone)]
pub struct AlpacaCreds {
    pub live: bool,
}

impl AlpacaCreds {
    pub fn configured(&self) -> bool {
        false
    }
}

fn env_f64(name: &str, default: f64) -> f64 {
    env::var(name)
        .ok()
        .and_then(|v| v.parse().ok())
        .unwrap_or(default)
}

#[derive(Clone)]
pub struct Settings {
    pub cost: CostModel,
    pub risk: RiskLimits,
    pub alpaca: AlpacaCreds,
    pub coinbase_rest: String,
    pub coinbase_ws: String,
    pub rest_timeout_secs: u64,
    pub host: String,
    pub port: u16,
}

impl Settings {
    pub fn from_env() -> Result<Self, String> {
        let risk = RiskLimits {
            max_position_weight: env_f64("PRISMATIK_MAX_WEIGHT", 1.0),
            max_drawdown_kill: env_f64("PRISMATIK_MAX_DD_KILL", 0.20),
            max_notional_usd: env_f64("PRISMATIK_MAX_NOTIONAL", 1000.0),
            max_order_usd: env_f64("PRISMATIK_MAX_ORDER", 250.0),
        };
        risk.validate()?;
        Ok(Self {
            cost: CostModel {
                fee_rate: env_f64("PRISMATIK_FEE_RATE", 0.006),
                slippage_rate: env_f64("PRISMATIK_SLIPPAGE_RATE", 0.0005),
            },
            risk,
            alpaca: AlpacaCreds { live: false },
            coinbase_rest: env::var("PRISMATIK_COINBASE_REST")
                .unwrap_or_else(|_| "https://api.exchange.coinbase.com".into()),
            coinbase_ws: env::var("PRISMATIK_COINBASE_WS")
                .unwrap_or_else(|_| "wss://ws-feed.exchange.coinbase.com".into()),
            rest_timeout_secs: 10,
            host: std::net::Ipv4Addr::LOCALHOST.to_string(),
            port: env::var("PRISMATIK_PORT")
                .ok()
                .and_then(|p| p.parse().ok())
                .unwrap_or(8787),
        })
    }

    pub fn periods_per_year(granularity_s: u32) -> f64 {
        (365.0 * 24.0 * 3600.0) / granularity_s as f64
    }
}

pub const VALID_GRANULARITIES: [u32; 6] = [60, 300, 900, 3600, 21600, 86400];
