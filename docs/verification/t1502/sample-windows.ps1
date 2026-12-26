# Independent counters for the isolated test services. PerfProc I/O includes network and device bytes.
param([string]$Root,[string]$A,[string]$B,[string]$Label,[int]$First,[int]$Count)
$ErrorActionPreference = 'Stop'
if ($Label -cnotmatch '^[a-z][a-z0-9]{0,24}$' -or $First -lt 0 -or $Count -lt 1 -or $Count -gt 30) { throw 'args' }
$Root = (Resolve-Path -LiteralPath $Root).Path
$homes = @{ A=$A; B=$B }
foreach ($h in $homes.Values) {
  if ($h -cnotmatch '^test-ws[ab][0-9]*$' -or !(Test-Path -LiteralPath "$Root\$h\isolated-creatoros-1502")) { throw 'test home required' }
}
$category = [Diagnostics.PerformanceCounterCategory]::new("Process")
# The first PerfProc lookup can take several seconds on Windows. Resolve it
# before opening the first sample file, which the driver uses as a ready signal.
$initial = $category.ReadCategory()
foreach ($field in @('id process','creating process id','working set','working set - private',
    'working set peak','% processor time','io read bytes/sec','io write bytes/sec','elapsed time')) {
  if (!$initial[$field].Count) { throw "counter unavailable: $field" }
}
$initial = $null
Write-Host "TREE_READY $Label"
$end = [DateTime]::UtcNow.AddHours(9)
for ($index=$First; $index -lt ($First+$Count); $index++) {
  $trial = $Label + 'x' + $index
  $mark = "$Root\pair-$trial"
  $active = @{}
  $out = [IO.StreamWriter]::new([IO.File]::Open("$mark.tree.jsonl",'CreateNew','Write','Read'))
  $out.AutoFlush = $true
  try {
    while (!(Test-Path -LiteralPath "$mark.closed.json")) {
      if ([DateTime]::UtcNow -gt $end -or (Test-Path -LiteralPath "$mark.abort")) { throw 'trial stopped' }
      $tick = [Diagnostics.Stopwatch]::StartNew()
      foreach ($key in $homes.Keys) {
        $p = "$Root\$($homes[$key])\$trial.process.json"
        if (!$active.ContainsKey($key) -and (Test-Path -LiteralPath $p)) {
          $raw = [IO.File]::ReadAllText($p)
          if (!$raw.EndsWith('}')) { continue }
          $meta = $raw | ConvertFrom-Json
          if ($meta.trial -ne $trial -or $meta.platform -ne 'win32') { throw 'wrong service' }
          $active[$key] = $meta
        }
      }
      if ($active.Count) {
        $cc = $category.ReadCategory()
        $ms = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        $byParent = @{}
        foreach ($name in $cc['id process'].Keys) {
          $par = [int]$cc['creating process id'][$name].RawValue
          if (!$byParent.ContainsKey($par)) { $byParent[$par] = [Collections.Generic.List[string]]::new() }
          $byParent[$par].Add($name)
        }
        foreach ($key in $active.Keys) {
          $meta = $active[$key]
          $todo = [Collections.Generic.Queue[string]]::new()
          foreach ($name in $byParent[[int]$meta.owner]) {
            if ($cc['id process'][$name].RawValue -eq $meta.app) { $todo.Enqueue($name) }
          }
          $nodes = @()
          while ($todo.Count) {
            $name = $todo.Dequeue()
            $service = [int]$cc['id process'][$name].RawValue
            if ($nodes.Count -gt 256) { throw 'unexpected process count' }
            $nodes += @{
              pid=$service; rss=$cc['working set'][$name].RawValue
              privateRSS=$cc['working set - private'][$name].RawValue
              peak=$cc['working set peak'][$name].RawValue
              cpuMs=$cc['% processor time'][$name].RawValue / 10000
              reads=$cc['io read bytes/sec'][$name].RawValue
              writes=$cc['io write bytes/sec'][$name].RawValue
              since=$cc['elapsed time'][$name].RawValue
            }
            foreach ($child in $byParent[$service]) { $todo.Enqueue($child) }
          }
          if ($nodes.Count) {
            $row = @{ trial=$trial; key=$key; now=$ms; nodes=$nodes }
            $out.WriteLine(($row | ConvertTo-Json -Depth 5 -Compress))
          }
        }
      }
      Start-Sleep -Milliseconds ([Math]::Max(5,1000-[int]$tick.ElapsedMilliseconds))
    }
  } finally { $out.Dispose() }
  Write-Host "TREE $trial $($active.Count)"
}
