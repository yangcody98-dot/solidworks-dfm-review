"""Portable console lifecycle tests; no real review service/browser is started."""
import contextlib
import ctypes
import importlib.util
import io
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import types
import unittest
from unittest.mock import Mock, patch

MODULE_PATH = Path(__file__).resolve().parents[1] / "packaging" / "portable_start.py"
spec = importlib.util.spec_from_file_location("portable_start_test_target", MODULE_PATH)
portable = importlib.util.module_from_spec(spec)
spec.loader.exec_module(portable)


class PortableStartTests(unittest.TestCase):
    def setUp(self):
        self.temporary = tempfile.TemporaryDirectory(prefix="cnc-portable-test-")
        self.addCleanup(self.temporary.cleanup)
        self.root = Path(self.temporary.name)
        (self.root / "runtime" / "node").mkdir(parents=True)
        (self.root / "runtime" / "node" / "node.exe").touch()
        self.process = Mock()
        self.process.poll.return_value = None
        self.process.wait.return_value = 0
        self.launcher = types.SimpleNamespace(
            ROOT=self.root / "app", PORT=8767, APP_URL=portable.APP_URL,
            probe_health=Mock(return_value=self.health("stopped")),
            start_server=Mock(return_value=self.process),
            wait_for_health=Mock(return_value=self.health("ready")),
        )
        self.job = Mock()
        for p in [patch.object(portable, "PACKAGE_ROOT", self.root),
                  patch.object(portable, "load_launcher", return_value=self.launcher),
                  patch.object(portable, "WindowsJob", return_value=self.job),
                  patch.object(portable.webbrowser, "open", return_value=True),
                  patch.dict(os.environ, {"PATH": "original-path", "CNC_REVIEW_PORT": "8766"})]:
            p.start()
            self.addCleanup(p.stop)

    @staticmethod
    def health(state):
        return types.SimpleNamespace(state=state, message=f"health {state}")

    def run_main(self, args):
        out, err = io.StringIO(), io.StringIO()
        with contextlib.redirect_stdout(out), contextlib.redirect_stderr(err):
            code = portable.main(args)
        return code, out.getvalue(), err.getvalue()

    def test_check_reports_json_without_starting_or_owning_any_process(self):
        for state, code in portable.CHECK_CODES.items():
            self.launcher.probe_health.return_value = self.health(state)
            actual, out, _ = self.run_main(["--check"])
            self.assertEqual(actual, code)
            self.assertEqual(json.loads(out)["status"], state)
            self.assertEqual(json.loads(out)["port"], 8767)
        self.launcher.start_server.assert_not_called()
        portable.WindowsJob.assert_not_called()
        portable.webbrowser.open.assert_not_called()

    def test_embedded_node_and_port_are_set_before_launcher_import(self):
        def load():
            self.assertEqual(os.environ["CNC_REVIEW_PORT"], "8767")
            self.assertTrue(os.environ["PATH"].startswith(str(self.root / "runtime" / "node") + os.pathsep))
            return self.launcher
        portable.load_launcher.side_effect = load
        self.run_main(["--check"])

    def test_reuse_opens_http_page_without_creating_or_stopping_a_job(self):
        self.launcher.probe_health.return_value = self.health("ready")
        code, out, _ = self.run_main([])
        self.assertEqual(code, 0)
        self.assertIn("复用", out)
        portable.webbrowser.open.assert_called_once_with(portable.APP_URL, new=2)
        portable.WindowsJob.assert_not_called()
        self.launcher.start_server.assert_not_called()
        self.process.terminate.assert_not_called()
        self.process.kill.assert_not_called()

    def test_no_browser_reuse_never_opens_browser(self):
        self.launcher.probe_health.return_value = self.health("ready")
        self.assertEqual(self.run_main(["--no-browser"])[0], 0)
        portable.webbrowser.open.assert_not_called()

    def test_conflicting_or_not_ready_service_is_never_owned_or_restarted(self):
        for state in ["conflict", "not_ready", "error"]:
            self.launcher.probe_health.return_value = self.health(state)
            self.assertEqual(self.run_main(["--no-browser"])[0], 1)
        portable.WindowsJob.assert_not_called()
        self.launcher.start_server.assert_not_called()

    def test_own_server_is_assigned_before_health_polling_and_then_waited(self):
        events = []
        self.job.assign.side_effect = lambda process: events.append(("assign", process))
        self.launcher.wait_for_health.side_effect = lambda process: events.append(("health", process)) or self.health("ready")
        code, out, _ = self.run_main(["--no-browser"])
        self.assertEqual(code, 0)
        self.assertEqual(events, [("assign", self.process), ("health", self.process)])
        self.assertIn("保留此窗口", out)
        self.process.wait.assert_any_call()
        self.job.close.assert_called_once()
        portable.webbrowser.open.assert_not_called()

    def test_failed_start_cleans_only_the_owned_job_and_reports_log(self):
        self.launcher.wait_for_health.return_value = self.health("error")
        code, _, err = self.run_main(["--no-browser"])
        self.assertEqual(code, 1)
        self.assertIn("server.log", err)
        self.job.close.assert_called_once()

    def test_job_assignment_failure_immediately_terminates_only_new_child(self):
        self.job.assign.side_effect = OSError("test assignment denied")
        code, _, err = self.run_main(["--no-browser"])
        self.assertEqual(code, 1)
        self.assertIn("assignment denied", err)
        self.launcher.wait_for_health.assert_not_called()
        self.process.terminate.assert_called_once()
        self.job.close.assert_called_once()

    def test_ctrl_c_closes_own_job_and_waits_for_cleanup(self):
        self.process.wait.side_effect = [KeyboardInterrupt(), 0]
        code, out, _ = self.run_main(["--no-browser"])
        self.assertEqual(code, 0)
        self.assertIn("停止本次", out)
        self.job.close.assert_called_once()

    def test_another_launcher_winning_port_is_reused_without_being_killed(self):
        self.process.poll.return_value = 1
        code, out, _ = self.run_main(["--no-browser"])
        self.assertEqual(code, 0)
        self.assertIn("复用", out)
        self.job.close.assert_called_once()
        self.process.terminate.assert_not_called()
        self.process.kill.assert_not_called()

    def test_missing_runtime_check_is_machine_readable_and_does_not_start(self):
        (self.root / "runtime" / "node" / "node.exe").unlink()
        code, out, _ = self.run_main(["--check"])
        self.assertEqual(code, 4)
        self.assertEqual(json.loads(out)["status"], "error")
        self.assertIn("node.exe", json.loads(out)["message"])
        self.launcher.start_server.assert_not_called()

    def test_browser_failure_prints_the_correct_http_url(self):
        self.launcher.probe_health.return_value = self.health("ready")
        portable.webbrowser.open.return_value = False
        code, out, _ = self.run_main([])
        self.assertEqual(code, 0)
        self.assertIn(portable.APP_URL, out)


