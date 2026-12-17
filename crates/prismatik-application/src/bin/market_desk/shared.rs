//! Operator-authorized, read-only transport and ingestion for the local desks.
//! File paths and policy come from the parent process, never from the web view.

use async_trait::async_trait;
use prismatik_application::ingest::InMemoryAuditLedger;
use prismatik_application::{FileObservationStore, IngestCommand, IngestError, PayloadFetcher};
use prismatik_determinism::{Clock, ContentHash, SystemClock};
use prismatik_market_data::http::{
    HttpMethod, HttpRequest, HttpResponse, HttpTransport, TransportError,
};
use prismatik_market_data::{
    AcquisitionMethod, GcraBudgetGovernor, GovernorQuota, IngestManifestId, PayloadRetention,
    PriorityClass, RedistributionPolicy, RetrievalAttemptId, SourceId, SourcePolicy,
    SourcePolicyVersion,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::io::{self, BufRead, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::Duration;
use time::OffsetDateTime;

const POLICY_ERROR: &str = "A valid operator-reviewed source policy is required.";
const STORE_ERROR: &str = "Local observation storage unavailable.";
const MAX_BODY: usize = 1024 * 1024;
const MAX_LINE: usize = 512;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Review {
    source_id: String,
    version: u32,
    acquisition: AcquisitionMethod,
    retention: PayloadRetention,
    redistribution: RedistributionPolicy,
    terms_owner: String,
    review_reference: String,
    #[serde(with = "time::serde::rfc3339")]
    reviewed_at: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    valid_from: OffsetDateTime,
    #[serde(with = "time::serde::rfc3339")]
    valid_until: OffsetDateTime,
}

fn load_policy(
    file: &Path,
    source: &str,
    now: OffsetDateTime,
) -> Result<SourcePolicy, &'static str> {
    const LIMIT: u64 = 8192;
    if !file.is_absolute() || !file.is_file() {
        return Err(POLICY_ERROR);
    }
    let mut buf = Vec::new();
    std::fs::File::open(file)
        .map_err(|_| POLICY_ERROR)?
        .take(LIMIT + 1)
        .read_to_end(&mut buf)
        .map_err(|_| POLICY_ERROR)?;
    if buf.len() > LIMIT as usize {
        return Err(POLICY_ERROR);
    }
    let review: Review = serde_json::from_slice(&buf).map_err(|_| POLICY_ERROR)?;
    if review.source_id != source
        || review.acquisition != AcquisitionMethod::Api
        || review.retention != PayloadRetention::MetadataOnly
        || review.redistribution != RedistributionPolicy::Prohibited
    {
        return Err(POLICY_ERROR);
    }
    let policy = SourcePolicy::new(
        SourceId::new(source).map_err(|_| POLICY_ERROR)?,
        SourcePolicyVersion::new(review.version).map_err(|_| POLICY_ERROR)?,
        [review.acquisition],
        review.retention,
        review.redistribution,
        [],
        review.terms_owner,
        review.reviewed_at,
        review.valid_from,
        review.valid_until,
        review.review_reference,
    )
    .map_err(|_| POLICY_ERROR)?;
    policy
        .authorize_acquisition(AcquisitionMethod::Api, now)
        .map_err(|_| POLICY_ERROR)?;
    Ok(policy)
}

fn absolute_env(key: &str) -> Option<PathBuf> {
    std::env::var_os(key)
        .map(PathBuf::from)
        .filter(|path| path.is_absolute())
}

struct DirectGet {
    client: reqwest::Client,
    origin: &'static str,
    allowed_paths: &'static [&'static str],
}

