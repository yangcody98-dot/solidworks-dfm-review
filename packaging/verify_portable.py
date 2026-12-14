"""Verify a built Windows ZIP without installed application dependencies.

Run with the host Python (host psutil is required). --work must not exist.
No existing directory is removed. On success the second bundled runner stays
running on 127.0.0.1:8767 for browser QA; its PID is in verification.json.
"""
from __future__ import annotations

import argparse
from collections import Counter
from datetime import datetime, timezone
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import re
import socket
import stat
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.request
import zipfile

PORT = 8767
BASE_URL = f"http://127.0.0.1:{PORT}"
EXAMPLE_IDS = {"reference", "warnings", "external-cylinder", "rectangular-pocket", "overhang-observation", "sheet-bend"}
FORBIDDEN_PARTS = {"test", "tests", "artifacts", ".runtime", ".git", ".pytest_cache", "__pycache__", "uploads"}
CAD_SUFFIXES = {".step", ".stp", ".stl", ".iges", ".igs", ".3mf", ".sldprt", ".sldasm", ".fcstd", ".brep"}
CREATE_NO_WINDOW = 0x08000000


class VerificationError(RuntimeError):
    pass


def require(condition, message):
    if not condition:
        raise VerificationError(message)


def utc_now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def digest(path):
    value = hashlib.sha256()
    with path.open("rb") as stream:
        for chunk in iter(lambda: stream.read(1024 * 1024), b""):
            value.update(chunk)
    return value.hexdigest()


def inside(path, root):
    return Path(path).resolve().is_relative_to(root.resolve())


def safe_relative(name):
    require(isinstance(name, str) and name and "\\" not in name and "\x00" not in name,
            f"Unsafe archive/checksum path: {name!r}")
    require(not name.startswith("/") and "//" not in name, f"Absolute/ambiguous path: {name!r}")
    parts = name.rstrip("/").split("/")
    for part in parts:
        require(part not in {"", ".", ".."} and not any(ord(char) < 32 for char in part), f"Unsafe path: {name!r}")
        require(not any(char in part for char in ':<>"|?*') and not part.endswith((" ", ".")),
                f"Invalid Windows filename: {name!r}")
        require(not re.fullmatch(r"(?i)(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])", part.split(".")[0]),
                f"Windows device path: {name!r}")
    return PurePosixPath(*parts)


def assert_port_free():
    # Exclusive bind checks even a socket that is bound but not listening.
    # It never connects to or terminates a pre-existing service.
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as reservation:
        reservation.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        try:
            reservation.bind(("127.0.0.1", PORT))
        except OSError as error:
            raise VerificationError(f"Port {PORT} is occupied/reserved; no existing process was touched: {error}") from error


