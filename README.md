# SOLIDWORKS DFM Review for CNC Machining and Sheet Metal

Find hard-to-reach pockets, thin walls and unsupported bends before sending a part to a shop. Review the active part in the SOLIDWORKS 2025 task pane or open a STEP file in a local browser. Select a finding to see the affected faces in red and read a suggested fix.

[Installation](solidworks-addin/INSTALL-EN.txt) · [First review](solidworks-addin/USER-GUIDE.md) · [Simulation limits](docs/simulation.md) · [Windows build](docs/build.md)

**[Download v0.12.0 for Windows x64](https://github.com/yangcody98-dot/solidworks-dfm-review/releases/download/v0.12.0/Zhiqian-SolidWorks-Review-0.12.0-win-x64.zip)** · [Release notes](https://github.com/yangcody98-dot/solidworks-dfm-review/releases/tag/v0.12.0) · [SHA-256 checksum](https://github.com/yangcody98-dot/solidworks-dfm-review/releases/download/v0.12.0/Zhiqian-SolidWorks-Review-0.12.0-win-x64.zip.sha256)

## Check your first part

1. Open a part in SOLIDWORKS, select the green checkmark in the right task pane and choose **English**.
2. Select **CNC machining** or **Sheet metal** and choose the material. For CNC, leave **General · sample tools** selected if you do not know the shop's tooling.
3. Select **Check active part**. For a multibody part, select the bodies to review together under the same material and settings.
4. Select a red face or a finding to see the measured dimensions and suggested change. The highlights appear in the task pane. The original CAD model keeps its appearance.

To try an example without opening your own CAD file, [run the web app](#run-the-local-web-app-from-source) and select **Try a sample**. Start with **Deep rectangular pocket** for CNC or **Hole near bend** for sheet metal.

## Can the tool reach the pocket floor?

This sample pocket is **26 mm deep and 4 mm wide**. A 3 mm end mill fits through the opening. With 10 mm of stickout, the holder hits the part about 16 mm short of the target. At 27 mm of stickout, the same point clears. The original warning stays visible while you compare the two setups.

| Original setup · 10 mm stickout | Alternative · 27 mm stickout |
| --- | --- |
| ![The holder meets the pocket rim before the tool reaches the floor](docs/tool-first-en.png) | ![The same tool reaches the sample point with greater stickout](docs/tool-alt-en.png) |

These task pane screenshots use a synthetic STEP model in a browser test. Confirm tool rigidity, workholding and the complete cutting path before adopting a longer stickout.

## Will the short flange stay supported?

In the **Hole near bend** sample, the short flange stays supported with a 16 mm V-die opening. Change the opening to 56 mm and the first sampled loss of support appears near **72°**. The hole is still close to the bend in both cases. [See the sample settings and steps](solidworks-addin/USER-GUIDE.md).

## Install and switch languages

1. Save your work and exit every SOLIDWORKS session. Download and extract the Windows ZIP.
2. Run `Zhiqian-SolidWorks-Review-0.12.0-Setup.exe` and choose **Install or repair**. The installer is unsigned and requires administrator access for machine-wide add-in registration.
3. Open **Tools → Add-Ins** in SOLIDWORKS and enable the Zhiqian add-in. The registered name is in Simplified Chinese. To identify it, look for `Zhiqian.SolidWorks.Review.dll` in the add-in path.
4. Open a part and select the green checkmark on the right. The panel starts in Simplified Chinese. Select **English** in the upper-right corner to switch languages. Select the same button again to switch back. The task pane remembers your choice locally. Switching languages preserves your review, selections, estimates and notes.

The add-in targets SOLIDWORKS 2025 SP2 on Windows x64. It requires .NET Framework 4.8 and Microsoft Edge WebView2 Evergreen. The ZIP includes the analysis runtime. See the [installation and troubleshooting guide](solidworks-addin/INSTALL-EN.txt). Some native setup and system messages remain in Chinese.

## What the checks cover

| Mode | What you can review | What to confirm with the shop |
| --- | --- | --- |
| CNC | Hole depth ratios, thin planar walls, internal radii, concave surfaces, rectangular pockets and straight tool approaches | Complete toolpaths, fixtures, stock, machine travel, chip removal and rigidity |
| Sheet metal | Thickness, bend radii, hole clearance and support through a single bend with two rectangular flanges | Bend sequence, actual die geometry, springback, tonnage and production allowances |
| Multiple bodies | Independent results, highlighted faces and notes for each selected body | Assembly fit and interference between bodies |
| Cost and reports | CNC budget estimates in CNY, adjustable quantities and rates, print and JSON export | Final quote, drawing requirements and inspection plan |

## How to read a result

- **Tool interference** or **Tool diameter conflict** means the specified setup has a conflict. Inspect the affected faces, change the setup and run the check again.
- **Sample tools blocked** means the trial tools failed at one or more points. A different tool, approach or process may still work.
- **Needs review** means coverage or input data was insufficient. Check the [simulation limits](docs/simulation.md).
- **Looks feasible** means the sampled checks found no blocking condition. Confirm the full manufacturing process before release.

Geometry processing runs locally. Logs and exported reports may contain file names, dimensions, notes or full meshes. Use synthetic parts when filing public issues.

## Run the local web app from source

Use Python 3.12 and Node.js 24. Run these commands from the repository root.

```powershell
python -m pip install -r requirements.txt
npm --prefix backend ci --ignore-scripts
npm --prefix web ci --ignore-scripts
npm --prefix web run build
npm --prefix backend run samples
python launcher.py
```

The source web app runs at [127.0.0.1 on port 8766](http://127.0.0.1:8766/). The SOLIDWORKS add-in uses port 8770. Start the launcher so the browser can reach the geometry service.

## Test and build

After installing dependencies and generating the samples, run the following checks.

```powershell
python -m pip install httpx
node --test --test-concurrency=2 tests/*.test.mjs web/*.test.mjs
python -X utf8 -m unittest discover -s tests
python -X utf8 -m unittest discover -s solidworks-addin/tests
```

## Further reading

- [Build the Windows add-in](docs/build.md) and [verify the installer payload](solidworks-addin/installer/README.md)
- [Use the standalone Windows package](packaging/USER-GUIDE.txt)
- [Third-party notices](THIRD-PARTY-NOTICES.md) and [geometry library sources](packaging/licenses/README-LICENSES.md)

This independent project has no affiliation with Dassault Systèmes. Third-party licenses apply to their respective components. No open-source license has been selected for the project itself.
