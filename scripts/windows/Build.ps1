param(
    [ValidateSet('Package', 'Installer')][string]$Target = 'Installer',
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

    Invoke-BuildTool 'npm.cmd' @('ls', '--depth=0')
    Invoke-BuildTool 'npm.cmd' @('run', 'check')
    Invoke-BuildTool 'npm.cmd' @('run', 'build:web')

    # Electron app: bundled main process + web UI + Electron runtime (renamed, icon, fuses) in release/YTMRemote.
    $release = Join-Path $root 'release/YTMRemote'
    Invoke-BuildTool $node @('scripts/build-electron.mjs', '--release')
    Invoke-BuildTool $node @((Join-Path $PSScriptRoot 'package-electron.mjs'))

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
        Invoke-BuildTool $signTool ($signArguments + @((Join-Path $release 'YTM Remote.exe')))
    }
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
