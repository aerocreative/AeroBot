#Requires -RunAsAdministrator
# Runs the bot in the background on Windows: starts at boot, comes back within a minute if it stops.
# Run it again after an update.
$ErrorActionPreference = 'Stop'
Set-Location $PSScriptRoot
$name = 'AeroBot'
$service = '*S-1-5-19' # Local Service, by ID so it works in every Windows language

function Check($what) { if ($LASTEXITCODE) { throw "$what failed (exit code $LASTEXITCODE)." } }

$node = (Get-Command node.exe -ErrorAction SilentlyContinue).Source
if (-not $node) { throw 'Node.js is missing. Install the LTS version from nodejs.org, open a new window and try again.' }
if ([version](& $node -p 'process.versions.node') -lt [version]'22.13') { throw 'Node.js is too old. Install 22.13 or newer from nodejs.org.' }
if ($node.StartsWith($env:USERPROFILE, 'OrdinalIgnoreCase')) { throw "Node.js is inside your user folder ($node), where the background account can't run it. Use the installer from nodejs.org." }
if (-not (Test-Path .env) -or -not (Select-String -Path .env -Pattern '^DISCORD_TOKEN=(?!paste-your).+' -Quiet)) {
  throw 'No bot token found. Copy .env.example to .env and paste your token after DISCORD_TOKEN='
}

if (Get-ScheduledTask $name -ErrorAction SilentlyContinue) {
  Disable-ScheduledTask $name | Out-Null # so it can't restart halfway through an update
  Stop-ScheduledTask $name
  Start-Sleep 2
}

npm.cmd ci --omit=dev
Check 'npm ci'

New-Item data -ItemType Directory -Force | Out-Null
if ((Test-Path bot.db) -and -not (Test-Path data\bot.db)) { Move-Item bot.db* data } # older versions kept it here

# The bot's account can read the folder and write only to data. The token is hidden from other users of the PC.
icacls . /grant "${service}:(OI)(CI)RX" /Q | Out-Null
Check 'Setting folder permissions'
icacls data /grant "${service}:(OI)(CI)M" /Q | Out-Null
Check 'Setting data permissions'
$me = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value
icacls .env /inheritance:r /grant:r "${service}:R" '*S-1-5-18:F' '*S-1-5-32-544:F' "*${me}:F" /Q | Out-Null
Check 'Protecting .env'

# shortcut: bot.log is never trimmed; it only gets startup lines and errors, so add rotation if it ever grows large
$run = "`"$node`" --env-file=.env --disable-warning=ExperimentalWarning src\index.js >> data\bot.log 2>&1"
$action = New-ScheduledTaskAction -Execute "$env:SystemRoot\System32\cmd.exe" -Argument "/d /c `"$run`"" -WorkingDirectory $PSScriptRoot
# Task Scheduler's own "restart on failure" ignores a program that exits with an error, so try every minute; IgnoreNew skips it while the bot is up.
$triggers = (New-ScheduledTaskTrigger -AtStartup), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 1))
$settings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
$account = New-ScheduledTaskPrincipal -UserId 'S-1-5-19' -LogonType ServiceAccount
Register-ScheduledTask $name -Action $action -Trigger $triggers -Settings $settings -Principal $account -Force | Out-Null

powercfg /change standby-timeout-ac 0
powercfg /change hibernate-timeout-ac 0

Start-ScheduledTask $name
Write-Host 'Starting the bot...'
Start-Sleep 10
Get-Content data\bot.log -Tail 5
Write-Host "Done. If you see 'Logged in as' above, the bot is running. Log: $PSScriptRoot\data\bot.log"
