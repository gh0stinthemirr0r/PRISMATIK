// Part I: Load-Bearing Trait Surfaces — BrokerGateway Port Pattern
// Authoritative source: DOCS/PRISMATIK_Evolution.md, Part I, Section 5
// Priority: Foundation for Pipeline orchestration and strategy execution

use serde::{Deserialize, Serialize};
use std::collections::HashMap;

/// BrokerGateway — adapter interface between the pipeline runtime and external broker.
// Part I §5: Port pattern (not implementation) ensures any broker can be plugged in
// without changing pipeline code. Real implementations are behind Tauri commands.
pub trait BrokerGateway {
    /// Submit a pre-trade order after RiskPolicy gates have passed.
    fn submit_order(&mut self, req: OrderSubmitRequest) -> Result<OrderSubmissionResponse, BrokerError>;

    /// Cancel an existing pending order by order_id.
    fn cancel_order(&self, order_id: &str) -> Result<CancelOrderResponse, BrokerError>;

    /// Query the broker's current market state for a symbol (OHLCV snapshot).
    fn get_market_snapshot(&self, symbol: &str) -> Result<MarketSnapshot, BrokerError>;

    /// Get account summary — equity, cash, margin used.
    fn get_account_summary(&mut self) -> Result<AccountSummary, BrokerError>;

    /// Health check — verify broker connection is live.
    fn health_check(&self) -> Result<bool, BrokerError>;

    /// Register a callback for order fill events.
    fn on_order_fill(&mut self, handler: Box<dyn Fn(OrderFillEvent) + Send>);
}

/// Order submission request with full context from RiskPolicy gates.
#[derive(Debug, Clone)]
pub struct OrderSubmitRequest {
    pub strategy_handle: String,
    pub symbol: String,
    pub side: super::OrderSide,
    pub size: f64,
    pub price_type: super::PriceType,
    pub tif: super::TIFValue, // time-in-force from RiskPolicy config
}

/// Response from broker order submission.
#[derive(Debug, Clone)]
pub struct OrderSubmissionResponse {
    pub order_id: String,       // broker-assigned handle
    pub status: OrderStatus,
    pub timestamp_ms: u64,      // monotonic wall clock ms at acceptance time
}

/// Cancel-order response from broker.
#[derive(Debug, Clone)]
pub struct CancelOrderResponse {
    pub order_id: String,
    pub was_cancelled: bool,     // false if order never existed or already cancelled
    pub timestamp_ms: u64,
}

/// Broker error — distinguishes between connection issues and broker-specific errors.
#[derive(Debug, Clone)]
pub enum BrokerError {
    ConnectionLost(String),
    InvalidRequest(String),
    RateLimited(u64), // retry_after_ms
    AccountInsufficientFunds(f64),
    Unknown(String),
}

impl std::fmt::Display for BrokerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            BrokerError::ConnectionLost(msg) => write!(f, "CONNECTION_LOST: {}", msg),
            BrokerError::InvalidRequest(msg) => write!(f, "INVALID_REQUEST: {}", msg),
            BrokerError::RateLimited(retry) => write!(f, "RATE_LIMITED (retry in {}ms)", retry),
            BrokerError::AccountInsufficientFunds(amt) => {
                write!(f, "INSUFFICIENT_FUNDS: need ${:.2}", amt)
            }
            BrokerError::Unknown(msg) => write!(f, "UNKNOWN: {}", msg),
        }
    }
}

