# macOS native app completion plan

Status: implemented and validated locally on Apple Silicon. See
[validation and remaining release work](macos-native-app-validation.md).

## Intended experience

MoneySiren is a local-first menu-bar utility for checking AI/cloud usage and
expected costs without keeping a browser or terminal open. This interpretation
comes from the requests for downloadable installers, npm installation, and a
HUD that remains accessible from the macOS menu bar after being hidden.

- Open the installed app from Finder; it prepares its local runtime and shows
  the HUD, with a loading/retry screen while the runtime is starting.
- Keep a menu-bar icon available while the app is running.
- Hide the HUD with its minimize control; restore it through the menu-bar menu.
- Preserve the existing one-line HUD as a separately named compact-view action.
- Closing a window keeps the utility running; an explicit Quit action ends it.
- Open the existing dashboard and connection settings from the menu bar.
- Preserve configured widgets, font size, opacity, position, and always-on-top
  preferences. Use the macOS language preference when launched from Finder.
- Reopening the app restores the existing instance instead of spawning another
  runtime or another menu-bar icon.

## Evidence and gaps

- `apps/tray/src-tauri/src/main.rs` already creates a macOS template menu-bar
  icon and native dashboard/HUD windows using the existing local web UI.
- That entrypoint expects a running server. The tray README explicitly says
  that the app does not embed or auto-start the web runtime.
- `apps/cli/src/desktop-runtime.ts` starts the installed web runtime with the
  current Node executable and launches the HUD separately. A recorded running
  HUD currently returns success without explicitly restoring its hidden window.
- `apps/web/components/HudDashboard.tsx` intercepts the minimize control and
  enters compact mode. The hide fallback in `HudWindowControls.tsx` is not the
  active behavior for that screen.
- The native menu has six static actions. Native OS notification delivery and
  start-at-login integration are documented as future work.
- `.github/workflows/desktop-release.yml` already has macOS app archives,
  signing/notarization checks, and candidate/public npm smoke jobs. Its macOS
  build uses one runner architecture, and the CLI asset selector does not yet
  select by CPU architecture.

## Proposed implementation slices

1. Complete macOS window behavior in the existing Tauri app: hide/restore,
   close-to-menu-bar, explicit quit, single-instance reopening, and distinct
   compact-view controls. Preserve Windows behavior.
2. Make the app independently launchable: package a pinned macOS Node runtime
   and the built web runtime; start on loopback, wait for health, and display
   retryable startup failures. Coordinate with the existing CLI runtime state;
   reuse only a verified compatible runtime and stop only app-owned processes.
3. Package a downloadable `.dmg` and an npm-compatible `.app.tar.gz`. Start
   local execution validation on this Apple Silicon Mac; make architecture
   selection explicit and do not advertise Intel support without its build and
   smoke verification. Keep `msiren hud` working with the same application.
4. Update macOS release preparation for the embedded executable and resources,
   preserving signature/notarization verification. Actual certificate setup and
   public release remain separate from local development validation.

## Boundaries

- Reuse the dashboard, sanitized APIs, and local SQLite data. No provider auth
  redesign, new secret storage, telemetry, or hosted service is part of this work.
- Finder-launched apps do not normally receive shell environment credentials.
  Explain unavailable providers in the UI and document the existing CLI/env
  launch path; do not read shell profiles or credential files to work around it.
- Start-at-login, dynamic cost text in the menu bar, native notifications, and
  automatic updates are follow-up features, not prerequisites for this slice.
- Do not change the user's login items or install/publish the app during build
  preparation. Local launch checks use isolated fake data and owned processes.

## Verification and acceptance

- Test runtime ownership, port conflicts, failed startup/retry, repeated launch,
  architecture selection, and CLI/native interoperability where affected.
- Run affected TypeScript tests/typechecks, native compile/checks, release
  workflow tests, secret scan, and diff checks.
- Build an actual local `.app` and exercise it with fake data: Finder launch
  without an existing server, HUD rendering, hide/restore, close, dashboard,
  repeated launch, and quit cleanup. Verify offline startup of bundled assets.
- Validate `.dmg`/archive contents and isolated npm installation. Treat signing,
  notarization, Gatekeeper acceptance, and public npm availability as distinct
  checks, never as consequences of a successful local build.

Baseline: `node tools/scripts/check-tray-native.mjs` passed on this Mac. Rust,
Node, Xcode, and workspace dependencies are present. No native compile or GUI
launch was performed during this analysis; no implementation changes made.
