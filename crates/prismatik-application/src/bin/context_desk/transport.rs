//! Credentials enter the HTTP request here, after policy and quota admission.
//! Neither reqwest errors (which can contain URLs) nor bodies enter diagnostics.

use super::{Auth, Failure, Spec};
use async_trait::async_trait;
use prismatik_market_data::http::{
    HttpMethod, HttpRequest, HttpResponse, HttpTransport, TransportError,
};
use reqwest::{header::HeaderValue, Client, Request, Url};
use std::time::Duration;
use time::{macros::format_description, OffsetDateTime, PrimitiveDateTime};

const MAX_BODY: usize = 1_048_576;
const TIMEOUT: &str = "Context request timed out";
const DENIED: &str = "Invalid fixed request";
const MAX_RETRY_SECS: u32 = 86_400;

// RFC 9110 §10.2.3 specifies one or more decimal digits. Overflow cannot
// turn a long provider pause into a shorter local default. Keep checking
// every character after reaching the protocol's one-day ceiling.
fn delay_seconds(raw: &str) -> Option<u32> {
    if raw.is_empty() {
        return None;
    }
    raw.bytes().try_fold(0_u32, |n, b| {
        b.is_ascii_digit()
            .then(|| (n * 10 + u32::from(b - b'0')).min(MAX_RETRY_SECS))
    })
}

// Only this bounded integer crosses the local protocol. For HTTP dates use
// the injected observation clock, never the server's own Date header.
pub(super) fn retry_after(spec: Spec, response: &HttpResponse, now: OffsetDateTime) -> Option<u32> {
    if !spec.gdelt() || !matches!(response.status, 429 | 503) {
        return None;
    }
    let raw = response.headers.get("retry-after")?.trim();
    if let Some(seconds) = delay_seconds(raw) {
        return Some(seconds);
    }
    let format = format_description!(
        "[weekday repr:short], [day] [month repr:short] [year] [hour]:[minute]:[second] GMT"
    );
    let at = PrimitiveDateTime::parse(raw, format).ok()?.assume_utc();
    if at.format(format).ok()? != raw {
        return None;
    }
    // The timestamp is second-aligned. Subtracting floored seconds
    // conservatively rounds up when the local clock has a fraction.
    let seconds = u64::try_from(at.unix_timestamp() - now.unix_timestamp()).ok()?;
    Some(seconds.min(u64::from(MAX_RETRY_SECS)) as u32)
}

// The shared transport port exposes only I/O and decoding failures. Assign
// fixed tags at the boundary, before dropping the potentially sensitive URL.
fn wire_error(error: reqwest::Error) -> TransportError {
    if error.is_timeout() {
        TransportError::Io(TIMEOUT.into())
    } else if error.is_decode() {
        TransportError::Decode("Invalid context response".into())
    } else {
        TransportError::Io("Context network failure".into())
    }
}

pub(super) fn failure(error: &TransportError) -> Failure {
    match error {
        TransportError::Io(tag) if tag == TIMEOUT => Failure::Timeout,
        TransportError::Io(tag) if tag == DENIED => Failure::Denied,
        TransportError::Io(_) => Failure::Network,
        TransportError::Offline { .. } => Failure::Denied,
        TransportError::Decode(_) => Failure::Data,
    }
}

pub(super) struct FixedGet {
    client: Client,
    spec: Spec,
    credential: Option<String>,
}

fn user_agent(value: &str) -> Option<String> {
    const PRODUCT: &str = "Mythos-PRISMATIK/0.1";
    if !value.bytes().all(|b| b == b' ' || b.is_ascii_graphic()) || value.trim() != value {
        return None;
    }
    let (name, host) = value.split_ascii_whitespace().last()?.split_once('@')?;
    if name.is_empty()
        || host.contains('@')
        || !host.contains('.')
        || host.starts_with('.')
        || host.ends_with('.')
    {
        return None;
    }
    Some(if value.starts_with("Mythos-PRISMATIK/0.1 ") {
        value.to_owned()
    } else {
        format!("{PRODUCT} {value}")
    })
}

