// Native macOS application menu bar (App, File, Edit, View, Window, Help)
// with dynamic Open Recent submenu and native Window tabbing items.
#![cfg(target_os = "macos")]
#![allow(deprecated, unexpected_cfgs)]

use std::{
    path::Path,
    sync::{
        atomic::{AtomicPtr, Ordering},
        Mutex, OnceLock,
    },
};

use cocoa::{
    appkit::{NSApp, NSApplication, NSEventModifierFlags, NSMenu, NSMenuItem},
    base::{id, nil, NO},
    foundation::{NSAutoreleasePool, NSString},
};
use objc::{
    class,
    declare::ClassDecl,
    msg_send,
    runtime::{Object, Sel},
    sel, sel_impl,
};
use tao::event_loop::EventLoopProxy;

use crate::{recents, UserEvent};

static MENU_PROXY: OnceLock<EventLoopProxy<UserEvent>> = OnceLock::new();
static TARGET_PTR: AtomicPtr<Object> = AtomicPtr::new(std::ptr::null_mut());
static RECENT_MENU_PTR: AtomicPtr<Object> = AtomicPtr::new(std::ptr::null_mut());
static RECENT_PATHS: OnceLock<Mutex<Vec<String>>> = OnceLock::new();

const ACTIONS: &[&str] = &[
    "quit",
    "prefs",
    "new-window",
    "new-project",
    "new-file",
    "open-project",
    "clear-recents",
    "go-to-file",
    "compile",
    "save-pdf-as",
    "download-pdf",
    "export-bundle",
    "reveal-finder",
    "undo",
    "redo",
    "select-all",
    "find",
    "find-replace",
    "find-project",
    "palette",
    "toggle-sidebar",
    "toggle-focus",
    "toggle-ai",
    "zoom-reset",
    "zoom-in",
    "zoom-out",
    "reload",
    "devtools",
    "shortcuts",
    "home",
];

pub fn action_tag(name: &str) -> isize {
    ACTIONS
        .iter()
        .position(|&a| a == name)
        .expect("unknown menu action") as isize
}

fn recent_store() -> &'static Mutex<Vec<String>> {
    RECENT_PATHS.get_or_init(|| Mutex::new(Vec::new()))
}

extern "C" fn on_menu_item(_this: &Object, _cmd: Sel, sender: id) {
    unsafe {
        let tag: isize = msg_send![sender, tag];
        if let Some(&action) = ACTIONS.get(tag as usize) {
            if let Some(proxy) = MENU_PROXY.get() {
                let _ = proxy.send_event(UserEvent::MenuAction(action));
            }
        }
    }
}

extern "C" fn on_recent_item(_this: &Object, _cmd: Sel, sender: id) {
    unsafe {
        let idx: isize = msg_send![sender, tag];
        if idx < 0 {
            return;
        }
        let path = recent_store()
            .lock()
            .ok()
            .and_then(|list| list.get(idx as usize).cloned());
        if let (Some(path), Some(proxy)) = (path, MENU_PROXY.get()) {
            let _ = proxy.send_event(UserEvent::OpenRecent(path));
        }
    }
}

pub fn menu_target() -> id {
    let existing = TARGET_PTR.load(Ordering::Acquire);
    if !existing.is_null() {
        return existing;
    }
    unsafe {
        let superclass = class!(NSObject);
        let cls = match ClassDecl::new("TeXeriaMenuTarget", superclass) {
            Some(mut decl) => {
                decl.add_method(
                    sel!(texeriaMenuAction:),
                    on_menu_item as extern "C" fn(&Object, Sel, id),
                );
                decl.add_method(
                    sel!(texeriaOpenRecent:),
                    on_recent_item as extern "C" fn(&Object, Sel, id),
                );
                decl.register()
            }
            None => class!(TeXeriaMenuTarget),
        };
        let target: id = msg_send![cls, new];
        TARGET_PTR.store(target, Ordering::Release);
        target
    }
}

unsafe fn nsstring(s: &str) -> id {
    NSString::alloc(nil).init_str(s)
}

