"""Read-only CodeBase regression tests: never register COM or contact SW.

The probe calls only two pure Registration helpers. Official Framework64
RegAsm is invoked exclusively with /regfile, against a synthetic test assembly
with its own unrelated GUID. No installer entry point or registry method runs.
"""
from __future__ import annotations

from pathlib import Path
import re
import subprocess
import tempfile
import unittest
import uuid


ROOT = Path(__file__).resolve().parents[1]
FRAMEWORK = Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319")
CSC = FRAMEWORK / "csc.exe"
REGASM = FRAMEWORK / "RegAsm.exe"
REFS = ("System.dll", "System.Core.dll", "System.Drawing.dll", "System.Windows.Forms.dll",
        "System.IO.Compression.dll", "System.IO.Compression.FileSystem.dll")
PROBE = r'''
using System;
using System.Text;
using ZhiqianReview.Installer;
internal static class CodeBaseProbe
{
    private static int Main(string[] args)
    {
        Console.OutputEncoding = new UTF8Encoding(false);
        if (args.Length == 2 && args[0] == "emit")
            Console.WriteLine(Registration.CodeBaseForPath(args[1]));
        else if (args.Length == 3 && args[0] == "match")
            Console.WriteLine(Registration.MatchesCodeBase(args[1], args[2]));
        else if (args.Length == 2 && args[0] == "match-null")
            Console.WriteLine(Registration.MatchesCodeBase(null, args[1]));
        else return 64;
        return 0;
    }
}
'''