def extract_archive(archive, work):
    with zipfile.ZipFile(archive) as bundle:
        entries = bundle.infolist()
        require(0 < len(entries) <= 100000, "Unexpected ZIP entry count")
        require(sum(item.file_size for item in entries) <= 3 * 1024**3, "ZIP exceeds 3 GiB extraction budget")
        seen, validated, roots, files = set(), [], set(), set()
        for item in entries:
            relative = safe_relative(item.filename)
            key = relative.as_posix().casefold()
            require(key not in seen, f"Duplicate/case-colliding ZIP entry: {item.filename}")
            seen.add(key)
            roots.add(relative.parts[0])
            mode = (item.external_attr >> 16) & 0xFFFF
            require(stat.S_IFMT(mode) in {0, stat.S_IFREG, stat.S_IFDIR}, f"ZIP links/special files rejected: {item.filename}")
            require(not item.flag_bits & 1, "Encrypted ZIP entries are unsupported")
            require(item.file_size <= 1024**3, f"Oversized ZIP entry: {item.filename}")
            require(not any(part.casefold() in FORBIDDEN_PARTS for part in relative.parts),
                    f"User/development data leakage rejected: {item.filename}")
            if not item.is_dir():
                require(len(relative.parts) > 1, "ZIP must have one package directory")
                files.add(relative.as_posix())
            validated.append((item, relative))
        require(len(roots) == 1, "ZIP must contain exactly one top-level package directory")
        root_name = next(iter(roots))
        root = work / "extracted" / root_name
        require(not root.exists(), "Extraction directory already exists")
        # Reject file/directory conflicts before any extraction or execution.
        folded_files = {name.casefold() for name in files}
        for _, relative in validated:
            for parent in relative.parents:
                require(parent.as_posix().casefold() not in folded_files, f"File used as directory: {relative}")
        for item, relative in validated:
            target = work / "extracted" / Path(*relative.parts)
            require(inside(target, work), "Extraction escaped work directory")
            if item.is_dir():
                target.mkdir(parents=True, exist_ok=True)
            else:
                target.parent.mkdir(parents=True, exist_ok=True)
                with bundle.open(item) as source, target.open("xb") as destination:
                    copied = 0
                    for chunk in iter(lambda: source.read(1024 * 1024), b""):
                        copied += len(chunk)
                        require(copied <= item.file_size, "ZIP size disagrees with extracted data")
                        destination.write(chunk)
                    require(copied == item.file_size, "Truncated ZIP entry")
    return root


def verify_contents(root):
    sums = root / "SHA256SUMS.txt"
    require(sums.is_file(), "SHA256SUMS.txt missing")
    declared = {}
    for line in sums.read_text(encoding="utf-8-sig").splitlines():
        match = re.fullmatch(r"([0-9a-fA-F]{64}) [ *](.+)", line)
        require(match is not None, "Malformed SHA256SUMS.txt line")
        name = safe_relative(match[2]).as_posix()
        require(name != "SHA256SUMS.txt" and name.casefold() not in {entry.casefold() for entry in declared},
                f"Duplicate/self checksum: {name}")
        declared[name] = match[1].lower()
    actual = {path.relative_to(root).as_posix() for path in root.rglob("*") if path.is_file() and path != sums}
    require(actual == set(declared), f"Checksum file inventory mismatch; unlisted={sorted(actual-set(declared))[:10]}, missing={sorted(set(declared)-actual)[:10]}")
    for name, expected in declared.items():
        require(digest(root / Path(*PurePosixPath(name).parts)) == expected, f"SHA256 mismatch: {name}")
    manifest_path = root / "app" / "examples" / "manifest.json"
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    require(isinstance(manifest, list), "Example manifest must be a list")
    ids = [item.get("id") for item in manifest if isinstance(item, dict)]
    require(len(ids) == len(manifest) == len(set(ids)) and set(ids) <= EXAMPLE_IDS and {"reference", "warnings"} <= set(ids),
            "Manifest includes an unexpected/user example or lacks required regression examples")
    allowed_models = {f"app/examples/{identifier}.step" for identifier in ids}
    for name in actual:
        relative = PurePosixPath(name)
        if relative.suffix.casefold() in CAD_SUFFIXES:
            require(name in allowed_models, f"Non-built-in/user CAD file rejected: {name}")
    require(allowed_models <= actual, "Built-in STEP sample missing")
    for name in ("portable_start.py", "runtime/python/python.exe", "runtime/node/node.exe", "app/server.py", "app/web/index.html"):
        require(name in actual, f"Required portable file missing: {name}")
    return {"filesVerified": len(declared), "checksumManifest": str(sums), "examples": ids, "leakageCheck": "passed"}


def isolated_environment(work):
    env = os.environ.copy()
    windows = Path(os.environ.get("SystemRoot", r"C:\Windows")).resolve()
    env["PATH"] = str(windows / "System32")
    env["PYTHONHOME"] = str(work / "intentionally-missing-python-home")
    env["PYTHONPATH"] = str(work / "intentionally-missing-python-path")
    env["CNC_REVIEW_PORT"] = str(PORT)
    for key in ("NODE_OPTIONS", "NODE_PATH", "PYTHONSTARTUP", "PYTHONUSERBASE"):
        env.pop(key, None)
    return env