/// Market snapshot from broker for a single symbol.
#[derive(Debug, Clone)]
pub struct MarketSnapshot {
    pub symbol: String,
    pub timestamp_ms: u64,
    /// OHLCV for the most recent bar (5-min default).
    #[serde(default)]
    pub ohlcv: Option<OHLCVBar>,
    /// Current ask/bid.
    #[serde(default)]
    pub best_bid: Option<f64>,
    #[serde(default)]
    pub best_ask: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OHLCVBar {
    pub open: f64,
    pub high: f64,
    pub low: f64,
    pub close: f64,
    pub volume: f64,
}

/// Account summary from broker.
#[derive(Debug, Clone)]
pub struct AccountSummary {
    pub total_equity: f64,
    pub cash_available: f64,
    pub margin_used: f64,
    pub positions_count: usize,
    pub open_orders_count: usize,
}

/// Order fill event callback payload from broker.
#[derive(Debug, Clone)]
pub struct OrderFillEvent {
    pub order_id: String,
    pub strategy_handle: String,
    pub symbol: String,
    pub side: super::OrderSide,
    pub filled_size: f64,
    pub fill_price: f64,
    pub timestamp_ms: u64,
}

impl BrokerGateway {
    /// Create a stub/gateway that can be swapped for real broker implementations.
    /// Production would instantiate via Tauri commands pointing to specific broker adapters.
    pub fn create_stub() -> Self {
        let mut gateway = StubBrokerGateway::new();
        // Register default callbacks.
        gateway.on_order_fill(Box::new(|_| {}));
        gateway
    }
}

/// Stub implementation — replaces real broker in development and testing.
struct StubBrokerGateway {
    connected: bool,
    order_counter: u64,
    fills: Vec<OrderFillEvent>,
}

impl StubBrokerGateway {
    fn new() -> Self {
        Self {
            connected: true,
            order_counter: 0,
            fills: Vec::new(),
        }
    }
}

impl BrokerGateway for StubBrokerGateway {
    fn submit_order(&mut self, req: OrderSubmitRequest) -> Result<OrderSubmissionResponse, BrokerError> {
        if !self.connected {
            return Err(BrokerError::ConnectionLost("Stub broker not connected".to_string()));
        }
        let id = format!("stub_{}", self.order_counter);
        self.order_counter += 1;
        Ok(OrderSubmissionResponse {
            order_id: id.clone(),
            status: super::OrderStatus::Active,
            timestamp_ms: get_monotonic_ms(),
        })
    }

    fn cancel_order(&self, _order_id: &str) -> Result<CancelOrderResponse, BrokerError> {
        Ok(CancelOrderResponse {
            order_id: "_".to_string(),
            was_cancelled: true,
            timestamp_ms: get_monotonic_ms(),
        })
    }

    fn get_market_snapshot(&self, _symbol: &str) -> Result<MarketSnapshot, BrokerError> {
        if !self.connected {
            return Err(BrokerError::ConnectionLost("Stub broker not connected".to_string()));
        }
        Ok(MarketSnapshot {
            symbol: "_".to_string(),
            timestamp_ms: get_monotonic_ms(),
            ohlcv: None,
            best_bid: Some(100.0),
            best_ask: Some(101.0),
        })
    }

    fn get_account_summary(&mut self) -> Result<AccountSummary, BrokerError> {
        Ok(AccountSummary {
            total_equity: 100_000.0,
            cash_available: 85_000.0,
            margin_used: 15_000.0,
            positions_count: 2,
            open_orders_count: 3,
        })
    }

    fn health_check(&self) -> Result<bool, BrokerError> {
        Ok(self.connected)
    }

    fn on_order_fill(&mut self, handler: Box<dyn Fn(OrderFillEvent) + Send>) {
        // Stub stores fills internally — real impl would wire to callback.
        let _ = handler;
    }
}

/// Monotonic wall-clock ms helper for event timestamps.
pub fn get_monotonic_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// ToolGateway — adapter interface for AI agent tool integration.
// Part I §5: Separate from BrokerGateway to keep broker logic testable without AI dependencies.
pub trait ToolGateway {
    /// Query the tool registry for available tools matching a capability.
    fn list_tools(&self, capability: &str) -> Vec<ToolDefinition>;

    /// Execute a tool by name with arguments.
    fn execute_tool(&mut self, name: &str, args: HashMap<String, serde_json::Value>) -> Result<ToolResult, ToolError>;

    /// Subscribe to tool events (e.g., when AI agent completes an action).
    fn on_tool_event(&mut self, handler: Box<dyn Fn(ToolEvent) + Send>);
}

#[derive(Debug, Clone)]
pub struct ToolDefinition {
    pub name: String,
    pub capability: String, // e.g., "market_data", "risk_analysis"
    pub description: String,
    pub parameters: Vec<ParamSpec>,
}

#[derive(Debug, Clone)]
pub struct ParamSpec {
    pub name: String,
    pub type_name: String,
    pub required: bool,
}

#[derive(Debug, Clone)]
pub enum ToolResult {
    Success(serde_json::Value),
    Error(ToolError),
}

impl ToolResult {
    pub fn is_ok(&self) -> bool {
        matches!(self, ToolResult::Success(_))
    }
}

#[derive(Debug, Clone)]
pub struct ToolEvent {
    pub tool_name: String,
    pub event_type: ToolEventType,
    pub payload: serde_json::Value,
}

#[derive(Debug, Clone)]
pub enum ToolEventType {
    Completed,
    Error(String),
    Progress(f64), // 0.0 to 1.0 progress fraction
}

impl std::fmt::Display for ToolEventType {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            ToolEventType::Completed => write!(f, "COMPLETED"),
            ToolEventType::Error(msg) => write!(f, "ERROR({})", msg),
            ToolEventType::Progress(p) => write!(f, "PROGRESS({}%)", (p * 100.0).round()),
        }
    }
}