def run_readonly(command: list[str]) -> subprocess.CompletedProcess:
    try:
        return subprocess.run(command, capture_output=True, timeout=30,
                              creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
    except OSError as error:
        if getattr(error, "winerror", None) == 4551:
            raise unittest.SkipTest("Application-control policy blocked the test helper (4551); no bypass attempted") from error
        raise


@unittest.skipUnless(CSC.exists() and REGASM.exists(), "Windows Framework64 compiler and RegAsm required")
class InstallerCodeBaseTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.temporary = tempfile.TemporaryDirectory(prefix="zhiqian-codebase-test-")
        cls.folder = Path(cls.temporary.name).resolve()
        # Confirm the exclusively owned cleanup target before recursive cleanup.
        if cls.folder.parent != Path(tempfile.gettempdir()).resolve() or not cls.folder.name.startswith("zhiqian-codebase-test-"):
            raise RuntimeError("Unexpected private test directory")
        cls.addClassCleanup(cls.temporary.cleanup)
        probe_source = cls.folder / "CodeBaseProbe.cs"
        probe_source.write_text(PROBE, encoding="utf-8")
        cls.probe = cls.folder / "CodeBaseProbe.exe"
        command = [str(CSC), "/nologo", "/target:exe", "/platform:x64", "/langversion:5", "/codepage:65001",
                   "/main:CodeBaseProbe", "/out:" + str(cls.probe),
                   "/win32manifest:" + str(ROOT / "installer" / "VerifyPayload.exe.manifest")]
        command += ["/reference:" + reference for reference in REFS]
        command += [str(probe_source), str(ROOT / "installer" / "Installer.cs")]
        compiled = run_readonly(command)
        if compiled.returncode:
            raise AssertionError((compiled.stdout + compiled.stderr).decode("utf-8", "replace"))
        cls.dll = cls.folder / "Program Files" / "ZhiqianReview" / "0.8.0" / "Review.dll"

    def probe_value(self, *arguments: str) -> str:
        result = run_readonly([str(self.probe), *arguments])
        self.assertEqual(result.returncode, 0, (result.stdout + result.stderr).decode("utf-8", "replace"))
        return result.stdout.decode("utf-8-sig").strip()

    def match(self, codebase: str, dll: Path | None = None) -> bool:
        return self.probe_value("match", codebase, str(self.dll if dll is None else dll)) == "True"

    def assert_matches_regasm(self, directory: str, filename: str):
        folder = self.folder / directory
        folder.mkdir()
        source = folder / "Synthetic.cs"
        source.write_text(
            'using System.Runtime.InteropServices;\n[assembly:ComVisible(true)]\n'
            '[Guid("' + str(uuid.uuid4()) + '")][ClassInterface(ClassInterfaceType.AutoDual)]\n'
            'public class SyntheticCodeBaseFixture { public int Value() { return 1; } }\n', encoding="utf-8")
        dll = folder / filename
        compiled = run_readonly([str(CSC), "/nologo", "/target:library", "/platform:x64", "/codepage:65001",
                                 "/out:" + str(dll), str(source)])
        self.assertEqual(compiled.returncode, 0, (compiled.stdout + compiled.stderr).decode("utf-8", "replace"))
        regfile = folder / "not-imported.reg"
        # /regfile generates text only. Never remove this argument or import it.
        generated = run_readonly([str(REGASM), str(dll), "/nologo", "/codebase", "/regfile:" + str(regfile)])
        self.assertEqual(generated.returncode, 0, (generated.stdout + generated.stderr).decode("utf-8", "replace"))
        raw = regfile.read_bytes()
        if raw.startswith((b"\xff\xfe", b"\xfe\xff")):
            text = raw.decode("utf-16")
        else:
            try:
                text = raw.decode("utf-8-sig")
            except UnicodeDecodeError:
                text = raw.decode("mbcs")
        values = [match.group(1) for line in text.splitlines()
                  if (match := re.fullmatch(r'"CodeBase"="(.*)"', line))]
        self.assertTrue(values, "RegAsm must emit CodeBase entries")
        actual = self.probe_value("emit", str(dll))
        self.assertEqual(set(values), {actual}, "raw helper must exactly match every RegAsm CodeBase entry")
        self.assertIn(" ", actual)
        self.assertNotIn("%20", actual)
        self.assertTrue(self.match(actual, dll))
        self.assertTrue(self.match(dll.as_uri(), dll), "legacy encoded registration must remain removable")
        return actual

    def test_space_path_exactly_matches_official_regasm_regfile(self):
        self.assert_matches_regasm("Program Files sample", "Review.dll")

    def test_unicode_and_space_path_exactly_matches_official_regasm_regfile(self):
        actual = self.assert_matches_regasm("中文 空格目录", "审图插件.dll")
        self.assertIn("中文 空格目录/审图插件.dll", actual)

    def test_raw_and_legacy_encoded_same_install_both_match(self):
        raw = self.probe_value("emit", str(self.dll))
        self.assertTrue(self.match(raw))
        self.assertTrue(self.match(self.dll.as_uri()))
        self.assertNotEqual(raw, self.dll.as_uri())

    def test_production_program_files_path_keeps_literal_spaces(self):
        dll = Path(r"C:\Program Files\ZhiqianReview\SolidWorksAddin\0.8.0\Zhiqian.SolidWorks.Review.dll")
        raw = "file:///C:/Program Files/ZhiqianReview/SolidWorksAddin/0.8.0/Zhiqian.SolidWorks.Review.dll"
        self.assertEqual(self.probe_value("emit", str(dll)), raw)
        self.assertTrue(self.match(raw, dll))
        self.assertTrue(self.match(dll.as_uri(), dll))

    def test_windows_path_case_differences_match(self):
        self.assertTrue(self.match(self.probe_value("emit", str(self.dll)).upper()))
        self.assertTrue(self.match(self.dll.as_uri().upper()))

    def test_other_directory_is_not_owned(self):
        other = self.folder / "Other Product" / "0.8.0" / "Review.dll"
        self.assertFalse(self.match(self.probe_value("emit", str(other))))
        self.assertFalse(self.match(other.as_uri()))

    def test_other_version_is_not_owned(self):
        other = self.dll.parent.parent / "0.9.0" / self.dll.name
        self.assertFalse(self.match(self.probe_value("emit", str(other))))
        self.assertFalse(self.match(other.as_uri()))

    def test_other_filename_is_not_owned(self):
        other = self.dll.with_name("Different.dll")
        self.assertFalse(self.match(self.probe_value("emit", str(other))))
        self.assertFalse(self.match(other.as_uri()))

    def test_empty_null_and_remote_values_are_not_owned(self):
        self.assertFalse(self.match(""))
        self.assertEqual(self.probe_value("match-null", str(self.dll)), "False")
        self.assertFalse(self.match("https://example.invalid/Review.dll"))
        self.assertFalse(self.match("file://remote-host/C$/Program Files/Review.dll"))

    def test_double_encoded_percent_path_is_not_accepted(self):
        literal_percent = Path(str(self.dll).replace("Program Files", "Program%20Files"))
        # The single %20 representation is deliberately the accepted legacy
        # URI for a space. Its %2520 encoding must not be decoded a second time.
        self.assertFalse(self.match(literal_percent.as_uri()))


if __name__ == "__main__":
    unittest.main()
