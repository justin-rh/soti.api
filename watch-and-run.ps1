# Runs the dashboard and keeps it on the latest main.
# Every $PollSeconds, fetches origin/main; if there are new commits it pulls
# (fast-forward only), npm installs when package.json/package-lock.json changed,
# and restarts node. If the pull or npm install fails, the current server keeps
# running and the error is logged; nothing is restarted onto half-updated code.
# Also restarts node within a few seconds if the process dies on its own, backing
# off (up to 5 minutes) if it keeps dying right after starting.
#
# Usage: leave this running in the console window instead of `node server.js` / `npm start`.
#   powershell -File watch-and-run.ps1
#   powershell -File watch-and-run.ps1 -PollSeconds 60 -Branch main
#   powershell -File watch-and-run.ps1 -Log     # unattended (e.g. Task Scheduler)
#
# -Log also writes this script's messages to logs\watch-and-run.log, and sends
# node's output to logs\node.log / logs\node-error.log (the previous run's files
# are kept as *.prev.log).

param(
    [int]$PollSeconds = 300,
    [string]$Branch = "main",
    [switch]$Log
)

$repoRoot = $PSScriptRoot
Set-Location $repoRoot

$logDir = Join-Path $repoRoot 'logs'
if ($Log) { New-Item -ItemType Directory -Force $logDir | Out-Null }

function Write-Log([string]$Message, [string]$Color = 'Gray') {
    $line = "[$(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')] $Message"
    Write-Host $line -ForegroundColor $Color
    if ($Log) { Add-Content -Path (Join-Path $logDir 'watch-and-run.log') -Value $line }
}

# Run a native command, log each output line, and return its exit code.
function Invoke-Logged([string]$Label, [scriptblock]$Command) {
    & $Command 2>&1 | ForEach-Object { Write-Log "  $Label> $_" }
    return $LASTEXITCODE
}

function Move-OldLog([string]$Name) {
    $path = Join-Path $logDir "$Name.log"
    if (Test-Path $path) {
        try { Move-Item $path (Join-Path $logDir "$Name.prev.log") -Force -ErrorAction Stop } catch {}
    }
}

function Start-Server {
    Write-Log "Starting node server.js..." 'Cyan'
    $script:serverStartedAt = Get-Date
    $script:nextRestart     = $null
    $startArgs = @{
        FilePath         = 'node'
        ArgumentList     = 'server.js'
        WorkingDirectory = $repoRoot
        NoNewWindow      = $true
        PassThru         = $true
    }
    if ($Log) {
        Move-OldLog 'node'
        Move-OldLog 'node-error'
        $startArgs.RedirectStandardOutput = Join-Path $logDir 'node.log'
        $startArgs.RedirectStandardError  = Join-Path $logDir 'node-error.log'
    }
    return Start-Process @startArgs
}

function Stop-Server($proc) {
    if ($proc -and -not $proc.HasExited) {
        Write-Log "Stopping node process (PID $($proc.Id))..."
        Stop-Process -Id $proc.Id -Force -ErrorAction SilentlyContinue
        $proc.WaitForExit(10000) | Out-Null
    }
}

# --- Startup checks ---

if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    Write-Log "node was not found on PATH. Install Node.js (or run 'nvm use <version>') and open a new console." 'Red'
    exit 1
}
if (-not (Get-Command git -ErrorAction SilentlyContinue)) {
    Write-Log "git was not found on PATH. Under Task Scheduler the PATH can differ from your console's; add git's folder to the system PATH (or reinstall Git for all users) and restart the task." 'Red'
    exit 1
}
if (-not (Test-Path (Join-Path $repoRoot 'node_modules'))) {
    Write-Log "node_modules is missing, running npm install..." 'Yellow'
    if ((Invoke-Logged 'npm' { npm install }) -ne 0) {
        Write-Log "npm install failed; fix the error above and start this script again." 'Red'
        exit 1
    }
}
if (-not (Test-Path (Join-Path $repoRoot '.env'))) {
    Write-Log "No .env file found; the server will not be able to authenticate to SOTI." 'Yellow'
}

# --- Main loop ---

$nodeProcess    = $null
$pendingInstall = $false   # npm install failed after a pull; retry next poll
$lastFailedHead = $null    # remote head whose pull already failed (log it once)

# Crash restarts back off when node keeps dying right after starting (e.g. the
# port is still held by an old node): 5s, 10s, 20s, ... capped at 5 minutes.
# A run that stayed up for a minute or more resets the delay to 5s.
$minRestartDelay = 5
$maxRestartDelay = 300
$restartDelay    = $minRestartDelay
$serverStartedAt = $null
$nextRestart     = $null

