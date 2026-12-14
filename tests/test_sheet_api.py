"""Real HTTP/geometry integration for explicit CNC and sheet-metal processes.

Only generated built-in fixtures are used; no customer models or mocked
geometry workers are involved.
"""
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
import server


PROJECT = Path(__file__).resolve().parents[1]
CNC_FIELDS = ("minToolDiameter", "minWall", "maxHoleRatio", "maxToolLength", "direction")
CNC_ONLY_RULES = {
    "hole-tool-diameter", "hole-tool-reach", "hole-depth-ratio", "hole-direction",
    "hole-tool-confirmation", "small-internal-radius", "direction-back-faces", "thin-planar-wall",
    "curved-surface-entry-review", "curved-surface-tool-review", "internal-radius-tool-profile",
}


class SheetApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)
        self.addCleanup(self.client.close)

    def assert_sheet_report(self, report, material):
        self.assertEqual(report["settings"]["process"], "sheet_metal")
        self.assertEqual(report["settings"]["material"], material)
        self.assertEqual(report["settings"]["reviewMode"], "general")
        for field in CNC_FIELDS:
            self.assertIsNone(report["settings"][field], field)
        self.assertTrue(report["stats"]["valid"])
        self.assertEqual(report["stats"]["solidCount"], 1)
        self.assertGreater(report["stats"]["volume"], 0)
        self.assertTrue(report["mesh"]["faces"])
        face_ids = {face["id"] for face in report["mesh"]["faces"]}
        self.assertEqual(len(face_ids), report["stats"]["faceCount"])
        for finding in [*report["issues"], *report.get("features", [])]:
            self.assertTrue(set(finding["faceIds"]).issubset(face_ids))
        self.assertFalse(CNC_ONLY_RULES.intersection(finding["rule"] for finding in report["issues"]))
        self.assertEqual(report["directionReview"]["status"], "not_checked")
        self.assertTrue(any(item["status"] == "not_checked" for item in report["coverage"]),
                        "geometric recognition must not imply all forming checks ran")
        self.assertTrue(report["reviewContext"]["pendingConfirmations"])
        self.assertIsInstance(report.get("sheetMetalReview"), dict)
        # Independent oracle: this public fixture is a 2 mm plate, with one
        # 90-degree bend of inside radius 3 mm and a diameter-2 through hole
        # whose edge is 0.5 mm from the actual bend tangent.
        sheet = report["sheetMetalReview"]
        self.assertEqual(sheet["status"], "identified")
        self.assertAlmostEqual(sheet["thickness"], 2, places=5)
        self.assertEqual(len(sheet["bends"]), 1)
        self.assertAlmostEqual(sheet["bends"][0]["innerRadius"], 3, places=5)
        self.assertAlmostEqual(sheet["bends"][0]["angleDegrees"], 90, places=4)
        self.assertEqual(len(sheet["holes"]), 1)
        self.assertAlmostEqual(sheet["holes"][0]["diameter"], 2, places=5)
        self.assertEqual(len(sheet["holes"][0]["bendDistances"]), 1)
        self.assertAlmostEqual(sheet["holes"][0]["bendDistances"][0]["edgeDistance"], 0.5, places=5)
        self.assertTrue(any(item["rule"] == "sheet-hole-near-bend" and item["severity"] == "warning"
                            for item in report["issues"]))

    def test_health_advertises_sheet_metal_without_dropping_existing_capabilities(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        health = response.json()
        self.assertEqual(health["version"], "0.7.0")
        self.assertTrue(health["supportsSheetMetalReview"])
        self.assertTrue(health["supportsBatchBodyReview"])
        self.assertTrue(health["supportsGeneralReview"])

    def test_invalid_process_and_material_pairs_are_validation_errors_not_geometry_reports(self):
        cases = [
            {"process": "auto", "material": "6061"},
            {"process": "sheet_metal", "material": "POM"},
            {"process": "cnc", "material": "5052"},
            {"process": "cnc", "material": "SPCC"},
            {"process": "sheet_metal", "material": "unknown"},
        ]
        for settings in cases:
            with self.subTest(settings=settings):
                response = self.client.post("/api/examples/sheet-bend/analyze", json=settings)
                self.assertEqual(response.status_code, 422, response.text[:800])
                self.assertFalse({"stats", "mesh", "sheetMetalReview"}.intersection(response.json()))

    def test_real_sheet_fixture_switches_process_and_material_without_cnc_rule_leakage(self):
        sample = PROJECT / "examples" / "sheet-bend.step"
        self.assertTrue(sample.is_file(), "Generate the public sheet-bend fixture first.")
        examples = self.client.get("/api/examples").json()
        self.assertIn("sheet-bend", {item["id"] for item in examples})
        # Stale CNC supplier fields may arrive from a process switch. Sheet
        # analysis must normalize them, rather than apply cutter thresholds.
        requested = {
            "process": "sheet_metal", "material": "5052", "reviewMode": "supplier",
            "minToolDiameter": 30, "minWall": 10, "maxHoleRatio": 1,
            "maxToolLength": 1, "direction": "-X",
        }
        first = self.client.post("/api/examples/sheet-bend/analyze", json=requested)
        self.assertEqual(first.status_code, 200, first.text[:1000])
        aluminium = first.json()
        self.assert_sheet_report(aluminium, "5052")

        cnc = self.client.post("/api/examples/sheet-bend/analyze", json={"process": "cnc", "material": "6061"})
        self.assertEqual(cnc.status_code, 200, cnc.text[:1000])
        milled = cnc.json()
        self.assertEqual(milled["settings"]["process"], "cnc")
        self.assertEqual(milled["settings"]["material"], "6061")
        self.assertEqual(milled["settings"]["minWall"], 1)
        self.assertEqual(milled["settings"]["maxHoleRatio"], 4)
        self.assertIsNone(milled.get("sheetMetalReview"))

        uploaded = self.client.post(
            "/api/analyze", files={"file": ("sheet-upload.step", sample.read_bytes(), "application/step")},
            data={"settings": json.dumps({"process": "sheet_metal", "material": "SPCC", "reviewMode": "supplier"})},
        )
        self.assertEqual(uploaded.status_code, 200, uploaded.text[:1000])
        steel = uploaded.json()
        self.assert_sheet_report(steel, "SPCC")
        self.assertEqual(steel["fileName"], "sheet-upload.step")
        self.assertEqual(steel["requestedSettings"]["process"], "sheet_metal")
        # Changing the manufacturing assumptions must not change the imported
        # solid or mesh. These comparisons use one synthetic file's facts.
        for report in (milled, steel):
            self.assertEqual(report["stats"]["dimensions"], aluminium["stats"]["dimensions"])
            self.assertAlmostEqual(report["stats"]["volume"], aluminium["stats"]["volume"], places=5)
            self.assertEqual(report["mesh"], aluminium["mesh"])


if __name__ == "__main__":
    unittest.main()
