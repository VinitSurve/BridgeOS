# BridgeOS Testing Strategy

## Test Suites

1. **Shared Crypto & Protocol (`packages/crypto`, `packages/protocol`)**: `pnpm -r --filter './packages/*' test`
   - ECDSA P-256 signing/verification, ECDH + HKDF + AES-GCM key derivation, canonical JSON ordering, ReplayGuard, path traversal sanitization, Zod schema limits.
2. **Cloudflare Worker (`cloud/worker`)**: `pnpm --filter @bridgeos/worker test` + live `wrangler dev --local` integration check.
   - Free-tier ICE config, SQLite Durable Object registration, key-hijack rejection, replay rejection, disallowed content relay blocking, device revocation.
3. **Desktop (`apps/desktop`)**:
   - TypeScript/Vitest: `pnpm --filter @bridgeos/desktop test`
   - Rust unit tests: `cargo test --manifest-path apps/desktop/src-tauri/Cargo.toml`
4. **Android (`apps/android`)**:
   - JVM unit tests: `./gradlew testDebugUnitTest`
   - Real-device instrumentation tests (`RealDeviceIntegrationTest`): `./gradlew connectedDebugAndroidTest`
5. **End-to-End Hardware Tests**:
   - Real Redmi 10 Prime over USB & LAN (`adb`, live WebSocket bridge, file transfer + SHA-256, `scrcpy` mirroring, cellular audio probe).

See [test-results.md](./test-results.md) for exact recorded command outputs and hardware status.
