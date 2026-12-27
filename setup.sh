#!/usr/bin/env bash
set -euo pipefail
umask 077
source_dir=$(cd "$(dirname "$0")" && pwd)
name=$(sed -n 's/^  "name": "\([^"]*\)".*/\1/p' "$source_dir/package.json" | head -1)
case "$name" in code-from-telegram) ;; *) echo 'Unknown package'; exit 1;; esac
mode=${1:---service}

case "$mode" in --service|--foreground|--check) ;; *) echo 'Use --service, --foreground or --check'; exit 1;; esac
if [[ $EUID == 0 && $mode != --check ]]; then echo 'Run as a dedicated ordinary user.'; exit 1; fi
export CFT_HOME="${CFT_HOME:-$HOME/.$name}"
unit_dir="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user"
unit="$unit_dir/$name.service"
if [[ ! $CFT_HOME =~ ^/[a-zA-Z0-9_./-]+$ ]]; then echo 'Use an absolute CFT_HOME without spaces or special characters.'; exit 1; fi
if [[ $mode != --check && ( -e "$CFT_HOME/.env" || -e "$unit" || -e "$CFT_HOME/app" ) ]]; then
  echo 'Existing installation found. Settings, files and services were left untouched.'
  exit 0
fi
if [[ $mode == --service ]]; then
  systemctl --user show-environment >/dev/null || { echo 'A user systemd session is required. Try --foreground.'; exit 1; }
fi
for dependency in git curl tar xz sha256sum; do
  command -v "$dependency" >/dev/null || { echo "Install $dependency and rerun."; exit 1; }
done
if [[ $mode == --check ]]; then
  stage=$(mktemp -d "${TMPDIR:-/tmp}/cft-check.XXXXXXXX")
else
  mkdir -p "$CFT_HOME"
  stage=$(mktemp -d "$CFT_HOME/.install.XXXXXXXX")
fi
trap 'rm -rf -- "$stage"' EXIT
if [[ $mode == --check ]]; then export CFT_HOME="$stage/check"; mkdir "$CFT_HOME"; fi
case "$(uname -m)" in
  x86_64) arch=x64; digest=e18f625c59096773a08eabc889e41a9b44a265478ca3ad36441b66f8216dde17 ;;
  aarch64|arm64) arch=arm64; digest=1d72b6c0f94bed300f455af7a57c373b1b899cf6768c51176b336a200db5de31 ;;
  *) echo 'Expected Linux x64 or ARM64'; exit 1;;
esac
version=v24.24.0
archive="node-$version-linux-$arch.tar.xz"
echo "Installing a private Node $version runtime"
curl --retry 2 -fsSL "https://nodejs.org/dist/$version/$archive" -o "$stage/node.tar.xz"
printf '%s  %s\n' "$digest" "$stage/node.tar.xz" | sha256sum --check -
mkdir "$stage/app"
tar -xJf "$stage/node.tar.xz" -C "$stage/app" --strip-components=1
export PATH="$stage/app/bin:$PATH"
node "$source_dir/src/distribution.js" "$stage/app"
cd "$stage/app"
npm ci --omit=dev --ignore-scripts --no-audit --no-fund
while IFS= read -r -d '' f; do node --check "$f"; done < <(find . -path ./node_modules -prune -o -name '*.js' -print0)
if [[ $mode == --check ]]; then node install.js --check; exit; fi
node install.js --setup
cd "$CFT_HOME"
mv -T "$stage/app" "$CFT_HOME/app"
export PATH="$CFT_HOME/app/bin:/usr/local/bin:/usr/bin:/bin"
cd "$CFT_HOME/app"
if [[ $mode == --foreground ]]; then
  rm -rf -- "$stage"
  trap - EXIT
  exec node index.js
fi
mkdir -p "$unit_dir"
cat > "$unit" <<UNIT
[Unit]
Description=Code from Telegram
After=network-online.target

[Service]
WorkingDirectory=$CFT_HOME/app
Environment=CFT_HOME=$CFT_HOME
Environment=PATH=$PATH
ExecStart=$CFT_HOME/app/bin/node index.js
Restart=on-failure
RestartSec=15
UMask=0077
NoNewPrivileges=true
KillMode=control-group

[Install]
WantedBy=default.target
UNIT
systemctl --user daemon-reload
systemctl --user enable --now "$name.service"
systemctl --user is-active "$name.service"
echo "Check logs with journalctl --user -u $name.service"
echo 'For startup before login, enable user lingering with loginctl enable-linger.'