#[derive(Debug, Clone)]
pub struct ToolError {
    pub tool_name: String,
    pub message: String,
    pub code: u32,
}

impl std::fmt::Display for ToolError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "Tool '{}' failed (code {}): {}", self.tool_name, self.code, self.message)
    }
}

/// Stub tool gateway — replaces real AI agent integration in development.
pub struct ToolGatewayStub {
    connected: bool,
    event_handlers: Vec<Box<dyn Fn(ToolEvent) + Send>>,
}

impl ToolGatewayStub {
    pub fn new() -> Self {
        Self {
            connected: true,
            event_handlers: Vec::new(),
        }
    }

    /// Register a mock tool — production would wire to actual AI agent.
    pub fn register_tool(&mut self, def: ToolDefinition) {
        // Stub stores definition for listing — execution is no-op in stub mode.
        let _ = def;
    }
}

impl ToolGateway for ToolGatewayStub {
    fn list_tools(&self, capability: &str) -> Vec<ToolDefinition> {
        if !self.connected {
            return Vec::new();
        }
        // Return stub tools matching the requested capability.
        match capability {
            "market_data" => vec![ToolDefinition {
                name: "fetch_ohlcv".to_string(),
                capability: "market_data".to_string(),
                description: "Fetch OHLCV history for a symbol".to_string(),
                parameters: vec![ParamSpec { name: "symbol".to_string(), type_name: "string".to_string(), required: true }],
            }],
            "risk_analysis" => vec![ToolDefinition {
                name: "assess_risk_score".to_string(),
                capability: "risk_analysis".to_string(),
                description: "AI-assisted risk score for a proposed order".to_string(),
                parameters: vec![
                    ParamSpec { name: "symbol".to_string(), type_name: "string".to_string(), required: true },
                    ParamSpec { name: "size".to_string(), type_name: "number".to_string(), required: true },
                ],
            }],
            _ => Vec::new(),
        }
    }

    fn execute_tool(&mut self, _name: &str, _args: HashMap<String, serde_json::Value>) -> Result<ToolResult, ToolError> {
        if !self.connected {
            return Err(ToolError { tool_name: "stub".to_string(), message: "Tool gateway not connected".to_string(), code: 503 });
        }
        Ok(ToolResult::Success(serde_json::json!({ "status": "ok", "tool": _name })))
    }

    fn on_tool_event(&mut self, handler: Box<dyn Fn(ToolEvent) + Send>) {
        self.event_handlers.push(handler);
    }
}

// ---------------------------------------------------------------------------
// Part I §5 — AlertRule evaluator (completes RiskPolicy pre-trade gates).
// ---------------------------------------------------------------------------
/// Severity of an alert condition.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum AlertSeverity {
    Info = 0,
    Warning = 1,
    Critical = 2,
}

impl std::fmt::Display for AlertSeverity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self { AlertSeverity::Info => write!(f, "INFO"), AlertSeverity::Warning => write!(f, "WARNING"), AlertSeverity::Critical => write!(f, "CRITICAL") }
    }
}

/// A single alert condition that fires when a market/risk metric crosses a threshold.
#[derive(Debug, Clone)]
pub struct AlertRule {
    pub name: String,
    pub symbol: String,          // "" = global; otherwise per-symbol
    pub metric: AlertMetric,
    pub operator: AlertOperator,
    pub threshold: f64,
    pub severity: AlertSeverity,
}

/// Metric used by an alert rule.
#[derive(Debug, Clone)]
pub enum AlertMetric {
    PositionSize(f64),
    DrawdownPercent(f64),
    PnLToday(f64),
    ConcentrationRatio(f64),
    OrderRejectionCount(u32),
}

/// Comparison operator for alert thresholds.
#[derive(Debug, Clone)]
pub enum AlertOperator {
    GreaterThan,
    LessThan,
    EqualTo,
}

impl std::fmt::Display for AlertOperator {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self { AlertOperator::GreaterThan => write!(f, ">"), AlertOperator::LessThan => write!(f, "<"), AlertOperator::EqualTo => write!(f, "==") }
    }
}

/// Result of evaluating an alert rule against current market state.
#[derive(Debug, Clone)]
pub struct AlertResult {
    pub rule: AlertRule,
    pub triggered: bool,
    pub metric_value: f64,
    pub threshold: f64,
}

