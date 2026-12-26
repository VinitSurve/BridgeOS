# Contributing to BridgeOS

Thank you for contributing to BridgeOS!

## Development Setup

1. Install Node.js 20+, `pnpm`, Rust toolchain, Java 17, Android SDK, and `scrcpy`.
2. Run `pnpm install && pnpm test && pnpm typecheck`.
3. Run Rust tests: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`.
4. Run Android unit tests: `cd apps/android && ./gradlew testDebugUnitTest`.

## Pull Request Checklist

- All existing and new tests pass (`pnpm test`, `cargo test`, `./gradlew testDebugUnitTest lintDebug`).
- No secrets, private keys, or `.env` files committed (`gitleaks` check).
- Protocol changes preserve `v` versioning and update `docs/api.md`.
- Security-sensitive changes update `docs/threat-model.md`.
