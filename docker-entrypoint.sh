#!/bin/sh
# Starts the app as the unprivileged `bun` user (uid 1000). Root is only used
# first, to hand that user whatever it cannot write in the data directory:
# an install that an older image ran as root left its database owned by root.
set -eu

if [ "$(id -u)" = "0" ]; then
  data_dir="$(dirname "${DATABASE_PATH:-/app/data/invoice.db}")"
  mkdir -p "$data_dir"
  as_bun() { setpriv --reuid=bun --regid=bun --init-groups "$@"; }
  for entry in "$data_dir" "$data_dir"/* "$data_dir"/.[!.]*; do
    [ -e "$entry" ] || continue
    if ! as_bun test -w "$entry"; then
      chown -R bun:bun "$entry"
    fi
  done
  exec setpriv --reuid=bun --regid=bun --init-groups "$@"
fi

exec "$@"
