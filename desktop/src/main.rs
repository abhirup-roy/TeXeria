// Native desktop shell for TeXeria.
// Supports multi-window + macOS window tabbing, full AppKit menu bar (Copy/Paste,
// dynamic Open Recent, Window tabs), Dock right-click menu, native NSOpenPanel /
// NSSavePanel sheets, NSSpellChecker, theme-synced NSAppearance, unsaved dirty dot
// + safe quit flush, OS-level Finder drag-and-drop, native downloads, and Finder Open-With.

#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

#[cfg(target_os = "macos")]
mod macos;
#[cfg(target_os = "macos")]
mod menu;
mod recents;
mod window_state;

use std::{
    collections::HashMap,
    env, fs,
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    path::{Path, PathBuf},
    process::{Child, Command},
    thread,
    time::{Duration, Instant},
};
use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event::{Event, StartCause, WindowEvent},
    event_loop::{ControlFlow, EventLoopBuilder, EventLoopProxy, EventLoopWindowTarget},
    window::{Window, WindowBuilder, WindowId},
};
#[cfg(target_os = "macos")]
use tao::platform::macos::{WindowBuilderExtMacOS, WindowExtMacOS};
use wry::{DragDropEvent, WebView, WebViewBuilder};

const DEFAULT_PORT: u16 = 4711;

#[derive(Debug)]
pub enum UserEvent {
    MenuAction(&'static str),
    OpenRecent(String),
    Ipc {
        win_id: WindowId,
        body: String,
    },
    TitleChanged {
        win_id: WindowId,
        title: String,
    },
    DownloadCompleted {
        win_id: WindowId,
        filename: String,
        path: String,
        success: bool,
    },
    DragDrop {
        win_id: WindowId,
        kind: DragKind,
    },
}

#[derive(Debug)]
pub enum DragKind {
    Enter,
    Leave,
    Drop(Vec<PathBuf>),
}

struct WindowEntry {
    window: Window,
    webview: WebView,
    port: u16,
    server: Option<Child>,
    zoom_level: f64,
    dirty: bool,
    ready: bool,
    pending_open: Option<(PathBuf, Option<String>)>,
}

/// The app directory: alongside the binary in a release build, repo root in development.
fn app_dir() -> PathBuf {
    let exe = env::current_exe().expect("current_exe");
    let dir = exe.parent().unwrap();
    for candidate in [
        dir.join("../Resources"),
        dir.to_path_buf(),
        dir.join("../../.."),
    ] {
        if candidate.join("server.js").exists() {
            return candidate.canonicalize().unwrap_or(candidate);
        }
    }
    dir.to_path_buf()
}

/// Finder-launched macOS apps do not inherit shell PATH. Augment with standard
/// Homebrew, MacTeX, and user-local tool locations so node, latexmk, and claude resolve.
#[cfg(not(target_os = "windows"))]
fn enriched_path() -> String {
    let current = env::var("PATH").unwrap_or_default();
    let home = env::var("HOME").unwrap_or_default();
    let mut parts = vec![
        "/opt/homebrew/bin".to_string(),
        "/usr/local/bin".to_string(),
        "/Library/TeX/texbin".to_string(),
    ];
    if !home.is_empty() {
        parts.push(format!("{home}/.local/bin"));
    }
    if !current.is_empty() {
        parts.push(current);
    }
    parts.join(":")
}

#[cfg(target_os = "windows")]
fn enriched_path() -> String {
    env::var("PATH").unwrap_or_default()
}

fn server_up(port: u16) -> bool {
    TcpStream::connect(("127.0.0.1", port)).is_ok()
}

fn pick_free_port() -> u16 {
    TcpListener::bind("127.0.0.1:0")
        .and_then(|l| l.local_addr())
        .map(|a| a.port())
        .unwrap_or(DEFAULT_PORT + 1)
}

fn start_server(dir: &Path, port: u16, project: Option<&Path>, reuse_existing: bool) -> Option<Child> {
    if reuse_existing && server_up(port) {
        return None;
    }
    let path_env = enriched_path();
    let mut cmd = Command::new("node");
    cmd.arg(dir.join("server.js"))
        .current_dir(dir)
        .env("PATH", path_env)
        .env("PORT", port.to_string());
    if let Some(proj) = project {
        cmd.env("TEXERIA_PROJECT", proj);
    }
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        const CREATE_NO_WINDOW: u32 = 0x0800_0000;
        cmd.creation_flags(CREATE_NO_WINDOW);
    }
    let child = cmd
        .spawn()
        .expect("could not start node — is Node installed and on PATH?");
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline && !server_up(port) {
        thread::sleep(Duration::from_millis(80));
    }
    Some(child)
}

