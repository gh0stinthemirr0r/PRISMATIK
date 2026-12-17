//! Metadata-only projections from one bounded response. The public query
//! binds the source. Titles, URLs, names and contact fields are never decoded.
use super::{date, decimal, timestamp, Count, Metric, Object, MAX_SAFE};
use serde::{de::IgnoredAny, Deserialize};
use std::collections::{BTreeMap, BTreeSet};
use time::{Date, OffsetDateTime};

// https://finnhub.io/docs/api/market-news
pub(super) fn news(metric: &'static str, body: &str, now: OffsetDateTime) -> Option<Metric> {
    #[derive(Deserialize)]
    struct Item {
        id: u64,
        datetime: i64,
    }
    // The category in the query selects the page. Individual items can have
    // other category labels. The result measures only this returned page.
    let page: Vec<Object<Item>> = serde_json::from_str(body).ok()?;
    if page.len() > 1000 {
        return None;
    }
    let end = now.unix_timestamp().div_euclid(3600) * 3600;
    let start = end - 3600;
    let mut times = BTreeMap::new();
    let (mut earlier, mut later) = (false, false);
    for Object(item) in page {
        if !(1..=MAX_SAFE).contains(&item.id)
            || !(1..=now.unix_timestamp()).contains(&item.datetime)
            || times
                .insert(item.id, item.datetime)
                .is_some_and(|prior| prior != item.datetime)
        {
            return None;
        }
        earlier |= item.datetime < start;
        later |= item.datetime >= end;
    }
    // A truncated or stale page cannot establish a quiet hour. Demand
    // actual publications on both sides of [start, end), regardless of order.
    if !earlier || !later {
        return None;
    }
    let count = times
        .values()
        .filter(|&&t| (start..end).contains(&t))
        .count();
    Some(Metric {
        metric,
        value: count as f64,
        unit: "articles",
        as_of: Some(timestamp(start, now)?),
        coverage: None,
    })
}

// https://www.bls.gov/developers/api_signature.htm
pub(super) fn cpi(body: &str, now: OffsetDateTime) -> Option<Metric> {
    #[derive(Deserialize)]
    struct Reply<'a> {
        status: &'a str,
        #[serde(rename = "message")]
        _empty: [IgnoredAny; 0],
        #[serde(borrow, rename = "Results")]
        results: Results<'a>,
    }
    // The v1 single-series sample uses a singleton array around the
    // series object. Both representations must resolve to exactly one series.
    #[derive(Deserialize)]
    #[serde(untagged)]
    enum Results<'a> {
        One(#[serde(borrow)] Object<SeriesList<'a>>),
        List(#[serde(borrow)] [Object<SeriesList<'a>>; 1]),
    }
    #[derive(Deserialize)]
    struct SeriesList<'a> {
        #[serde(borrow)]
        series: [Object<Series<'a>>; 1],
    }
    #[derive(Deserialize)]
    struct Series<'a> {
        #[serde(rename = "seriesID")]
        id: &'a str,
        #[serde(borrow)]
        data: Vec<Object<Observation<'a>>>,
    }
    #[derive(Deserialize)]
    struct Observation<'a> {
        year: &'a str,
        period: &'a str,
        value: &'a str,
    }
    let reply: Reply = serde_json::from_str(body).ok()?;
    let (Results::One(Object(list)) | Results::List([Object(list)])) = reply.results;
    let [Object(series)] = list.series;
    if reply.status != "REQUEST_SUCCEEDED" || series.id != "CUUR0000SA0" || series.data.len() > 52 {
        return None;
    }
    let mut monthly = BTreeMap::new();
    for Object(row) in series.data {
        if row.period == "M13" {
            continue; // Annual averages are not monthly CPI readings.
        }
        let month = row.period.strip_prefix('M')?;
        let day = date(&format!("{}-{month}-01", row.year), now)?;
        if day >= now.date().replace_day(1).ok()? || monthly.insert(day, row.value).is_some() {
            return None;
        }
    }
    let (day, raw) = monthly.pop_last()?;
    let value = decimal(raw)?;
    // Allow one missed monthly release. Never relabel a stale index or
    // silently substitute an older value when the latest entry is missing.
    let month_number = |d: Date| d.year() * 12 + i32::from(d.month() as u8);
    (month_number(now.date()) - month_number(day) <= 3 && value > 0.0 && value <= 1e6).then(|| {
        Metric {
            metric: "US CPI-U",
            value,
            unit: "index",
            as_of: Some(day.to_string()),
            coverage: None,
        }
    })
}

