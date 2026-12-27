use serde::{Deserialize, Serialize};
use std::{fs, path::PathBuf};
use tauri::{
    image::Image,
    menu::{Menu, MenuItem, PredefinedMenuItem},
    tray::TrayIconBuilder,
    AppHandle, Emitter, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder, WindowEvent, Wry,
};
#[cfg(target_os = "windows")]
use windows::Win32::Globalization::GetUserDefaultLocaleName;
#[cfg(target_os = "macos")]
mod macos_runtime;

const DEFAULT_DASHBOARD_BASE_URL: &str = "http://127.0.0.1:3000";
const DESKTOP_MODE_ENV_KEY: &str = "MONEYSIREN_DESKTOP_MODE";
const WEB_URL_ENV_KEY: &str = "MONEYSIREN_WEB_URL";
const LOCALE_ENV_KEY: &str = "MONEYSIREN_LOCALE";
const HUD_WINDOW_STATE_FILE: &str = "hud-window-state.json";
const HUD_DEFAULT_WIDTH: f64 = 340.0;
const HUD_DEFAULT_HEIGHT: f64 = 360.0;
const LOCALE_ENV_KEYS: [&str; 6] = [
    LOCALE_ENV_KEY,
    "LANGUAGE",
    "LC_ALL",
    "LC_MESSAGES",
    "LANG",
    "MONEYSIREN_LANGUAGE",
];
const TRAY_ACTIONS: [TrayAction; 6] = [
    TrayAction::new("show-hud", TrayRoute::Hud, false),
    TrayAction::new("open-dashboard", TrayRoute::DashboardOverview, false),
    TrayAction::new("open-today-live", TrayRoute::TodayLive, false),
    TrayAction::new("open-connections", TrayRoute::Connections, false),
    TrayAction::new(
        "open-notification-settings",
        TrayRoute::NotificationSettings,
        false,
    ),
    TrayAction::new("quit", TrayRoute::None, true),
];

const LOCAL_API_ENDPOINTS: [&str; 5] = [
    "/api/local/desktop-runtime",
    "/api/local/health",
    "/api/local/open-external",
    "/api/local/tray-menu",
    "/api/local/notification-digest",
];

#[derive(Clone, Copy)]
struct TrayAction {
    id: &'static str,
    route: TrayRoute,
    separator_before: bool,
}

impl TrayAction {
    const fn new(id: &'static str, route: TrayRoute, separator_before: bool) -> Self {
        Self {
            id,
            route,
            separator_before,
        }
    }
}

#[derive(Clone, Copy)]
enum TrayRoute {
    Hud,
    DashboardOverview,
    TodayLive,
    Connections,
    NotificationSettings,
    None,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrayNativeAction {
    id: &'static str,
    label: &'static str,
    url_path: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct TrayNativeStatus {
    local_only: bool,
    secrets_returned: bool,
    dashboard_base_url: String,
    hud_available: bool,
    notifications_available: bool,
    locale: &'static str,
    actions: Vec<TrayNativeAction>,
    allowed_local_api_endpoints: &'static [&'static str],
}

#[derive(Clone, Copy, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
struct HudWindowState {
    x: i32,
    y: i32,
    width: u32,
    height: u32,
}

fn main() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "macos")]
    let builder = builder.plugin(tauri_plugin_single_instance::init(|app, _, _| {
        macos_runtime::restore(app);
    }));
    builder
        .setup(|app| {
            let handle = app.handle().clone();
            let menu = build_tray_menu(app.handle())?;
            #[cfg(target_os = "macos")]
            let icon = Image::from_bytes(include_bytes!("../icons/tray-macos-template.png"))?;
            #[cfg(not(target_os = "macos"))]
            let icon = Image::from_bytes(include_bytes!("../icons/tray.png"))?;
            let desktop_mode = desktop_mode();

            let tray_builder = TrayIconBuilder::with_id("moneysiren-tray")
                .icon(icon)
                .tooltip(if desktop_mode == DesktopMode::Hud {
                    "MoneySiren HUD"
                } else {
                    "MoneySiren"
                });
            #[cfg(target_os = "macos")]
            let tray_builder = tray_builder.icon_as_template(true);

            tray_builder
                .menu(&menu)
                .show_menu_on_left_click(true)
                .on_menu_event(move |app_handle, event| {
                    handle_tray_action(app_handle, event.id().as_ref());
                })
                .build(&handle)?;

            #[cfg(target_os = "macos")]
            {
                app.set_activation_policy(tauri::ActivationPolicy::Accessory);
                macos_runtime::start(app.handle());
            }
            #[cfg(not(target_os = "macos"))]
            if desktop_mode == DesktopMode::Hud {
                if let Some(window) = app.get_webview_window("main") {
                    let _ = window.hide();
                }
                if let Err(error) = open_hud_window(app.handle()) {
                    eprintln!("{error}");
                }
            } else {
                let locale = current_locale();
                navigate_dashboard_route(
                    app.handle(),
                    &format!("/{}/dashboard/overview", locale.code()),
                );
            }

            Ok(())
        })
        .on_window_event(|window, event| {
            #[cfg(target_os = "macos")]
            if let WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                let _ = window.hide();
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (window, event);
        })
        .invoke_handler(tauri::generate_handler![
            open_dashboard_route,
            open_dashboard_route_external,
            open_dashboard_url_external,
            show_hud_window,
            tray_native_status,
            desktop_startup_status,
            retry_desktop_startup
        ])
        .build(tauri::generate_context!())
        .expect("failed to build MoneySiren tray")
        .run(|app, event| {
            #[cfg(target_os = "macos")]
            match event {
                tauri::RunEvent::Reopen { .. } => macos_runtime::restore(app),
                tauri::RunEvent::Exit => macos_runtime::stop(),
                _ => {}
            }
            #[cfg(not(target_os = "macos"))]
            let _ = (app, event);
        });
}

