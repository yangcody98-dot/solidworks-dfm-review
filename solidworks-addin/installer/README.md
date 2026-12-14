# Windows installer for SOLIDWORKS DFM Review

For a regular installation, follow the [installation guide](../INSTALL-EN.txt). This page describes how version 0.12.0 registers, verifies and removes the add-in.

## Installation and registration

The installer targets Windows x64 with a registered 64-bit installation of SOLIDWORKS, .NET Framework 4.8 and the Microsoft Edge WebView2 Runtime. It installs files under `%ProgramFiles%\ZhiqianReview\SolidWorksAddin\0.12.0`. Save your work and close SOLIDWORKS before running setup. The installer leaves other processes running.

Windows requests administrator approval because setup writes the 64-bit COM class, ProgID and SOLIDWORKS discovery entry to the machine registry. Startup preferences belong to individual Windows accounts.

| Registration | Value or location |
| --- | --- |
| Add-in class | `ZhiqianReview.ReviewAddin` |
| ProgID | `Zhiqian.SolidWorks.ReviewAddin` |
| Class ID | `{D5356374-629E-4C6B-BA23-C32E61F50267}` |
| Discovery | `HKLM\Software\SolidWorks\Addins\{Class ID}` |
| Load at startup | `HKCU\Software\SolidWorks\AddInsStartup\{Class ID}` |

Setup sets the startup preference for the account running the installer. Other users can enable the add-in in **Tools → Add-Ins**. Restart SOLIDWORKS if the list has not refreshed. See the [SOLIDWORKS add-in registration guide](https://help.solidworks.com/2022/english/api/sldworksapiprogguide/OVERVIEW/Using_SwAddin_to_Create_a_SOLIDWORKS_Addin.htm).

If a runtime is missing, setup stops and identifies it. Obtain the appropriate offline installer from Microsoft or your administrator. Setup checks the WebView2 Runtime version in the machine and user EdgeUpdate client keys as described in [Microsoft's distribution guide](https://learn.microsoft.com/microsoft-edge/webview2/concepts/distribution). Setup does not download prerequisites.

## Repair and removal

Close SOLIDWORKS, rerun the same version of setup and choose **Install or repair** or **Uninstall**. If files are locked, check for open SOLIDWORKS sessions before retrying.

Removal is limited to the version's managed files, the matching machine registration and the current account's startup entry. User models, reports, WebView2 profiles and other unlisted files stay in place. If registration points to another version, use that version's installer. To roll back, uninstall the current version and run the previous installer to restore its registration.

## Build and inspect the payload

The [Windows build guide](../../docs/build.md) covers the build environment. [build.py](../build.py) compiles [Installer.cs](Installer.cs) with the .NET Framework 4.8 C# compiler, C# 5, x64 and UTF-8 source encoding. The WinForms installer uses [Installer.exe.manifest](Installer.exe.manifest) with `requireAdministrator`. The compiler embeds the ZIP with `/resource:payload.zip,payload.zip`.

Each line of `SHA256SUMS.txt` contains a 64-digit hexadecimal SHA-256 digest, two spaces and a relative path with forward slashes. List every payload file except the checksum file itself. If present, [payload-manifest.json](payload-manifest.example.json) must also have a checksum. Metadata alone cannot authorize a payload file.

The installer checks each file against its path policy and expected digest. Permitted items include the add-in and interop DLLs, WebView2 libraries, icons, service script, installation guide, manifest and selected application, runtime and license directories. See `SafePaths.Approved` in the installer source for the exact list. Keep models, reports, logs and browser data out of the package.

Verification rejects unsafe paths, reserved device names, alternate data streams, links, reparse points, duplicate paths, missing or additional files and checksum mismatches. Installation verifies the staged files under the fixed parent directory before replacing managed files.

## Verify without installing

From the output directory, run the dedicated verification helper.

```powershell
.\VerifyPayload.exe --verify-only
$LASTEXITCODE
```

Exit code `0` indicates a successful check. Exit code `1` indicates a verification failure. This mode reads the embedded archive in memory without installing files or writing registry entries.

Windows applies the executable manifest before argument processing. The production installer requests elevation even with `--verify-only`. The dedicated helper uses [VerifyPayload.exe.manifest](VerifyPayload.exe.manifest) with `asInvoker` for verification. Confirm loading and both manufacturing workflows separately inside SOLIDWORKS.
