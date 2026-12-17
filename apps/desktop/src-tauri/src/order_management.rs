// Real-time market data structure
#[derive(Debug, Clone)]
pub struct RealTimeData {
    pub current_price: f64,
    pub timestamp: u64,
}

// Unified order management system with pre-trade validation
pub struct OrderManager {
    pub risk_engine: crate::risk_policy_engine::RiskPolicyEngine,
    pub broker_client: Box<dyn BrokerClient>,
    pub position_tracker: PositionTracker,
}

impl OrderManager {
    pub fn new(risk_engine: crate::risk_policy_engine::RiskPolicyEngine, broker_client: Box<dyn BrokerClient>) -> Self {
        Self {
            risk_engine,
            broker_client,
            position_tracker: PositionTracker::default(),
        }
    }

    pub fn submit_order(&mut self, order: OrderRequest) -> Result<OrderStatus, TradingError> {
        // Pre-trade validation through centralized risk engine
        let outcome = self.risk_engine.validate_order(&order)?;
        
        match outcome {
            crate::risk_policy_engine::RiskGateOutcome::Allowed => {
                // Execute order through broker client
                let status = self.broker_client.submit_order(order.clone())?;
                
                // Update position tracking
                self.position_tracker.update_position(order.symbol, order.size);
                
                Ok(status)
            },
            crate::risk_policy_engine::RiskGateOutcome::Denied { check } => {
                Err(TradingError::RiskPolicyViolation(format!(
                    "Risk gate denied: {:?}",
                    check
                )))
            }
        }
    }
}

impl Default for OrderManager {
    fn default() -> Self {
        Self::new(
            crate::risk_policy_engine::RiskPolicyEngine::default(),
            Box::new(MockBrokerClient {})
        )
    }
}

// Supporting structures
#[derive(Debug, Clone)]
pub struct OrderRequest {
    pub symbol: String,
    pub size: f64,
    pub side: OrderSide,
    pub price: Option<f64>,
}

#[derive(Debug, Clone)]
pub enum OrderStatus {
    Pending,
    Filled(f64),
    Rejected(String),
}

#[derive(Debug, Clone)]
pub enum OrderSide {
    Buy,
    Sell,
}

#[derive(Debug, Clone, Default)]
pub struct RiskProfile {
    pub position_limit_percent: Option<f64>,
    pub stop_loss_bps: Option<u32>,
    pub max_drawdown_percent: Option<f64>,
    pub daily_loss_limit: Option<f64>,
    pub concentration_limit_percent: Option<f64>,
}

#[derive(Debug, Clone, Default)]
pub struct StrategyIR {
    pub id: String,
    pub name: String,
    pub strategy_type: String,
    pub parameters: std::collections::HashMap<String, String>,
    pub risk_profile: Option<RiskProfile>,
}

#[derive(Debug, Clone, Default)]
pub struct PositionTracker {
    positions: std::collections::HashMap<String, f64>,
}

impl PositionTracker {
    pub fn update_position(&mut self, symbol: &str, size: f64) {
        let entry = self.positions.entry(symbol.to_string()).or_insert(0.0);
        *entry += size;
    }

    pub fn get_position(&self, symbol: &str) -> f64 {
        self.positions.get(symbol).copied().unwrap_or(0.0)
    }
}

// Mock broker client for testing
#[derive(Debug, Clone)]
pub struct MockBrokerClient;

impl BrokerClient for MockBrokerClient {
    fn submit_order(&self, _order: OrderRequest) -> Result<OrderStatus, TradingError> {
        Ok(OrderStatus::Filled(100.0))
    }
}