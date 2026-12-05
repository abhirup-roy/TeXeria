#!/bin/bash
# Builds the desktop app. macOS gets TeXeria.app (and optionally a .dmg with --dmg);
# Linux and Windows get a dist/ folder holding the binary next to its Node payload.
#
# Either way the payload (server.js + public/) sits beside the executable, which is
# where app_dir() in main.rs looks for it.
set -euo pipefail
cd "$(dirname "$0")"
ROOT="$(cd .. && pwd)"

MAKE_DMG=0
VERSION="${TEXERIA_VERSION:-}"
for arg in "$@"; do
  case "$arg" in
    --dmg) MAKE_DMG=1 ;;
    --version=*) VERSION="${arg#--version=}" ;;
    *) echo "usage: $0 [--dmg] [--version=vX.Y.Z]" >&2; exit 2 ;;
  esac
done

if [ -z "$VERSION" ]; then
  VERSION="v$(node -p "require('$ROOT/package.json').version" 2>/dev/null || echo "0.1.0")"
fi
BUNDLE_VER="${VERSION#v}"

cargo build --release
BIN="target/release/texeria"
[ -f "$BIN.exe" ] && BIN="$BIN.exe"

payload() {   # payload <destination dir>
  mkdir -p "$1"
  cp "$ROOT/server.js" "$1/"
  cp -R "$ROOT/public" "$1/"
}

case "$(uname -s)" in
  Darwin)
    APP="$ROOT/TeXeria.app"
    rm -rf "$APP"
    mkdir -p "$APP/Contents/MacOS"
    cp "$BIN" "$APP/Contents/MacOS/texeria"
    payload "$APP/Contents/Resources"
    [ -f "$ROOT/desktop/TeXeria.icns" ] && cp "$ROOT/desktop/TeXeria.icns" "$APP/Contents/Resources/TeXeria.icns"
    cat > "$APP/Contents/Info.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleName</key><string>TeXeria</string>
  <key>CFBundleDisplayName</key><string>TeXeria</string>
  <key>CFBundleIdentifier</key><string>dev.texeria.editor</string>
  <key>CFBundleVersion</key><string>${BUNDLE_VER}</string>
  <key>CFBundleShortVersionString</key><string>${BUNDLE_VER}</string>
  <key>CFBundleExecutable</key><string>texeria</string>
  <key>CFBundleIconFile</key><string>TeXeria</string>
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

    # Ad-hoc sign so macOS preserves local app identity and permissions.
    if command -v codesign >/dev/null 2>&1; then
      codesign --force --deep --sign - "$APP"
    fi
    echo "built $APP"

    if [ "$MAKE_DMG" -eq 1 ]; then
      ARCH="$(uname -m)"
      DMG="$ROOT/TeXeria-${VERSION}-macos-${ARCH}.dmg"
      STAGE="$(mktemp -d)"
      trap 'rm -rf "$STAGE"' EXIT
      cp -R "$APP" "$STAGE/"
      ln -s /Applications "$STAGE/Applications"
      rm -f "$DMG"
      hdiutil create -volname "TeXeria" -srcfolder "$STAGE" -ov -format UDZO "$DMG"
      echo "built $DMG"
    fi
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
