"""Build the offline x64 SolidWorks add-in and the checksum-verified installer."""
from __future__ import annotations
import argparse
import hashlib
import importlib.util
import json
from pathlib import Path
import shutil
import subprocess
import sys
import zipfile

ROOT = Path(__file__).resolve().parent
PROJECT = ROOT.parent
VERSION = "0.12.0"
CSC = Path(r"C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe")
REDIST = Path(r"C:\Program Files\SOLIDWORKS Corp\SOLIDWORKS\api\redist")
PIAS = ["SolidWorks.Interop.sldworks.dll", "SolidWorks.Interop.swconst.dll", "SolidWorks.Interop.swpublished.dll"]

def copy(source, target):
    target.parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(source, target)

def compile_cs(sources, target, references, extra=(), kind="library"):
    subprocess.run([str(CSC), "/nologo", "/langversion:5", "/codepage:65001", "/platform:x64", "/target:"+kind,
                    "/out:"+str(target), *["/reference:"+str(r) for r in references],
                    *extra, *map(str, sources)], check=True)

def build(output, base=None):
    output.mkdir(parents=True, exist_ok=True)
    stage = output / "payload"
    stage.mkdir(exist_ok=False)
    if base is None:
        spec = importlib.util.spec_from_file_location("portable_build", PROJECT/"packaging"/"build_portable.py")
        portable = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(portable)
        portable.build(output / "base")
        base = output/"base"/portable.PACKAGE_NAME
    # Reuse only the original builder's individually verified files. Running
    # an earlier bundle may create caches; those and any added files stay out.
    for line in (base/"SHA256SUMS.txt").read_text(encoding="utf-8").splitlines():
        digest, relative = line.split("  ",1)
        parts = Path(relative).parts
        if not parts or parts[0] not in {"app","runtime","licenses"}: continue
        source = (base/relative).resolve()
        if not source.is_relative_to(base.resolve()) or ".." in parts: raise ValueError(relative)
        if hashlib.sha256(source.read_bytes()).hexdigest()!=digest: raise RuntimeError("Changed base file: "+relative)
        copy(source,stage/relative)
    # Refresh only reviewed application allowlists if reusing a prior runtime.
    spec = importlib.util.spec_from_file_location("portable_build", PROJECT/"packaging"/"build_portable.py")
    portable = importlib.util.module_from_spec(spec); spec.loader.exec_module(portable)
    for name in portable.APP_FILES: copy(PROJECT/name, stage/"app"/name)
    for name in portable.WEB_FILES: copy(PROJECT/"web"/name, stage/"app"/"web"/name)
    for name in portable.BACKEND_FILES: copy(PROJECT/"backend"/name, stage/"app"/"backend"/name)
    for name in portable.VENDOR_FILES: copy(PROJECT/"web"/"vendor"/name, stage/"app"/"web"/"vendor"/name)
    for name in sorted(portable.EXAMPLE_IDS):
        copy(PROJECT/"examples"/(name+".step"),stage/"app"/"examples"/(name+".step"))
    copy(PROJECT/"examples"/"manifest.json",stage/"app"/"examples"/"manifest.json")
    index = stage/"app"/"web"/"index.html"
    index.write_text(index.read_text(encoding="utf-8").replace("http://127.0.0.1:8766/", "http://127.0.0.1:8770/"),encoding="utf-8")
    subprocess.run([sys.executable, str(ROOT/"prepare_service.py")],check=True)
    copy(ROOT/"sw_service.py", stage/"sw_service.py")
    for name in PIAS: copy(REDIST/name, stage/name)
    copy(REDIST/"redist.txt", stage/"licenses"/"SOLIDWORKS-redist.txt")
    sdk = ROOT/"vendor"/"WebView2"
    for name in ("Microsoft.Web.WebView2.Core.dll", "Microsoft.Web.WebView2.WinForms.dll", "WebView2Loader.dll"):
        copy(sdk/name, stage/name)
    for name in ("LICENSE.txt", "NOTICE.txt"):
        copy(sdk/name, stage/"licenses"/("WebView2-"+name))
    from PIL import Image, ImageDraw
    for size in (20,32,40,64,96,128):
        image = Image.new("RGBA",(size,size),(0,0,0,0)); draw = ImageDraw.Draw(image)
        draw.rounded_rectangle((0,0,size-1,size-1),radius=size//5,fill="#194f44")
        draw.line([(size*.22,size*.5),(size*.43,size*.7),(size*.78,size*.3)],fill="#e2efcc",width=max(2,size//10))
        path = stage/"icons"/(str(size)+".png"); path.parent.mkdir(exist_ok=True); image.save(path)
    references = ["System.dll", "System.Core.dll", "System.Drawing.dll", "System.Windows.Forms.dll", "System.Net.Http.dll", "System.Web.Extensions.dll"]
    references += [stage/name for name in PIAS]
    references += [stage/"Microsoft.Web.WebView2.Core.dll",stage/"Microsoft.Web.WebView2.WinForms.dll"]
    compile_cs(sorted((ROOT/"src").glob("*.cs")),stage/"Zhiqian.SolidWorks.Review.dll",references)
    copy(ROOT/"INSTALL-EN.txt", stage/"安装说明.txt")
    manifest = {"product":"制前 SOLIDWORKS 设计审查", "version":VERSION, "offline":True,
                "pluginProtocol":1,"host":"SOLIDWORKS 2025 SP2 x64", "port":8770,
                "taskPane":"compact-review","installerRevision":3,
                "languages":["zh-CN","en"],"firstInterference":True,"toolAlternatives":True,"toolSweep":True,"singleBendSupport":True,"cnc":True,"sheetMetal":True,"userDataIncluded":False,"builtDate":"2026-12-14",
                "nativeFaceHighlight":False,"webView2":"Evergreen runtime required"}
    (stage/"payload-manifest.json").write_text(json.dumps(manifest,ensure_ascii=False,indent=2),encoding="utf-8")
    files = sorted(p for p in stage.rglob("*") if p.is_file())
    (stage/"SHA256SUMS.txt").write_text("".join(hashlib.sha256(p.read_bytes()).hexdigest()+"  "+p.relative_to(stage).as_posix()+"\n" for p in files),encoding="utf-8")
    archive = output/"payload.zip"
    with zipfile.ZipFile(archive,"x",compression=zipfile.ZIP_DEFLATED,compresslevel=6) as z:
        for path in sorted(stage.rglob("*")):
            if path.is_file(): z.write(path,path.relative_to(stage).as_posix())
    installer_refs = ["System.dll","System.Core.dll","System.Drawing.dll","System.Windows.Forms.dll","System.IO.Compression.dll","System.IO.Compression.FileSystem.dll"]
    source = [ROOT/"installer"/"Installer.cs"]
    resource = "/resource:"+str(archive)+",payload.zip"
    setup = output/("Zhiqian-SolidWorks-Review-"+VERSION+"-Setup.exe")
    compile_cs(source,setup,installer_refs,[resource,"/win32manifest:"+str(ROOT/"installer"/"Installer.exe.manifest")],"winexe")
    verifier = output/"VerifyPayload.exe"
    compile_cs(source,verifier,installer_refs,[resource,"/win32manifest:"+str(ROOT/"installer"/"VerifyPayload.exe.manifest")],"exe")
    verifier_status="passed"
    try:
        subprocess.run([str(verifier),"--verify-only"],check=True)
    except OSError as error:
        if getattr(error,"winerror",None)!=4551:raise
        verifier_status="blocked_by_windows_application_control"
        # Do not change Windows policy or execute the blocked helper by another
        # route. Independent ZIP data validation still checks every payload hash.
        print("Windows application control blocked the newly compiled verifier; no policy was changed.")
    with zipfile.ZipFile(archive) as z:
        expected={line[66:]:line[:64] for line in z.read("SHA256SUMS.txt").decode("utf-8").splitlines()}
        if set(z.namelist())!=set(expected)|{"SHA256SUMS.txt"}:raise RuntimeError("Payload file set mismatch")
        if not all(hashlib.sha256(z.read(name)).hexdigest()==digest for name,digest in expected.items()):raise RuntimeError("Payload hash mismatch")
    digest = hashlib.sha256(setup.read_bytes()).hexdigest()
    setup.with_suffix(".exe.sha256").write_text(digest+"  "+setup.name+"\n",encoding="ascii")
    print(json.dumps({"setup":str(setup),"payload":str(stage),"bytes":setup.stat().st_size,"sha256":digest,"installerVerifier":verifier_status},ensure_ascii=False))

if __name__=="__main__":
    parser=argparse.ArgumentParser(); parser.add_argument("--output",type=Path,required=True); parser.add_argument("--base",type=Path)
    args=parser.parse_args(); build(args.output.resolve(),args.base.resolve() if args.base else None)
