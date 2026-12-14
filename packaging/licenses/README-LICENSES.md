# 便携版第三方许可与几何内核源码

核查与材料收集日期：2026-10-16。本文路径均相对于本目录。

本程序使用 **Open CASCADE Technology（OCCT）** 提供的几何、拓扑、STEP 解析和网格功能，通过 **opencascade.js 1.1.1** 的 JavaScript / WebAssembly 接口调用。OCCT 采用 LGPL 2.1 加 OCCT exception；opencascade.js 的 npm 包声明采用 LGPL-2.1-only。请保留原始许可证、版权通知、例外文本及下列源码材料，不应把它们改称整个程序统一的 MIT 许可。

## 随包材料

| 文件 | 内容与对应版本 |
| --- | --- |
| `LICENSE-Node.txt` | 官方 Node.js **v24.16.0** 的完整 LICENSE，含其第三方通知 |
| `LICENSE-opencascade.js-1.1.1.txt` | 原始 npm 1.1.1 包内的 LGPL 2.1 LICENSE，未改写 |
| `LICENSE-OCCT-LGPL-2.1.txt` | OCCT 固定源码提交内的 LGPL 2.1 文本 |
| `OCCT_LGPL_EXCEPTION.txt` | 同一 OCCT 提交内的 exception 1.0，未改写 |
| `sources/opencascade.js-1.1.1.tgz` | npm 官方注册表的原始发布包，含原始 JS/WASM、绑定生成源码、构建脚本与五个 OCCT 补丁 |
| `sources/opencascade.js-v1.1.1-source-only.zip` | 上游固定 tag 源码的便于阅读副本：仅去掉 `dist/` 生成产物，22 个源文件内容未改写；包含 Dockerfile、make.py、embind/ 和 patches/ |
| `sources/OCCT-33d9a6fa21ca4fa711da7066655aa2ba854545ee.tar.gz` | 官方 OCCT 仓库的完整固定提交源码，含原始许可、接口、构建文件及源文件 |
| `emscripten-2.0.4/` | 上游构建配方所指定 Emscripten 2.0.4 的原始 LICENSE、AUTHORS，以及 compiler-rt、musl、libc++、libc++abi、libunwind 许可材料 |
| `download-manifest.json` | 下载地址、固定版本、文件大小、SHA-256、npm SHA-512 验证结果与原始 JS/WASM 对照记录 |

Python 解释器与实际打包 Python 依赖的许可由便携版构建器另行从解释器和对应 wheel 的 dist-info 收集。Three.js 的原始 MIT 许可同时位于程序 `web/vendor/LICENSE-three.txt`。这些文件也应随其运行组件保留。

上述归档只含公开上游软件；没有用户 STEP、分析报告、厂家备注、日志或浏览器资料。源码归档不参与日常模型检查，不需要联网加载。

## 版本与来源对应

opencascade.js 1.1.1 的 `README.md` 将 OCCT 标为 **V7_4_0p1**，其 `make.py` 将 OCCT 源码固定到提交 **33d9a6fa21ca4fa711da7066655aa2ba854545ee**。本包使用该提交，而不是任意一个 7.4、当前 master 或最新 OCCT。

