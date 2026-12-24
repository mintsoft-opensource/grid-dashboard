# 시스템 상태 수집 비용(Windows): sysmon-cost.mjs 를 작업 개체(job) 안에서 돌려, 그 프로세스와 모든 자식
# (이미 끝난 PowerShell·netsh·nvidia-smi 와 콘솔 호스트 포함)의 CPU 시간, 그리고 WMI 질의를 대신 처리하는
# WmiPrvSE 의 CPU 시간 증가를 '@MARK' 구간마다 잰다. 항목별 '읽기 1회 비용 × 분당 횟수'를 컴퓨터 전체(모든 논리 코어)
# 대비 %로 보이고, 기본 항목·모든 항목의 합이 기준(2%p)을 넘으면 exit 1.
# 실행: npm run perf:sysmon
param([int]$SegmentSec = 8, [double]$LimitPp = 2.0, [switch]$Raw)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent (Split-Path -Parent $PSScriptRoot)
Add-Type -ReferencedAssemblies System.Management -TypeDefinition @"
using System; using System.Diagnostics; using System.Collections.Generic; using System.Runtime.InteropServices;
using System.IO; using System.Net; using System.Net.Sockets;
public static class JobCost {
  [StructLayout(LayoutKind.Sequential)] struct ACC { public long TotalUserTime, TotalKernelTime, PUser, PKernel; public uint Faults, TotalProcesses, ActiveProcesses, Terminated; }
  [DllImport("kernel32.dll", CharSet=CharSet.Unicode)] static extern IntPtr CreateJobObject(IntPtr a, string n);
  [DllImport("kernel32.dll")] static extern bool AssignProcessToJobObject(IntPtr job, IntPtr proc);
  [DllImport("kernel32.dll")] static extern bool QueryInformationJobObject(IntPtr job, int cls, out ACC info, int len, IntPtr ret);
  static IntPtr job;
  static double JobSec() { ACC a; QueryInformationJobObject(job, 1, out a, Marshal.SizeOf(typeof(ACC)), IntPtr.Zero); return (a.TotalUserTime + a.TotalKernelTime) / 1e7; }
  // WmiPrvSE 는 다른 계정으로 돌아 핸들을 못 열므로 성능 카운터(100ns 누적)로 읽는다.
  static Dictionary<int,double> Wmi() {
    var d = new Dictionary<int,double>();
    var q = new System.Management.ManagementObjectSearcher("SELECT IDProcess, PercentProcessorTime FROM Win32_PerfRawData_PerfProc_Process WHERE Name LIKE 'WmiPrvSE%'");
    foreach (System.Management.ManagementObject o in q.Get()) d[Convert.ToInt32(o["IDProcess"])] = Convert.ToUInt64(o["PercentProcessorTime"]) / 1e7;
    return d;
  }
  // 반환: 구간마다 [이름, 걸린 초, 앱 CPU 초, WMI CPU 초], 그리고 '@READS 항목 횟수' 등.
  // 표시는 127.0.0.1 소켓으로 주고받는다(Electron 메인 프로세스는 표준 입력을 못 읽는다).
  public static List<string[]> Run(string exe, string args, string cwd) {
    var rows = new List<string[]>();
    job = CreateJobObject(IntPtr.Zero, null);
    var listener = new TcpListener(IPAddress.Loopback, 0);
    listener.Start();
    var psi = new ProcessStartInfo(exe, args) { UseShellExecute = false, RedirectStandardOutput = true, RedirectStandardError = true, CreateNoWindow = true, WorkingDirectory = cwd };
    psi.EnvironmentVariables["COST_PORT"] = ((IPEndPoint)listener.LocalEndpoint).Port.ToString();
    psi.StandardOutputEncoding = System.Text.Encoding.UTF8;
    var p = Process.Start(psi);
    AssignProcessToJobObject(job, p.Handle);
    p.OutputDataReceived += (s, e) => { if (e.Data != null) Console.WriteLine(e.Data); };
    p.ErrorDataReceived += (s, e) => { if (e.Data != null) Console.Error.WriteLine(e.Data); };
    p.BeginOutputReadLine(); p.BeginErrorReadLine();
    var accept = listener.AcceptTcpClientAsync();
    if (!accept.Wait(60000)) { try { p.Kill(); } catch {} throw new Exception("측정 스크립트가 연결하지 않음"); }
    var client = accept.Result; listener.Stop();
    var stream = client.GetStream(); stream.ReadTimeout = 120000;
    var reader = new StreamReader(stream, new System.Text.UTF8Encoding(false));
    var writer = new StreamWriter(stream, new System.Text.UTF8Encoding(false)) { AutoFlush = true, NewLine = "\n" };
    var sw = Stopwatch.StartNew();
    var open = new Dictionary<string, Tuple<double,double,Dictionary<int,double>>>();
    string line;
    while ((line = reader.ReadLine()) != null) {
      if (line.StartsWith("@MARK ")) {
        var name = line.Substring(6).Trim();
        var key = name.Substring(0, name.LastIndexOf(':'));
        if (name.EndsWith(":start")) { open[key] = Tuple.Create(sw.Elapsed.TotalSeconds, JobSec(), Wmi()); writer.WriteLine("ok"); continue; }
        var st = open[key]; var w = Wmi(); double wd = 0;
        foreach (var kv in w) { double b; wd += kv.Value - (st.Item3.TryGetValue(kv.Key, out b) ? b : 0); }
        rows.Add(new[] { key, (sw.Elapsed.TotalSeconds - st.Item1).ToString("R"), (JobSec() - st.Item2).ToString("R"), wd.ToString("R") });
        writer.WriteLine("ok");
      } else if (line.StartsWith("@FAIL ")) {
        var f2 = line.Split(new[] { ' ' }, 4); rows.Add(new[] { "@FAIL", f2[1], f2[2], f2.Length > 3 ? f2[3] : "" });
      } else if (line.StartsWith("@SAMPLE ")) {
        var f3 = line.Split(new[] { ' ' }, 3); rows.Add(new[] { "@SAMPLE", f3[1], f3.Length > 2 ? f3[2] : "", "" });
      } else if (line.StartsWith("@BUSY ")) {
        rows.Add(new[] { "@BUSY", line.Substring(6).Trim(), "", "" });
      } else if (line.StartsWith("@READS ")) {
        var f = line.Split(' '); rows.Add(new[] { "@READS", f[1], f[2], "" });
      }
    }
    client.Close();
    p.WaitForExit();
    if (p.ExitCode != 0) throw new Exception("sysmon-cost.mjs exit " + p.ExitCode);
    return rows;
  }
}
"@
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
$env:SEGMENT_MS = "$($SegmentSec * 1000)"
Write-Host "재는 중(창 없음, 2분 안팎)…"
$electron = node -e "console.log(require('electron'))"
$rows = [JobCost]::Run($electron, 'test/perf/sysmon-cost.mjs', $root)

