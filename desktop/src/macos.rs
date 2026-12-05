// Native macOS AppKit integrations:
// - NSOpenPanel / NSSavePanel native file & folder dialogs
// - NSWindow document-edited (unsaved dirty dot)
// - NSWindow appearance syncing (dark / light)
// - NSWindow native tabbing
// - NSSpellChecker (system dictionary, suggestions, learned words)
// - Dynamic Dock right-click menu (applicationDockMenu:)
#![cfg(target_os = "macos")]
#![allow(deprecated, unexpected_cfgs)]

use std::{
    ffi::{c_void, CStr},
    os::raw::c_char,
    path::PathBuf,
};

use cocoa::{
    appkit::{NSApp, NSMenu, NSMenuItem},
    base::{id, nil, BOOL, NO, YES},
    foundation::{NSAutoreleasePool, NSInteger, NSRange, NSString, NSUInteger},
};
use objc::{
    class,
    msg_send,
    runtime::{Class, Object, Sel},
    sel, sel_impl,
};

use crate::{menu, recents};

// In Apple's Foundation headers, NSNotFound is NSIntegerMax (i64::MAX on 64-bit),
// NOT NSUInteger::MAX. Using NSUInteger::MAX made every word fail the != check.
const NS_NOT_FOUND: NSUInteger = NSInteger::MAX as NSUInteger;
const NS_MODAL_RESPONSE_OK: NSInteger = 1;

unsafe fn nsstring(s: &str) -> id {
    NSString::alloc(nil).init_str(s)
}

unsafe fn from_nsstring(s: id) -> Option<String> {
    if s == nil {
        return None;
    }
    let ptr: *const c_char = msg_send![s, UTF8String];
    if ptr.is_null() {
        return None;
    }
    Some(CStr::from_ptr(ptr).to_string_lossy().into_owned())
}

/// Show a native macOS folder picker (NSOpenPanel).
pub fn pick_folder() -> Option<PathBuf> {
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let panel: id = msg_send![class!(NSOpenPanel), openPanel];
        let _: () = msg_send![panel, setCanChooseFiles: NO];
        let _: () = msg_send![panel, setCanChooseDirectories: YES];
        let _: () = msg_send![panel, setAllowsMultipleSelection: NO];
        let _: () = msg_send![panel, setCanCreateDirectories: YES];
        let _: () = msg_send![panel, setPrompt: nsstring("Open Project")];
        let _: () = msg_send![panel, setMessage: nsstring("Choose a LaTeX project folder")];

        let response: NSInteger = msg_send![panel, runModal];
        if response != NS_MODAL_RESPONSE_OK {
            return None;
        }
        let url: id = msg_send![panel, URL];
        if url == nil {
            return None;
        }
        let path: id = msg_send![url, path];
        from_nsstring(path).map(PathBuf::from)
    }
}

/// Show a native macOS Save panel (NSSavePanel).
pub fn save_file_panel(suggested_name: &str, title: &str) -> Option<PathBuf> {
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let panel: id = msg_send![class!(NSSavePanel), savePanel];
        let _: () = msg_send![panel, setCanCreateDirectories: YES];
        let _: () = msg_send![panel, setTitle: nsstring(title)];
        if !suggested_name.is_empty() {
            let _: () = msg_send![panel, setNameFieldStringValue: nsstring(suggested_name)];
        }
        let response: NSInteger = msg_send![panel, runModal];
        if response != NS_MODAL_RESPONSE_OK {
            return None;
        }
        let url: id = msg_send![panel, URL];
        if url == nil {
            return None;
        }
        let path: id = msg_send![url, path];
        from_nsstring(path).map(PathBuf::from)
    }
}

/// Toggle the standard macOS unsaved dot inside the red close button.
pub fn set_document_edited(ns_window: *mut c_void, edited: bool) {
    unsafe {
        let win = ns_window as id;
        if win != nil {
            let flag: BOOL = if edited { YES } else { NO };
            let _: () = msg_send![win, setDocumentEdited: flag];
        }
    }
}

/// Sync the native NSWindow appearance (scrollbars, sheets, titlebar) to dark or light.
pub fn set_window_appearance(ns_window: *mut c_void, dark: bool) {
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let win = ns_window as id;
        if win == nil {
            return;
        }
        let name = if dark {
            nsstring("NSAppearanceNameDarkAqua")
        } else {
            nsstring("NSAppearanceNameAqua")
        };
        let appearance: id = msg_send![class!(NSAppearance), appearanceNamed: name];
        if appearance != nil {
            let _: () = msg_send![win, setAppearance: appearance];
        }
    }
}

/// Opt into native macOS window tabbing (Window -> Merge All Windows / Show Tab Bar).
pub fn enable_window_tabbing(ns_window: *mut c_void) {
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let win = ns_window as id;
        if win == nil {
            return;
        }
        // NSWindowTabbingModePreferred = 1
        let _: () = msg_send![win, setTabbingMode: 1 as NSInteger];
        let _: () = msg_send![win, setTabbingIdentifier: nsstring("TeXeriaDocumentWindow")];
    }
}