fn timeouts(spec: Spec) -> (u64, u64) {
    // Aggregate news queries may take longer than a spot quote. Keep a
    // single request within the bridge's 20s deadline, without retries.
    if spec.gdelt() {
        (11, 17)
    } else {
        (4, 9)
    }
}

impl FixedGet {
    pub(super) fn new(spec: Spec, key: Option<String>) -> Result<Self, Failure> {
        let key = key.filter(|v| (1..=256).contains(&v.len()));
        let credential = match spec.auth {
            Auth::None => None,
            Auth::UserAgent => Some(
                key.as_deref()
                    .and_then(user_agent)
                    .ok_or(Failure::Credentials)?,
            ),
            _ => Some(
                key.filter(|v| v.bytes().all(|b| b.is_ascii_graphic()))
                    .ok_or(Failure::Credentials)?,
            ),
        };
        let (connect, total) = timeouts(spec);
        let client = Client::builder()
            .no_proxy()
            .https_only(true)
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            // Retire idle connections well before the next scheduled sweep.
            .pool_idle_timeout(Duration::from_secs(20))
            .pool_max_idle_per_host(1)
            .connect_timeout(Duration::from_secs(connect))
            .timeout(Duration::from_secs(total))
            .build()
            .map_err(|_| Failure::Unavailable)?;
        Ok(Self {
            client,
            spec,
            credential,
        })
    }

    fn request(&self, req: &HttpRequest) -> Result<Request, TransportError> {
        let denied = || TransportError::Io(DENIED.into());
        if req.method != HttpMethod::Get
            || !req.headers.is_empty()
            || !req.query.is_empty()
            || req.path != self.spec.path
            || !req.path.starts_with('/')
            || req.path.starts_with("//")
            || req.path.contains('\\')
            || req.path.chars().any(char::is_whitespace)
        {
            return Err(denied());
        }
        let mut url =
            Url::parse(&format!("{}{}", self.spec.origin, self.spec.path)).map_err(|_| denied())?;
        if url.scheme() != "https"
            || url.origin().ascii_serialization() != self.spec.origin
            || !url.username().is_empty()
            || url.password().is_some()
            || url.fragment().is_some()
        {
            return Err(denied());
        }
        let key = || self.credential.as_deref().ok_or_else(denied);
        if let Auth::Query(name) = self.spec.auth {
            if url.query_pairs().any(|(q, _)| q.eq_ignore_ascii_case(name)) {
                return Err(denied());
            }
            url.query_pairs_mut().append_pair(name, key()?);
        }
        let mut builder = self.client.get(url).header("accept", "application/json");
        if !matches!(self.spec.auth, Auth::UserAgent) {
            builder = builder.header("user-agent", "PRISMATIK/0.1 context-desk");
        }
        let secret = match self.spec.auth {
            Auth::Header(name) => Some(name),
            Auth::UserAgent => Some("user-agent"),
            _ => None,
        };
        if let Some(name) = secret {
            let mut value = HeaderValue::from_str(key()?).map_err(|_| denied())?;
            value.set_sensitive(true);
            builder = builder.header(name, value);
        }
        builder.build().map_err(|_| denied())
    }
}

