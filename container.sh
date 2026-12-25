#!/bin/sh
set -eu
umask 077
export HOME=/data/home CFT_HOME=/data/bridge
if [ "${RAILWAY_ENVIRONMENT_ID:-}" ] && [ "${RAILWAY_VOLUME_MOUNT_PATH:-}" != /data ]; then
  echo 'Attach a persistent Railway volume at /data.' >&2
  exit 1
fi
if ! awk '$5=="/data" {ok=1} END {exit !ok}' /proc/self/mountinfo; then
  echo 'Missing persistent /data mount. Refusing to start.' >&2
  exit 1
fi
if [ "$(id -u)" = 0 ]; then
  for dir in "$HOME" "$CFT_HOME"; do
    if [ -L "$dir" ]; then exit 1; fi
    mkdir -p "$dir"
    chown node:node "$dir"
    chmod 700 "$dir"
  done
  exec gosu node "$0" "$@"
fi
case "${1:-serve}" in
  check) exec node install.js --check ;;
  serve)
    node install.js --check
    exec node index.js ;;
  *) echo 'Expected check or serve.' >&2; exit 1 ;;
esac
