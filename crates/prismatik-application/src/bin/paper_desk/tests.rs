use super::*;
use prismatik_audit::{AuditLedger, InMemoryAuditLedger};
use prismatik_determinism::FrozenClock;
use serde_json::{json, Value};
use std::fs;
use std::sync::{Arc, Barrier};
use time::OffsetDateTime;

const NOW: i64 = 1_800_000_009_000;

fn clock() -> FrozenClock {
    FrozenClock::new(
        OffsetDateTime::from_unix_timestamp_nanos(i128::from(NOW) * 1_000_000).unwrap(),
    )
}

fn review(at: i64, sources: &[&str]) -> news::Review {
    serde_json::from_value(json!({
        "verdict":"clear", "rationale":"routine_coverage", "model":"fixture_1:small-v2.0",
        "promptHash":"d".repeat(64), "responseHash":"e".repeat(64), "evidenceHash":"f".repeat(64),
        "reviewedAt":at-10, "validUntil":at+30_000,
        "sources":sources.iter().enumerate().map(|(i,id)|json!({
            "id":id, "observedAt":at-60_000, "hash":format!("{:064x}",100+i)
        })).collect::<Vec<_>>()
    }))
    .unwrap()
}

fn ticket(n: usize, symbol: &str, side: Side, root: ContentHash) -> Ticket {
    let primary = match symbol {
        "BTC" => "gdelt",
        "ETH" | "SOL" | "LINK" | "AVAX" => "finnhub-crypto",
        _ => "gdelt-us-stocks",
    };
    Ticket {
        meta: Metadata {
            id: format!("{n:064x}"),
            symbol: symbol.into(),
            side,
            budget_cents: if side == Side::Buy { MAX_BUY } else { 0 },
            observed_at: NOW - 100,
            bar_end: NOW - 9000,
            expires_at: NOW + 44_000,
            ticker_hash: "a".repeat(64),
            bars_hash: "b".repeat(64),
            evidence: "c".repeat(64),
            interval: 5,
            source: "logic".into(),
            rule: "trend".into(),
            decision: None,
            scan: None,
            news: Some(review(NOW, &[primary])),
        },
        price_micros: 100_000_000,
        expected_root: hex::encode(root.as_bytes()),
    }
}

fn status(dir: &Path) -> Reply {
    handle(dir, Command::Status {}, &clock()).unwrap()
}

fn configure(root: ContentHash, limits: risk::Limits) -> Command {
    Command::Risk {
        expected_root: hex::encode(root.as_bytes()),
        limits,
    }
}

#[test]
fn policy_edits_share_the_approval_chain_without_inventing_trades() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let initial = status(&dir);
    let paused = risk::Limits {
        halted: true,
        ..initial.risk.limits
    };
    let stale = ticket(1, "AAPL", Side::Buy, initial.root);
    let cmd = serde_json::to_value(configure(initial.root, paused)).unwrap();
    assert_eq!(cmd["action"], "risk");
    assert_eq!(cmd["expectedRoot"], "0".repeat(64));
    for (key, value) in [
        ("maxEntryCents", 0),
        ("maxEntryCents", 1_000_001),
        ("maxCostCents", 0),
        ("maxCostCents", 11_000_001),
        ("maxPositions", 0),
        ("maxPositions", 12),
        ("dailyLossCents", 10_000_001),
        ("maxDrawdownCents", 10_000_001),
    ] {
        let mut bad = cmd.clone();
        bad["limits"][key] = value.into();
        let op = serde_json::from_value(bad).unwrap();
        assert_eq!(handle(&dir, op, &clock()).unwrap_err(), "invalid");
    }
    assert!(!dir.exists());
    let saved = handle(&dir, serde_json::from_value(cmd).unwrap(), &clock()).unwrap();
    assert_ne!(saved.root, initial.root);
    assert_eq!(saved.count, 0);
    assert_eq!(saved.risk.changes, 1);
    assert_eq!(
        saved.root,
        handle(&dir, configure(saved.root, paused), &clock())
            .unwrap()
            .root
    );
    for op in [
        Command::Approve(stale),
        configure(initial.root, initial.risk.limits),
    ] {
        assert_eq!(handle(&dir, op, &clock()).unwrap_err(), "conflict");
    }
    let rejected = ticket(2, "AAPL", Side::Buy, saved.root);
    let rejected = handle(&dir, Command::Approve(rejected), &clock()).unwrap();
    assert_eq!(rejected.history[0].status, Status::Rejected);
    let report = handle(&dir, Command::Performance {}, &clock()).unwrap();
    assert_eq!(report.risk.limits, paused);
    assert_eq!(report.count, 1);
    assert_eq!(report.history.len(), 1);
    assert_eq!(report.performance.unwrap().len(), 1);
    let path = dir.join("paper-00000001.json");
    let original = fs::read_to_string(&path).unwrap();
    fs::write(
        path,
        original.replace("\"halted\":true", "\"halted\":false"),
    )
    .unwrap();
    assert_eq!(
        handle(&dir, Command::Status {}, &clock()).unwrap_err(),
        "integrity"
    );
}

