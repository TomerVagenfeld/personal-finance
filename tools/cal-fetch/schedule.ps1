# Registers (or updates) the Windows scheduled task that runs cal-fetch:
# every Sunday at 09:00 and on the 9th of every month at 09:00 (the day before
# the cards are billed). If the computer was off or asleep, it runs as soon as
# it can. It runs only while you're logged on to Windows, in your session, so
# the Cal window and the notification appear on your screen.
#
#   powershell -ExecutionPolicy Bypass -File tools\cal-fetch\schedule.ps1            register / update
#   powershell -ExecutionPolicy Bypass -File tools\cal-fetch\schedule.ps1 -Remove    remove it
param([switch]$Remove)

$name = "Cal fetch (personal finance)"
if ($Remove) {
  Unregister-ScheduledTask -TaskName $name -Confirm:$false
  Write-Output "Removed: $name"
  return
}

$node = (Get-Command node -ErrorAction Stop).Source
$script = Join-Path $PSScriptRoot "cal-fetch.mjs"
$user = "$env:USERDOMAIN\$env:USERNAME"
$esc = { param($s) [System.Security.SecurityElement]::Escape($s) }

# XML, because the PowerShell trigger cmdlets have no "monthly on day N".
$xml = @"
<?xml version="1.0" encoding="UTF-16"?>
<Task version="1.4" xmlns="http://schemas.microsoft.com/windows/2004/02/mit/task">
  <RegistrationInfo><Description>Downloads the Cal transactions exports into the cal-imports folders. Waits for you to log in to Cal.</Description></RegistrationInfo>
  <Triggers>
    <CalendarTrigger>
      <StartBoundary>2026-12-06T09:00:00</StartBoundary>
      <ScheduleByWeek><DaysOfWeek><Sunday /></DaysOfWeek><WeeksInterval>1</WeeksInterval></ScheduleByWeek>
    </CalendarTrigger>
    <CalendarTrigger>
      <StartBoundary>2026-12-09T09:00:00</StartBoundary>
      <ScheduleByMonth>
        <DaysOfMonth><Day>9</Day></DaysOfMonth>
        <Months><January /><February /><March /><April /><May /><June /><July /><August /><September /><October /><November /><December /></Months>
      </ScheduleByMonth>
    </CalendarTrigger>
  </Triggers>
  <Principals><Principal id="Author"><UserId>$(& $esc $user)</UserId><LogonType>InteractiveToken</LogonType><RunLevel>LeastPrivilege</RunLevel></Principal></Principals>
  <Settings>
    <MultipleInstancesPolicy>IgnoreNew</MultipleInstancesPolicy>
    <DisallowStartIfOnBatteries>false</DisallowStartIfOnBatteries>
    <StopIfGoingOnBatteries>false</StopIfGoingOnBatteries>
    <StartWhenAvailable>true</StartWhenAvailable>
    <RunOnlyIfNetworkAvailable>true</RunOnlyIfNetworkAvailable>
    <ExecutionTimeLimit>PT1H</ExecutionTimeLimit>
    <Enabled>true</Enabled>
  </Settings>
  <Actions Context="Author">
    <Exec>
      <Command>$(& $esc $node)</Command>
      <Arguments>"$(& $esc $script)"</Arguments>
      <WorkingDirectory>$(& $esc $PSScriptRoot)</WorkingDirectory>
    </Exec>
  </Actions>
</Task>
"@

Register-ScheduledTask -TaskName $name -Xml $xml -Force | Out-Null
$t = Get-ScheduledTask -TaskName $name
$info = $t | Get-ScheduledTaskInfo
Write-Output "Registered: $name"
Write-Output "Next run: $($info.NextRunTime)"
