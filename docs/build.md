# Build the SOLIDWORKS 2025 add-in

[Project overview](../README.md) · [Installer internals](../solidworks-addin/installer/README.md) · [Source archives](../packaging/licenses/README-LICENSES.md)

Use Windows x64, Python 3.12, Node.js 24.16.0, the .NET Framework 4.8 compiler and the SOLIDWORKS 2025 API interop assemblies. Install dependencies and generate the sample models as described in [Run the local web app from source](../README.md#run-the-local-web-app-from-source). Stop before the launcher command. The build uses Pillow to generate the task pane icons.

```powershell
python -m pip install packaging pillow
python solidworks-addin/prepare_build.py
python solidworks-addin/build.py --output releases/local-build
```

The preparation script downloads missing WebView2 SDK files and geometry library source archives, then checks their SHA-256 digests. The build reads the SOLIDWORKS interop assemblies from the installation's `api/redist` folder. If SOLIDWORKS is installed elsewhere, adjust `REDIST` in [build.py](../solidworks-addin/build.py).

The builder creates a runtime, add-in DLL, installer and read-only verification helper. Choose a new output folder for each build. Use a clean Windows Python environment and check the file inventory, runtime requirements and third-party notices before distribution.

To build just the standalone browser package, run `python packaging/build_portable.py --output releases/local-portable` after preparing the dependencies and archives. The [portable guide](../packaging/USER-GUIDE.txt) explains how to start and stop that version.

The [distribution script](../solidworks-addin/package_distribution.py) pins the official build directory and hashes. An independent build will usually have different binary hashes. Validate the new binaries before packaging them.

Automated tests cover geometry, presentation, HTTP and installer checks. To validate native integration, install the build on a test machine, restart SOLIDWORKS, confirm the task pane version and switch languages. Run CNC and sheet metal samples and check that the local service shuts down with its owner.