#[test]
fn account_caps_cover_scanner_and_regular_reviews_but_never_block_exits() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let buy = ticket(1, "SPY", Side::Buy, status(&dir).root);
    let mut book = handle(&dir, Command::Approve(buy), &clock()).unwrap();
    let base = book.risk.limits;
    assert_eq!(book.risk.open_cost_cents, 990_991);
    for limits in [
        risk::Limits {
            max_entry_cents: 999_999,
            ..base
        },
        risk::Limits {
            max_cost_cents: 1_990_990,
            ..base
        },
        risk::Limits {
            max_positions: 1,
            ..base
        },
        risk::Limits {
            halted: true,
            ..base
        },
    ] {
        book = handle(&dir, configure(book.root, limits), &clock()).unwrap();
        let mut t = ticket(2, "ETH", Side::Buy, book.root);
        for scan in [
            None,
            Some(ScanReview {
                budget_cents: MAX_BUY as u32,
                max_cost_cents: 10_000_000,
                max_positions: 11,
                min_votes: 1,
                votes: 3,
            }),
        ] {
            t.meta.scan = scan;
            let preview = handle(&dir, Command::Preview(t.clone()), &clock()).unwrap();
            assert_eq!(preview.receipt.unwrap().status, Status::Rejected);
        }
        let exit = ticket(3, "SPY", Side::Sell, book.root);
        let preview = handle(&dir, Command::Preview(exit), &clock()).unwrap();
        assert_eq!(preview.receipt.unwrap().status, Status::Filled);
    }
    let exit = ticket(4, "SPY", Side::Sell, book.root);
    let sold = handle(&dir, Command::Approve(exit), &clock()).unwrap();
    assert!(sold.positions.is_empty());
    assert_eq!(status(&dir).risk.today_cents, -1981);
}

#[test]
fn day_rollover_preserves_realized_high_water_and_edits_cannot_reset_it() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let mut book = status(&dir);
    let first = ticket(1, "SPY", Side::Buy, book.root);
    book = handle(&dir, Command::Approve(first), &clock()).unwrap();
    let mut gain = ticket(2, "SPY", Side::Sell, book.root);
    gain.price_micros = 110_000_000;
    book = handle(&dir, Command::Approve(gain), &clock()).unwrap();
    let peak = book.realized_cents;
    assert!(peak > 1981);
    let buy = ticket(3, "SPY", Side::Buy, book.root);
    book = handle(&dir, Command::Approve(buy), &clock()).unwrap();
    let tomorrow = FrozenClock::new(clock().now() + time::Duration::days(1));
    let mut sell = ticket(4, "SPY", Side::Sell, book.root);
    sell.meta.observed_at += 86_400_000;
    sell.meta.bar_end += 86_400_000;
    sell.meta.expires_at += 86_400_000;
    sell.meta.news = Some(review(NOW + 86_400_000, &["finnhub-news"]));
    book = handle(&dir, Command::Approve(sell), &tomorrow).unwrap();
    let limits = risk::Limits {
        daily_loss_cents: 1981,
        max_drawdown_cents: 1982,
        ..book.risk.limits
    };
    book = handle(&dir, configure(book.root, limits), &tomorrow).unwrap();
    assert_eq!(book.risk.peak_cents, peak);
    assert_eq!(book.risk.drawdown_cents, 1981);
    assert_eq!(book.risk.today_cents, -1981);
    assert!(book.risk.blocked.contains("Daily"));
    let next = FrozenClock::new(tomorrow.now() + time::Duration::days(1));
    let recovered = handle(&dir, Command::Status {}, &next).unwrap();
    assert_eq!(recovered.risk.today_cents, 0);
    assert!(recovered.risk.blocked.is_empty());
    let tightened = risk::Limits {
        max_drawdown_cents: 1981,
        ..limits
    };
    let blocked = handle(&dir, configure(book.root, tightened), &next).unwrap();
    assert!(blocked.risk.blocked.contains("drawdown"));
    assert_eq!(status(&dir).risk.today_cents, peak);
    assert_eq!(status(&dir).risk.changes, 2);
}

fn decision(choice: &str, rationale: &str) -> PaperDecision {
    PaperDecision {
        choice: choice.into(),
        rationale: rationale.into(),
        model: "fixture_1:small-v2.0".into(),
        prompt_hash: "d".repeat(64),
        response_hash: "e".repeat(64),
    }
}

#[test]
fn no_files_on_preview_and_no_raw_quotes_on_disk() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let initial = status(&dir);
    let mut t = ticket(1, "BTC", Side::Buy, initial.root);
    t.price_micros = 96_543_876_123;
    t.meta.source = "openai".into();
    t.meta.decision = Some(decision("trend", "trend_rule"));
    let preview = handle(&dir, Command::Preview(t.clone()), &clock()).unwrap();
    assert_eq!(preview.count, 0);
    assert!(preview.positions.is_empty());
    assert!(!dir.exists());
    let fill = handle(&dir, Command::Approve(t.clone()), &clock()).unwrap();
    assert_eq!(fill.receipt, preview.receipt);
    let p = &fill.positions[0];
    assert_eq!(p.quantity, 999_500_i64 * 1_000_000_000_000 / p.price_micros);
    assert!(p.cost_cents <= MAX_BUY);
    assert!(p.price_micros > t.price_micros);
    assert_eq!(fill.cash_cents, INITIAL_CASH - p.cost_cents);
    let text = fs::read_to_string(dir.join("paper-00000001.json")).unwrap();
    assert!(!text.contains("96543876123"));
    assert!(text.contains(&t.meta.ticker_hash) && text.contains(&t.meta.bars_hash));
    let reopened = status(&dir);
    assert_eq!(reopened.root, fill.root);
    assert_eq!(reopened.cash_cents, fill.cash_cents);
    assert_eq!(reopened.history, fill.history);
    assert_eq!(reopened.history[0].meta.decision, t.meta.decision);
    assert_eq!(reopened.history[0].meta.news, t.meta.news);
}

