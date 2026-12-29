# MoneySiren Tray Skeleton

This package is the EPIC-08 desktop tray thin-client skeleton. It is intentionally local-first and calls only sanitized MoneySiren local API endpoints.

Allowed local API reads:

- `GET /api/local/health`
- `GET /api/local/tray-menu`
- `GET /api/local/notification-digest`

The tray package must not collect, display, or persist provider credentials, prompt text, account IDs, project IDs, emails, webhook URLs, raw provider payloads, or raw SQLite rows. It does not import provider connectors, credential storage, or database modules.

## Contents

- `src/actions.ts`: the EPIC-08 tray action model.
- `src/local-api.ts`: loopback-only API client functions for the allowed endpoints.
- `src/notifications.ts`: pure TypeScript notification polling and suppression decisions.
- `src-tauri/`: Tauri v2 native tray scaffold with menu actions, icons, and release signing config generated in CI.

## Current Runtime Boundary

The Rust entrypoint creates the native tray menu, opens a Tauri dashboard window pointed at the local Next.js dashboard, and exposes a local-safe native status command. The TypeScript model still owns local API polling, quiet-hour suppression, pause handling, and fingerprint suppression tests. OS toast delivery and start-at-login persistence are the next native integration layer.

No provider connector, credential store, or database dependency is imported by the tray package.

## Native Development

Rust is required for native Tauri commands.

```bash
node tools/scripts/run-pnpm.mjs --filter @moneysiren/tray native:check
node tools/scripts/run-pnpm.mjs --filter @moneysiren/tray tauri:dev
node tools/scripts/run-pnpm.mjs --filter @moneysiren/tray tauri:build:unsigned
```

From the repository root, `npm run dev` starts the Next.js dashboard, waits for it to be ready, then starts this native taskbar/tray layer and Tauri dashboard window. Use `npm run dev:web` for a web-only session or `npm run dev:tray` for the tray layer only when the web dashboard is already running.

Use `npm run dev:hud` for HUD-only desktop mode. This still starts the local web dashboard as the data/rendering source, but the visible desktop surface is the native Tauri HUD window: transparent, undecorated, always on top, and hidden from the taskbar. The normal dashboard window is hidden in this mode.

For a production-style local run from the repository root, use `npm run build:local` and then `npm start`. This starts the built Next.js dashboard and launches the built unsigned Tauri executable for the current OS: `src-tauri/target/release/moneysiren-tray.exe` on Windows, or the macOS `.app` executable under `src-tauri/target/release/bundle/macos/MoneySiren Tray.app/Contents/MacOS/` with a release-binary fallback on macOS. Use `npm run start:web` for only the built web dashboard or `npm run start:tray` for only the built tray/Tauri executable when the web dashboard is already running.

`tauri:build:unsigned` creates platform-native unsigned development artifacts through Tauri from the same source tree. On Windows this produces the configured Windows bundle target for the local toolchain; on macOS this produces the app bundle target when run on macOS. Release signing is handled by GitHub Actions from repository secrets and does not require committing certificate material.

## Release Artifacts

The repository-level `desktop-release` GitHub Actions workflow builds signed source-free local release artifacts when the required repository secrets are configured:

- Windows NSIS installer.
- macOS notarized `.app` archive.
- Built web runtime archive.

Required signing secrets:

- `WINDOWS_CERTIFICATE`: base64-encoded Windows code-signing `.pfx`.
- `WINDOWS_CERTIFICATE_PASSWORD`: password for the Windows `.pfx`.
- `APPLE_CERTIFICATE`: base64-encoded Apple signing `.p12`.
- `APPLE_CERTIFICATE_PASSWORD`: password for the Apple `.p12`.
- `KEYCHAIN_PASSWORD`: temporary CI keychain password.
- `APPLE_ID`: Apple ID email for notarization.
- `APPLE_PASSWORD`: Apple app-specific password for notarization.
- `APPLE_TEAM_ID`: Apple Developer Team ID.

Optional repository variables:

