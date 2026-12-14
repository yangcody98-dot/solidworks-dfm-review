"""Start or reuse the local review server, then open its HTTP page."""
from __future__ import annotations

import argparse
from dataclasses import dataclass
import datetime
import errno
import http.client
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
import webbrowser


ROOT = Path(__file__).resolve().parent
HOST = "127.0.0.1"
PORT = int(os.environ.get("CNC_REVIEW_PORT", "8766"))
if not 1024 <= PORT <= 65535:
    raise ValueError("CNC_REVIEW_PORT must be between 1024 and 65535")
APP_URL = f"http://{HOST}:{PORT}/"
HEALTH_URL = APP_URL + "api/health"
STARTUP_TIMEOUT = 15.0
WINDOWS = os.name == "nt"


@dataclass(frozen=True)
class HealthStatus:
    state: str
    message: str


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def _bind_status() -> HealthStatus:
    """Verify availability without waiting for Windows' refused TCP connects.

    This socket never listens or accepts connections. Windows requires an
    exclusive bind so a service using SO_REUSEADDR cannot be mistaken for a
    free port. The context closes the reservation before a server can start.
    """
    if WINDOWS and not hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
        return HealthStatus("error", "当前环境不支持安全的独占端口检查，无法确认本站状态。未启动或结束其它服务。")
    try:
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reservation:
            if WINDOWS:
                reservation.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            # Never use SO_REUSEADDR / SO_REUSEPORT here and never call listen().
            reservation.bind((HOST, PORT))
        return HealthStatus("stopped", "本机审图服务尚未启动。")
    except OSError as error:
        if error.errno in {errno.EADDRINUSE, errno.EACCES, 10048, 10013} or getattr(error, "winerror", None) in {10048, 10013}:
            return HealthStatus("conflict", f"端口 {PORT} 无法独占绑定，可能已被其它服务占用或被系统保留。未启动服务；启动器不会结束任何进程。")
        return HealthStatus("error", f"无法确认端口 {PORT} 的状态：{error}。未尝试启动或结束其它服务。")


def probe_health(timeout: float = 0.8) -> HealthStatus:
    # Ignore system HTTP proxies: this application only talks to loopback.
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    try:
        request = urllib.request.Request(HEALTH_URL, headers={"Accept": "application/json"})
        with opener.open(request, timeout=timeout) as response:
            payload = json.loads(response.read(64 * 1024).decode("utf-8"))
    except (urllib.error.URLError, OSError, http.client.HTTPException):
        # A short HTTP timeout on an unbound Windows loopback port is common.
        # A local bind is immediate, so it also works after that budget expires
        # without adding another network-connect timeout to startup polling.
        return _bind_status()
    except (ValueError, UnicodeError):
        return HealthStatus("conflict", f"端口 {PORT} 的服务返回了无法识别的健康信息。请勿将其作为本站使用；启动器不会结束该进程。")

    if not isinstance(payload, dict) or payload.get("engine") != "OpenCascade WASM" or payload.get("mode") != "local":
        return HealthStatus("conflict", f"端口 {PORT} 已被其它服务占用，其健康信息不属于本站。启动器不会结束该进程。")
    if payload.get("version") and payload["version"] != "0.7.0":
        return HealthStatus("not_ready", "检测到其它版本的审图服务。请先关闭旧版启动窗口，再启动本版本；启动器不会结束现有进程。")
    if payload.get("ok") is not True or payload.get("ready") is not True:
        return HealthStatus("not_ready", "已找到本站服务，但几何引擎尚未准备好。请检查安装和服务日志。")
    return HealthStatus("ready", "本机审图服务已就绪。")


def start_server() -> subprocess.Popen:
    runtime = Path(os.environ["CNC_REVIEW_RUNTIME_DIR"]) if os.environ.get("CNC_REVIEW_RUNTIME_DIR") else ROOT / ".runtime"
    runtime.mkdir(parents=True, exist_ok=True)
    log_path = runtime / "server.log"
    flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
    env = os.environ.copy()
    env["PYTHONIOENCODING"] = "utf-8"
    with log_path.open("ab", buffering=0) as log:
        timestamp = datetime.datetime.now().astimezone().isoformat(timespec="seconds")
        log.write(f"\n[{timestamp}] Starting local review server with {sys.executable}\n".encode("utf-8"))
        return subprocess.Popen(
            [sys.executable, "-u", str(ROOT / "server.py")],
            cwd=str(ROOT),
            stdin=subprocess.DEVNULL,
            stdout=log,
            stderr=subprocess.STDOUT,
            env=env,
            creationflags=flags,
            close_fds=True,
        )


def wait_for_health(process: subprocess.Popen, timeout: float = STARTUP_TIMEOUT) -> HealthStatus:
    deadline = time.monotonic() + timeout
    last_health = None
    while True:
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            detail = f" 最近检查：{last_health.message}" if last_health and last_health.state == "conflict" else ""
            return HealthStatus("error", f"服务在 {timeout:g} 秒内未能就绪。{detail}")
        health = probe_health(timeout=min(0.5, remaining))
        # Check health before the child exit code, allowing simultaneous launchers
        # to reuse the server that won the port without touching either process.
        if health.state == "ready":
            return health
        exit_code = process.poll()
        if exit_code is not None:
            if health.state == "conflict":
                return health
            return HealthStatus("error", f"服务进程提前退出，退出代码 {exit_code}。")
        if health.state == "error":
            return health
        # Our live child may have bound the port after the HTTP attempt timed
        # out. Recheck its identity within the existing deadline, never assume
        # the occupied socket belongs to us or launch a second process.
        last_health = health
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            detail = f" 最近检查：{health.message}" if health.state == "conflict" else ""
            return HealthStatus("error", f"服务在 {timeout:g} 秒内未能就绪。{detail}")
        time.sleep(min(0.2, remaining))


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="启动或复用本机审图网站。请从此入口启动，不要直接打开 web/index.html。")
    parser.add_argument("--no-browser", action="store_true", help="仅准备服务，不打开浏览器")
    parser.add_argument("--check", action="store_true", help="只探测服务并输出 JSON 状态，不启动服务或浏览器")
    options = parser.parse_args(argv)
    health = probe_health()

    if options.check:
        print(json.dumps({"status": health.state, "url": APP_URL, "message": health.message}, ensure_ascii=False))
        return {"ready": 0, "stopped": 1, "not_ready": 2, "conflict": 3, "error": 4}[health.state]

    reused = health.state == "ready"
    if health.state == "stopped":
        try:
            process = start_server()
            health = wait_for_health(process)
        except OSError as error:
            health = HealthStatus("error", f"无法启动服务：{error}")

    if health.state != "ready":
        print(health.message, file=sys.stderr)
        print(f"服务日志：{ROOT / '.runtime' / 'server.log'}", file=sys.stderr)
        return 1

    print(f"{'已复用现有' if reused else '已启动'}本机审图服务：{APP_URL}")
    if not options.no_browser:
        try:
            opened = webbrowser.open(APP_URL, new=2)
        except (webbrowser.Error, OSError):
            opened = False
        if not opened:
            print(f"浏览器未能自动打开。请在浏览器地址栏打开：{APP_URL}", file=sys.stderr)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
