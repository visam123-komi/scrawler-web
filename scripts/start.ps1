param(
    [switch]$SkipInstall,
    [switch]$Help
)

if ($Help -or $args -contains "--help" -or $args -contains "-h") {
    Write-Host "Cara pakai:"
    Write-Host "  npm.cmd run start:all"
    Write-Host "  npm.cmd run start:all -- -SkipInstall"
    exit 0
}

$ErrorActionPreference = "Stop"
$scrawlerRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
Set-Location $scrawlerRoot

function Import-DotEnv {
    param([string]$Path)

    if (-not (Test-Path $Path)) {
        Copy-Item (Join-Path $scrawlerRoot ".env.example") $Path
    }

    foreach ($line in Get-Content $Path) {
        $trimmed = $line.Trim()
        if (-not $trimmed -or $trimmed.StartsWith("#")) {
            continue
        }
        $separator = $trimmed.IndexOf("=")
        if ($separator -lt 1) {
            continue
        }
        $name = $trimmed.Substring(0, $separator).Trim()
        $value = $trimmed.Substring($separator + 1).Trim().Trim('"').Trim("'")
        [Environment]::SetEnvironmentVariable($name, $value, "Process")
    }
}

Import-DotEnv (Join-Path $scrawlerRoot ".env")

$scrapyRootValue = [Environment]::GetEnvironmentVariable("SCRAPY_MIAW_REPOSITORY", "Process")
if (-not $scrapyRootValue) {
    $scrapyRootValue = Join-Path (Split-Path $scrawlerRoot -Parent) "scrapy-2.20.0"
}
$scrapyRoot = Resolve-Path $scrapyRootValue -ErrorAction Stop

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw "Node.js tidak ditemukan pada PATH."
}
if (-not (Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
    throw "npm tidak ditemukan pada PATH."
}

$venvPython = Join-Path $scrapyRoot ".venv\Scripts\python.exe"
if (-not (Test-Path $venvPython)) {
    $venvCreated = $false
    if (Get-Command py -ErrorAction SilentlyContinue) {
        & py -3.11 -m venv (Join-Path $scrapyRoot ".venv")
        if ($LASTEXITCODE -eq 0) {
            $venvCreated = $true
        }
    } elseif (Get-Command python -ErrorAction SilentlyContinue) {
        & python -m venv (Join-Path $scrapyRoot ".venv")
        if ($LASTEXITCODE -eq 0) {
            $venvCreated = $true
        }
    }

    if (-not $venvCreated -and (Get-Command python -ErrorAction SilentlyContinue)) {
        & python -m venv (Join-Path $scrapyRoot ".venv")
        if ($LASTEXITCODE -eq 0) {
            $venvCreated = $true
        }
    }

    if (-not $venvCreated) {
        throw "Python 3.11 atau lebih baru tidak ditemukan pada PATH."
    }
    $venvPython = Join-Path $scrapyRoot ".venv\Scripts\python.exe"
}

if (-not (Test-Path $venvPython)) {
    throw "Virtual environment Python Scrapy tidak dapat dibuat."
}

if (-not $SkipInstall) {
    & npm.cmd install
    if ($LASTEXITCODE -ne 0) {
        throw "npm install gagal."
    }
    & $venvPython -m pip install --upgrade pip
    & $venvPython -m pip install -e $scrapyRoot
    if ($LASTEXITCODE -ne 0) {
        throw "Pemasangan Scrapy Miaw gagal."
    }
}

[Environment]::SetEnvironmentVariable(
    "SCRAPY_MIAW_REPOSITORY",
    $scrapyRoot.Path,
    "Process"
)
[Environment]::SetEnvironmentVariable(
    "SCRAPY_MIAW_PYTHON",
    $venvPython,
    "Process"
)

$browserJob = Start-Job -ScriptBlock {
    Start-Sleep -Seconds 4
    Start-Process "http://localhost:5173"
}

try {
    & npm.cmd run dev
    if ($LASTEXITCODE -ne 0) {
        throw "API atau frontend gagal dimulai."
    }
} finally {
    Remove-Job $browserJob -Force -ErrorAction SilentlyContinue
}
