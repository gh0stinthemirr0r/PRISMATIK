//! Fixed public context queries. The transport alone adds credentials. Only
//! typed numerical observations and canonical source dates leave this module.
use super::{Auth, Coverage, Metric, Spec};
use serde::{
    de::{value::MapAccessDeserializer, IgnoredAny, MapAccess, Visitor},
    Deserialize, Deserializer,
};
use std::borrow::Cow;
use std::collections::BTreeMap;
use time::{macros::format_description, Date, OffsetDateTime, PrimitiveDateTime, UtcOffset};

#[path = "events.rs"]
mod events;

const SPECS: [Spec; 11] = [
    Spec {
        id: "coingecko",
        origin: "https://api.coingecko.com",
        path: "/api/v3/simple/price?ids=bitcoin&vs_currencies=usd&include_last_updated_at=true",
        auth: Auth::Header("x-cg-demo-api-key"),
    },
    Spec {
        id: "coinbase",
        origin: "https://api.coinbase.com",
        path: "/api/v3/brokerage/market/products/BTC-USD",
        auth: Auth::None,
    },
    Spec {
        id: "alpha-vantage",
        origin: "https://www.alphavantage.co",
        path: "/query?function=GLOBAL_QUOTE&symbol=AAPL",
        auth: Auth::Query("apikey"),
    },
    Spec {
        id: "finnhub",
        origin: "https://finnhub.io",
        path: "/api/v1/quote?symbol=AAPL",
        auth: Auth::Header("X-Finnhub-Token"),
    },
    Spec {
        id: "finnhub-news",
        origin: "https://finnhub.io",
        path: "/api/v1/news?category=general",
        auth: Auth::Header("X-Finnhub-Token"),
    },
    Spec {
        id: "finnhub-crypto",
        origin: "https://finnhub.io",
        path: "/api/v1/news?category=crypto",
        auth: Auth::Header("X-Finnhub-Token"),
    },
    Spec {
        id: "bls-cpi",
        origin: "https://api.bls.gov",
        path: "/publicAPI/v1/timeseries/data/CUUR0000SA0",
        auth: Auth::None,
    },
    Spec {
        id: "fred",
        origin: "https://api.stlouisfed.org",
        path: "/fred/series/observations?series_id=DGS10&file_type=json&sort_order=desc&limit=7",
        auth: Auth::Query("api_key"),
    },
    Spec {
        id: "sec-edgar",
        origin: "https://data.sec.gov",
        path: "/api/xbrl/companyconcept/CIK0000320193/us-gaap/Assets.json",
        auth: Auth::UserAgent,
    },
    Spec {
        id: "sec-filings",
        origin: "https://data.sec.gov",
        path: "/submissions/CIK0000320193.json",
        auth: Auth::UserAgent,
    },
    Spec {
        id: "cftc",
        origin: "https://publicreporting.cftc.gov",
        path: concat!(
            "/resource/6dca-aqww.json?cftc_contract_market_code=088691",
            "&$select=cftc_contract_market_code,report_date_as_yyyy_mm_dd,open_interest_all",
            "&$order=report_date_as_yyyy_mm_dd%20DESC&$limit=1"
        ),
        auth: Auth::None,
    },
];

struct Topic {
    count: Spec,
    tone: Spec,
    label: &'static str,
}

// Build both fixed URLs from the same literal query at compile time.
macro_rules! topic {
    ($id:expr, $label:literal, $query:expr) => {
        Topic {
            count: Spec {
                id: $id,
                origin: "https://api.gdeltproject.org",
                path: concat!(
                    "/api/v2/doc/doc?query=",
                    $query,
                    "&mode=timelinevolraw&format=json&timespan=24h"
                ),
                auth: Auth::None,
            },
            tone: Spec {
                id: concat!($id, "-tone"),
                origin: "https://api.gdeltproject.org",
                path: concat!(
                    "/api/v2/doc/doc?query=",
                    $query,
                    "&mode=timelinetone&format=json&timespan=24h"
                ),
                auth: Auth::None,
            },
            label: $label,
        }
    };
}

// DOC 2.0 SourceCountry selects the outlet's location. The scope applies
// to the entire OR group. Only encoded literals enter this public query.
// https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/
macro_rules! us_topic {
    ($id:literal, $label:literal, $first:literal $(, $phrase:literal)+ $(,)?) => {
        topic!(concat!("gdelt-us-", $id), $label,
            concat!("%28%22", $first, $("%22%20OR%20%22", $phrase,)+ "%22%29%20sourcecountry%3AUS"))
    };
}

const TOPICS: [Topic; 8] = [
    topic!("gdelt", "Bitcoin news mentions", "bitcoin"),
    us_topic!(
        "stocks",
        "US stock market",
        "stock%20market",
        "Dow%20Jones",
        "Nasdaq%20Composite",
        "stock%20futures"
    ),
    us_topic!(
        "jobs",
        "US jobs",
        "jobs%20report",
        "labor%20market",
        "unemployment%20rate",
        "jobless%20claims"
    ),
    us_topic!(
        "prices",
        "US inflation",
        "inflation",
        "consumer%20prices",
        "cost%20of%20living",
        "consumer%20price%20index"
    ),
    us_topic!(
        "energy",
        "US energy",
        "crude%20oil",
        "oil%20prices",
        "natural%20gas",
        "gasoline%20prices"
    ),
    us_topic!(
        "tech",
        "US technology",
        "artificial%20intelligence",
        "semiconductors",
        "data%20centers",
        "cybersecurity"
    ),
    us_topic!(
        "trade",
        "US trade",
        "tariffs",
        "trade%20deal",
        "trade%20war",
        "import%20duties"
    ),
    us_topic!(
        "weather",
        "US weather",
        "severe%20weather",
        "flash%20flood",
        "winter%20storm",
        "heat%20wave"
    ),
];