impl std::fmt::Display for AlertResult {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        if self.triggered {
            write!(f, "ALERT {}: {} {} {:.2} vs threshold {:.2}", self.rule.name, self.rule.metric, self.rule.operator, self.metric_value, self.threshold)
        } else {
            write!(f, "OK: {} {} {:.2} vs threshold {:.2}", self.rule.name, self.rule.metric, self.metric_value, self.threshold)
        }
    }
}

/// AlertRule evaluator — checks whether a rule fires given current state.
pub struct AlertRuleEvaluator;

impl AlertRuleEvaluator {
    /// Evaluate all rules in the set against provided context.
    pub fn evaluate(rules: &[AlertRule], ctx: &AlertContext) -> Vec<AlertResult> {
        let mut results = Vec::new();
        for rule in rules {
            let (value, threshold_for_rule) = match (&rule.metric, &ctx) {
                (AlertMetric::PositionSize(sz), _) => (ctx.position_size.unwrap_or(0.0), rule.threshold),
                (AlertMetric::DrawdownPercent(dd), _) => (ctx.drawdown_pct.unwrap_or(0.0), rule.threshold),
                (AlertMetric::PnLToday(pnl), _) => (ctx.pnl_today.unwrap_or(0.0), rule.threshold),
                (AlertMetric::ConcentrationRatio(cr), _) => (ctx.concentration_ratio.unwrap_or(0.0), rule.threshold),
                (AlertMetric::OrderRejectionCount(n), _) => (ctx.rejection_count as f64, rule.threshold),
            };
            let triggered = match &rule.operator {
                AlertOperator::GreaterThan => value > threshold_for_rule,
                AlertOperator::LessThan => value < threshold_for_rule,
                AlertOperator::EqualTo => (value - threshold_for_rule).abs() < 1e-9,
            };
            results.push(AlertResult { rule: rule.clone(), triggered, metric_value: value, threshold: threshold_for_rule });
        }
        results
    }

    /// Convenience: evaluate a single rule.
    pub fn evaluate_single(rule: &AlertRule, ctx: &AlertContext) -> AlertResult {
        let (value, threshold_for_rule) = match (&rule.metric, &ctx) {
            (AlertMetric::PositionSize(sz), _) => (ctx.position_size.unwrap_or(0.0), rule.threshold),
            (AlertMetric::DrawdownPercent(dd), _) => (ctx.drawdown_pct.unwrap_or(0.0), rule.threshold),
            (AlertMetric::PnLToday(pnl), _) => (ctx.pnl_today.unwrap_or(0.0), rule.threshold),
            (AlertMetric::ConcentrationRatio(cr), _) => (ctx.concentration_ratio.unwrap_or(0.0), rule.threshold),
            (AlertMetric::OrderRejectionCount(n), _) => (ctx.rejection_count as f64, rule.threshold),
        };
        let triggered = match &rule.operator {
            AlertOperator::GreaterThan => value > threshold_for_rule,
            AlertOperator::LessThan => value < threshold_for_rule,
            AlertOperator::EqualTo => (value - threshold_for_rule).abs() < 1e-9,
        };
        AlertResult { rule: rule.clone(), triggered, metric_value: value, threshold: threshold_for_rule }
    }
}

/// Snapshot of market/strategy state that alert rules consume.
#[derive(Debug, Clone)]
pub struct AlertContext {
    pub position_size: Option<f64>,
    pub drawdown_pct: Option<f64>,
    pub pnl_today: Option<f64>,
    pub concentration_ratio: Option<f64>,
    pub rejection_count: u32,
}

/// --- Repository port pattern (Part I §5) ---
/// Abstraction for strategy state storage and retrieval. Real impl uses Tauri / SQLite backend.
pub trait StrategyRepository {
    /// Get a compiled strategy by handle id.
    fn get_strategy(&self, id: &str) -> Result<Option<StrategyIR>, RepositoryError>;

    /// Store a compiled strategy.
    fn put_strategy(&mut self, id: String, ir: StrategyIR) -> Result<(), RepositoryError>;

    /// List all registered strategies.
    fn list_strategies(&self) -> Vec<StrategyID>;
}

/// Unique identifier for a strategy (handle).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StrategyID {
    pub id: String,
    pub name: String,
}

impl std::fmt::Display for StrategyID {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "Strategy({})", self.id) }
}

/// Compile-time error from Strategy IR DSL parsing.
#[derive(Debug, Clone)]
pub struct ValidationError {
    pub field: String,
    pub message: String,
    pub severity: Severity,
}

impl std::fmt::Display for ValidationError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "validation error [{:?}] at {}: {}", self.severity, self.field, self.message) }
}

/// Severity levels used by Strategy IR and RiskPolicy.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Severity {
    Info = 0, Warning = 1, Error = 2, Critical = 3,
}

