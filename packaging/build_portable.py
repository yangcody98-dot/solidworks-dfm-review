"""Build a self-contained Windows x64 ZIP from the verified local runtimes.

No dependency installation or user-data collection takes place during build.
Application assets are selected from explicit allowlists; Python distributions
are copied from their installed RECORDs after resolving base requirements.
"""
from __future__ import annotations

import argparse
import hashlib
import importlib.metadata as metadata
import json
import os
from pathlib import Path
import shutil
import struct
import subprocess
import sys
import sysconfig
import zipfile

from packaging.requirements import Requirement
from packaging.utils import canonicalize_name

PROJECT = Path(__file__).resolve().parents[1]
APP_VERSION = "0.7.0"
PACKAGE_NAME = f"CNC-Review-Windows-x64-v{APP_VERSION}"
APP_FILES = ["server.py", "launcher.py", "THIRD-PARTY-NOTICES.md"]
WEB_FILES = ["index.html", "styles.css", "app.js", "body-review.js",
             "review-status.js", "price-estimate.js", "price-panel.js", "sw-bridge.js", "labels.js", "language.js", "english-report.js"]
BACKEND_FILES = ["analyze.cjs", "geometry.cjs", "kernel.cjs", "accessibility.cjs",
                 "prismatic-pockets.cjs", "curved-surface-review.cjs", "review-guide.cjs", "sheet-metal-review.cjs", "cylindrical-hole-groups.cjs", "tool-sweep.cjs", "feasibility.cjs"]
VENDOR_FILES = ["three.module.js", "three.core.js", "OrbitControls.js", "LICENSE-three.txt"]
EXAMPLE_IDS = {"reference", "warnings", "external-cylinder", "rectangular-pocket", "overhang-observation", "sheet-bend"}
STDLIB_EXCLUSIONS = {"__pycache__", "test", "tests", "site-packages", "ensurepip",
                     "idlelib", "tkinter", "turtledemo"}


def copy_file(source: Path, target: Path):
    if not source.is_file():
        raise FileNotFoundError(source)
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)


def python_distributions():
    pending = [Requirement(name) for name in ("fastapi", "uvicorn", "python-multipart")]
    found = {}
    while pending:
        requirement = pending.pop()
        if requirement.marker and not requirement.marker.evaluate({"extra": ""}):
            continue
        name = canonicalize_name(requirement.name)
        distribution = metadata.distribution(name)
        if requirement.specifier and distribution.version not in requirement.specifier:
            raise RuntimeError(f"Installed version does not satisfy {requirement}")
        if name in found:
            continue
        found[name] = distribution
        pending.extend(Requirement(value) for value in (distribution.requires or []))
    return found


def copy_python(destination: Path):
    origin = Path(sys.base_prefix)
    minor = f"{sys.version_info.major}{sys.version_info.minor}"
    for name in ("python.exe", "pythonw.exe", "python3.dll", f"python{minor}.dll",
                 "vcruntime140.dll", "vcruntime140_1.dll", "LICENSE.txt"):
        copy_file(origin / name, destination / name)
    for source in (origin / "DLLs").iterdir():
        if source.suffix.lower() in {".dll", ".pyd"} and not source.name.startswith(("_tkinter", "tcl", "tk")):
            copy_file(source, destination / "DLLs" / source.name)
    for source in (origin / "Lib").rglob("*"):
        relative = source.relative_to(origin / "Lib")
        if source.is_file() and not any(part in STDLIB_EXCLUSIONS for part in relative.parts) and source.suffix not in {".pyc", ".pyo"}:
            copy_file(source, destination / "Lib" / relative)
    # ._pth disables registry, PATH/PYTHONPATH and user-site module discovery.
    # No 'import site': dependencies here do not need executable .pth hooks.
    (destination / f"python{minor}._pth").write_text(
        ".\nLib\nDLLs\nLib/site-packages\n../../app\n../..\n", encoding="utf-8")
    distributions = python_distributions()
    roots = {Path(sysconfig.get_path(key)).resolve() for key in ("purelib", "platlib")}
    inventory = []
    for name, distribution in sorted(distributions.items()):
        files = distribution.files
        if not files:
            raise RuntimeError(f"Missing installed RECORD: {name}")
        for entry in files:
            source = Path(distribution.locate_file(entry)).resolve()
            relative = next((source.relative_to(root) for root in roots if source.is_relative_to(root)), None)
            if relative is None or {"__pycache__", "test", "tests"}.intersection(relative.parts) or source.suffix in {".pyc", ".pyo"}:
                continue
            if source.name in {"direct_url.json", "REQUESTED", "INSTALLER"}:
                continue
            copy_file(source, destination / "Lib" / "site-packages" / relative)
        inventory.append({"name": name, "version": distribution.version,
                          "license": distribution.metadata.get("License-Expression") or distribution.metadata.get("License") or "see package license files"})
    return inventory