impl DirectGet {
    fn url(&self, request: &HttpRequest) -> Result<reqwest::Url, TransportError> {
        let denied = || TransportError::Io("Unexpected market request".into());
        if request.method != HttpMethod::Get
            || !request.query.is_empty()
            || request.headers.keys().any(|key| {
                self.origin != "https://data.alpaca.markets"
                    || !matches!(key.as_str(), "APCA-API-KEY-ID" | "APCA-API-SECRET-KEY")
            })
            || !request.path.starts_with('/')
            || request.path.starts_with("//")
        {
            return Err(denied());
        }
        let url = reqwest::Url::parse(&format!("{}{}", self.origin, request.path))
            .map_err(|_| denied())?;
        if url.scheme() != "https"
            || url.origin().ascii_serialization() != self.origin
            || url.fragment().is_some()
            || !self.allowed_paths.contains(&url.path())
        {
            return Err(denied());
        }
        Ok(url)
    }
}

#[async_trait]
impl HttpTransport for DirectGet {
    async fn execute(&self, request: &HttpRequest) -> Result<HttpResponse, TransportError> {
        let unavailable = || TransportError::Io("Provider unavailable".into());
        let malformed = || TransportError::Decode("Invalid provider response".into());
        let mut get = self.client.get(self.url(request)?);
        for (name, value) in &request.headers {
            let mut header =
                reqwest::header::HeaderValue::from_str(value).map_err(|_| unavailable())?;
            header.set_sensitive(true);
            get = get.header(name, header);
        }
        let mut response = get.send().await.map_err(|_| unavailable())?;
        let status = response.status().as_u16();
        let mut raw = Vec::new();
        if status == 200 {
            // Kraken's full directory is substantially larger than ticker
            // and OHLC replies. No other endpoint receives this allowance.
            let limit = if self.origin == "https://api.kraken.com"
                && request.path == "/0/public/AssetPairs"
            {
                8 * MAX_BODY
            } else {
                MAX_BODY
            };
            if response
                .content_length()
                .is_some_and(|size| size > limit as u64)
            {
                return Err(malformed());
            }
            while let Some(chunk) = response.chunk().await.map_err(|_| unavailable())? {
                if chunk.len() > limit - raw.len() {
                    return Err(malformed());
                }
                raw.extend_from_slice(&chunk);
            }
        }
        Ok(HttpResponse {
            status,
            headers: Default::default(),
            body: String::from_utf8(raw).map_err(|_| malformed())?,
        })
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Evidence {
    pub path: String,
    pub observed_at: i64,
    pub hash: String,
}

pub struct Bridge {
    pub clock: Arc<dyn Clock>,
    pub transport: Arc<dyn HttpTransport>,
    policy_path: PathBuf,
    source: &'static str,
    origin: &'static str,
    ingest: IngestCommand,
}

impl Bridge {
    pub fn new(
        policy_env: &'static str,
        source: &'static str,
        origin: &'static str,
        allowed_paths: &'static [&'static str],
    ) -> Result<Self, &'static str> {
        if std::env::var_os("PRISMATIK_OFFLINE").is_some_and(|v| v != "0") {
            return Err("Market data is disabled in offline mode.");
        }
        let clock: Arc<dyn Clock> = Arc::new(SystemClock::new());
        let policy_path = absolute_env(policy_env).ok_or(POLICY_ERROR)?;
        let root = absolute_env("PRISMATIK_MARKET_STORE").ok_or(STORE_ERROR)?;
        let mut client = reqwest::Client::builder();
        if origin == "https://data.alpaca.markets" {
            // The separately authorized relay can outlive the desktop.
            // Keep the governor alive without holding idle provider sockets.
            client = client.pool_max_idle_per_host(0);
        }
        let transport = Arc::new(DirectGet {
            client: client
                .no_proxy()
                .https_only(true)
                .redirect(reqwest::redirect::Policy::none())
                .retry(reqwest::retry::never())
                .connect_timeout(Duration::from_secs(4))
                .timeout(Duration::from_secs(8))
                .user_agent("PRISMATIK/0.1 market-desk")
                .build()
                .map_err(|_| "Market transport unavailable.")?,
            origin,
            allowed_paths,
        });
        Self::open(clock, transport, policy_path, source, origin, &root)
    }