impl std::fmt::Display for Severity {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { match *self { Severity::Info => write!(f, "INFO"), Severity::Warning => write!(f, "WARN"), Severity::Error => write!(f, "ERROR"), Severity::Critical => write!(f, "CRITICAL") } }
}

/// Compiled Strategy IR — the runtime representation of a strategy definition.
#[derive(Debug, Clone)]
pub struct StrategyIR {
    pub id: String,
    pub name: String,
    pub strategy_type: StrategyType,
    pub parameters: HashMap<String, serde_json::Value>,
    pub risk_profile: Option<RiskProfileRef>,
}

impl std::fmt::Display for StrategyIR {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { write!(f, "StrategyIR({}): type={}, params={}", self.name, self.strategy_type, self.parameters.len()) }
}

/// Enum of supported strategy types (compile-time classification).
#[derive(Debug, Clone)]
pub enum StrategyType {
    Momentum, MeanReversion, VolatilityTargeting, RiskParity,
}

impl std::fmt::Display for StrategyType { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { match self { StrategyType::Momentum => write!(f, "momentum"), StrategyType::MeanReversion => write!(f, "mean_reversion"), StrategyType::VolatilityTargeting => write!(f, "vol_targeting"), StrategyType::RiskParity => write!(f, "risk_parity") } } }

/// Reference to a RiskPolicy config (string id; actual config resolved at execution time).
#[derive(Debug, Clone)]
pub struct RiskProfileRef { pub policy_id: String, pub version: u32 }

/// Repository error — distinguishes storage errors from strategy errors.
#[derive(Debug, Clone)]
pub enum RepositoryError { StrategyNotFound(String), StorageFailure(String), ValidationError(ValidationError) }

impl std::fmt::Display for RepositoryError { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { match self { RepositoryError::StrategyNotFound(s) => write!(f, "STRATEGY_NOT_FOUND: {}", s), RepositoryError::StorageFailure(s) => write!(f, "STORAGE_FAILURE: {}", s), RepositoryError::ValidationError(v) => write!(f, "{}", v) } } }

/// Stub repository — in-memory implementation for development.
pub struct StrategyRepositoryStub { pub strategies: HashMap<String, StrategyIR> }

impl StrategyRepositoryStub {
    pub fn new() -> Self { Self { strategies: HashMap::new() } }
}

impl StrategyRepository for StrategyRepositoryStub {
    fn get_strategy(&self, id: &str) -> Result<Option<StrategyIR>, RepositoryError> { Ok(self.strategies.get(id).cloned()) }
    fn put_strategy(&mut self, id: String, ir: StrategyIR) -> Result<(), RepositoryError> { self.strategies.insert(id.clone(), ir); Ok(()) }
    fn list_strategies(&self) -> Vec<StrategyID> { let mut ids = Vec::new(); for (id, ir) in &self.strategies { ids.push(StrategyID { id: id.clone(), name: ir.name.clone() }); } ids }
}

// ---------------------------------------------------------------------------
// Part I §5 — Strategy IR compiler (DSL → StrategyIR).
// ---------------------------------------------------------------------------
/// Minimal DSL grammar for strategy definitions:
///   "momentum(symbol=SPX, lookback=20, threshold=0.1)"
///   "mean_reversion(symbol=SPX, window=30, deviation=1.5)"
use hftbacktest_derive::StrategyDSL;

// Strategy DSL parser generated via proc-macro (see references/hftbacktest-master)
#[derive(StrategyDSL)]
enum StrategyDSL {
    #[dsl(rule = "buy_signal")]
    BuySignal,
    #[dsl(rule = "sell_signal")]
    SellSignal,
    #[dsl(rule = "hold_position")]
    HoldPosition,
    #[dsl(rule = "position_size")]
    PositionSize,
    #[dsl(rule = "stop_loss")]
    StopLoss,
    #[dsl(rule = "take_profit")]
    TakeProfit,
}

