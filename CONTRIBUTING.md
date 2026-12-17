# Contributing to PRISMATIK

Start with the [local setup and checks](README.md). Keep changes focused and include test commands, results and remaining limitations. If your work affects the interface, check keyboard access, narrow layouts and both light and dark palettes.

## Review checklist

- Keep credentials, personal data, provider payloads and account information out of commits. Use the [security policy](SECURITY.md) to report a vulnerability privately.
- Keep offline fixtures distinct from market observations. Show prices only with verified provenance and timestamps. Unavailable integrations should return explicit errors and include tests for that state.
- Preserve the difference between event time and observation time. Use completed information at each historical cutoff and check that changing later inputs leaves earlier decisions unchanged.
- Keep order permissions separate from model sign-in, account identity and data access. The current desk reads market data and supports local, supervised paper trades. Describe proposed work separately from implemented behavior.
- New Rust dependencies require cargo-vet coverage before merge, including safe-to-deploy review for first-party dependencies. Preserve upstream license notices and document any change to third-party inputs.
- Update the relevant [release inventory](scripts/source-files.txt) and [public guides](DOCS/TERMINAL_UI.md) when adding source.

## Automation templates

[Desktop checks](scripts/ci/desktop.yaml) and the [broader workspace jobs](scripts/ci/workspace.yaml) are GitHub Actions templates. They are inactive in this snapshot. The desktop checks run without market access and require no account keys. The broader jobs include experimental targets and a locked audit that require additional work. Review the workflows and pin actions before enabling automation in a repository you control.

## Test scope

Run `cargo test -p <crate>` for affected crates and report the targets that ran. For browser changes run `pnpm --filter @prismatik/desktop test:unit`, `pnpm check` and `pnpm build`. The full workspace and locked cargo-vet checks are additional release checks. A source snapshot excludes the private imports cache. See the [release checklist](RELEASE.md) for details.