pub(super) fn spec(id: &str) -> Option<Spec> {
    SPECS
        .iter()
        .copied()
        .chain(TOPICS.iter().flat_map(|t| [t.count, t.tone]))
        .find(|s| s.id == id)
}

pub(super) fn gdelt_base(id: &str) -> Option<&'static str> {
    TOPICS
        .iter()
        .find(|t| t.count.id == id || t.tone.id == id)
        .map(|t| t.count.id)
}

fn decimal(text: &str) -> Option<f64> {
    let unsigned = text.strip_prefix('-').unwrap_or(text);
    let digits = |s: &str| !s.is_empty() && s.bytes().all(|b| b.is_ascii_digit());
    if text.len() > 32
        || !unsigned.split_once('.').map_or_else(
            || digits(unsigned),
            |(whole, fraction)| digits(whole) && digits(fraction),
        )
    {
        return None;
    }
    text.parse().ok()
}

fn date(raw: &str, now: OffsetDateTime) -> Option<Date> {
    let day = Date::parse(raw, format_description!("[year]-[month]-[day]")).ok()?;
    (raw.len() == 10 && day > OffsetDateTime::UNIX_EPOCH.date() && day <= now.date()).then_some(day)
}

fn timestamp(seconds: i64, now: OffsetDateTime) -> Option<String> {
    if seconds <= 0 || seconds > now.unix_timestamp() {
        return None;
    }
    OffsetDateTime::from_unix_timestamp(seconds)
        .ok()?
        .format(format_description!(
            "[year]-[month]-[day]T[hour]:[minute]:[second]Z"
        ))
        .ok()
}

fn price(metric: &'static str, value: f64, as_of: Option<String>) -> Option<Metric> {
    (value > 0.0 && value <= 1e9).then_some(Metric {
        metric,
        value,
        unit: "USD",
        as_of,
        coverage: None,
    })
}

const MAX_SAFE: u64 = 9_007_199_254_740_991;

// Derived structs also accept positional arrays. Nested provider records
// require named fields so an unrelated sequence can never stand in for one.
struct Object<T>(T);
impl<'de, T: Deserialize<'de>> Deserialize<'de> for Object<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Named<T>(std::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>> Visitor<'de> for Named<T> {
            type Value = Object<T>;
            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("a JSON object")
            }
            fn visit_map<A: MapAccess<'de>>(self, map: A) -> Result<Self::Value, A::Error> {
                T::deserialize(MapAccessDeserializer::new(map)).map(Object)
            }
        }
        d.deserialize_map(Named(std::marker::PhantomData))
    }
}

#[derive(Deserialize)]
#[serde(untagged)]
enum Count {
    Integer(u64),
    String(String),
}

impl Count {
    fn get(&self) -> Option<u64> {
        let n = match self {
            Self::Integer(n) => *n,
            Self::String(s) if s.len() <= 16 && s.bytes().all(|b| b.is_ascii_digit()) => {
                s.parse().ok()?
            },
            _ => return None,
        };
        (n <= MAX_SAFE).then_some(n)
    }
}

fn check_envelope(id: &str, body: &str) -> Option<()> {
    // Some APIs return errors and throttling messages with HTTP 200.
    // Never extract a field from such an envelope or propagate its contents.
    if !matches!(id, "cftc" | "finnhub-news" | "finnhub-crypto") {
        let keys: BTreeMap<&str, IgnoredAny> = serde_json::from_str(body).ok()?;
        if keys.keys().any(|k| {
            // BLS success responses require an empty message array. Its
            // decoder checks this and the success status before projecting.
            if *k == "message" && id == "bls-cpi" {
                return false;
            }
            matches!(
                *k,
                "error"
                    | "errors"
                    | "message"
                    | "Error Message"
                    | "Information"
                    | "Note"
                    | "error_code"
            )
        }) {
            return None;
        }
    }
    Some(())
}

pub(super) fn decode(id: &str, body: &str, now: OffsetDateTime) -> Option<Metric> {
    let now = now.to_offset(UtcOffset::UTC);
    check_envelope(id, body)?;
    match id {
        "coingecko" => {
            #[derive(Deserialize)]
            #[serde(deny_unknown_fields)]
            struct Reply {
                bitcoin: Object<Bitcoin>,
            }
            #[derive(Deserialize)]
            struct Bitcoin {
                usd: f64,
                last_updated_at: i64,
            }
            let Reply {
                bitcoin: Object(bitcoin),
            } = serde_json::from_str(body).ok()?;
            price(
                "BTC spot",
                bitcoin.usd,
                Some(timestamp(bitcoin.last_updated_at, now)?),
            )
        },
        "coinbase" => {
            #[derive(Deserialize)]
            struct Product<'a> {
                product_id: &'a str,
                price: &'a str,
            }
            let p: Product = serde_json::from_str(body).ok()?;
            if p.product_id != "BTC-USD" {
                return None;
            }
            price("BTC-USD spot", decimal(p.price)?, None)
        },
        "alpha-vantage" => {
            #[derive(Deserialize)]
            struct Reply<'a> {
                #[serde(borrow, rename = "Global Quote")]
                quote: Object<Quote<'a>>,
            }
            #[derive(Deserialize)]
            struct Quote<'a> {
                #[serde(rename = "01. symbol")]
                symbol: &'a str,
                #[serde(rename = "05. price")]
                price: &'a str,
                #[serde(rename = "07. latest trading day")]
                day: &'a str,
            }
            let Reply {
                quote: Object(quote),
            } = serde_json::from_str(body).ok()?;
            if quote.symbol != "AAPL" {
                return None;
            }
            price(
                "AAPL quote",
                decimal(quote.price)?,
                Some(date(quote.day, now)?.to_string()),
            )
        },
        "finnhub" => {
            // /quote has no symbol field. The fixed URL binds this to AAPL.
            #[derive(Deserialize)]
            struct Quote {
                c: f64,
                t: i64,
            }
            let q: Quote = serde_json::from_str(body).ok()?;
            price("AAPL quote", q.c, Some(timestamp(q.t, now)?))
        },
        "finnhub-news" => events::news("Market news", body, now),
        "finnhub-crypto" => events::news("Crypto news", body, now),
        "bls-cpi" => events::cpi(body, now),
        "sec-filings" => events::filings(body, now),
        "fred" => treasury(body, now),
        "sec-edgar" => assets(body, now),
        "cftc" => interest(body, now),
        _ => {
            let base = gdelt_base(id)?;
            let topic = TOPICS.iter().find(|t| t.count.id == base)?;
            timeline_metric(topic.label, id != base, body, now)
        },
    }
}