#[tauri::command]
fn desktop_startup_status() -> String {
    #[cfg(target_os = "macos")]
    return macos_runtime::status();
    #[cfg(not(target_os = "macos"))]
    "ready".into()
}

#[tauri::command]
fn retry_desktop_startup(app: AppHandle) {
    #[cfg(target_os = "macos")]
    macos_runtime::start(&app);
    #[cfg(not(target_os = "macos"))]
    let _ = app;
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum DesktopMode {
    Tray,
    Hud,
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum Locale {
    De,
    En,
    Es,
    Fr,
    Ko,
    Ja,
    Zh,
}

impl Locale {
    const fn code(self) -> &'static str {
        match self {
            Self::De => "de",
            Self::En => "en",
            Self::Es => "es",
            Self::Fr => "fr",
            Self::Ko => "ko",
            Self::Ja => "ja",
            Self::Zh => "zh",
        }
    }
}

fn desktop_mode() -> DesktopMode {
    match std::env::var(DESKTOP_MODE_ENV_KEY) {
        Ok(value) if value.trim().eq_ignore_ascii_case("hud") => DesktopMode::Hud,
        _ => DesktopMode::Tray,
    }
}

fn current_locale() -> Locale {
    for key in LOCALE_ENV_KEYS {
        if let Ok(value) = std::env::var(key) {
            if let Some(locale) = parse_locale_hint(&value) {
                return locale;
            }
        }
    }

    if let Some(value) = system_locale_hint() {
        if let Some(locale) = parse_locale_hint(&value) {
            return locale;
        }
    }

    Locale::En
}

#[cfg(target_os = "windows")]
fn system_locale_hint() -> Option<String> {
    let mut buffer = [0u16; 85];
    let length = unsafe { GetUserDefaultLocaleName(&mut buffer) };

    if length <= 1 {
        return None;
    }

    String::from_utf16(&buffer[..length as usize - 1]).ok()
}

#[cfg(target_os = "macos")]
fn system_locale_hint() -> Option<String> {
    let output = std::process::Command::new("/usr/bin/defaults")
        .args(["read", "-g", "AppleLocale"]).output().ok()?;
    output.status.success().then(|| String::from_utf8_lossy(&output.stdout).trim().to_string())
}

#[cfg(not(any(target_os = "windows", target_os = "macos")))]
fn system_locale_hint() -> Option<String> {
    None
}

fn parse_locale_hint(value: &str) -> Option<Locale> {
    for part in value.split(',') {
        let normalized = part
            .trim()
            .split(';')
            .next()
            .unwrap_or_default()
            .trim()
            .to_ascii_lowercase()
            .replace('_', "-");

        if normalized.is_empty() {
            continue;
        }

        let primary = normalized.split('-').next().unwrap_or_default();

        match primary {
            "de" => return Some(Locale::De),
            "es" => return Some(Locale::Es),
            "fr" => return Some(Locale::Fr),
            "ko" => return Some(Locale::Ko),
            "ja" => return Some(Locale::Ja),
            "zh" => return Some(Locale::Zh),
            "en" => return Some(Locale::En),
            _ => {}
        }
    }

    None
}

fn tray_action_label(action_id: &str, locale: Locale) -> &'static str {
    match locale {
        Locale::Ko => match action_id {
            "show-hud" => "HUD 열기",
            "open-dashboard" => "대시보드 열기",
            "open-today-live" => "오늘 실시간",
            "open-connections" => "연결 설정",
            "open-notification-settings" => "알림 설정",
            "quit" => "MoneySiren 종료",
            _ => "MoneySiren",
        },
        Locale::Ja => match action_id {
            "show-hud" => "HUDを開く",
            "open-dashboard" => "ダッシュボードを開く",
            "open-today-live" => "今日のライブ",
            "open-connections" => "接続設定",
            "open-notification-settings" => "通知設定",
            "quit" => "MoneySirenを終了",
            _ => "MoneySiren",
        },
        Locale::En | Locale::Zh | Locale::Es | Locale::Fr | Locale::De => match action_id {
            "show-hud" => "Open HUD",
            "open-dashboard" => "Open Dashboard",
            "open-today-live" => "Today Live",
            "open-connections" => "Connections",
            "open-notification-settings" => "Notification Settings",
            "quit" => "Quit MoneySiren",
            _ => "MoneySiren",
        },
    }
}

