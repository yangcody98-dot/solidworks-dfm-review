# Third-party licenses and geometry library sources

The portable Windows package uses **Open CASCADE Technology (OCCT)** for geometry, topology, STEP import and meshing through **opencascade.js 1.1.1** and WebAssembly. OCCT uses LGPL 2.1 with the OCCT exception. The npm package for opencascade.js declares LGPL-2.1-only. Keep the original licenses, copyright notices, exception and corresponding sources with their components.

The inventory was collected on 16 October 2026. Paths below are relative to this directory. The Git repository omits the large npm and OCCT archives. Run `python solidworks-addin/prepare_build.py` from the repository root to retrieve and verify the missing inputs before packaging. The distribution includes those archives so users can access the library sources offline.

## Inventory

| File or folder | Contents |
| --- | --- |
| `LICENSE-Node.txt` | Complete Node.js v24.16.0 license and third-party notices |
| `LICENSE-opencascade.js-1.1.1.txt` | Original LGPL 2.1 text from the npm package |
| `LICENSE-OCCT-LGPL-2.1.txt` | LGPL 2.1 text from the pinned OCCT commit |
| `OCCT_LGPL_EXCEPTION.txt` | OCCT exception 1.0 from that commit |
| `sources/opencascade.js-1.1.1.tgz` | Original npm package with JavaScript, WebAssembly, binding generators, build scripts and five OCCT patches |
| `sources/opencascade.js-v1.1.1-source-only.zip` | Copy of the tagged source tree with the generated `dist/` folder omitted. The 22 original source files include the Dockerfile, `make.py`, `embind/` and `patches/` |
| `sources/OCCT-33d9a6fa21ca4fa711da7066655aa2ba854545ee.tar.gz` | Complete pinned OCCT source, headers, build files and notices |
| `emscripten-2.0.4/` | Emscripten LICENSE and AUTHORS plus notices for compiler-rt, musl, libc++, libc++abi and libunwind |
| [download-manifest.json](download-manifest.json) | Origins, versions, sizes, SHA-256 values, npm SHA-512 checks and comparison of the published JavaScript and WebAssembly files |

The portable builder collects Python's license and the installed distributions' notices from their metadata. The Three.js MIT license accompanies the browser files in `web/vendor/LICENSE-three.txt`. Keep these notices with their runtime components.

The source archives contain public upstream software only. They contain no user models, reports, shop notes, logs or browser profiles. Reviewing a part does not load the archives or require internet access.

## Match the source to the binaries

The opencascade.js 1.1.1 README identifies OCCT as **V7_4_0p1**. The upstream build script pins OCCT to commit `33d9a6fa21ca4fa711da7066655aa2ba854545ee`.

- The [npm archive](https://registry.npmjs.org/opencascade.js/-/opencascade.js-1.1.1.tgz) matches the lockfile SHA-512. Its `dist/opencascade.wasm.js` and `dist/opencascade.wasm.wasm` match the runtime files byte for byte.
- Annotated tag `v1.1.1` has tag object `4cdb12cf4306ca3e4be8c91c429928ea0380d975` and [source commit 107633f](https://github.com/donalffons/opencascade.js/tree/107633fe6fc32c5a8362284d5e40a66ccbb95e98). The build scripts, Dockerfile, binding generator and license match the npm package. The smaller source ZIP avoids duplicating about 66 MB of generated files already in the npm archive.
- The OCCT license and exception match the files in the [pinned source tree](https://github.com/Open-Cascade-SAS/OCCT/tree/33d9a6fa21ca4fa711da7066655aa2ba854545ee) and its [source archive](https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/33d9a6fa21ca4fa711da7066655aa2ba854545ee).
- The Node.js distribution URL returned HTTP 404 for the license. The included text comes from the [official Node.js v24.16.0 repository](https://raw.githubusercontent.com/nodejs/node/v24.16.0/LICENSE).
- Emscripten notices come from the [2.0.4 tag](https://github.com/emscripten-core/emscripten/tree/2.0.4). The manifest records the original paths.

## Modify, rebuild or replace the libraries

Keep the OCCT source archive, binding sources and patches with binary redistributions. See sections 4 and 6 of the [included LGPL 2.1](LICENSE-OCCT-LGPL-2.1.txt) for corresponding source, modification, debugging and relinking provisions. The [OCCT exception](OCCT_LGPL_EXCEPTION.txt) addresses header material incorporated into object code and the prominent notice of OCCT use. Retain the source for the library itself.

Users may modify the LGPL libraries for their own use and reverse engineer the application to debug those modifications. The portable edition loads the library files separately. Stop the local service and back up the original files before replacing them.

1. Extract `sources/opencascade.js-v1.1.1-source-only.zip` and use its root as the build directory. Alternatively, extract the npm archive and use `package/`.
2. Follow the upstream README for the Windows or Linux Docker setup. The Dockerfile specifies `emscripten/emsdk:2.0.4`, Python 3.8.2 and clang 10.0.0. Build the image with `docker build -t opencascade.js .`. The container entry point ultimately runs `python3.8 make.py wasm`.
3. Before running the build, copy the bundled OCCT archive to `build/occt.tar.gz` under the build directory. Keep `patches/` intact. On the first build, `make.py` unpacks OCCT and applies the five patches. Supplying the archive locally avoids relying on the older OCCT gitweb service.
4. Follow the build recipe for Regal, FreeType 2.10.1 and fontconfig 2.13.92. The runtime package omits the compiler, Docker base image and full build toolchain.
5. Replace both files in the application's `backend/node_modules/opencascade.js/dist/` with a compatible pair of `opencascade.wasm.js` and `opencascade.wasm.wasm`. Preserve the JavaScript factory interface and geometry API, then restart the service.
6. The readable loader in `backend/kernel.cjs` adapts the final default export to a Node.js factory return value in memory. It leaves the upstream files and geometry algorithms unchanged. Adjust the loader if you change the module's export format.

## Scope of verification

The original packaging checks covered archive integrity, source revisions and the correspondence between the distributed files and runtime binaries. They did not include a full rebuild of OCCT. The historical build used Regal's moving master branch and some unpinned package sources. The original archive lacks an exact Regal commit, so a byte-identical rebuild has not been established.

If you redistribute a rebuilt WebAssembly library, record the actual dependencies and changes and update the corresponding source archives and notices. The original license texts govern each component.
