use crate::settings::{self, Navigation};
use muda::{Menu, MenuEvent, MenuItem, Submenu};
use std::{
    cell::{Cell, RefCell},
    collections::HashMap,
    error::Error,
    fs,
    path::{Path, PathBuf},
    ptr,
    rc::Rc,
    thread,
    time::Duration,
};
use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event::{Event, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    platform::windows::{IconExtWindows, WindowBuilderExtWindows, WindowExtWindows},
    window::{Icon, Window, WindowBuilder, WindowId},
};
use url::Url;
use webview2_com::{
    Microsoft::Web::WebView2::Win32::{
        COREWEBVIEW2_WEB_ERROR_STATUS, COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET, COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE,
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE, COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
        COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN, ICoreWebView2,
        ICoreWebView2NavigationCompletedEventArgs2,
    },
    NavigationCompletedEventHandler, WindowCloseRequestedEventHandler,
};
use windows_core::{BOOL, Interface};
use windows_sys::Win32::{
    Globalization::GetUserDefaultUILanguage,
    UI::{
        Shell::ShellExecuteW,
        WindowsAndMessaging::{
            IDYES, MB_DEFBUTTON2, MB_ICONERROR, MB_ICONINFORMATION, MB_ICONWARNING, MB_OK,
            MB_YESNO, MessageBoxW, SW_SHOWNORMAL,
        },
    },
};
use wry::{
    NewWindowFeatures, NewWindowResponse, WebContext, WebView, WebViewBuilder,
    WebViewBuilderExtWindows, WebViewExtWindows,
};

const RUNTIME_DOWNLOAD: &str =
    "https://developer.microsoft.com/microsoft-edge/webview2/#download-section";
const APP_TITLE: &str = "AgentFleets Desktop";
/// How long a hung page may delay closing the window.
const CLOSE_CHECK_TIMEOUT: Duration = Duration::from_millis(1500);
/// Ask the page the same question a browser asks before closing a tab. The panel
/// registers a beforeunload guard while a voice call is active. Also report the
/// current theme colour so the next launch opens without a white flash.
const CLOSE_CHECK: &str = r#"(() => {
  let guarded = false;
  try {
    const event = new Event('beforeunload', { cancelable: true });
    window.dispatchEvent(event);
    guarded = event.defaultPrevented;
  } catch {}
  const theme = document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? '';
  return { guarded, theme };
})()"#;
const THEME_COLOR: &str =
    r#"document.querySelector('meta[name="theme-color"]')?.getAttribute('content') ?? ''"#;

type Rgb = (u8, u8, u8);

// Clone is required to share the window target with popup handlers.
#[derive(Clone)]
enum Action {
    Menu(MenuEvent),
    SettingsInput(WindowId, String),
    ExternalLink(Url),
    /// A button on the packaged offline page.
    LocalPage(String),
    PanelLoaded,
    PanelUnreachable,
    ThemeColor(String),
    CloseChecked(u64, String),
    CloseTimedOut(u64),
    ClosePopup(WindowId),
    PopupTitle(WindowId, String),
}

// Drop the controller before its native window.
struct DesktopWindow {
    view: WebView,
    window: Window,
}

/// Navigation state of the main panel window.
struct PanelState {
    origin: Rc<RefCell<Url>>,
    /// Native code just asked for the offline page; allow that one local document.
    expect_local: Cell<bool>,
    /// The offline page is showing. Only then does the panel window accept IPC.
    offline: Cell<bool>,
    /// Last panel URL the window tried to open, retried from the offline page.
    resume: RefCell<Url>,
    failures: Cell<u32>,
}

/// Managed windows for `window.open` from the panel (file previews, broadcast view).
struct Popups {
    target: EventLoopWindowTarget<Action>,
    origin: Rc<RefCell<Url>>,
    proxy: EventLoopProxy<Action>,
    background: Rgb,
    windows: RefCell<HashMap<WindowId, DesktopWindow>>,
}

