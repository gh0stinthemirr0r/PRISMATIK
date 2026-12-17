//! FRED macroeconomic-series adapter with vintage metadata.

use crate::http::{HttpMethod, HttpRequest, HttpTransport, TransportError};
use crate::provider::{
    Capability, Entitlement, EntitlementSet, Provider, ProviderCapabilities, ProviderHealth,
};
use crate::request::{CostUnits, ProviderRequest};
use crate::types::MacroSeriesPoint;
use async_trait::async_trait;
use prismatik_domain::ProviderId;
use serde::Deserialize;
use std::collections::{BTreeMap, BTreeSet};
use std::sync::Arc;
use thiserror::Error;
use time::{macros::format_description, Date};

/// FRED adapter errors.
#[derive(Debug, Error)]
pub enum FredError {
    /// HTTP transport failed.
    #[error(transparent)]
    Transport(#[from] TransportError),
    /// FRED returned an unsuccessful response.
    #[error("FRED returned status {0}")]
    Status(u16),
    /// Response decoding failed.
    #[error("FRED decode: {0}")]
    Decode(String),
}

/// FRED series adapter.
pub struct FredAdapter {
    transport: Arc<dyn HttpTransport>,
    api_key: String,
    entitlements: EntitlementSet,
}

impl std::fmt::Debug for FredAdapter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("FredAdapter")
            .field("api_key", &"<redacted>")
            .finish_non_exhaustive()
    }
}

impl FredAdapter {
    /// Construct using an injected HTTP transport and FRED API key.
    pub fn new(transport: Arc<dyn HttpTransport>, api_key: impl Into<String>) -> Self {
        Self {
            transport,
            api_key: api_key.into(),
            entitlements: [Entitlement::Fred].into_iter().collect(),
        }
    }

    /// Fetch the provider's default vintage, unsuitable for historical replay.
    pub async fn observations(&self, series_id: &str) -> Result<Vec<MacroSeriesPoint>, FredError> {
        self.fetch_observations(series_id, None).await
    }

    /// Reconstruct the series for a single inclusive FRED/ALFRED vintage date.
    ///
    /// FRED may clip validity to the requested day. The returned `available_at`
    /// is the provider's reported bound, not proof of the original release time
    /// or a local observation. Ingestion must record the actual retrieval time.
    pub async fn observations_as_of(
        &self,
        series_id: &str,
        as_of: Date,
    ) -> Result<Vec<MacroSeriesPoint>, FredError> {
        self.fetch_observations(series_id, Some(as_of)).await
    }

    async fn fetch_observations(
        &self,
        series_id: &str,
        as_of: Option<Date>,
    ) -> Result<Vec<MacroSeriesPoint>, FredError> {
        let mut query = BTreeMap::new();
        query.insert("series_id".into(), series_id.into());
        query.insert("api_key".into(), self.api_key.clone());
        query.insert("file_type".into(), "json".into());
        if let Some(day) = as_of {
            for key in ["realtime_start", "realtime_end", "observation_end"] {
                query.insert(key.into(), day.to_string());
            }
        }
        let response = self
            .transport
            .execute(&HttpRequest {
                method: HttpMethod::Get,
                path: "/series/observations".into(),
                query,
                headers: BTreeMap::new(),
            })
            .await?;
        if response.status != 200 {
            return Err(FredError::Status(response.status));
        }
        let envelope: FredEnvelope = serde_json::from_str(&response.body)
            .map_err(|error| FredError::Decode(error.to_string()))?;
        if as_of.is_some()
            && (envelope.offset.unwrap_or(0) != 0
                || envelope
                    .count
                    .is_some_and(|count| count != envelope.observations.len()))
        {
            return Err(FredError::Decode("incomplete vintage response".into()));
        }
        let mut dates = BTreeSet::new();
        let mut points = Vec::with_capacity(envelope.observations.len());
        for row in envelope.observations {
            let date = parse_date(&row.date)?;
            let realtime_start = parse_date(&row.realtime_start)?;
            let mut realtime_end = row.realtime_end.as_deref().map(parse_date).transpose()?;
            if let Some(day) = as_of {
                let end =
                    realtime_end.ok_or_else(|| FredError::Decode("missing vintage end".into()))?;
                if end < realtime_start {
                    return Err(FredError::Decode("inverted vintage bounds".into()));
                }
                if date > day || realtime_start > day || end < day {
                    continue;
                }
                if !dates.insert(date) {
                    return Err(FredError::Decode("ambiguous vintage".into()));
                }
                // Never disclose a subsequent revision's boundary to a past view.
                realtime_end = Some(day);
            } else if row.realtime_end.as_deref() == Some("9999-12-31") {
                realtime_end = None;
            }
            points.push(MacroSeriesPoint {
                series_id: series_id.to_string(),
                date,
                value: (row.value != ".").then_some(row.value),
                realtime_start,
                realtime_end,
                available_at: realtime_start,
            });
        }
        Ok(points)
    }
}

#[async_trait]
impl Provider for FredAdapter {
    fn id(&self) -> ProviderId {
        ProviderId::FRED
    }