$cores = [Environment]::ProcessorCount
# 항목별 주기: 공용 상수에서 읽어 표와 코드가 어긋나지 않게
$interval = node -e "import('./src/shared/sysmon.js').then(m => console.log(JSON.stringify(m.INTERVAL_MS)))" | ConvertFrom-Json
$defaults = node -e "import('./src/shared/sysmon.js').then(m => console.log(m.DEFAULT_METRICS.join(',')))"
$seg = @{}; $readCount = @{}
if ($Raw) { $rows | ForEach-Object { $_ -join '  ' } | Write-Host }
$busy = '?'; $failed = @{}
foreach ($r in $rows) { if ($r[0] -eq '@READS') { $readCount[$r[1]] = [int]$r[2] } elseif ($r[0] -eq '@BUSY') { $busy = $r[1] } elseif ($r[0] -eq '@SAMPLE') { if ($Raw) { Write-Host "값 $($r[1]): $($r[2])" } } elseif ($r[0] -eq '@FAIL') { $failed[$r[1]] = "$($r[2])번 실패: $($r[3])" } else { $seg[$r[0]] = $r } }
# 빈 구간 평균: 표시 한 쌍마다 생기는 고정 비용(재는 쪽의 WMI 질의 등)
$empties = 0..3 | ForEach-Object { ,$seg["empty$_"] }  # 쉼표: 배열이 낱개로 풀리지 않게
$e = [pscustomobject]@{
  wall = ($empties | ForEach-Object { [double]$_[1] } | Measure-Object -Average).Average
  app = ($empties | ForEach-Object { [double]$_[2] } | Measure-Object -Average).Average
  wmi = ($empties | ForEach-Object { [double]$_[3] } | Measure-Object -Average).Average
}
# 시간에 비례하는 바탕값(초당): 쉬는 구간에서 고정 비용을 뺀 나머지
$idle = $seg['idle']; $idleExtra = [Math]::Max(0.1, [double]$idle[1] - $e.wall)
$appIdle = [Math]::Max(0.0, ([double]$idle[2] - $e.app) / $idleExtra)   # Electron 자체가 쉬면서 쓰는 CPU
$wmiNoise = [Math]::Max(0.0, ([double]$idle[3] - $e.wmi) / $idleExtra)  # 다른 프로그램이 일으키는 WMI 사용
# 구간 값에서 고정 비용과, 빈 구간보다 길었던 시간만큼의 바탕값을 뺀다.
$net = { param($s, $i, $rate, $fixed) [Math]::Max(0.0, [double]$s[$i] - $fixed - $rate * [Math]::Max(0.0, [double]$s[1] - $e.wall)) }

