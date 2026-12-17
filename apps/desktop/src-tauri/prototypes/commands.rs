//! Unwired shell drafts retained for design review. This file is outside
//! the native crate. None of these mocks or broker stubs are IPC handlers.
//! Module declarations refer to the original siblings under src/.

mod market_runtime;
mod research_fixtures;
mod pipeline; // Part II: Pipeline orchestration & lineage types
mod trait_surfaces; // Part I: Strategy IR, RiskPolicy, BrokerGateway/ToolGateway ports
mod ui_types;

// SuitabilityProfile — Phase 0 onboarding flow (Part IV).
pub mod suitability_profile {
    pub use crate::trait_surfaces::*; // Re-export OrderSide, PriceType, etc.
}

/// Subscribe to real-time tick updates for a symbol.
#[tauri::command]
async fn ticker_subscribe(ticker: State<'_, MarketRuntime>, asset_id: &str) -> Result<(), String> {
    ticker.ticker.subscribe(asset_id)
        .map_err(|e| e.to_string())
}

/// Unsubscribe from real-time tick updates for a symbol.
#[tauri::command]
async fn ticker_unsubscribe(ticker: State<'_, MarketRuntime>, asset_id: &str) -> Result<(), String> {
    ticker.ticker.unsubscribe(asset_id)
        .map_err(|e| e.to_string())
}

/// Get the latest quote for an asset (no subscription required).
#[tauri::command]
async fn ticker_get_quote(ticker: State<'_, MarketRuntime>, asset_id: &str) -> Result<serde_json::Value, String> {
    let tick = ticker.ticker.get_quote(asset_id)
        .map_err(|e| e.to_string())?;
    serde_json::to_value(&tick).unwrap_or_else(|_| serde_json::json!({"error": "serialization failed"}))
}

/// Get latest quotes for all subscribed assets.
#[tauri::command]
async fn ticker_get_all_quotes(ticker: State<'_, MarketRuntime>) -> Result<serde_json::Value, String> {
    let ticks = ticker.ticker.get_all_quotes()
        .map_err(|e| e.to_string())?;
    serde_json::to_value(&ticks).unwrap_or_else(|_| serde_json::json!({"error": "serialization failed"}))
}

/// Get a list of available symbols (for autocomplete).
#[tauri::command]
async fn ticker_get_available_symbols(ticker: State<'_, MarketRuntime>) -> Result<serde_json::Value, String> {
    let symbols = ticker.ticker.available_symbols();
    serde_json::to_value(&symbols).unwrap_or_else(|_| serde_json::json!({"error": "serialization failed"}))
}

/// Get the total number of active subscriptions.
#[tauri::command]
async fn ticker_get_subscriber_count(ticker: State<'_, MarketRuntime>) -> Result<u32, String> {
    Ok(ticker.ticker.subscriber_count() as u32)
}

// Part I Tauri commands — Strategy IR compilation, RiskPolicy gates, Broker/Tool stubs.
#[tauri::command]
async fn compile_strategy_dsl(source: String) -> Result<serde_json::Value, String> {
    let ir = trait_surfaces::compile_strategy_dsl(&source).map_err(|errs| errs.first().unwrap_or(&trait_surfaces::ValidationError { field: "unknown".into(), message: "compilation failed".into(), severity: trait_surfaces::Severity::Error }).to_string())?;
    serde_json::to_value(&ir).map_err(|e| e.to_string())
}

#[tauri::command]
async fn run_pre_trade_gates(
    policy_config: serde_json::Value,
    order_symbol: String,
    order_side: &str,
    order_size: f64,
    order_price_type: &str,
) -> Result<serde_json::Value, String> {
    let side = match order_side {
        "LONG" => trait_surfaces::OrderSide::Long,
        "SHORT" => trait_surfaces::OrderSide::Short,
        _ => return Err(format!("Invalid order side: {}", order_side)),
    };

    let config: trait_surfaces::PolicyConfig = serde_json::from_value(policy_config)
        .map_err(|e| e.to_string())?;

    // Build a minimal RiskPolicy with just this config.
    let policy = trait_surfaces::RiskPolicy {
        config,
        strategy_overrides: std::collections::HashMap::new(),
    };

    let request = trait_surfaces::PreTradeOrderRequest {
        symbol: order_symbol.clone(),
        side,
        size: order_size,
        price_type: match order_price_type {
            "MARKET" => trait_surfaces::PriceType::Market,
            s if s.starts_with("LIMIT") => trait_surfaces::PriceType::Limit(s.trim_start_matches("LIMIT(").trim_end_matches(')').parse().unwrap_or(0.0)),
            _ => return Err(format!("Invalid price type: {}", order_price_type)),
        },
        estimated_slippage_bps: Some(5), // stub default
        strategy_handle: None,
        cumulative_pnl_today: 0.0,
    };

    let results = trait_surfaces::run_pre_trade_gates(&policy, &request);
    serde_json::to_value(&results).map_err(|e| e.to_string())
}

#[tauri::command]
async fn create_stub_broker_gateway() -> Result<serde_json::Value, String> {
    let gateway = trait_surfaces::create_stub_broker_gateway();
    serde_json::to_value(gateway.health_check().unwrap()).map_err(|e| e.to_string())
}

#[tauri::command]
async fn create_stub_tool_gateway() -> Result<serde_json::Value, String> {
    let gateway = trait_surfaces::create_stub_tool_gateway();
    serde_json::to_value(gateway.list_tools("market_data")).map_err(|e| e.to_string())
}

