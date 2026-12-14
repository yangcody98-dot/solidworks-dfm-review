# SOLIDWORKS 可制造性审查 · CNC 加工与钣金折弯

[English](README.md) · 简体中文

在 SOLIDWORKS 2025 右侧面板检查当前零件，或用本机网页读取 STEP / STP。适合在外协询价前找出刀具伸不进去、孔太深、壁太薄、折弯短边支撑不足等问题。

**[下载 Windows x64 安装包](https://github.com/yangcody98-dot/solidworks-dfm-review/releases/download/v0.12.0/Zhiqian-SolidWorks-Review-0.12.0-win-x64.zip)** · [版本说明与校验值](https://github.com/yangcody98-dot/solidworks-dfm-review/releases/tag/v0.12.0) · [安装与使用](solidworks-addin/使用说明.txt)

点击插件右上角 **English** 切换到英文，点击 **中文** 切回简体中文。语言偏好保存在本机。切换时保留当前检查结果、工艺参数、选中位置和厂家备注。

## 怎样判断能不能加工

先选择 CNC 或钣金和材料，点“检查当前零件”。不清楚厂家参数时直接用通用预检。点红色问题可定位到插件的三维视图，原模型外观保持不变。

| 看到的结论 | 如何处理 |
| --- | --- |
| 当前方案有干涉、当前刀径不适用 | 先看进刀路径和受阻面。涉及所选刀具或方向时，按修改建议换条件复检。 |
| 示例刀具受阻、加工有风险 | 让厂家确认刀具、装夹、材料和工艺。如果几何允许，再调整设计。 |
| 可加工性待确认 | 有区域未覆盖、网格间隙存疑或缺少必要条件，需要人工复核。 |
| 初判可行 | 已检查的局部条件未发现阻碍。仍需核实完整刀路、图纸要求和设备能力。 |

### 同一个深腔，为什么换伸出后能进刀

合成样件为深 26 mm、宽 4 mm 的矩形盲腔。用 Ø3 mm 平刀从 +Z 方向靠近，刀具伸出 10 mm 时，刀柄在距离目标约 16 mm 处受阻。切换到 27 mm 的备选伸出，当前采样点能到达。两图使用同一目标位置，整件仍保留原条件的警告。伸出变长后还需核实刚性和夹持。

| 原条件，首次检出干涉 | 备选条件，同点复算 |
| --- | --- |
| ![刀柄在进入深腔前受阻](docs/tool-first.png) | ![伸出增加后采样点局部畅通](docs/tool-alt.png) |

截图来自浏览器中的插件面板测试，使用合成 STEP 的真实计算结果。

### 检查范围

- **CNC** 按面采样，检查孔、平面薄壁、内圆弧、内凹曲面与矩形盲腔。沿固定刀轴计算刀头、刀杆和圆柱刀柄扫过的区域。矩形腔检查中心和四个靠边位置。回放支持拖动、暂停和对比。
- **钣金** 识别恒厚板、圆柱折弯和孔边净距。矩形双直边的单折弯件支持展开长度、截面回放、支撑余量和 V 槽范围估算。多道折弯、回弹、吨位和上下模碰撞仍需专业验证。
- **分体与导出** 多实体逐个检查，支持 CNC 数量和费率估算、JSON、打印和厂家确认清单。估价只供预算使用。
- **数据** 几何计算在本机执行。日志和导出的报告可能包含文件名、尺寸或完整网格。提交问题时请用虚构样件，避免公开商业图纸。

具体算法和采样限制见 [仿真说明](docs/simulation.zh-CN.md)。

## 在 Windows 上安装

1. 保存工作，正常退出所有 SOLIDWORKS 窗口。下载上方 ZIP 并解压。
2. 运行安装器，选择“安装或修复”。此版本未签名，机器级加载项注册需要管理员权限。
3. 打开 SOLIDWORKS，在“工具 → 加载项”中勾选“制前 · 零件设计审查”。打开零件，进入右侧绿色勾号页签。

目标环境为 SOLIDWORKS 2025 SP2 x64、.NET Framework 4.8 和 Microsoft Edge WebView2 Evergreen。安装包内含计算运行环境。安装器不会自动安装系统运行库。升级前请退出旧版，避免同一 SW 进程继续使用旧 DLL。

## 从源码运行本机网页

在仓库根目录执行以下命令，需 Python 3.12 和 Node.js 24。安装一次依赖并生成演示文件后，可离线使用。

```powershell
python -m pip install -r requirements.txt
npm --prefix backend ci --ignore-scripts
npm --prefix web ci --ignore-scripts
npm --prefix web run build
npm --prefix backend run samples
python launcher.py
```

源码网页默认使用 [127.0.0.1 端口 8766](http://127.0.0.1:8766/)，SW 加载项使用端口 8770。直接双击 HTML 无法连接几何服务。

## 测试和构建

```powershell
python -m pip install httpx
node --test --test-concurrency=2 tests/*.test.mjs web/*.test.mjs
python -X utf8 -m unittest discover -s tests
python -X utf8 -m unittest discover -s solidworks-addin/tests
```

先运行上面的依赖安装和样件生成命令。安装器测试需要 Windows 上的 .NET Framework 编译器。详见 [构建说明](docs/build.zh-CN.md) 及 [第三方依赖](THIRD-PARTY-NOTICES.md)。

本项目独立开发，与 Dassault Systèmes 无隶属关系。第三方组件的许可和声明各自保留。项目自身尚未指定开源许可证。