fn stop_server(server: &mut Option<Child>) {
    if let Some(mut child) = server.take() {
        let _ = child.kill();
        let _ = child.wait();
    }
}

fn stop_all_servers(windows: &mut HashMap<WindowId, WindowEntry>) {
    for entry in windows.values_mut() {
        stop_server(&mut entry.server);
    }
}

fn open_external_url(url: &str) {
    if !(url.starts_with("http://") || url.starts_with("https://") || url.starts_with("mailto:")) {
        return;
    }
    #[cfg(target_os = "macos")]
    let _ = Command::new("open").arg(url).spawn();
    #[cfg(target_os = "linux")]
    let _ = Command::new("xdg-open").arg(url).spawn();
    #[cfg(target_os = "windows")]
    let _ = Command::new("cmd").args(["/C", "start", "", url]).spawn();
}

fn reveal_in_file_manager(path: &str) {
    #[cfg(target_os = "macos")]
    let _ = Command::new("open").args(["-R", path]).spawn();
    #[cfg(target_os = "linux")]
    if let Some(parent) = Path::new(path).parent() {
        let _ = Command::new("xdg-open").arg(parent).spawn();
    }
    #[cfg(target_os = "windows")]
    let _ = Command::new("explorer")
        .arg(format!("/select,{path}"))
        .spawn();
}

fn is_local_app_url(url: &str, port: u16) -> bool {
    url.starts_with(&format!("http://localhost:{port}"))
        || url.starts_with(&format!("http://127.0.0.1:{port}"))
        || url.starts_with("about:")
        || url.starts_with("blob:")
        || url.starts_with("data:")
}

fn unique_path_in_dir(dir: &Path, file_name: &str) -> PathBuf {
    let clean = Path::new(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("download.pdf");
    let candidate = dir.join(clean);
    if !candidate.exists() {
        return candidate;
    }
    let stem = Path::new(clean)
        .file_stem()
        .and_then(|s| s.to_str())
        .unwrap_or("file");
    let ext = Path::new(clean).extension().and_then(|s| s.to_str());
    for n in 1..1000 {
        let numbered = match ext {
            Some(e) => dir.join(format!("{stem} ({n}).{e}")),
            None => dir.join(format!("{stem} ({n})")),
        };
        if !numbered.exists() {
            return numbered;
        }
    }
    candidate
}

fn unique_download_path(suggested: &Path) -> PathBuf {
    let home = env::var("HOME").unwrap_or_else(|_| "/tmp".to_string());
    let downloads = PathBuf::from(home).join("Downloads");
    let _ = fs::create_dir_all(&downloads);
    let name = suggested
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("download.pdf");
    unique_path_in_dir(&downloads, name)
}

/// Download a file from the local TeXeria HTTP server directly to `dest` without external crates.
fn fetch_local_to_file(port: u16, url_path: &str, dest: &Path) -> Result<(), String> {
    let mut stream =
        TcpStream::connect(("127.0.0.1", port)).map_err(|e| format!("connect: {e}"))?;
    let _ = stream.set_read_timeout(Some(Duration::from_secs(10)));
    let req = format!(
        "GET {url_path} HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nConnection: close\r\n\r\n"
    );
    stream
        .write_all(req.as_bytes())
        .map_err(|e| format!("write: {e}"))?;
    let mut raw = Vec::new();
    stream
        .read_to_end(&mut raw)
        .map_err(|e| format!("read: {e}"))?;
    let header_end = raw
        .windows(4)
        .position(|w| w == b"\r\n\r\n")
        .ok_or_else(|| "invalid HTTP response".to_string())?;
    let status_line = String::from_utf8_lossy(&raw[..header_end]);
    if !status_line.starts_with("HTTP/1.1 200") && !status_line.starts_with("HTTP/1.0 200") {
        return Err(format!(
            "server returned {}",
            status_line.lines().next().unwrap_or("error")
        ));
    }
    fs::write(dest, &raw[header_end + 4..]).map_err(|e| format!("save: {e}"))
}

fn js_escape(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 2);
    out.push('"');
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\\\"),
            '"' => out.push_str("\\\""),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out.push('"');
    out
}

