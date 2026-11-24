# Run with PowerShell 7 from a Windows desktop session after npm run package.
param(
    [string]$ReleasePath = (Join-Path $PSScriptRoot '../release/YTMRemote'),
    [switch]$LiveCompanion,
    [switch]$RequireDashboard,
    [switch]$BridgeOnly
)
$ErrorActionPreference = 'Stop'
$work = Join-Path ([IO.Path]::GetTempPath()) "YTM Remote тест $([Guid]::NewGuid().ToString('N'))"
New-Item -ItemType Directory -Path $work | Out-Null
$app = Join-Path $work 'Portable copy'
Copy-Item -LiteralPath (Resolve-Path -LiteralPath $ReleasePath).Path -Destination $app -Recurse
$launcher = Join-Path $app 'YTM Remote.exe'
$exe = Join-Path $app 'server/ytm-remote-server.exe'
$profile = Join-Path $work 'Test profile'
$liveToken = Join-Path $profile 'companion-token.dpapi'
$controlToken = [Guid]::NewGuid().ToString('N')
$listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Any, 0)
$listener.ExclusiveAddressUse = $true
$listener.Start()
$requestedPort = $listener.LocalEndpoint.Port
$bridge = $null
$shell = $null
$socket = $null

function Assert($Condition, [string]$Message) {
    if (-not $Condition) { throw $Message }
}

function Start-Portable([string]$File, [string]$Arguments = '', [switch]$ManagedBridge) {
    $start = [Diagnostics.ProcessStartInfo]::new($File, $Arguments)
    $start.WorkingDirectory = $work
    $start.UseShellExecute = $false
    $start.CreateNoWindow = $true
    $start.Environment['Path'] = Join-Path $env:SystemRoot 'System32'
    $start.Environment['YTMR_DATA_DIR'] = $profile
    $start.Environment['YTMR_PORT'] = [string]$requestedPort
    if ($ManagedBridge) {
        $start.RedirectStandardInput = $true
        $start.RedirectStandardOutput = $true
        $start.Environment['YTMR_MANAGED'] = '1'
        $start.Environment['YTMR_APP_EXE'] = $launcher
        $start.Environment['YTMR_WEB_ROOT'] = Join-Path $app 'web'
        $start.Environment['YTMR_CONTROL_TOKEN'] = $controlToken
    }
    return [Diagnostics.Process]::Start($start)
}

function Receive-Socket($Socket, $Cancellation) {
    $bytes = [byte[]]::new(65536)
    $data = [IO.MemoryStream]::new()
    try {
        do {
            $frame = $Socket.ReceiveAsync([ArraySegment[byte]]::new($bytes), $Cancellation).GetAwaiter().GetResult()
            $data.Write($bytes, 0, $frame.Count)
        } while (-not $frame.EndOfMessage)
        return [Text.Encoding]::UTF8.GetString($data.ToArray())
    } finally { $data.Dispose() }
}

function Wait-ForShellBridge([int]$PreviousPid = 0) {
    $control = Join-Path $profile 'runtime/control-app.json'
    $wait = [Diagnostics.Stopwatch]::StartNew()
    while ($wait.Elapsed.TotalSeconds -lt 22) {
        if ($shell.HasExited) { throw "Windows shell exited early ($($shell.ExitCode))." }
        if (Test-Path -LiteralPath $control) {
            $candidate = Get-Content -LiteralPath $control -Raw | ConvertFrom-Json
            if ($candidate.pid -ne $PreviousPid) {
                $ps = Get-Process -Id $candidate.pid -ErrorAction SilentlyContinue
                if ($ps -and $ps.Path -eq $exe) {
                    $health = Invoke-RestMethod "http://127.0.0.1:$($candidate.port)/api/health" -NoProxy -TimeoutSec 4
                    Assert ($health.app -eq 'ytm-remote') 'Shell started the wrong HTTP server.'
                    return $candidate
                }
            }
        }
        Start-Sleep -Milliseconds 200
    }
    throw "Windows shell did not bring the bridge up. Logs are in $profile/runtime/logs."
}