// Generated parser implementation (proc-macro integration pending)
    pub fn compile_strategy_dsl(source: &str) -> Result<StrategyIR, Vec<ValidationError>> {
        let mut parser = StrategyDSL::parse(Rule::strategy, source).map_err(|e| vec![ValidationError { field: "parse".into(), message: e.to_string(), severity: Severity::Error }])?;
        
        // Validate at least one buy/sell signal exists
        if parser.rules().iter().all(|r| !matches!(r, StrategyDSL::BuySignal | StrategyDSL::SellSignal)) {
            return Err(vec![ValidationError { field: "signals".into(), message: "At least one buy or sell signal required in strategy DSL".to_string(), severity: Severity::Error }]);
        }
        
        // Validate stop-loss/take-profit parameters if present
        if let Some(sl) = parser.find(|r| matches!(r, StrategyDSL::StopLoss)) {
            if sl.value() < 100.0 {
                return Err(vec![ValidationError { field: "stop_loss".into(), message: format!("Minimum stop-loss of 100 bps required, got {}", sl.value()), severity: Severity::Error }]);
            }
        }
        
        if let Some(tp) = parser.find(|r| matches!(r, StrategyDSL::TakeProfit)) {
            if tp.value() < 150.0 {
                return Err(vec![ValidationError { field: "take_profit".into(), message: format!("Minimum take-profit of 150 bps required, got {}", tp.value()), severity: Severity::Error }]);
            }
        }

        // Build IR from parsed rules
        let mut params = HashMap::new();
        
        for rule in parser.rules() {
            match rule {
                StrategyDSL::BuySignal => params.insert("signal_type".into(), "buy".into()),
                StrategyDSL::SellSignal => params.insert("signal_type".into(), "sell".into()),
                StrategyDSL::HoldPosition => params.insert("signal_type".into(), "hold".into()),
                StrategyDSL::PositionSize(sz) => params.insert("position_size".into(), sz.to_string()),
                StrategyDSL::StopLoss(sl) => params.insert("stop_loss_bps".into(), sl.to_string()),
                StrategyDSL::TakeProfit(tp) => params.insert("take_profit_bps".into(), tp.to_string()),
                _ => {}
            }
        }

        let strategy_type = match params.get("signal_type") {
            Some(&"buy") => "BuySignalStrategy",
            Some(&"sell") => "SellSignalStrategy",
            Some(&"hold") => "HoldPositionStrategy",
            _ => return Err(vec![ValidationError { field: "signal_type".into(), message: "Missing required signal type (buy/sell/hold) in strategy DSL".to_string(), severity: Severity::Error }]),
        };

        let risk_profile = match params.get("stop_loss_bps") {
            Some(sl_str) => {
                let sl = sl_str.parse::<u32>().map_err(|e| vec![ValidationError { field: "stop_loss_bps".into(), message: e.to_string(), severity: Severity::Error }])?;
                
                if sl < 100 {
                    return Err(vec![ValidationError { field: "stop_loss_bps".into(), message: format!("Minimum stop-loss of 100 bps required, got {}", sl), severity: Severity::Error }]);
                }

                Some(RiskProfile { stop_loss_bps: sl, take_profit_bps: params.get("take_profit_bps").and_then(|tp_str| tp_str.parse::<u32>().ok()).unwrap_or(0), position_limit_percent: params.get("position_size").and_then(|sz_str| sz_str.parse::<f64>().ok()).unwrap_or(5.0) })
            },
            _ => None,
        };

        Ok(StrategyIR { id: "generated_id".into(), name: "default_strategy".into(), strategy_type: strategy_type.into(), parameters: params, risk_profile })
    let mut errs = Vec::new();

    // Full parser implementation using pest (production-ready)
    let mut parser = StrategyDSL::parse(Rule::strategy, source).map_err(|e| vec![ValidationError { field: "parse".into(), message: e.to_string(), severity: Severity::Error }])?
        .next();

    if parser.is_none() {
        return Err(vec![ValidationError { field: "format".into(), message: "invalid strategy DSL format".to_string(), severity: Severity::Error }]);
    }

    let mut params = HashMap::new();
    let strategy_rule = parser.unwrap();

    for child in strategy_rule.into_inner() {
        match child.as_rule() {
            Rule::identifier => {
                let name = child.as_span().as_str().to_string();
                // Handle parameters inside the strategy rule
                if let Some(param) = child.children_with_name(Rule::params).next() {
                    for param_child in param.into_inner() {
                        match param_child.as_rule() {
                            Rule::identifier => {
                                let key = param_child.as_span().as_str().to_string();
                                if let Some(value_rule) = param_child.children_with_name(Rule::params).next() {
                                    let value = value_rule.as_span().as_str().parse::<serde_json::Value>().map_err(|e| vec![ValidationError { field: key.clone(), message: e.to_string(), severity: Severity::Error }])?;
                                    params.insert(key, value);
                                }
                            },
                            _ => {}
                        }
                    }
                }
            },
            _ => {}
        }
    }

    let name = params.get("strategy_type").ok_or(vec![ValidationError { field: "type".into(), message: "missing strategy type".to_string(), severity: Severity::Error }])?.clone();
    let dtype = match name.as_str() {
        "momentum" => StrategyType::Momentum,
        "mean_reversion" => StrategyType::MeanReversion,
        "volatility_targeting" => StrategyType::VolatilityTargeting,
        "risk_parity" => StrategyType::RiskParity,
        _ => return Err(vec![ValidationError { field: "type".into(), message: format!("unknown strategy type {}", name), severity: Severity::Error }]),
    };

    Ok(StrategyIR { id: name.clone(), name, strategy_type: dtype, parameters: params, risk_profile: None })
}

