//! SEC EDGAR adapter. SEC fair-access rate (10 requests/second) is governed
//! externally through the provider's one-unit request cost.

use crate::http::{HttpMethod, HttpRequest, HttpTransport, TransportError};
use crate::provider::{
    Capability, Entitlement, EntitlementSet, Provider, ProviderCapabilities, ProviderHealth,
};
use crate::request::{CostUnits, ProviderRequest};
use crate::types::{CompanyFact, FilingSummary};
use async_trait::async_trait;
use prismatik_domain::ProviderId;
use serde::Deserialize;
use serde_json::Value;
use std::collections::BTreeMap;
use std::sync::Arc;
use thiserror::Error;
use time::{macros::format_description, Date};

/// SEC EDGAR adapter errors.
#[derive(Debug, Error)]
pub enum SecEdgarError {
    /// User-Agent does not satisfy the application policy.
    #[error("SEC EDGAR requires a Mythos-PRISMATIK/0.1 User-Agent with contact information")]
    InvalidUserAgent,
    /// HTTP transport failed.
    #[error(transparent)]
    Transport(#[from] TransportError),
    /// SEC returned an unsuccessful response.
    #[error("SEC EDGAR returned status {0}")]
    Status(u16),
    /// Response decoding failed.
    #[error("SEC EDGAR decode: {0}")]
    Decode(String),
}

/// One US-GAAP observation, including its original or amended filing identity.
/// Multiple filings can report different values for the same concept and period.
#[derive(Clone, Debug, PartialEq, Eq, serde::Serialize)]
pub struct SecCompanyFact {
    /// Concept, unit, value, period, issuer, filing date and form as reported.
    pub fact: CompanyFact,
    /// Unresolved when EDGAR omitted the accession. Never inferred by date.
    pub accession_number: Option<String>,
}

impl SecCompanyFact {
    /// Whether the reporting form is an amendment (for example, 10-K/A).
    pub fn is_amendment(&self) -> bool {
        self.fact.form.ends_with("/A")
    }

    /// Resolve a document only against a unique, matching submission available
    /// by this reporting day. This is a date-level reconstruction. It cannot
    /// establish intraday publication or when the local corpus observed it.
    pub fn filing_url_as_of(&self, submissions: &[FilingSummary], as_of: Date) -> Option<String> {
        let fact = &self.fact;
        let accession = self.accession_number.as_deref()?;
        if fact.filing_date > as_of
            || fact.period_end > as_of
            || fact
                .period_start
                .is_some_and(|start| start > fact.period_end)
            || !(1..=9_999_999_999).contains(&fact.cik)
            || accession.len() != 20
            || !accession.bytes().enumerate().all(|(i, byte)| match i {
                10 | 13 => byte == b'-',
                _ => byte.is_ascii_digit(),
            })
        {
            return None;
        }
        let mut matches = submissions.iter().filter(|filing| {
            filing.filing_date <= as_of
                && filing.cik == fact.cik
                && filing.accession_number == accession
        });
        let filing = matches.next()?;
        if matches.next().is_some()
            || filing.filing_date != fact.filing_date
            || filing.form != fact.form
        {
            return None;
        }
        let document = filing.primary_document.as_deref()?;
        if document.is_empty()
            || document.starts_with('.')
            || document.contains("..")
            || !document
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_.".contains(&b))
        {
            return None;
        }
        Some(format!(
            "https://www.sec.gov/Archives/edgar/data/{}/{}/{}",
            fact.cik,
            accession.replace('-', ""),
            document
        ))
    }
}

/// Cassette/live SEC EDGAR provider adapter.
pub struct SecEdgarAdapter {
    transport: Arc<dyn HttpTransport>,
    user_agent: String,
    entitlements: EntitlementSet,
}

impl std::fmt::Debug for SecEdgarAdapter {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("SecEdgarAdapter")
            .field("user_agent", &self.user_agent)
            .field("entitlements", &self.entitlements)
            .finish_non_exhaustive()
    }
}

impl SecEdgarAdapter {
    /// Construct an adapter with the SEC-required declared User-Agent.
    pub fn new(
        transport: Arc<dyn HttpTransport>,
        user_agent: impl Into<String>,
    ) -> Result<Self, SecEdgarError> {
        let user_agent = user_agent.into();
        if !user_agent.starts_with("Mythos-PRISMATIK/0.1") || !user_agent.contains('@') {
            return Err(SecEdgarError::InvalidUserAgent);
        }
        Ok(Self {
            transport,
            user_agent,
            entitlements: [Entitlement::SecEdgar].into_iter().collect(),
        })
    }