/// Check a batch of words using macOS's built-in NSSpellChecker.
/// Returns the subset of words that macOS considers misspelled.
pub fn spell_check(words: &[&str]) -> Vec<String> {
    let mut unknown = Vec::new();
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let checker: id = msg_send![class!(NSSpellChecker), sharedSpellChecker];
        if checker == nil {
            return unknown;
        }
        for &word in words {
            if word.is_empty() {
                continue;
            }
            let ns_word = nsstring(word);
            let range: NSRange = msg_send![checker, checkSpellingOfString: ns_word startingAt: 0 as NSInteger];
            if range.location != NS_NOT_FOUND && range.length > 0 {
                unknown.push(word.to_string());
            }
        }
    }
    unknown
}

/// Ask macOS NSSpellChecker for spelling suggestions for a single word.
pub fn spell_suggest(word: &str) -> Vec<String> {
    let mut out = Vec::new();
    if word.is_empty() {
        return out;
    }
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let checker: id = msg_send![class!(NSSpellChecker), sharedSpellChecker];
        if checker == nil {
            return out;
        }
        let ns_word = nsstring(word);
        let len: NSUInteger = msg_send![ns_word, length];
        let range = NSRange::new(0, len);
        let guesses: id = msg_send![
            checker,
            guessesForWordRange: range
            inString: ns_word
            language: nil
            inSpellDocumentWithTag: 0 as NSInteger
        ];
        if guesses == nil {
            return out;
        }
        let count: NSUInteger = msg_send![guesses, count];
        for i in 0..count.min(6) {
            let item: id = msg_send![guesses, objectAtIndex: i];
            if let Some(s) = from_nsstring(item) {
                out.push(s);
            }
        }
    }
    out
}

/// Add a word to macOS's system-wide learned spelling dictionary.
pub fn spell_learn(word: &str) {
    if word.is_empty() {
        return;
    }
    unsafe {
        let _pool = NSAutoreleasePool::new(nil);
        let checker: id = msg_send![class!(NSSpellChecker), sharedSpellChecker];
        if checker != nil {
            let _: () = msg_send![checker, learnWord: nsstring(word)];
        }
    }
}

/// Install dynamic right-click Dock menu (`applicationDockMenu:`) on NSApp's delegate.
pub fn install_dock_menu() {
    extern "C" {
        fn class_addMethod(
            cls: *mut Class,
            name: Sel,
            imp: *const c_void,
            types: *const c_char,
        ) -> BOOL;
    }

    extern "C" fn application_dock_menu(_this: &Object, _cmd: Sel, _sender: id) -> id {
        unsafe {
            let dock_menu = NSMenu::alloc(nil).initWithTitle_(nsstring("Dock"));
            let target = menu::menu_target();

            let new_win = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
                nsstring("New Window"),
                sel!(texeriaMenuAction:),
                nsstring(""),
            );
            let _: () = msg_send![new_win, setTarget: target];
            let _: () = msg_send![new_win, setTag: menu::action_tag("new-window")];
            dock_menu.addItem_(new_win);

            let recent_list = recents::load_recents();
            if !recent_list.is_empty() {
                dock_menu.addItem_(NSMenuItem::separatorItem(nil));
                let header = NSMenuItem::alloc(nil).initWithTitle_action_keyEquivalent_(
                    nsstring("Recent Projects"),
                    sel!(noop:),
                    nsstring(""),
                );
                let _: () = msg_send![header, setEnabled: NO];
                dock_menu.addItem_(header);

                menu::populate_recent_items(dock_menu, &recent_list, 6, false);
            }
            dock_menu
        }
    }

    unsafe {
        let app = NSApp();
        let delegate: id = msg_send![app, delegate];
        if delegate == nil {
            return;
        }
        let cls: *mut Class = msg_send![delegate, class];
        if cls.is_null() {
            return;
        }
        let types = b"@@:@\0".as_ptr() as *const c_char;
        let _ = class_addMethod(
            cls,
            sel!(applicationDockMenu:),
            application_dock_menu as *const c_void,
            types,
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn spell_check_accepts_real_words_and_flags_misspellings() {
        let words = ["hello", "world", "document", "section", "zxcvqwerasdf"];
        let unknown = spell_check(&words);
        assert!(
            !unknown.contains(&"hello".to_string()),
            "valid word 'hello' was flagged: {unknown:?}"
        );
        assert!(
            !unknown.contains(&"world".to_string()),
            "valid word 'world' was flagged: {unknown:?}"
        );
        assert!(
            !unknown.contains(&"document".to_string()),
            "valid word 'document' was flagged: {unknown:?}"
        );
        assert!(
            !unknown.contains(&"section".to_string()),
            "valid word 'section' was flagged: {unknown:?}"
        );
        assert!(
            unknown.contains(&"zxcvqwerasdf".to_string()),
            "nonsense word was not flagged: {unknown:?}"
        );
    }
}