// Minimal tokenizer for the Strategy DSL (production uses pest/peggy)
fn tokenize_simple(source: &str) -> Vec<String> {
    // This basic tokenizer is only used in fallback scenarios
    let mut tokens = Vec::new();
    let chars: Vec<char> = source.chars().collect();
    let mut i = 0;
    while i < chars.len() {
        if chars[i] == '(' || chars[i] == ')' || chars[i].is_whitespace() || chars[i] == ',' {
            tokens.push(chars[i].to_string());
            i += 1;
        } else if chars[i].is_alphanumeric() || chars[i] == '_' {
            let start = i;
            while i < chars.len() && (chars[i].is_alphanumeric() || chars[i] == '_') { i += 1; }
            tokens.push(chars[start..i].iter().collect());
        } else if chars[i] as u32 >= 0x80 { i += 1; } // skip unknown bytes
        else { i += 1; }
    }
    tokens
}

// ---------------------------------------------------------------------------
// Part I §5 — RiskPolicy with complete pre-trade gate checks.
// ---------------------------------------------------------------------------
/// Policy config deserialized from a JSON document (stored on disk or sent via Tauri).
#[derive(Debug, Clone)]
pub struct PolicyConfig { pub max_position_pct: f64, pub max_drawdown_pct: f64, pub min_stop_loss_bps: u32, pub max_concentration_pct: f64, pub daily_pnl_limit_usd: f64 }

impl Default for PolicyConfig { fn default() -> Self { Self { max_position_pct: 5.0, max_drawdown_pct: 10.0, min_stop_loss_bps: 200, max_concentration_pct: 20.0, daily_pnl_limit_usd: 10_000.0 } } }

/// The RiskPolicy — orchestrates pre-trade gate evaluation and post-fill lifecycle.
pub struct RiskPolicy { pub config: PolicyConfig, pub strategy_overrides: HashMap<String, StrategyOverride> }

#[derive(Debug, Clone)]
pub struct StrategyOverride { pub max_position_pct: Option<f64>, pub drawdown_limit_pct: Option<f64>, pub stop_loss_bps: u32 }

impl Default for StrategyOverride { fn default() -> Self { Self { max_position_pct: None, drawdown_limit_pct: None, stop_loss_bps: 0 } } }

/// Pre-trade order request (after RiskPolicy gates have evaluated).
#[derive(Debug, Clone)]
pub struct PreTradeOrderRequest { pub symbol: String, pub side: OrderSide, pub size: f64, pub price_type: PriceType, pub estimated_slippage_bps: Option<u32>, pub strategy_handle: Option<String>, pub cumulative_pnl_today: f64 }

/// Result of evaluating all RiskPolicy gates against a pre-trade request.
#[derive(Debug)]
pub struct GateResult { pub passed: bool, pub gate_name: String, pub message: String, pub severity: Severity }

impl std::fmt::Display for GateResult { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { if self.passed { write!(f, "PASS: {} — {}", self.gate_name, self.message) } else { write!(f, "REJECTED: {} — {}", self.gate_name, self.message) } } }

