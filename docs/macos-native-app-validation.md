# macOS native application validation

Validated locally on 2026-09-29/30, on an Apple Silicon Mac. These are
working-tree artifacts at version 0.1.7, not a newly published npm release.

## Result

The self-contained app launches its bundled Node/Next runtime, opens the HUD,
and maintains a menu-bar presence. macOS minimize/close hide windows; compact
HUD mode has a separate control. Reopening restores the existing app. The CLI
discovers the native app's runtime without starting a duplicate server.

The user's first installed intermediate build failed because it omitted the
new parent-watch preload. Its bundle resource signature was also incomplete.
Packaging now includes the preload and signs Node, native libraries, and the
app bundle. A bundle-integrity gate rejects missing resources or invalid local
signatures. The installed application was replaced after standalone checks;
the previous application was moved to the local `.tmp/macos-app-backup.vA2pA5/`
backup. User data was not removed.

Confirmed the installed `/Applications/MoneySiren Tray.app` reaches the Korean
HUD. CLI `status` reports its web/HUD processes as running; `hud` restores that
same app PID. Left the working installed HUD open for the user.

## Changed files

- `apps/tray/src-tauri/src/{main,macos_runtime}.rs`: native startup, health
  readiness/retry, lifecycle, window behavior, language, and runtime ownership.
- `apps/tray/src-tauri/{Cargo.toml,Cargo.lock}`: macOS single-instance plugin and
  loopback HTTP client; lock resolution includes Tauri 2.12 and plugin 2.5.
- `apps/tray/src-tauri/{tauri.macos.conf.json,Entitlements.plist,assets/index.html}`:
  Mac bundle configuration, JIT entitlement, startup/retry screen.
- `apps/web/components/HudWindowControls.tsx`: distinct Mac compact and hide
  controls, preserving the prior Windows control behavior.
- `apps/web/app/api/local/health/route.ts`: product/protocol/PID metadata for
  runtime compatibility and process checks; no provider data.
- `apps/cli/src/{desktop-runtime,release-installer}.ts` and their tests:
  native runtime discovery/restoration and CPU-specific archive selection.
- `packages/runtime/src/desktop-app.ts`: user Applications directory discovery.
- `tools/scripts/{build-macos-app,merge-macos-bundle-config,verify-macos-bundle,
  smoke-macos-app}.mjs`: self-contained packaging and validation.
- `tools/scripts/lib/desktop-parent-watch.{cjs,test.mjs}`: orphan prevention.
- `tools/scripts/{run-tray-tauri,smoke-installed-package}.mjs`: macOS compiler
  workaround and isolated credential backend for automated smokes.
- `.github/workflows/desktop-release.yml`, `package.json`, native/install docs,
  and the approved plan: packaging, CI gates, commands, and usage.

## Commands and evidence

- `npm test`: all workspace suites passed, including 251 web and 66 CLI tests.
- `npm run typecheck` and `npm run lint`: all workspace packages passed.
- `cargo test --manifest-path apps/tray/src-tauri/Cargo.toml`: native health
  compatibility/owned-PID test passed.
- `node --test tools/scripts/lib/desktop-parent-watch.test.mjs`: parent-crash
  cleanup test passed.
- `npm run test:release-workflow`: 9 tests passed.
- `node tools/scripts/check-tray-native.mjs`: passed.
- `npm run build:macos`: web production build, native release compile, signed
  local app, DMG, and npm archive produced. Incremental rebuilds used
  `node tools/scripts/build-macos-app.mjs --skip-web-build` after native fixes.
- `node tools/scripts/verify-macos-bundle.mjs`: required resources, pinned Node
  execution without system Node, and deep strict local signature verification
  passed for both the build output and installed app.
- `node tools/scripts/smoke-macos-app.mjs`: isolated mock-data startup, bundled
  Node, HUD HTTP rendering, single instance, and forced-exit cleanup passed.
- `npm pack` plus `node tools/scripts/smoke-installed-package.mjs
  --candidate-dir dist/macos --tag v0.1.7 --source-commit <checkout HEAD>`:
  temporary-prefix npm install, mock sync, web/HUD startup, status, and stop
  passed. This verifies the working-tree candidate, not remote release assets.
- Native UI: observed the installed HUD and separate compact/minimize/close
  controls. Exercised minimize and restored the app. The UI tool reactivates
  the app during observation, so a sustained hidden-window screenshot was not
  captured. CLI restoration was independently confirmed with an unchanged PID.
- `npm run secret:scan` and `git diff --check`: passed.

## Artifacts

