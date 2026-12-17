//! The trusted bridge selects and hashes the evidence. The paper ledger
//! verifies scope, deadlines and attribution without receiving article text.
use super::{hash_text, valid_model, Metadata, MAX_SAFE};
use serde::{Deserialize, Serialize};
use std::collections::BTreeSet;

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Inference {
    model: String,
    prompt_hash: String,
    response_hash: String,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Observation {
    hash: String,
    observed_at: i64,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(deny_unknown_fields)]
struct Source {
    id: String,
    #[serde(flatten)]
    observation: Observation,
}

#[derive(Clone, Debug, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct Review {
    verdict: String,
    rationale: String,
    #[serde(flatten)]
    inference: Inference,
    evidence_hash: String,
    pub(super) reviewed_at: i64,
    pub(super) valid_until: i64,
    sources: Vec<Source>,
}

impl Review {
    pub(super) fn current(&self, at: i64) -> bool {
        (self.reviewed_at..self.valid_until).contains(&at)
    }

    pub(super) fn valid_for(&self, ticket: &Metadata) -> bool {
        let inference = &self.inference;
        if self.verdict != "clear"
            || !matches!(
                self.rationale.as_str(),
                "routine_coverage" | "mixed_activity"
            )
            || !valid_model(&inference.model)
            || !hash_text(&inference.prompt_hash)
            || !hash_text(&inference.response_hash)
            || !hash_text(&self.evidence_hash)
            || !(ticket.observed_at..self.valid_until).contains(&self.reviewed_at)
            || self.valid_until > ticket.expires_at
            || !(1..=11).contains(&self.sources.len())
        {
            return false;
        }
        match (ticket.source.as_str(), &ticket.decision) {
            ("logic", None) => {},
            ("openai", Some(d))
                if d.model == inference.model
                    && d.prompt_hash == inference.prompt_hash
                    && d.response_hash == inference.response_hash => {},
            _ => return false,
        }

        let stock = ticket.scale() == Ok(1);
        let mut seen = BTreeSet::new();
        let mut primary = false;
        for source in &self.sources {
            let id = source.id.as_str();
            let (is_primary, minutes) = match id {
                "openai-web" => (true, 10),
                "gdelt" if ticket.symbol == "BTC" => (true, 20),
                "finnhub-crypto" if !stock => (true, 15),
                "finnhub-news" if stock => (true, 15),
                "gdelt-us-stocks" if stock => (true, 20),
                "gdelt-us-jobs" | "gdelt-us-prices" | "gdelt-us-energy" | "gdelt-us-trade"
                | "gdelt-us-tech" | "gdelt-us-weather"
                    if stock =>
                {
                    (false, 20)
                },
                "sec-filings" if ticket.symbol == "AAPL" => (false, 20),
                "bls-cpi" => (false, 20),
                _ => return false,
            };
            let observation = &source.observation;
            if !seen.insert(id)
                || !hash_text(&observation.hash)
                || !(1..=MAX_SAFE).contains(&observation.observed_at)
                || observation.observed_at > ticket.observed_at
                || self.valid_until > observation.observed_at + minutes * 60_000
            {
                return false;
            }
            primary |= is_primary;
        }
        primary
    }
}