    async fn get(
        &self,
        path: String,
        query: BTreeMap<String, String>,
    ) -> Result<String, SecEdgarError> {
        let mut headers = BTreeMap::new();
        headers.insert("user-agent".into(), self.user_agent.clone());
        headers.insert("accept-encoding".into(), "gzip, deflate".into());
        let response = self
            .transport
            .execute(&HttpRequest {
                method: HttpMethod::Get,
                path,
                query,
                headers,
            })
            .await?;
        if response.status != 200 {
            return Err(SecEdgarError::Status(response.status));
        }
        serde_json::from_str::<Value>(&response.body)
            .map_err(|e| SecEdgarError::Decode(e.to_string()))?;
        Ok(response.body)
    }

    /// Fetch recent submissions for a CIK.
    pub async fn submissions(&self, cik: u64) -> Result<Vec<FilingSummary>, SecEdgarError> {
        let body = self
            .get(format!("/submissions/CIK{cik:010}.json"), BTreeMap::new())
            .await?;
        let envelope: SubmissionsEnvelope =
            serde_json::from_str(&body).map_err(|e| SecEdgarError::Decode(e.to_string()))?;
        check_cik(&envelope.cik, cik)?;
        let recent = envelope.filings.recent;
        let mut rows = Vec::with_capacity(recent.form.len());
        for index in 0..recent.form.len() {
            rows.push(FilingSummary {
                cik,
                accession_number: at(&recent.accession_number, index)?,
                form: at(&recent.form, index)?,
                filing_date: parse_date(&at(&recent.filing_date, index)?)?,
                report_date: recent
                    .report_date
                    .get(index)
                    .filter(|date| !date.is_empty())
                    .map(|date| parse_date(date))
                    .transpose()?,
                primary_document: recent.primary_document.get(index).cloned(),
            });
        }
        Ok(rows)
    }

    /// Fetch company facts without accession numbers for existing consumers.
    pub async fn company_facts(&self, cik: u64) -> Result<Vec<CompanyFact>, SecEdgarError> {
        Ok(self
            .company_facts_with_evidence(cik)
            .await?
            .into_iter()
            .map(|row| row.fact)
            .collect())
    }

    /// Fetch US-GAAP facts without merging original filings and amendments.
    /// For a historical inspector, display only facts with a matching
    /// [filing](SecCompanyFact::filing_url_as_of) at the selected cutoff.
    pub async fn company_facts_with_evidence(
        &self,
        cik: u64,
    ) -> Result<Vec<SecCompanyFact>, SecEdgarError> {
        let body = self
            .get(
                format!("/api/xbrl/companyfacts/CIK{cik:010}.json"),
                BTreeMap::new(),
            )
            .await?;
        let root: Value =
            serde_json::from_str(&body).map_err(|e| SecEdgarError::Decode(e.to_string()))?;
        check_cik(&root["cik"], cik)?;
        let mut output = Vec::new();
        let concepts = root
            .pointer("/facts/us-gaap")
            .and_then(Value::as_object)
            .ok_or_else(|| SecEdgarError::Decode("missing facts.us-gaap".into()))?;
        for (concept, fact) in concepts {
            let Some(units) = fact.get("units").and_then(Value::as_object) else {
                continue;
            };
            for (unit, observations) in units {
                let Some(observations) = observations.as_array() else {
                    continue;
                };
                for observation in observations {
                    let end = required_str(observation, "end")?;
                    let filed = required_str(observation, "filed")?;
                    let fact = CompanyFact {
                        cik,
                        concept: concept.clone(),
                        unit: unit.clone(),
                        value: json_number_string(
                            observation
                                .get("val")
                                .ok_or_else(|| SecEdgarError::Decode("missing val".into()))?,
                        ),
                        period_start: observation
                            .get("start")
                            .and_then(Value::as_str)
                            .map(parse_date)
                            .transpose()?,
                        period_end: parse_date(end)?,
                        filing_date: parse_date(filed)?,
                        form: required_str(observation, "form")?.to_string(),
                    };
                    output.push(SecCompanyFact {
                        fact,
                        accession_number: observation
                            .get("accn")
                            .and_then(Value::as_str)
                            .map(str::to_owned),
                    });
                }
            }
        }
        Ok(output)
    }

