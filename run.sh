#!/usr/bin/env bash
# Runs the Protocol Designer platform (web app + REST API + MCP over HTTP) in the background.
#
#   ./run.sh            start (same as ./run.sh start)
#   ./run.sh stop       stop
#   ./run.sh restart    stop, then start
#   ./run.sh status     show whether it is running
#   ./run.sh logs       follow the server log
#
# MongoDB runs in the shared docker container "mongodb"; it is started if needed but never stopped here.

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
RUN_DIR="$ROOT/.run"
PID_FILE="$RUN_DIR/server.pid"
LOG_FILE="$RUN_DIR/server.log"
MONGO_CONTAINER="${MONGO_CONTAINER:-mongodb}"

cd "$ROOT"

# Pick up PORT / HOST / MONGODB_* from .env, without overriding the caller's environment.
if [[ -f .env ]]; then
  while IFS='=' read -r key value; do
    [[ "$key" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]] || continue
    if [[ -z "${!key:-}" ]]; then export "$key=${value%$'\r'}"; fi
  done < <(grep -Ev '^\s*(#|$)' .env)
fi
PORT="${PORT:-4000}"
HOST="${HOST:-127.0.0.1}"
URL="http://${HOST}:${PORT}"

info() { printf '\033[1;34m▸\033[0m %s\n' "$*"; }
ok() { printf '\033[1;32m✔\033[0m %s\n' "$*"; }
warn() { printf '\033[1;33m!\033[0m %s\n' "$*" >&2; }
fail() {
  printf '\033[1;31m✖\033[0m %s\n' "$*" >&2
  exit 1
}

running_pid() {
  [[ -f "$PID_FILE" ]] || return 1
  local pid
  pid="$(cat "$PID_FILE")"
  if [[ -n "$pid" ]] && kill -0 "$pid" 2>/dev/null; then
    echo "$pid"
  else
    rm -f "$PID_FILE"
    return 1
  fi
}

# PID listening on $PORT, if any.
port_pid() {
  lsof -t -nP -iTCP:"$PORT" -sTCP:LISTEN 2>/dev/null | head -n 1
}

ensure_mongo() {
  if ! command -v docker >/dev/null 2>&1; then
    warn "docker not found; assuming MongoDB is reachable at ${MONGODB_URI:-mongodb://localhost:27017}"
    return
  fi
  local state
  if ! state="$(docker inspect -f '{{.State.Running}}' "$MONGO_CONTAINER" 2>/dev/null)"; then
    warn "docker container \"$MONGO_CONTAINER\" not found; assuming MongoDB is reachable at ${MONGODB_URI:-mongodb://localhost:27017}"
    return
  fi
  if [[ "$state" != "true" ]]; then
    info "Starting MongoDB container \"$MONGO_CONTAINER\"…"
    docker start "$MONGO_CONTAINER" >/dev/null
    for _ in $(seq 1 20); do
      docker exec "$MONGO_CONTAINER" mongosh --quiet --eval 'db.runCommand({ ping: 1 }).ok' >/dev/null 2>&1 && break
      sleep 0.5
    done
  fi
  ok "MongoDB container \"$MONGO_CONTAINER\" is running"
}

ensure_deps() {
  command -v node >/dev/null 2>&1 || fail "node is not installed"
  if [[ ! -d node_modules ]] || [[ package-lock.json -nt node_modules ]]; then
    info "Installing dependencies…"
    npm install --no-audit --no-fund >/dev/null
  fi
}

# Rebuild the web client when it is missing or older than its sources.
ensure_build() {
  if [[ ! -f dist/index.html ]] || [[ -n "$(find client vite.config.js -newer dist/index.html -type f 2>/dev/null | head -n 1)" ]]; then
    info "Building web client…"
    npm run build --silent >/dev/null
  fi
}

start() {
  local pid
  if pid="$(running_pid)"; then
    ok "Already running (pid $pid) at $URL"
    return
  fi
  if pid="$(port_pid)" && [[ -n "$pid" ]]; then
    fail "Port $PORT is already in use by pid $pid ($(ps -o comm= -p "$pid")). Stop it or set PORT in .env."
  fi

  ensure_deps
  ensure_mongo
  ensure_build

  mkdir -p "$RUN_DIR"
  info "Starting server…"
  printf '\n=== %s start ===\n' "$(date '+%Y-%m-%d %H:%M:%S')" >>"$LOG_FILE"
  nohup node --env-file-if-exists=.env server/index.js >>"$LOG_FILE" 2>&1 &
  echo $! >"$PID_FILE"

  for _ in $(seq 1 30); do
    if ! running_pid >/dev/null; then
      tail -n 20 "$LOG_FILE" >&2
      fail "Server exited during startup (log: $LOG_FILE)"
    fi
    if curl -fs -o /dev/null "$URL/api/protocols"; then
      ok "Protocol Designer is running (pid $(cat "$PID_FILE"))"
      echo "    Web UI   $URL"
      echo "    MCP      $URL/mcp"
      echo "    Log      $LOG_FILE"
      return
    fi
    sleep 0.5
  done
  tail -n 20 "$LOG_FILE" >&2
  fail "Server did not become ready within 15s (log: $LOG_FILE)"
}

stop() {
  local pid
  if ! pid="$(running_pid)"; then
    # Fall back to the port, but only stop a process that is this app's server.
    pid="$(port_pid || true)"
    if [[ -z "$pid" ]] || ! ps -o command= -p "$pid" | grep -q "server/index.js"; then
      ok "Not running"
      return
    fi
  fi

  info "Stopping server (pid $pid)…"
  kill -TERM "$pid" 2>/dev/null || true
  for _ in $(seq 1 20); do
    kill -0 "$pid" 2>/dev/null || break
    sleep 0.5
  done
  if kill -0 "$pid" 2>/dev/null; then
    warn "Server did not exit after 10s; killing it"
    kill -KILL "$pid" 2>/dev/null || true
  fi
  rm -f "$PID_FILE"
  ok "Stopped (MongoDB container left running)"
}

status() {
  local pid
  if pid="$(running_pid)"; then
    if curl -fs -o /dev/null "$URL/api/protocols"; then
      ok "Running (pid $pid) at $URL — MCP at $URL/mcp"
    else
      warn "Process $pid is running but $URL is not responding (log: $LOG_FILE)"
      return 1
    fi
  else
    echo "Not running"
    return 3
  fi
}

case "${1:-start}" in
  start) start ;;
  stop) stop ;;
  restart) stop && start ;;
  status) status ;;
  logs)
    [[ -f "$LOG_FILE" ]] || fail "No log yet ($LOG_FILE)"
    tail -n 50 -f "$LOG_FILE"
    ;;
  -h | --help | help) sed -n '2,10p' "$0" | sed 's/^# \{0,1\}//' ;;
  *)
    echo "Usage: $0 [start|stop|restart|status|logs]" >&2
    exit 2
    ;;
esac
