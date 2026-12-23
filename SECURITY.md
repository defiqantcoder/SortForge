# Security Policy

## Reporting a vulnerability

Please report security issues privately via GitHub's
[private vulnerability reporting](https://github.com/defiqantcoder/SortForge/security/advisories/new)
rather than opening a public issue. You should receive a response within 7 days.

## Supported versions

Only the latest release on `main` receives security fixes.

## Automated checks

- **CodeQL** (JavaScript/TypeScript, Rust, GitHub Actions) on every push, PR, and weekly.
- **cargo audit** (RustSec advisory DB) and **npm audit** on every push and PR.
- **Dependency review** blocks PRs that introduce high-severity vulnerable dependencies.
- **Dependabot** security and version updates for npm, Cargo, and GitHub Actions.
- **Secret scanning** with push protection.