def check_python(root, work, env):
    code = r'''
import importlib, json, pathlib, sys
names = ['fastapi', 'uvicorn', 'multipart', 'pydantic', 'pydantic_core', 'starlette', 'anyio', 'server', 'launcher']
for name in names:
    importlib.import_module(name)
origins = {name: str(pathlib.Path(module.__file__).resolve()) for name, module in list(sys.modules.items()) if getattr(module, '__file__', None)}
print(json.dumps({'executable': sys.executable, 'prefix': sys.prefix, 'basePrefix': sys.base_prefix, 'isolated': sys.flags.isolated, 'ignoreEnvironment': sys.flags.ignore_environment, 'noUserSite': sys.flags.no_user_site, 'sysPath': sys.path, 'moduleOrigins': origins}, ensure_ascii=True))
'''
    python = root / "runtime" / "python" / "python.exe"
    completed = subprocess.run([str(python), "-B", "-u", "-c", code], cwd=root, env=env,
                               capture_output=True, timeout=45, creationflags=CREATE_NO_WINDOW)
    (work / "logs" / "python-import.stdout.log").write_bytes(completed.stdout)
    (work / "logs" / "python-import.stderr.log").write_bytes(completed.stderr)
    require(completed.returncode == 0, "Bundled Python import failed; see python-import stderr log")
    result = json.loads(completed.stdout.decode("utf-8").strip())
    require(result.get("isolated") == 1 and result.get("ignoreEnvironment") == 1, "Bundled Python is not isolated by its own configuration")
    require(Path(result["executable"]).resolve() == python.resolve(), "Wrong Python executable")
    require(result["sysPath"] and all(inside(path or root, root) for path in result["sysPath"]), "Python sys.path escaped package")
    require(all(inside(path, root) for path in result["moduleOrigins"].values()), "An imported module came from outside the package")
    require(inside(result["prefix"], root) and inside(result["basePrefix"], root), "Python prefix escaped package")
    (work / "results" / "python-isolation.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    return {"executable": result["executable"], "isolated": result["isolated"], "ignoreEnvironment": result["ignoreEnvironment"],
            "sysPath": result["sysPath"], "importedModuleCount": len(result["moduleOrigins"]), "allModuleFilesInsidePackage": True}


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, request, response, code, message, headers, new_url):
        return None


def request(path, payload=None, timeout=150):
    require(path.startswith("/") and not path.startswith("//"), "Only local fixed HTTP paths are allowed")
    data = None if payload is None else json.dumps(payload).encode("utf-8")
    headers = {"Accept": "application/json"} if data is None else {"Content-Type": "application/json"}
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    started = time.monotonic()
    with opener.open(urllib.request.Request(BASE_URL + path, data=data, headers=headers), timeout=timeout) as response:
        body = response.read(20 * 1024 * 1024 + 1)
        require(len(body) <= 20 * 1024 * 1024, "HTTP response exceeds verification budget")
        require(response.status == 200, f"HTTP {response.status}: {path}")
    return body, round(time.monotonic() - started, 3)