unsafe fn add_responder_item(
    menu: id,
    title: &str,
    action: Sel,
    key: &str,
    mods: Option<NSEventModifierFlags>,
) {
    let item = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
        nsstring(title),
        action,
        nsstring(key),
    );
    if let Some(m) = mods {
        item.setKeyEquivalentModifierMask_(m);
    }
    menu.addItem_(item);
}

unsafe fn add_custom_item(
    menu: id,
    target: id,
    title: &str,
    action_name: &str,
    key: &str,
    mods: Option<NSEventModifierFlags>,
) {
    let item = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
        nsstring(title),
        sel!(texeriaMenuAction:),
        nsstring(key),
    );
    let _: () = msg_send![item, setTarget: target];
    let _: () = msg_send![item, setTag: action_tag(action_name)];
    if let Some(m) = mods {
        item.setKeyEquivalentModifierMask_(m);
    }
    menu.addItem_(item);
}

unsafe fn add_separator(menu: id) {
    let sep = NSMenuItem::separatorItem(nil);
    menu.addItem_(sep);
}

unsafe fn make_submenu(menubar: id, title: &str) -> id {
    let root_item = NSMenuItem::new(nil);
    let submenu = NSMenu::alloc(nil).initWithTitle_(nsstring(title));
    root_item.setSubmenu_(submenu);
    menubar.addItem_(root_item);
    submenu
}

/// Populate a menu (either File -> Open Recent or the Dock menu) with recent project items.
pub unsafe fn populate_recent_items(
    menu: id,
    paths: &[String],
    limit: usize,
    include_clear: bool,
) {
    let target = menu_target();
    if let Ok(mut store) = recent_store().lock() {
        *store = paths.iter().take(10).cloned().collect();
    }

    if paths.is_empty() {
        let empty = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
            nsstring("No Recent Projects"),
            sel!(noop:),
            nsstring(""),
        );
        let _: () = msg_send![empty, setEnabled: NO];
        menu.addItem_(empty);
    } else {
        for (idx, p) in paths.iter().take(limit).enumerate() {
            let label = Path::new(p)
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or(p);
            let item = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
                nsstring(label),
                sel!(texeriaOpenRecent:),
                nsstring(""),
            );
            let _: () = msg_send![item, setTarget: target];
            let _: () = msg_send![item, setTag: idx as isize];
            let _: () = msg_send![item, setToolTip: nsstring(p)];
            menu.addItem_(item);
        }
    }

    if include_clear {
        add_separator(menu);
        add_custom_item(menu, target, "Clear Menu", "clear-recents", "", None);
    }
}

/// Refresh the File -> Open Recent submenu from ~/.texeria.json.
pub fn rebuild_recent_menu() {
    let recent_menu = RECENT_MENU_PTR.load(Ordering::Acquire);
    if recent_menu.is_null() {
        return;
    }
    let paths = recents::load_recents();
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let _: () = msg_send![recent_menu, removeAllItems];
        populate_recent_items(recent_menu, &paths, 10, true);
    }
}

