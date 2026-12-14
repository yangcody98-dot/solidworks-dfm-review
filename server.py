"""Loopback-only CAD review app. Uploads are removed after each isolated analysis."""
from __future__ import annotations

import asyncio
import json
import logging
import os
from pathlib import Path
import shutil
import tempfile
from typing import Literal

from fastapi import FastAPI, File, Form, HTTPException, Request, UploadFile
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field, ValidationError, model_validator

ROOT = Path(__file__).resolve().parent
MAX_UPLOAD = 30 * 1024 * 1024
NODE = shutil.which("node")
ENGINE = ROOT / "backend" / "analyze.cjs"
EXAMPLES = ROOT / "examples"
analysis_lock = asyncio.Semaphore(1)
log = logging.getLogger("cnc-review")


class Settings(BaseModel):
    model_config = ConfigDict(extra="forbid")
    process: Literal["cnc", "sheet_metal"] = "cnc"
    reviewMode: Literal["general", "supplier"] = "general"
    material: Literal["6061", "304", "POM", "5052", "SPCC"] = "6061"
    minToolDiameter: float | None = Field(default=None, ge=0.1, le=50)
    minWall: float | None = Field(default=None, ge=0.1, le=20)
    maxHoleRatio: float | None = Field(default=None, ge=1, le=30)
    maxToolLength: float | None = Field(default=None, ge=1, le=500)
    shankDiameter: float | None = Field(default=None, ge=0.1, le=100)
    holderDiameter: float | None = Field(default=None, ge=1, le=300)
    fluteLength: float | None = Field(default=None, ge=0.1, le=500)
    kFactor: float | None = Field(default=None, ge=0, le=1)
    dieOpening: float | None = Field(default=None, ge=1, le=500)
    direction: Literal["+Z", "-Z", "+X", "-X", "+Y", "-Y"] | None = None
    bodyIndex: int | None = Field(default=None, ge=0, le=4999)

    @model_validator(mode="after")
    def supplier_settings_complete(self):
        if self.process == "sheet_metal" and self.material == "POM":
            raise ValueError("钣金预检请选择金属材料。")
        if self.process == "cnc" and self.material not in {"6061", "304", "POM"}:
            raise ValueError("CNC 预检目前支持 6061、304 和 POM。")
        if self.process == "cnc" and self.reviewMode == "supplier" and any(getattr(self, key) is None for key in ("minToolDiameter", "minWall", "maxHoleRatio", "maxToolLength", "direction")):
            raise ValueError("厂家参数模式需要填写完整参数；未知时请使用通用预检。")
        if self.process == "cnc" and self.reviewMode == "supplier" and self.fluteLength and self.fluteLength > self.maxToolLength:
            raise ValueError("刃长不能超过刀具伸出长度。")
        return self


app = FastAPI(title="制前 · CNC 设计审查", docs_url=None, redoc_url=None)


class AnalysisFailure(Exception):
    def __init__(self, payload: dict):
        self.payload = payload


@app.exception_handler(AnalysisFailure)
async def analysis_failure_handler(request: Request, error: AnalysisFailure):
    return JSONResponse(status_code=422, content=error.payload)


class UploadLimitMiddleware:
    """Bound the HTTP body before multipart parsing can spool it to disk."""
    def __init__(self, application):
        self.application = application

    async def __call__(self, scope, receive, send):
        if scope["type"] != "http" or scope.get("method") != "POST":
            return await self.application(scope, receive, send)
        limit = MAX_UPLOAD + 64 * 1024  # allow bounded multipart field overhead
        headers = dict(scope.get("headers", []))
        try:
            length = int(headers.get(b"content-length", b"0"))
        except ValueError:
            return await JSONResponse(status_code=400, content={"detail": "请求长度无效。"})(scope, receive, send)
        if length > limit:
            return await JSONResponse(status_code=413, content={"detail": "文件超过 30 MB，请先简化模型。"})(scope, receive, send)
        received = 0

        async def bounded_receive():
            nonlocal received
            message = await receive()
            received += len(message.get("body", b""))
            if received > limit:
                raise HTTPException(413, "文件超过 30 MB，请先简化模型。")
            return message

        return await self.application(scope, bounded_receive, send)


app.add_middleware(UploadLimitMiddleware)


@app.middleware("http")
async def local_only(request: Request, call_next):
    # Reject cross-site browser requests to this loopback service.
    origin = request.headers.get("origin")
    if origin and origin != str(request.base_url).rstrip("/"):
        return JSONResponse(status_code=403, content={"detail": "请从本机审图页面发起请求。"})
    host = request.url.hostname
    if host not in {"localhost", "127.0.0.1", "::1", "testserver"}:
        return JSONResponse(status_code=403, content={"detail": "此版本仅供本机使用。"})
    response = await call_next(request)
    response.headers["X-Content-Type-Options"] = "nosniff"
    response.headers["Referrer-Policy"] = "no-referrer"
    response.headers["Cache-Control"] = "no-store" if request.url.path.startswith("/api") else "no-cache"
    return response


@app.get("/api/health")
async def health():
    # Batch review is a client-side sequence of independently isolated analyses.
    return {"ok": True, "ready": bool(NODE and ENGINE.exists()), "engine": "OpenCascade WASM", "mode": "local", "version": "0.7.0", "hostIntegration": "solidworks" if os.environ.get("ZHIQIAN_SW_PLUGIN") == "1" else "standalone", "pluginProtocol": 1, "taskPaneVersion": "0.11.0", "supportsSheetMetalReview": True, "supportsBodySelection": True, "supportsGeneralReview": True, "supportsBatchBodyReview": True, "supportsDirectionObservation": True, "supportsPrismaticPocketReview": True, "supportsCurvedSurfaceReview": True, "supportsManufacturingChecklist": True}