class OwnedTree:
    def __init__(self, process, root, psutil):
        self.process, self.root, self.psutil = process, root, psutil
        self.records, self.errors = {}, []
        self.lock, self.stop = threading.Lock(), threading.Event()
        self.capture()
        self.monitor = threading.Thread(target=self._watch, daemon=True)
        self.monitor.start()

    def capture(self):
        psutil = self.psutil
        try:
            owner = psutil.Process(self.process.pid)
            processes = [owner, *owner.children(recursive=True)]
        except psutil.NoSuchProcess:
            return
        for process in processes:
            try:
                record = {"pid": process.pid, "parentPid": process.ppid(), "created": process.create_time(),
                          "exe": process.exe(), "cmdline": process.cmdline()}
                console_host = (Path(os.environ.get("SystemRoot", r"C:\Windows")) / "System32" / "conhost.exe").resolve()
                record["systemConsoleHost"] = Path(record["exe"]).resolve() == console_host
                require(inside(record["exe"], self.root) or record["systemConsoleHost"], f"Child executable escaped package: {record}")
                with self.lock:
                    previous = self.records.get(process.pid)
                    require(previous is None or previous["created"] == record["created"], "Owned PID was reused during verification")
                    self.records[process.pid] = record
            except psutil.NoSuchProcess:
                continue

    def _watch(self):
        while not self.stop.wait(0.025):
            try:
                self.capture()
            except Exception as error:
                with self.lock:
                    self.errors.append(str(error))
                return

    def check(self):
        self.capture()
        with self.lock:
            require(not self.errors, f"Process inspection failed: {self.errors}")

    def snapshot(self):
        with self.lock:
            return [dict(value) for value in self.records.values()]

    def alive(self):
        living = []
        for record in self.snapshot():
            try:
                process = self.psutil.Process(record["pid"])
                if process.create_time() == record["created"] and process.is_running():
                    living.append(record)
            except self.psutil.NoSuchProcess:
                pass
        return living

    def finish(self):
        self.stop.set()
        self.monitor.join(timeout=2)

    def cleanup(self):
        # Popen retains the exact process handle; fallback descendants are
        # killed only if both the captured PID identity and executable match.
        if self.process.poll() is None:
            self.process.kill()
        for record in reversed(self.alive()):
            try:
                process = self.psutil.Process(record["pid"])
                if process.create_time() == record["created"] and Path(process.exe()).resolve() == Path(record["exe"]).resolve():
                    process.kill()
            except self.psutil.NoSuchProcess:
                pass
        try:
            self.process.wait(timeout=5)
        except subprocess.TimeoutExpired:
            pass
        self.finish()


def start_runner(root, work, env, label, psutil):
    assert_port_free()
    command = [str(root / "runtime" / "python" / "python.exe"), "-B", "-u", str(root / "portable_start.py"), "--no-browser"]
    with (work / "logs" / f"runner-{label}.log").open("xb", buffering=0) as log:
        process = subprocess.Popen(command, cwd=root, env=env, stdin=subprocess.DEVNULL, stdout=log,
                                   stderr=subprocess.STDOUT, close_fds=True, creationflags=CREATE_NO_WINDOW)
    try:
        return OwnedTree(process, root, psutil)
    except Exception:
        process.kill()
        process.wait(timeout=5)
        raise


def wait_health(tree, timeout=45):
    started, deadline = time.monotonic(), time.monotonic() + timeout
    last = "no response"
    while time.monotonic() < deadline:
        tree.check()
        require(tree.process.poll() is None, f"Runner exited early with code {tree.process.returncode}")
        try:
            body, _ = request("/api/health", timeout=0.5)
            health = json.loads(body)
            require(isinstance(health, dict) and health.get("engine") == "OpenCascade WASM" and health.get("mode") == "local", "Unexpected health identity")
            if health.get("ok") is True and health.get("ready") is True:
                # The listener must be one of this runner's descendants.
                tree.check()
                owned_pids = {record["pid"] for record in tree.alive()}
                listeners = [entry.pid for entry in tree.psutil.net_connections(kind="tcp")
                             if entry.status == tree.psutil.CONN_LISTEN and entry.laddr.port == PORT]
                require(listeners and all(pid in owned_pids for pid in listeners), f"Port {PORT} listener is not owned by this runner: {listeners}")
                return {"seconds": round(time.monotonic() - started, 3), "payload": health, "listenerPids": listeners}
            last = str(health)
        except (urllib.error.URLError, OSError, ValueError) as error:
            last = str(error)
        time.sleep(0.1)
    raise VerificationError(f"Cold health did not become ready: {last}")


