//! Local cassette budget meter. Live feeds have independent worker governors.

use std::sync::{Arc, Mutex};

use prismatik_determinism::{Clock, SystemClock};
use prismatik_market_data::{
    AdmissionDecision, BudgetGovernor, GcraBudgetGovernor, GovernorQuota, PriorityClass,
};
use serde::Serialize;
use tauri::State;
use time::{Duration, OffsetDateTime};

// One cell makes the demo meter exact without querying BudgetGovernor::state,
// which currently spends a permit. This is not a provider quota.
const QUOTA: GovernorQuota = GovernorQuota {
    burst: 1,
    per_period_cells: 1,
    per_period_secs: 1,
};

pub struct MarketRuntime {
    governor: GcraBudgetGovernor,
    clock: Arc<dyn Clock>,
    next: Mutex<Option<OffsetDateTime>>,
}

impl MarketRuntime {
    pub fn new() -> Self {
        let clock = Arc::new(SystemClock::new());
        Self {
            governor: GcraBudgetGovernor::new(QUOTA, QUOTA, clock.clone()),
            clock,
            next: Mutex::new(None),
        }
    }

    fn snapshot(&self) -> Result<UiBudgetState, String> {
        let next = self.next.lock().map_err(|_| "Budget state unavailable")?;
        let now = self.clock.now();
        let pending = next.filter(|at| *at > now);
        Ok(UiBudgetState {
            provider: "coingecko-cassette".into(),
            remaining_ratio: if pending.is_some() { 0.0 } else { 1.0 },
            next_permit_at: pending.map(fmt_rfc3339),
            period_resets_at: fmt_rfc3339(pending.unwrap_or(now)),
            ready: pending.is_none(),
        })
    }

    fn spend(&self) -> Result<UiAdmitResult, String> {
        let mut next = self.next.lock().map_err(|_| "Budget state unavailable")?;
        let (kind, at, message) = match self.governor.admit(PriorityClass::Interactive) {
            AdmissionDecision::Admit { .. } => (
                "admit",
                self.clock.now() + Duration::seconds(QUOTA.per_period_secs as i64),
                "Cassette meter permit granted".into(),
            ),
            AdmissionDecision::Defer { retry_at, position } => {
                ("defer", retry_at, format!("deferred · queue {position}"))
            },
            AdmissionDecision::BudgetExhausted { resets_at, .. } => {
                ("exhausted", resets_at, "Cassette meter exhausted".into())
            },
            AdmissionDecision::NotEntitled { .. } => {
                return Err("Cassette meter unavailable".into())
            },
        };
        *next = Some(at);
        Ok(UiAdmitResult {
            kind: kind.into(),
            remaining_ratio: 0.0,
            next_permit_at: Some(fmt_rfc3339(at)),
            message,
        })
    }
}

/// UI budget snapshot.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiBudgetState {
    pub provider: String,
    pub remaining_ratio: f64,
    pub next_permit_at: Option<String>,
    pub period_resets_at: String,
    pub ready: bool,
}

/// Result of spending a rate-budget permit.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UiAdmitResult {
    pub kind: String,
    pub remaining_ratio: f64,
    pub next_permit_at: Option<String>,
    pub message: String,
}

fn fmt_rfc3339(t: OffsetDateTime) -> String {
    t.format(&time::format_description::well_known::Rfc3339)
        .unwrap_or_else(|_| t.to_string())
}

/// Reading the meter never admits a provider request.
#[tauri::command]
pub fn get_rate_budget_state(state: State<'_, MarketRuntime>) -> Result<UiBudgetState, String> {
    state.snapshot()
}

#[tauri::command]
pub fn spend_rate_budget(state: State<'_, MarketRuntime>) -> Result<UiAdmitResult, String> {
    state.spend()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn polling_cassette_meter_never_spends_permits() {
        let state = MarketRuntime::new();
        for _ in 0..4 {
            assert!(state.snapshot().unwrap().ready);
        }
        let result = state.spend().unwrap();
        assert_eq!(result.kind, "admit");
        assert!(result.next_permit_at.is_some());
    }
}
