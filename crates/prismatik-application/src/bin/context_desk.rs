//! One explicit, read-only context probe per local NDJSON command. The caller
//! selects a provider, never a host, URL, account, query, header or output field.
#![forbid(unsafe_code)]

#[path = "context_desk/endpoints.rs"]
mod endpoints;
#[path = "context_desk/history.rs"]
mod history;
// Only the policy, GCRA and ingestion bridge are shared. These endpoints need
// credential injection on the wire and a narrower stdio error vocabulary.
#[expect(
    dead_code,
    reason = "Uses Bridge::open with a dedicated transport and wire protocol"
)]
#[path = "market_desk/shared.rs"]
mod shared;
#[cfg(test)]
#[path = "context_desk/tests.rs"]
mod tests;
#[path = "context_desk/transport.rs"]
mod transport;

use async_trait::async_trait;
use prismatik_application::{ingest::FetchedPayload, PayloadFetcher};
use prismatik_determinism::SystemClock;
use prismatik_domain::ProviderId;
use prismatik_market_data::http::{HttpMethod, HttpRequest, TransportError};
use prismatik_market_data::{
    CostUnits, EndpointId, Entitlement, EntitlementSet, HealthStatus, Provider,
    ProviderCapabilities, ProviderHealth, ProviderRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use shared::Bridge;
use std::collections::BTreeMap;
use std::io::{self, BufRead, Read, Write};
use std::path::PathBuf;
use std::sync::{Arc, OnceLock};
use time::{
    format_description::well_known::Rfc3339, macros::format_description, Date, OffsetDateTime,
};

#[derive(Clone, Copy)]
enum Auth {
    None,
    Header(&'static str),
    Query(&'static str),
    UserAgent,
}

#[derive(Clone, Copy)]
struct Spec {
    id: &'static str,
    origin: &'static str,
    path: &'static str,
    auth: Auth,
}

// Share transport limits and provider identity, never a reviewed source ID.
const GDELT_SOURCES: [&str; 8] = [
    "gdelt",
    "gdelt-us-stocks",
    "gdelt-us-jobs",
    "gdelt-us-prices",
    "gdelt-us-energy",
    "gdelt-us-tech",
    "gdelt-us-trade",
    "gdelt-us-weather",
];

impl Spec {
    fn gdelt(self) -> bool {
        endpoints::gdelt_base(self.id).is_some_and(|base| GDELT_SOURCES.contains(&base))
    }

    fn env_prefix(self) -> String {
        format!(
            "PRISMATIK_{}",
            self.id.replace('-', "_").to_ascii_uppercase()
        )
    }
}

struct Metric {
    metric: &'static str,
    value: f64,
    unit: &'static str,
    as_of: Option<String>,
    coverage: Option<Coverage>,
}

#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
struct Coverage {
    total: u64,
    prior_hits: u64,
    prior_total: u64,
    bins: u32,
    minutes: u32,
}

impl Metric {
    fn valid(&self, provider: &str, now: OffsetDateTime) -> bool {
        const MAX_SAFE: u64 = 9_007_199_254_740_991;
        if let Some(c) = self.coverage {
            if !GDELT_SOURCES.contains(&provider)
                || !(1..=MAX_SAFE).contains(&c.total)
                || !(2..=95).contains(&c.bins)
                || c.minutes != 15
                || !(u64::from(c.bins)..=MAX_SAFE).contains(&c.prior_total)
                || c.prior_hits > c.prior_total
                || self.value.fract() != 0.0
                || !(0.0..=c.total as f64).contains(&self.value)
                || !self
                    .as_of
                    .as_deref()
                    .and_then(|s| OffsetDateTime::parse(s, &Rfc3339).ok())
                    .is_some_and(|start| {
                        now - start >= time::Duration::minutes(i64::from(c.minutes))
                    })
            {
                return false;
            }
        }
        self.value.is_finite()
            && self.value.abs() <= MAX_SAFE as f64
            && self.as_of.as_ref().is_none_or(|s| match s.len() {
                10 => Date::parse(s, format_description!("[year]-[month]-[day]"))
                    .is_ok_and(|date| date <= now.date()),
                20 if s.ends_with('Z') => {
                    OffsetDateTime::parse(s, &Rfc3339).is_ok_and(|t| t <= now)
                },
                _ => false,
            })
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
enum Failure {
    Policy,
    Credentials,
    Data,
    Busy,
    Unavailable,
    Denied,
    Timeout,
    Network,
    Upstream,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
struct ProbeFailure {
    error: Failure,
    #[serde(skip_serializing_if = "Option::is_none")]
    retry_after: Option<u32>,
}

impl From<Failure> for ProbeFailure {
    fn from(error: Failure) -> Self {
        Self {
            error,
            retry_after: None,
        }
    }
}

fn ingest_error(e: &str) -> Failure {
    // Immutable shared bridge returns static, already sanitized messages.
    match e {
        "A valid operator-reviewed source policy is required." => Failure::Policy,
        "Request budget exhausted. Retry shortly." => Failure::Busy,
        "Provider returned invalid, incomplete or stale data." => Failure::Data,
        _ => Failure::Unavailable,
    }
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input {
    provider: String,
}

fn selection(line: &[u8]) -> Result<Spec, Failure> {
    if line.iter().find(|b| !b.is_ascii_whitespace()) != Some(&b'{') {
        return Err(Failure::Denied);
    }
    let input: Input = serde_json::from_slice(line).map_err(|_| Failure::Denied)?;
    endpoints::spec(&input.provider).ok_or(Failure::Denied)
}

fn local_path(key: &str) -> Option<PathBuf> {
    let path = PathBuf::from(std::env::var_os(key)?);
    if !path.is_absolute() || path.to_string_lossy().starts_with("//") {
        return None;
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(std::path::Component::Prefix(p))
        if matches!(p.kind(), std::path::Prefix::Disk(_)))
    {
        return None;
    }
    Some(path)
}

type Record = fn(&str, i64, &str, Vec<endpoints::HistoryBin>) -> Result<(), Failure>;

struct ContextProvider {
    spec: Spec,
    id: ProviderId,
    entitlements: EntitlementSet,
    bridge: Bridge,
    health: ProviderHealth,
    record: Record,
}

impl ContextProvider {
    fn open(spec: Spec) -> Result<Self, Failure> {
        let prefix = spec.env_prefix();
        let policy = local_path(&format!("{prefix}_POLICY")).ok_or(Failure::Policy)?;
        let store = local_path("PRISMATIK_MARKET_STORE").ok_or(Failure::Unavailable)?;
        let key = match spec.auth {
            Auth::None => None,
            _ => std::env::var(format!("{prefix}_KEY")).ok(),
        };
        let transport = transport::FixedGet::new(spec, key)?;
        let bridge = Bridge::open(
            Arc::new(SystemClock::new()),
            Arc::new(transport),
            policy,
            spec.id,
            spec.origin,
            &store,
        )
        .map_err(ingest_error)?;
        Self::new(spec, bridge, history::record)
    }

    fn new(spec: Spec, bridge: Bridge, record: Record) -> Result<Self, Failure> {
        // Unregistered provider IDs are local to these fixed probes.
        let (id, grant) = match spec.id {
            "coingecko" => (ProviderId::COINGECKO, Some(Entitlement::CoinGeckoDemo)),
            "coinbase" => (ProviderId(12), None),
            "alpha-vantage" => (ProviderId(13), None),
            "finnhub" | "finnhub-news" | "finnhub-crypto" => {
                (ProviderId::FINNHUB, Some(Entitlement::Finnhub))
            },
            "fred" => (ProviderId::FRED, Some(Entitlement::Fred)),
            "bls-cpi" => (ProviderId(15), None),
            "sec-edgar" | "sec-filings" => (ProviderId::SEC_EDGAR, Some(Entitlement::SecEdgar)),
            "cftc" => (ProviderId::CFTC, Some(Entitlement::CftcPublic)),
            _ if spec.gdelt() => (ProviderId(14), None),
            _ => return Err(Failure::Denied),
        };
        Ok(Self {
            spec,
            id,
            bridge,
            record,
            entitlements: grant.into_iter().collect(),
            health: ProviderHealth {
                status: HealthStatus::Degraded,
                ..ProviderHealth::default()
            },
        })
    }

    async fn probe(&mut self) -> Result<Value, ProbeFailure> {
        let result = self.reading().await;
        let now = self.bridge.clock.now();
        if let Err(failure) = &result {
            self.health.last_failure = Some(now);
            self.health.status = if failure.error == Failure::Busy {
                HealthStatus::Degraded
            } else {
                HealthStatus::Unhealthy
            };
            self.health.consecutive_failures = self.health.consecutive_failures.saturating_add(1);
        } else {
            self.health.last_success = Some(now);
            self.health.status = HealthStatus::Healthy;
            self.health.consecutive_failures = 0;
        }
        result
    }

    async fn reading(&self) -> Result<Value, ProbeFailure> {
        let policy = self.bridge.policy().map_err(ingest_error)?;
        let request = ProviderRequest {
            provider: self.id(),
            endpoint: EndpointId(self.spec.id.into()),
            query_key: self.spec.path.into(),
        };
        if self.cost_of(&request) != CostUnits(1) || policy.source_id().as_str() != self.spec.id {
            return Err(Failure::Denied.into());
        }
        let fetch = Fetch {
            provider: self,
            output: OnceLock::new(),
        };
        let result = self
            .bridge
            .ingest(&policy, &request.query_key, &fetch)
            .await;
        let output = fetch.output.into_inner();
        match (result, output) {
            (Ok(evidence), Some(Ok(Reading { metric, bins }))) => {
                // Only an ingested observation whose policy was re-verified may
                // contribute derived counts. The history sink checks its own grant.
                if let Some(bins) = bins {
                    (self.record)(self.spec.id, evidence.observed_at, &evidence.hash, bins)?;
                }
                let mut reply = json!({
                    "provider": self.spec.id, "observedAt": evidence.observed_at, "hash": evidence.hash,
                    "metric": metric.metric, "value": metric.value, "unit": metric.unit,
                });
                if let Some(date) = metric.as_of {
                    reply["asOf"] = date.into();
                }
                if let Some(coverage) = metric.coverage {
                    reply["coverage"] = json!(coverage);
                }
                Ok(reply)
            },
            (result, output) => {
                let failure = output
                    .and_then(Result::err)
                    .or_else(|| result.err().map(|e| ingest_error(e).into()))
                    .unwrap_or_else(|| Failure::Unavailable.into());
                Err(failure)
            },
        }
    }
}

#[async_trait]
impl Provider for ContextProvider {
    fn id(&self) -> ProviderId {
        self.id
    }
    // A numeric probe grants no general quote, filing, search or series access.
    fn capabilities(&self) -> ProviderCapabilities {
        ProviderCapabilities::new()
    }
    fn entitlements(&self) -> &EntitlementSet {
        &self.entitlements
    }
    fn cost_of(&self, request: &ProviderRequest) -> CostUnits {
        if request.provider == self.id
            && request.endpoint.0 == self.spec.id
            && request.query_key == self.spec.path
        {
            CostUnits(1)
        } else {
            CostUnits(u32::MAX)
        }
    }
    async fn health(&self) -> ProviderHealth {
        self.health.clone()
    }
}

struct Reading {
    metric: Metric,
    bins: Option<Vec<endpoints::HistoryBin>>,
}

impl Reading {
    fn decode(spec: Spec, body: &str, now: OffsetDateTime) -> Result<Self, Failure> {
        let metric = endpoints::decode(spec.id, body, now)
            .filter(|m| m.valid(spec.id, now))
            .ok_or(Failure::Data)?;
        // Both projections use the identical response and clock boundary.
        let bins = if spec.gdelt() {
            Some(endpoints::history_bins(spec.id, body, now).ok_or(Failure::Data)?)
        } else {
            None
        };
        Ok(Self { metric, bins })
    }
}

struct Fetch<'a> {
    provider: &'a ContextProvider,
    output: OnceLock<Result<Reading, ProbeFailure>>,
}

#[async_trait]
impl PayloadFetcher for Fetch<'_> {
    async fn fetch(&self) -> Result<FetchedPayload, TransportError> {
        let spec = self.provider.spec;
        let response = self
            .provider
            .bridge
            .transport
            .execute(&HttpRequest {
                method: HttpMethod::Get,
                path: spec.path.into(),
                query: Default::default(),
                headers: Default::default(),
            })
            .await
            .inspect_err(|error| {
                let _ = self.output.set(Err(transport::failure(error).into()));
            })?;
        let now = self.provider.bridge.clock.now();
        let output = match response.status {
            200 => Reading::decode(spec, &response.body, now),
            401 | 403 if !matches!(spec.auth, Auth::None) => Err(Failure::Credentials),
            403 | 451 => Err(Failure::Denied),
            408 => Err(Failure::Timeout),
            429 => Err(Failure::Busy),
            500..=599 => Err(Failure::Upstream),
            _ => Err(Failure::Unavailable),
        }
        .map_err(|error| ProbeFailure {
            error,
            retry_after: transport::retry_after(spec, &response, now),
        });
        // Dates without a time describe a reporting period, not a known instant.
        let event_time = output
            .as_ref()
            .ok()
            .and_then(|r| r.metric.as_of.as_ref())
            .and_then(|date| OffsetDateTime::parse(date, &Rfc3339).ok());
        let valid = output.is_ok();
        if self.output.set(output).is_err() || !valid {
            return Err(TransportError::Decode("Invalid context response".into()));
        }
        Ok(FetchedPayload {
            bytes: response.body.into_bytes(),
            media_type: "application/json".into(),
            event_time,
            publication_time: None,
            publisher_record_id: None,
        })
    }
}

fn emit(mut output: impl Write, result: Result<Value, ProbeFailure>) -> io::Result<()> {
    match result {
        Ok(value) => serde_json::to_writer(&mut output, &value)?,
        Err(error) => serde_json::to_writer(&mut output, &error)?,
    }
    output.write_all(b"\n")?;
    output.flush()
}

fn serve(
    mut input: impl BufRead,
    mut output: impl Write,
    mut probe: impl FnMut(Spec) -> Result<Value, ProbeFailure>,
) -> io::Result<()> {
    const MAX: usize = 512;
    let mut line = Vec::with_capacity(MAX);
    loop {
        line.clear();
        let len = input
            .by_ref()
            .take(MAX as u64 + 1)
            .read_until(b'\n', &mut line)?;
        if len == 0 {
            return Ok(());
        }
        let result = if len > MAX {
            if !line.ends_with(b"\n") {
                input.skip_until(b'\n')?;
            }
            Err(Failure::Denied.into())
        } else {
            selection(&line)
                .map_err(ProbeFailure::from)
                .and_then(&mut probe)
        };
        emit(&mut output, result)?;
    }
}

fn main() -> io::Result<()> {
    let mut args = std::env::args_os().skip(1);
    if let Some(flag) = args.next() {
        let result = if flag == "--history" && args.next().is_none() {
            history::read()
        } else {
            Err(Failure::Denied)
        };
        return emit(io::stdout().lock(), result.map_err(ProbeFailure::from));
    }
    let runtime = tokio::runtime::Builder::new_current_thread()
        .enable_all()
        .build()?;
    let mut providers = BTreeMap::new();
    serve(io::stdin().lock(), io::stdout().lock(), |spec| {
        if std::env::var_os("PRISMATIK_OFFLINE").is_some_and(|v| v != "0") {
            return Err(Failure::Denied.into());
        }
        let provider = match providers.entry(spec.id) {
            std::collections::btree_map::Entry::Vacant(slot) => {
                slot.insert(ContextProvider::open(spec)?)
            },
            std::collections::btree_map::Entry::Occupied(slot) => slot.into_mut(),
        };
        runtime.block_on(provider.probe())
    })
}