fn js_string_array(items: &[String]) -> String {
    let mut out = String::from("[");
    for (i, item) in items.iter().enumerate() {
        if i > 0 {
            out.push(',');
        }
        out.push_str(&js_escape(item));
    }
    out.push(']');
    out
}

fn resolve_ipc(webview: &WebView, req_id: &str, json_payload: &str) {
    let script = format!(
        "window.__texeriaDesktop?._resolve({}, {});",
        js_escape(req_id),
        json_payload
    );
    let _ = webview.evaluate_script(&script);
}

fn is_tex_source(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("tex" | "ltx" | "bib" | "cls" | "sty")
    )
}

fn is_figure_asset(path: &Path) -> bool {
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("png" | "jpg" | "jpeg" | "gif" | "webp" | "svg" | "pdf" | "eps")
    )
}

fn spawn_window(
    target: &EventLoopWindowTarget<UserEvent>,
    proxy: &EventLoopProxy<UserEvent>,
    app_root: &Path,
    saved: Option<window_state::WindowState>,
    is_primary: bool,
    initial_project: Option<&Path>,
    initial_route: &str,
    offset_count: usize,
) -> wry::Result<(WindowId, WindowEntry)> {
    let port = if is_primary {
        DEFAULT_PORT
    } else {
        pick_free_port()
    };
    let server = start_server(app_root, port, initial_project, is_primary);

    let mut builder = WindowBuilder::new()
        .with_title("TeXeria")
        .with_inner_size(LogicalSize::new(
            saved.map(|s| s.width).unwrap_or(1440.0),
            saved.map(|s| s.height).unwrap_or(900.0),
        ))
        .with_min_inner_size(LogicalSize::new(720.0, 480.0));

    if let Some(st) = saved {
        let shift = (offset_count as f64) * 28.0;
        builder = builder
            .with_position(LogicalPosition::new(st.x + shift, st.y + shift))
            .with_maximized(is_primary && st.maximized);
    }

    #[cfg(target_os = "macos")]
    {
        builder = builder
            .with_titlebar_transparent(true)
            .with_fullsize_content_view(true)
            .with_title_hidden(true);
    }

    let window = builder.build(target).unwrap();
    let win_id = window.id();

    #[cfg(target_os = "macos")]
    {
        macos::enable_window_tabbing(window.ns_window());
        macos::set_window_appearance(window.ns_window(), true);
    }

    let ipc_proxy = proxy.clone();
    let title_proxy = proxy.clone();
    let dl_proxy = proxy.clone();
    let dnd_proxy = proxy.clone();

    let webview = WebViewBuilder::new(&window)
        .with_background_color((17, 17, 19, 255))
        .with_clipboard(true)
        .with_devtools(true)
        .with_back_forward_navigation_gestures(false)
        .with_user_agent(
            "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) TeXeriaDesktop/1.0",
        )
        .with_document_title_changed_handler(move |title| {
            let _ = title_proxy.send_event(UserEvent::TitleChanged { win_id, title });
        })
        .with_navigation_handler(move |url| {
            if is_local_app_url(&url, port) {
                true
            } else {
                open_external_url(&url);
                false
            }
        })
        .with_new_window_req_handler(move |url| {
            if !is_local_app_url(&url, port) {
                open_external_url(&url);
            }
            false
        })
        .with_download_started_handler(|_url, path| {
            *path = unique_download_path(path);
            true
        })
        .with_download_completed_handler(move |_url, path, success| {
            let full = path
                .as_ref()
                .map(|p| p.to_string_lossy().into_owned())
                .unwrap_or_default();
            let filename = path
                .as_ref()
                .and_then(|p| p.file_name())
                .map(|s| s.to_string_lossy().into_owned())
                .unwrap_or_else(|| "download".to_string());
            let _ = dl_proxy.send_event(UserEvent::DownloadCompleted {
                win_id,
                filename,
                path: full,
                success,
            });
        })
        .with_drag_drop_handler(move |ev| {
            match ev {
                DragDropEvent::Enter { .. } => {
                    let _ = dnd_proxy.send_event(UserEvent::DragDrop {
                        win_id,
                        kind: DragKind::Enter,
                    });
                }
                DragDropEvent::Leave => {
                    let _ = dnd_proxy.send_event(UserEvent::DragDrop {
                        win_id,
                        kind: DragKind::Leave,
                    });
                }
                DragDropEvent::Drop { paths, .. } => {
                    let _ = dnd_proxy.send_event(UserEvent::DragDrop {
                        win_id,
                        kind: DragKind::Drop(paths),
                    });
                }
                _ => {}
            }
            // Return false so in-page drag-and-drop (e.g. file tree reordering) still works,
            // while external OS file drops are handled via DragDropEvent::Drop.
            false
        })
        .with_ipc_handler(move |req| {
            let _ = ipc_proxy.send_event(UserEvent::Ipc {
                win_id,
                body: req.body().to_string(),
            });
        })
        .with_url(format!("http://localhost:{port}{initial_route}"))
        .build()?;

    let entry = WindowEntry {
        window,
        webview,
        port,
        server,
        zoom_level: 1.0,
        dirty: false,
        ready: false,
        pending_open: None,
    };
    Ok((win_id, entry))
}