#[async_trait]
impl HttpTransport for FixedGet {
    async fn execute(&self, req: &HttpRequest) -> Result<HttpResponse, TransportError> {
        let invalid = || TransportError::Decode("Invalid context response".into());
        let mut response = self
            .client
            .execute(self.request(req)?)
            .await
            .map_err(wire_error)?;
        let status = response.status().as_u16();
        let mut headers = std::collections::BTreeMap::new();
        if self.spec.gdelt() && matches!(status, 429 | 503) {
            let values = response.headers().get_all("retry-after");
            let mut iter = values.iter();
            if let (Some(value), None) = (iter.next(), iter.next()) {
                if let Ok(raw) = value.to_str() {
                    if let Some(seconds) = delay_seconds(raw.trim()) {
                        headers.insert("retry-after".into(), seconds.to_string());
                    } else if raw.len() <= 32 {
                        headers.insert("retry-after".into(), raw.into());
                    }
                }
            }
        }
        let mut bytes = Vec::new();
        if status == 200 {
            if response
                .content_length()
                .is_some_and(|n| n > MAX_BODY as u64)
            {
                return Err(invalid());
            }
            while let Some(chunk) = response.chunk().await.map_err(wire_error)? {
                if chunk.len() > MAX_BODY - bytes.len() {
                    return Err(invalid());
                }
                bytes.extend_from_slice(&chunk);
            }
        }
        Ok(HttpResponse {
            status,
            headers,
            body: String::from_utf8(bytes).map_err(|_| invalid())?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{endpoints::spec, GDELT_SOURCES};

    fn request(spec: Spec) -> HttpRequest {
        HttpRequest {
            method: HttpMethod::Get,
            path: spec.path.into(),
            query: Default::default(),
            headers: Default::default(),
        }
    }

    #[test]
    fn only_builds_exact_get_and_injects_keys_on_the_wire() {
        // Build in memory only, without calling HttpTransport::execute.
        for id in [
            "coingecko",
            "coinbase",
            "alpha-vantage",
            "finnhub",
            "finnhub-news",
            "finnhub-crypto",
            "bls-cpi",
            "fred",
            "sec-edgar",
            "sec-filings",
            "cftc",
        ]
        .into_iter()
        .chain(GDELT_SOURCES)
        .chain(GDELT_SOURCES.map(|base| spec(&format!("{base}-tone")).unwrap().id))
        {
            let spec = spec(id).unwrap();
            assert_eq!(
                timeouts(spec),
                if id.starts_with("gdelt") {
                    (11, 17)
                } else {
                    (4, 9)
                }
            );
            let key = if matches!(spec.auth, Auth::UserAgent) {
                "fixture@example.invalid"
            } else {
                "test?&extra=7#token"
            };
            let transport = FixedGet::new(spec, Some(key.into())).unwrap();
            let mut raw = request(spec);
            let built = transport.request(&raw).unwrap();
            assert_eq!(built.url().origin().ascii_serialization(), spec.origin);
            assert!(!raw.path.contains(key));
            assert!(raw.headers.is_empty() && raw.query.is_empty());
            match spec.auth {
                Auth::Query(name) => {
                    assert!(built
                        .url()
                        .query_pairs()
                        .any(|(n, v)| n == name && v == key));
                    assert!(!built.url().query_pairs().any(|(n, _)| n == "extra"));
                },
                Auth::Header(name) => assert!(built.headers()[name].is_sensitive()),
                Auth::UserAgent => assert!(built.headers()["user-agent"].is_sensitive()),
                Auth::None => assert!(built.url().as_str().ends_with(spec.path)),
            }
            raw.method = HttpMethod::Post;
            assert!(transport.request(&raw).is_err());
            raw.method = HttpMethod::Get;
            raw.headers
                .insert("authorization".into(), "injected".into());
            assert!(transport.request(&raw).is_err());
            raw.headers.clear();
            raw.path = "//other.invalid/".into();
            assert!(transport.request(&raw).is_err());
        }
    }

    #[test]
    fn keyed_probes_reject_missing_or_malformed_credentials() {
        for id in [
            "coingecko",
            "alpha-vantage",
            "finnhub",
            "finnhub-news",
            "finnhub-crypto",
            "fred",
            "sec-edgar",
            "sec-filings",
        ] {
            for raw in [
                None,
                Some(String::new()),
                Some("key\r\n".into()),
                Some("x".repeat(257)),
            ] {
                assert!(matches!(
                    FixedGet::new(spec(id).unwrap(), raw),
                    Err(Failure::Credentials)
                ));
            }
        }
        assert!(user_agent("missing contact").is_none());
        assert!(user_agent("Desk fixture@example.invalid").is_some());
    }
}