    /// Search the filing index by company query and form type.
    pub async fn filing_index(
        &self,
        company: &str,
        form: &str,
    ) -> Result<Vec<FilingSummary>, SecEdgarError> {
        let mut query = BTreeMap::new();
        query.insert("action".into(), "getcompany".into());
        query.insert("company".into(), company.into());
        query.insert("type".into(), form.into());
        query.insert("output".into(), "json".into());
        let body = self.get("/cgi-bin/browse-edgar".into(), query).await?;
        serde_json::from_str(&body).map_err(|e| SecEdgarError::Decode(e.to_string()))
    }
}

#[async_trait]
impl Provider for SecEdgarAdapter {
    fn id(&self) -> ProviderId {
        ProviderId::SEC_EDGAR
    }

    fn capabilities(&self) -> ProviderCapabilities {
        [
            Capability::Filings,
            Capability::FilingIndex,
            Capability::CompanyFacts,
        ]
        .into_iter()
        .collect()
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
struct SubmissionsEnvelope {
    cik: Value,
    filings: Filings,
}

// Submissions can carry zero-padded CIK strings while company facts use numbers.
fn check_cik(value: &Value, expected: u64) -> Result<(), SecEdgarError> {
    let parsed = value.as_u64().or_else(|| {
        value
            .as_str()
            .filter(|s| s.len() <= 10 && s.bytes().all(|byte| byte.is_ascii_digit()))
            .and_then(|s| s.parse().ok())
    });
    if parsed != Some(expected) || !(1..=9_999_999_999).contains(&expected) {
        return Err(SecEdgarError::Decode(
            "missing or mismatched issuer CIK".into(),
        ));
    }
    Ok(())
}

#[derive(Deserialize)]
struct Filings {
    recent: RecentFilings,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct RecentFilings {
    accession_number: Vec<String>,
    filing_date: Vec<String>,
    report_date: Vec<String>,
    form: Vec<String>,
    primary_document: Vec<String>,
}

fn at(values: &[String], index: usize) -> Result<String, SecEdgarError> {
    values
        .get(index)
        .cloned()
        .ok_or_else(|| SecEdgarError::Decode("misaligned submissions arrays".into()))
}

fn parse_date(value: &str) -> Result<Date, SecEdgarError> {
    Date::parse(value, format_description!("[year]-[month]-[day]"))
        .map_err(|e| SecEdgarError::Decode(e.to_string()))
}

fn required_str<'a>(value: &'a Value, key: &str) -> Result<&'a str, SecEdgarError> {
    value
        .get(key)
        .and_then(Value::as_str)
        .ok_or_else(|| SecEdgarError::Decode(format!("missing {key}")))
}

fn json_number_string(value: &Value) -> String {
    value
        .as_str()
        .map(str::to_string)
        .unwrap_or_else(|| value.to_string())
}

/// Built-in Wave 2 SEC cassette.
pub fn demo_cassette_json() -> &'static str {
    include_str!("../../cassettes/sec_edgar/demo.json")
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{CassetteExchange, CassetteTransport};
    use serde_json::json;
    use time::macros::date;

    const CIK: u64 = 320_193;

    fn cassette() -> Vec<CassetteExchange> {
        serde_json::from_str(demo_cassette_json()).unwrap()
    }

    fn adapter(exchanges: Vec<CassetteExchange>) -> SecEdgarAdapter {
        SecEdgarAdapter::new(
            Arc::new(CassetteTransport::new(exchanges)),
            "Mythos-PRISMATIK/0.1 offline@example.test",
        )
        .unwrap()
    }

