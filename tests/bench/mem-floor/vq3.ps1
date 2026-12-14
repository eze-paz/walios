param([string]$Tag, [int]$EveryMs = 1000, [string]$Out)
Add-Type -TypeDefinition @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class VQ3 {
  [StructLayout(LayoutKind.Sequential)] struct MBI { public IntPtr BaseAddress; public IntPtr AllocationBase; public uint AllocationProtect; public ushort PartitionId; public IntPtr RegionSize; public uint State; public uint Protect; public uint Type; }
  [DllImport("kernel32.dll")] static extern IntPtr OpenProcess(uint a, bool b, int pid);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
  [DllImport("kernel32.dll")] static extern IntPtr VirtualQueryEx(IntPtr h, IntPtr addr, out MBI m, IntPtr len);
  [DllImport("psapi.dll")] static extern bool QueryWorkingSetEx(IntPtr h, [In, Out] long[] pv, int cb);
  class A { public long res, com, ram; }
  static long[] buf = new long[2 * 16384];
  static long InRam(IntPtr h, long b, long sz) { long n = 0; long pages = sz >> 12; long done = 0;
    while (done < pages) { int k = (int)Math.Min(16384, pages - done); for (int i = 0; i < k; i++) { buf[2 * i] = b + ((done + i) << 12); buf[2 * i + 1] = 0; }
      if (!QueryWorkingSetEx(h, buf, k * 16)) return n << 12; for (int i = 0; i < k; i++) if ((buf[2 * i + 1] & 1) != 0) n++; done += k; }
    return n << 12; }
  public static string Snap(int pid) {
    IntPtr h = OpenProcess(0x0400, false, pid); if (h == IntPtr.Zero) return "{\"err\":\"open\"}";
    var by = new Dictionary<long, A>(); long addr = 0, total = 0, ram = 0; MBI m;
    while (addr < 0x7FFFFFFF0000L && VirtualQueryEx(h, new IntPtr(addr), out m, new IntPtr(Marshal.SizeOf(typeof(MBI)))) != IntPtr.Zero) {
      long sz = m.RegionSize.ToInt64(), b = m.BaseAddress.ToInt64(), ab = m.AllocationBase.ToInt64();
      if (m.State != 0x10000) { A a; if (!by.TryGetValue(ab, out a)) { a = new A(); by[ab] = a; } a.res += sz;
        if (m.State == 0x1000 && m.Type == 0x20000) { long r = InRam(h, b, sz); total += sz; ram += r; a.com += sz; a.ram += r; } }
      addr = b + sz; }
    CloseHandle(h);
    var cls = new Dictionary<long, long[]>(); foreach (A ac in by.Values) { if (ac.com == 0) continue; long key = ac.res >> 20; long[] v; if (!cls.TryGetValue(key, out v)) { v = new long[3]; cls[key] = v; } v[0]++; v[1] += ac.com; v[2] += ac.ram; }
    var cl = new List<KeyValuePair<long, long[]>>(cls); cl.Sort((x, y) => y.Value[2].CompareTo(x.Value[2])); var cs = new StringBuilder(); long restC = 0, restR = 0;
    for (int ci = 0; ci < cl.Count; ci++) { if (ci >= 9) { restC += cl[ci].Value[1]; restR += cl[ci].Value[2]; continue; } if (ci > 0) cs.Append(","); cs.Append("[" + cl[ci].Key + "," + cl[ci].Value[0] + "," + (cl[ci].Value[1] >> 20) + "," + (cl[ci].Value[2] >> 20) + "]"); }
    return "{\"com\":" + (total >> 20) + ",\"ram\":" + (ram >> 20) + ",\"cls\":[" + cs + "],\"rest\":[" + (restC >> 20) + "," + (restR >> 20) + "]}"; }
}
'@
$procId = 0; $n = 0
while ($true) {
  if ($n -lt 4) { $p = Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like "*$Tag*" -and $_.CommandLine -match '--type=renderer' } | Sort-Object PrivatePageCount -Descending | Select-Object -First 1; if ($p) { $procId = [int]$p.ProcessId; $n++ } }
  if ($procId) { $j = [VQ3]::Snap($procId); Add-Content -Path $Out -Value ('{"ts":' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + ',"pid":' + $procId + ',"v":' + $j + '}') -Encoding ascii }
  Start-Sleep -Milliseconds $EveryMs
}