fn localized<'a>(zh: &'a str, en: &'a str) -> &'a str {
    if unsafe { GetUserDefaultUILanguage() } & 0x3ff == 0x04 {
        zh
    } else {
        en
    }
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain(Some(0)).collect()
}

fn dialog(owner: isize, message: &str, flags: u32) -> i32 {
    unsafe {
        MessageBoxW(
            owner as _,
            wide(message).as_ptr(),
            wide(APP_TITLE).as_ptr(),
            flags,
        )
    }
}

fn open_in_browser(owner: isize, url: &Url) {
    // ShellExecute receives one parsed HTTP(S) URL, never a command line.
    if !matches!(url.scheme(), "https" | "http") || !url.has_host() {
        return;
    }
    let result = unsafe {
        ShellExecuteW(
            owner as _,
            wide("open").as_ptr(),
            wide(url.as_str()).as_ptr(),
            ptr::null(),
            ptr::null(),
            SW_SHOWNORMAL,
        )
    };
    if result as isize <= 32 {
        dialog(
            owner,
            localized(
                "无法打开默认浏览器。",
                "Could not open the default browser.",
            ),
            MB_ICONERROR,
        );
    }
}

pub fn main() {
    if wry::webview_version().is_err() {
        let message = localized(
            "AgentFleets 需要 Microsoft Edge WebView2 Runtime。安装后重新打开应用。现在打开微软下载页？",
            "AgentFleets requires the Microsoft Edge WebView2 Runtime. Install it and reopen the app. Open the Microsoft download page?",
        );
        if dialog(
            0,
            &format!("{message}\n\n{RUNTIME_DOWNLOAD}"),
            MB_YESNO | MB_ICONINFORMATION,
        ) == IDYES
        {
            open_in_browser(
                0,
                &Url::parse(RUNTIME_DOWNLOAD).expect("valid WebView2 download URL"),
            );
        }
        return;
    }
    if let Err(err) = run() {
        dialog(0, &err.to_string(), MB_OK | MB_ICONERROR);
    }
}

fn window_builder(title: &str) -> WindowBuilder {
    WindowBuilder::new()
        .with_title(title)
        .with_window_icon(Icon::from_resource(32512, None).ok())
}

fn rgba((r, g, b): Rgb) -> (u8, u8, u8, u8) {
    (r, g, b, 255)
}

fn panel_menu(window: &Window, proxy: EventLoopProxy<Action>) -> Result<Menu, Box<dyn Error>> {
    let connection = MenuItem::with_id(
        "settings",
        localized("面板连接(&C)…", "&Connection…"),
        true,
        None,
    );
    let reload = MenuItem::with_id("reload", localized("刷新(&R)", "&Reload"), true, None);
    let menu = Menu::with_items(&[&Submenu::with_items(
        localized("面板(&P)", "&Panel"),
        true,
        &[&connection, &reload],
    )?])?;
    // The menu and HWND both stay alive through the event loop.
    unsafe {
        menu.init_for_hwnd(window.hwnd())?;
    }
    MenuEvent::set_event_handler(Some(move |event| {
        let _ = proxy.send_event(Action::Menu(event));
    }));
    Ok(menu)
}

/// Apply a navigation decision: stay, hand the link to the browser, or drop it.
fn route(decision: Navigation, proxy: &EventLoopProxy<Action>) -> bool {
    match decision {
        Navigation::Panel => true,
        Navigation::External(url) => {
            let _ = proxy.send_event(Action::ExternalLink(url));
            false
        }
        Navigation::Block => false,
    }
}

/// `NavigateToString` documents report as about:blank (older runtimes: data:).
fn is_local_document(raw: &str) -> bool {
    raw == "about:blank" || raw.starts_with("data:text/html")
}

fn new_window_handler(
    popups: Rc<Popups>,
) -> impl Fn(String, NewWindowFeatures) -> NewWindowResponse + 'static {
    move |raw, features| {
        let decision = settings::popup_navigation(&popups.origin.borrow(), &raw);
        if !route(decision, &popups.proxy) {
            return NewWindowResponse::Deny;
        }
        match popups.open(features) {
            Ok(webview) => NewWindowResponse::Create { webview },
            Err(_) => NewWindowResponse::Deny,
        }
    }
}

