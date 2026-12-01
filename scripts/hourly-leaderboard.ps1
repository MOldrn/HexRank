param(
    [switch]$ConfigureCredential,
    [switch]$Register,
    [switch]$UploadSaved,
    [switch]$RegisterBackfill,
    [switch]$MatchHistoryBackfill
)

$ErrorActionPreference = 'Stop'
$credentialKey = 'HKCU:\Software\HexRank'
$taskName = 'HexRank hourly leaderboard'
$project = Split-Path -Parent $PSScriptRoot

if ($ConfigureCredential) {
    $credential = Read-Host 'Private Site service token' -AsSecureString
    if (!$credential.Length) { throw 'No service token entered' }
    New-Item -Path $credentialKey -Force | Out-Null
    Set-ItemProperty -Path $credentialKey -Name 'SiteServiceCredential' -Value ($credential | ConvertFrom-SecureString)
    Write-Output 'Saved the service credential encrypted for this Windows user.'
    return
}

if ($Register -or $RegisterBackfill) {
    if (!(Get-ItemPropertyValue -Path $credentialKey -Name 'SiteServiceCredential')) {
        throw 'Configure the private Site service credential before registering the task'
    }
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $arguments = '-NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $PSCommandPath + '"'
    $now = Get-Date
    if ($RegisterBackfill) {
        $taskName = 'HexRank match history backfill'
        $arguments += ' -MatchHistoryBackfill'
        $start = $now.Date.AddHours($now.Hour).AddMinutes(8)
        while ($start -le $now) { $start = $start.AddMinutes(20) }
        $trigger = New-ScheduledTaskTrigger -Once -At $start -RepetitionInterval (New-TimeSpan -Minutes 20)
    } else {
        $trigger = New-ScheduledTaskTrigger -Once -At $now.Date.AddHours($now.Hour + 1) -RepetitionInterval (New-TimeSpan -Hours 1)
    }
    $action = New-ScheduledTaskAction -Execute (Join-Path $PSHOME 'powershell.exe') -Argument $arguments -WorkingDirectory $project
    $principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive
    $executionLimit = if ($RegisterBackfill) { [TimeSpan]::Zero } else { New-TimeSpan -Minutes 12 }
    $settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit $executionLimit -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $taskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
    Get-ScheduledTaskInfo -TaskName $taskName | Select-Object TaskName, NextRunTime
    return
}

$logFolder = Join-Path $env:LOCALAPPDATA 'HexRank'
New-Item -Path $logFolder -ItemType Directory -Force | Out-Null
$logName = if ($MatchHistoryBackfill) { 'match-history-backfill.log' } else { 'hourly-leaderboard.log' }
$log = Join-Path $logFolder $logName
try {
    $node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
    if (!$node) {
        $node = Join-Path $env:ProgramFiles 'nodejs\node.exe'
        if (!(Test-Path -LiteralPath $node -PathType Leaf)) { throw 'Node.js is unavailable to this Windows account.' }
    }
    $secret = Get-ItemPropertyValue -Path $credentialKey -Name 'SiteServiceCredential' | ConvertTo-SecureString
    $token = [PSCredential]::new('HexRank', $secret).GetNetworkCredential().Password
} catch {
    "$(Get-Date -Format o) Startup failed: $($_.Exception.Message)" | Out-File -LiteralPath $log -Append -Encoding utf8
    exit 1
}
$collectorLock = [System.Threading.Mutex]::new($false, 'Local\HexRankColonistCollector')
function Enter-Collector([TimeSpan]$timeout) {
    try { return $collectorLock.WaitOne($timeout) }
    catch [System.Threading.AbandonedMutexException] { return $true }
}