fn dispatch_open_path(entry: &mut WindowEntry, proj_dir: PathBuf, file_name: Option<String>) {
    entry.window.set_visible(true);
    entry.window.set_focus();
    if entry.ready {
        let dir_js = js_escape(&proj_dir.to_string_lossy());
        let file_js = file_name
            .as_deref()
            .map(js_escape)
            .unwrap_or_else(|| "null".to_string());
        let script = format!("window.__texeriaDesktop?.openPath({dir_js}, {file_js});");
        let _ = entry.webview.evaluate_script(&script);
    } else {
        entry.pending_open = Some((proj_dir, file_name));
    }
}

fn main() -> wry::Result<()> {
    let app_root = app_dir();
    let event_loop = EventLoopBuilder::<UserEvent>::with_user_event().build();
    let proxy = event_loop.create_proxy();

    #[cfg(target_os = "macos")]
    menu::setup_macos_menu(proxy.clone());

    let saved = window_state::load(&event_loop);
    let mut windows: HashMap<WindowId, WindowEntry> = HashMap::new();
    let (first_id, first_entry) =
        spawn_window(&event_loop, &proxy, &app_root, saved, true, None, "/", 0)?;
    windows.insert(first_id, first_entry);

    let mut focused_id: Option<WindowId> = Some(first_id);
    let mut quitting_deadline: Option<Instant> = None;
    let mut pending_quit_windows: usize = 0;

    #[cfg(target_os = "macos")]
    let menu_proxy = proxy.clone();

    event_loop.run(move |event, target, control_flow| {
        if let Some(deadline) = quitting_deadline {
            if Instant::now() >= deadline {
                if let Some(id) = focused_id.or_else(|| windows.keys().next().copied()) {
                    if let Some(e) = windows.get(&id) {
                        window_state::save(&e.window);
                    }
                }
                stop_all_servers(&mut windows);
                *control_flow = ControlFlow::Exit;
                return;
            }
            *control_flow = ControlFlow::WaitUntil(deadline);
        } else {
            *control_flow = ControlFlow::Wait;
        }

        let active_id = focused_id
            .filter(|id| windows.contains_key(id))
            .or_else(|| windows.keys().next().copied());

        match event {
            Event::NewEvents(StartCause::Init) => {
                #[cfg(target_os = "macos")]
                {
                    menu::setup_macos_menu(menu_proxy.clone());
                    macos::install_dock_menu();
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::Focused(true),
                ..
            } => {
                focused_id = Some(window_id);
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::CloseRequested,
                ..
            } => {
                if let Some(entry) = windows.get(&window_id) {
                    window_state::save(&entry.window);
                }
                #[cfg(target_os = "macos")]
                {
                    if windows.len() > 1 {
                        // Secondary window: close it and shut down its dedicated Node server.
                        if let Some(mut entry) = windows.remove(&window_id) {
                            stop_server(&mut entry.server);
                        }
                        if focused_id == Some(window_id) {
                            focused_id = windows.keys().next().copied();
                        }
                    } else if let Some(entry) = windows.get(&window_id) {
                        // Last window on macOS: hide it; Dock reopen brings it back instantly.
                        entry.window.set_visible(false);
                    }
                }
                #[cfg(not(target_os = "macos"))]
                {
                    if let Some(mut entry) = windows.remove(&window_id) {
                        stop_server(&mut entry.server);
                    }
                    if windows.is_empty() {
                        *control_flow = ControlFlow::Exit;
                    }
                }
            }
            Event::WindowEvent {
                window_id,
                event: WindowEvent::Resized(_) | WindowEvent::Moved(_),
                ..
            } => {
                if let Some(entry) = windows.get(&window_id) {
                    window_state::save(&entry.window);
                }
            }
            #[cfg(target_os = "macos")]
            Event::Reopen {
                has_visible_windows,
                ..
            } => {
                if !has_visible_windows {
                    if let Some(id) = active_id {
                        if let Some(entry) = windows.get(&id) {
                            entry.window.set_visible(true);
                            entry.window.set_focus();
                        }
                    }
                }
            }
            #[cfg(target_os = "macos")]
            Event::Opened { urls } => {
                if let (Some(id), Some(url)) = (active_id, urls.first()) {
                    if let (Some(entry), Ok(path)) = (windows.get_mut(&id), url.to_file_path()) {
                        let (proj_dir, file_name) = if path.is_dir() {
                            (path, None)
                        } else {
                            let parent = path
                                .parent()
                                .map(|p| p.to_path_buf())
                                .unwrap_or_else(|| path.clone());
                            let name = path
                                .file_name()
                                .map(|s| s.to_string_lossy().into_owned());
                            (parent, name)
                        };
                        dispatch_open_path(entry, proj_dir, file_name);
                    }
                }
            }
            Event::UserEvent(user_event) => match user_event {
                UserEvent::TitleChanged { win_id, title } => {
                    if !title.is_empty() {
                        if let Some(entry) = windows.get(&win_id) {
                            entry.window.set_title(&title);
                        }
                    }
                }
                UserEvent::DownloadCompleted {
                    win_id,
                    filename,
                    path,
                    success,
                } => {
                    if let Some(entry) = windows.get(&win_id) {
                        let script = format!(
                            "window.__texeriaDesktop?.onDownloadDone({}, {}, {});",
                            js_escape(&filename),
                            js_escape(&path),
                            if success { "true" } else { "false" }
                        );
                        let _ = entry.webview.evaluate_script(&script);
                    }
                }
                UserEvent::DragDrop { win_id, kind } => {
                    if let Some(entry) = windows.get_mut(&win_id) {
                        match kind {
                            DragKind::Enter => {
                                let _ = entry
                                    .webview
                                    .evaluate_script("window.__texeriaDesktop?.onDragHover?.(true);");
                            }
                            DragKind::Leave => {
                                let _ = entry
                                    .webview
                                    .evaluate_script("window.__texeriaDesktop?.onDragHover?.(false);");
                            }
                            DragKind::Drop(paths) => {
                                let _ = entry
                                    .webview
                                    .evaluate_script("window.__texeriaDesktop?.onDragHover?.(false);");
                                if let Some(first) = paths.first() {
                                    if first.is_dir() {
                                        dispatch_open_path(entry, first.clone(), None);
                                    } else if is_tex_source(first) {
                                        let parent = first
                                            .parent()
                                            .map(|p| p.to_path_buf())
                                            .unwrap_or_else(|| first.clone());
                                        let name = first
                                            .file_name()
                                            .map(|s| s.to_string_lossy().into_owned());
                                        dispatch_open_path(entry, parent, name);
                                    } else {
                                        let assets: Vec<String> = paths
                                            .iter()
                                            .filter(|p| is_figure_asset(p))
                                            .map(|p| p.to_string_lossy().into_owned())
                                            .collect();
                                        if !assets.is_empty() {
                                            let script = format!(
                                                "window.__texeriaDesktop?.onAssetDrop?.({});",
                                                js_string_array(&assets)
                                            );
                                            let _ = entry.webview.evaluate_script(&script);
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
                UserEvent::OpenRecent(path) => {
                    let proj = PathBuf::from(&path);
                    if proj.exists() {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get_mut(&id) {
                                dispatch_open_path(entry, proj, None);
                            }
                        }
                    }
                }
                UserEvent::Ipc { win_id, body } => {
                    if body == "quit-ready" {
                        if quitting_deadline.is_some() {
                            pending_quit_windows = pending_quit_windows.saturating_sub(1);
                            if pending_quit_windows == 0 {
                                if let Some(id) = active_id {
                                    if let Some(e) = windows.get(&id) {
                                        window_state::save(&e.window);
                                    }
                                }
                                stop_all_servers(&mut windows);
                                *control_flow = ControlFlow::Exit;
                            }
                        }
                        return;
                    }

                    let Some(entry) = windows.get_mut(&win_id) else {
                        return;
                    };

                    if body == "ready" {
                        entry.ready = true;
                        if let Some((proj_dir, file_name)) = entry.pending_open.take() {
                            dispatch_open_path(entry, proj_dir, file_name);
                        }
                    } else if body == "drag" {
                        let _ = entry.window.drag_window();
                    } else if body == "titlebar-dblclick" {
                        #[cfg(target_os = "macos")]
                        menu::handle_titlebar_double_click(entry.window.ns_window());
                        #[cfg(not(target_os = "macos"))]
                        entry.window.set_maximized(!entry.window.is_maximized());
                    } else if let Some(v) = body.strip_prefix("dirty:") {
                        let is_dirty = v == "1";
                        entry.dirty = is_dirty;
                        #[cfg(target_os = "macos")]
                        macos::set_document_edited(entry.window.ns_window(), is_dirty);
                    } else if let Some(theme) = body.strip_prefix("theme:") {
                        let dark = theme != "light";
                        #[cfg(target_os = "macos")]
                        macos::set_window_appearance(entry.window.ns_window(), dark);
                    } else if body == "recents-changed" {
                        #[cfg(target_os = "macos")]
                        menu::rebuild_recent_menu();
                    } else if let Some(req_id) = body.strip_prefix("pick-folder:") {
                        #[cfg(target_os = "macos")]
                        let chosen = macos::pick_folder();
                        #[cfg(not(target_os = "macos"))]
                        let chosen: Option<PathBuf> = None;
                        let payload = chosen
                            .map(|p| js_escape(&p.to_string_lossy()))
                            .unwrap_or_else(|| "null".to_string());
                        resolve_ipc(&entry.webview, req_id, &payload);
                    } else if let Some(rest) = body.strip_prefix("save-pdf:") {
                        // Format: save-pdf:<reqId>\t<suggestedName>\t<urlPath>
                        let parts: Vec<&str> = rest.splitn(3, '\t').collect();
                        if parts.len() == 3 {
                            let (req_id, suggested, url_path) = (parts[0], parts[1], parts[2]);
                            #[cfg(target_os = "macos")]
                            let dest = macos::save_file_panel(suggested, "Save PDF As");
                            #[cfg(not(target_os = "macos"))]
                            let dest: Option<PathBuf> = None;
                            let payload = match dest {
                                Some(path) => match fetch_local_to_file(entry.port, url_path, &path) {
                                    Ok(()) => format!(
                                        "{{\"ok\":true,\"path\":{}}}",
                                        js_escape(&path.to_string_lossy())
                                    ),
                                    Err(err) => format!(
                                        "{{\"ok\":false,\"error\":{}}}",
                                        js_escape(&err)
                                    ),
                                },
                                None => "{\"cancelled\":true}".to_string(),
                            };
                            resolve_ipc(&entry.webview, req_id, &payload);
                        }
                    } else if let Some(rest) = body.strip_prefix("copy-asset:") {
                        // Format: copy-asset:<reqId>\t<projectDir>\t<srcPath>
                        let parts: Vec<&str> = rest.splitn(3, '\t').collect();
                        if parts.len() == 3 {
                            let (req_id, proj_dir, src_str) = (parts[0], parts[1], parts[2]);
                            let src = Path::new(src_str);
                            let fig_dir = Path::new(proj_dir).join("figures");
                            let _ = fs::create_dir_all(&fig_dir);
                            let name = src
                                .file_name()
                                .and_then(|s| s.to_str())
                                .unwrap_or("figure.png");
                            let dest = unique_path_in_dir(&fig_dir, name);
                            let payload = match fs::copy(src, &dest) {
                                Ok(_) => {
                                    let rel = format!(
                                        "figures/{}",
                                        dest.file_name().and_then(|s| s.to_str()).unwrap_or(name)
                                    );
                                    format!("{{\"ok\":true,\"rel\":{}}}", js_escape(&rel))
                                }
                                Err(e) => format!(
                                    "{{\"ok\":false,\"error\":{}}}",
                                    js_escape(&e.to_string())
                                ),
                            };
                            resolve_ipc(&entry.webview, req_id, &payload);
                        }
                    } else if let Some(rest) = body.strip_prefix("spell-check:") {
                        // Format: spell-check:<reqId>\t<word1>\t<word2>...
                        if let Some((req_id, words_str)) = rest.split_once('\t') {
                            let words: Vec<&str> =
                                words_str.split('\t').filter(|w| !w.is_empty()).collect();
                            #[cfg(target_os = "macos")]
                            let unknown = macos::spell_check(&words);
                            #[cfg(not(target_os = "macos"))]
                            let unknown: Vec<String> = Vec::new();
                            let payload = format!(
                                "{{\"available\":true,\"unknown\":{}}}",
                                js_string_array(&unknown)
                            );
                            resolve_ipc(&entry.webview, req_id, &payload);
                        }
                    } else if let Some(rest) = body.strip_prefix("spell-suggest:") {
                        if let Some((req_id, word)) = rest.split_once('\t') {
                            #[cfg(target_os = "macos")]
                            let suggestions = macos::spell_suggest(word);
                            #[cfg(not(target_os = "macos"))]
                            let suggestions: Vec<String> = Vec::new();
                            let payload = format!(
                                "{{\"suggestions\":{}}}",
                                js_string_array(&suggestions)
                            );
                            resolve_ipc(&entry.webview, req_id, &payload);
                        }
                    } else if let Some(word) = body.strip_prefix("spell-learn:") {
                        #[cfg(target_os = "macos")]
                        macos::spell_learn(word);
                    } else if let Some(path) = body.strip_prefix("reveal-file:") {
                        reveal_in_file_manager(path);
                    } else if let Some(url) = body.strip_prefix("open-external:") {
                        open_external_url(url);
                    }
                }
                UserEvent::MenuAction(action) => match action {
                    "quit" => {
                        let dirty_ids: Vec<WindowId> = windows
                            .iter()
                            .filter(|(_, e)| e.dirty && e.ready)
                            .map(|(id, _)| *id)
                            .collect();
                        if dirty_ids.is_empty() {
                            if let Some(id) = active_id {
                                if let Some(e) = windows.get(&id) {
                                    window_state::save(&e.window);
                                }
                            }
                            stop_all_servers(&mut windows);
                            *control_flow = ControlFlow::Exit;
                        } else {
                            pending_quit_windows = dirty_ids.len();
                            let deadline = Instant::now() + Duration::from_secs(2);
                            quitting_deadline = Some(deadline);
                            *control_flow = ControlFlow::WaitUntil(deadline);
                            for id in dirty_ids {
                                if let Some(entry) = windows.get(&id) {
                                    let _ = entry
                                        .webview
                                        .evaluate_script("window.__texeriaDesktop?.flushBeforeQuit?.();");
                                }
                            }
                        }
                    }
                    "new-window" => {
                        let offset = windows.len();
                        if let Ok((new_id, new_entry)) = spawn_window(
                            target,
                            &proxy,
                            &app_root,
                            saved,
                            false,
                            None,
                            "/studio",
                            offset,
                        ) {
                            new_entry.window.set_focus();
                            windows.insert(new_id, new_entry);
                            focused_id = Some(new_id);
                        }
                    }
                    "clear-recents" => {
                        recents::clear_recents();
                        #[cfg(target_os = "macos")]
                        menu::rebuild_recent_menu();
                    }
                    "zoom-in" => {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get_mut(&id) {
                                entry.zoom_level = (entry.zoom_level * 1.1).min(2.5);
                                let _ = entry.webview.zoom(entry.zoom_level);
                            }
                        }
                    }
                    "zoom-out" => {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get_mut(&id) {
                                entry.zoom_level = (entry.zoom_level / 1.1).max(0.5);
                                let _ = entry.webview.zoom(entry.zoom_level);
                            }
                        }
                    }
                    "zoom-reset" => {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get_mut(&id) {
                                entry.zoom_level = 1.0;
                                let _ = entry.webview.zoom(1.0);
                            }
                        }
                    }
                    "reload" => {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get(&id) {
                                let _ = entry.webview.evaluate_script("location.reload();");
                            }
                        }
                    }
                    "devtools" => {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get(&id) {
                                if entry.webview.is_devtools_open() {
                                    entry.webview.close_devtools();
                                } else {
                                    entry.webview.open_devtools();
                                }
                            }
                        }
                    }
                    "home" => {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get(&id) {
                                entry.window.set_visible(true);
                                entry.window.set_focus();
                                let _ = entry.webview.evaluate_script("location.href = '/';");
                            }
                        }
                    }
                    other => {
                        if let Some(id) = active_id {
                            if let Some(entry) = windows.get(&id) {
                                entry.window.set_visible(true);
                                entry.window.set_focus();
                                let script = format!(
                                    "window.__texeriaDesktop?.onMenu({});",
                                    js_escape(other)
                                );
                                let _ = entry.webview.evaluate_script(&script);
                            }
                        }
                    }
                },
            },
            Event::LoopDestroyed => {
                stop_all_servers(&mut windows);
            }
            _ => {}
        }
    });
}
