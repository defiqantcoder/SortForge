# SortForge

[![CI](https://github.com/defiqantcoder/SortForge/actions/workflows/ci.yml/badge.svg)](https://github.com/defiqantcoder/SortForge/actions/workflows/ci.yml)
[![Security](https://github.com/defiqantcoder/SortForge/actions/workflows/security.yml/badge.svg)](https://github.com/defiqantcoder/SortForge/actions/workflows/security.yml)

**SortForge** is a desktop folder organizer for Windows built with **Tauri v2**, **Rust**, **React**, and **TypeScript**. It scans messy folders (such as `Downloads`, `Desktop`, or `Documents`), classifies files using rules or optional AI, previews every move before touching disk, and records reversible batch undo logs.

## Features

- **Deep file scanning** (`scan_folder`)
  - Text snippet extraction for PDF (`pdf-extract`), DOCX (`quick-xml`), and plain-text/code files
  - Windows PE `VersionInfo` and Authenticode signature-table inspection (`pelite`)
  - Streaming SHA-256 hashing for exact duplicate detection
  - Protected-file safeguards (partial downloads `.crdownload`/`.part`/`.tmp`, `.lnk` shortcuts, system files, dotfiles, read-only, and exclusively locked files)
- **Safe dry-run execution** (`execute_sort_batch`)
  - Conflict handling modes: **Rename** (never clobbers existing files), **Skip**, and **Overwrite**
  - Optional per-executable `.zip` compression and per-subfolder `.zip` archiving (including nested `.exe.zip` archives)
  - Path-traversal protection on destination paths
- **Multi-batch undo** (`load_move_logs`, `undo_batch`)
  - Persists history to `<baseDir>/sortforge_move_log.json`
  - Restores moved and zipped files, cleans up empty destination folders, and updates the log on disk
- **Custom sorting rules** (`load_rules`, `save_rules`)
  - JSON import/export and app-data persistence (`sortforge_rules.json`)
- **Live folder watcher**
  - Watches for newly created files via `notify` and notifies the UI

## Prerequisites

- **Node.js** 22+ and npm
- **Rust** stable toolchain (via `rustup`)
- **Windows**: WebView2 runtime and Visual Studio C++ Build Tools (required for Tauri desktop builds and `.msi`/NSIS installers)

## Getting Started

```bash
# Install frontend dependencies
npm install

# Run the browser preview / dev server
npm run dev

# Run the desktop app in dev mode (Tauri)
npm run tauri dev
```

Copy `.env.example` to `.env` if you want to configure optional AI classification settings.

## Testing & Verification

```bash
# Frontend unit tests (node:test via tsx)
npm test

# TypeScript typecheck
npm run lint

# Frontend production build
npm run build

# Rust unit & integration tests
npm run test:rust
# or directly:
cargo test --manifest-path src-tauri/Cargo.toml --all-targets

# Rust formatting & linting
cargo fmt --manifest-path src-tauri/Cargo.toml --all -- --check
cargo clippy --manifest-path src-tauri/Cargo.toml --all-targets
```

## Building Windows Installers

```bash
npm run tauri build
```

Installers are written to:

- `src-tauri/target/release/bundle/msi/*.msi`
- `src-tauri/target/release/bundle/nsis/*.exe`

The [CI workflow](.github/workflows/ci.yml) also builds and uploads these installers as the `sortforge-windows-installers` artifact on every passing run.

## Project Structure

```text
.
├── .github/
│   ├── dependabot.yml          # Weekly npm, Cargo, and Actions updates
│   └── workflows/
│       ├── ci.yml              # Frontend checks, Rust fmt/clippy/test, MSI/NSIS bundle
│       └── security.yml        # CodeQL, cargo audit, npm audit, dependency review
├── src/                        # React + TypeScript UI & dry-run engine
│   ├── components/
│   └── services/
│       ├── fileEngine.ts
│       └── fileEngine.test.ts
├── src-tauri/                  # Tauri v2 Rust backend
│   ├── build.rs                # Embeds Windows manifest for app & test binaries
│   ├── capabilities/
│   ├── icons/
│   ├── src/
│   │   ├── lib.rs              # Core library (sortforge_lib) & Tauri commands
│   │   └── main.rs             # Thin desktop entrypoint
│   └── tests/                  # Integration test suites
│       ├── common/mod.rs
│       ├── scan_folder.rs
│       ├── execute_sort_batch.rs
│       ├── undo_and_logs.rs
│       └── rules.rs
├── SECURITY.md                 # Vulnerability reporting policy
└── package.json
```

## Security

Automated security checks include CodeQL (`javascript-typescript`, `rust`, `actions`), `cargo audit` (RustSec), `npm audit`, Dependabot alerts and updates, secret scanning with push protection, and PR dependency review. See [SECURITY.md](SECURITY.md) for reporting vulnerabilities.

## Contributing

1. Create a feature branch from `main`.
2. Ensure `npm test`, `npm run lint`, `npm run build`, and `cargo test --all-targets` pass.
3. Open a pull request and wait for the **CI** and **Security** checks to pass.
