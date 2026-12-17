//! Archived design only. Never register this draft or supply real keys.
//! Active market access goes through the reviewed terminal bridge.
//! This prototype predates the current IPC and origin restrictions.
//!
//! Credentials cross IPC only for the duration of a user-requested validation
//! and are never persisted or included in command output.

use std::collections::HashMap;
use std::time::Duration;

use reqwest::header::{HeaderMap, HeaderValue, USER_AGENT};
use serde::Serialize;

const REQUEST_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct IntegrationTestResult {
    provider_id: String,
    status: &'static str,
    message: String,
    evidence: String,
}

impl IntegrationTestResult {
    fn connected(provider_id: &str, message: impl Into<String>, evidence: impl Into<String>) -> Self {
        Self {
            provider_id: provider_id.to_owned(),
            status: "connected",
            message: message.into(),
            evidence: evidence.into(),
        }
    }
}

fn required<'a>(
    credentials: &'a HashMap<String, String>,
    field: &str,
    provider: &str,
) -> Result<&'a str, String> {
    credentials
        .get(field)
        .map(String::as_str)
        .filter(|value| !value.trim().is_empty())
        .ok_or_else(|| format!("{provider} requires {field}"))
}

fn client() -> Result<reqwest::Client, String> {
    reqwest::Client::builder()
        .timeout(REQUEST_TIMEOUT)
        .user_agent("PRISMATIK/0.1 provider-connection-check")
        .build()
        .map_err(|_| "could not initialize the provider connection client".to_owned())
}

async fn expect_success(
    provider_id: &str,
    request: reqwest::RequestBuilder,
    success_message: &str,
    evidence: &str,
) -> Result<IntegrationTestResult, String> {
    let response = request
        .send()
        .await
        .map_err(|_| format!("{provider_id} could not be reached from this device"))?;
    if !response.status().is_success() {
        return Err(format!(
            "{provider_id} rejected the connection check with HTTP {}",
            response.status().as_u16()
        ));
    }
    Ok(IntegrationTestResult::connected(
        provider_id,
        success_message,
        evidence,
    ))
}

#[tauri::command]
pub(crate) async fn test_integration(
    provider_id: String,
    credentials: HashMap<String, String>,
) -> Result<IntegrationTestResult, String> {
    let http = client()?;

    match provider_id.as_str() {
        "coingecko" => {
            let api_key = required(&credentials, "apiKey", "CoinGecko")?;
            expect_success(
                &provider_id,
                http.get("https://api.coingecko.com/api/v3/ping")
                    .header("x-cg-demo-api-key", api_key),
                "CoinGecko authenticated and responded.",
                "GET /api/v3/ping · authenticated header",
            )
            .await
        }
        "fred" => {
            let api_key = required(&credentials, "apiKey", "FRED")?;
            let mut url = reqwest::Url::parse("https://api.stlouisfed.org/fred/series")
                .map_err(|_| "FRED endpoint configuration is invalid".to_owned())?;
            url.query_pairs_mut()
                .append_pair("series_id", "DGS10")
                .append_pair("file_type", "json")
                .append_pair("api_key", api_key);
            expect_success(
                &provider_id,
                http.get(url),
                "FRED authenticated and returned the DGS10 series contract.",
                "GET /fred/series · DGS10 metadata",
            )
            .await
        }
        "alpha-vantage" => {
            let api_key = required(&credentials, "apiKey", "Alpha Vantage")?;
            let mut url = reqwest::Url::parse("https://www.alphavantage.co/query")
                .map_err(|_| "Alpha Vantage endpoint configuration is invalid".to_owned())?;
            url.query_pairs_mut()
                .append_pair("function", "GLOBAL_QUOTE")
                .append_pair("symbol", "IBM")
                .append_pair("apikey", api_key);
            let response = http
                .get(url)
                .send()
                .await
                .map_err(|_| "Alpha Vantage could not be reached from this device".to_owned())?;
            if !response.status().is_success() {
                return Err(format!(
                    "Alpha Vantage rejected the connection check with HTTP {}",
                    response.status().as_u16()
                ));
            }
            let payload: serde_json::Value = response
                .json()
                .await
                .map_err(|_| "Alpha Vantage returned an unreadable response".to_owned())?;
            if payload.get("Error Message").is_some() || payload.get("Information").is_some() {
                return Err("Alpha Vantage did not accept this key for the quote check".to_owned());
            }
            Ok(IntegrationTestResult::connected(
                &provider_id,
                "Alpha Vantage authenticated and returned a quote payload.",
                "GLOBAL_QUOTE · IBM · response contract verified",
            ))
        }
        "alpaca" => {
            let api_key = required(&credentials, "apiKey", "Alpaca")?;
            let api_secret = required(&credentials, "apiSecret", "Alpaca")?;
            let mode = credentials
                .get("mode")
                .map(String::as_str)
                .unwrap_or("paper");
            let endpoint = if mode == "live" {
                "https://api.alpaca.markets/v2/account"
            } else {
                "https://paper-api.alpaca.markets/v2/account"
            };
            expect_success(
                &provider_id,
                http.get(endpoint)
                    .header("APCA-API-KEY-ID", api_key)
                    .header("APCA-API-SECRET-KEY", api_secret),
                if mode == "live" {
                    "Alpaca live account authenticated."
                } else {
                    "Alpaca paper account authenticated."
                },
                "GET /v2/account · credentials accepted",
            )
            .await
        }
        "sec-edgar" => {
            let contact = required(&credentials, "contactEmail", "SEC EDGAR")?;
            let mut headers = HeaderMap::new();
            let user_agent = HeaderValue::from_str(&format!("PRISMATIK/0.1 {contact}"))
                .map_err(|_| "SEC contact email contains unsupported characters".to_owned())?;
            headers.insert(USER_AGENT, user_agent);
            expect_success(
                &provider_id,
                http.get("https://data.sec.gov/submissions/CIK0000320193.json")
                    .headers(headers),
                "SEC EDGAR responded with issuer submissions data.",
                "data.sec.gov · Apple submissions · declared contact",
            )
            .await
        }
        "coinbase" => {
            expect_success(
                &provider_id,
                http.get("https://api.coinbase.com/api/v3/brokerage/market/products")
                    .query(&[("limit", "1")]),
                "Coinbase public Advanced Trade market data is reachable.",
                "GET /api/v3/brokerage/market/products · public scope",
            )
            .await
        }
        "gdelt" => {
            expect_success(
                &provider_id,
                http.get("https://api.gdeltproject.org/api/v2/doc/doc")
                    .query(&[
                        ("query", "markets"),
                        ("mode", "artlist"),
                        ("maxrecords", "1"),
                        ("format", "json"),
                    ]),
                "GDELT discovery API is reachable.",
                "DOC 2.0 API · one-record discovery probe",
            )
            .await
        }
        _ => Err("Unknown provider integration".to_owned()),
    }
}

#[cfg(test)]
mod tests {
    use super::required;
    use std::collections::HashMap;

    #[test]
    fn required_credentials_fail_closed() {
        let credentials = HashMap::new();
        assert_eq!(
            required(&credentials, "apiKey", "Example"),
            Err("Example requires apiKey".to_owned())
        );
    }
}