#[test]
fn decision_bound_to_source_rule_and_digest_grammar() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let mut t = ticket(1, "BTC", Side::Buy, status(&dir).root);
    t.meta.decision = Some(decision("trend", "trend_rule"));
    let reject = |ticket: &Ticket| {
        assert_eq!(
            handle(&dir, Command::Approve(ticket.clone()), &clock()).unwrap_err(),
            "invalid"
        );
    };
    reject(&t);
    t.meta.source = "openai".into();
    t.meta.decision = None;
    reject(&t);
    for (choice, rationale) in [
        ("trend", "trend_rule"),
        ("breakout", "breakout_rule"),
        ("reversion", "reversion_rule"),
        ("consensus", "unanimous"),
        ("consensus", "majority"),
    ] {
        t.meta.rule = choice.into();
        t.meta.decision = Some(decision(choice, rationale));
        let input = serde_json::to_value(Command::Preview(t.clone())).unwrap();
        let parsed = serde_json::from_value(input).unwrap();
        let preview = handle(&dir, parsed, &clock()).unwrap();
        assert_eq!(preview.receipt.unwrap().meta.decision, t.meta.decision);
    }
    let valid = decision("consensus", "majority");
    for invalid in [
        decision("abstain", "split_vote"),
        decision("trend", "trend_rule"),
        decision("consensus", "trend_rule"),
        PaperDecision {
            model: "bad/model".into(),
            ..valid.clone()
        },
        PaperDecision {
            model: "x".repeat(101),
            ..valid.clone()
        },
        PaperDecision {
            prompt_hash: "a".repeat(63),
            ..valid.clone()
        },
        PaperDecision {
            response_hash: "Z".repeat(64),
            ..valid.clone()
        },
    ] {
        t.meta.decision = Some(invalid);
        reject(&t);
    }
    t.meta.decision = Some(valid);
    let mut input = serde_json::to_value(Command::Approve(t)).unwrap();
    input["decision"]["prompt"] = "disallowed".into();
    assert!(serde_json::from_value::<Command>(input.clone()).is_err());
    input["decision"] = serde_json::Value::Null;
    assert!(serde_json::from_value::<Command>(input).is_err());
    assert!(!dir.exists());
}

#[test]
fn legacy_openai_leaf_without_decision_replays_without_rewriting() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let mut old = store::Ledger::read(&dir).unwrap();
    let mut t = ticket(1, "BTC", Side::Buy, old.root());
    t.meta.source = "openai".into();
    t.meta.news = None;
    let r = old.account.decide(&t, NOW, false);
    let bytes = serde_json::to_vec(&Command::Approve(t.clone())).unwrap();
    old.append(&dir, r, ContentHash::from_bytes(&bytes))
        .unwrap();
    let path = dir.join("paper-00000001.json");
    let stored = fs::read_to_string(&path).unwrap();
    assert!(!stored.contains("\"decision\""));
    assert!(!stored.contains("\"scan\""));
    assert!(!stored.contains("\"news\""));
    assert_eq!(status(&dir).root, old.root());
    let retry = handle(&dir, Command::Approve(t), &clock()).unwrap();
    assert_eq!(retry.duplicate, Some(true));
    assert_eq!(retry.root, old.root());
    assert_eq!(fs::read_to_string(path).unwrap(), stored);
}

#[test]
fn new_actions_require_a_closed_news_schema_and_valid_hashes() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let t = ticket(1, "BTC", Side::Buy, status(&dir).root);
    let valid = serde_json::to_value(Command::Approve(t)).unwrap();
    let reject = |mut value: Value| {
        for action in ["preview", "approve", "decline"] {
            value["action"] = action.into();
            let response = serde_json::from_value(value.clone())
                .map_err(|_| "invalid")
                .and_then(|cmd| handle(&dir, cmd, &clock()));
            assert_eq!(response.unwrap_err(), "invalid");
        }
    };
    let mut missing = valid.clone();
    missing.as_object_mut().unwrap().remove("news");
    reject(missing);
    for (path, invalid) in [
        ("/news", Value::Null),
        ("/news/verdict", json!("hold")),
        ("/news/rationale", json!("narrative text")),
        ("/news/model", json!("invalid/model")),
        ("/news/model", json!("x".repeat(101))),
        ("/news/promptHash", json!("A".repeat(64))),
        ("/news/responseHash", json!("f".repeat(63))),
        ("/news/evidenceHash", json!("g".repeat(64))),
        ("/news/reviewedAt", json!(NOW - 101)),
        ("/news/reviewedAt", json!(NOW + 1)),
        ("/news/validUntil", json!(NOW - 10)),
        ("/news/validUntil", json!(NOW + 44_001)),
        ("/news/sources", json!([])),
        ("/news/sources/0/hash", json!("F".repeat(64))),
        ("/news/sources/0/observedAt", json!(NOW - 99)),
        ("/news/sources/0/observedAt", json!(i64::MAX)),
        ("/news/sources/0/observedAt", json!(0)),
        (
            "/news/sources/0",
            json!(["gdelt", "a".repeat(64), NOW - 100]),
        ),
    ] {
        let mut input = valid.clone();
        *input.pointer_mut(path).unwrap() = invalid;
        reject(input);
    }
    for path in ["/news", "/news/sources/0"] {
        let mut extra = valid.clone();
        extra.pointer_mut(path).unwrap()["content"] = "unexpected".into();
        reject(extra);
    }
    assert!(!dir.exists());
}

