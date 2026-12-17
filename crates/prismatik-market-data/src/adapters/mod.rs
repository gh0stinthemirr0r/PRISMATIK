//! Provider adapters.
//!
//! Spec: `DOCS/spec/PROVIDER_ADAPTERS.md`.

pub mod alpaca;
pub mod cftc;
pub mod coingecko;
pub mod finnhub;
pub mod fred;
pub mod kraken;
pub mod sec_edgar;
// NOTE: `unusual_whales.rs` exists on disk but is intentionally NOT declared
// here. It depends on `prismatik-options`, which itself depends on this crate
// — a layering cycle. It will compile once the shared option-print types are
// moved down to `prismatik-domain`. Until then it stays uncompiled rather than
// breaking the workspace. Do not delete it (briefing §1: the orphaned module
// is the spec).

pub use alpaca::{AlpacaAdapter, AlpacaError};
pub use cftc::{CftcAdapter, CftcError};
pub use coingecko::{demo_cassette_json, CoinGeckoAdapter, CoinGeckoAuth, CoinGeckoError};
pub use finnhub::{FinnhubAdapter, FinnhubError};
pub use fred::{FredAdapter, FredError};
pub use kraken::KrakenAdapter;
pub use sec_edgar::{SecEdgarAdapter, SecEdgarError};

// A normal map silently replaces an earlier row when a provider repeats a
// symbol. Directory and watch responses must have one unambiguous mapping.
struct SymbolRows<T>(std::collections::BTreeMap<String, T>);

impl<'de, T: serde::Deserialize<'de>> serde::Deserialize<'de> for SymbolRows<T> {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct Rows<T>(std::marker::PhantomData<T>);
        impl<'de, T: serde::Deserialize<'de>> serde::de::Visitor<'de> for Rows<T> {
            type Value = SymbolRows<T>;

            fn expecting(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
                f.write_str("an object of distinct instrument rows")
            }

            fn visit_map<A: serde::de::MapAccess<'de>>(
                self,
                mut input: A,
            ) -> Result<Self::Value, A::Error> {
                let mut rows = std::collections::BTreeMap::new();
                while let Some((key, value)) = input.next_entry()? {
                    if rows.len() >= 16_384 || rows.insert(key, value).is_some() {
                        return Err(serde::de::Error::custom("Invalid instrument directory"));
                    }
                }
                Ok(SymbolRows(rows))
            }
        }
        d.deserialize_map(Rows(std::marker::PhantomData))
    }
}
