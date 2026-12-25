# Read-only, same desktop session. Does not launch or close WeChat.
param(
  [Parameter(Mandatory)][string]$Exe,
  [Parameter(Mandatory)][string]$OutFile,
  [ValidateRange(10, 180)][int]$Seconds = 45
)
$ErrorActionPreference = 'Stop'
$program = Get-Item -LiteralPath $Exe
if ($program.Name -notin 'Weixin.exe','WeChat.exe' -or $program.PSIsContainer) { throw 'Expected a WeChat executable' }
if (![IO.Path]::IsPathRooted($OutFile) -or [IO.Path]::GetExtension($OutFile) -ne '.jsonl') { throw 'Expected an absolute .jsonl output path' }
$session = (Get-Process -Id $PID).SessionId
$file = [IO.File]::Open($OutFile, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::Read)
try {
  $writer = [IO.StreamWriter]::new($file, [Text.UTF8Encoding]::new($false))
  $writer.AutoFlush = $true
  $timer = [Diagnostics.Stopwatch]::StartNew()
  $prev = $null
  $next = 0
  while ($timer.Elapsed.TotalSeconds -lt $Seconds) {
    $now = [DateTimeOffset]::Now.ToUnixTimeMilliseconds()
    $procs = @(Get-Process -Name $program.BaseName -ErrorAction SilentlyContinue |
      Where-Object { $_.SessionId -eq $session -and $_.Path -eq $program.FullName } |
      Sort-Object Id | ForEach-Object {
        if (!$_.HasExited) {
          [pscustomobject]@{pid=$_.Id; window=$_.MainWindowHandle.ToInt64(); created=([DateTimeOffset]$_.StartTime).ToUnixTimeMilliseconds(); session=$session}
        }
      })
    $state = ConvertTo-Json -InputObject $procs -Compress
    if ($prev -ne $state -or $now -ge $next) {
      $record = @{time=$now; host=$env:COMPUTERNAME; session=$session; procs=$procs}
      $writer.WriteLine((ConvertTo-Json -InputObject $record -Depth 4 -Compress))
      $next = $now + 1000
      $prev = $state
    }
    Start-Sleep -Milliseconds 100
  }
} finally {
  if ($writer) { $writer.Dispose() }
  $file.Dispose()
}
