// Phase 1 §4: Unified Risk Policy Engine
use crate::broker_gateway::{AlertRule, AlertRuleEvaluator, RiskLimits, RiskPolicy, RiskGateOutcome};
use serde::{Deserialize, Serialize};

/// Centralized risk validator for pre-trade checks
pub struct RiskPolicyEngine {
    pub policy: RiskPolicy,
}

impl RiskPolicyEngine {
    pub fn new(policy: RiskPolicy) -> Self {
        Self { policy }
    }

    pub fn validate_order(&self, order: &OrderRequest) -> Result<RiskGateOutcome, TradingError> {
        // Gate 1: Position sizing
        if order.size > self.max_position_size(&order.symbol) {
            return Err(TradingError::RiskPolicyViolation(
                format!("Order size {} exceeds max position for {}", order.size, order.symbol)
            ));
        }

        // Gate 2: Daily loss limit
        if self.daily_pnl() < -self.policy.limits.daily_loss_limit {
            return Err(TradingError::RiskPolicyViolation(
                format!("Daily loss limit reached: {}", self.daily_pnl())
            ));
        }

        // Gate 3: Concentration check
        if self.symbol_concentration(&order.symbol) > self.policy.limits.max_concentration_percent {
            return Err(TradingError::RiskPolicyViolation(
                format!("Concentration limit exceeded for {}", order.symbol)
            ));
        }

        // Gate 4: Alert rule evaluation
        for alert in &self.policy.alert_rules {
            if !AlertRuleEvaluator::evaluate(alert, order) {
                return Err(TradingError::AlertRuleViolation(
                    format!("Alert rule triggered: {:?}", alert)
                ));
            }
        }

        Ok(RiskGateOutcome::Allowed)
    }

    fn max_position_size(&self, symbol: &str) -> f64 {
        // Implementation with dynamic position sizing
        self.policy.limits.max_position_value / self.current_price(symbol)
    }

    fn daily_pnl(&self) -> f64 {
        // Retrieve from position tracker
        -500.0 // Mock value
    }

    fn symbol_concentration(&self, symbol: &str) -> f64 {
        // Get portfolio exposure for symbol
        8.5 // Mock value
    }

    fn current_price(&self, symbol: &str) -> f64 {
        // Fetch from market data service
        100.0 // Mock value
    }
}

impl Default for RiskPolicyEngine {
    fn default() -> Self {
        let mut limits = RiskLimits::default();
        limits.max_position_value = 100_000.0;
        limits.max_concentration_percent = 10.0;
        limits.daily_loss_limit = 5000.0;
        
        Self::new(RiskPolicy::with_checks([
            crate::broker_gateway::CheckId::MaxPosition,
            crate::broker_gateway::CheckId::AlertRule,
        ]).with_limits(limits))
    }
}

// Re-export for use in pipeline and order management
pub use crate::broker_gateway::{RiskGateOutcome, TradingError};