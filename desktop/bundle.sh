#!/bin/bash
# Builds the desktop app. macOS gets Aether.app; Linux and Windows get a dist/
# folder holding the binary next to its Node payload.
#
# Either way the payload (server.js + public/) sits beside the executable, which is
# where app_dir() in main.rs looks for it.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"

cargo build --release
BIN="target/release/aether"
[ -f "$BIN.exe" ] && BIN="$BIN.exe"

payload() {   # payload <destination dir>
  mkdir -p "$1"
  cp "$ROOT/server.js" "$1/"
  cp -R "$ROOT/public" "$1/"
}

case "$(uname -s)" in
  Darwin)
    APP="$ROOT/Aether.app"
    rm -rf "$APP"
    mkdir -p "$APP/Contents/MacOS"
    cp "$BIN" "$APP/Contents/MacOS/aether"
    payload "$APP/Contents/Resources"
    [ -f "$ROOT/desktop/Aether.icns" ] && cp "$ROOT/desktop/Aether.icns" "$APP/Contents/Resources/Aether.icns"
    cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>Aether</string>
  <key>CFBundleDisplayName</key><string>Aether</string>
  <key>CFBundleIdentifier</key><string>dev.aether.editor</string>
  <key>CFBundleVersion</key><string>0.1.0</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleExecutable</key><string>aether</string>
  <key>CFBundleIconFile</key><string>Aether</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>LSMinimumSystemVersion</key><string>11.0</string>
  <key>LSApplicationCategoryType</key><string>public.app-category.productivity</string>
  <key>NSPrincipalClass</key><string>NSApplication</string>
  <key>NSHighResolutionCapable</key><true/>
  <key>NSSupportsAutomaticGraphicsSwitching</key><true/>
  <key>CFBundleDocumentTypes</key>
  <array>
    <dict>
      <key>CFBundleTypeName</key><string>LaTeX Document</string>
      <key>CFBundleTypeRole</key><string>Editor</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>CFBundleTypeExtensions</key>
      <array>
        <string>tex</string>
        <string>ltx</string>
        <string>bib</string>
        <string>cls</string>
        <string>sty</string>
      </array>
    </dict>
    <dict>
      <key>CFBundleTypeName</key><string>LaTeX Project Folder</string>
      <key>CFBundleTypeRole</key><string>Editor</string>
      <key>LSHandlerRank</key><string>Alternate</string>
      <key>LSItemContentTypes</key>
      <array>
        <string>public.folder</string>
      </array>
    </dict>
  </array>
</dict>
</plist>
PLIST
    echo "built $APP"
    ;;
  *)
    # Linux needs libwebkit2gtk-4.1-dev at build time; Windows uses WebView2.
    DIST="$ROOT/dist"
    rm -rf "$DIST"
    mkdir -p "$DIST"
    cp "$BIN" "$DIST/"
    payload "$DIST"
    echo "built $DIST — run $DIST/$(basename "$BIN")"
    ;;
esac
