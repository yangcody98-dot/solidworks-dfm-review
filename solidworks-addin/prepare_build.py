"""Prepare exact WebView2 dependencies and third-party source bundles for x64 builds.
Run only on a build workstation. The installed add-in does not download files.
"""
from pathlib import Path
import hashlib
import io
import json
import urllib.request
import zipfile

ROOT = Path(__file__).resolve().parent
LICENSES = ROOT.parent / "packaging" / "licenses"
WEBVIEW = ROOT / "vendor" / "WebView2"
NUGET = "https://api.nuget.org/v3-flatcontainer/microsoft.web.webview2/1.0.2903.40/microsoft.web.webview2.1.0.2903.40.nupkg"
PACKAGE_HASH = "ef128016dd1e51c59178c827ed5b8aa3322c57afa8675d930f8109505542ad74"


def fetch(url, expected, file):
    if file.is_file():
        data = file.read_bytes()
    else:
        if not url.startswith("https://"):
            raise RuntimeError("Build input must use HTTPS")
        with urllib.request.urlopen(url, timeout=180) as response:
            data = response.read()
    if hashlib.sha256(data).hexdigest() != expected:
        raise ValueError(f"SHA-256 mismatch for {file.name}")
    if not file.exists():
        file.parent.mkdir(parents=True, exist_ok=True)
        file.write_bytes(data)
    return data


def prepare():
    manifest = json.loads((LICENSES / "download-manifest.json").read_text(encoding="utf-8"))
    for item in manifest["files"] + manifest["derivedArtifacts"]:
        target = (LICENSES / item["file"]).resolve()
        if not target.is_relative_to(LICENSES.resolve()):
            raise ValueError("Unsafe license path")
        fetch(item.get("url", ""), item["sha256"], target)
    data = fetch(NUGET, PACKAGE_HASH, WEBVIEW / NUGET.rsplit("/", 1)[-1])
    with zipfile.ZipFile(io.BytesIO(data)) as bundle:
        for name in ("lib/net462/Microsoft.Web.WebView2.Core.dll",
                     "lib/net462/Microsoft.Web.WebView2.WinForms.dll",
                     "runtimes/win-x64/native/WebView2Loader.dll", "LICENSE.txt", "NOTICE.txt"):
            target = WEBVIEW / Path(name).name
            content = bundle.read(name)
            if target.exists() and target.read_bytes() != content:
                raise ValueError(f"Conflicting SDK file {name}")
            if not target.exists():
                target.write_bytes(content)
    print("WebView2 SDK and third-party source archives verified.")


if __name__ == "__main__":
    prepare()