try {
    $nodeProcess = Start-Server
    $nextPoll = (Get-Date).AddSeconds($PollSeconds)

    while ($true) {
        Start-Sleep -Seconds 5

        # An error in one pass (e.g. a command that can't be found) is logged and
        # the loop carries on; without this, PowerShell would jump straight to the
        # finally block, stop node and exit with code 0, leaving nothing in the log.
        try {

        if ($nodeProcess.HasExited) {
            if ($null -eq $nextRestart) {
                $uptime = ((Get-Date) - $serverStartedAt).TotalSeconds
                if ($uptime -ge 60) { $restartDelay = $minRestartDelay }
                $code = if ($null -ne $nodeProcess.ExitCode) { " (exit code $($nodeProcess.ExitCode))" } else { '' }
                Write-Log "node process exited unexpectedly$code after $([int]$uptime)s; restarting in $($restartDelay)s." 'Yellow'
                # Log the end of node's error output now: the next start rotates it to node-error.prev.log.
                $errLog = Join-Path $logDir 'node-error.log'
                if ($Log -and (Test-Path $errLog)) {
                    Get-Content $errLog -Tail 5 | ForEach-Object { Write-Log "  node-error> $_" }
                }
                $nextRestart  = (Get-Date).AddSeconds($restartDelay)
                $restartDelay = [Math]::Min($restartDelay * 2, $maxRestartDelay)
            }
            elseif ((Get-Date) -ge $nextRestart) {
                $nodeProcess = Start-Server
            }
        }

        if ((Get-Date) -lt $nextPoll) { continue }
        $nextPoll = (Get-Date).AddSeconds($PollSeconds)

        if ($pendingInstall) {
            Write-Log "Retrying npm install..." 'Yellow'
            if ((Invoke-Logged 'npm' { npm install }) -ne 0) {
                Write-Log "npm install failed again; still running the previous server." 'Red'
                continue
            }
            $pendingInstall = $false
            Stop-Server $nodeProcess
            $nodeProcess = Start-Server
            continue
        }

        git fetch origin $Branch 2>&1 | Out-Null
        if ($LASTEXITCODE -ne 0) {
            Write-Log "git fetch failed (network?); will retry next poll." 'Yellow'
            continue
        }

        $localHead  = git rev-parse HEAD
        $remoteHead = git rev-parse "origin/$Branch"
        if ($localHead -eq $remoteHead) { continue }

        # A pull that already failed for this remote head is retried every poll,
        # but only logged in full the first time.
        $quiet = ($remoteHead -eq $lastFailedHead)
        if (-not $quiet) { Write-Log "New commits on origin/$Branch, updating..." 'Cyan' }
        $changedFiles = git diff --name-only $localHead $remoteHead

        $pullOutput = git pull --ff-only origin $Branch 2>&1
        if ($LASTEXITCODE -ne 0) {
            if (-not $quiet) {
                $pullOutput | ForEach-Object { Write-Log "  git> $_" }
                Write-Log "git pull failed, so the server is still running the previous version. Run 'git status' in $repoRoot to see local changes and resolve them; it is retried every poll." 'Red'
            }
            $lastFailedHead = $remoteHead
            continue
        }
        $pullOutput | ForEach-Object { Write-Log "  git> $_" }
        if ($quiet) { Write-Log "git pull succeeded on retry." 'Green' }
        $lastFailedHead = $null

        if ($changedFiles -match 'package(-lock)?\.json') {
            Write-Log "package.json changed, running npm install..."
            if ((Invoke-Logged 'npm' { npm install }) -ne 0) {
                Write-Log "npm install failed; still running the previous server. Will retry next poll." 'Red'
                $pendingInstall = $true
                continue
            }
        }

        Stop-Server $nodeProcess
        $nodeProcess = Start-Server

        }
        catch {
            Write-Log "Error in watch loop: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber)); will retry next poll." 'Red'
        }
    }
}
catch {
    # Anything that escapes the loop (e.g. node failing to start at all): log it and
    # exit non-zero so Task Scheduler counts the run as failed and restarts it.
    Write-Log "watch-and-run stopped on an error: $($_.Exception.Message) (line $($_.InvocationInfo.ScriptLineNumber))" 'Red'
    exit 1
}
finally {
    # Ctrl+C: don't leave node running on the port. This does not run when the
    # script is force-killed (e.g. Stop-ScheduledTask); stop node separately then.
    Stop-Server $nodeProcess
}