def build(output: Path):
    if os.name != "nt" or struct.calcsize("P") != 8:
        raise RuntimeError("Build using the verified Windows x64 Python runtime")
    output.mkdir(parents=True, exist_ok=True)
    target = output / PACKAGE_NAME
    # Never remove an existing directory or artifact as a side effect of build.
    target.mkdir(exist_ok=False)
    app = target / "app"
    for name in APP_FILES:
        copy_file(PROJECT / name, app / name)
    for name in WEB_FILES:
        copy_file(PROJECT / "web" / name, app / "web" / name)
    index_path = app / "web" / "index.html"
    index_path.write_text(index_path.read_text(encoding="utf-8").replace(
        "http://127.0.0.1:8766/", "http://127.0.0.1:8767/"), encoding="utf-8")
    for name in VENDOR_FILES:
        copy_file(PROJECT / "web" / "vendor" / name, app / "web" / "vendor" / name)
    for name in BACKEND_FILES:
        copy_file(PROJECT / "backend" / name, app / "backend" / name)
    kernel_origin = PROJECT / "backend" / "node_modules" / "opencascade.js"
    kernel_target = app / "backend" / "node_modules" / "opencascade.js"
    for name in ("LICENSE", "package.json", "README.md"):
        copy_file(kernel_origin / name, kernel_target / name)
    for name in ("opencascade.wasm.js", "opencascade.wasm.wasm"):
        copy_file(kernel_origin / "dist" / name, kernel_target / "dist" / name)
    manifest = json.loads((PROJECT / "examples" / "manifest.json").read_text(encoding="utf-8"))
    if not isinstance(manifest, list):
        raise RuntimeError("Expected a generated example manifest list")
    if {example["id"] for example in manifest} != EXAMPLE_IDS or len(manifest) != len(EXAMPLE_IDS):
        raise RuntimeError("Example manifest must contain only the six public generated fixtures")
    copy_file(PROJECT / "examples" / "manifest.json", app / "examples" / "manifest.json")
    for example in manifest:
        name = example["id"]
        if not name.replace("-", "").replace("_", "").isalnum():
            raise RuntimeError("Unsafe example id")
        copy_file(PROJECT / "examples" / f"{name}.step", app / "examples" / f"{name}.step")
    inventory = copy_python(target / "runtime" / "python")
    node_origin = Path(shutil.which("node") or "")
    if not node_origin.is_file():
        raise RuntimeError("Verified local Node executable not found")
    copy_file(node_origin, target / "runtime" / "node" / "node.exe")
    node_version = subprocess.check_output([str(node_origin), "--version"], text=True).strip()
    node_platform = subprocess.check_output([str(node_origin), "-p", "process.platform+'-'+process.arch"], text=True).strip()
    if node_platform != "win32-x64":
        raise RuntimeError("Expected the verified win32-x64 Node runtime")
    copy_file(PROJECT / "packaging" / "portable_start.py", target / "portable_start.py")
    copy_file(PROJECT / "packaging" / "USER-GUIDE.txt", target / "USER-GUIDE.txt")
    for source in (PROJECT / "packaging" / "licenses").rglob("*"):
        if source.is_file():
            copy_file(source, target / "licenses" / source.relative_to(PROJECT / "packaging" / "licenses"))
    if not (target / "licenses" / "LICENSE-Node.txt").is_file():
        raise RuntimeError("Node redistribution license missing")
    # ASCII batch source avoids codepage-dependent interpretation of paths/text.
    (target / "启动审图.cmd").write_bytes(
        b'@echo off\r\nchcp 65001 >nul\r\npushd "%~dp0"\r\n'
        b'"%~dp0runtime\\python\\python.exe" -u "%~dp0portable_start.py" %*\r\n'
        b'if errorlevel 1 pause\r\npopd\r\n')
    (target / "requirements-frozen.txt").write_text(
        "\n".join(f"{item['name']}=={item['version']}" for item in inventory) + "\n", encoding="utf-8")
    info = {"applicationVersion": APP_VERSION, "packageFormat": "Windows-x64-portable",
            "python": sys.version.split()[0], "node": node_version,
            "pythonPackages": inventory, "offline": True, "port": 8767,
            "userDataIncluded": False, "builtDate": "2026-10-16"}
    (target / "package-info.json").write_text(json.dumps(info, ensure_ascii=False, indent=2), encoding="utf-8")
    hashes = []
    for source in sorted(target.rglob("*")):
        if source.is_file():
            hashes.append(f"{hashlib.sha256(source.read_bytes()).hexdigest()}  {source.relative_to(target).as_posix()}")
    (target / "SHA256SUMS.txt").write_text("\n".join(hashes) + "\n", encoding="utf-8")
    archive = output / f"{PACKAGE_NAME}.zip"
    with zipfile.ZipFile(archive, "x", compression=zipfile.ZIP_DEFLATED, compresslevel=6) as bundle:
        for source in sorted(target.rglob("*")):
            if source.is_file():
                bundle.write(source, (Path(PACKAGE_NAME) / source.relative_to(target)).as_posix())
    digest = hashlib.sha256(archive.read_bytes()).hexdigest()
    archive.with_suffix(".zip.sha256").write_text(f"{digest}  {archive.name}\n", encoding="ascii")
    print(json.dumps({"directory": str(target), "archive": str(archive),
                      "bytes": archive.stat().st_size, "sha256": digest,
                      "pythonPackages": len(inventory)}, ensure_ascii=False))


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--output", type=Path, default=PROJECT / "releases")
    build(parser.parse_args().output.resolve())
