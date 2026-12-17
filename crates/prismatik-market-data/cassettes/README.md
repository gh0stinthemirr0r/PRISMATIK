# Offline market data examples

These seven files contain 26 synthetic HTTP exchanges authored for PRISMATIK's public source snapshot. The request paths, query keys, identifiers and response shapes exercise the local Rust adapters. All response bodies were constructed from scratch, without fetching or recording provider data. Each exchange has a `synthetic_` name and an `x-prismatik-fixture` response header.

Symbols, issuer numbers, series codes and service names identify test inputs. They confer no access to a service. Prices, volumes, rankings, reports, filing references and dates are illustrative. Never treat these examples as market observations, actual filings, investment evidence or an entitlement to redistribute provider data.

| File | How the example was constructed |
| --- | --- |
| [Alpaca](alpaca/demo.json) and [Finnhub](finnhub/demo.json) | Two invented AAPL sessions with closing prices of 43.25 and 41.50 and volumes of 320 and 640. One adapter reads rows, the other reads parallel arrays. Dates align while bar timestamps differ. |
| [CFTC](cftc/demo.json) | A sample contract with 57 long and 31 short positions, and a publication three days after the observation date. |
| [CoinGecko](coingecko/demo_markets.json) | Five example assets, synthetic rankings and venues, and an original profile with an invalid example domain. Three 30-day series begin at 120, 80 and 40. Each repeats daily changes of +0.75, −0.25, +1.25, −1.50 and +0.50. The high exceeds the larger endpoint by 0.50 and the low is 0.75 below the smaller one. |
| [FRED](fred/demo.json) | The two illustrative values 12.375 and 14.875 test availability and open-ended vintage intervals. |
| [SEC EDGAR](sec_edgar/demo.json) | Invented accession suffixes, filenames and financial facts exercise exact filing matches, amendments and unmatched share counts. Any URLs assembled by tests are for string comparisons only. |
| [Unusual Whales](unusual_whales/flow_alerts.json) | One invented call print with three contracts and a premium of 18,750 cents. The example belongs to a separate adapter draft. |

The [replay transport](../src/cassette.rs) matches requests locally and cannot contact a data provider. To check the active adapters, run `cargo test --locked -p prismatik-market-data --lib --test adapter_conformance` from the repository root.
