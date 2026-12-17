//! Local paper accounting only. One bounded command and one reply per process.
//! The parent verifies the operator's capability. This process has neither a
//! broker port nor a market-data client. Only hypothetical fills are persisted.

#![forbid(unsafe_code)]

#[path = "paper_desk/news.rs"]
mod news;
#[path = "paper_desk/risk.rs"]
mod risk;
#[path = "paper_desk/store.rs"]
mod store;

use prismatik_determinism::{Clock, ContentHash, SystemClock};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};

type Result<T> = std::result::Result<T, &'static str>;
const MAX_SAFE: i64 = 9_007_199_254_740_991;
const INITIAL_CASH: i64 = 10_000_000;
const MAX_BUY: i64 = 1_000_000;
const BPS: i128 = 10_000;
const FEE: i128 = 5;
const SLIPPAGE: i128 = 5;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Side {
    Buy,
    Sell,
}

/// Only the selected label, rationale code, model slug and digests cross this
/// boundary. The bridge validates the rationale against the live ballot.
#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct PaperDecision {
    choice: String,
    rationale: String,
    model: String,
    prompt_hash: String,
    response_hash: String,
}

impl PaperDecision {
    fn valid_for(&self, rule: &str) -> bool {
        self.choice == rule
            && matches!(
                (rule, self.rationale.as_str()),
                ("trend", "trend_rule")
                    | ("breakout", "breakout_rule")
                    | ("reversion", "reversion_rule")
                    | ("consensus", "majority" | "unanimous")
            )
            && valid_model(&self.model)
            && hash_text(&self.prompt_hash)
            && hash_text(&self.response_hash)
    }
}

fn valid_model(s: &str) -> bool {
    (1..=100).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || b"_.:-".contains(&b))
}

/// The bridge binds votes to the proposed direction. The ledger verifies
/// the threshold and checks the recorded exposure limits against each prior book.
#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct ScanReview {
    budget_cents: u32,
    max_cost_cents: u32,
    max_positions: u8,
    min_votes: u8,
    votes: u8,
}

impl ScanReview {
    fn valid(&self) -> bool {
        (1..=MAX_BUY).contains(&i64::from(self.budget_cents))
            && (1..=10_000_000).contains(&self.max_cost_cents)
            && (1..=11).contains(&self.max_positions)
            && (1..=3).contains(&self.min_votes)
            && (self.min_votes..=3).contains(&self.votes)
    }
}

// Historical records omit optional metadata. Explicit nulls are malformed.
fn read_optional<'de, D: serde::Deserializer<'de>, T: Deserialize<'de>>(
    deserializer: D,
) -> std::result::Result<Option<T>, D::Error> {
    T::deserialize(deserializer).map(Some)
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Metadata {
    id: String,
    symbol: String,
    side: Side,
    budget_cents: i64,
    observed_at: i64,
    bar_end: i64,
    expires_at: i64,
    evidence: String,
    ticker_hash: String,
    bars_hash: String,
    source: String,
    rule: String,
    interval: i64,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_optional"
    )]
    decision: Option<PaperDecision>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_optional"
    )]
    scan: Option<ScanReview>,
    #[serde(
        default,
        skip_serializing_if = "Option::is_none",
        deserialize_with = "read_optional"
    )]
    news: Option<news::Review>,
}