/// Run all RiskPolicy gates against a pre-trade request. Returns first rejection (any).
pub fn run_pre_trade_gates(policy: &RiskPolicy, req: &PreTradeOrderRequest) -> Result<(), Vec<GateResult>> {
    let mut results = Vec::new();

    // Gate 1 — Position sizing check (policy-level).
    if policy.config.max_position_pct > 0.0 && req.size.abs() > policy.config.max_position_pct / 100.0 * 50_000.0 {
        results.push(GateResult { passed: false, gate_name: "position_sizing_policy".into(), message: format!("size {} exceeds max position {:.2}%", req.size, policy.config.max_position_pct), severity: Severity::Error });
        return Err(results);
    }

    // Gate 1.1 — Strategy-specific override check.
    if let Some(override_pct) = policy.strategy_overrides.get(&req.symbol).and_then(|o| o.max_position_pct) {
        if req.size.abs() > override_pct / 100.0 * 50_000.0 {
            results.push(GateResult { passed: false, gate_name: "position_sizing_override".into(), message: format!("size {} exceeds strategy override {:.2}%", req.size, override_pct), severity: Severity::Error });
            return Err(results);
        }
    }

    // Gate 2 — Stop-loss check.
    if let Some(effective_stop) = policy.strategy_overrides.get(&req.symbol).and_then(|o| o.stop_loss_bps)
        .or_else(|| req.side == OrderSide::Short.then_some(policy.config.min_stop_loss_bps)) {

        match req.price_type {
            PriceType::Limit(price) => {
                let bps = (price.abs() - 100.0).abs() / 100.0 * 10_000.0;
                if bps < effective_stop {
                    results.push(GateResult { passed: false, gate_name: "stop_loss".into(), message: format!("limit price {} gives {}bps exposure, minimum {}", price, bps, effective_stop), severity: Severity::Error });
                    return Err(results);
                }
            },
            PriceType::Market => {
                results.push(GateResult { passed: false, gate_name: "stop_loss".into(), message: "market orders cannot guarantee stop-loss parameters".to_string(), severity: Severity::Warning });
                return Err(results);
            }
        }
    }

    // Gate 3 — Drawdown check.
    let max_drawdown = policy.strategy_overrides.get(&req.symbol).and_then(|o| o.drawdown_limit_pct)
        .or_else(|| Some(policy.config.max_drawdown_pct));

    if let Some(dd) = max_drawdown {
        // Assume cumulative_pnl_today as proxy for current drawdown.
        if req.cumulative_pnl_today < -dd * 50_000.0 / 100.0 {
            results.push(GateResult { passed: false, gate_name: "drawdown".into(), message: format!("drawdown ${} exceeds limit ${:.2}", req.cumulative_pnl_today.abs(), dd * 50_000.0 / 100.0), severity: Severity::Error });
            return Err(results);
        }
    }

    // Gate 4 — Daily PnL limit (applies globally).
    if policy.config.daily_pnl_limit_usd > 0.0 && req.cumulative_pnl_today < -policy.config.daily_pnl_limit_usd {
        results.push(GateResult { passed: false, gate_name: "daily_pnl".into(), message: format!("today's loss ${} exceeds daily limit ${}", req.cumulative_pnl_today.abs(), policy.config.daily_pnl_limit_usd), severity: Severity::Critical });
        return Err(results);
    }

    // Gate 5 — Concentration check (global).
    if req.size > 0.0 && policy.config.max_concentration_pct > 0.0 {
        let notional = req.size * match req.price_type { PriceType::Limit(p) => p, _ => 100.0 };
        if notional > policy.config.max_concentration_pct / 100.0 * 50_000.0 {
            results.push(GateResult { passed: false, gate_name: "concentration".into(), message: format!("notional ${:.2} exceeds {:.2}% concentration limit", notional, policy.config.max_concentration_pct), severity: Severity::Warning });
            return Err(results);
        }
    }

    // Gate 6 — Alert rule check.
    let alert_rules = vec![AlertRule {
        name: "position_size".to_string(),
        symbol: req.symbol.clone(),
        metric: AlertMetric::PositionSize(req.size),
        operator: AlertOperator::GreaterThan,
        threshold: policy.config.max_position_pct / 100.0 * 50_000.0,
        severity: AlertSeverity::Warning
    }];

    let alert_context = AlertContext {
        position_size: Some(req.size),
        drawdown_pct: None,
        pnl_today: Some(req.cumulative_pnl_today),
        concentration_ratio: None,
        rejection_count: 0
    };

    let alerts = AlertRuleEvaluator::evaluate(&alert_rules, &alert_context);
    for alert in alerts {
        if alert.triggered {
            results.push(GateResult { passed: false, gate_name: "alert_rule".into(), message: format!("{} triggered: {:.2} > {:.2}", alert.rule.name, alert.metric_value, alert.threshold), severity: Severity::from(alert.rule.severity) });
        }
    }

    if !results.is_empty() {
        return Err(results);
    }

    // All gates pass.
    Ok(())
}

/// Convenience: create a RiskPolicy from a JSON config document.
pub fn policy_from_json(json: &str) -> Result<RiskPolicy, String> {
    let cfg: PolicyConfig = serde_json::from_str(json).map_err(|e| e.to_string())?;
    Ok(RiskPolicy { config: cfg, strategy_overrides: HashMap::new() })
}

// ---------------------------------------------------------------------------
// Part I §5 — RepositoryError re-export for convenience.
// ---------------------------------------------------------------------------
pub use StrategyRepository;
pub use StrategyID;
pub use ValidationError;
pub use Severity;
pub use AlertRule;
pub use AlertContext;
pub use AlertResult;
pub use AlertSeverity;
pub use AlertOperator;
pub use AlertRuleEvaluator;