#[test]
fn news_primary_scope_and_freshness_are_checked_for_each_source() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let root = status(&dir).root;
    let preview = |symbol, ids: &[&str]| {
        let mut t = ticket(1, symbol, Side::Buy, root);
        t.meta.news = Some(review(NOW, ids));
        handle(&dir, Command::Preview(t), &clock())
    };
    for (symbol, sources) in [
        ("BTC", &["gdelt", "finnhub-crypto", "bls-cpi"][..]),
        ("ETH", &["finnhub-crypto", "bls-cpi"]),
        ("SPY", &["finnhub-news", "gdelt-us-jobs"]),
        ("AAPL", &["gdelt-us-stocks", "sec-filings"]),
    ] {
        assert_eq!(
            preview(symbol, sources).unwrap().receipt.unwrap().status,
            Status::Filled
        );
    }
    for (symbol, sources) in [
        ("BTC", &["bls-cpi"][..]),
        ("BTC", &["gdelt", "gdelt-us-prices"]),
        ("BTC", &["gdelt", "gdelt"]),
        ("BTC", &["gdelt", "gdelt-tone"]),
        ("ETH", &["gdelt"]),
        ("SOL", &["finnhub-news"]),
        ("LINK", &["finnhub-crypto", "sec-filings"]),
        ("MSFT", &["finnhub-news", "sec-filings"]),
        ("SPY", &["gdelt-us-tech", "bls-cpi"]),
        ("QQQ", &["finnhub-crypto"]),
        ("AAPL", &["finnhub-news", "gdelt"]),
        ("AAPL", &["sec-filings"]),
        ("AAPL", &["gdelt-us-stocks", "sec-edgar"]),
    ] {
        assert_eq!(preview(symbol, sources).unwrap_err(), "invalid");
    }
    for (id, minutes) in [
        ("finnhub-news", 15),
        ("gdelt-us-prices", 20),
        ("bls-cpi", 20),
        ("sec-filings", 20),
    ] {
        let mut t = ticket(1, "AAPL", Side::Buy, root);
        t.meta.news = Some(review(NOW, &["gdelt-us-stocks", id]));
        let mut input = serde_json::to_value(Command::Preview(t)).unwrap();
        for offset in [0, -1] {
            input["news"]["sources"][1]["observedAt"] =
                json!(NOW + 30_000 - minutes * 60_000 + offset);
            let cmd = serde_json::from_value(input.clone()).unwrap();
            assert_eq!(handle(&dir, cmd, &clock()).is_ok(), offset == 0);
        }
    }
    assert!(!dir.exists());
}

#[test]
fn same_inference_binds_ai_rule_and_news_to_every_source_in_the_audit() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let mut t = ticket(1, "AAPL", Side::Buy, status(&dir).root);
    t.meta.source = "openai".into();
    t.meta.decision = Some(decision("trend", "trend_rule"));
    t.meta.scan = Some(ScanReview {
        budget_cents: MAX_BUY as u32,
        max_cost_cents: 10_000_000,
        max_positions: 11,
        min_votes: 1,
        votes: 3,
    });
    let sources = [
        "finnhub-news",
        "gdelt-us-stocks",
        "gdelt-us-jobs",
        "gdelt-us-prices",
        "gdelt-us-energy",
        "gdelt-us-trade",
        "gdelt-us-tech",
        "gdelt-us-weather",
        "bls-cpi",
        "sec-filings",
    ];
    t.meta.news = Some(review(NOW, &sources));
    let mut input = serde_json::to_value(Command::Approve(t)).unwrap();
    input["news"]["rationale"] = "mixed_activity".into();
    for field in ["model", "promptHash", "responseHash"] {
        let mut changed = input.clone();
        changed["news"][field] = "a".repeat(64).into();
        let cmd = serde_json::from_value(changed).unwrap();
        assert_eq!(handle(&dir, cmd, &clock()).unwrap_err(), "invalid");
    }
    input["news"]["model"] = "x".repeat(100).into();
    input["decision"]["model"] = "x".repeat(100).into();
    let cmd = serde_json::from_value(input.clone()).unwrap();
    let result = handle(&dir, cmd, &clock()).unwrap();
    assert_eq!(result.history[0].status, Status::Filled);
    assert_eq!(status(&dir).root, result.root);
    let file = dir.join("paper-00000001.json");
    let bytes = fs::read_to_string(&file).unwrap();
    assert!(bytes.len() < 4096);
    let recorded: Value = serde_json::from_str(&bytes).unwrap();
    assert_eq!(recorded["receipt"]["news"], input["news"]);
    input["news"]["sources"][0]["hash"] = "b".repeat(64).into();
    let retry = serde_json::from_value(input).unwrap();
    assert_eq!(handle(&dir, retry, &clock()).unwrap_err(), "conflict");
    fs::write(file, bytes.replace("mixed_activity", "routine_coverage")).unwrap();
    assert_eq!(
        handle(&dir, Command::Status {}, &clock()).unwrap_err(),
        "integrity"
    );
}