fn hash_text(s: &str) -> bool {
    s.len() == 64
        && s.bytes()
            .all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

impl Metadata {
    fn scale(&self) -> Result<i128> {
        match self.symbol.as_str() {
            "BTC" | "ETH" | "SOL" | "LINK" | "AVAX" => Ok(100_000_000),
            "AAPL" | "MSFT" | "NVDA" | "TSLA" | "SPY" | "QQQ" => Ok(1),
            _ => Err("invalid"),
        }
    }

    fn valid(&self) -> bool {
        self.scale().is_ok()
            && self.scan.as_ref().is_none_or(ScanReview::valid)
            && [&self.id, &self.evidence, &self.ticker_hash, &self.bars_hash]
                .iter()
                .all(|s| hash_text(s))
            && match (self.source.as_str(), &self.decision) {
                ("logic" | "openai", None) => true,
                ("openai", Some(decision)) => decision.valid_for(&self.rule),
                _ => false,
            }
            && matches!(
                self.rule.as_str(),
                "trend" | "breakout" | "reversion" | "consensus"
            )
            && matches!(self.interval, 1 | 5 | 15 | 60)
            && [self.observed_at, self.bar_end, self.expires_at]
                .iter()
                .all(|v| (1..=MAX_SAFE).contains(v))
            && (0..=MAX_SAFE).contains(&self.budget_cents)
            && self.news.as_ref().is_none_or(|news| news.valid_for(self))
    }
}

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Ticket {
    #[serde(flatten)]
    meta: Metadata,
    price_micros: i64,
    expected_root: String,
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
enum Command {
    Status {},
    Performance {},
    Risk {
        #[serde(rename = "expectedRoot")]
        expected_root: String,
        limits: risk::Limits,
    },
    Preview(Ticket),
    Approve(Ticket),
    Decline(Ticket),
}

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum Status {
    Filled,
    Rejected,
    Declined,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Receipt {
    #[serde(flatten)]
    meta: Metadata,
    at: i64,
    status: Status,
    reason: String,
    quantity: i64,
    price_micros: i64,
    amount_cents: i64,
    fee_cents: i64,
    realized_cents: i64,
    // Absent on old records to preserve their canonical bytes and audit roots.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    alternative_micros: Option<i64>,
}

/// Compact, chronological projection for comparing decisions across the full
/// ledger. The model slug is available only on attributed AI decisions.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct PerformanceRow {
    id: String,
    symbol: String,
    at: i64,
    side: Side,
    status: Status,
    source: String,
    rule: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    model: Option<String>,
    interval: i64,
    realized_cents: i64,
    amount_cents: i64,
    fee_cents: i64,
    price_micros: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    alternative_micros: Option<i64>,
}

impl From<&Receipt> for PerformanceRow {
    fn from(r: &Receipt) -> Self {
        Self {
            id: r.meta.id.clone(),
            symbol: r.meta.symbol.clone(),
            at: r.at,
            side: r.meta.side,
            status: r.status,
            source: r.meta.source.clone(),
            rule: r.meta.rule.clone(),
            model: r.meta.decision.as_ref().map(|d| d.model.clone()),
            interval: r.meta.interval,
            realized_cents: r.realized_cents,
            amount_cents: r.amount_cents,
            fee_cents: r.fee_cents,
            price_micros: r.price_micros,
            alternative_micros: r.alternative_micros,
        }
    }
}

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Position {
    symbol: String,
    quantity: i64,
    price_micros: i64,
    cost_cents: i64,
}

#[derive(Debug)]
struct Account {
    cash: i64,
    realized: i64,
    fees: i64,
    positions: BTreeMap<String, Position>,
    risk: risk::Book,
}

fn ceiling(value: i128, divisor: i128) -> i128 {
    (value + divisor - 1) / divisor
}

fn safe(value: i128) -> Result<i64> {
    if value.abs() <= i128::from(MAX_SAFE) {
        Ok(value as i64)
    } else {
        Err("Amount exceeds the paper ledger's numeric limits.")
    }
}

impl Account {
    fn empty() -> Self {
        Self {
            cash: INITIAL_CASH,
            realized: 0,
            fees: 0,
            positions: BTreeMap::new(),
            risk: risk::Book::default(),
        }
    }

    fn decide(&self, ticket: &Ticket, at: i64, decline: bool) -> Receipt {
        let mut receipt = Receipt {
            meta: ticket.meta.clone(),
            at,
            status: Status::Rejected,
            reason: String::new(),
            quantity: 0,
            price_micros: 0,
            amount_cents: 0,
            fee_cents: 0,
            realized_cents: 0,
            alternative_micros: None,
        };
        let raw = i128::from(ticket.price_micros);
        let simulated = match ticket.meta.side {
            Side::Buy => ceiling(raw * (BPS + SLIPPAGE), BPS),
            Side::Sell => raw * (BPS - SLIPPAGE) / BPS,
        };
        if decline {
            // Reuse the same eligibility, sizing and slippage checks as a fill.
            // Keep only the hypothetical price. No cash, units or fees move.
            let mut hypothetical = receipt.clone();
            if self.fill(&mut hypothetical, simulated).is_ok() {
                receipt.alternative_micros = Some(hypothetical.price_micros);
            }
            receipt.status = Status::Declined;
            receipt.reason = "Operator declined the paper ticket.".into();
        } else if let Err(reason) = self.fill(&mut receipt, simulated) {
            receipt.reason = reason.into();
        }
        receipt
    }

    // Every input is bounded by MAX_SAFE before multiplication. All intermediate
    // products fit in i128. Round buys and fees up, sale proceeds down.
    fn fill(&self, out: &mut Receipt, simulated: i128) -> Result<()> {
        let m = &out.meta;
        // During replay, check the original decision time. Older receipts
        // have no review. A late decline has no eligible hypothetical fill.
        if m.news.as_ref().is_some_and(|news| !news.current(out.at)) {
            return Err("News review expired. Refresh the paper ticket.");
        }
        if out.at >= m.expires_at
            || out.at - m.observed_at >= 45_000
            || out.at >= m.bar_end + m.interval * 60_000
        {
            return Err("Paper ticket expired. Refresh the market data.");
        }
        if m.observed_at > out.at + 2_000 || m.bar_end > m.observed_at || m.bar_end > out.at {
            return Err("The observation or completed bar has an invalid timestamp.");
        }
        let price = safe(simulated)?;
        if price <= 0 {
            return Err("Simulated price is too small.");
        }
        let position = self.positions.get(&m.symbol);
        // USD micros per USD cent, times quantity units per asset.
        let divisor = 10_000 * m.scale()?;
        let (quantity, amount, basis) = match m.side {
            Side::Buy => {
                if !(1..=MAX_BUY).contains(&m.budget_cents) {
                    return Err(
                        "Entry budget must be positive and at most $10,000 including fees.",
                    );
                }
                if position.is_some() {
                    return Err("A paper position is already open.");
                }
                self.allow_entry(out.at, m.budget_cents)?;
                if let Some(scan) = m.scan {
                    if m.budget_cents != i64::from(scan.budget_cents) {
                        return Err("Entry budget differs from the scanner budget.");
                    }
                    if self.positions.len() >= usize::from(scan.max_positions) {
                        return Err("Position limit reached.");
                    }
                    // Reserve the full budget even when whole-share rounding
                    // would leave cash unspent.
                    if self.open_cost() + m.budget_cents > i64::from(scan.max_cost_cents) {
                        return Err("Open cost limit exceeded.");
                    }
                }
                if self.cash < m.budget_cents {
                    return Err("Insufficient paper cash for this budget.");
                }
                let available = i128::from(m.budget_cents) * BPS / (BPS + FEE);
                let qty = safe(available * divisor / simulated)?;
                if qty == 0 {
                    return Err("Budget is too small for one tradable unit and its fee.");
                }
                (qty, ceiling(i128::from(qty) * simulated, divisor), 0)
            },
            Side::Sell => {
                if m.budget_cents != 0 {
                    return Err("A full exit must have a zero entry budget.");
                }
                let p = position.ok_or("No open paper position to exit.")?;
                (
                    p.quantity,
                    i128::from(p.quantity) * simulated / divisor,
                    p.cost_cents,
                )
            },
        };
        if amount == 0 {
            return Err("Simulated proceeds are below one cent.");
        }
        let fee = ceiling(amount * FEE, BPS);
        let pnl = if m.side == Side::Sell {
            amount - fee - i128::from(basis)
        } else {
            0
        };
        safe(i128::from(self.fees) + fee)?;
        safe(i128::from(self.realized) + pnl)?;
        safe(i128::from(self.risk.today(out.at)) + pnl)?;
        safe(i128::from(self.cash) + amount - fee)?;
        let amount = safe(amount)?;
        out.status = Status::Filled;
        out.reason = "Simulated fill.".into();
        out.price_micros = price;
        out.quantity = quantity;
        out.amount_cents = amount;
        out.fee_cents = fee as i64;
        out.realized_cents = pnl as i64;
        Ok(())
    }

    fn apply(&mut self, receipt: &Receipt) -> Result<()> {
        if let Some(price) = receipt.alternative_micros {
            if receipt.status != Status::Declined {
                return Err("integrity");
            }
            // Check eligibility against the account at this exact ledger step.
            let mut hypothetical = receipt.clone();
            self.fill(&mut hypothetical, i128::from(price))
                .map_err(|_| "integrity")?;
        }
        if receipt.status != Status::Filled {
            if [
                receipt.quantity,
                receipt.price_micros,
                receipt.amount_cents,
                receipt.fee_cents,
                receipt.realized_cents,
            ]
            .iter()
            .any(|v| *v != 0)
            {
                return Err("integrity");
            }
            return Ok(());
        }
        // Recompute units, cash and realized P&L from the simulated fill price
        // and the prior projection. Never trust stored balances.
        let mut checked = receipt.clone();
        self.fill(&mut checked, i128::from(receipt.price_micros))
            .map_err(|_| "integrity")?;
        if checked != *receipt {
            return Err("integrity");
        }
        let symbol = &receipt.meta.symbol;
        self.fees += receipt.fee_cents;
        self.realized += receipt.realized_cents;
        match receipt.meta.side {
            Side::Buy => {
                let cost = receipt.amount_cents + receipt.fee_cents;
                self.cash -= cost;
                self.positions.insert(
                    symbol.clone(),
                    Position {
                        symbol: symbol.clone(),
                        quantity: receipt.quantity,
                        price_micros: receipt.price_micros,
                        cost_cents: cost,
                    },
                );
            },
            Side::Sell => {
                self.positions.remove(symbol);
                self.cash += receipt.amount_cents - receipt.fee_cents;
                self.risk.record_exit(receipt, self.realized);
            },
        }
        Ok(())
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct Reply {
    risk: risk::Snapshot,
    cash_cents: i64,
    realized_cents: i64,
    fees_cents: i64,
    positions: Vec<Position>,
    history: Vec<Receipt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    performance: Option<Vec<PerformanceRow>>,
    count: usize,
    root: ContentHash,
    #[serde(skip_serializing_if = "Option::is_none")]
    receipt: Option<Receipt>,
    #[serde(skip_serializing_if = "Option::is_none")]
    duplicate: Option<bool>,
}

fn handle(dir: &Path, cmd: Command, clock: &dyn Clock) -> Result<Reply> {
    let mut ledger = store::Ledger::read(dir)?;
    let now = i64::try_from(clock.now().unix_timestamp_nanos() / 1_000_000)
        .ok()
        .filter(|v| (1..=MAX_SAFE).contains(v))
        .ok_or("invalid")?;
    let mut result = None;
    let mut duplicate = None;
    let preview = matches!(cmd, Command::Preview(_));
    let decline = matches!(cmd, Command::Decline(_));
    if let Command::Risk {
        expected_root,
        limits,
    } = &cmd
    {
        if !limits.valid() || !hash_text(expected_root) {
            return Err("invalid");
        }
        if expected_root != &hex::encode(ledger.root().as_bytes()) {
            return Err("conflict");
        }
        if *limits != ledger.account.risk.limits {
            let commitment =
                ContentHash::from_bytes(&serde_json::to_vec(&cmd).map_err(|_| "invalid")?);
            ledger.configure(
                dir,
                risk::Change {
                    at: now,
                    limits: *limits,
                },
                commitment,
            )?;
        }
    } else if let Command::Preview(t) | Command::Approve(t) | Command::Decline(t) = &cmd {
        if !t.meta.valid()
            || !(1..=MAX_SAFE).contains(&t.price_micros)
            || !hash_text(&t.expected_root)
        {
            return Err("invalid");
        }
        // The commitment binds retries to the exact ticket and operator action.
        // Its input (including the market quote) is never written to storage.
        let commitment = ContentHash::from_bytes(&serde_json::to_vec(&cmd).map_err(|_| "invalid")?);
        if let Some((old, original)) = ledger.find(&t.meta.id) {
            if commitment != original {
                return Err("conflict");
            }
            result = Some(old.clone());
            duplicate = Some(true);
        } else {
            // Only an exact, already-committed retry can return a historical
            // receipt without a review. A stale review can only be declined.
            let news = t.meta.news.as_ref().ok_or("invalid")?;
            if now < news.reviewed_at || (!decline && !news.current(now)) {
                return Err("invalid");
            }
            if t.expected_root != hex::encode(ledger.root().as_bytes()) {
                return Err("conflict");
            }
            let receipt = ledger.account.decide(t, now, decline);
            if !preview {
                match ledger.append(dir, receipt.clone(), commitment) {
                    // The winning process may have received this exact command.
                    // Reconcile its committed result without another write.
                    Err("conflict") => {
                        let current = store::Ledger::read(dir)?;
                        let latest = current
                            .find(&t.meta.id)
                            .filter(|(_, original)| *original == commitment)
                            .ok_or("conflict")?
                            .0
                            .clone();
                        return Ok(current.reply(Some(latest), Some(true), false, now));
                    },
                    other => other?,
                }
                duplicate = Some(false);
            }
            result = Some(receipt);
        }
    }
    Ok(ledger.reply(
        result,
        duplicate,
        matches!(cmd, Command::Performance {}),
        now,
    ))
}

fn run() -> Result<Reply> {
    let dir = PathBuf::from(std::env::var_os("PRISMATIK_PAPER_STORE").ok_or("store")?);
    let mut line = Vec::new();
    io::stdin()
        .lock()
        .take(8193)
        .read_until(b'\n', &mut line)
        .map_err(|_| "invalid")?;
    if line.len() > 8192 {
        return Err("invalid");
    }
    let command = serde_json::from_slice(&line).map_err(|_| "invalid")?;
    handle(&dir, command, &SystemClock::new())
}

fn main() {
    let bytes = match run() {
        Ok(reply) => serde_json::to_vec(&reply),
        Err(error) => serde_json::to_vec(&serde_json::json!({"error":error})),
    };
    if let Ok(mut bytes) = bytes {
        bytes.push(b'\n');
        let _ = io::stdout().lock().write_all(&bytes);
    }
}

#[cfg(test)]
#[path = "paper_desk/tests.rs"]
mod tests;