$table = foreach ($m in $readCount.Keys) {
  $s = $seg[$m]; $n = $readCount[$m]
  $app = (& $net $s 2 $appIdle $e.app) / $n
  $wmi = (& $net $s 3 $wmiNoise $e.wmi) / $n
  $perMin = 60000 / $interval.$m
  $warm = $seg["$m@warm"]
  [pscustomobject]@{
    항목 = $m; '읽은 횟수' = $n; '1회 앱(초)' = [Math]::Round($app, 3); '1회 WMI(초)' = [Math]::Round($wmi, 3); '분당 횟수' = $perMin
    '컴퓨터 전체(%p)' = [Math]::Round(100 * ($app + $wmi) * $perMin / (60 * $cores), 2)
    '처음 한 번(초)' = [Math]::Round((& $net $warm 2 $appIdle $e.app) + (& $net $warm 3 $wmiNoise $e.wmi), 1)
  }
}
$order = 'cpu','mem','net','disk','proc','gpu','temp'
$table = $table | Sort-Object { [array]::IndexOf($order, $_.항목) }
$table | Format-Table -AutoSize | Out-String -Width 200 | Write-Host
$sum = { param($list) ($table | Where-Object { $list -contains $_.항목 } | Measure-Object '컴퓨터 전체(%p)' -Sum).Sum }
$def = & $sum ($defaults -split ','); $all = & $sum $order
Write-Host ("기본 항목({0}) 합 +{1:N2}%p · 모든 항목 합 +{2:N2}%p · 기준 ≤ {3}%p · 코어 {4}개 · 뺀 바탕값: 앱 {5:N3} · WMI {6:N3} CPU초/초, 표시 한 쌍 {7:N2}+{8:N2} CPU초" -f $defaults, $def, $all, $LimitPp, $cores, $appIdle, $wmiNoise, $e.app, $e.wmi)
Write-Host "측정 중 이 컴퓨터 전체 CPU 사용률 $busy% (바쁠수록 읽기 1회 비용이 커짐: 98% 에서 약 2배였음)"
Write-Host "포함 안 됨: 앱 화면 그리기(이전 측정에서 CPU·메모리 칸 ≈0), 백신 등 간접 비용."
if ($failed.Count) {
  $failed.GetEnumerator() | ForEach-Object { Write-Host "실패 $($_.Key): $($_.Value)" }
  Write-Host '읽기 실패가 있어 이 결과는 믿을 수 없음'; exit 2
}
if ($all -gt $LimitPp) { Write-Host '기준 초과'; exit 1 }
Write-Host '기준 이내'