try {
    $bridge = Start-Portable $exe -ManagedBridge
    $deadline = [Diagnostics.Stopwatch]::StartNew()
    do {
        $line = $bridge.StandardOutput.ReadLineAsync().WaitAsync([TimeSpan]::FromSeconds(10)).GetAwaiter().GetResult()
        if ($null -eq $line) { throw 'SEA bridge exited before readiness.' }
        if ($line.StartsWith('@@ytmr ')) { $event = $line.Substring(7) | ConvertFrom-Json }
    } until ($event.event -eq 'ready' -or $deadline.Elapsed.TotalSeconds -gt 15)
    Assert ($event.event -eq 'ready' -and $event.port -gt $requestedPort) 'SEA bridge did not choose a fallback port.'

    $url = "http://127.0.0.1:$($event.port)"
    $admin = @{ 'X-Control-Token' = $controlToken; Origin = $url }
    $health = Invoke-RestMethod "$url/api/health" -NoProxy -TimeoutSec 4
    Assert ($health.app -eq 'ytm-remote' -and $health.version -eq $event.version) 'Unexpected SEA health response.'
    $mobile = Invoke-WebRequest "$url/" -NoProxy -TimeoutSec 4
    Assert ($mobile.Content -match '/assets/[^"]+\.js') 'Mobile HTML or asset references are missing.'
    $asset = Invoke-WebRequest ($url + $Matches[0]) -NoProxy -TimeoutSec 4
    Assert ($asset.StatusCode -eq 200) 'The packaged mobile JavaScript could not be served.'
    $desktop = Invoke-WebRequest "$url/desktop" -Headers $admin -NoProxy -TimeoutSec 4
    Assert ($desktop.Content -match '/assets/desktop-') 'Desktop dashboard assets are missing.'
    $denied = Invoke-WebRequest "$url/api/admin/status" -NoProxy -TimeoutSec 4 -SkipHttpErrorCheck
    Assert ($denied.StatusCode -eq 404) 'The managed admin API accepted a request without the native credential.'
    $requestArgs = @{
        Method = 'Post'; Headers = @{ Origin = $url }; NoProxy = $true
        ContentType = 'application/json'; TimeoutSec = 10
    }
    $request = Invoke-RestMethod "$url/api/pair/request" @requestArgs -Body '{"name":"Production smoke phone"}'
    $status = Invoke-RestMethod "$url/api/admin/status" -Headers $admin -NoProxy -TimeoutSec 15
    $pair = $status.pairingRequests | Where-Object shortCode -eq $request.shortCode
    Assert ($pair -and -not $status.settings.searchEnabled) 'Pairing code or default search setting was unexpected.'
    $adminArgs = $requestArgs.Clone()
    $adminArgs.Headers = $admin
    $null = Invoke-RestMethod "$url/api/admin/pairing/$($pair.id)" @adminArgs -Body '{"approve":true}'
    $session = [Microsoft.PowerShell.Commands.WebRequestSession]::new()
    $approved = Invoke-RestMethod "$url/api/pair/poll" @requestArgs -Body (@{ requestId = $request.requestId } | ConvertTo-Json) -WebSession $session
    Assert ($approved.state -eq 'approved') 'The production bridge did not issue a device session.'

    $socket = [Net.WebSockets.ClientWebSocket]::new()
    $socket.Options.Cookies = $session.Cookies
    $socket.Options.SetRequestHeader('Origin', $url)
    $cancel = [Threading.CancellationTokenSource]::new([TimeSpan]::FromSeconds(10))
    try {
        $null = $socket.ConnectAsync("ws://127.0.0.1:$($event.port)/socket.io/?EIO=4&transport=websocket", $cancel.Token).GetAwaiter().GetResult()
        Assert ((Receive-Socket $socket $cancel.Token).StartsWith('0{')) 'Missing Engine.IO handshake.'
        $null = $socket.SendAsync([ArraySegment[byte]]::new([Text.Encoding]::ASCII.GetBytes('40')),
            [Net.WebSockets.WebSocketMessageType]::Text, $true, $cancel.Token).GetAwaiter().GetResult()
        Assert ((Receive-Socket $socket $cancel.Token).StartsWith('40')) 'Socket.IO did not accept the device cookie.'
        $hello = Receive-Socket $socket $cancel.Token
        Assert ($hello.StartsWith('42["hello",') -and $hello.Contains('"search":false')) 'Socket.IO session did not receive expected state.'
    } finally { $cancel.Dispose() }
    $socket.Dispose()
    $socket = $null
    $null = Invoke-RestMethod "$url/api/admin/devices/revoke-all" @adminArgs -Body '{}'
    $status = Invoke-RestMethod "$url/api/admin/status" -Headers $admin -NoProxy -TimeoutSec 15
    Assert ($status.devices.Count -eq 0) 'The paired phone remained after revocation.'
    $bridge.StandardInput.Close()
    Assert ($bridge.WaitForExit(7000) -and $bridge.ExitCode -eq 0) 'The SEA bridge did not exit after parent stdin closed.'
    Write-Host 'PASS: SEA startup, port fallback, packaged pages and assets, admin authentication, pairing, Socket.IO, revocation and shutdown.'

    if ($BridgeOnly) { return }

    if ($LiveCompanion) {
        Copy-Item -LiteralPath (Join-Path $env:APPDATA 'YTMRemote/companion-token.dpapi') -Destination $liveToken
    }
    $shell = Start-Portable $launcher
    $first = Wait-ForShellBridge
    if ($RequireDashboard) {
        $wait = [Diagnostics.Stopwatch]::StartNew()
        $shellLog = Join-Path $profile 'runtime/logs/shell.log'
        do {
            $rendered = Select-String -LiteralPath $shellLog -Pattern 'Desktop dashboard loaded' -Quiet
            if ($rendered) { break }
            Start-Sleep -Milliseconds 400
        } until ($wait.Elapsed.TotalSeconds -ge 20)
        Assert $rendered "WebView2 did not load the dashboard. See $shellLog."
        Write-Host 'PASS: WebView2 loaded the restricted desktop dashboard.'
    }
    if ($LiveCompanion) {
        $wait = [Diagnostics.Stopwatch]::StartNew()
        $bridgeLog = Join-Path $profile 'runtime/logs/bridge.log'
        do {
            $connected = Select-String -LiteralPath $bridgeLog -Pattern '\[companion\].*status.* connected' -Quiet
            if ($connected) { break }
            Start-Sleep -Milliseconds 400
        } until ($wait.Elapsed.TotalSeconds -ge 15)
        Assert $connected "Live YTMDesktop connection did not reach connected. See $bridgeLog."
        Write-Host 'PASS: native Windows DPAPI and live YTMDesktop Companion connection.'
    }
    $second = Start-Portable $launcher
    try { Assert ($second.WaitForExit(6000) -and $second.ExitCode -eq 0) 'The second shell instance did not hand off to the first.' }
    finally { $second.Dispose() }
    $ownedChild = Get-Process -Id $first.pid -ErrorAction Stop
    Assert ($ownedChild.Path -eq $exe) 'The bridge PID did not belong to this isolated smoke test.'
    $ownedChild.Kill()
    $restarted = Wait-ForShellBridge $first.pid
    $quit = Start-Portable $launcher '--shutdown'
    try { Assert ($quit.WaitForExit(16000) -and $quit.ExitCode -eq 0) 'Graceful shell shutdown command failed.' }
    finally { $quit.Dispose() }
    Assert ($shell.WaitForExit(5000) -and -not (Get-Process -Id $restarted.pid -ErrorAction SilentlyContinue)) 'A shell or bridge process remained after shutdown.'
    Write-Host 'PASS: shell start, second instance handoff, unexpected bridge restart, and graceful full exit.'
} finally {
    $listener.Stop()
    if ($socket) { $socket.Dispose() }
    if ($bridge -and -not $bridge.HasExited) { $bridge.StandardInput.Close(); $null = $bridge.WaitForExit(7000) }
    if ($shell -and -not $shell.HasExited) {
        $quit = Start-Portable $launcher '--shutdown'
        try { $null = $quit.WaitForExit(16000) } finally { $quit.Dispose() }
    }
    if ($bridge) { $bridge.Dispose() }
    if ($shell) { $shell.Dispose() }
    if ($LiveCompanion) { Remove-Item -LiteralPath $liveToken -Force -ErrorAction SilentlyContinue }
    Write-Host "Smoke test directory: $work"
}