fn tray_action_url_path(action: TrayAction, locale: Locale) -> Option<String> {
    match action.route {
        TrayRoute::Hud => Some(format!("/hud?locale={}", locale.code())),
        TrayRoute::DashboardOverview => Some(format!("/{}/dashboard/overview", locale.code())),
        TrayRoute::TodayLive => Some(format!("/{}/dashboard/today", locale.code())),
        TrayRoute::Connections => Some(format!("/{}/settings/connections", locale.code())),
        TrayRoute::NotificationSettings => {
            Some(format!("/{}/settings/notifications", locale.code()))
        }
        TrayRoute::None => None,
    }
}

fn localized_tray_actions(locale: Locale) -> Vec<TrayNativeAction> {
    TRAY_ACTIONS
        .iter()
        .map(|action| TrayNativeAction {
            id: action.id,
            label: tray_action_label(action.id, locale),
            url_path: tray_action_url_path(*action, locale).unwrap_or_default(),
        })
        .collect()
}

fn build_tray_menu(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let menu = Menu::new(app)?;
    let locale = current_locale();

    for action in TRAY_ACTIONS {
        if action.separator_before {
            menu.append(&PredefinedMenuItem::separator(app)?)?;
        }

        let item = MenuItem::with_id(
            app,
            action.id,
            tray_action_label(action.id, locale),
            true,
            None::<&str>,
        )?;
        menu.append(&item)?;
    }

    Ok(menu)
}

fn handle_tray_action(app: &AppHandle, action_id: &str) {
    if action_id == "quit" {
        app.exit(0);
        return;
    }

    #[cfg(target_os = "macos")]
    if macos_runtime::base_url().is_none() {
        macos_runtime::restore(app);
        return;
    }

    if action_id == "show-hud" {
        if let Err(error) = open_hud_window(app) {
            eprintln!("{error}");
        }
        let _ = app.emit("moneysiren://tray-action", action_id);
        return;
    }

    if let Some(action) = TRAY_ACTIONS.iter().find(|action| action.id == action_id) {
        if let Some(url_path) = tray_action_url_path(*action, current_locale()) {
            navigate_dashboard_route(app, &url_path);
            return;
        }
    }

    let _ = app.emit("moneysiren://tray-action", action_id);
}

fn navigate_dashboard_route(app: &AppHandle, url_path: &str) {
    let Some(window) = app.get_webview_window("main") else {
        return;
    };
    let url = format!("{}{}", dashboard_base_url(), url_path);
    let Ok(serialized_url) = serde_json::to_string(&url) else {
        return;
    };

    let _ = window.eval(&format!("window.location.href = {};", serialized_url));
    let _ = window.show();
    let _ = window.set_focus();
}

#[tauri::command]
fn open_dashboard_route(app: AppHandle, url_path: String) -> Result<(), String> {
    let Some(route_path) = sanitize_dashboard_route_path(&url_path) else {
        return Err("Invalid dashboard route path.".to_string());
    };

    navigate_dashboard_route(&app, route_path);
    Ok(())
}