#[test]
fn expired_review_blocks_new_fills_but_preserves_replay_and_exact_retries() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let t = ticket(1, "SOL", Side::Buy, status(&dir).root);
    let expiry = FrozenClock::new(clock().now() + time::Duration::seconds(30));
    for cmd in [Command::Preview(t.clone()), Command::Approve(t.clone())] {
        assert_eq!(handle(&dir, cmd, &expiry).unwrap_err(), "invalid");
    }
    assert!(!dir.exists());
    let before = FrozenClock::new(expiry.now() - time::Duration::milliseconds(1));
    let original = handle(&dir, Command::Approve(t.clone()), &before).unwrap();
    assert_eq!(original.history[0].status, Status::Filled);
    let retry = handle(&dir, Command::Approve(t), &expiry).unwrap();
    assert_eq!(retry.duplicate, Some(true));
    assert_eq!(retry.receipt, original.receipt);
    assert_eq!(retry.root, original.root);
    let exit = ticket(2, "SOL", Side::Sell, original.root);
    assert_eq!(
        handle(&dir, Command::Approve(exit.clone()), &expiry).unwrap_err(),
        "invalid"
    );
    let declined = handle(&dir, Command::Decline(exit), &expiry).unwrap();
    assert_eq!(declined.history[0].status, Status::Declined);
    assert_eq!(declined.history[0].alternative_micros, None);
    assert_eq!(declined.cash_cents, original.cash_cents);
    assert_eq!(status(&dir).root, declined.root);
}

#[test]
fn scan_requires_bounded_unsigned_limits_and_directional_quorum() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let t = ticket(1, "BTC", Side::Buy, status(&dir).root);
    let mut cmd = serde_json::to_value(Command::Preview(t)).unwrap();
    cmd["scan"] = serde_json::json!({
        "budgetCents": 1_000_000, "maxCostCents": 10_000_000,
        "maxPositions": 11, "minVotes": 3, "votes": 3
    });
    let input = serde_json::from_value(cmd.clone()).unwrap();
    let preview = handle(&dir, input, &clock()).unwrap().receipt.unwrap();
    assert_eq!(preview.status, Status::Filled);
    assert_eq!(serde_json::to_value(preview).unwrap()["scan"], cmd["scan"]);
    for (field, value) in [
        ("budgetCents", 0),
        ("budgetCents", 1_000_001),
        ("maxCostCents", 0),
        ("maxCostCents", 10_000_001),
        ("maxPositions", 0),
        ("maxPositions", 12),
        ("minVotes", 0),
        ("minVotes", 4),
        ("votes", 2),
        ("votes", 4),
    ] {
        let mut bad = cmd.clone();
        bad["scan"][field] = value.into();
        let input = serde_json::from_value(bad).unwrap();
        assert_eq!(handle(&dir, input, &clock()).unwrap_err(), "invalid");
    }
    for (field, value) in [
        ("unknown", 2.into()),
        ("minVotes", (-1).into()),
        ("votes", 2.5.into()),
    ] {
        let mut bad = cmd.clone();
        bad["scan"][field] = value;
        assert!(serde_json::from_value::<Command>(bad).is_err());
    }
    cmd["scan"] = serde_json::Value::Null;
    assert!(serde_json::from_value::<Command>(cmd).is_err());
    assert!(!dir.exists());
}