- `WINDOWS_TIMESTAMP_URL`: defaults to `http://timestamp.digicert.com`.
- `WINDOWS_DIGEST_ALGORITHM`: defaults to `sha256`.
- `WINDOWS_TSP`: set to `true` for RFC 3161 timestamp servers.
- `APPLE_PROVIDER_SHORT_NAME`: required only when Apple notarization needs an explicit provider.

The macOS distribution built with `npm run build:macos` embeds Node and the
Next.js runtime. It starts its own loopback server when opened from Finder;
users do not need Node, npm, or an already running server. The minimal native
development build still expects `MONEYSIREN_WEB_URL` to point to a compatible
running dashboard. Windows keeps its existing CLI-managed runtime behavior.

### macOS app

Run `npm run build:macos` on the target Mac architecture. This downloads pinned
Node 24.15.0 from nodejs.org, verifies its official SHA256, includes its license,
and builds an `.app`, `.dmg`, and npm-compatible archive. Build prerequisites
are the workspace Node/pnpm dependencies, Rust, and Xcode. The installed app
does not download executable dependencies at startup.

- App: `src-tauri/target/release/bundle/macos/MoneySiren Tray.app`.
- DMG: `src-tauri/target/release/bundle/dmg/`.
- npm archive and checksum: repository `dist/macos/`.
- App-owned data: `~/Library/Application Support/MoneySiren/`.
- Minimize and close hide the window; use the menu-bar icon to restore it.
- Compact view has a separate control. Quit from the menu to stop the app and
  its server. A CLI-provided server is never stopped by the app.
- Reopening restores the existing app; it does not create another server.
- `msiren start`, `msiren hud`, and `msiren status` discover an app-owned server.
  When the app is closed, `msiren`, `msiren start`, and `msiren hud` open it.
  Installing the app does not install these commands; they come from the CLI package.
  `msiren stop` directs users to the app's Quit menu for app-owned processes.

`MONEYSIREN_WEB_URL` explicitly connects to an existing compatible loopback
runtime. `MONEYSIREN_DB_PATH` chooses a database, and
`MONEYSIREN_DESKTOP_DATA_DIR` isolates native metadata for local smoke checks.
Finder does not normally inherit terminal environment variables: missing
provider credentials require the existing CLI/env setup flow; the native app
does not read shell profiles or add a credential storage mechanism.

Local builds use ad-hoc signing for the bundled Node executable. They are not
Developer ID signed or notarized public releases. CI preserves the existing
Apple signing/notarization gates and signs the embedded executable with the
configured identity. Validate Gatekeeper on the published artifact separately.
CPU support is per artifact; an Intel build must be built and tested on Intel
before advertising it. The npm installer will not substitute the wrong CPU.

On macOS 27, the native build runner disables release symbol stripping to avoid
the upstream [Rust LINKEDIT issue](https://github.com/rust-lang/rust/issues/157750).

After publishing release assets, validate them from the repository root:

```bash
npm run release:signing:encode-windows -- "<path-to-windows-code-signing.pfx>"
npm run release:signing:check -- windows
npm run release:check -- v0.1.0
```

The encode helper writes `.tmp/codesign/windows-certificate.base64.txt` for the `WINDOWS_CERTIFICATE` repository secret without printing the private certificate to the terminal. Set `WINDOWS_CERTIFICATE_PASSWORD` in GitHub Secrets and in the local shell before running the signing readiness check. On Windows the release check also rejects installers whose Authenticode signature is missing, invalid, or signed by a different thumbprint than the release metadata. The GitHub Actions workflow can be run with `desktop_targets=windows`, `desktop_targets=macos`, or `desktop_targets=all`. Self-signed certificates are local-smoke-test only and do not fix public Windows publisher trust warnings.

Before signing secrets are ready, an unsigned prerelease or local smoke build can be checked explicitly:

```bash
npm run release:check -- v0.1.0-rc.1 --allow-unsigned-prerelease-windows
```

## Validation

```bash
pnpm --filter @moneysiren/tray test
pnpm --filter @moneysiren/tray typecheck
pnpm --filter @moneysiren/tray native:check
```