if ($MatchHistoryBackfill) {
    $collector = Join-Path $PSScriptRoot 'collect-match-history.mjs'
    $cooldownFile = Join-Path $project 'data/.capture-history-cooldown.json'
    $baseStatus = Join-Path $project 'data/.capture-history-backfill-status.json'
    $expandedStatus = Join-Path $project 'data/.capture-history-backfill-40-status.json'
    $stdout = Join-Path $logFolder "backfill-$PID.stdout"
    $stderr = Join-Path $logFolder "backfill-$PID.stderr"
    Get-Date -Format o | Out-File -LiteralPath $log -Append -Encoding utf8
    do {
        if (!$UploadSaved) {
            $now = [DateTimeOffset]::Now
            if (Test-Path -LiteralPath $cooldownFile) {
                $cooldown = [DateTimeOffset]::FromUnixTimeMilliseconds(
                    [long](Get-Content -LiteralPath $cooldownFile -Raw | ConvertFrom-Json))
                if ($cooldown -gt $now) {
                    Start-Sleep -Seconds ([int][math]::Min(60, [math]::Ceiling(($cooldown - $now).TotalSeconds)))
                    continue
                }
            }
            $leaderboard = Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
            if ($leaderboard -and $leaderboard.State -ne 'Disabled') {
                $next = (Get-ScheduledTaskInfo -TaskName $taskName).NextRunTime
                if ($leaderboard.State -eq 'Running' -or ($next -gt $now.LocalDateTime -and $next -lt $now.LocalDateTime.AddMinutes(4))) {
                    Start-Sleep -Seconds 30
                    continue
                }
            }
            if (!(Enter-Collector ([TimeSpan]::Zero))) {
                Start-Sleep -Seconds 30
                continue
            }
            $historyLimit = 20
            $batchSize = 16
            if ((Test-Path -LiteralPath $baseStatus) -and (Get-Content -LiteralPath $baseStatus -Raw | ConvertFrom-Json).remaining -eq 0) {
                $historyLimit = 40
                $batchSize = 8
            }
            "Collecting up to $historyLimit games for $batchSize profiles." | Out-File -LiteralPath $log -Append -Encoding utf8
            try {
                $process = Start-Process -FilePath $node -ArgumentList @(
                    ('"' + $collector + '"'), '--backfill', "--history-limit=$historyLimit", "--max-profiles=$batchSize"
                ) -WorkingDirectory $project -WindowStyle Hidden -RedirectStandardOutput $stdout -RedirectStandardError $stderr -Wait -PassThru
                foreach ($file in @($stdout, $stderr)) {
                    if (Test-Path -LiteralPath $file) {
                        Get-Content -LiteralPath $file | Out-File -LiteralPath $log -Append -Encoding utf8
                    }
                }
                if ($process.ExitCode -ne 0) { exit $process.ExitCode }
            } catch {
                "Collector could not start: $($_.Exception.Message)" | Out-File -LiteralPath $log -Append -Encoding utf8
                exit 1
            } finally {
                $collectorLock.ReleaseMutex()
                foreach ($file in @($stdout, $stderr)) {
                    if (Test-Path -LiteralPath $file) { Remove-Item -LiteralPath $file }
                }
            }
        }
        $token | & $node (Join-Path $PSScriptRoot 'publish-match-history.mjs') *>&1 |
            Out-File -LiteralPath $log -Append -Encoding utf8
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
        if (!$UploadSaved -and $historyLimit -eq 40) {
            $status = Get-Content -LiteralPath $expandedStatus -Raw | ConvertFrom-Json
            if ($status.remaining -eq 0) {
                Disable-ScheduledTask -TaskName 'HexRank match history backfill' | Out-Null
                return
            }
        }
    } while (!$UploadSaved)
    return
}
$previousLog = Join-Path $logFolder 'hourly-leaderboard.previous.log'
if ((Test-Path -LiteralPath $log) -and (Get-Item -LiteralPath $log).Length -gt 1000000) {
    Move-Item -LiteralPath $log -Destination $previousLog -Force
}
Add-Content -LiteralPath $log -Value ("`n" + (Get-Date -Format o))
if (!$UploadSaved) {
    if (!(Enter-Collector (New-TimeSpan -Minutes 6))) { throw 'The current match batch did not release the collector in time.' }
    try {
        & $node (Join-Path $PSScriptRoot 'collect-leaderboards.mjs') --hourly *>> $log
        if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }
    } finally {
        $collectorLock.ReleaseMutex()
    }
}
$token | & $node (Join-Path $PSScriptRoot 'publish-leaderboard.mjs') *>> $log
exit $LASTEXITCODE
