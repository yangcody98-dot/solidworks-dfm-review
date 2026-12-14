# 构建 SOLIDWORKS 2025 插件

[English](build.md) · 简体中文

在 Windows x64 使用 Python 3.12、Node.js 24.16.0、.NET Framework 4.8 编译器、SOLIDWORKS 2025 API 的 .NET 互操作程序集。先按 README 安装网页和后端依赖并生成演示件。默认读取 SOLIDWORKS 安装目录下的 api/redist，路径在 solidworks-addin/build.py 中。

```powershell
python -m pip install packaging
python solidworks-addin/prepare_build.py
python solidworks-addin/build.py --output releases/local-build
```

准备脚本使用固定 SHA-256 验证 WebView2 SDK、OCCT 和 opencascade.js 源码归档。首次执行需要联网。构建脚本将临时运行环境、加载项和安装器写入新的输出目录，运行只读校验器。重复构建请指定新目录。

构建使用当前 Windows Python 标准库和安装的依赖。对外分发前请在干净环境中构建，检查文件清单、系统运行库与第三方声明。solidworks-addin/package_distribution.py 固定了本次发行的目录和摘要，仅用于封装已核实的发行文件。自行编译的 DLL 和安装器通常具有不同的 SHA-256。

自动化测试覆盖几何引擎、界面逻辑、HTTP 和安装器校验。测试不会启动 SW 或执行安装。验证实际加载时，请在独立测试机上安装，重新启动 SW 并检查右侧版本号、CNC 和钣金样件及退出后的服务状态。