// https://www.sec.gov/search-filings/edgar-application-programming-interfaces
pub(super) fn filings(body: &str, now: OffsetDateTime) -> Option<Metric> {
    #[derive(Deserialize)]
    struct Reply<'a> {
        cik: Count,
        #[serde(borrow)]
        filings: Object<Filings<'a>>,
    }
    #[derive(Deserialize)]
    struct Filings<'a> {
        #[serde(borrow)]
        recent: Object<Recent<'a>>,
    }
    #[derive(Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Recent<'a> {
        #[serde(borrow)]
        accession_number: Vec<&'a str>,
        #[serde(borrow)]
        filing_date: Vec<&'a str>,
        #[serde(borrow)]
        form: Vec<&'a str>,
    }
    let reply: Reply = serde_json::from_str(body).ok()?;
    let Object(recent) = reply.filings.0.recent;
    let n = recent.form.len();
    if reply.cik.get()? != 320193
        || !(1..=10_000).contains(&n)
        || recent.accession_number.len() != n
        || recent.filing_date.len() != n
    {
        return None;
    }
    let mut seen = BTreeSet::new();
    let mut days = BTreeMap::new();
    for ((id, raw_date), form) in recent
        .accession_number
        .into_iter()
        .zip(recent.filing_date)
        .zip(recent.form)
    {
        let day = date(raw_date, now)?;
        if id.len() != 20
            || !id.bytes().enumerate().all(|(i, b)| match i {
                10 | 13 => b == b'-',
                _ => b.is_ascii_digit(),
            })
            || !seen.insert(id)
            || form.is_empty()
        {
            return None;
        }
        // Filings are counted by filing day, independent of report date.
        // Amendments are separate forms and do not create new 8-K events.
        if form == "8-K" {
            *days.entry(day).or_insert(0_u32) += 1;
        }
    }
    let (day, count) = days.pop_last()?;
    ((now.date() - day).whole_days() <= 120).then(|| Metric {
        metric: "Apple 8-K",
        value: f64::from(count),
        unit: "filings",
        as_of: Some(day.to_string()),
        coverage: None,
    })
}

#[cfg(test)]
mod tests {
    use super::super::{decode, Metric};
    use serde_json::{json, Value};
    use time::{macros::datetime, OffsetDateTime};

    const NOW: OffsetDateTime = datetime!(2026-01-01 00:15 UTC);

    fn read(id: &str, data: &Value) -> Option<Metric> {
        decode(id, &data.to_string(), NOW)
    }

    #[test]
    fn news_counts_distinct_ids_in_half_open_interval_across_utc_midnight() {
        let end = NOW.unix_timestamp() - 900;
        let item = |id: u64, delta: i64| json!({"id":id, "datetime":end + delta});
        let prior = item(1, -3601);
        let first = item(2, -3600);
        let last = item(3, -1);
        let after = item(4, 0);
        for id in ["finnhub-news", "finnhub-crypto"] {
            let page = json!([last, after, prior, first, last]);
            let result = read(id, &page).unwrap();
            assert_eq!(result.value, 2.0);
            assert_eq!(result.as_of.as_deref(), Some("2025-12-31T23:00:00Z"));
            assert_eq!(read(id, &json!([prior, after])).unwrap().value, 0.0);
            for invalid in [
                json!([]),
                json!([first, after]),
                json!([prior, last]),
                json!([prior, first, after, item(2, -30)]),
                json!([prior, after, item(5, 901)]),
                json!([prior, after, item(0, -2)]),
                json!([prior, after, item(9_007_199_254_740_992, -1)]),
                json!([prior, after, {"error":"unavailable"}]),
                json!([prior, after, [5, end - 1]]),
                json!([prior, after, {"id":5, "datetime":-1}]),
            ] {
                assert!(read(id, &invalid).is_none());
            }
            let mut oversized = vec![first.clone(); 999];
            oversized.extend([prior.clone(), after.clone()]);
            assert!(read(id, &Value::Array(oversized)).is_none());
        }
    }