impl Popups {
    /// Open a panel popup in a window that keeps the panel's link rules.
    fn open(self: &Rc<Self>, features: NewWindowFeatures) -> Result<ICoreWebView2, Box<dyn Error>> {
        let size = features
            .size
            .map(|size| LogicalSize::new(size.width, size.height))
            .unwrap_or(LogicalSize::new(960., 720.));
        let mut builder = window_builder(APP_TITLE)
            .with_inner_size(size)
            .with_min_inner_size(LogicalSize::new(320., 240.))
            .with_background_color(rgba(self.background));
        if let Some(position) = features.position {
            builder = builder.with_position(LogicalPosition::new(position.x, position.y));
        }
        let window = builder.build(&self.target)?;
        let id = window.id();
        let origin = self.origin.clone();
        let navigation_proxy = self.proxy.clone();
        let title_proxy = self.proxy.clone();
        let view = WebViewBuilder::new()
            // A popup must share the opener's WebView2 environment and profile.
            .with_environment(features.opener.environment.clone())
            .with_background_color(rgba(self.background))
            .with_navigation_handler(move |raw| {
                route(
                    settings::popup_navigation(&origin.borrow(), &raw),
                    &navigation_proxy,
                )
            })
            .with_new_window_req_handler(new_window_handler(self.clone()))
            .with_document_title_changed_handler(move |title| {
                let _ = title_proxy.send_event(Action::PopupTitle(id, title));
            })
            .build(&window)?;
        let webview = view.webview();
        // `window.close()` from the page (e.g. a preview that became a download).
        let close_proxy = self.proxy.clone();
        let mut token = 0i64;
        unsafe {
            webview.add_WindowCloseRequested(
                &WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                    let _ = close_proxy.send_event(Action::ClosePopup(id));
                    Ok(())
                })),
                &mut token,
            )?;
        }
        self.windows
            .borrow_mut()
            .insert(id, DesktopWindow { view, window });
        Ok(webview)
    }
}

fn is_unreachable(status: COREWEBVIEW2_WEB_ERROR_STATUS) -> bool {
    [
        COREWEBVIEW2_WEB_ERROR_STATUS_SERVER_UNREACHABLE,
        COREWEBVIEW2_WEB_ERROR_STATUS_TIMEOUT,
        COREWEBVIEW2_WEB_ERROR_STATUS_ERROR_HTTP_INVALID_SERVER_RESPONSE,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_ABORTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CONNECTION_RESET,
        COREWEBVIEW2_WEB_ERROR_STATUS_DISCONNECTED,
        COREWEBVIEW2_WEB_ERROR_STATUS_CANNOT_CONNECT,
        COREWEBVIEW2_WEB_ERROR_STATUS_HOST_NAME_NOT_RESOLVED,
    ]
    .contains(&status)
}

/// Report top-level loads so network failures get the packaged offline page
/// instead of the runtime's generic error page.
fn watch_navigation(view: &WebView, proxy: EventLoopProxy<Action>) -> windows_core::Result<()> {
    let handler = NavigationCompletedEventHandler::create(Box::new(move |_, args| {
        let Some(args) = args else {
            return Ok(());
        };
        let mut success = BOOL::default();
        let mut status = COREWEBVIEW2_WEB_ERROR_STATUS_UNKNOWN;
        unsafe {
            args.IsSuccess(&mut success)?;
            args.WebErrorStatus(&mut status)?;
        }
        let http_status = args
            .cast::<ICoreWebView2NavigationCompletedEventArgs2>()
            .ok()
            .and_then(|args| {
                let mut code = 0;
                unsafe { args.HttpStatusCode(&mut code) }.ok().map(|_| code)
            })
            .unwrap_or(0);
        let action = if is_unreachable(status) || settings::is_gateway_failure(http_status) {
            Some(Action::PanelUnreachable)
        } else if success.as_bool() {
            Some(Action::PanelLoaded)
        } else {
            None
        };
        if let Some(action) = action {
            let _ = proxy.send_event(action);
        }
        Ok(())
    }));
    let mut token = 0i64;
    unsafe { view.webview().add_NavigationCompleted(&handler, &mut token) }
}

