"""Console owner for the offline Windows bundle; copied to its ZIP root.

Only a server created by this invocation is assigned to our non-inheritable
Windows Job Object. Closing the console releases the last job handle, killing
that server and its later Node workers. A reused service is never assigned.
"""
from __future__ import annotations

import argparse
import ctypes
import importlib
import json
import os
from pathlib import Path
import subprocess
import sys
import webbrowser


PACKAGE_ROOT = Path(__file__).resolve().parent
PORT = 8767
APP_URL = f"http://127.0.0.1:{PORT}/"
CHECK_CODES = {"ready": 0, "stopped": 1, "not_ready": 2, "conflict": 3, "error": 4}


def configure_environment() -> None:
    node_dir = PACKAGE_ROOT / "runtime" / "node"
    if not (node_dir / "node.exe").is_file():
        raise FileNotFoundError("便携包缺少 runtime/node/node.exe，请完整解压后再启动。")
    os.environ["PATH"] = str(node_dir) + os.pathsep + os.environ.get("PATH", "")
    os.environ["CNC_REVIEW_PORT"] = str(PORT)


def load_launcher():
    # The bundled python._pth explicitly includes app/. Do not use PYTHONPATH,
    # the machine's site-packages or the current working directory to import it.
    launcher = importlib.import_module("launcher")
    expected = (PACKAGE_ROOT / "app" / "launcher.py").resolve()
    actual = Path(launcher.__file__).resolve()
    if actual != expected or launcher.PORT != PORT:
        raise RuntimeError("未能加载便携包内的启动器或端口配置，请使用完整便携包。")
    return launcher


class WindowsJob:
    """A private KILL_ON_JOB_CLOSE job; its handle is never inherited."""

    def __init__(self):
        if os.name != "nt":
            raise RuntimeError("此便携包仅支持 Windows x64。")
        from ctypes import wintypes

        class BASIC_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ("PerProcessUserTimeLimit", ctypes.c_longlong),
                ("PerJobUserTimeLimit", ctypes.c_longlong),
                ("LimitFlags", wintypes.DWORD),
                ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t),
                ("ActiveProcessLimit", wintypes.DWORD),
                ("Affinity", ctypes.c_size_t),
                ("PriorityClass", wintypes.DWORD),
                ("SchedulingClass", wintypes.DWORD),
            ]

        class IO_COUNTERS(ctypes.Structure):
            _fields_ = [(name, ctypes.c_ulonglong) for name in (
                "ReadOperationCount", "WriteOperationCount", "OtherOperationCount",
                "ReadTransferCount", "WriteTransferCount", "OtherTransferCount",
            )]

        class EXTENDED_LIMIT_INFORMATION(ctypes.Structure):
            _fields_ = [
                ("BasicLimitInformation", BASIC_LIMIT_INFORMATION),
                ("IoInfo", IO_COUNTERS),
                ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t),
                ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t),
            ]

        self._kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        self._kernel.CreateJobObjectW.argtypes = [ctypes.c_void_p, wintypes.LPCWSTR]
        self._kernel.CreateJobObjectW.restype = wintypes.HANDLE
        self._kernel.SetInformationJobObject.argtypes = [wintypes.HANDLE, ctypes.c_int, ctypes.c_void_p, wintypes.DWORD]
        self._kernel.SetInformationJobObject.restype = wintypes.BOOL
        self._kernel.AssignProcessToJobObject.argtypes = [wintypes.HANDLE, wintypes.HANDLE]
        self._kernel.AssignProcessToJobObject.restype = wintypes.BOOL
        self._kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        self._kernel.CloseHandle.restype = wintypes.BOOL
        # NULL security attributes create a non-inheritable, unnamed handle.
        self._handle = self._kernel.CreateJobObjectW(None, None)
        if not self._handle:
            raise ctypes.WinError(ctypes.get_last_error())
        info = EXTENDED_LIMIT_INFORMATION()
        info.BasicLimitInformation.LimitFlags = 0x00002000  # KILL_ON_JOB_CLOSE
        if not self._kernel.SetInformationJobObject(self._handle, 9, ctypes.byref(info), ctypes.sizeof(info)):
            error = ctypes.WinError(ctypes.get_last_error())
            self.close()
            raise error

    def assign(self, process: subprocess.Popen) -> None:
        # Use the retained Popen handle, not a fresh PID lookup that could refer
        # to a different process after a fast child exit. Pinned CPython/Windows
        # exposes this native handle on Popen.
        handle = getattr(process, "_handle", None)
        if not self._handle or handle is None:
            raise RuntimeError("无法取得本次服务进程句柄，未继续运行无保护的服务。")
        if not self._kernel.AssignProcessToJobObject(self._handle, int(handle)):
            raise ctypes.WinError(ctypes.get_last_error())

    def close(self) -> None:
        handle, self._handle = self._handle, None
        if handle and not self._kernel.CloseHandle(handle):
            raise ctypes.WinError(ctypes.get_last_error())