    fn capabilities(&self) -> ProviderCapabilities {
        [Capability::MacroSeries].into_iter().collect()
    }

    fn entitlements(&self) -> &EntitlementSet {
        &self.entitlements
    }

    fn cost_of(&self, _request: &ProviderRequest) -> CostUnits {
        CostUnits::new(1)
    }

    async fn health(&self) -> ProviderHealth {
        ProviderHealth::healthy()
    }
}

#[derive(Deserialize)]
struct FredEnvelope {
    count: Option<usize>,
    offset: Option<usize>,
    observations: Vec<FredObservation>,
}

#[derive(Deserialize)]
struct FredObservation {
    realtime_start: String,
    realtime_end: Option<String>,
    date: String,
    value: String,
}

fn parse_date(value: &str) -> Result<Date, FredError> {
    Date::parse(value, format_description!("[year]-[month]-[day]"))
        .map_err(|error| FredError::Decode(error.to_string()))
}

/// Built-in Wave 2 FRED cassette.
pub fn demo_cassette_json() -> &'static str {
    include_str!("../../cassettes/fred/demo.json")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CassetteExchange, CassetteTransport};
    use serde_json::json;
    use time::{macros::date, Duration};

    fn cassette() -> CassetteExchange {
        serde_json::from_str::<Vec<CassetteExchange>>(demo_cassette_json())
            .unwrap()
            .remove(0)
    }

    fn adapter(exchange: CassetteExchange) -> FredAdapter {
        FredAdapter::new(Arc::new(CassetteTransport::new(vec![exchange])), "offline")
    }

    #[tokio::test]
    async fn explicit_vintage_bounds_are_opt_in() {
        let defaults = adapter(cassette()).observations("GDP").await.unwrap();
        assert_eq!(defaults.len(), 2);
        assert_eq!(defaults[1].realtime_end, None);
        let mut exchange = cassette();
        for key in ["realtime_start", "realtime_end", "observation_end"] {
            exchange
                .request
                .query
                .insert(key.into(), "2024-05-01".into());
        }
        let fred = adapter(exchange);
        assert!(matches!(
            fred.observations("GDP").await,
            Err(FredError::Transport(_))
        ));
        let points = fred
            .observations_as_of("GDP", date!(2024 - 05 - 01))
            .await
            .unwrap();
        assert_eq!(points.len(), 1);
        assert_eq!(points[0].available_at, date!(2024 - 04 - 25));
        assert_eq!(points[0].realtime_end, Some(date!(2024 - 05 - 01)));
    }

    #[tokio::test]
    async fn ten_thousand_daily_cutoffs_exclude_later_revisions() {
        // Deliberately return the entire synthetic history regardless of query.
        let mut exchange = cassette();
        exchange.response.body = json!({"count": 4, "offset": 0, "observations": [
            {"date":"2000-01-01","realtime_start":"2000-02-01","realtime_end":"2012-02-29","value":"1"},
            {"date":"2000-01-01","realtime_start":"2012-03-01","realtime_end":"2024-02-29","value":"."},
            {"date":"2000-01-01","realtime_start":"2024-03-01","realtime_end":"9999-12-31","value":"3"},
            {"date":"2030-01-01","realtime_start":"2000-01-01","realtime_end":"9999-12-31","value":"99"}
        ]}).to_string();
        let fred = adapter(exchange);
        for n in 0..10_000 {
            let day = date!(2000 - 01 - 01) + Duration::days(n);
            let points = fred.observations_as_of("GDP", day).await.unwrap();
            if day < date!(2000 - 02 - 01) {
                assert!(points.is_empty());
                continue;
            }
            let expected = if day < date!(2012 - 03 - 01) {
                Some("1")
            } else if day < date!(2024 - 03 - 01) {
                None
            } else {
                Some("3")
            };
            assert_eq!(points.len(), 1, "{day}");
            assert_eq!(points[0].value.as_deref(), expected, "{day}");
            assert!(points[0].available_at <= day);
            assert_eq!(points[0].realtime_end, Some(day));
        }
    }

    #[tokio::test]
    async fn ambiguous_invalid_or_incomplete_vintages_fail_closed() {
        let row = json!({"date":"2024-01-01","realtime_start":"2024-04-25","realtime_end":"9999-12-31","value":"1"});
        let mut inverted = row.clone();
        inverted["realtime_end"] = json!("2024-04-24");
        let mut missing = row.clone();
        missing["realtime_end"] = json!(null);
        for body in [
            json!({"observations":[row, row]}),
            json!({"observations":[inverted]}),
            json!({"observations":[missing]}),
            json!({"count":2,"observations":[row]}),
            json!({"offset":1,"observations":[row]}),
        ] {
            let mut exchange = cassette();
            exchange.response.body = body.to_string();
            let result = adapter(exchange)
                .observations_as_of("GDP", date!(2024 - 05 - 01))
                .await;
            assert!(matches!(result, Err(FredError::Decode(_))));
        }
    }
}
