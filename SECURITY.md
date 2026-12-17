# Security Policy

PRISMATIK is developed by Mythos Systems for research and execution workflows.
Please report suspected vulnerabilities responsibly and do not disclose them in
public issues.

## Reporting a vulnerability

Use [GitHub private vulnerability reporting](https://github.com/gh0stinthemirr0r/PRISMATIK/security/advisories/new).
Remove API keys, session tokens, account identifiers and private observations
from reproduction data. Use synthetic inputs whenever possible.
Include the following information in the private report.

- Affected component and version or commit
- Reproduction steps or a minimal proof of concept
- Impact on credentials, orders, market data or audit records
- Suggested mitigations

We will acknowledge a report within five business days and coordinate a
remediation and disclosure timeline with the reporter. Do not test against
accounts, data, or systems you do not own or have explicit permission to assess.

## Scope

High-priority concerns include authentication and authorization boundaries,
secret handling, unsafe deserialization, execution controls, dependency supply
chain risks, and tampering with audit or determinism guarantees.