def _open_browser(url: str) -> None:
    try:
        opened = webbrowser.open(url, new=2)
    except (webbrowser.Error, OSError):
        opened = False
    if not opened:
        print(f"浏览器未能自动打开，请在地址栏打开：{url}")


def _cleanup_owned(process, job, assigned: bool) -> None:
    if job is not None:
        try:
            job.close()
        except OSError as error:
            print(f"服务进程组清理失败：{error}", file=sys.stderr)
    if process is None:
        return
    try:
        if not assigned and process.poll() is None:
            process.terminate()
        process.wait(timeout=5)
    except subprocess.TimeoutExpired:
        # This handle belongs only to the child we just created. Never find or
        # terminate a process by port number, image name or another service PID.
        process.kill()
        process.wait(timeout=5)
    except OSError:
        pass


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description="启动 Windows 离线便携审图站；保留此窗口以维持服务。")
    parser.add_argument("--no-browser", action="store_true", help="不自动打开浏览器")
    parser.add_argument("--check", action="store_true", help="只输出 JSON 状态，不启动或停止服务")
    options = parser.parse_args(argv)
    process = job = None
    assigned = False
    launcher = None
    try:
        configure_environment()
        launcher = load_launcher()
        health = launcher.probe_health()
        if options.check:
            print(json.dumps({"status": health.state, "url": APP_URL, "port": PORT, "message": health.message}, ensure_ascii=False))
            return CHECK_CODES.get(health.state, 4)
        if health.state == "ready":
            print(f"已复用本机审图服务：{APP_URL}")
            if not options.no_browser:
                _open_browser(APP_URL)
            return 0
        if health.state != "stopped":
            print(health.message, file=sys.stderr)
            return 1
        job = WindowsJob()
        process = launcher.start_server()
        job.assign(process)
        assigned = True
        health = launcher.wait_for_health(process)
        if health.state != "ready":
            print(health.message, file=sys.stderr)
            print(f"服务日志：{launcher.ROOT / '.runtime' / 'server.log'}", file=sys.stderr)
            return 1
        # A simultaneous launcher may win the port before our child exits. Its
        # ready service is reusable; our own job is still cleaned independently.
        if process.poll() is not None:
            print(f"已复用本机审图服务：{APP_URL}")
            if not options.no_browser:
                _open_browser(APP_URL)
            return 0
        print(f"便携审图服务已启动：{APP_URL}")
        print("请保留此窗口。按 Ctrl+C 或关闭窗口，可停止本次启动的服务。")
        if not options.no_browser:
            _open_browser(APP_URL)
        exit_code = process.wait()
        if exit_code:
            print(f"服务已退出（代码 {exit_code}）。日志：{launcher.ROOT / '.runtime' / 'server.log'}", file=sys.stderr)
            return 1
        return 0
    except KeyboardInterrupt:
        print("\n正在停止本次启动的审图服务……")
        return 0
    except (OSError, ImportError, RuntimeError, ValueError) as error:
        message = f"便携审图站未能启动：{error}"
        if options.check:
            print(json.dumps({"status": "error", "url": APP_URL, "port": PORT, "message": message}, ensure_ascii=False))
            return 4
        print(message, file=sys.stderr)
        if launcher is not None:
            print(f"服务日志：{launcher.ROOT / '.runtime' / 'server.log'}", file=sys.stderr)
        return 1
    finally:
        _cleanup_owned(process, job, assigned)


if __name__ == "__main__":
    raise SystemExit(main())
