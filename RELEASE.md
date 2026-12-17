# Preparing a PRISMATIK source release

[Return to the setup guide](README.md) Â· [License](LICENSE) Â· [Attributions](NOTICE) Â· [Security](SECURITY.md)

## Extract a local candidate

From the checkout root, use Python 3.10 or newer. The [exporter](scripts/export_source.py) reads a [literal file list](scripts/source-files.txt) and uses only the standard library.

```sh
python -I -B scripts/export_source.py --check
python -I -B scripts/test_export_source.py
```

To create a review copy, supply a **new directory outside the checkout**. The parent directory must already exist. This example creates a sibling folder on Windows, macOS or Linux.

```sh
python -I -B scripts/export_source.py --output ../prismatik-source
```

The script validates every listed file before writing and creates `SHA256SUMS` last. It never initializes a repository, copies commit history, installs packages, publishes files or overwrites an existing directory. If the write fails, treat the partial directory as unusable and choose a new location. Run the preflight again from the candidate and compare the printed digest with the original.

## Review the scope

- First-party source spans the Rust crates, desktop terminal, Tauri shell, shared packages, sidecars, tests, deployment scaffolding and the separate [legacy apps](legacy-v0.1/README.md). Keep the legacy server isolated. Its execution features are outside the terminal's read-only design.
- Public guides cover [market feeds](DOCS/TERMINAL_REVIEW.md), [research tools](DOCS/TERMINAL_UI.md), [ChatGPT](DOCS/OPENAI.md) and [trade assistance proposals](DOCS/TRADE_ASSISTANCE.md).
- Excluded material includes third-party reference trees, planning archives, internal specifications, editor sessions, credentials, operator policies, generated state, dependency installations, private observations, and the cargo-vet imports cache containing third-party contacts. Review and regenerate the cache before relying on locked cargo-vet checks.
- The exporter substitutes a reserved example address in the SEC adapter's test user agent and an npm deprecation message. It stops on other unexpected email addresses and common credential patterns. These checks are heuristic. Review the actual snapshot separately.
- Selected offline Rust vectors and icons are pinned by digest. Some Rust modules embed their inputs at compile time. A digest establishes file identity only. Review provenance and redistribution rights for each pinned input, including provider cassettes and identifier mappings. Replace any uncleared vector with an independently authored test case and rerun the affected tests before distribution.

## Package the Windows x64 preview

Use a clean Windows build host, the pinned Rust toolchain and the reviewed Node.js 24.22.2 x64 runtime. The Windows notice generator checks the exact runtime digest. Use Python 3.11+ for packaging. The optional end-user relay scripts require Python 3.10+.

Install the JavaScript dependencies as described in the [build guide](README.md#run-locally). In PowerShell at the source root, remap local paths before compiling. The packaging command requires an empty output directory outside the checkout.

```powershell
$env:PRISMATIK_OFFLINE = "1"
$env:CARGO_ENCODED_RUSTFLAGS = @(
  "--remap-path-prefix=$((Get-Location).Path)=/src/prismatik"
  "--remap-path-prefix=$env:USERPROFILE=/build"
  "--remap-path-prefix=$($env:USERPROFILE.Replace('\','/'))=/build"
  "--remap-path-prefix=\\?\$((Get-Location).Path)=/src/prismatik"
) -join [char]31
$env:CARGO_PROFILE_RELEASE_STRIP = "symbols"
Push-Location apps/desktop
pnpm tauri build --no-bundle -- --locked
Pop-Location
cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml --release --locked --features tauri/custom-protocol --lib -- --include-ignored
python -I -B scripts/third_party_notices.py
New-Item -ItemType Directory -Path ../prismatik-artifacts
python -I -B scripts/package_windows.py ../prismatik-artifacts
```

Stop at any failed step. The offline setting disables provider requests in PRISMATIK. Dependency installation and the license generator still use network access. Review the notice text against the shipped dependencies and runtime, then test the extracted ZIP. The [packager](scripts/package_windows.py) validates the x64 executables, checks the runtime digest, inspects the archive contents and writes a SHA-256 checksum. An unsigned portable build should be labeled as such.

Tag only the reviewed source commit. Include the portable ZIP and its checksum in the same release. Verify both after downloading them from GitHub. Keep installers and other platforms out of a release until they have passed their own checks.

## Before publication

- [ ] Review every change to the allowlist, including new source, tests, schemas, assets and documentation. Use literal relative paths with forward slashes. Append one space and the lowercase SHA-256 of the exact bytes for each icon or test vector.
- [ ] Confirm first-party Apache-2.0 scope, third-party obligations, asset permissions, attribution and a working private security reporting channel. Do not publish credentials, account information, provider responses without clearance or personal contact details.
- [ ] Scan the candidate independently for secrets and private material. Check the verification digest before any builds modify the candidate. Review all CI jobs before enabling automation.
- [ ] From a separate test copy, run the [documented checks](README.md#verify-changes) with `PRISMATIK_OFFLINE=1`. Verify the supported operating systems, native packaging and legacy code separately. Record failures and incomplete gates.
- [ ] Approve the specific candidate and destination before external publication. Start public history from the reviewed snapshot. Keep the original checkout, worktrees and history private.
