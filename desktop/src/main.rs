// Native window for Aether. Starts the Node server as a child process, points a
// webview at it, and makes sure the server dies with the window.
use std::{net::TcpStream, path::PathBuf, process::{Child, Command}, thread, time::{Duration, Instant}};
use tao::{event::{Event, WindowEvent}, event_loop::{ControlFlow, EventLoop}, window::WindowBuilder};
use wry::WebViewBuilder;

const PORT: u16 = 4711;

/// The app directory: alongside the binary in a release build, repo root in development.
fn app_dir() -> PathBuf {
    let exe = std::env::current_exe().expect("current_exe");
    let dir = exe.parent().unwrap();
    // Inside Aether.app/Contents/MacOS/, the payload sits in ../Resources/
    for candidate in [dir.join("../Resources"), dir.to_path_buf(), dir.join("../../..")] {
        if candidate.join("server.js").exists() {
            return candidate.canonicalize().unwrap_or(candidate);
        }
    }
    dir.to_path_buf()
}

fn server_up() -> bool {
    TcpStream::connect(("127.0.0.1", PORT)).is_ok()
}

fn start_server(dir: &PathBuf) -> Option<Child> {
    if server_up() {
        return None; // already running (e.g. started from a terminal) — reuse it
    }
    let child = Command::new("node")
        .arg(dir.join("server.js"))
        .current_dir(dir)
        .spawn()
        .expect("could not start node — is Node installed and on PATH?");
    let deadline = Instant::now() + Duration::from_secs(15);
    while Instant::now() < deadline && !server_up() {
        thread::sleep(Duration::from_millis(100));
    }
    Some(child)
}

fn main() -> wry::Result<()> {
    let dir = app_dir();
    let mut server = start_server(&dir);

    let event_loop = EventLoop::new();
    let window = WindowBuilder::new()
        .with_title("Aether")
        .with_inner_size(tao::dpi::LogicalSize::new(1400.0, 900.0))
        .build(&event_loop)
        .unwrap();

    let _webview = WebViewBuilder::new(&window)
        .with_url(format!("http://localhost:{PORT}"))
        .build()?;

    event_loop.run(move |event, _, control_flow| {
        *control_flow = ControlFlow::Wait;
        if let Event::WindowEvent { event: WindowEvent::CloseRequested, .. } = event {
            // Orphaned node processes holding port 4711 would break the next launch.
            if let Some(child) = server.as_mut() {
                let _ = child.kill();
                let _ = child.wait();
            }
            *control_flow = ControlFlow::Exit;
        }
    });
}