    pub(super) fn open(
        clock: Arc<dyn Clock>,
        transport: Arc<dyn HttpTransport>,
        policy_path: PathBuf,
        source: &'static str,
        origin: &'static str,
        root: &Path,
    ) -> Result<Self, &'static str> {
        load_policy(&policy_path, source, clock.now())?;
        let store = FileObservationStore::open(root.join(source)).map_err(|_| STORE_ERROR)?;
        // Two GETs per snapshot. No automatic retries or background polling.
        let quota = GovernorQuota {
            burst: 2,
            per_period_cells: 1,
            per_period_secs: 1,
        };
        let governor = GcraBudgetGovernor::new(quota, quota, clock.clone());
        let ingest = IngestCommand::new(
            clock.clone(),
            Arc::new(governor),
            Arc::new(store),
            Arc::new(InMemoryAuditLedger::new()),
        );
        Ok(Self {
            clock,
            transport,
            policy_path,
            source,
            origin,
            ingest,
        })
    }

    pub fn policy(&self) -> Result<SourcePolicy, &'static str> {
        load_policy(&self.policy_path, self.source, self.clock.now())
    }

    pub async fn ingest(
        &self,
        policy: &SourcePolicy,
        path: &str,
        fetcher: &dyn PayloadFetcher,
    ) -> Result<Evidence, &'static str> {
        // Detect revocation and changes between the two requests of a snapshot.
        if self.policy()? != *policy {
            return Err(POLICY_ERROR);
        }
        let uri = format!("{}{}", self.origin, path);
        let manifest = serde_json::to_vec(&(env!("CARGO_PKG_VERSION"), policy, &uri))
            .map_err(|_| POLICY_ERROR)?;
        let manifest_id =
            IngestManifestId::from_bytes(ContentHash::from_bytes(&manifest).as_bytes());
        let attempt = format!(
            "{}:{}:{}",
            manifest_id,
            self.clock.now().unix_timestamp_nanos(),
            self.clock.monotonic_nanos()
        );
        let attempt_id =
            RetrievalAttemptId::from_bytes(ContentHash::from_bytes(attempt.as_bytes()).as_bytes());
        let outcome = self
            .ingest
            .execute(
                fetcher,
                policy.source_id().clone(),
                policy.version(),
                AcquisitionMethod::Api,
                PriorityClass::Interactive,
                policy,
                attempt_id,
                manifest_id,
                &uri,
            )
            .await
            .map_err(|e| match e {
                IngestError::Deferred { .. } => "Request budget exhausted. Retry shortly.",
                IngestError::Policy(_) => POLICY_ERROR,
                IngestError::Transport(TransportError::Decode(_)) => {
                    "Provider returned invalid, incomplete or stale data."
                },
                IngestError::Transport(_) => "Provider unavailable or request rejected.",
                IngestError::Store(_) | IngestError::Audit(_) => STORE_ERROR,
            })?;
        // A review revoked while HTTP was in flight must not reach the UI.
        if self.policy()? != *policy {
            return Err(POLICY_ERROR);
        }
        Ok(Evidence {
            path: path.into(),
            observed_at: (outcome.observation_time.unix_timestamp_nanos() / 1_000_000) as i64,
            hash: hex::encode(outcome.payload_hash.as_slice()),
        })
    }
}

/// Process one bounded local request per line. Do not emit logs or raw errors on stdout.
pub fn serve(mut handle: impl FnMut(&[u8]) -> Result<Value, &'static str>) -> io::Result<()> {
    let mut input = io::stdin().lock();
    let mut output = io::stdout().lock();
    let mut line = Vec::with_capacity(MAX_LINE);
    loop {
        line.clear();
        let len = input
            .by_ref()
            .take(MAX_LINE as u64 + 1)
            .read_until(b'\n', &mut line)?;
        if len == 0 {
            return Ok(());
        }
        let result = if len > MAX_LINE {
            if !line.ends_with(b"\n") {
                input.skip_until(b'\n')?;
            }
            Err("Market request too large.")
        } else {
            handle(&line)
        };
        let reply = result.unwrap_or_else(|error| json!({"error": error}));
        serde_json::to_writer(&mut output, &reply)?;
        output.write_all(b"\n")?;
        output.flush()?;
    }
}