@unittest.skipUnless(os.name == "nt", "Windows Job Object integration")
class WindowsJobTests(unittest.TestCase):
    def test_close_kills_only_assigned_child_and_its_later_descendant(self):
        # The child blocks until assigned, then creates a controlled descendant.
        # No app server, browser or pre-existing process is involved.
        script = (
            "import subprocess,sys,time;sys.stdin.readline();"
            "p=subprocess.Popen([sys.executable,'-c','import time;time.sleep(30)'],creationflags=0x08000000);"
            "print(p.pid,flush=True);time.sleep(30)"
        )
        process = subprocess.Popen([sys.executable, "-u", "-c", script], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                   stderr=subprocess.PIPE, text=True, creationflags=0x08000000)
        job = portable.WindowsJob()
        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        from ctypes import wintypes
        kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
        kernel.OpenProcess.restype = wintypes.HANDLE
        kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
        kernel.WaitForSingleObject.restype = wintypes.DWORD
        kernel.TerminateProcess.argtypes = [wintypes.HANDLE, wintypes.UINT]
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        descendant = None
        try:
            job.assign(process)
            process.stdin.write("spawn\n")
            process.stdin.flush()
            pid = int(process.stdout.readline().strip())
            descendant = kernel.OpenProcess(0x00100001, False, pid)  # SYNCHRONIZE | TERMINATE
            self.assertTrue(descendant)
            job.close()
            self.assertIsNotNone(process.wait(timeout=10))
            self.assertEqual(kernel.WaitForSingleObject(descendant, 5000), 0)
        finally:
            job.close()
            if process.poll() is None:
                process.kill()
                process.wait(timeout=5)
            if descendant:
                if kernel.WaitForSingleObject(descendant, 0) != 0:
                    kernel.TerminateProcess(descendant, 1)
                    kernel.WaitForSingleObject(descendant, 5000)
                kernel.CloseHandle(descendant)
            for stream in (process.stdin, process.stdout, process.stderr):
                if stream:
                    stream.close()


if __name__ == "__main__":
    unittest.main()
