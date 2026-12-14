param([switch]$AutoStart)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $PSScriptRoot
$folder = Join-Path $HOME '.code-from-telegram'
$file = Join-Path $folder '.env'
$config = if (Test-Path -LiteralPath $file) { Get-Content -Raw -LiteralPath $file } else { Get-Content -Raw -LiteralPath '.env.example' }
if ($config -match '(?m)^TELEGRAM_BOT_TOKEN=\r?$') {
    foreach ($key in @('TELEGRAM_OWNER_ID','TELEGRAM_BOT_ID')) {
        if ($config -match "(?m)^$key=\r?$") {
            $value = Read-Host $key
            if ($value -notmatch '^[1-9]\d+$') { throw 'Invalid numeric ID' }
            $config = $config.Replace("$key=","$key=$value")
        }
    }
    $botId = [regex]::Match($config,'TELEGRAM_BOT_ID=(\d+)').Groups[1].Value
    $secret = Read-Host 'Dedicated bot token from BotFather' -AsSecureString
    $token = [System.Net.NetworkCredential]::new('', $secret).Password
    if ($token -notmatch '^\d+:[\w-]{25,}$' -or !$token.StartsWith($botId + ':')) { throw 'Invalid token or wrong bot' }
    New-Item -ItemType Directory -Path $folder -Force | Out-Null
    $config = $config.Replace('TELEGRAM_BOT_TOKEN=',"TELEGRAM_BOT_TOKEN=$token")
    [IO.File]::WriteAllText($file,$config)
}
Write-Host "Using $file"
$node = (Get-Command node.exe).Source
if ($AutoStart) {
    $action = New-ScheduledTaskAction -Execute $node -Argument 'index.js' -WorkingDirectory $PSScriptRoot
    $user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    $trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
    $settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -RestartCount 20 -RestartInterval (New-TimeSpan -Minutes 1) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName 'Code from Telegram' -Action $action -Trigger $trigger -Settings $settings -User $user | Out-Null
    Start-ScheduledTask -TaskName 'Code from Telegram'
} else {
    & $node index.js
}
