# Registers (or updates) the Windows scheduled task that refreshes Atlas XI nightly:
# `npm run nightly` (ETL, then site build), appending output to data\logs\nightly.log.
# Runs as the current user while logged in, at a time the PC is usually on (default 13:00);
# a missed run (PC off/asleep) starts on wake.
#
# Usage:   powershell -ExecutionPolicy Bypass -File scripts\register-nightly.ps1 [-At 13:00]
# Remove:  Unregister-ScheduledTask -TaskName "Atlas XI nightly" -Confirm:$false
param([string]$At = "13:00")

$ErrorActionPreference = "Stop"
$repo = Split-Path -Parent $PSScriptRoot
$command = "cd /d `"$repo`" && (if not exist data\logs mkdir data\logs) && " +
  "npm run nightly >> data\logs\nightly.log 2>&1"

$action = New-ScheduledTaskAction -Execute "cmd.exe" -Argument "/c $command"
$trigger = New-ScheduledTaskTrigger -Daily -At $At
$settings = New-ScheduledTaskSettingsSet -StartWhenAvailable -AllowStartIfOnBatteries `
  -DontStopIfGoingOnBatteries -ExecutionTimeLimit (New-TimeSpan -Hours 4) `
  -MultipleInstances IgnoreNew

Register-ScheduledTask -TaskName "Atlas XI nightly" -Action $action -Trigger $trigger `
  -Settings $settings -Description "Atlas XI: scrape (incremental, low-profile) + rebuild site" `
  -Force | Out-Null
Get-ScheduledTask -TaskName "Atlas XI nightly" | Get-ScheduledTaskInfo |
  Select-Object TaskName, NextRunTime
