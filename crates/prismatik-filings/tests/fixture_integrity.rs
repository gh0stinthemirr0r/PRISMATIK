//! Integrity checks for the fixed offline examples only. These assertions check
//! literal fixture fields, not provider parsing or point-in-time filtering.
//! Parser acceptance tests remain in parser_conformance.rs.

const HOLDINGS_XML: &str = include_str!("fixtures/13f.xml");
const HOLDINGS_JSON: &str = include_str!("fixtures/13f.json");
const TRANSACTION_XML: &str = include_str!("fixtures/form4.xml");

#[test]
fn holdings_fixtures_use_matching_fictional_identifiers() {
    assert!(HOLDINGS_XML.contains("<filerCik>0000000000</filerCik>"));
    assert!(HOLDINGS_JSON.contains(r#""filer_cik": 0,"#));
    assert_eq!(HOLDINGS_XML.matches("<infoTable>").count(), 2);
    assert_eq!(HOLDINGS_XML.matches("<cusip>").count(), 2);
    assert_eq!(HOLDINGS_JSON.matches(r#""cusip""#).count(), 1);
    for (issuer, id) in [
        ("TEST ISSUER 1", "TEST-0001"),
        ("TEST ISSUER 2", "TEST-0002"),
    ] {
        assert!(HOLDINGS_XML.contains(&format!("<nameOfIssuer>{issuer}</nameOfIssuer>")));
        assert!(HOLDINGS_XML.contains(&format!("<cusip>{id}</cusip>")));
    }
    assert!(HOLDINGS_JSON.contains(r#""issuer_name": "TEST ISSUER 1""#));
    assert!(HOLDINGS_JSON.contains(r#""cusip": "TEST-0001""#));
    assert!(HOLDINGS_JSON.contains(r#""shares": "120000""#));
    assert!(HOLDINGS_XML.contains("<sshPrnamt>120000</sshPrnamt>"));
}

#[test]
fn holdings_fixtures_distinguish_reporting_period_from_filing_date() {
    assert!(HOLDINGS_XML.contains("<periodEnd>2024-06-30</periodEnd>"));
    assert!(HOLDINGS_XML.contains("<filingDate>2024-08-14</filingDate>"));
    assert!(HOLDINGS_JSON.contains(r#""period_end": "2024-06-30""#));
    assert!(HOLDINGS_JSON.contains(r#""filing_date": "2024-08-14""#));
}

#[test]
fn transaction_fixture_uses_a_fictional_owner() {
    assert!(TRANSACTION_XML.contains("<issuerCik>0000000000</issuerCik>"));
    assert!(TRANSACTION_XML.contains("<rptOwnerName>TEST REPORTING OWNER</rptOwnerName>"));
    assert_eq!(
        TRANSACTION_XML
            .matches("<nonDerivativeTransaction>")
            .count(),
        1
    );
    assert!(TRANSACTION_XML.contains("<transactionCode>S</transactionCode>"));
    assert!(TRANSACTION_XML.contains("<transactionShares><value>5000</value></transactionShares>"));
    assert!(TRANSACTION_XML.contains("<filingDate>2024-10-17</filingDate>"));
}
