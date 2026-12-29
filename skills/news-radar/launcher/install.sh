#!/bin/bash
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$here"
found=""
for _ in 1 2 3 4 5 6 7 8; do
  if [[ -f "$root/package.json" ]]; then
    found="$root"
    break
  fi
  root="$(dirname "$root")"
done
if [[ -z "$found" ]]; then
  echo "找不到仓库" >&2
  exit 1
fi

app="$here/NewsRadar.app"
rm -rf "$app"
osacompile -o "$app" "$here/main.applescript"
printf '%s\n' "$found" > "$app/Contents/Resources/repo-root"
chmod +x "$here/run.sh"

plist="$app/Contents/Info.plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleIdentifier string pub.social-now.newsradar" "$plist"
/usr/libexec/PlistBuddy -c "Set :CFBundleName NewsRadar" "$plist"
/usr/libexec/PlistBuddy -c "Delete :CFBundleURLTypes" "$plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes array" "$plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0 dict" "$plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLName string News Radar" "$plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes array" "$plist"
/usr/libexec/PlistBuddy -c "Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string newsradar" "$plist"
/usr/libexec/PlistBuddy -c "Delete :LSUIElement" "$plist" 2>/dev/null || true
/usr/libexec/PlistBuddy -c "Add :LSUIElement bool true" "$plist"

lsregister="/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister"
codesign --force --sign - "$app"
"$lsregister" -f "$app"
echo "已注册 newsradar://"