fn panel_view(
    window: &Window,
    context: &mut WebContext,
    state: Rc<PanelState>,
    popups: Rc<Popups>,
    proxy: EventLoopProxy<Action>,
    start_url: Option<&str>,
) -> Result<WebView, Box<dyn Error>> {
    let navigation_state = state.clone();
    let navigation_proxy = proxy.clone();
    let ipc_proxy = proxy.clone();
    let mut builder = WebViewBuilder::new_with_web_context(context)
        // Keep the runtime defaults, including Microsoft Defender SmartScreen.
        .with_additional_browser_args("")
        .with_background_color(rgba(popups.background))
        .with_navigation_handler(move |raw| {
            let state = &navigation_state;
            if state.expect_local.replace(false) && is_local_document(&raw) {
                return true;
            }
            let origin = state.origin.borrow().clone();
            let decision = settings::classify(&origin, &raw);
            if decision == Navigation::Panel {
                if let Ok(url) = Url::parse(&raw)
                    && url.origin() == origin.origin()
                {
                    state.resume.replace(url);
                }
                state.offline.set(false);
            }
            route(decision, &navigation_proxy)
        })
        .with_new_window_req_handler(new_window_handler(popups))
        // Only the packaged offline page may talk to the app; remote panel pages cannot.
        .with_ipc_handler(move |req| {
            if state.offline.get() && req.uri() == "about:blank" {
                let _ = ipc_proxy.send_event(Action::LocalPage(req.into_body()));
            }
        });
    if let Some(url) = start_url {
        builder = builder.with_url(url);
    }
    let view = builder.build(window)?;
    watch_navigation(&view, proxy)?;
    Ok(view)
}

fn connection_window(
    target: &EventLoopWindowTarget<Action>,
    owner: &Window,
    context: &mut WebContext,
    origin: &Url,
    proxy: EventLoopProxy<Action>,
) -> Result<DesktopWindow, Box<dyn Error>> {
    let window = window_builder(localized(
        "面板连接 · AgentFleets",
        "Panel connection · AgentFleets",
    ))
    .with_owner_window(owner.hwnd())
    .with_inner_size(LogicalSize::new(550., 420.))
    .with_min_inner_size(LogicalSize::new(415., 320.))
    .build(target)?;
    let id = window.id();
    // This WebView only ever contains packaged HTML.
    let view = WebViewBuilder::new_with_web_context(context)
        .with_additional_browser_args("")
        .with_html(settings::html(origin))
        .with_navigation_handler(|url| url == "about:blank")
        .with_new_window_req_handler(|_, _| NewWindowResponse::Deny)
        .with_ipc_handler(move |req| {
            if req.uri() == "about:blank" {
                let _ = proxy.send_event(Action::SettingsInput(id, req.into_body()));
            }
        })
        .build(&window)?;
    Ok(DesktopWindow { view, window })
}

fn change_panel(
    raw: &str,
    directory: &Path,
    state: &PanelState,
    view: &WebView,
) -> Result<(), Box<dyn Error>> {
    let url = settings::validate(raw)?;
    settings::save(directory, &url)?;
    let entry = settings::workbench_url(&url);
    state.origin.replace(url);
    state.resume.replace(entry.clone());
    state.failures.set(0);
    view.load_url(entry.as_str())?;
    Ok(())
}

/// Persist a reported theme colour if it changed.
fn remember_theme(directory: &Path, background: &mut Rgb, raw: &str) {
    if let Some(color) = settings::parse_color(raw)
        && color != *background
        && settings::save_background(directory, color).is_ok()
    {
        *background = color;
    }
}

