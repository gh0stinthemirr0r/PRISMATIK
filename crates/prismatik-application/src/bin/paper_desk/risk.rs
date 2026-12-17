//! Account-wide paper limits are ledger events. The projection tracks all
//! realized results, including those that precede the first policy change.

use super::*;

const DAY: i64 = 86_400_000;
const SLOTS: u8 = 11;
const MAX_COST: u32 = SLOTS as u32 * MAX_BUY as u32;

#[derive(Clone, Copy, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Limits {
    pub(super) max_entry_cents: u32,
    pub(super) max_cost_cents: u32,
    pub(super) max_positions: u8,
    pub(super) daily_loss_cents: u32,
    pub(super) max_drawdown_cents: u32,
    pub(super) halted: bool,
}

impl Default for Limits {
    fn default() -> Self {
        // The previous effective ceilings preserve historical replay, including
        // books that grew beyond their initial cash after profitable exits.
        Self {
            max_entry_cents: MAX_BUY as u32,
            max_cost_cents: MAX_COST,
            max_positions: SLOTS,
            daily_loss_cents: 0,
            max_drawdown_cents: 0,
            halted: false,
        }
    }
}

impl Limits {
    pub(super) fn valid(self) -> bool {
        (1..=MAX_BUY as u32).contains(&self.max_entry_cents)
            && (1..=MAX_COST).contains(&self.max_cost_cents)
            && (1..=SLOTS).contains(&self.max_positions)
            && i64::from(self.daily_loss_cents) <= INITIAL_CASH
            && i64::from(self.max_drawdown_cents) <= INITIAL_CASH
    }
}

#[derive(Debug, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub(super) struct Change {
    pub(super) at: i64,
    pub(super) limits: Limits,
}

#[derive(Debug, Default)]
pub(super) struct Book {
    pub(super) limits: Limits,
    changes: usize,
    updated_at: Option<i64>,
    peak: i64,
    // Index exits by their actual UTC day, even if the clock moves backwards.
    daily: BTreeMap<i64, i64>,
}

impl Book {
    pub(super) fn update(&mut self, change: &Change) -> Result<()> {
        if !change.limits.valid() || change.limits == self.limits {
            return Err("integrity");
        }
        self.limits = change.limits;
        self.updated_at = Some(change.at);
        self.changes += 1;
        Ok(())
    }

    pub(super) fn record_exit(&mut self, r: &Receipt, realized: i64) {
        self.peak = self.peak.max(realized);
        *self.daily.entry(r.at / DAY).or_default() += r.realized_cents;
    }

    pub(super) fn today(&self, at: i64) -> i64 {
        self.daily.get(&(at / DAY)).copied().unwrap_or(0)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(super) struct Snapshot {
    pub(super) limits: Limits,
    as_of: i64,
    pub(super) today_cents: i64,
    pub(super) peak_cents: i64,
    pub(super) drawdown_cents: i64,
    pub(super) open_cost_cents: i64,
    updated_at: Option<i64>,
    pub(super) changes: usize,
    pub(super) blocked: &'static str,
}

impl Account {
    pub(super) fn open_cost(&self) -> i64 {
        self.positions.values().map(|p| p.cost_cents).sum()
    }

    pub(super) fn allow_entry(&self, at: i64, budget: i64) -> Result<()> {
        let l = self.risk.limits;
        if l.halted {
            return Err("New paper entries are paused.");
        }
        if l.daily_loss_cents > 0 && self.risk.today(at) <= -i64::from(l.daily_loss_cents) {
            return Err("Daily realized loss limit reached.");
        }
        if l.max_drawdown_cents > 0
            && self.risk.peak - self.realized >= i64::from(l.max_drawdown_cents)
        {
            return Err("Realized drawdown limit reached.");
        }
        if self.positions.len() >= usize::from(l.max_positions) {
            return Err("Account position limit reached.");
        }
        if budget > i64::from(l.max_entry_cents) {
            return Err("Budget exceeds the account entry limit.");
        }
        if self.open_cost() + budget > i64::from(l.max_cost_cents) {
            return Err("Budget exceeds the account open cost limit.");
        }
        Ok(())
    }

    pub(super) fn risk_snapshot(&self, at: i64) -> Snapshot {
        Snapshot {
            limits: self.risk.limits,
            as_of: at / DAY * DAY,
            today_cents: self.risk.today(at),
            peak_cents: self.risk.peak,
            drawdown_cents: self.risk.peak - self.realized,
            open_cost_cents: self.open_cost(),
            updated_at: self.risk.updated_at,
            changes: self.risk.changes,
            blocked: self.allow_entry(at, 1).err().unwrap_or(""),
        }
    }
}
