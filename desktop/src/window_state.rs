// Persists and restores the native window frame across launches.
use std::{env, fs, path::PathBuf};
use tao::{
    dpi::{LogicalPosition, LogicalSize},
    event_loop::EventLoop,
    window::Window,
};

#[derive(Debug, Clone, Copy)]
pub struct WindowState {
    pub x: f64,
    pub y: f64,
    pub width: f64,
    pub height: f64,
    pub maximized: bool,
}

fn state_path() -> Option<PathBuf> {
    let home = env::var("HOME").ok()?;
    #[cfg(target_os = "macos")]
    let dir = PathBuf::from(home).join("Library/Application Support/dev.texeria.editor");
    #[cfg(not(target_os = "macos"))]
    let dir = PathBuf::from(home).join(".config/texeria");
    Some(dir.join("window.state"))
}

pub fn load<T>(event_loop: &EventLoop<T>) -> Option<WindowState> {
    let raw = fs::read_to_string(state_path()?).ok()?;
    let parts: Vec<&str> = raw.trim().split(',').collect();
    if parts.len() < 5 {
        return None;
    }
    let x: f64 = parts[0].parse().ok()?;
    let y: f64 = parts[1].parse().ok()?;
    let width: f64 = parts[2].parse().ok()?;
    let height: f64 = parts[3].parse().ok()?;
    let maximized = parts[4] == "1";

    if !(width >= 720.0 && height >= 480.0 && width <= 10000.0 && height <= 10000.0) {
        return None;
    }

    // Verify the saved top-left corner intersects at least one currently attached monitor
    // so disconnecting an external display never leaves the window stranded off-screen.
    let mut visible = false;
    for monitor in event_loop.available_monitors() {
        let scale = monitor.scale_factor();
        let pos = monitor.position().to_logical::<f64>(scale);
        let size = monitor.size().to_logical::<f64>(scale);
        let in_x = x + width > pos.x + 80.0 && x < pos.x + size.width - 80.0;
        let in_y = y + 40.0 > pos.y && y < pos.y + size.height - 80.0;
        if in_x && in_y {
            visible = true;
            break;
        }
    }
    if !visible {
        return None;
    }

    Some(WindowState { x, y, width, height, maximized })
}

pub fn save(window: &Window) {
    let Some(path) = state_path() else { return };
    if window.fullscreen().is_some() || window.is_minimized() {
        return;
    }
    let scale = window.scale_factor();
    let size: LogicalSize<f64> = window.inner_size().to_logical(scale);
    let Ok(outer_pos) = window.outer_position() else { return };
    let pos: LogicalPosition<f64> = outer_pos.to_logical(scale);
    if size.width < 720.0 || size.height < 480.0 {
        return;
    }
    let maximized = if window.is_maximized() { "1" } else { "0" };
    if let Some(parent) = path.parent() {
        let _ = fs::create_dir_all(parent);
    }
    let data = format!(
        "{:.1},{:.1},{:.1},{:.1},{}",
        pos.x, pos.y, size.width, size.height, maximized
    );
    let _ = fs::write(path, data);
}