// Pipeline execution command — Part II.
#[tauri::command]
async fn execute_pipeline(stages: Vec<String>) -> Result<serde_json::Value, String> {
    let pipeline = pipeline::execute_pipeline(
        stages.into_iter().map(|s| match s.as_str() {
            "ingestion" => pipeline::PipelineStage::Ingestion(pipeline::IngestionConfig { provider_id: "stub".into(), symbols: vec![], bar_size_minutes: 5, start_time_ms: None, end_time_ms: None }),
            "normalization" => pipeline::PipelineStage::Normalization(pipeline::NormalizeConfig { timezone: "America/New_York".into(), convert_to_monotonic_ms: true }),
            "enrichment" => pipeline::PipelineStage::Enrichment(pipeline::EnrichmentConfig { features: vec![], lookbacks: std::collections::HashMap::new() }),
            "execution" => pipeline::PipelineStage::Execution(pipeline::ExecutionConfig { strategy_handles: Vec::new(), risk_policy_id: "default".into() }),
            "scoring" => pipeline::PipelineStage::Scoring(pipeline::ScoringConfig { benchmark_symbol: None, metrics: vec![] }),
            "reporting" => pipeline::PipelineStage::Reporting(pipeline::ReportingConfig { format: pipeline::ReportFormat::Text, output_path: None }),
            _ => return Err(format!("Unknown pipeline stage: {}", s)),
        })
        .collect(),
    );
    serde_json::to_value(&pipeline).map_err(|e| e.to_string())
}

/// Create a new pipeline runner.
#[tauri::command]
async fn pipeline_create_runner() -> Result<serde_json::Value, String> {
    let runner = pipeline::PipelineRunner::new();
    serde_json::to_value(&runner).map_err(|e| e.to_string())
}

/// Configure a pipeline runner with stages.
#[tauri::command]
async fn pipeline_configure_runner(stages: Vec<String>) -> Result<serde_json::Value, String> {
    let mut runner = pipeline::PipelineRunner::new();

    // Convert stage names to PipelineStage enum variants.
    let parsed_stages: Vec<pipeline::PipelineStage> = stages.into_iter().map(|s| match s.as_str() {
        "ingestion" => pipeline::PipelineStage::Ingestion(pipeline::IngestionConfig {
            provider_id: "coingecko".into(),
            symbols: vec!["BTC/USD".to_string()],
            bar_size_minutes: 5,
            start_time_ms: None,
            end_time_ms: None
        }),
        "normalization" => pipeline::PipelineStage::Normalization(pipeline::NormalizeConfig {
            timezone: "America/New_York".into(),
            convert_to_monotonic_ms: true
        }),
        "enrichment" => pipeline::PipelineStage::Enrichment(pipeline::EnrichmentConfig {
            features: vec!["rsi".to_string(), "macd".to_string()],
            lookbacks: std::collections::HashMap::new()
        }),
        "execution" => pipeline::PipelineStage::Execution(pipeline::ExecutionConfig {
            strategy_handles: vec!["strategy_001".to_string()],
            risk_policy_id: "default".into()
        }),
        "scoring" => pipeline::PipelineStage::Scoring(pipeline::ScoringConfig {
            benchmark_symbol: Some("SPY".to_string()),
            metrics: vec![pipeline::ScoringMetric::SharpeRatio(1.5), pipeline::ScoringMetric::MaxDrawdown(0.2)]
        }),
        "reporting" => pipeline::PipelineStage::Reporting(pipeline::ReportingConfig {
            format: pipeline::ReportFormat::Json,
            output_path: Some("output/report.json".to_string())
        }),
        _ => return Err(format!("Unknown pipeline stage: {}", s)),
    }).collect();

    runner.configure(parsed_stages).map_err(|e| e.to_string())?;

    serde_json::to_value(&runner).map_err(|e| e.to_string())
}

/// Run the configured pipeline.
#[tauri::command]
async fn pipeline_run(runner: &pipeline::PipelineRunner) -> Result<serde_json::Value, String> {
    let result = runner.run().await.map_err(|e| e.to_string())?;
    serde_json::to_value(&result).map_err(|e| e.to_string())
}

/// Get pipeline runner status (lineage entries count and stage configuration).
#[tauri::command]
async fn pipeline_get_status(runner: &pipeline::PipelineRunner) -> Result<serde_json::Value, String> {
    serde_json::to_value(&runner).map_err(|e| e.to_string())
}


// Proposed additions to tauri::generate_handler!
/*
            ticker_get_available_symbols,
            ticker_subscribe,
            ticker_unsubscribe,
            ticker_get_quote,
            ticker_get_all_quotes,
            ticker_get_subscriber_count,
            research_fixtures::get_backtest_summary,
            research_fixtures::get_portfolio_snapshot,
            research_fixtures::get_marketplace_listings,
            research_fixtures::get_strategy_ir_preview,
            research_fixtures::get_monte_carlo_paths,
            research_fixtures::preview_order_ticket,
            research_fixtures::get_calibration_ribbon,
            research_fixtures::get_model_card,
            research_fixtures::get_analog_hits,
            research_fixtures::get_journal_entries,
            research_fixtures::get_plugin_host_status,
            research_fixtures::preview_plugin_install,
            research_fixtures::get_workspace_auth_floor,
            // Part I: Strategy IR compilation + RiskPolicy gates.
            trait_surfaces::compile_strategy_dsl,
            trait_surfaces::run_pre_trade_gates,
            trait_surfaces::create_stub_broker_gateway,
            trait_surfaces::create_stub_tool_gateway,
*/