#[test]
fn scan_reserves_full_entry_budget_and_allows_exits_above_limits() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let first = ticket(1, "SPY", Side::Buy, status(&dir).root);
    let held = handle(&dir, Command::Approve(first), &clock()).unwrap();
    let cost = held.positions[0].cost_cents;
    assert!(cost < MAX_BUY);
    let scan = ScanReview {
        budget_cents: MAX_BUY as u32,
        max_cost_cents: (cost + MAX_BUY) as u32,
        max_positions: 2,
        min_votes: 2,
        votes: 2,
    };
    let mut entry = ticket(2, "AAPL", Side::Buy, held.root);
    for blocked in [
        ScanReview {
            budget_cents: scan.budget_cents - 1,
            ..scan
        },
        ScanReview {
            max_positions: 1,
            ..scan
        },
        ScanReview {
            max_cost_cents: scan.max_cost_cents - 1,
            ..scan
        },
    ] {
        entry.meta.scan = Some(blocked);
        let preview = handle(&dir, Command::Preview(entry.clone()), &clock()).unwrap();
        assert_eq!(preview.receipt.unwrap().status, Status::Rejected);
    }
    let denied = handle(&dir, Command::Approve(entry), &clock()).unwrap();
    assert_eq!(denied.cash_cents, held.cash_cents);
    assert_eq!(denied.history[0].reason, "Open cost limit exceeded.");
    let mut entry = ticket(3, "AAPL", Side::Buy, denied.root);
    entry.meta.scan = Some(scan);
    let bought = handle(&dir, Command::Approve(entry.clone()), &clock()).unwrap();
    assert_eq!(bought.positions.len(), 2);
    entry.meta.scan.as_mut().unwrap().votes += 1;
    assert_eq!(
        handle(&dir, Command::Approve(entry), &clock()).unwrap_err(),
        "conflict"
    );
    let mut exit = ticket(4, "SPY", Side::Sell, bought.root);
    exit.meta.scan = Some(ScanReview {
        budget_cents: 1,
        max_cost_cents: 1,
        max_positions: 1,
        min_votes: 1,
        votes: 1,
    });
    let sold = handle(&dir, Command::Approve(exit), &clock()).unwrap();
    assert_eq!(sold.positions.len(), 1);
    assert_eq!(sold.positions[0].symbol, "AAPL");
    let reopened = status(&dir);
    assert_eq!(reopened.history, sold.history);
    assert_eq!(reopened.history[1].meta.scan, Some(scan));
    assert_eq!(reopened.history[3].meta.scan, None);
}

#[test]
fn performance_is_read_only_and_covers_all_verified_records_in_commit_order() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let command = || serde_json::from_str(r#"{"action":"performance"}"#).unwrap();
    let empty = handle(&dir, command(), &clock()).unwrap();
    assert!(empty.performance.unwrap().is_empty());
    assert!(!dir.exists());
    let mut ledger = store::Ledger::read(&dir).unwrap();
    for n in 1..=55 {
        let side = if matches!(n, 5 | 6) {
            Side::Sell
        } else {
            Side::Buy
        };
        let mut t = ticket(n, "AAPL", side, ledger.root());
        if n == 1 {
            t.meta.news = None;
        }
        if n == 2 {
            t.meta.source = "openai".into();
            t.meta.decision = Some(decision("trend", "trend_rule"));
        }
        if n == 4 {
            t.meta.budget_cents = MAX_BUY + 1;
        }
        let decline = !matches!(n, 3 | 4 | 6);
        let mut receipt = ledger.account.decide(&t, NOW + n as i64, decline);
        if n == 1 {
            // Older decline records never contained a hypothetical price.
            receipt.alternative_micros = None;
        }
        let cmd = if decline {
            Command::Decline(t)
        } else {
            Command::Approve(t)
        };
        let commitment = ContentHash::from_bytes(&serde_json::to_vec(&cmd).unwrap());
        ledger.append(&dir, receipt, commitment).unwrap();
    }
    let first = dir.join("paper-00000001.json");
    let old_bytes = fs::read_to_string(&first).unwrap();
    assert!(!old_bytes.contains("alternativeMicros"));
    let before = status(&dir);
    assert!(before.performance.is_none());
    let mut report = handle(&dir, command(), &clock()).unwrap();
    let rows = report.performance.take().unwrap();
    assert_eq!(rows.len(), 55);
    assert_eq!(report.history.len(), 50);
    assert_eq!(report.history[0].meta.id, rows[54].id);
    assert_eq!(report.history[49].meta.id, rows[5].id);
    assert_eq!(
        serde_json::to_vec(&report).unwrap(),
        serde_json::to_vec(&before).unwrap()
    );
    assert_eq!(fs::read_to_string(first).unwrap(), old_bytes);
    for (index, row) in rows.iter().enumerate() {
        assert_eq!(row.id, format!("{:064x}", index + 1));
        assert!(serde_json::to_vec(row).unwrap().len() < 512);
    }
    assert_eq!(rows[0].alternative_micros, None);
    assert_eq!(rows[0].model, None);
    assert_eq!(rows[1].model.as_deref(), Some("fixture_1:small-v2.0"));
    assert_eq!(rows[1].alternative_micros, Some(100_050_000));
    assert_eq!(rows[2].price_micros, 100_050_000);
    assert_eq!(rows[2].alternative_micros, None);
    assert_eq!(rows[3].status, Status::Rejected);
    assert_eq!(rows[3].alternative_micros, None);
    assert_eq!(rows[4].alternative_micros, Some(99_950_000));
    assert_eq!(rows[5].price_micros, 99_950_000);
    assert_eq!(rows[5].realized_cents, -1981);
    assert_eq!(report.realized_cents, -1981);
    assert_eq!(report.cash_cents, INITIAL_CASH - 1981);
    assert!(report.positions.is_empty());
}

