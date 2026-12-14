"""Compile tiny asInvoker verification helpers; never install or register COM.

All generated ZIP/EXE files stay in a private temporary test directory. Every
helper invocation supplies --verify-only, which returns before WinForms and
before installer/environment/registry operations. No real plugin is loaded.
"""
from __future__ import annotations

import hashlib
from pathlib import Path
import subprocess
import tempfile
import unittest
import xml.etree.ElementTree as ET
import zipfile


ROOT = Path(__file__).resolve().parents[1]
CSC = Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")
REFS = ("System.dll", "System.Core.dll", "System.Drawing.dll", "System.Windows.Forms.dll",
        "System.IO.Compression.dll", "System.IO.Compression.FileSystem.dll")
MAIN = "Zhiqian.SolidWorks.Review.dll"
BASE = {MAIN: b"Synthetic payload verification bytes; not a loadable assembly.",
        "sw_service.py": b"# Synthetic verifier fixture. Never executed.\n"}


@unittest.skipUnless(CSC.exists(), "Windows .NET Framework x64 compiler required")
class InstallerPayloadTests(unittest.TestCase):
    def verify(self, entries=None, hashes=None, extra=None, symlink=False):
        entries = dict(BASE if entries is None else entries)
        if hashes is None:
            hashes = "".join(hashlib.sha256(value).hexdigest() + "  " + key + "\n"
                             for key, value in entries.items())
        with tempfile.TemporaryDirectory(prefix="zhiqian-installer-payload-test-") as directory:
            folder = Path(directory).resolve()
            payload = folder / "payload.zip"
            with zipfile.ZipFile(payload, "w", zipfile.ZIP_DEFLATED) as archive:
                for name, value in entries.items():
                    archive.writestr(name, value)
                archive.writestr("SHA256SUMS.txt", hashes)
                for name, value in (extra or {}).items():
                    archive.writestr(name, value)
                if symlink:
                    link = zipfile.ZipInfo("runtime/link")
                    link.create_system = 3
                    link.external_attr = (0o120777 << 16)
                    archive.writestr(link, "../elsewhere")
            helper = folder / "VerifyPayload.exe"
            command = [str(CSC), "/nologo", "/target:exe", "/platform:x64", "/langversion:5",
                       "/codepage:65001", "/out:" + str(helper)]
            command += ["/reference:" + reference for reference in REFS]
            command += ["/win32manifest:" + str(ROOT / "installer" / "VerifyPayload.exe.manifest"),
                        "/resource:" + str(payload) + ",payload.zip", str(ROOT / "installer" / "Installer.cs")]
            compiled = subprocess.run(command, capture_output=True, check=False)
            self.assertEqual(compiled.returncode, 0, compiled.stdout.decode("utf-8", "replace") + compiled.stderr.decode("utf-8", "replace"))
            # Explicit read-only branch, asInvoker manifest: no elevation or GUI.
            try:
                result = subprocess.run([str(helper), "--verify-only"], capture_output=True,
                                        creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0), timeout=30)
            except OSError as error:
                if getattr(error, "winerror", None) == 4551:
                    self.skipTest("Windows application-control policy blocked this new helper (4551); no policy bypass attempted")
                raise
            self.assertFalse((folder / "elsewhere").exists(), "no ZIP entry was extracted")
            self.assertEqual(sorted(p.name for p in folder.iterdir()), ["VerifyPayload.exe", "payload.zip"])
            return result.returncode

    def test_valid_embedded_package_verifies_without_extraction(self):
        self.assertEqual(self.verify(), 0)

    def test_hash_mismatch_rejected(self):
        hashes = "0" * 64 + "  " + MAIN + "\n" + hashlib.sha256(BASE["sw_service.py"]).hexdigest() + "  sw_service.py\n"
        self.assertEqual(self.verify(hashes=hashes), 1)

    def test_traversal_and_ads_and_reserved_names_rejected(self):
        for name in ("../elsewhere", "runtime/../../elsewhere", "C:/elsewhere", "runtime/file:stream", "runtime/NUL.txt"):
            with self.subTest(name=name):
                self.assertEqual(self.verify(extra={name: b"must not extract"}), 1)

    def test_extra_file_not_in_hash_whitelist_rejected(self):
        self.assertEqual(self.verify(extra={"app/web/extra.js": b"unlisted"}), 1)

    def test_manifest_missing_required_file_rejected(self):
        entries = {"sw_service.py": BASE["sw_service.py"]}
        self.assertEqual(self.verify(entries=entries), 1)

    def test_duplicate_hash_manifest_and_missing_zip_entry_rejected(self):
        valid = "".join(hashlib.sha256(value).hexdigest() + "  " + name + "\n" for name, value in BASE.items())
        self.assertEqual(self.verify(hashes=valid + valid.splitlines()[0] + "\n"), 1)
        self.assertEqual(self.verify(hashes=valid + "0" * 64 + "  app/missing.py\n"), 1)

    def test_symlink_entry_rejected(self):
        self.assertEqual(self.verify(symlink=True), 1)

    def test_checksum_file_cannot_hash_itself(self):
        self.assertEqual(self.verify(hashes="0" * 64 + "  SHA256SUMS.txt\n"), 1)

    def test_official_pia_filenames_are_explicitly_allowed(self):
        entries = dict(BASE)
        for suffix in ("sldworks", "swconst", "swpublished"):
            entries["SolidWorks.Interop." + suffix + ".dll"] = b"Synthetic PIA placeholder; never loaded."
        self.assertEqual(self.verify(entries=entries), 0)

    def test_windows_manifests_are_well_formed_and_privileges_match(self):
        namespace = {"v3": "urn:schemas-microsoft-com:asm.v3"}
        for filename, level in (("Installer.exe.manifest", "requireAdministrator"),
                                ("VerifyPayload.exe.manifest", "asInvoker")):
            tree = ET.parse(ROOT / "installer" / filename)
            element = tree.find(".//v3:requestedExecutionLevel", namespace)
            self.assertIsNotNone(element)
            self.assertEqual(element.attrib["level"], level)


if __name__ == "__main__":
    unittest.main(verbosity=2)