fn treasury(body: &str, now: OffsetDateTime) -> Option<Metric> {
    #[derive(Deserialize)]
    struct Reply<'a> {
        #[serde(borrow)]
        observations: Vec<Object<Observation<'a>>>,
    }
    #[derive(Deserialize)]
    struct Observation<'a> {
        date: &'a str,
        value: &'a str,
    }
    let data: Reply = serde_json::from_str(body).ok()?;
    if data.observations.len() > 7 {
        return None;
    }
    let mut previous = None;
    let mut latest = None;
    for Object(item) in data.observations {
        let day = date(item.date, now)?;
        if previous.is_some_and(|d| d <= day) {
            return None;
        }
        previous = Some(day);
        // FRED represents a missing daily observation with ".".
        if item.value == "." {
            continue;
        }
        let value = decimal(item.value)?;
        if !(-100.0..=100.0).contains(&value) {
            return None;
        }
        latest.get_or_insert((day, value));
    }
    let (day, value) = latest?;
    Some(Metric {
        metric: "10Y Treasury yield",
        value,
        unit: "%",
        as_of: Some(day.to_string()),
        coverage: None,
    })
}

fn assets(body: &str, now: OffsetDateTime) -> Option<Metric> {
    #[derive(Deserialize)]
    struct Concept<'a> {
        cik: Count,
        taxonomy: &'a str,
        tag: &'a str,
        #[serde(borrow)]
        units: Object<Units<'a>>,
    }
    #[derive(Deserialize)]
    struct Units<'a> {
        #[serde(borrow, rename = "USD")]
        usd: Vec<Object<Fact<'a>>>,
    }
    #[derive(Deserialize)]
    struct Fact<'a> {
        end: &'a str,
        filed: &'a str,
        form: &'a str,
        val: u64,
    }
    let facts: Concept = serde_json::from_str(body).ok()?;
    if facts.cik.get()? != 320193 || facts.taxonomy != "us-gaap" || facts.tag != "Assets" {
        return None;
    }
    // Select the latest reporting period first. A newly filed amendment of
    // an older period must not displace it. Never choose between tied values.
    let mut latest = None;
    let mut conflict = false;
    for Object(fact) in facts.units.0.usd {
        if !matches!(fact.form, "10-K" | "10-Q" | "10-K/A" | "10-Q/A") {
            continue;
        }
        let key = (date(fact.end, now)?, date(fact.filed, now)?);
        if key.0 > key.1 || !(1..=MAX_SAFE).contains(&fact.val) {
            return None;
        }
        match latest {
            Some((previous, _)) if previous > key => {},
            Some((previous, value)) if previous == key => conflict |= value != fact.val,
            _ => {
                latest = Some((key, fact.val));
                conflict = false;
            },
        }
    }
    let ((period, _), amount) = latest?;
    (!conflict).then(|| Metric {
        metric: "Apple total assets",
        value: amount as f64,
        unit: "USD",
        as_of: Some(period.to_string()),
        coverage: None,
    })
}

fn interest(body: &str, now: OffsetDateTime) -> Option<Metric> {
    #[derive(Deserialize)]
    #[serde(deny_unknown_fields)]
    struct Row<'a> {
        cftc_contract_market_code: &'a str,
        report_date_as_yyyy_mm_dd: &'a str,
        open_interest_all: Count,
    }
    let [Object(row)]: [Object<Row>; 1] = serde_json::from_str(body).ok()?;
    let raw = row.report_date_as_yyyy_mm_dd;
    let day = date(raw.strip_suffix("T00:00:00.000").unwrap_or(raw), now)?;
    let count = row.open_interest_all.get()?;
    (row.cftc_contract_market_code == "088691" && count > 0).then(|| Metric {
        metric: "Gold futures open interest",
        value: count as f64,
        unit: "contracts",
        as_of: Some(day.to_string()),
        coverage: None,
    })
}

#[derive(serde::Serialize, serde::Deserialize, Clone, Debug, PartialEq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub(super) struct HistoryBin {
    /// UTC start of the provider interval, in Unix milliseconds.
    pub(super) at: i64,
    pub(super) value: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub(super) total: Option<u64>,
}

const STEP_MS: i64 = 15 * 60 * 1000;
// The history reader permits the 24-hour query plus two bins of reporting
// lag. Keep all new projections inside that same boundary.
pub(super) const MAX_BIN_AGE_MS: i64 = 86_400_000 + 2 * STEP_MS;

pub(super) fn history_bins(id: &str, body: &str, now: OffsetDateTime) -> Option<Vec<HistoryBin>> {
    let tone = id != gdelt_base(id)?;
    check_envelope(id, body)?;
    let mut history = completed_bins(tone, body, now)?;
    // A zero denominator establishes no usable coverage for this interval.
    // Leave the gap visible even when a later interval is valid.
    history.retain(|bin| bin.total != Some(0));
    Some(history)
}