#[test]
fn decline_requires_a_valid_hypothetical_fill_before_retaining_a_price() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let t = ticket(1, "BTC", Side::Buy, status(&dir).root);
    let decline = handle(&dir, Command::Decline(t.clone()), &clock()).unwrap();
    let r = decline.receipt.unwrap();
    assert_eq!(r.alternative_micros, Some(100_050_000));
    assert_eq!(
        (r.quantity, r.price_micros, r.amount_cents, r.fee_cents),
        (0, 0, 0, 0)
    );
    let mut account = Account::empty();
    for mut invalid in [t.clone(), ticket(2, "BTC", Side::Sell, decline.root)] {
        if invalid.meta.side == Side::Buy {
            invalid.meta.expires_at = NOW;
        }
        let mut decision = account.decide(&invalid, NOW, true);
        assert_eq!(decision.status, Status::Declined);
        assert_eq!(decision.alternative_micros, None);
        decision.alternative_micros = Some(100_050_000);
        assert_eq!(account.apply(&decision), Err("integrity"));
    }
    for (status, price) in [
        (Status::Filled, 42),
        (Status::Rejected, 42),
        (Status::Declined, 0),
        (Status::Declined, MAX_SAFE + 1),
    ] {
        let malformed = Receipt {
            status,
            alternative_micros: Some(price),
            ..r.clone()
        };
        assert_eq!(account.apply(&malformed), Err("integrity"));
    }
    assert_eq!(account.cash, INITIAL_CASH);
    let file = dir.join("paper-00000001.json");
    let original = fs::read_to_string(&file).unwrap();
    let edited = original.replace(
        "\"alternativeMicros\":100050000",
        "\"alternativeMicros\":100060000",
    );
    assert_ne!(original, edited);
    fs::write(file, edited).unwrap();
    assert_eq!(
        handle(&dir, Command::Performance {}, &clock()).unwrap_err(),
        "integrity"
    );
}

#[test]
fn whole_shares_full_exit_and_conservative_rounding() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let buy = ticket(1, "AAPL", Side::Buy, status(&dir).root);
    let entry = handle(&dir, Command::Approve(buy), &clock()).unwrap();
    let p = &entry.positions[0];
    assert_eq!(
        (p.quantity, p.price_micros, p.cost_cents),
        (99, 100_050_000, 990_991)
    );
    assert_eq!(entry.fees_cents, 496);
    let sell = ticket(2, "AAPL", Side::Sell, entry.root);
    let exit = handle(&dir, Command::Approve(sell), &clock()).unwrap();
    assert!(exit.positions.is_empty());
    let r = exit.receipt.as_ref().unwrap();
    assert_eq!(
        (r.quantity, r.price_micros, r.amount_cents, r.fee_cents),
        (99, 99_950_000, 989_505, 495)
    );
    assert_eq!(exit.realized_cents, -1981);
    assert_eq!(exit.cash_cents, INITIAL_CASH + exit.realized_cents);
    assert_eq!(exit.fees_cents, 991);
    assert_eq!(status(&dir).history[0], *r);
}

#[test]
fn declines_and_denials_are_audited_and_never_change_balances() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let first = ticket(0, "MSFT", Side::Buy, status(&dir).root);
    let mut ledger = handle(&dir, Command::Decline(first), &clock()).unwrap();
    assert_eq!(ledger.history[0].status, Status::Declined);
    for i in 1..=8 {
        let mut t = ticket(i, "MSFT", Side::Buy, ledger.root);
        match i {
            1 => t.meta.budget_cents = MAX_BUY + 1,
            2 => t.meta.budget_cents = 100,
            3 => t.meta.bar_end = NOW - 300_000,
            4 => t.meta.observed_at = NOW - 45_000,
            5 => t.meta.bar_end = NOW,
            6 => t.meta.budget_cents = 0,
            7 => t = ticket(i, "MSFT", Side::Sell, ledger.root),
            _ => t.price_micros = MAX_SAFE,
        }
        let before = ledger.root;
        ledger = handle(&dir, Command::Approve(t), &clock()).unwrap();
        assert_ne!(ledger.root, before);
        assert_eq!(ledger.history[0].status, Status::Rejected);
        assert_eq!(ledger.history[0].price_micros, 0);
        assert_eq!(ledger.cash_cents, INITIAL_CASH);
        assert_eq!(ledger.fees_cents, 0);
    }
    assert_eq!(status(&dir).count, 9);
}

#[test]
fn stale_root_or_different_retry_cannot_mutate_account() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let root = status(&dir).root;
    let mut a = ticket(1, "SPY", Side::Buy, root);
    let saved = handle(&dir, Command::Approve(a.clone()), &clock()).unwrap();
    let same = handle(&dir, Command::Approve(a.clone()), &clock()).unwrap();
    assert_eq!(same.duplicate, Some(true));
    assert_eq!(same.receipt, saved.receipt);
    assert_eq!(same.root, saved.root);
    a.price_micros += 1;
    assert_eq!(
        handle(&dir, Command::Approve(a), &clock()).unwrap_err(),
        "conflict"
    );
    let stale = ticket(2, "QQQ", Side::Buy, root);
    assert_eq!(
        handle(&dir, Command::Approve(stale), &clock()).unwrap_err(),
        "conflict"
    );
    let added = ticket(3, "SPY", Side::Buy, saved.root);
    let denied = handle(&dir, Command::Approve(added), &clock()).unwrap();
    assert_eq!(denied.history[0].status, Status::Rejected);
    assert_eq!(denied.count, 2);
    assert_eq!(denied.positions.len(), 1);
    assert_eq!(denied.cash_cents, saved.cash_cents);
}