fn run() -> Result<(), Box<dyn Error>> {
    let directory =
        PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or("LOCALAPPDATA is unavailable")?)
            .join("AgentFleets")
            .join("Desktop");
    fs::create_dir_all(&directory)?;
    let (panel, config_error) = match settings::load(&directory) {
        Ok(panel) => (panel.unwrap_or_else(settings::default_panel), None),
        Err(msg) => (settings::default_panel(), Some(msg)),
    };
    // Paint the last panel theme colour from the first frame instead of white.
    let mut background = settings::load_background(&directory);

    let event_loop = EventLoopBuilder::<Action>::with_user_event().build();
    let window = window_builder(APP_TITLE)
        .with_inner_size(LogicalSize::new(1180., 800.))
        .with_min_inner_size(LogicalSize::new(475., 360.))
        .with_background_color(rgba(background))
        .build(&event_loop)?;
    let proxy = event_loop.create_proxy();
    let menu = panel_menu(&window, proxy.clone())?;
    let entry = settings::workbench_url(&panel);
    let origin = Rc::new(RefCell::new(panel.clone()));
    let state = Rc::new(PanelState {
        origin: origin.clone(),
        expect_local: Cell::new(false),
        offline: Cell::new(false),
        resume: RefCell::new(entry.clone()),
        failures: Cell::new(0),
    });
    let popups = Rc::new(Popups {
        target: (*event_loop).clone(),
        origin,
        proxy: proxy.clone(),
        background,
        windows: RefCell::new(HashMap::new()),
    });
    // Cookies, IndexedDB and other browser data belong to the signed-in Windows user.
    let mut panel_context = WebContext::new(Some(directory.join("WebView2")));
    let mut settings_context = WebContext::new(Some(directory.join("SettingsWebView2")));
    let view = panel_view(
        &window,
        &mut panel_context,
        state.clone(),
        popups.clone(),
        proxy.clone(),
        config_error.is_none().then_some(entry.as_str()),
    )?;
    let panel_window = DesktopWindow { view, window };
    let mut connection = None;
    if let Some(error) = config_error {
        dialog(panel_window.window.hwnd(), &error, MB_ICONERROR);
        connection = Some(connection_window(
            &event_loop,
            &panel_window.window,
            &mut settings_context,
            &panel,
            proxy.clone(),
        )?);
    }
    let mut close_sequence = 0u64;
    let mut pending_close: Option<u64> = None;

    event_loop.run(move |event, target, flow| {
        *flow = ControlFlow::Wait;
        let _retain = (&menu, &panel_context);
        let owner = panel_window.window.hwnd();
        let view = &panel_window.view;
        let open_connection = |connection: &mut Option<DesktopWindow>,
                               settings_context: &mut WebContext| {
            if let Some(settings) = connection {
                settings.window.set_minimized(false);
                settings.window.set_focus();
                return;
            }
            match connection_window(
                target,
                &panel_window.window,
                settings_context,
                &state.origin.borrow(),
                proxy.clone(),
            ) {
                Ok(settings) => *connection = Some(settings),
                Err(err) => {
                    dialog(owner, &err.to_string(), MB_ICONERROR);
                }
            }
        };
        let retry = || view.load_url(state.resume.borrow().as_str());
        match event {
            Event::UserEvent(Action::Menu(event)) if event.id == "settings" => {
                open_connection(&mut connection, &mut settings_context);
            }
            Event::UserEvent(Action::Menu(event)) if event.id == "reload" => {
                // Reloading the offline page would only show it again.
                let result = if state.offline.get() {
                    retry()
                } else {
                    view.reload()
                };
                if let Err(err) = result {
                    dialog(owner, &err.to_string(), MB_ICONERROR);
                }
            }
            Event::UserEvent(Action::ExternalLink(url)) => open_in_browser(owner, &url),
            Event::UserEvent(Action::LocalPage(command)) if state.offline.get() => {
                match command.as_str() {
                    "retry" => {
                        let _ = retry();
                    }
                    "settings" => open_connection(&mut connection, &mut settings_context),
                    _ => {}
                }
            }
            Event::UserEvent(Action::PanelLoaded) if !state.offline.get() => {
                state.failures.set(0);
                let theme_proxy = proxy.clone();
                let _ = view.evaluate_script_with_callback(THEME_COLOR, move |result| {
                    let _ = theme_proxy.send_event(Action::ThemeColor(result));
                });
            }
            Event::UserEvent(Action::PanelUnreachable) => {
                let failures = state.failures.get().saturating_add(1);
                state.failures.set(failures);
                state.offline.set(true);
                state.expect_local.set(true);
                let page = settings::offline_html(
                    &state.origin.borrow(),
                    settings::retry_delay(failures),
                    background,
                );
                if view.load_html(&page).is_err() {
                    state.expect_local.set(false);
                }
            }
            Event::UserEvent(Action::ThemeColor(result)) => {
                if let Ok(serde_json::Value::String(raw)) = serde_json::from_str(&result) {
                    remember_theme(&directory, &mut background, &raw);
                }
            }
            Event::UserEvent(Action::CloseChecked(sequence, result))
                if pending_close == Some(sequence) =>
            {
                pending_close = None;
                let report: serde_json::Value = serde_json::from_str(&result).unwrap_or_default();
                if let Some(raw) = report["theme"].as_str() {
                    remember_theme(&directory, &mut background, raw);
                }
                let confirmed = !report["guarded"].as_bool().unwrap_or(false)
                    || dialog(
                        owner,
                        localized(
                            "语音通话或其他操作仍在进行，关闭窗口会将其中断。仍要关闭 AgentFleets 吗？",
                            "A voice call or another activity is still in progress. Closing the window will end it. Close AgentFleets anyway?",
                        ),
                        MB_YESNO | MB_ICONWARNING | MB_DEFBUTTON2,
                    ) == IDYES;
                if confirmed {
                    *flow = ControlFlow::Exit;
                }
            }
            Event::UserEvent(Action::CloseTimedOut(sequence)) if pending_close == Some(sequence) => {
                // An unresponsive page must not keep the window open.
                *flow = ControlFlow::Exit;
            }
            Event::UserEvent(Action::ClosePopup(id)) => {
                // Release the borrow before the WebView and its window are destroyed.
                let closed = popups.windows.borrow_mut().remove(&id);
                drop(closed);
            }
            Event::UserEvent(Action::PopupTitle(id, title)) => {
                if let Some(popup) = popups.windows.borrow().get(&id) {
                    let title = title.trim();
                    popup.window.set_title(if title.is_empty() { APP_TITLE } else { title });
                }
            }
            Event::UserEvent(Action::SettingsInput(id, input)) => {
                if let Some(settings) = connection.as_ref().filter(|s| s.window.id() == id) {
                    if input != "cancel"
                        && let Err(err) = change_panel(&input, &directory, &state, view)
                    {
                        let message = serde_json::Value::String(err.to_string());
                        let script =
                            format!("document.getElementById('error').textContent = {message}");
                        if settings.view.evaluate_script(&script).is_err() {
                            dialog(settings.window.hwnd(), &err.to_string(), MB_ICONERROR);
                        }
                        return;
                    }
                    connection = None;
                    panel_window.window.set_focus();
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if window_id == panel_window.window.id() {
                    if pending_close.is_some() {
                        return;
                    }
                    close_sequence += 1;
                    let sequence = close_sequence;
                    let check_proxy = proxy.clone();
                    let checked = view.evaluate_script_with_callback(CLOSE_CHECK, move |result| {
                        let _ = check_proxy.send_event(Action::CloseChecked(sequence, result));
                    });
                    if checked.is_err() {
                        *flow = ControlFlow::Exit;
                        return;
                    }
                    pending_close = Some(sequence);
                    let timeout_proxy = proxy.clone();
                    thread::spawn(move || {
                        thread::sleep(CLOSE_CHECK_TIMEOUT);
                        let _ = timeout_proxy.send_event(Action::CloseTimedOut(sequence));
                    });
                } else if connection
                    .as_ref()
                    .is_some_and(|s| s.window.id() == window_id)
                {
                    connection = None;
                } else {
                    let closed = popups.windows.borrow_mut().remove(&window_id);
                    drop(closed);
                }
            }
            _ => {}
        }
    });
}