- 原始 npm 包：[opencascade.js-1.1.1.tgz](https://registry.npmjs.org/opencascade.js/-/opencascade.js-1.1.1.tgz)。归档 SHA-512 与项目锁文件一致；其中 `dist/opencascade.wasm.js`、`dist/opencascade.wasm.wasm` 与本项目运行文件逐字节相同。
- 上游 `v1.1.1` 为带注释 tag，tag 对象为 `4cdb12cf4306ca3e4be8c91c429928ea0380d975`，对应源码提交为 [107633fe6fc32c5a8362284d5e40a66ccbb95e98](https://github.com/donalffons/opencascade.js/tree/107633fe6fc32c5a8362284d5e40a66ccbb95e98)。其构建脚本、Dockerfile、自动绑定生成器和许可与 npm 包核对一致。完整 tag ZIP 因包含同一组约 66 MB 的生成产物而未重复随包；保留小型 source-only ZIP 和原始 npm 包即可取得相应材料。
- OCCT 固定源码：[官方仓库提交](https://github.com/Open-Cascade-SAS/OCCT/tree/33d9a6fa21ca4fa711da7066655aa2ba854545ee)、[同提交归档](https://codeload.github.com/Open-Cascade-SAS/OCCT/tar.gz/33d9a6fa21ca4fa711da7066655aa2ba854545ee)。本目录 LGPL 与 exception 已与该归档内文件逐字节核对。
- Node.js LICENSE：首先请求 `https://nodejs.org/dist/v24.16.0/LICENSE`，该地址返回 HTTP 404；改取 Node.js 官方维护仓库的 [v24.16.0/LICENSE](https://raw.githubusercontent.com/nodejs/node/v24.16.0/LICENSE)。没有用其他 Node 版本的许可代替。
- Emscripten 许可来自其官方仓库固定 [2.0.4 tag](https://github.com/emscripten-core/emscripten/tree/2.0.4)。具体原始路径见 manifest。

## 修改、重建与替换

本便携版随包提供 OCCT 对应源码、上游绑定源码和补丁；不把一个第三方网站链接当作唯一源码交付方式。请在再次分发二进制时同时保留这些材料。LGPL 2.1 第 4 条涉及库目标代码的对应源码，第 6 条涉及组合程序的修改、调试与重新链接；完整条文以随包原文为准。[OCCT 同版本 LGPL 原文](https://raw.githubusercontent.com/Open-Cascade-SAS/OCCT/33d9a6fa21ca4fa711da7066655aa2ba854545ee/LICENSE_LGPL_21.txt)

OCCT exception 处理头文件材料进入使用该库的目标代码这一情况，并要求显著说明使用了 OCCT；它没有把 OCCT 库本身改成无须提供源码的许可。[同版本 exception 原文](https://raw.githubusercontent.com/Open-Cascade-SAS/OCCT/33d9a6fa21ca4fa711da7066655aa2ba854545ee/OCCT_LGPL_EXCEPTION.txt)

在本便携分发中，允许用户为自身使用修改 LGPL 库，并为调试这些修改进行必要的反向工程。库保持为可替换的外部文件，没有打入加密单文件，也没有禁止替换的完整性锁。操作前应退出本工具的本机服务并备份原文件：

1. 解开 `sources/opencascade.js-v1.1.1-source-only.zip`。其根目录即上游构建目录；也可解开原始 npm 包使用 `package/` 根目录。
2. 上游 `Dockerfile` 指定 `emscripten/emsdk:2.0.4`、Python 3.8.2 和 clang 10.0.0。按随附 README 的 Windows/Linux Docker 步骤构建环境。构建命令为 `docker build -t opencascade.js .`，容器入口最终执行 `python3.8 make.py wasm`。
3. 将随包 OCCT 源码归档复制为构建目录的 `build/occt.tar.gz`。保留 `patches/` 原样，第一次构建由 `make.py` 解包并应用五个补丁。上游 make.py 原下载地址仍保留在源码中；预放归档可避免依赖旧 OCCT gitweb 服务。
4. `make.py` 还获取 Regal、FreeType 2.10.1 与 fontconfig 2.13.92 的构建用材料。按配方准备这些材料；日常离线运行不需要它们。编译器、Docker 基础镜像及完整重建工具链没有捆入本便携运行包。
5. 构建产物是 `dist/opencascade.wasm.js` 与 `dist/opencascade.wasm.wasm`。将接口兼容的两个文件一起替换程序的 `backend/node_modules/opencascade.js/dist/` 中对应文件，再启动本机服务。保留原有 JavaScript 工厂接口、几何 API 和 WASM 配对关系。
6. 程序以明文提供 `backend/kernel.cjs`：它从上述外部路径加载文件，在内存中将发布包末尾的 `export default opencascade;` 转为 Node 工厂返回值；未改写磁盘上的上游 JS/WASM，也未改变其几何算法。若修改了上游导出形式，可相应调整这份可见的加载代码。

本次已验证发布包完整性、源码固定版本和运行二进制对应关系，没有实际重编整个 OCCT，也不宣称逐位可复现。上游构建配方的 Regal `master` 与部分安装源未完全锁定，原始发布包没有记录当时 Regal 的精确提交；因此不能仅凭本包证明历史构建环境逐位一致。此限制不影响附带固定 OCCT、绑定源码、补丁及接口兼容替换机制，但后续重新发布自行重建的 WASM 时，应记录实际构建依赖和修改，并更新相应源码及通知。

本说明记录当前包采用的供源与替换方式；不得据此删去上游许可条件或将未执行的重建描述成已验证。