/// Build and attach the native macOS menu bar.
pub fn setup_macos_menu(proxy: EventLoopProxy<UserEvent>) {
    let _ = MENU_PROXY.set(proxy);

    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let app = NSApp();
        let target = menu_target();

        let cmd = NSEventModifierFlags::NSCommandKeyMask;
        let shift = NSEventModifierFlags::NSShiftKeyMask;
        let opt = NSEventModifierFlags::NSAlternateKeyMask;
        let ctrl = NSEventModifierFlags::NSControlKeyMask;

        let menubar = NSMenu::new(nil);

        // ── TeXeria (App) menu ──────────────────────────────────────────
        let app_menu = make_submenu(menubar, "TeXeria");
        add_responder_item(
            app_menu,
            "About TeXeria",
            sel!(orderFrontStandardAboutPanel:),
            "",
            None,
        );
        add_separator(app_menu);
        add_custom_item(app_menu, target, "Settings…", "prefs", ",", Some(cmd));
        add_separator(app_menu);

        let services_item = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
            nsstring("Services"),
            sel!(noop:),
            nsstring(""),
        );
        let services_menu = NSMenu::alloc(nil).initWithTitle_(nsstring("Services"));
        services_item.setSubmenu_(services_menu);
        app_menu.addItem_(services_item);
        let _: () = msg_send![app, setServicesMenu: services_menu];

        add_separator(app_menu);
        add_responder_item(app_menu, "Hide TeXeria", sel!(hide:), "h", Some(cmd));
        add_responder_item(
            app_menu,
            "Hide Others",
            sel!(hideOtherApplications:),
            "h",
            Some(cmd | opt),
        );
        add_responder_item(app_menu, "Show All", sel!(unhideAllApplications:), "", None);
        add_separator(app_menu);
        add_custom_item(app_menu, target, "Quit TeXeria", "quit", "q", Some(cmd));

        // ── File menu ──────────────────────────────────────────────────
        let file_menu = make_submenu(menubar, "File");
        add_custom_item(file_menu, target, "New File…", "new-file", "n", Some(cmd));
        add_custom_item(file_menu, target, "New Window", "new-window", "n", Some(cmd | shift));
        add_custom_item(file_menu, target, "New Project…", "new-project", "n", Some(cmd | opt));
        add_separator(file_menu);
        add_custom_item(file_menu, target, "Open Project…", "open-project", "o", Some(cmd));

        let recent_item = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
            nsstring("Open Recent"),
            sel!(noop:),
            nsstring(""),
        );
        let recent_menu = NSMenu::alloc(nil).initWithTitle_(nsstring("Open Recent"));
        recent_item.setSubmenu_(recent_menu);
        file_menu.addItem_(recent_item);
        RECENT_MENU_PTR.store(recent_menu, Ordering::Release);
        let initial_recents = recents::load_recents();
        populate_recent_items(recent_menu, &initial_recents, 10, true);

        add_custom_item(file_menu, target, "Go to File…", "go-to-file", "p", Some(cmd));
        add_separator(file_menu);
        add_custom_item(file_menu, target, "Save & Compile", "compile", "s", Some(cmd));
        add_custom_item(file_menu, target, "Save PDF As…", "save-pdf-as", "s", Some(cmd | shift));
        add_custom_item(file_menu, target, "Download PDF", "download-pdf", "", None);
        add_custom_item(file_menu, target, "Export Submission Bundle…", "export-bundle", "", None);
        add_separator(file_menu);
        add_custom_item(
            file_menu,
            target,
            "Show Project in Finder",
            "reveal-finder",
            "r",
            Some(cmd | opt),
        );
        add_separator(file_menu);
        add_responder_item(file_menu, "Close Window", sel!(performClose:), "w", Some(cmd));

        // ── Edit menu ──────────────────────────────────────────────────
        let edit_menu = make_submenu(menubar, "Edit");
        add_custom_item(edit_menu, target, "Undo", "undo", "z", Some(cmd));
        add_custom_item(edit_menu, target, "Redo", "redo", "z", Some(cmd | shift));
        add_separator(edit_menu);
        add_responder_item(edit_menu, "Cut", sel!(cut:), "x", Some(cmd));
        add_responder_item(edit_menu, "Copy", sel!(copy:), "c", Some(cmd));
        add_responder_item(edit_menu, "Paste", sel!(paste:), "v", Some(cmd));
        add_responder_item(
            edit_menu,
            "Paste and Match Style",
            sel!(pasteAsPlainText:),
            "v",
            Some(cmd | opt | shift),
        );
        add_responder_item(edit_menu, "Delete", sel!(delete:), "", None);
        add_custom_item(edit_menu, target, "Select All", "select-all", "a", Some(cmd));
        add_separator(edit_menu);
        add_custom_item(edit_menu, target, "Find…", "find", "f", Some(cmd));
        add_custom_item(
            edit_menu,
            target,
            "Find and Replace…",
            "find-replace",
            "f",
            Some(cmd | opt),
        );
        add_custom_item(
            edit_menu,
            target,
            "Find in Project…",
            "find-project",
            "f",
            Some(cmd | shift),
        );

        // ── View menu ──────────────────────────────────────────────────
        let view_menu = make_submenu(menubar, "View");
        add_custom_item(
            view_menu,
            target,
            "Command Palette…",
            "palette",
            "p",
            Some(cmd | shift),
        );
        add_separator(view_menu);
        add_custom_item(view_menu, target, "Toggle Sidebar", "toggle-sidebar", "b", Some(cmd));
        add_custom_item(
            view_menu,
            target,
            "Toggle Focus Mode",
            "toggle-focus",
            ".",
            Some(cmd | shift),
        );
        add_custom_item(view_menu, target, "Toggle Assistant", "toggle-ai", "", None);
        add_separator(view_menu);
        add_custom_item(view_menu, target, "Actual Size", "zoom-reset", "0", Some(cmd));
        add_custom_item(view_menu, target, "Zoom In", "zoom-in", "=", Some(cmd));
        add_custom_item(view_menu, target, "Zoom Out", "zoom-out", "-", Some(cmd));
        add_separator(view_menu);
        add_custom_item(view_menu, target, "Reload", "reload", "r", Some(cmd));
        add_custom_item(
            view_menu,
            target,
            "Inspect Element / DevTools",
            "devtools",
            "i",
            Some(cmd | opt),
        );
        add_separator(view_menu);
        add_responder_item(
            view_menu,
            "Enter Full Screen",
            sel!(toggleFullScreen:),
            "f",
            Some(cmd | ctrl),
        );

        // ── Window menu (with native macOS window tabbing) ─────────────
        let window_menu = make_submenu(menubar, "Window");
        add_responder_item(window_menu, "Minimize", sel!(performMiniaturize:), "m", Some(cmd));
        add_responder_item(window_menu, "Zoom", sel!(performZoom:), "", None);
        add_separator(window_menu);
        add_responder_item(
            window_menu,
            "Show Previous Tab",
            sel!(selectPreviousTab:),
            "[",
            Some(cmd | shift),
        );
        add_responder_item(
            window_menu,
            "Show Next Tab",
            sel!(selectNextTab:),
            "]",
            Some(cmd | shift),
        );
        add_responder_item(
            window_menu,
            "Move Tab to New Window",
            sel!(moveTabToNewWindow:),
            "",
            None,
        );
        add_responder_item(
            window_menu,
            "Merge All Windows",
            sel!(mergeAllWindows:),
            "",
            None,
        );
        add_separator(window_menu);
        add_responder_item(
            window_menu,
            "Bring All to Front",
            sel!(arrangeInFront:),
            "",
            None,
        );
        let _: () = msg_send![app, setWindowsMenu: window_menu];

        // ── Help menu ──────────────────────────────────────────────────
        let help_menu = make_submenu(menubar, "Help");
        add_custom_item(help_menu, target, "Keyboard Shortcuts", "shortcuts", "/", Some(cmd));
        add_custom_item(help_menu, target, "Welcome / Home", "home", "", None);
        let _: () = msg_send![app, setHelpMenu: help_menu];

        app.setMainMenu_(menubar);
    }
}

/// Respect macOS System Settings -> Desktop & Dock -> "Double-click a window's title bar to"
/// (Zoom vs Minimize).
pub fn handle_titlebar_double_click(ns_window: *mut std::ffi::c_void) {
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let defaults: id = msg_send![class!(NSUserDefaults), standardUserDefaults];
        let key = nsstring("AppleActionOnDoubleClick");
        let val: id = msg_send![defaults, stringForKey: key];
        let is_minimize = if val != nil {
            let cstr: *const std::os::raw::c_char = msg_send![val, UTF8String];
            if !cstr.is_null() {
                std::ffi::CStr::from_ptr(cstr).to_string_lossy() == "Minimize"
            } else {
                false
            }
        } else {
            false
        };
        let win = ns_window as id;
        if is_minimize {
            let _: () = msg_send![win, performMiniaturize: nil];
        } else {
            let _: () = msg_send![win, performZoom: nil];
        }
    }
}