    #[tokio::test]
    async fn original_and_amendment_have_independent_evidence_and_cutoffs() {
        let mut exchanges = cassette();
        let mut submissions: Value = serde_json::from_str(&exchanges[0].response.body).unwrap();
        submissions["cik"] = json!("0000320193");
        let recent = &mut submissions["filings"]["recent"];
        for (key, value) in [
            ("accessionNumber", "0000320193-24-980004"),
            ("filingDate", "2024-11-04"),
            ("reportDate", "2024-09-30"),
            ("form", "10-K/A"),
            ("primaryDocument", "amendment.htm"),
        ] {
            recent[key].as_array_mut().unwrap().push(json!(value));
        }
        exchanges[0].response.body = submissions.to_string();
        let mut facts: Value = serde_json::from_str(&exchanges[1].response.body).unwrap();
        let revenues = facts["facts"]["us-gaap"]["Revenues"]["units"]["USD"]
            .as_array_mut()
            .unwrap();
        let mut amendment = revenues[0].clone();
        amendment["form"] = json!("10-K/A");
        amendment["filed"] = json!("2024-11-04");
        amendment["accn"] = json!("0000320193-24-980004");
        amendment["val"] = json!(12_475_u64);
        revenues.push(amendment);
        exchanges[1].response.body = facts.to_string();

        let sec = adapter(exchanges);
        let filings = sec.submissions(CIK).await.unwrap();
        let facts = sec.company_facts_with_evidence(CIK).await.unwrap();
        let legacy = sec.company_facts(CIK).await.unwrap();
        assert!(facts.iter().map(|row| &row.fact).eq(legacy.iter()));
        let revenues: Vec<_> = facts
            .iter()
            .filter(|row| row.fact.concept == "Revenues")
            .collect();
        assert_eq!(revenues.len(), 2);
        let (original, amended) = (revenues[0], revenues[1]);
        assert!(!original.is_amendment());
        assert!(amended.is_amendment());
        assert_eq!(original.fact.value, "12400");
        assert_eq!(amended.fact.value, "12475");
        assert_eq!(original.fact.unit, "USD");
        assert_eq!(original.fact.period_start, Some(date!(2023 - 10 - 01)));
        assert_eq!(original.fact.period_end, date!(2024 - 09 - 30));
        assert_eq!(
            original.filing_url_as_of(&filings, date!(2024 - 10 - 31)),
            None
        );
        let original_url = original
            .filing_url_as_of(&filings, date!(2024 - 11 - 01))
            .unwrap();
        assert_eq!(
            original_url,
            "https://www.sec.gov/Archives/edgar/data/320193/000032019324980001/sample-annual.htm"
        );
        assert_eq!(
            amended.filing_url_as_of(&filings, date!(2024 - 11 - 03)),
            None
        );
        assert_eq!(
            amended
                .filing_url_as_of(&filings, date!(2024 - 11 - 04))
                .unwrap(),
            "https://www.sec.gov/Archives/edgar/data/320193/000032019324980004/amendment.htm"
        );
        assert_eq!(
            original.filing_url_as_of(&filings, date!(2024 - 11 - 04)),
            Some(original_url)
        );
        let unresolved = facts.iter().find(|row| row.fact.unit == "shares").unwrap();
        assert_eq!(unresolved.accession_number, None);
        assert_eq!(
            unresolved.filing_url_as_of(&filings, date!(2024 - 11 - 04)),
            None
        );
    }

    #[tokio::test]
    async fn mixed_issuers_and_unsafe_or_ambiguous_links_are_rejected() {
        let sec = adapter(cassette());
        let filing = sec.submissions(CIK).await.unwrap().remove(0);
        let row = sec
            .company_facts_with_evidence(CIK)
            .await
            .unwrap()
            .into_iter()
            .find(|row| row.fact.concept == "Revenues")
            .unwrap();
        let day = filing.filing_date;
        assert_eq!(
            row.filing_url_as_of(&[filing.clone(), filing.clone()], day),
            None
        );
        for invalid in [
            FilingSummary {
                cik: 42,
                ..filing.clone()
            },
            FilingSummary {
                form: "10-K/A".into(),
                ..filing.clone()
            },
            FilingSummary {
                filing_date: date!(2024 - 10 - 31),
                ..filing.clone()
            },
            FilingSummary {
                primary_document: Some("../other.htm".into()),
                ..filing.clone()
            },
            FilingSummary {
                primary_document: None,
                ..filing
            },
        ] {
            assert_eq!(row.filing_url_as_of(&[invalid], day), None);
        }
        let mut exchanges = cassette();
        for exchange in &mut exchanges[..2] {
            let mut body: Value = serde_json::from_str(&exchange.response.body).unwrap();
            body["cik"] = json!(42);
            exchange.response.body = body.to_string();
        }
        let sec = adapter(exchanges);
        assert!(sec.submissions(CIK).await.is_err());
        assert!(sec.company_facts_with_evidence(CIK).await.is_err());
    }
}