// check_envelope has already parsed this JSON. Accept only the exact numeric
// spelling n.000… as n in GDELT count responses. Going through f64 here could
// silently turn a fractional value such as 1.0000000000000001 into an integer.
// Keep quoted values, negative numbers and exponents unchanged for Count.
fn count_tokens(body: &str) -> Cow<'_, str> {
    let bytes = body.as_bytes();
    if !bytes.contains(&b'.') {
        return Cow::Borrowed(body);
    }
    let mut out = String::new();
    let (mut i, mut copied, mut quoted) = (0, 0, false);
    while i < bytes.len() {
        match bytes[i] {
            b'\\' if quoted => i += 2,
            b'"' => {
                quoted = !quoted;
                i += 1;
            },
            b'0'..=b'9' | b'-' if !quoted => {
                let start = i;
                while i < bytes.len()
                    && matches!(bytes[i], b'0'..=b'9' | b'.' | b'e' | b'E' | b'+' | b'-')
                {
                    i += 1;
                }
                if let Some((whole, decimal)) = body[start..i].split_once('.') {
                    if whole.bytes().all(|c| c.is_ascii_digit())
                        && !decimal.is_empty()
                        && decimal.bytes().all(|c| c == b'0')
                    {
                        out.push_str(&body[copied..start + whole.len()]);
                        copied = i;
                    }
                }
            },
            _ => i += 1,
        }
    }
    if copied == 0 {
        Cow::Borrowed(body)
    } else {
        out.push_str(&body[copied..]);
        Cow::Owned(out)
    }
}

fn completed_bins(tone: bool, body: &str, now: OffsetDateTime) -> Option<Vec<HistoryBin>> {
    #[derive(Deserialize)]
    struct Reply<'a> {
        #[serde(borrow)]
        timeline: [Object<Series<'a>>; 1],
    }
    #[derive(Deserialize)]
    struct Series<'a> {
        #[serde(borrow)]
        data: Vec<Object<Bin<'a>>>,
    }
    #[derive(Deserialize)]
    #[serde(untagged, deny_unknown_fields)]
    enum Bin<'a> {
        Count {
            date: &'a str,
            value: Count,
            norm: Count,
        },
        Tone {
            date: &'a str,
            value: f64,
        },
    }
    let body = if tone {
        Cow::Borrowed(body)
    } else {
        count_tokens(body)
    };
    let Reply {
        timeline: [Object(series)],
    } = serde_json::from_str(&body).ok()?;
    // DOC 2.0 specifies 15-minute timeline bins for our fixed 24h
    // query. Treat timestamps as starts and wait a full interval. Never
    // infer a longer cadence from sparse data or silently fill missing bins.
    // https://blog.gdeltproject.org/gdelt-doc-2-0-api-debuts/
    if series.data.len() > 97 {
        return None;
    }
    let now_ms = i64::try_from(now.unix_timestamp_nanos() / 1_000_000).ok()?;
    let mut previous = 0;
    let mut completed = Vec::with_capacity(series.data.len());
    for Object(bin) in series.data {
        let (date, value, total) = match bin {
            Bin::Count { date, value, norm } if !tone => {
                let count = value.get()?;
                let total = norm.get()?;
                if count > total {
                    return None;
                }
                (date, count as f64, Some(total))
            },
            Bin::Tone { date, value }
                if tone && value.is_finite() && (-100.0..=100.0).contains(&value) =>
            {
                (date, value, None)
            },
            _ => return None,
        };
        let at = PrimitiveDateTime::parse(
            date,
            format_description!("[year][month][day]T[hour][minute][second]Z"),
        )
        .ok()?
        .assume_utc()
        .unix_timestamp()
            * 1000;
        if at <= previous || at > now_ms || at % STEP_MS != 0 {
            return None;
        }
        previous = at;
        // Validate even the excluded prefix. Only discard well-formed rows
        // outside the archive window. A late response can still carry usable
        // intervals, each at its original UTC time and with gaps intact.
        if (STEP_MS..=MAX_BIN_AGE_MS).contains(&(now_ms - at)) {
            completed.push(HistoryBin { at, value, total });
        }
    }
    if completed.len() > 96 {
        completed.remove(0);
    }
    Some(completed)
}