def example_items():
    manifest_path = EXAMPLES / "manifest.json"
    metadata = {}
    if manifest_path.exists():
        loaded = json.loads(manifest_path.read_text(encoding="utf-8"))
        metadata = {x["id"]: x for x in loaded} if isinstance(loaded, list) else loaded
    items = []
    for path in sorted(EXAMPLES.glob("*.step")):
        extra = metadata.get(path.stem, {})
        items.append({"id": path.stem, "name": extra.get("name", path.stem), "description": extra.get("description", "内置 STEP 检查样件")})
    return items


@app.get("/api/examples")
async def examples():
    return example_items()


def example_path(example_id: str) -> Path:
    if example_id not in {x["id"] for x in example_items()}:
        raise HTTPException(404, "未找到这个样件。")
    return EXAMPLES / f"{example_id}.step"


@app.get("/api/examples/{example_id}/download")
async def download_example(example_id: str):
    path = example_path(example_id)
    return FileResponse(path, filename=path.name, media_type="application/step")


async def run_analysis(path: Path, settings: Settings, file_name: str):
    if not NODE or not ENGINE.exists():
        raise HTTPException(503, "几何引擎未准备好，请先运行安装脚本。")
    async with analysis_lock:
        proc = await asyncio.create_subprocess_exec(
            NODE, str(ENGINE), str(path), json.dumps(settings.model_dump()),
            cwd=str(ROOT / "backend"), stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.PIPE,
            creationflags=0x08000000 if os.name == "nt" else 0,
        )
        try:
            stdout, stderr = await asyncio.wait_for(proc.communicate(), timeout=120)
        except (asyncio.TimeoutError, asyncio.CancelledError) as exc:
            proc.kill()
            await proc.communicate()
            if isinstance(exc, asyncio.CancelledError):
                raise
            raise HTTPException(422, "模型分析超过 120 秒，请简化模型后重试。") from exc
        if proc.returncode:
            diagnostic = stderr.decode("utf-8", errors="replace")
            log.warning("Geometry worker failed: %s", diagnostic[-2000:])
            structured = next((line.removeprefix("ANALYSIS_ERROR_JSON:") for line in reversed(diagnostic.splitlines()) if line.startswith("ANALYSIS_ERROR_JSON:")), None)
            if structured:
                try:
                    error = json.loads(structured)
                    if not isinstance(error, dict):
                        raise ValueError("Invalid geometry error payload")
                    payload = {"detail": str(error.get("message") or "几何分析失败。")[:1000], "code": str(error.get("code") or "ANALYSIS_FAILED")}
                    if isinstance(error.get("bodyCount"), int):
                        payload["bodyCount"] = error["bodyCount"]
                    if isinstance(error.get("bodies"), list):
                        payload["bodies"] = error["bodies"]
                except (ValueError, TypeError):
                    payload = None
                if payload:
                    raise AnalysisFailure(payload)
            explanation = next((line[:400] for line in diagnostic.splitlines() if line.startswith("分析失败：")), None)
            raise HTTPException(422, explanation or "无法分析这个 STEP 文件。请确认它包含完整实体，并重新导出后重试。")
        try:
            result = json.loads(stdout)
        except (ValueError, UnicodeError) as exc:
            log.error("Invalid worker response")
            raise HTTPException(500, "几何引擎返回了无效结果。") from exc
        if result.get("error"):
            raise HTTPException(422, "模型解析失败，请重新导出完整实体 STEP 文件。")
        result["fileName"] = Path(file_name.replace("\\", "/")).name
        result["requestedSettings"] = settings.model_dump()
        result.setdefault("settings", settings.model_dump())
        return result


@app.post("/api/analyze")
async def analyze(file: UploadFile = File(...), settings: str = Form("{}")):
    try:
        options = Settings.model_validate_json(settings)
    except ValidationError as exc:
        raise HTTPException(422, "检测参数无效。厂家能力未知时请选择通用预检；厂家参数模式需填写完整参数及正确数值范围。") from exc
    name = file.filename or "part.step"
    if Path(name).suffix.lower() not in {".step", ".stp"}:
        raise HTTPException(415, "首版支持 STEP/STP 实体模型，请在 CAD 中导出为 STEP。")
    with tempfile.TemporaryDirectory(prefix="cnc-review-") as temporary:
        path = Path(temporary) / "part.step"
        size = 0
        first = b""
        try:
            with path.open("wb") as output:
                while chunk := await file.read(1024 * 1024):
                    if not first:
                        first = chunk[:4096]
                    size += len(chunk)
                    if size > MAX_UPLOAD:
                        raise HTTPException(413, "文件超过 30 MB，请先简化模型。")
                    output.write(chunk)
        finally:
            await file.close()
        if not size or b"ISO-10303-21" not in first.upper():
            raise HTTPException(422, "文件不是可读取的 STEP 文本格式，请从 CAD 重新导出。")
        return await run_analysis(path, options, name)


@app.post("/api/examples/{example_id}/analyze")
async def analyze_example(example_id: str, settings: Settings):
    path = example_path(example_id)
    return await run_analysis(path, settings, path.name)


app.mount("/", StaticFiles(directory=ROOT / "web", html=True), name="web")


if __name__ == "__main__":
    import uvicorn
    port = int(os.environ.get("CNC_REVIEW_PORT", "8766"))
    if not 1024 <= port <= 65535:
        raise ValueError("CNC_REVIEW_PORT must be between 1024 and 65535")
    uvicorn.run(app, host="127.0.0.1", port=port, log_level="info")
