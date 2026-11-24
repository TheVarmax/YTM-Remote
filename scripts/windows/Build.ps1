param(
    [ValidateSet('Server', 'Package', 'Installer')][string]$Target = 'Installer',
    [string]$Iscc = $env:YTMR_ISCC
)

$ErrorActionPreference = 'Stop'
$root = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
Push-Location -LiteralPath $root
try {
    function Invoke-BuildTool([string]$File, [string[]]$Arguments) {
        & $File @Arguments
        if ($LASTEXITCODE -ne 0) { throw "$File exited with code $LASTEXITCODE" }
    }

    $version = (Get-Content -Raw package.json | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw 'package.json must contain a numeric Windows release version.' }
    $node = (Get-Command node.exe -CommandType Application | Select-Object -First 1).Source
    $nodeVersion = & $node -p 'process.version'
    if ($nodeVersion -notmatch '^v24\.') { throw 'Install Node.js 24 LTS x64 to build YTM Remote.' }
    if ((& $node -p 'process.arch') -ne 'x64') { throw 'The Windows package requires x64 Node.js.' }
    $esbuild = Join-Path $root 'node_modules/@esbuild/win32-x64/esbuild.exe'
    if (-not (Test-Path -LiteralPath $esbuild)) { throw 'Run npm ci first.' }

    if ($Target -ne 'Server') {
        Invoke-BuildTool 'npm.cmd' @('ls', '--depth=0')
        Invoke-BuildTool 'npm.cmd' @('run', 'check')
        Invoke-BuildTool 'npm.cmd' @('run', 'build:web')
    }

    $dist = Join-Path $root 'dist'
    New-Item -ItemType Directory -Force $dist | Out-Null
    $versionModule = Join-Path $dist 'build-version.js'
    Set-Content -Encoding Ascii -LiteralPath $versionModule -Value "export const __APP_VERSION__ = '$version';"
    Invoke-BuildTool $esbuild @('src/server/main.ts', '--outfile=dist/server.cjs', '--bundle', '--platform=node',
        '--target=node24', '--format=cjs', '--legal-comments=external', '--external:bufferutil',
        '--external:utf-8-validate', '--log-level=warning', "--inject:$versionModule", '--metafile=dist/server-meta.json')
    if ($Target -eq 'Server') { return }

    $stage = Join-Path $dist 'windows-stage'
    $release = Join-Path $root 'release/YTMRemote'
    $shell = Join-Path $root 'desktop/YtmRemote.Shell/YtmRemote.Shell.csproj'
    Invoke-BuildTool 'dotnet.exe' @('publish', $shell, '-c', 'Release', '-o', $stage, "-p:Version=$version", '--nologo')
    $serverDir = Join-Path $stage 'server'
    New-Item -ItemType Directory -Force $serverDir | Out-Null
    $server = Join-Path $serverDir 'ytm-remote-server.exe'
    $blob = Join-Path $dist 'sea-prep.blob'
    $seaConfig = Join-Path $dist 'sea-config.json'
    @{
        main = (Join-Path $dist 'server.cjs')
        output = $blob
        disableExperimentalSEAWarning = $true
        execArgvExtension = 'none'
    } | ConvertTo-Json | Set-Content -Encoding utf8NoBOM -LiteralPath $seaConfig
    Invoke-BuildTool $node @('--experimental-sea-config', $seaConfig)
    Copy-Item -LiteralPath $node -Destination $server -Force
    & (Join-Path $PSScriptRoot 'InjectSea.ps1') -Executable $server -Blob $blob
    $actualVersion = & $server --version
    if ($LASTEXITCODE -ne 0 -or $actualVersion -ne $version) { throw 'The packaged SEA bridge did not report the application version.' }

    $signCertificate = $env:YTMR_SIGN_CERT_SHA1
    if ($signCertificate) {
        if ($signCertificate -notmatch '^[a-fA-F0-9]{40}$') { throw 'YTMR_SIGN_CERT_SHA1 must be a certificate thumbprint.' }
        $signTool = $env:YTMR_SIGNTOOL
        if (-not $signTool) {
            $signTool = (Get-Command signtool.exe -ErrorAction SilentlyContinue | Select-Object -First 1).Source
        }
        if (-not $signTool -or -not (Test-Path -LiteralPath $signTool -PathType Leaf)) {
            throw 'Set YTMR_SIGNTOOL to the Windows SDK signtool.exe path.'
        }
        $signArguments = @('sign', '/sha1', $signCertificate, '/fd', 'SHA256', '/tr', 'http://timestamp.digicert.com', '/td', 'SHA256')
        foreach ($binary in @($server, (Join-Path $stage 'YTM Remote.exe'))) {
            Invoke-BuildTool $signTool ($signArguments + @($binary))
        }
    }

    # Stage into a new directory so stale assets from a previous build are never released.
    $resolvedStage = (Resolve-Path -LiteralPath $stage).Path
    if (-not $resolvedStage.StartsWith($dist + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Unexpected Windows staging path.'
    }
    $web = Join-Path $stage 'web'
    if (Test-Path -LiteralPath $web) {
        $resolvedWeb = (Resolve-Path -LiteralPath $web).Path
        if (-not $resolvedWeb.StartsWith($resolvedStage + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Unexpected web staging path.'
        }
        Remove-Item -LiteralPath $resolvedWeb -Recurse -Force
    }
    Copy-Item -LiteralPath (Join-Path $dist 'web') -Destination $web -Recurse
    Copy-Item -LiteralPath (Join-Path $dist 'server.cjs.LEGAL.txt') -Destination (Join-Path $stage 'THIRD_PARTY_LICENSES.txt')
    $licenses = Join-Path $stage 'licenses'
    $nodeNotice = Join-Path $PSScriptRoot "licenses/Node-$nodeVersion.txt"
    if (-not (Test-Path -LiteralPath $nodeNotice)) {
        $nodeNotice = Join-Path $dist "Node-$nodeVersion.txt"
        Invoke-WebRequest "https://raw.githubusercontent.com/nodejs/node/$nodeVersion/LICENSE" -OutFile $nodeNotice
    }
    Copy-Item -LiteralPath $nodeNotice -Destination (Join-Path $licenses 'Node.js.txt')
    Copy-Item -LiteralPath (Join-Path $web '.vite/license.md') -Destination (Join-Path $licenses 'web.md')
    $serverPackages = (Get-Content -Raw 'dist/server-meta.json' | ConvertFrom-Json).inputs.PSObject.Properties.Name |
        ForEach-Object { if ($_ -match '^(?:.*[\\/])?node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+') { $Matches[0] } } |
        Sort-Object -Unique
    $serverNotices = Join-Path $licenses 'server-dependencies.txt'
    Set-Content -LiteralPath $serverNotices -Encoding utf8 -Value 'Notices for dependencies bundled in the server.'
    foreach ($directory in $serverPackages) {
        $notices = Get-ChildItem -LiteralPath $directory -File |
            Where-Object Name -Match '^(LICEN[CS]E|COPYING|NOTICE)([._-].*)?$'
        foreach ($notice in $notices) {
            Add-Content -LiteralPath $serverNotices -Encoding utf8 -Value "$directory/$($notice.Name)"
            Add-Content -LiteralPath $serverNotices -Encoding utf8 -Value (Get-Content -LiteralPath $notice.FullName -Raw)
        }
    }
    Copy-Item -LiteralPath (Join-Path $root 'README.md') -Destination $stage
    if (Test-Path -LiteralPath $release) {
        $resolvedRelease = (Resolve-Path -LiteralPath $release).Path
        if (-not $resolvedRelease.StartsWith((Join-Path $root 'release') + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Unexpected Windows release path.'
        }
        Remove-Item -LiteralPath $resolvedRelease -Recurse -Force
    }
    New-Item -ItemType Directory -Force (Split-Path -Parent $release) | Out-Null
    Copy-Item -LiteralPath $stage -Destination $release -Recurse
    Write-Host "Release: $release"
    if ($Target -eq 'Package') { return }

    if (-not $Iscc) {
        $command = Get-Command ISCC.exe -ErrorAction SilentlyContinue | Select-Object -First 1
        if ($command) { $Iscc = $command.Source }
        else {
            $Iscc = @($env:ProgramFiles, ${env:ProgramFiles(x86)}, $env:LOCALAPPDATA) |
                Where-Object { $_ } |
                ForEach-Object { Join-Path $_ 'Inno Setup 7/ISCC.exe'; Join-Path $_ 'Programs/Inno Setup 7/ISCC.exe' } |
                Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
        }
    }
    if (-not $Iscc -or -not (Test-Path -LiteralPath $Iscc)) { throw 'Install Inno Setup 7 or set YTMR_ISCC to ISCC.exe.' }
    $installerArgs = @('/Qp', "/DAppVersion=$version")
    if ($signCertificate) {
        $signCommand = '$q' + $signTool + '$q ' + ($signArguments -join ' ') + ' $f'
        $installerArgs += @('/DSignedBuild', ('/Sytmrelease=' + $signCommand))
    }
    Invoke-BuildTool $Iscc ($installerArgs + @((Join-Path $PSScriptRoot 'YtmRemote.iss')))

    $installerName = "YTM-Remote-$version-Setup-x64.exe"
    $installer = Join-Path (Split-Path -Parent $release) $installerName
    $hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash.ToLowerInvariant()
    Set-Content -LiteralPath "$installer.sha256" -Encoding Ascii -Value "$hash  $installerName"
}
finally { Pop-Location }
