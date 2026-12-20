[CmdletBinding()]
param(
  [string]$TargetDir = (Join-Path $env:USERPROFILE '.gemini\config\plugins'),
  [string]$Repo = 'thunderning/antigravity-pm-kit',
  [string]$Branch = 'main',
  [switch]$SkipGate,
  [switch]$SkipTests
)

$ErrorActionPreference = 'Stop'

function Write-Step([string]$msg) {
  Write-Host "==> $msg" -ForegroundColor Cyan
}

if (-not (Get-Command node -ErrorAction SilentlyContinue) -or -not (Get-Command npm -ErrorAction SilentlyContinue)) {
  throw '未检测到 Node.js / npm。请先安装 Node.js 20+（https://nodejs.org/）后重新运行。'
}

$tempDir = $null
try {
  $sourceRoot = $null
  if ($PSScriptRoot -and (Test-Path (Join-Path $PSScriptRoot 'plugins\pm-task-board\plugin.json'))) {
    $sourceRoot = $PSScriptRoot
    Write-Step "使用本地仓库目录安装：$sourceRoot"
  } else {
    $tempDir = Join-Path ([System.IO.Path]::GetTempPath()) ("agy-pm-kit-" + [System.Guid]::NewGuid().ToString('N').Substring(0, 8))
    New-Item -ItemType Directory -Path $tempDir | Out-Null
    $zipPath = Join-Path $tempDir 'repo.zip'
    $zipUrl = "https://github.com/$Repo/archive/refs/heads/$Branch.zip"
    Write-Step "下载 $zipUrl ..."
    Invoke-WebRequest -UseBasicParsing -Uri $zipUrl -OutFile $zipPath
    Expand-Archive -Path $zipPath -DestinationPath $tempDir -Force
    $extracted = Get-ChildItem -Path $tempDir -Directory | Select-Object -First 1
    if (-not $extracted -or -not (Test-Path (Join-Path $extracted.FullName 'plugins\pm-task-board\plugin.json'))) {
      throw '下载包结构异常，未找到 plugins/pm-task-board/plugin.json。'
    }
    $sourceRoot = $extracted.FullName
  }

  New-Item -ItemType Directory -Path $TargetDir -Force | Out-Null

  # 1. Install pm-task-board (preserves ~/.gemini/config/plugin-data/pm-task-board)
  $boardDst = Join-Path $TargetDir 'pm-task-board'
  Write-Step "安装 pm-task-board -> $boardDst"
  if (Test-Path $boardDst) {
    Remove-Item -Recurse -Force $boardDst
  }
  Copy-Item -Recurse -Force (Join-Path $sourceRoot 'plugins\pm-task-board') $boardDst

  Push-Location $boardDst
  try {
    Write-Step '安装依赖并构建 pm-task-board (npm ci && npm run build)...'
    npm ci --no-audit --no-fund
    if ($LASTEXITCODE -ne 0) { throw "npm ci 失败 (exit $LASTEXITCODE)" }
    npm run build
    if ($LASTEXITCODE -ne 0) { throw "npm run build 失败 (exit $LASTEXITCODE)" }
    if (-not $SkipTests) {
      Write-Step '运行自检单测 (npm test)...'
      npm test
      if ($LASTEXITCODE -ne 0) { throw "npm test 失败 (exit $LASTEXITCODE)" }
    }
  } finally {
    Pop-Location
  }

  # 2. Install pm-codex-gate unless skipped
  if (-not $SkipGate) {
    $gateDst = Join-Path $TargetDir 'pm-codex-gate'
    Write-Step "安装 pm-codex-gate -> $gateDst"
    if (Test-Path $gateDst) {
      Remove-Item -Recurse -Force $gateDst
    }
    Copy-Item -Recurse -Force (Join-Path $sourceRoot 'plugins\pm-codex-gate') $gateDst
  }

  Write-Host ''
  Write-Host '安装完成！' -ForegroundColor Green
  Write-Host "  插件目录: $TargetDir"
  Write-Host '  数据目录: ~/.gemini/config/plugin-data/pm-task-board (升级不会覆盖已有任务)'
  Write-Host ''
  Write-Host '接下来：'
  Write-Host '  1. 重启 Antigravity App（若此前已安装，在 Plugins -> Installed -> pm-task-board -> MCP 重载服务即可）。'
  Write-Host '  2. 在 Plugins 确认 pm-task-board 与 pm-codex-gate 已启用。'
  Write-Host '  3. 在任意对话说“打开任务看板”或从右侧辅助栏 + 菜单打开 PM Task Board。'
} finally {
  if ($tempDir -and (Test-Path $tempDir)) {
    Remove-Item -Recurse -Force $tempDir -ErrorAction SilentlyContinue
  }
}