#[test]
fn stock_and_crypto_entries_share_a_single_cash_limit() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let mut ledger = status(&dir);
    for (i, symbol) in [
        "BTC", "ETH", "SOL", "LINK", "AVAX", "AAPL", "MSFT", "NVDA", "TSLA", "SPY",
    ]
    .iter()
    .enumerate()
    {
        let buy = ticket(i, symbol, Side::Buy, ledger.root);
        ledger = handle(&dir, Command::Approve(buy), &clock()).unwrap();
        assert_eq!(ledger.history[0].status, Status::Filled);
    }
    let before = ledger.cash_cents;
    assert!(before < MAX_BUY);
    let buy = ticket(11, "QQQ", Side::Buy, ledger.root);
    let denied = handle(&dir, Command::Approve(buy), &clock()).unwrap();
    assert_eq!(denied.history[0].status, Status::Rejected);
    assert_eq!(denied.cash_cents, before);
    assert_eq!(denied.positions.len(), 10);
}

#[test]
fn rejects_malformed_commands_and_unsafe_store() {
    let base = ticket(1, "BTC", Side::Buy, [0u8; 32].into());
    let mut value = serde_json::to_value(Command::Preview(base)).unwrap();
    assert!(serde_json::from_value::<Command>(value.clone()).is_ok());
    value["prompt"] = "unexpected".into();
    assert!(serde_json::from_value::<Command>(value).is_err());
    assert!(serde_json::from_str::<Command>(r#"{"action":"status","priceMicros":1}"#).is_err());
    assert_eq!(
        handle(Path::new("relative"), Command::Status {}, &clock()).unwrap_err(),
        "store"
    );
}

#[test]
fn detects_event_tampering_and_missing_tail() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let t = ticket(1, "ETH", Side::Buy, status(&dir).root);
    handle(&dir, Command::Approve(t), &clock()).unwrap();
    let path = dir.join("paper-00000001.json");
    let original = fs::read_to_string(&path).unwrap();
    fs::write(&path, original.replace("ETH", "BTC")).unwrap();
    assert_eq!(
        handle(&dir, Command::Status {}, &clock()).unwrap_err(),
        "integrity"
    );
    fs::remove_file(path).unwrap();
    assert_eq!(
        handle(&dir, Command::Status {}, &clock()).unwrap_err(),
        "integrity"
    );
}

#[test]
fn policy_edit_and_fill_cannot_both_claim_the_same_prior_root() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let before = status(&dir);
    let pause = configure(
        before.root,
        risk::Limits {
            halted: true,
            ..before.risk.limits
        },
    );
    let approval = Command::Approve(ticket(1, "BTC", Side::Buy, before.root));
    let barrier = Arc::new(Barrier::new(2));
    let workers = [pause, approval].map(|op| {
        let target = dir.clone();
        let wait = Arc::clone(&barrier);
        std::thread::spawn(move || {
            wait.wait();
            handle(&target, op, &clock())
        })
    });
    let results = workers.map(|worker| worker.join().unwrap());
    assert_eq!(results.iter().filter(|r| r.is_ok()).count(), 1);
    assert_eq!(
        results
            .iter()
            .filter(|r| matches!(r, Err("conflict")))
            .count(),
        1
    );
    let after = status(&dir);
    assert_eq!(after.count + after.risk.changes, 1);
    assert_eq!(after.risk.limits.halted, after.positions.is_empty());
}

#[test]
fn competing_approvals_publish_one_immutable_slot() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let root = status(&dir).root;
    let barrier = Arc::new(Barrier::new(8));
    let tasks: Vec<_> = (1..=8)
        .map(|n| {
            let d = dir.clone();
            let b = Arc::clone(&barrier);
            std::thread::spawn(move || {
                let input = ticket(n, "AAPL", Side::Buy, root);
                b.wait();
                handle(&d, Command::Approve(input), &clock())
            })
        })
        .collect();
    let replies: Vec<_> = tasks.into_iter().map(|task| task.join().unwrap()).collect();
    assert_eq!(replies.iter().filter(|r| r.is_ok()).count(), 1);
    assert!(
        replies
            .iter()
            .filter_map(|r| r.as_ref().err())
            .all(|e| *e == "conflict"),
        "{replies:?}"
    );
    assert_eq!(status(&dir).count, 1);
}

#[tokio::test]
async fn every_root_matches_kernel_including_odd_trees_and_restart() {
    let tmp = tempfile::tempdir().unwrap();
    let dir = tmp.path().join("paper");
    let kernel = InMemoryAuditLedger::new();
    for n in 1..=13 {
        let t = ticket(n, "SOL", Side::Buy, kernel.head().root_hash);
        let reply = handle(&dir, Command::Decline(t), &clock()).unwrap();
        let file = dir.join(format!("paper-{n:08}.json"));
        let segment: store::Segment = serde_json::from_slice(&fs::read(file).unwrap()).unwrap();
        let receipt = kernel.append(segment.entry().unwrap()).await.unwrap();
        assert_eq!(reply.root, receipt.tree_head.root_hash);
    }
    assert!(kernel.verify_all().await.unwrap().ok());
    assert_eq!(status(&dir).root, kernel.head().root_hash);
}
