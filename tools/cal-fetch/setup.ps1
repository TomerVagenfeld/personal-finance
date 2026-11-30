# Sets up the cal-fetch helper (helper.mjs): a Windows task that starts it,
# hidden, whenever you log on to Windows, and starts it now. The schedule
# itself (which days, what time, on/off) is set in the app, on the import
# page. Also removes the older task that ran cal-fetch directly.
#
#   powershell -ExecutionPolicy Bypass -File tools\cal-fetch\setup.ps1           install / update, and start
#   powershell -ExecutionPolicy Bypass -File tools\cal-fetch\setup.ps1 -Remove   stop and remove
param([switch]$Remove)

$name = "Cal fetch helper (personal finance)"
$old = "Cal fetch (personal finance)"
$helper = Join-Path $PSScriptRoot "helper.mjs"

function Stop-Helper {
  Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -like "*helper.mjs*" } |
    ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
}

if (Get-ScheduledTask -TaskName $old -ErrorAction SilentlyContinue) {
  Unregister-ScheduledTask -TaskName $old -Confirm:$false
  Write-Output "Removed the old task: $old"
}

if ($Remove) {
  Stop-Helper
  if (Get-ScheduledTask -TaskName $name -ErrorAction SilentlyContinue) { Unregister-ScheduledTask -TaskName $name -Confirm:$false }
  Write-Output "Stopped and removed: $name"
  return
}

$node = (Get-Command node -ErrorAction Stop).Source
$user = "$env:USERDOMAIN\$env:USERNAME"
$cmd = "& '$($node -replace "'", "''")' '$($helper -replace "'", "''")'"
$action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -Command `"$cmd`"" -WorkingDirectory $PSScriptRoot
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) `
  -MultipleInstances IgnoreNew -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $name -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
Write-Output "Registered: $name (starts at logon)"

Stop-Helper
Start-ScheduledTask -TaskName $name
Start-Sleep -Seconds 2
$running = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" | Where-Object { $_.CommandLine -like "*helper.mjs*" }
Write-Output ("Helper running now: " + [bool]$running)
