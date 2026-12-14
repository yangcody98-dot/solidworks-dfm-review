"""Wrap the verified, unchanged setup in a recipient-friendly distribution ZIP.

No installation, registry writes, SW automation, or runtime downloads occur.
"""
from __future__ import annotations

import hashlib
import json
from pathlib import Path
import shutil
import zipfile


PROJECT = Path(__file__).resolve().parents[1]
RELEASE = PROJECT / "releases" / "sw-v012-lang"
SETUP_NAME = "Zhiqian-SolidWorks-Review-0.12.0-Setup.exe"
SETUP_SHA256 = "fbdba22e4ad74b6d85cd86fde36cd08fde2264920bcc426f3b557f95989b2d13"
ADDIN_SHA256 = "ebc81625f27abbc7788ceca6ea4177b07ed54afc0fc1b94b5b67ff6d5a9dd8ea"
FOLDER = "Zhiqian-SolidWorks-Review-0.12.0"
PACKAGE_NAME = "制前-SW审图插件-v0.12.0-安装包.zip"

USER_GUIDE = (Path(__file__).parent / "USER-GUIDE.md").read_text(encoding="utf-8-sig")


def digest(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def main() -> None:
    setup = (RELEASE / SETUP_NAME).read_bytes()
    if digest(setup) != SETUP_SHA256:
        raise RuntimeError("Setup differs from the verified release; refusing to package")
    with zipfile.ZipFile(RELEASE / "payload.zip") as payload:
        hashes = dict(line.split("  ", 1)[::-1] for line in
                      payload.read("SHA256SUMS.txt").decode("utf-8").splitlines())
        if set(payload.namelist()) != set(hashes) | {"SHA256SUMS.txt"}:
            raise RuntimeError("Payload file allowlist mismatch")
        for name, expected in hashes.items():
            if digest(payload.read(name)) != expected:
                raise RuntimeError("Payload hash mismatch: " + name)
        if hashes["Zhiqian.SolidWorks.Review.dll"] != ADDIN_SHA256:
            raise RuntimeError("Add-in differs from the verified payload")
        manifest = json.loads(payload.read("payload-manifest.json"))
        if manifest.get("userDataIncluded") is not False or manifest.get("installerRevision") != 3 or manifest.get("version") != "0.12.0":
            raise RuntimeError("Unexpected release manifest")

    files = {
        SETUP_NAME: setup,
        "00-Install-English.txt": (Path(__file__).parent / "INSTALL-EN.txt").read_text(encoding="utf-8").replace("\n","\r\n").encode("utf-8-sig"),
        "01-User-Guide.md": USER_GUIDE.replace("\n", "\r\n").encode("utf-8-sig"),
        "02-WebView2-Runtime.url": (
            "[InternetShortcut]\r\nURL=https://developer.microsoft.com/microsoft-edge/webview2/\r\n"
        ).encode("ascii"),
        "03-NET48-Runtime.url": (
            "[InternetShortcut]\r\nURL=https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48\r\n"
        ).encode("ascii"),
    }
    files["SHA256SUMS.txt"] = "".join(
        digest(data) + "  " + name + "\n" for name, data in sorted(files.items())
    ).encode("utf-8")
    output = PROJECT / "releases" / "distribution-v012"
    output.mkdir(exist_ok=False)
    archive_path = output / PACKAGE_NAME
    with zipfile.ZipFile(archive_path, "x", compression=zipfile.ZIP_STORED) as archive:
        for name, data in sorted(files.items()):
            archive.writestr(FOLDER + "/" + name, data)
    with zipfile.ZipFile(archive_path) as archive:
        if archive.testzip() is not None or set(archive.namelist()) != {FOLDER + "/" + n for n in files}:
            raise RuntimeError("Distribution ZIP verification failed")
        for name, data in files.items():
            if archive.read(FOLDER + "/" + name) != data:
                raise RuntimeError("Distribution bytes changed: " + name)

    archive_digest = digest(archive_path.read_bytes())
    sidecar = archive_path.with_suffix(".zip.sha256")
    sidecar.write_text(archive_digest + "  " + PACKAGE_NAME + "\n", encoding="utf-8")
    downloads = Path.home() / "Downloads"
    if not downloads.is_dir():
        raise RuntimeError("Downloads folder not found; verified release retained at " + str(output))
    target = downloads / PACKAGE_NAME
    target_hash = downloads / sidecar.name
    if target.exists() or target_hash.exists():
        raise FileExistsError("Distribution name already exists; refusing to overwrite")
    shutil.copy2(archive_path, target)
    shutil.copy2(sidecar, target_hash)
    if digest(target.read_bytes()) != archive_digest:
        raise RuntimeError("Downloads copy verification failed")
    report = {
        "package": str(target), "bytes": target.stat().st_size,
        "sha256": archive_digest, "setupSha256": SETUP_SHA256,
        "addinSha256": ADDIN_SHA256,
        "payloadFilesVerified": len(hashes), "distributionFiles": sorted(files),
        "packageContainsUserCad": False, "installationRun": False,
        "targetHost": "SOLIDWORKS 2025 SP2 x64",
        "nativeHostValidation": "not_run", "uiValidation":"Chromium with WebView2 messages and OCCT results",
        "prerequisitesBundled": False,
        "prerequisiteLinks": [
            "https://developer.microsoft.com/microsoft-edge/webview2/",
            "https://dotnet.microsoft.com/en-us/download/dotnet-framework/net48",
        ],
    }
    (output / "distribution-verification.json").write_text(
        json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    print(json.dumps(report, ensure_ascii=False))


if __name__ == "__main__":
    main()