#[tauri::command]
fn open_dashboard_route_external(url_path: String) -> Result<(), String> {
    let Some(route_path) = sanitize_dashboard_route_path(&url_path) else {
        return Err("Invalid dashboard route path.".to_string());
    };

    open_external_url(&format!("{}{}", dashboard_base_url(), route_path))
}

#[tauri::command]
fn open_dashboard_url_external(url: String) -> Result<(), String> {
    let Some(target_url) = sanitize_loopback_dashboard_url(&url) else {
        return Err("Invalid dashboard URL.".to_string());
    };

    open_external_url(target_url)
}

#[tauri::command]
fn show_hud_window(app: AppHandle) -> Result<(), String> {
    open_hud_window(&app)
}

fn sanitize_dashboard_route_path(url_path: &str) -> Option<&str> {
    if !url_path.starts_with('/') || url_path.starts_with("//") {
        return None;
    }

    if url_path.chars().any(|character| character.is_control()) {
        return None;
    }

    Some(url_path)
}

fn sanitize_loopback_dashboard_url(url: &str) -> Option<&str> {
    let trimmed = url.trim();

    if trimmed != url || trimmed.chars().any(|character| character.is_control()) {
        return None;
    }

    for prefix in ["http://127.0.0.1:", "http://localhost:"] {
        let Some(rest) = trimmed.strip_prefix(prefix) else {
            continue;
        };
        let (port_text, path) = rest.split_once('/').unwrap_or((rest, ""));

        if port_text.is_empty() || !port_text.chars().all(|character| character.is_ascii_digit()) {
            return None;
        }

        if port_text.parse::<u16>().is_err() {
            return None;
        }

        if !path.is_empty() && path.starts_with('/') {
            return None;
        }

        return Some(trimmed);
    }

    None
}

fn open_external_url(url: &str) -> Result<(), String> {
    #[cfg(target_os = "windows")]
    let result = std::process::Command::new("explorer.exe")
        .arg(url)
        .spawn()
        .or_else(|_| {
            std::process::Command::new("cmd")
                .args(["/C", "start", "", url])
                .spawn()
        });

    #[cfg(target_os = "macos")]
    let result = std::process::Command::new("open").arg(url).spawn();

    #[cfg(all(unix, not(target_os = "macos")))]
    let result = std::process::Command::new("xdg-open").arg(url).spawn();

    result
        .map(|_| ())
        .map_err(|error| format!("Failed to open dashboard route in browser: {error}"))
}

fn open_hud_window(app: &AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window("moneysiren-hud") {
        window.unminimize().map_err(|error| format!("Failed to unminimize HUD window: {error}"))?;
        window.show().map_err(|error| format!("Failed to show HUD window: {error}"))?;
        window.emit("moneysiren://restore-hud", ()).map_err(|error| format!("Failed to restore HUD layout: {error}"))?;
        window.set_focus().map_err(|error| format!("Failed to focus HUD window: {error}"))?;
        return Ok(());
    }

    let url = format!(
        "{}/hud?locale={}",
        dashboard_base_url(),
        current_locale().code()
    );
    let parsed_url = url
        .parse()
        .map_err(|error| format!("Failed to parse HUD URL {url}: {error}"))?;

    let saved_state = read_hud_window_state(app);
    let builder =
        WebviewWindowBuilder::new(app, "moneysiren-hud", WebviewUrl::External(parsed_url))
            .title("MoneySiren HUD")
            .inner_size(HUD_DEFAULT_WIDTH, HUD_DEFAULT_HEIGHT)
            .resizable(true)
            .decorations(false)
            .transparent(true)
            .shadow(false)
            .always_on_top(true)
            .skip_taskbar(false)
            .visible(false);

    let window = builder
        .build()
        .map_err(|error| format!("Failed to build HUD window: {error}"))?;

    // outer_size/outer_position are physical pixels, not builder logical coordinates.
    if let Some(state) = saved_state {
        window.set_size(tauri::PhysicalSize::new(state.width, state.height))
            .map_err(|error| format!("Failed to restore HUD size: {error}"))?;
        window.set_position(tauri::PhysicalPosition::new(state.x, state.y))
            .map_err(|error| format!("Failed to restore HUD position: {error}"))?;
    }
    attach_hud_window_state_listener(app, &window);
    window.show().map_err(|error| format!("Failed to show HUD window: {error}"))?;
    window.set_focus().map_err(|error| format!("Failed to focus HUD window: {error}"))?;
    Ok(())
}