def verify_http(root, work, tree):
    assets = []
    names = ["index.html", "styles.css", "app.js", "body-review.js", "review-status.js", "price-estimate.js", "price-panel.js",
             "vendor/three.module.js", "vendor/three.core.js", "vendor/OrbitControls.js"]
    for name in names:
        path = "/" if name == "index.html" else "/" + name
        body, seconds = request(path, timeout=15)
        require(hashlib.sha256(body).hexdigest() == digest(root / "app" / "web" / name), f"Served asset differs from package: {path}")
        assets.append({"path": path, "bytes": len(body), "seconds": seconds})
    examples = json.loads(request("/api/examples", timeout=15)[0])
    require(isinstance(examples, list) and {"reference", "warnings"} <= {item.get("id") for item in examples}, "Built-in HTTP examples unavailable")
    analyses = []
    for identifier, dimensions in (("reference", [12, 40, 60]), ("warnings", [24, 40, 60])):
        body, seconds = request(f"/api/examples/{identifier}/analyze", {"reviewMode": "general", "material": "6061"})
        result = json.loads(body)
        facts = result.get("stats", {})
        require(facts.get("valid") is True and facts.get("solidCount") == 1 and facts.get("volume", 0) > 0,
                f"Real analysis did not produce a valid single solid: {identifier}")
        require(sorted(round(value, 3) for value in facts.get("dimensions", [])) == dimensions, f"Unexpected sample dimensions: {identifier}")
        require(isinstance(result.get("issues"), list) and result.get("settings", {}).get("material") == "6061", f"Invalid analysis contract: {identifier}")
        severities = dict(Counter(item.get("severity", "unknown") for item in result["issues"]))
        if identifier == "warnings":
            require(severities.get("warning", 0) > 0, "Warning sample failed to produce actual warnings")
        (work / "results" / f"analysis-{identifier}.json").write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
        analyses.append({"example": identifier, "seconds": seconds, "stats": facts, "issueCounts": severities})
        tree.check()
    if any(item.get('id') == 'sheet-bend' for item in examples):
        body, seconds = request('/api/examples/sheet-bend/analyze', {'process':'sheet_metal','reviewMode':'general','material':'5052'})
        result = json.loads(body)
        review = result.get('sheetMetalReview', {})
        require(result.get('settings', {}).get('process') == 'sheet_metal', 'Sheet process was not preserved')
        require(review.get('status') == 'identified' and abs(review.get('thickness', 0)-2) < 1e-4 and len(review.get('bends', [])) == 1, 'Bundled sheet recognition failed')
        require(any(issue.get('severity') == 'warning' for issue in result.get('issues', [])), 'Near-bend hole warning is missing')
        (work / 'results' / 'analysis-sheet-bend.json').write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding='utf-8')
        analyses.append({'example':'sheet-bend','process':'sheet_metal','seconds':seconds,'thickness':review['thickness'],'bendCount':len(review['bends']),'recognitionStatus':review['status']})
        tree.check()
    return {"assets": assets, "analyses": analyses}


