$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw '请先安装 Node.js 22 或更新版本。'
}
python -c "import fastapi, uvicorn, multipart"
if ($LASTEXITCODE -ne 0) {
    throw '请先运行 python -m pip install -r requirements.txt'
}
python launcher.py
if ($LASTEXITCODE -ne 0) { throw '启动失败，请查看上方提示。' }