- Installed app: `/Applications/MoneySiren Tray.app`.
- DMG: `apps/tray/src-tauri/target/release/bundle/dmg/MoneySiren Tray_0.1.7_aarch64.dmg`.
- npm app archive: `dist/macos/MoneySiren.Tray-macos-arm64.tar.gz`.
- Native checksum manifest: `dist/macos/moneysiren-tray-macos-SHA256SUMS.txt`.

## Security impact and limits

The native app starts a loopback-only server and stops only its own child.
Explicitly connected CLI runtimes are not terminated by native quit. Process
discovery contains product/version, port, and PIDs only. Existing writable
stores are routed to Application Support rather than the signed bundle.
Provider auth, secret formats, and telemetry behavior are unchanged. Automated
smokes use an isolated home and empty vault so they do not read the user's
keychain. Final installed-app observation used the user's normal local setup.

Local signatures are ad-hoc: Developer ID signing, Apple notarization, public
Gatekeeper acceptance, GitHub release publication, and npm publication have not
been performed. The release workflow still gates these separately. Intel Mac
and Windows native compilation were not executed here. Start-at-login, native
notifications, dynamic menu-bar cost text, and auto-update remain follow-ups.

The local release build disables symbol stripping because of the documented
[Rust/macOS LINKEDIT issue](https://github.com/rust-lang/rust/issues/157750).

## 2026-09-30 compact / restore repair

Reproduced on the installed app: after entering the 278×38 compact HUD,
`node apps/cli/dist/apps/cli/src/index.js hud` reported a successful restore
with the same PID, but native UI inspection still showed the compact layout.
The saved window geometry also contained 278×38. Clicking the summary itself
could restore the window, but all window controls were hidden in compact mode.

Changes in this repair:

- `apps/tray/src-tauri/src/main.rs`: unminimize before showing an existing HUD,
  emit a layout-restore event on all native reopen paths, keep temporary compact
  geometry out of persisted state, and restore physical coordinates as physical
  coordinates instead of applying the display scale a second time.
- `apps/web/components/HudDashboard.tsx` and `apps/web/app/globals.css`: handle
  the native restore event and add an always-visible, drag-excluded restore
  button to the compact HUD.
- `apps/web/lib/hud-window-restore.ts` and its test: keep the original geometry
  until resizing/repositioning succeeds, allowing a failed restore to be retried.
- `apps/web/app/api/local/desktop-runtime/route.test.ts`: compare the canonical
  executable path; macOS `/var` → `/private/var` resolution caused an unrelated
  existing assertion to fail. The production launcher was not changed.

Checks completed: web tests 257/257 (including six restoration regressions),
Rust tests 3/3, workspace typecheck and lint, secret scan (561 files), and
`git diff --check`. Commands: `node tools/scripts/run-pnpm.mjs --filter
@moneysiren/web test`, `cargo test --manifest-path
apps/tray/src-tauri/Cargo.toml`, `npm run typecheck`, `npm run lint`,
`npm run secret:scan`.

Security impact: window geometry and local UI events only. No new permissions,
provider access, credential handling, telemetry, or external publication.

Artifact / installed-app verification for this repair:

- `npm run build:macos`: rebuilt the web bundle, Mac app, DMG and native npm
  archive; local bundle signature/integrity gate passed.
- `node tools/scripts/smoke-macos-app.mjs`: isolated mock startup, HTTP HUD,
  single instance and owned-server cleanup passed.
- Backed up the previous installed app to
  `.tmp/macos-restore-backup.0Iu0lh/MoneySiren Tray.app`, copied the rebuilt app
  into `/Applications`, and passed `node tools/scripts/verify-macos-bundle.mjs
  '/Applications/MoneySiren Tray.app'`.
- Native UI: compact HUD displayed an always-visible “원래 크기로 복원” button;
  clicking it restored the original 223×167 window. A second compact transition
  followed by the CLI `hud` command restored the full layout with the same
  native app PID. This is the exact reopen scenario that failed before repair.
- Clicked the hide/minimize control, issued `hud`, and observed the full HUD
  again with the same PID. As above, observation can activate the app; this does
  not establish a sustained hidden-state screenshot or an OS Dock-minimize test.
- Quit while compact, confirmed the app exited and persisted geometry remained
  223×167, then relaunched. Native UI showed the full HUD at the original size.
- The notification-preferences file hash was unchanged before/after testing.
  No user data was deleted; the fixed installed app was left running.

Remaining limits: local Apple Silicon build only; no public release, Developer
ID/notarization, Windows run, or multi-monitor display-scale change was tested
in this repair. Physical geometry handling has regression coverage but not a
live monitor-switch test.