def verify_forced_exit(tree):
    post = {"done": False}
    worker = None
    for _ in range(3):
        def analyze_background():
            try:
                data, seconds = request("/api/examples/warnings/analyze", {"reviewMode": "general", "material": "6061"}, timeout=150)
                post.update({"returnedBeforeDisconnect": True, "bytes": len(data), "seconds": seconds})
            except Exception as error:
                post["requestError"] = str(error)
            finally:
                post["done"] = True
        thread = threading.Thread(target=analyze_background, daemon=True)
        thread.start()
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline and thread.is_alive():
            tree.check()
            worker = next((item for item in tree.alive() if Path(item["exe"]).name.casefold() == "node.exe"
                           and any("analyze.cjs" in argument for argument in item["cmdline"])), None)
            if worker:
                break
            time.sleep(0.01)
        if worker:
            break
        thread.join(timeout=1)
        require(not thread.is_alive(), "Could not observe Node worker before request timeout")
    require(worker is not None, "Could not observe an active Node analysis worker; forced descendant cleanup is unverified")
    before = tree.alive()
    require(any(item["pid"] == worker["pid"] for item in before), "Analysis worker finished before runner kill; cleanup test inconclusive")
    tree.process.kill()  # Intentionally kill only the runner, not its children.
    tree.process.wait(timeout=10)
    deadline = time.monotonic() + 15
    while tree.alive() and time.monotonic() < deadline:
        time.sleep(0.05)
    remaining = tree.alive()
    thread.join(timeout=5)
    require(not remaining, f"Runner kill left descendants alive: {remaining}")
    require(not thread.is_alive(), "Background HTTP request did not finish after descendant shutdown")
    assert_port_free()
    tree.finish()
    return {"runnerPid": tree.process.pid, "workerPid": worker["pid"], "workerExe": worker["exe"],
            "descendantsBeforeKill": before, "remainingAfterKill": remaining, "portReleased": True, "backgroundPost": post}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--archive", type=Path, required=True, help="Existing built portable ZIP")
    parser.add_argument("--work", type=Path, required=True, help="New directory; must not already exist")
    options = parser.parse_args(argv)
    report = {"status": "failed", "startedAt": utc_now(), "port": PORT, "url": BASE_URL,
              "hostPython": sys.executable, "archive": str(options.archive.resolve()), "work": str(options.work.resolve())}
    work, trees, keep, created = options.work.resolve(), [], None, False
    try:
        require(os.name == "nt", "Portable verification requires Windows")
        require(not os.path.lexists(options.work), "--work already exists; no files were changed or removed")
        require(options.archive.is_file(), "--archive must be an existing ZIP")
        assert_port_free()  # Initial occupancy is always a failure, never reuse.
        import psutil
        report["hostPsutil"] = psutil.__version__
        work.mkdir(parents=True, exist_ok=False)
        created = True
        (work / "logs").mkdir()
        (work / "results").mkdir()
        report["archiveSha256"] = digest(options.archive)
        root = extract_archive(options.archive, work)
        report["packageRoot"] = str(root)
        report["contents"] = verify_contents(root)
        env = isolated_environment(work)
        report["testEnvironment"] = {key: env[key] for key in ("PATH", "PYTHONHOME", "PYTHONPATH", "CNC_REVIEW_PORT")}
        report["pythonIsolation"] = check_python(root, work, env)
        cold = start_runner(root, work, env, "cold", psutil)
        trees.append(cold)
        report["coldHealth"] = wait_health(cold)
        report["http"] = verify_http(root, work, cold)
        report["forcedExit"] = verify_forced_exit(cold)
        report["coldProcesses"] = cold.snapshot()
        restarted = start_runner(root, work, env, "qa", psutil)
        trees.append(restarted)
        report["restartHealth"] = wait_health(restarted)
        restarted.check()
        report["qa"] = {"runnerPid": restarted.process.pid, "processes": restarted.snapshot(), "url": BASE_URL,
                        "packageRoot": str(root), "runnerLog": str(work / "logs" / "runner-qa.log"),
                        "serverLog": str(root / "app" / ".runtime" / "server.log"), "leftRunning": True}
        report["status"] = "passed"
        keep = restarted
    except Exception as error:
        report["error"] = f"{type(error).__name__}: {error}"
    finally:
        for tree in trees:
            try:
                if tree is keep:
                    tree.finish()
                else:
                    tree.cleanup()
            except Exception as error:
                report.setdefault("cleanupErrors", []).append(str(error))
                report["status"] = "failed"
        report["finishedAt"] = utc_now()
        if created:
            report["reportPath"] = str(work / "verification.json")
            try:
                (work / "verification.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
            except OSError as error:
                report["status"] = "failed"
                report["reportWriteError"] = str(error)
        print(json.dumps(report, ensure_ascii=False, indent=2))
    return 0 if report["status"] == "passed" else 1


if __name__ == "__main__":
    raise SystemExit(main())
