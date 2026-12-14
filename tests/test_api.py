"""HTTP contract and upload boundary checks for the actual local app."""
import io
import json
from pathlib import Path
import sys
import unittest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from fastapi.testclient import TestClient
import server


class ApiTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(server.app)

    def test_health_advertises_sequential_body_review(self):
        response = self.client.get("/api/health")
        self.assertEqual(response.status_code, 200)
        health = response.json()
        self.assertEqual(health["engine"], "OpenCascade WASM")
        self.assertEqual(health["mode"], "local")
        self.assertEqual(health["version"], "0.7.0")
        self.assertTrue(health["supportsCurvedSurfaceReview"])
        self.assertTrue(health["supportsBodySelection"])
        self.assertTrue(health["supportsBatchBodyReview"])
        self.assertTrue(health["supportsDirectionObservation"])
        self.assertTrue(health["supportsPrismaticPocketReview"])
        self.assertTrue(health["supportsManufacturingChecklist"])

    def test_reject_non_step_and_disguised_files(self):
        wrong_extension = self.client.post("/api/analyze", files={"file": ("part.stl", b"solid sample")})
        self.assertEqual(wrong_extension.status_code, 415)
        disguised = self.client.post("/api/analyze", files={"file": ("part.step", b"not a step model")})
        self.assertEqual(disguised.status_code, 422)

    def test_reject_invalid_rule_parameters(self):
        response = self.client.post("/api/analyze", files={"file": ("part.step", b"ISO-10303-21;")}, data={"settings": '{"minWall":-1}'})
        self.assertEqual(response.status_code, 422)
        response = self.client.post("/api/analyze", files={"file": ("part.step", b"ISO-10303-21;")}, data={"settings": '{"material":"unknown"}'})
        self.assertEqual(response.status_code, 422)

    def test_general_review_needs_no_unknown_supplier_numbers(self):
        response = self.client.post("/api/examples/warnings/analyze", json={"material": "304"})
        self.assertEqual(response.status_code, 200, response.text[:800])
        report = response.json()
        self.assertEqual(report["settings"]["reviewMode"], "general")
        for key in ("minToolDiameter", "maxToolLength", "direction"):
            self.assertIsNone(report["settings"][key])
        self.assertEqual(report["settings"]["minWall"], 1)
        self.assertEqual(report["settings"]["maxHoleRatio"], 4)
        self.assertTrue(report["reviewContext"]["pendingConfirmations"])
        self.assertTrue(report["reviewContext"]["references"])
        forbidden = {"hole-tool-diameter", "hole-tool-reach", "small-internal-radius", "hole-direction", "direction-back-faces"}
        self.assertFalse(any(issue["rule"] in forbidden for issue in report["issues"]))

    def test_general_review_uses_effective_reference_settings_not_requested_capability(self):
        requested = {"reviewMode": "general", "material": "POM", "minToolDiameter": 20, "minWall": 10, "maxHoleRatio": 20, "maxToolLength": 1, "direction": "+X"}
        response = self.client.post("/api/examples/warnings/analyze", json=requested)
        self.assertEqual(response.status_code, 200, response.text[:800])
        report = response.json()
        self.assertEqual(report["settings"]["minWall"], 1.5)
        self.assertEqual(report["settings"]["maxHoleRatio"], 4)
        self.assertIsNone(report["settings"]["minToolDiameter"])
        self.assertEqual(report["requestedSettings"]["minToolDiameter"], 20)

    def test_supplier_mode_requires_complete_parameters_then_applies_them(self):
        incomplete = self.client.post("/api/examples/warnings/analyze", json={"reviewMode": "supplier", "material": "304"})
        self.assertEqual(incomplete.status_code, 422)
        settings = {"reviewMode": "supplier", "material": "304", "minToolDiameter": 3, "minWall": 1, "maxHoleRatio": 5, "maxToolLength": 40, "direction": "+Z"}
        response = self.client.post("/api/examples/warnings/analyze", json=settings)
        self.assertEqual(response.status_code, 200, response.text[:800])
        report = response.json()
        self.assertEqual(report["settings"]["reviewMode"], "supplier")
        self.assertEqual(report["settings"]["minToolDiameter"], 3)
        self.assertIn("hole-tool-diameter", {issue["rule"] for issue in report["issues"]})

    def test_corrupt_step_is_an_error_instead_of_a_clear_report(self):
        response = self.client.post("/api/analyze", files={"file": ("broken.step", b"ISO-10303-21;\nHEADER;ENDSEC;\nDATA;ENDSEC;\nEND-ISO-10303-21;")})
        self.assertEqual(response.status_code, 422)
        self.assertIn("detail", response.json())
        self.assertNotIn("stats", response.json())

    def test_reject_oversized_upload(self):
        previous = server.MAX_UPLOAD
        server.MAX_UPLOAD = 64
        try:
            response = self.client.post("/api/analyze", files={"file": ("part.step", b"ISO-10303-21;" + b" " * 128)})
            self.assertEqual(response.status_code, 413)
        finally:
            server.MAX_UPLOAD = previous

    def test_cross_site_requests_cannot_reach_engine(self):
        response = self.client.post("/api/analyze", headers={"Origin": "https://other.example"}, files={"file": ("part.step", b"ISO-10303-21;")})
        self.assertEqual(response.status_code, 403)
        response = self.client.get("/api/health", headers={"Host": "other.example"})
        self.assertEqual(response.status_code, 403)

    def test_examples_are_real_downloadable_step(self):
        examples = self.client.get("/api/examples").json()
        self.assertGreaterEqual(len(examples), 1)
        for item in examples:
            response = self.client.get(f"/api/examples/{item['id']}/download")
            self.assertEqual(response.status_code, 200)
            self.assertIn(b"ISO-10303-21", response.content[:4096])
        self.assertEqual(self.client.get("/api/examples/does-not-exist/download").status_code, 404)

    def test_real_sample_analysis_contract_and_upload(self):
        examples = self.client.get("/api/examples").json()
        self.assertTrue(examples)
        item = examples[0]
        downloaded = self.client.get(f"/api/examples/{item['id']}/download")
        response = self.client.post("/api/analyze", files={"file": ("uploaded-part.step", io.BytesIO(downloaded.content), "application/step")}, data={"settings": '{"material":"6061"}'})
        self.assertEqual(response.status_code, 200, response.text[:800])
        report = response.json()
        self.assertEqual(report["fileName"], "uploaded-part.step")
        self.assertGreater(report["stats"]["volume"], 0)
        self.assertTrue(report["stats"]["valid"])
        self.assertEqual(report["stats"]["solidCount"], 1)
        face_ids = {face["id"] for face in report["mesh"]["faces"]}
        self.assertEqual(len(face_ids), report["stats"]["faceCount"])
        for issue in report["issues"]:
            self.assertTrue(set(issue["faceIds"]).issubset(face_ids))
        self.assertTrue(report["coverage"])
        self.assertTrue(report["assumptions"])
        observation = report["directionReview"]
        self.assertEqual(observation["status"], "partial")
        self.assertTrue(observation["sampling"]["completed"])
        self.assertEqual({item["direction"] for item in observation["directions"]}, {"+X", "-X", "+Y", "-Y", "+Z", "-Z"})
        for item in observation["directions"]:
            self.assertEqual(item["visibleSamples"] + item["blockedSamples"], item["candidateSamples"])
            self.assertTrue(set(item["visibleFaceIds"]).issubset(face_ids))
            self.assertTrue(set(item["blockedFaceIds"]).issubset(face_ids))
        self.assertEqual(report["manufacturingReview"]["status"], "supplier_review_required")
        self.assertEqual(len(report["manufacturingReview"]["checklist"]), 7)
        self.assertTrue(all(item["status"] == "needs_confirmation" for item in report["manufacturingReview"]["checklist"]))
        self.assertIn(report["pocketReview"]["status"], {"partial", "not_checked"})

    def test_multibody_file_offers_selection_then_analyzes_selected_body(self):
        sample = Path(__file__).parent / "artifacts" / "two-bodies.step"
        self.assertTrue(sample.exists(), "Generate the multibody regression fixture first.")
        data = sample.read_bytes()
        response = self.client.post("/api/analyze", files={"file": ("two-bodies.STEP", data)}, data={"settings": "{}"})
        self.assertEqual(response.status_code, 422, response.text[:800])
        error = response.json()
        self.assertEqual(error["code"], "MULTIPLE_SOLIDS")
        self.assertEqual(error["bodyCount"], 2)
        self.assertEqual([body["index"] for body in error["bodies"]], [0, 1])
        reports = []
        for index in [0, 1]:
            result = self.client.post("/api/analyze", files={"file": ("two-bodies.STEP", data)}, data={"settings": json.dumps({"bodyIndex": index})})
            self.assertEqual(result.status_code, 200, result.text[:800])
            report = result.json()
            self.assertEqual(report["selectedBody"]["index"], index)
            self.assertEqual(report["selectedBody"]["count"], 2)
            self.assertEqual(report["stats"]["solidCount"], 1)
            self.assertEqual(report["stats"]["dimensions"], error["bodies"][index]["dimensions"])
            self.assertEqual(report["stats"]["volume"], error["bodies"][index]["volume"])
            self.assertEqual(report["stats"]["dimensions"], [[10, 10, 10], [6, 8, 12]][index])
            self.assertEqual(report["stats"]["volume"], [1000, 576][index])
            self.assertEqual(report["requestedSettings"]["bodyIndex"], index)
            self.assertEqual(report["settings"]["bodyIndex"], index)
            self.assertIn("其余实体未检查", report["assumptions"][0])
            # IDs are intentionally local to one report. Both bodies may have
            # face 1, but each report must contain only its own positioned mesh.
            mesh = report["mesh"]["faces"]
            ids = {face["id"] for face in mesh}
            self.assertEqual(len(ids), report["stats"]["faceCount"])
            self.assertEqual(len(mesh), 6)
            bounds = report["stats"]["bounds"]
            for face in mesh:
                self.assertTrue(face["positions"])
                self.assertTrue(all(isinstance(i, int) and 0 <= i < len(face["positions"]) // 3 for i in face["indices"]))
                for axis in range(3):
                    self.assertTrue(all(bounds["min"][axis] - 1e-6 <= coordinate <= bounds["max"][axis] + 1e-6 for coordinate in face["positions"][axis::3]))
            for issue in report["issues"]:
                self.assertTrue(set(issue["faceIds"]).issubset(ids))
            for feature in report["features"]:
                self.assertTrue(set(feature["faceIds"]).issubset(ids))
            for direction in report["directionReview"]["directions"]:
                self.assertTrue(set(direction["visibleFaceIds"] + direction["blockedFaceIds"]).issubset(ids))
            reports.append(report)
        self.assertLess(reports[0]["stats"]["bounds"]["max"][0], reports[1]["stats"]["bounds"]["min"][0])
        self.assertNotEqual(reports[0]["mesh"], reports[1]["mesh"])
        # Report-scoped face IDs can be safely retained as composite UI keys.
        scoped_ids = {(report["selectedBody"]["index"], face["id"]) for report in reports for face in report["mesh"]["faces"]}
        self.assertEqual(len(scoped_ids), sum(report["stats"]["faceCount"] for report in reports))
        invalid = self.client.post("/api/analyze", files={"file": ("two-bodies.STEP", data)}, data={"settings": '{"bodyIndex":2}'})
        self.assertEqual(invalid.status_code, 422)
        self.assertEqual(invalid.json()["code"], "BODY_INDEX_OUT_OF_RANGE")
        self.assertFalse({"stats", "mesh", "issues", "selectedBody"}.intersection(invalid.json()))
        # A failed later body must not poison earlier success or the next request.
        recovered = self.client.post("/api/analyze", files={"file": ("two-bodies.STEP", data)}, data={"settings": '{"bodyIndex":0}'})
        self.assertEqual(recovered.status_code, 200, recovered.text[:800])
        self.assertEqual(recovered.json(), reports[0])
        broken = self.client.post("/api/analyze", files={"file": ("two-bodies.STEP", b"ISO-10303-21;\nHEADER;ENDSEC;\nDATA;ENDSEC;\nEND-ISO-10303-21;")}, data={"settings": '{"bodyIndex":1}'})
        self.assertEqual(broken.status_code, 422)
        self.assertFalse({"stats", "mesh", "issues", "selectedBody"}.intersection(broken.json()))
        recovered = self.client.post("/api/analyze", files={"file": ("two-bodies.STEP", data)}, data={"settings": '{"bodyIndex":1}'})
        self.assertEqual(recovered.status_code, 200, recovered.text[:800])
        self.assertEqual(recovered.json(), reports[1])
        # Re-importing identical bytes after several isolated workers preserves
        # the same selector ordering; re-exported CAD is not covered by this.
        rediscovered = self.client.post("/api/analyze", files={"file": ("two-bodies.STEP", data)}, data={"settings": "{}"})
        self.assertEqual(rediscovered.status_code, 422)
        self.assertEqual(rediscovered.json()["bodies"], error["bodies"])


if __name__ == "__main__":
    unittest.main()