fn timeline_metric(
    metric: &'static str,
    tone: bool,
    body: &str,
    now: OffsetDateTime,
) -> Option<Metric> {
    let mut completed = completed_bins(tone, body, now)?;
    // An uncovered final interval is a gap. Report the most recent covered
    // interval at its own timestamp and never bridge an earlier gap in the baseline.
    while completed.last().is_some_and(|b| b.total == Some(0)) {
        completed.pop();
    }
    let latest = completed.pop()?;
    let as_of = Some(timestamp(latest.at / 1000, now)?);
    if tone {
        return Some(Metric {
            metric: "News tone",
            value: latest.value,
            unit: "score",
            as_of,
            coverage: None,
        });
    }
    let total = latest.total?;
    let (mut bins, mut prior_hits, mut prior_total) = (0_u32, 0_u64, 0_u64);
    for bin in completed.into_iter().rev() {
        let monitored = bin.total?;
        if monitored == 0 || bin.at != latest.at - i64::from(bins + 1) * STEP_MS {
            break;
        }
        // The sum of 95 safe integers fits in u64. The wire format has the
        // narrower JS safe integer bound. Never silently truncate a baseline.
        prior_hits += bin.value as u64;
        prior_total += monitored;
        bins += 1;
    }
    Some(Metric {
        metric,
        value: latest.value,
        unit: "articles",
        as_of,
        coverage: (bins >= 2 && prior_total <= MAX_SAFE).then_some(Coverage {
            total,
            prior_hits,
            prior_total,
            bins,
            minutes: 15,
        }),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};
    use time::macros::datetime;

    const NOW: OffsetDateTime = datetime!(2026-08-11 15:45:00 UTC);

    fn read(id: &str, payload: Value) -> Option<Metric> {
        decode(id, &payload.to_string(), NOW)
    }

    fn check(id: &str, data: Value, metric: &str, value: f64, unit: &str, at: Option<&str>) {
        let output = read(id, data).unwrap_or_else(|| panic!("unexpected rejection for {id}"));
        assert_eq!(
            (output.metric, output.value, output.unit),
            (metric, value, unit)
        );
        assert_eq!(output.as_of.as_deref(), at);
        assert!(output.coverage.is_none());
    }

    #[test]
    fn no_custom_endpoints_or_error_payloads() {
        assert!(spec("https://invalid.example").is_none());
        assert!(spec("coinbase?pair=ETH").is_none());
        for s in SPECS
            .into_iter()
            .chain(TOPICS.iter().flat_map(|t| [t.count, t.tone]))
        {
            assert_eq!(spec(s.id).unwrap().origin, s.origin);
            assert!(s.origin.starts_with("https://"));
            assert!(!s.path.contains("key="));
            for invalid in ["", "null", "{}", "[]", "<html/>", r#"{"error":"invalid"}"#] {
                assert!(decode(s.id, invalid, NOW).is_none());
            }
        }
        let duplicate = r#"{"product_id":"BTC-USD","price":"5","price":"3"}"#;
        assert!(decode("coinbase", duplicate, NOW).is_none());
        let throttled = json!({"c":1,"t":NOW.unix_timestamp(),"Note":"quota"});
        assert!(read("finnhub", throttled).is_none());
        assert!(read("coingecko", json!({"bitcoin":[10,NOW.unix_timestamp()]})).is_none());
        assert!(read("cftc", json!([["088691", "2026-08-04", "42"]])).is_none());
        assert!(read("fred", json!({"observations":[["2026-08-04","2.3"]]})).is_none());
    }

    #[test]
    fn quotes_have_fixed_identities_exact_dates_and_bounded_values() {
        let at = Some("2026-08-11T15:45:00Z");
        let t = NOW.unix_timestamp();
        check(
            "coingecko",
            json!({"bitcoin":{"usd":10.5,"last_updated_at":t}}),
            "BTC spot",
            10.5,
            "USD",
            at,
        );
        check(
            "coinbase",
            json!({"product_id":"BTC-USD","price":"11.00","extra":"ignored"}),
            "BTC-USD spot",
            11.0,
            "USD",
            None,
        );
        check(
            "finnhub",
            json!({"c":6.75,"t":t}),
            "AAPL quote",
            6.75,
            "USD",
            at,
        );
        let quote = |symbol: &str, date: &str| {
            json!({"Global Quote":{
                "01. symbol":symbol,"05. price":"13.25","07. latest trading day":date,
            }})
        };
        check(
            "alpha-vantage",
            quote("AAPL", "2026-08-10"),
            "AAPL quote",
            13.25,
            "USD",
            Some("2026-08-10"),
        );
        for price in [
            "0",
            "-1",
            "1e1",
            "+5",
            "4.",
            "NaN",
            "Infinity",
            "1000000000.01",
            "7 USD",
        ] {
            assert!(read("coinbase", json!({"product_id":"BTC-USD","price":price})).is_none());
        }
        assert!(read("coinbase", json!({"product_id":"BTC-EUR","price":"10"})).is_none());
        assert!(read(
            "coingecko",
            json!({"bitcoin":{"usd":10.5,"last_updated_at":t+1}})
        )
        .is_none());
        assert!(read("finnhub", json!({"c":0,"t":t})).is_none());
        assert!(read("finnhub", json!({"c":3,"t":t*1000})).is_none());
        assert!(read("alpha-vantage", quote("MSFT", "2026-08-10")).is_none());
        assert!(read("alpha-vantage", quote("AAPL", "2026-02-29")).is_none());
        assert!(read("alpha-vantage", quote("AAPL", "2026-08-12")).is_none());
    }

    #[test]
    fn fred_only_skips_explicit_missing_observations_in_descending_order() {
        let data = |day: &str, value: &str| {
            json!({"observations":[
                {"date":"2026-08-10","value":"."},
                {"date":day,"value":value},
            ]})
        };
        check(
            "fred",
            data("2026-08-07", "-0.25"),
            "10Y Treasury yield",
            -0.25,
            "%",
            Some("2026-08-07"),
        );
        for value in [".", "", "1e5", "-100.01", "100.01"] {
            assert!(read("fred", data("2026-08-07", value)).is_none());
        }
        assert!(read("fred", data("2026-08-10", "1")).is_none());
        assert!(read("fred", data("2026-08-11", "1")).is_none());
    }

    #[test]
    fn latest_apple_period_wins_over_backfills_and_conflicting_revisions_fail_closed() {
        let fact = |end: &str, filed: &str, form: &str, value: u64| {
            json!({
                "end":end,"filed":filed,"form":form,"val":value
            })
        };
        let mut reply = json!({"taxonomy":"us-gaap","tag":"Assets","cik":"0000320193","units":{"USD":[
            fact("2026-06-30","2026-08-05","10-Q/A",102),
            fact("2026-03-31","2026-08-10","10-Q/A",101),
            fact("2026-06-30","2026-08-01","10-Q",99)
        ]}});
        check(
            "sec-edgar",
            reply.clone(),
            "Apple total assets",
            102.0,
            "USD",
            Some("2026-06-30"),
        );
        for (key, bad) in [
            ("cik", json!(1)),
            ("tag", json!("Revenue")),
            ("taxonomy", json!("other")),
        ] {
            let mut changed = reply.clone();
            changed[key] = bad;
            assert!(read("sec-edgar", changed).is_none());
        }
        for bad in [
            fact("2026-06-30", "2026-08-05", "10-Q/A", 103),
            fact("2026-06-30", "2026-08-12", "10-Q", 104),
            fact("2026-06-30", "2026-08-05", "10-Q", MAX_SAFE + 1),
            fact("2026-06-30", "2026-06-29", "10-Q", 104),
        ] {
            reply["units"]["USD"][1] = bad;
            assert!(read("sec-edgar", reply.clone()).is_none());
        }
    }

    #[test]
    fn one_gold_contract_series_and_one_raw_news_timeline_only() {
        let row = |code: &str, n: &str| {
            json!([{
                "report_date_as_yyyy_mm_dd":"2026-08-04T00:00:00.000",
                "cftc_contract_market_code":code, "open_interest_all":n,
            }])
        };
        check(
            "cftc",
            row("088691", "42"),
            "Gold futures open interest",
            42.0,
            "contracts",
            Some("2026-08-04"),
        );
        assert!(read("cftc", row("088690", "42")).is_none());
        for n in ["0", "-1", "1.2", "9999999999999999"] {
            assert!(read("cftc", row("088691", n)).is_none());
        }
        let news = |date: &str, count: u64| {
            json!({"timeline":[{"data":[
                {"date":"20260811T150000Z","norm":42,"value":8},
                {"date":date,"norm":12,"value":count},
            ]}]})
        };
        check(
            "gdelt",
            news("20260811T151500Z", 0),
            "Bitcoin news mentions",
            0.0,
            "articles",
            Some("2026-08-11T15:15:00Z"),
        );
        assert!(read("gdelt", news("20260811T151500Z", 13)).is_none());
        assert!(read("gdelt", news("20260811T150000Z", 3)).is_none());
        assert!(read("gdelt", news("20260811T160000Z", 3)).is_none());
        assert!(read("gdelt", json!({"articles":[{"title":"content"}]})).is_none());
    }

    fn timeline(values: &[(u32, u64, u64)]) -> Value {
        let data: Vec<_> = values
            .iter()
            .map(|&(minutes_ago, value, norm)| {
                let at = NOW - time::Duration::minutes(minutes_ago.into());
                let date = at
                    .format(format_description!(
                        "[year][month][day]T[hour][minute][second]Z"
                    ))
                    .unwrap();
                json!({"date":date,"value":value,"norm":norm})
            })
            .collect();
        json!({"timeline":[{"data":data}]})
    }

    #[test]
    fn us_topics_bind_one_us_outlet_filter_to_a_fixed_aggregate_query() {
        let cases = [
            (
                "gdelt-us-stocks",
                "US stock market",
                [
                    "stock market",
                    "Dow Jones",
                    "Nasdaq Composite",
                    "stock futures",
                ],
            ),
            (
                "gdelt-us-jobs",
                "US jobs",
                [
                    "jobs report",
                    "labor market",
                    "unemployment rate",
                    "jobless claims",
                ],
            ),
            (
                "gdelt-us-prices",
                "US inflation",
                [
                    "inflation",
                    "consumer prices",
                    "cost of living",
                    "consumer price index",
                ],
            ),
            (
                "gdelt-us-energy",
                "US energy",
                ["crude oil", "oil prices", "natural gas", "gasoline prices"],
            ),
            (
                "gdelt-us-tech",
                "US technology",
                [
                    "artificial intelligence",
                    "semiconductors",
                    "data centers",
                    "cybersecurity",
                ],
            ),
            (
                "gdelt-us-trade",
                "US trade",
                ["tariffs", "trade deal", "trade war", "import duties"],
            ),
            (
                "gdelt-us-weather",
                "US weather",
                ["severe weather", "flash flood", "winter storm", "heat wave"],
            ),
        ];
        let data = timeline(&[(45, 2, 10), (30, 3, 20), (15, 4, 30), (0, 99, 100)]);
        for (id, expected, phrases) in cases {
            let source = spec(id).unwrap();
            assert!(matches!(source.auth, Auth::None));
            assert_eq!(source.origin, "https://api.gdeltproject.org");
            let url = reqwest::Url::parse(&format!("{}{}", source.origin, source.path)).unwrap();
            assert_eq!(url.path(), "/api/v2/doc/doc");
            assert!(!source.path.contains([' ', '"', '#']));
            let query = format!("(\"{}\") sourcecountry:US", phrases.join("\" OR \""));
            let fields: Vec<_> = url.query_pairs().collect();
            assert_eq!(fields.len(), 4);
            for ((key, value), expected_pair) in fields.iter().zip([
                ("query", query.as_str()),
                ("mode", "timelinevolraw"),
                ("format", "json"),
                ("timespan", "24h"),
            ]) {
                assert_eq!((key.as_ref(), value.as_ref()), expected_pair);
            }
            let reading = read(id, data.clone()).unwrap();
            assert_eq!(
                (reading.metric, reading.unit, reading.value),
                (expected, "articles", 4.0)
            );
            assert_eq!(reading.as_of.as_deref(), Some("2026-08-11T15:30:00Z"));
            let c = reading.coverage.unwrap();
            assert_eq!(
                (c.total, c.prior_hits, c.prior_total, c.bins, c.minutes),
                (30, 5, 30, 2, 15)
            );
            assert!(read(id, json!({"articles":[]})).is_none());
        }
        for id in ["gdelt-us", "gdelt-us-news", "gdelt-us-jobs&query=other"] {
            assert!(spec(id).is_none());
            assert!(read(id, data.clone()).is_none());
        }
        assert!(!spec("gdelt").unwrap().path.contains("sourcecountry"));
    }

    #[test]
    fn raw_news_excludes_partial_tail_and_aggregates_only_contiguous_prior_bins() {
        let data = timeline(&[
            (90, 50, 100), // 75 missing
            (60, 0, 20),
            (45, 7, 100),
            (30, 1, 50),
            (15, 3, 200),
            (0, 70, 300),
        ]);
        let result = read("gdelt", data).unwrap();
        assert_eq!(result.value, 3.0);
        assert_eq!(result.as_of.as_deref(), Some("2026-08-11T15:30:00Z"));
        let c = result.coverage.unwrap();
        assert_eq!(
            (c.total, c.prior_hits, c.prior_total, c.bins, c.minutes),
            (200, 8, 170, 3, 15)
        );
        assert!(read("gdelt", timeline(&[(0, 1, 5)])).is_none());
        assert!(read("gdelt", timeline(&[(16, 1, 5)])).is_none());
        assert!(read("gdelt", timeline(&[(30, 0, 0), (15, 0, 0)])).is_none());
    }

    #[test]
    fn delayed_responses_retain_only_eligible_bins_without_masking_bad_rows() {
        let at_cutoff = timeline(&[(1470, 3, 100), (60, 2, 100), (15, 1, 100)]).to_string();
        let later = NOW + time::Duration::milliseconds(1);
        assert_eq!(history_bins("gdelt", &at_cutoff, NOW).unwrap().len(), 3);
        let recent = history_bins("gdelt", &at_cutoff, later).unwrap();
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[1].at - recent[0].at, 3 * STEP_MS);
        let latest = decode("gdelt", &at_cutoff, later).unwrap();
        assert_eq!(latest.value, 1.0);
        assert_eq!(latest.as_of.as_deref(), Some("2026-08-11T15:30:00Z"));
        assert!(latest.coverage.is_none());

        let invalid = timeline(&[(1485, 101, 100), (15, 1, 100)]).to_string();
        assert!(history_bins("gdelt", &invalid, NOW).is_none());
        assert!(decode("gdelt", &invalid, NOW).is_none());
        let stale = timeline(&[(1485, 10, 100)]).to_string();
        assert!(history_bins("gdelt", &stale, NOW).unwrap().is_empty());
        assert!(decode("gdelt", &stale, NOW).is_none());

        let body = tone(json!([
            {"date":"20260810T150000Z","value":-3.5},
            {"date":"20260811T153000Z","value":2.25}
        ]));
        let bins = history_bins("gdelt-us-jobs-tone", &body, NOW).unwrap();
        assert_eq!(bins.len(), 1);
        assert_eq!(bins[0].value, 2.25);
    }

    #[test]
    fn uncovered_tail_reports_only_the_last_covered_timestamp() {
        let body = timeline(&[
            (90, 4, 100),
            (75, 0, 0),
            (60, 2, 25),
            (45, 3, 50),
            (30, 0, 0),
            (15, 0, 0),
            (0, 90, 100),
        ])
        .to_string();
        let latest = decode("gdelt", &body, NOW).unwrap();
        assert_eq!(latest.as_of.as_deref(), Some("2026-08-11T15:00:00Z"));
        assert_eq!(latest.value, 3.0);
        assert!(latest.coverage.is_none());
        let bins = history_bins("gdelt", &body, NOW).unwrap();
        assert_eq!(bins.len(), 3);
        assert_eq!(
            bins.last().unwrap().at,
            NOW.unix_timestamp() * 1000 - 3 * STEP_MS
        );
    }

    #[test]
    fn raw_news_counts_accept_zero_decimal_suffixes_without_rounding_or_widening_other_sources() {
        let body = r#"{"timeline":[{"series":"quoted \" 2.0000","data":[
            {"date":"20260811T151500Z","value":0.0,"norm":100.000},
            {"date":"20260811T153000Z","value":1.0000,"norm":9007199254740991.0}
        ]}]}"#;
        let id = "gdelt-us-jobs";
        assert_eq!(decode(id, body, NOW).unwrap().value, 1.0);
        let history = history_bins(id, body, NOW).unwrap();
        assert_eq!(history[0].value, 0.0);
        assert_eq!(history[1].total, Some(MAX_SAFE));
        assert!(count_tokens(body).contains("quoted \\\" 2.0000"));
        for token in [
            "1.0001",
            "1.0000000000000001",
            "-0.00",
            "-1.0",
            "9007199254740992.0",
            "1e-999",
            "\"1.0000\"",
        ] {
            let invalid = body.replace("1.0000,", &format!("{token},"));
            assert!(decode(id, &invalid, NOW).is_none(), "{token}");
            assert!(history_bins(id, &invalid, NOW).is_none(), "{token}");
        }
        let cftc = r#"[{"cftc_contract_market_code":"088691","report_date_as_yyyy_mm_dd":"2026-08-04","open_interest_all":42.0000}]"#;
        assert!(decode("cftc", cftc, NOW).is_none());
    }

    #[test]
    fn sparse_or_unsafe_prior_totals_do_not_manufacture_a_baseline() {
        for data in [
            timeline(&[(15, 0, 10)]),
            timeline(&[(60, 2, 30), (30, 1, 20), (15, 0, 10)]),
            timeline(&[(60, 2, 30), (45, 0, 0), (30, 1, 20), (15, 0, 10)]),
            timeline(&[(45, 0, MAX_SAFE), (30, 1, 20), (15, 0, 10)]),
        ] {
            let result = read("gdelt", data).unwrap();
            assert_eq!(result.value, 0.0);
            assert!(result.coverage.is_none());
        }
        let day: Vec<_> = (0..=96).rev().map(|i| (i * 15, 0, 100)).collect();
        let c = read("gdelt", timeline(&day)).unwrap().coverage.unwrap();
        assert_eq!((c.bins, c.prior_hits, c.prior_total), (95, 0, 9500));
    }

    fn tone(data: Value) -> String {
        json!({"timeline":[{"series":"Average Tone","data":data}]}).to_string()
    }

    #[test]
    fn each_tone_path_keeps_the_original_query_but_has_its_own_fixed_id() {
        let body = tone(json!([{"date":"20260811T153000Z","value":-3.25}]));
        for id in [
            "gdelt",
            "gdelt-us-stocks",
            "gdelt-us-jobs",
            "gdelt-us-prices",
            "gdelt-us-energy",
            "gdelt-us-tech",
            "gdelt-us-trade",
            "gdelt-us-weather",
        ] {
            let variant = format!("{id}-tone");
            assert_eq!(gdelt_base(id), Some(id));
            assert_eq!(gdelt_base(&variant), Some(id));
            let raw = spec(id).unwrap();
            let score = spec(&variant).unwrap();
            assert_eq!(score.id, variant);
            assert_eq!(score.origin, raw.origin);
            assert!(matches!(score.auth, Auth::None));
            assert_eq!(
                score.path,
                raw.path.replace("mode=timelinevolraw", "mode=timelinetone")
            );
            let metric = decode(&variant, &body, NOW).unwrap();
            assert_eq!(
                (metric.metric, metric.unit, metric.value),
                ("News tone", "score", -3.25)
            );
            assert_eq!(metric.as_of.as_deref(), Some("2026-08-11T15:30:00Z"));
            assert!(metric.coverage.is_none());
            assert!(decode(id, &body, NOW).is_none());
        }
        for bad in [
            "gdelt-tone-tone",
            "gdelt-us-tone",
            "gdelt-us-tech-tone&key=x",
            "fred-tone",
        ] {
            assert!(gdelt_base(bad).is_none());
            assert!(spec(bad).is_none());
            assert!(history_bins(bad, &body, NOW).is_none());
        }
        assert!(gdelt_base("fred").is_none());
        assert!(history_bins("fred", &body, NOW).is_none());
    }

    #[test]
    fn tone_history_and_scalar_share_completion_boundary_and_preserve_gaps() {
        let id = "gdelt-us-stocks-tone";
        let body = tone(json!([
            {"date":"20260811T144500Z","value":-100},
            {"date":"20260811T151500Z","value":100.0},
            {"date":"20260811T153000Z","value":0.0},
            {"date":"20260811T154500Z","value":-2.5}
        ]));
        let before = NOW - time::Duration::milliseconds(1);
        let sample = history_bins(id, &body, NOW).unwrap();
        let ms = NOW.unix_timestamp() * 1000;
        assert_eq!(
            sample,
            [
                HistoryBin {
                    at: ms - 4 * STEP_MS,
                    value: -100.0,
                    total: None
                },
                HistoryBin {
                    at: ms - 2 * STEP_MS,
                    value: 100.0,
                    total: None
                },
                HistoryBin {
                    at: ms - STEP_MS,
                    value: 0.0,
                    total: None
                },
            ]
        );
        let wire = serde_json::to_value(&sample).unwrap();
        assert!(wire[0].get("total").is_none());
        assert_eq!(
            serde_json::from_value::<Vec<HistoryBin>>(wire).unwrap(),
            sample
        );
        assert_eq!(decode(id, &body, NOW).unwrap().value, 0.0);
        // Test one millisecond before completion, with no future-starting tail.
        let earlier = tone(json!([
            {"date":"20260811T151500Z","value":100.0},
            {"date":"20260811T153000Z","value":0.0}
        ]));
        assert_eq!(history_bins(id, &earlier, before).unwrap(), sample[1..2]);
        assert_eq!(decode(id, &earlier, before).unwrap().value, 100.0);
    }

    #[test]
    fn malformed_or_mixed_mode_tone_bins_are_never_projected() {
        let id = "gdelt-tone";
        let point = json!({"date":"20260811T153000Z","value":-1.0});
        for data in [
            json!([{"date":"20260811T153000Z","value":100.01}]),
            json!([{"date":"20260811T153000Z","value":-100.01}]),
            json!([{"date":"20260811T153000Z","value":"3"}]),
            json!([{"date":"20260811T153000Z","value":null}]),
            json!([{"date":"20260811T153000Z","value":2,"norm":500}]),
            json!([{"date":"20260811T151501Z","value":1}]),
            json!([{"date":"20260811T160000Z","value":1}]),
            json!([point, point]),
            json!([point,{"date":"20260811T150000Z","value":0}]),
        ] {
            let body = tone(data);
            assert!(history_bins(id, &body, NOW).is_none());
            assert!(decode(id, &body, NOW).is_none());
        }
        let overflow = tone(json!([point])).replace("-1.0", "1e999");
        assert!(history_bins(id, &overflow, NOW).is_none());
        let partial = tone(json!([{"date":"20260811T154500Z","value":0}]));
        assert!(history_bins(id, &partial, NOW).unwrap().is_empty());
        assert!(decode(id, &partial, NOW).is_none());
        let error = json!({"error":"denied","timeline":[{"data":[point]}]}).to_string();
        assert!(history_bins(id, &error, NOW).is_none());
    }

    #[test]
    fn count_history_omits_uncovered_intervals_and_keeps_at_most_96_actual_bins() {
        let body = timeline(&[(60, 0, 5), (45, 0, 0), (15, 2, 12), (0, 1, 20)]).to_string();
        let ms = NOW.unix_timestamp() * 1000;
        assert_eq!(
            history_bins("gdelt", &body, NOW).unwrap(),
            [
                HistoryBin {
                    at: ms - 4 * STEP_MS,
                    value: 0.0,
                    total: Some(5)
                },
                HistoryBin {
                    at: ms - STEP_MS,
                    value: 2.0,
                    total: Some(12)
                },
            ]
        );
        let metric = decode("gdelt", &body, NOW).unwrap();
        assert_eq!(metric.value, 2.0);
        assert!(metric.coverage.is_none());
        let day: Vec<_> = (1..=97).rev().map(|i| (i * 15, 0, 100)).collect();
        let series = history_bins("gdelt-us-tech", &timeline(&day).to_string(), NOW).unwrap();
        assert_eq!(series.len(), 96);
        assert_eq!(series.first().unwrap().at, ms - 96 * STEP_MS);
        assert_eq!(series.last().unwrap().at, ms - STEP_MS);
    }
}
