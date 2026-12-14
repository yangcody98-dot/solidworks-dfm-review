"""Launcher tests never start a real service or open a browser."""
import contextlib
import errno
import importlib.util
import io
import json
import os
import socket
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from unittest.mock import Mock, call, patch
import urllib.error

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("cnc_launcher", ROOT / "launcher.py")
launcher = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = launcher
spec.loader.exec_module(launcher)


def health(state):
    return launcher.HealthStatus(state, "test status")


class LauncherTests(unittest.TestCase):
    def probe_payload(self, payload):
        response = io.BytesIO(json.dumps(payload).encode("utf-8"))
        opener = Mock()
        opener.open.return_value = response
        with patch.object(launcher.urllib.request, "build_opener", return_value=opener):
            return launcher.probe_health()

    def invoke(self, states, args, child=None):
        output, error = io.StringIO(), io.StringIO()
        child = child or Mock(poll=Mock(return_value=None))
        with patch.object(launcher, "probe_health", side_effect=states), patch.object(launcher, "start_server", return_value=child) as start, patch.object(launcher.webbrowser, "open") as browser, patch.object(launcher.time, "sleep"), contextlib.redirect_stdout(output), contextlib.redirect_stderr(error):
            code = launcher.main(args)
        return code, output.getvalue(), error.getvalue(), start, browser

    def test_health_requires_the_local_app_signature(self):
        self.assertEqual(self.probe_payload({"ok": True, "ready": True, "engine": "OpenCascade WASM", "mode": "local"}).state, "ready")
        self.assertEqual(self.probe_payload({"ok": True, "ready": True, "engine": "Another service", "mode": "local"}).state, "conflict")
        self.assertEqual(self.probe_payload(["OpenCascade WASM", "local"]).state, "conflict")

    def test_matching_but_unready_service_is_not_replaced(self):
        self.assertEqual(self.probe_payload({"ok": True, "ready": False, "engine": "OpenCascade WASM", "mode": "local"}).state, "not_ready")
        code, _, error, start, browser = self.invoke([health("not_ready")], ["--no-browser"])
        self.assertEqual(code, 1)
        self.assertIn("server.log", error)
        start.assert_not_called()
        browser.assert_not_called()

    def test_another_app_version_is_not_silently_reused(self):
        status = self.probe_payload({"ok": True, "ready": True, "engine": "OpenCascade WASM", "mode": "local", "version": "0.6.0"})
        self.assertEqual(status.state, "not_ready")
        self.assertIn("旧版", status.message)

    def test_invalid_health_json_is_an_explicit_port_conflict(self):
        opener = Mock()
        opener.open.return_value = io.BytesIO(b"<html>another application</html>")
        with patch.object(launcher.urllib.request, "build_opener", return_value=opener):
            result = launcher.probe_health()
        self.assertEqual(result.state, "conflict")
        self.assertIn("8766", result.message)

    def test_http_timeout_on_cold_windows_port_uses_exclusive_bind(self):
        opener = Mock()
        opener.open.side_effect = urllib.error.URLError(TimeoutError("timed out"))
        with patch.object(launcher, "WINDOWS", True), patch.object(launcher.socket, "SO_EXCLUSIVEADDRUSE", -5, create=True), patch.object(launcher.urllib.request, "build_opener", return_value=opener), patch.object(launcher.socket, "socket") as factory, patch.object(launcher.socket, "create_connection") as connect:
            reservation = factory.return_value.__enter__.return_value
            self.assertEqual(launcher.probe_health(timeout=0.01).state, "stopped")
            reservation.setsockopt.assert_called_once_with(socket.SOL_SOCKET, -5, 1)
            reservation.bind.assert_called_once_with((launcher.HOST, launcher.PORT))
            reservation.listen.assert_not_called()
            connect.assert_not_called()
            factory.return_value.__exit__.assert_called_once()
            reservation.assert_has_calls([call.setsockopt(socket.SOL_SOCKET, -5, 1), call.bind((launcher.HOST, launcher.PORT))])

    def test_failed_exclusive_bind_never_reports_port_free(self):
        opener = Mock()
        opener.open.side_effect = urllib.error.URLError(TimeoutError("timed out"))
        for code, expected in [(errno.EADDRINUSE, "conflict"), (errno.EACCES, "conflict"), (10048, "conflict"), (10013, "conflict"), (errno.EINVAL, "error")]:
            with self.subTest(code=code), patch.object(launcher.urllib.request, "build_opener", return_value=opener), patch.object(launcher.socket, "socket") as factory:
                reservation = factory.return_value.__enter__.return_value
                reservation.bind.side_effect = OSError(code, "bind denied")
                self.assertEqual(launcher.probe_health(timeout=0.01).state, expected)
                reservation.listen.assert_not_called()

    @unittest.skipUnless(os.name == "nt", "Windows exclusive-bind regression")
    def test_real_cold_port_and_bound_but_not_listening_port(self):
        # Only reserve an ephemeral test port; never touch the application's
        # running port and never create a listening server or a child process.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reserved:
            reserved.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            reserved.bind(("127.0.0.1", 0))
            port = reserved.getsockname()[1]
            url = f"http://127.0.0.1:{port}/api/health"
            with patch.object(launcher, "PORT", port), patch.object(launcher, "HEALTH_URL", url):
                self.assertEqual(launcher.probe_health(timeout=0.02).state, "conflict")
        with patch.object(launcher, "PORT", port), patch.object(launcher, "HEALTH_URL", url):
            self.assertEqual(launcher.probe_health(timeout=0.02).state, "stopped")
        # Availability checks must release their reservation immediately.
        with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as again:
            again.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
            again.bind(("127.0.0.1", port))

    def test_check_is_read_only_and_returns_json_status(self):
        for state, expected in [("ready", 0), ("stopped", 1), ("conflict", 3)]:
            code, output, _, start, browser = self.invoke([health(state)], ["--check", "--no-browser"])
            self.assertEqual(code, expected)
            self.assertEqual(json.loads(output)["status"], state)
            start.assert_not_called()
            browser.assert_not_called()

    def test_ready_service_is_reused_without_starting_or_opening_when_suppressed(self):
        code, output, _, start, browser = self.invoke([health("ready")], ["--no-browser"])
        self.assertEqual(code, 0)
        self.assertIn("已复用", output)
        self.assertIn(launcher.APP_URL, output)
        start.assert_not_called()
        browser.assert_not_called()

    def test_foreign_service_is_never_replaced(self):
        code, _, error, start, browser = self.invoke([health("conflict")], ["--no-browser"])
        self.assertEqual(code, 1)
        self.assertIn("server.log", error)
        start.assert_not_called()
        browser.assert_not_called()

    def test_missing_service_is_started_once_and_waited_for(self):
        code, output, _, start, browser = self.invoke([health("stopped"), health("stopped"), health("ready")], ["--no-browser"])
        self.assertEqual(code, 0)
        self.assertIn("已启动", output)
        start.assert_called_once_with()
        browser.assert_not_called()

    def test_live_starting_child_can_bind_between_http_attempts(self):
        code, output, _, start, browser = self.invoke([health("stopped"), health("conflict"), health("ready")], ["--no-browser"])
        self.assertEqual(code, 0)
        self.assertIn("已启动", output)
        start.assert_called_once_with()
        browser.assert_not_called()

    def test_child_failure_is_reported_with_log_path(self):
        child = Mock(poll=Mock(return_value=1))
        code, _, error, start, browser = self.invoke([health("stopped"), health("stopped")], ["--no-browser"], child)
        self.assertEqual(code, 1)
        self.assertIn("提前退出", error)
        self.assertIn("server.log", error)
        start.assert_called_once_with()
        browser.assert_not_called()

    def test_startup_timeout_is_bounded(self):
        with patch.object(launcher.time, "monotonic", side_effect=[0.0, 15.1]), patch.object(launcher, "probe_health") as probe:
            result = launcher.wait_for_health(Mock(), timeout=15)
        self.assertEqual(result.state, "error")
        self.assertIn("15 秒", result.message)
        probe.assert_not_called()

    def test_browser_receives_http_url_only_after_verified_health(self):
        code, _, _, start, browser = self.invoke([health("ready")], [])
        self.assertEqual(code, 0)
        start.assert_not_called()
        browser.assert_called_once_with("http://127.0.0.1:8766/", new=2)

    def test_spawn_uses_current_python_hidden_window_and_project_log(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            with patch.object(launcher, "ROOT", root), patch.object(launcher.subprocess, "Popen") as popen:
                launcher.start_server()
                args, options = popen.call_args
                self.assertEqual(args[0], [sys.executable, "-u", str(root / "server.py")])
                self.assertEqual(options["cwd"], str(root))
                self.assertEqual(options["stderr"], subprocess.STDOUT)
                self.assertEqual(options["stdin"], subprocess.DEVNULL)
                expected_flags = getattr(subprocess, "CREATE_NO_WINDOW", 0x08000000) if os.name == "nt" else 0
                self.assertEqual(options["creationflags"], expected_flags)
                self.assertEqual(Path(options["stdout"].name), root / ".runtime" / "server.log")
            self.assertIn(b"Starting local review server", (root / ".runtime" / "server.log").read_bytes())


if __name__ == "__main__":
    unittest.main()
