// Screenshot of the 1C client window (Windows): PrintWindow on the largest visible window of the
// client process or its children. Run through PowerShell so no native module is needed.
import { spawnSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const SCRIPT = String.raw`param([int]$ProcessId, [string]$Path)
$ErrorActionPreference = "Stop"
Add-Type -AssemblyName System.Drawing
Add-Type @"
using System;
using System.Runtime.InteropServices;
public static class OnecShot {
  public delegate bool EnumProc(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc f, IntPtr l);
  [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h, IntPtr dc, uint flags);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static IntPtr Largest(uint[] pids) {
    IntPtr best = IntPtr.Zero; long area = 0;
    EnumWindows(delegate (IntPtr h, IntPtr l) {
      uint p; GetWindowThreadProcessId(h, out p);
      if (Array.IndexOf(pids, p) >= 0 && IsWindowVisible(h)) {
        RECT r; GetWindowRect(h, out r);
        long a = (long)(r.Right - r.Left) * (r.Bottom - r.Top);
        if (a > area) { area = a; best = h; }
      }
      return true;
    }, IntPtr.Zero);
    return best;
  }
}
"@
[OnecShot]::SetProcessDPIAware() | Out-Null
$pids = @([uint32]$ProcessId)
Get-CimInstance Win32_Process -Filter "ParentProcessId=$ProcessId" | ForEach-Object { $pids += [uint32]$_.ProcessId }
$h = [OnecShot]::Largest([uint32[]]$pids)
if ($h -eq [IntPtr]::Zero) { Write-Output "error: no visible window"; exit 0 }
$r = New-Object OnecShot+RECT
[OnecShot]::GetWindowRect($h, [ref]$r) | Out-Null
$w = $r.Right - $r.Left; $ht = $r.Bottom - $r.Top
$bmp = New-Object System.Drawing.Bitmap $w, $ht
$g = [System.Drawing.Graphics]::FromImage($bmp)
$dc = $g.GetHdc()
$ok = [OnecShot]::PrintWindow($h, $dc, 2)
$g.ReleaseHdc($dc); $g.Dispose()
$bmp.Save($Path, [System.Drawing.Imaging.ImageFormat]::Png); $bmp.Dispose()
if ($ok) { Write-Output "ok $($w)x$($ht)" } else { Write-Output "error: PrintWindow failed" }
`;

/** Capture the client window to a PNG. Returns "ok WxH" or "error: ...". */
export function captureWindow(pid: number, path: string, workDir: string): string {
  if (process.platform !== "win32") return "error: screenshots of the 1C window need Windows";
  const script = join(workDir, "shot.ps1");
  writeFileSync(script, SCRIPT);
  const r = spawnSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", script, String(pid), path], {
    encoding: "utf8",
    timeout: 30_000,
    windowsHide: true,
  });
  const out = `${r.stdout ?? ""}`.trim().split(/\r?\n/).pop() ?? "";
  if (r.status !== 0 || !out) return `error: ${(r.stderr || r.error?.message || "powershell failed").trim().slice(0, 300)}`;
  return out;
}
