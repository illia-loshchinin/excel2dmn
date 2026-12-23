# Security Policy

## Threat model

The CLI and library convert local files under the operator's account. Use trusted configuration,
a private working directory and an output directory controlled by the operator. Inspect received
workbooks and DMN files before deploying the resulting business rules.

- Conversion and import run locally. Dependency installation, CI, publishing and engine tests
  have separate requirements. Build tooling and the Node.js test harness launch subprocesses.
- The converter parses FEEL syntax without evaluating it. A downstream decision engine evaluates
  the resulting rules. A passing syntax check cannot establish business correctness.
- The default configuration sanitizes decision IDs. Operators can change the ID policy, filename
  template and explicit output destinations. Generated paths are checked lexically against the
  configured directory. Keep that directory free of untrusted links and concurrent writers.
- Configuration is validated against a schema. The merge skips reserved keys when traversing
  objects. Keep configuration files and regular expressions under operator control.
- Diagnostics are opt-in local files created exclusively with owner-only permissions where supported.
  Choose a new destination. Inspect messages, labels, identifiers and configuration values
  before sharing a bundle. They can contain sensitive data.

## Received files and hosted use

ExcelJS loads workbooks into memory. For files from outside the trust boundary, use a dedicated
worker with CPU, memory, process and time limits. The [Compose sandbox](docs/DOCKER-SANDBOX.md)
restricts networking and mounts inputs read-only. Its limits apply when the supplied Compose
configuration is used. Keep the writable output mount separate from inputs and secrets.

A hosted service needs its own upload limits, storage isolation, access controls and cleanup.
Keep selection regexes and output destinations outside the request payload.

## Supported versions

The latest published minor version receives fixes.

## Reporting a vulnerability

Please **do not open a public issue** for security problems. Use GitHub's
[private vulnerability reporting](https://docs.github.com/en/code-security/security-advisories/guidance-on-reporting-and-writing-information-about-vulnerabilities/privately-reporting-a-security-vulnerability)
on this repository, or email the maintainer. We aim to acknowledge within 7 days.
