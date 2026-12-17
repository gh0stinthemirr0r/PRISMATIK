# PRISMATIK v0.1 source archive

**Archived and disabled.** This historical server and UI are included for code
review only. Do not deploy them, supply credentials or connect them to a broker.
The [current project guide](../README.md) describes the supported desktop scope.

The original prototype could print a bearer token, inject it into a web page
and send it in a WebSocket URL. It allowed a configurable network bind and
contained broker order routes. Those patterns could expose local credentials
or lead to unintended orders. The prototype also includes unfinished API
contracts and historical dependency versions without a current security review.

In this publication the server exits before configuration, networking or
session startup. Its retained host setting is loopback only. The authenticated
routes deny access. The broker adapter cannot load credentials or submit paper
or live orders. The UI has no launch scripts, credential transport or working
network client. The simulator, strategy and session code remain for inspection.
No legacy feature is part of the supported terminal.

## Attribution

Mythos Systems · Prismatik v0.1.0
Author: gh0stinthemirr0r · 2026-07-07

The [Apache License 2.0](../LICENSE) and [project notices](../NOTICE) apply.