fn attach_hud_window_state_listener(app: &AppHandle, window: &WebviewWindow) {
    let app = app.clone();
    let observed_window = window.clone();
    let state_window = window.clone();

    observed_window.on_window_event(move |event| {
        if matches!(event, WindowEvent::Moved(_) | WindowEvent::Resized(_)) {
            save_hud_window_state(&app, &state_window);
        }
    });
}

fn read_hud_window_state(app: &AppHandle) -> Option<HudWindowState> {
    let path = hud_window_state_path(app)?;
    let raw = fs::read_to_string(path).ok()?;
    let state = serde_json::from_str::<HudWindowState>(&raw).ok()?;

    normalize_hud_window_state(state)
}

fn save_hud_window_state(app: &AppHandle, window: &WebviewWindow) {
    let Ok(position) = window.outer_position() else {
        return;
    };
    let Ok(size) = window.outer_size() else {
        return;
    };
    let Ok(scale) = window.scale_factor() else {
        return;
    };
    // Compact mode is temporary. Preserve the previous full-window geometry.
    if size.to_logical::<f64>(scale).height < 80.0 {
        return;
    }
    let Some(state) = normalize_hud_window_state(HudWindowState {
        x: position.x,
        y: position.y,
        width: size.width,
        height: size.height,
    }) else {
        return;
    };
    let Some(path) = hud_window_state_path(app) else {
        return;
    };
    let Some(parent) = path.parent() else {
        return;
    };

    if fs::create_dir_all(parent).is_err() {
        return;
    }

    if let Ok(raw) = serde_json::to_string_pretty(&state) {
        let _ = fs::write(path, raw);
    }
}

fn hud_window_state_path(app: &AppHandle) -> Option<PathBuf> {
    #[cfg(target_os = "macos")]
    if let Some(directory) = std::env::var_os("MONEYSIREN_DESKTOP_DATA_DIR") {
        return Some(PathBuf::from(directory).join(HUD_WINDOW_STATE_FILE));
    }
    app.path()
        .app_config_dir()
        .ok()
        .map(|directory| directory.join(HUD_WINDOW_STATE_FILE))
}

fn normalize_hud_window_state(state: HudWindowState) -> Option<HudWindowState> {
    // Reject old persisted 38px compact windows (76 physical pixels on Retina).
    if state.width == 0 || state.height < 80 {
        return None;
    }

    if state.width > 4096 || state.height > 4096 {
        return None;
    }

    Some(state)
}

#[tauri::command]
fn tray_native_status() -> TrayNativeStatus {
    let locale = current_locale();

    TrayNativeStatus {
        local_only: true,
        secrets_returned: false,
        dashboard_base_url: dashboard_base_url(),
        hud_available: true,
        notifications_available: true,
        locale: locale.code(),
        actions: localized_tray_actions(locale),
        allowed_local_api_endpoints: &LOCAL_API_ENDPOINTS,
    }
}

fn dashboard_base_url() -> String {
    #[cfg(target_os = "macos")]
    if let Some(url) = macos_runtime::base_url() {
        return url;
    }
    std::env::var(WEB_URL_ENV_KEY)
        .ok()
        .and_then(|value| normalize_loopback_base_url(&value))
        .unwrap_or_else(|| DEFAULT_DASHBOARD_BASE_URL.to_string())
}

fn normalize_loopback_base_url(value: &str) -> Option<String> {
    let trimmed = value.trim().trim_end_matches('/');

    for prefix in ["http://127.0.0.1:", "http://localhost:"] {
        let Some(rest) = trimmed.strip_prefix(prefix) else {
            continue;
        };

        if rest.is_empty() || !rest.chars().all(|character| character.is_ascii_digit()) {
            return None;
        }

        let Ok(port) = rest.parse::<u16>() else {
            return None;
        };

        return Some(format!("{prefix}{port}"));
    }

    None
}

#[cfg(test)]
mod hud_window_tests {
    use super::*;

    #[test]
    fn ignores_persisted_compact_windows() {
        for (width, height) in [(278, 38), (556, 76), (0, 360), (340, 0)] {
            assert!(normalize_hud_window_state(HudWindowState { x: 0, y: 0, width, height }).is_none());
        }
    }

    #[test]
    fn preserves_full_physical_geometry_on_secondary_monitors() {
        let state = normalize_hud_window_state(HudWindowState { x: -680, y: 140, width: 680, height: 720 }).unwrap();
        assert_eq!((state.x, state.y, state.width, state.height), (-680, 140, 680, 720));
    }
}