    fn index() -> Value {
        json!({"status":"REQUEST_SUCCEEDED", "message":[], "Results":{"series":[{
            "seriesID":"CUUR0000SA0", "data":[
                {"year":"2025","period":"M10","value":"-"},
                {"year":"2025","period":"M13","value":"250.000"},
                {"year":"2025","period":"M11","value":"316.124"}
            ]
        }]}})
    }

    #[test]
    fn cpi_is_monthly_and_uses_source_period_in_both_v1_envelopes() {
        let mut list = index();
        list["Results"] = json!([list["Results"]]);
        for payload in [index(), list] {
            let result = read("bls-cpi", &payload).unwrap();
            assert_eq!(result.value, 316.124);
            assert_eq!(result.as_of.as_deref(), Some("2025-11-01"));
        }
    }

    #[test]
    fn cpi_rejects_warnings_wrong_series_stale_future_and_missing_latest() {
        for (path, value) in [
            ("/status", json!("REQUEST_FAILED")),
            ("/error", json!("rejected")),
            ("/message", json!(["warning"])),
            ("/Results/series/0/seriesID", json!("CUSR0000SA0")),
            ("/Results/series/0/data/2/period", json!("M10")),
            ("/Results/series/0/data/2/period", json!("M14")),
            ("/Results/series/0/data/2/year", json!("2026")),
            ("/Results/series/0/data/2/value", json!("-")),
            ("/Results/series/0/data/2/value", json!("0")),
            ("/Results/series/0/data/2/value", json!("1000001")),
            ("/Results/series/0/data/2/value", json!("NaN")),
        ] {
            let mut payload = index();
            if path == "/error" {
                payload["error"] = value;
            } else {
                *payload.pointer_mut(path).unwrap() = value;
            }
            assert!(read("bls-cpi", &payload).is_none(), "{path}");
        }
        for (year, month) in [("2025", "M09"), ("2026", "M01")] {
            let mut payload = index();
            payload["Results"]["series"][0]["data"] =
                json!([{"year":year,"period":month,"value":"220"}]);
            assert!(read("bls-cpi", &payload).is_none());
        }
    }

    #[test]
    fn sec_uses_latest_filing_day_with_aligned_columns_and_distinct_accessions() {
        let payload = json!({"cik":"0000320193","filings":{"recent":{
            "form":["8-K", "8-K/A", "8-K", "10-Q", "8-K"],
            "filingDate":["2025-12-04","2025-12-31","2025-12-24","2025-12-30","2025-12-24"],
            "accessionNumber":["0000320193-25-000001","0000320193-25-000005","0000320193-25-000002",
                               "0000320193-25-000004","0000320193-25-000003"]
        }}});
        let result = read("sec-filings", &payload).unwrap();
        assert_eq!(result.value, 2.0);
        assert_eq!(result.as_of.as_deref(), Some("2025-12-24"));
        for (path, value) in [
            ("/cik", json!("0000320194")),
            ("/filings/recent/form", json!(["8-K"])),
            ("/filings/recent/filingDate/2", json!("2026-01-02")),
            ("/filings/recent/filingDate/2", json!("2025-02-29")),
            (
                "/filings/recent/accessionNumber/4",
                json!("0000320193-25-000002"),
            ),
            ("/filings/recent/accessionNumber/4", json!("short")),
            (
                "/filings/recent/form",
                json!(["4", "8-K/A", "4", "10-Q", "4"]),
            ),
            ("/filings/recent/filingDate", json!(vec!["2025-05-01"; 5])),
        ] {
            let mut invalid = payload.clone();
            *invalid.pointer_mut(path).unwrap() = value;
            assert!(read("sec-filings", &invalid).is_none(), "{path}");
        }
    }
}
