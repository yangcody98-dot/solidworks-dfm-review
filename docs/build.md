# Build the SOLIDWORKS 2025 add-in

English · [简体中文](build.zh-CN.md)

Use Windows x64, Python 3.12, Node.js 24.16.0, the .NET Framework 4.8 compiler and the SOLIDWORKS 2025 API interop assemblies. Install dependencies and generate the sample models using the [README](../README.md) first.

```powershell
python -m pip install packaging
python solidworks-addin/prepare_build.py
python solidworks-addin/build.py --output releases/local-build
```

The preparation script downloads missing WebView2 SDK files and geometry library source archives, then checks their SHA-256 digests. The build reads the SOLIDWORKS interop assemblies from the installation's `api/redist` folder. If SOLIDWORKS is installed elsewhere, adjust `REDIST` in [build.py](../solidworks-addin/build.py).

The builder creates a runtime, add-in DLL, installer and read-only verification helper. Choose a new output folder for each build. Use a clean Windows Python environment and check the file inventory, runtime requirements and third-party notices before distribution.

The distribution script pins the official build directory and hashes. An independent build will usually have different binary hashes. Validate the new binaries before packaging them.

Automated tests cover geometry, presentation, HTTP and installer checks. To validate native integration, install the build on a test machine, restart SOLIDWORKS, confirm the task pane version and switch languages. Run CNC and sheet metal samples and check that the local service shuts down with its owner.
