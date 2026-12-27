param([switch]$AutoStart, [switch]$Check)
$ErrorActionPreference = 'Stop'
$name = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw | ConvertFrom-Json).name
if ($name -ne 'code-from-telegram') { throw 'Unknown package.' }
$task = 'Code from Telegram'
$root = Join-Path $HOME ".$name"
$app = Join-Path $root 'app'
if (!$Check) {
    if ((Test-Path -LiteralPath "$root\.env") -or (Test-Path -LiteralPath $app) -or
        (Get-ScheduledTask -TaskName $task -ErrorAction SilentlyContinue)) {
        Write-Host 'Existing setup found. No files or running tasks were changed.'
        return
    }
}
if (!(Get-Command git.exe -ErrorAction SilentlyContinue)) {
    if ($Check -or !(Get-Command winget.exe -ErrorAction SilentlyContinue)) { throw 'Install Git for Windows, then run setup again.' }
    & winget.exe install --id Git.Git --exact --source winget
    $env:Path += ";$env:ProgramFiles\Git\cmd;$env:LOCALAPPDATA\Programs\Git\cmd"
    if (!(Get-Command git.exe -ErrorAction SilentlyContinue)) { throw 'Restart setup after installing Git.' }
}
$arch = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
switch ($arch) {
    'AMD64' { $platform='x64'; $digest='97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc' }
    'ARM64' { $platform='arm64'; $digest='e182bd1026a6811c5ef22d8380dcc0bbb78006f752ee911f830f9b418e0da22f' }
    default { throw 'Windows x64 or ARM64 is required.' }
}
$parent = if ($Check) { [IO.Path]::GetTempPath() } else { $root }
$stage = Join-Path $parent ('cft-install-' + [guid]::NewGuid())
$oldPath = $env:Path
$oldHome = $env:CFT_HOME
$bundle = "node-v24.24.0-win-$platform"
New-Item -Type Directory -Path "$stage\app" -Force | Out-Null
try {
    $env:CFT_HOME = if ($Check) { "$stage\check" } else { $root }
    Write-Host 'Downloading a private Node v24.24.0 runtime...'
    & curl.exe --retry 2 -fsSL "https://nodejs.org/dist/v24.24.0/$bundle.zip" -o "$stage\node.zip"
    if ($LASTEXITCODE -or (Get-FileHash -LiteralPath "$stage\node.zip" -Algorithm SHA256).Hash -ne $digest) { throw 'Node download verification failed.' }
    & tar.exe -xf "$stage\node.zip" -C $stage
    if ($LASTEXITCODE) { throw 'Could not unpack Node.' }
    Move-Item -LiteralPath "$stage\$bundle" -Destination "$stage\app\runtime"
    $env:Path = "$stage\app\runtime;" + $env:Path
    & "$stage\app\runtime\node.exe" "$PSScriptRoot\src\distribution.js" "$stage\app"
    if ($LASTEXITCODE -ne 0) { throw 'Could not stage application files.' }
    Push-Location -LiteralPath "$stage\app"
    try {
        & "$stage\app\runtime\npm.cmd" ci --omit=dev --ignore-scripts --no-audit --no-fund
        if ($LASTEXITCODE) { throw 'Dependency installation failed.' }
        $action = if ($Check) { '--check' } else { '--setup' }
        & "$stage\app\runtime\node.exe" install.js $action
        if ($LASTEXITCODE) { throw 'Setup failed.' }
    } finally { Pop-Location }
    if ($Check) { return }
    Move-Item -LiteralPath "$stage\app" -Destination $app
    $node = "$app\runtime\node.exe"
    if ($AutoStart) {
        $start = New-ScheduledTaskAction -Execute $node -Argument '--import ./host.js index.js' -WorkingDirectory $app
        $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
        $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
        $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 20 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
        Register-ScheduledTask -TaskName $task -Action $start -Trigger $trigger -Settings $settings -User $user | Out-Null
        Start-ScheduledTask -TaskName $task
        Start-Sleep -Seconds 3
        if ((Get-ScheduledTask -TaskName $task).State -ne 'Running') {
            throw "The task did not stay running. Check $task in Task Scheduler. The settings are saved in $root."
        }
        Write-Host "Started $task. Check /health in Telegram."
    } else {
        & $node --import "$([uri]::new("$app\host.js").AbsoluteUri)" "$app\index.js"
        if ($LASTEXITCODE) { throw 'Startup failed.' }
    }
} finally {
    $env:Path = $oldPath
    $env:CFT_HOME = $oldHome
    $actual = [IO.Path]::GetFullPath($stage)
    if ([IO.Path]::GetDirectoryName($actual) -eq [IO.Path]::GetFullPath($parent).TrimEnd('\') -and
        [IO.Path]::GetFileName($actual) -match '^cft-install-[a-f0-9-]{36}$') {
        Remove-Item -LiteralPath $actual -Force -Recurse
    }
}
