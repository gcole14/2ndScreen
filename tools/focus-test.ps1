# Focus-steal test: injects a real touch (and then a mouse click) onto the
# secondary display and reports whether the foreground window changed.
# Run it while some other window (ideally your game) is in the foreground.
#   -Taps "x,y[,holdMs];x,y..."  taps a list of screen points instead (no click test).
#   -Swipes "x1,y1,x2,y2[,ms];..."  drags a finger from one point to another.
param([int]$X = -1, [int]$Y = -1, [string]$Taps = '', [string]$Swipes = '')

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class FT {
  [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X, Y; }
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int L, T, R, B; }
  [StructLayout(LayoutKind.Sequential)] public struct POINTER_INFO {
    public uint pointerType, pointerId, frameId, pointerFlags; public IntPtr sourceDevice, hwndTarget;
    public POINT ptPixelLocation, ptHimetricLocation, ptPixelLocationRaw, ptHimetricLocationRaw;
    public uint dwTime, historyCount; public int InputData; public uint dwKeyStates; public ulong PerformanceCount; public int ButtonChangeType; }
  [StructLayout(LayoutKind.Sequential)] public struct POINTER_TOUCH_INFO {
    public POINTER_INFO pointerInfo; public uint touchFlags, touchMask; public RECT rcContact, rcContactRaw; public uint orientation, pressure; }
  [StructLayout(LayoutKind.Sequential)] public struct MOUSEINPUT { public int dx, dy; public uint mouseData, dwFlags, time; public IntPtr extra; }
  [StructLayout(LayoutKind.Sequential)] public struct INPUT { public uint type; public MOUSEINPUT mi; public ulong pad; }
  [DllImport("user32.dll")] public static extern bool SetProcessDpiAwarenessContext(IntPtr v);
  [DllImport("user32.dll")] public static extern bool InitializeTouchInjection(uint max, uint mode);
  [DllImport("user32.dll", SetLastError=true)] public static extern bool InjectTouchInput(uint count, [In] POINTER_TOUCH_INFO[] c);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT p);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern uint SendInput(uint n, INPUT[] i, int size);
  public static string Fg() { var h = GetForegroundWindow(); var sb = new StringBuilder(256); GetWindowText(h, sb, 256); return h.ToString("X") + " '" + sb + "'"; }
  public static bool Touch(int x, int y) { return Touch(x, y, 60); }
  public static bool Touch(int x, int y, int holdMs) {
    var c = new POINTER_TOUCH_INFO();
    c.pointerInfo.pointerType = 2; c.pointerInfo.pointerId = 0;
    c.pointerInfo.ptPixelLocation.X = x; c.pointerInfo.ptPixelLocation.Y = y;
    c.touchMask = 7; c.orientation = 90; c.pressure = 32000;
    c.rcContact.L = x - 4; c.rcContact.R = x + 4; c.rcContact.T = y - 4; c.rcContact.B = y + 4;
    c.pointerInfo.pointerFlags = 0x10000 | 0x2 | 0x4;           // DOWN|INRANGE|INCONTACT
    if (!InjectTouchInput(1, new[] { c })) return false;
    // A held contact must keep sending UPDATE frames or Windows cancels it.
    c.pointerInfo.pointerFlags = 0x20000 | 0x2 | 0x4;           // UPDATE|INRANGE|INCONTACT
    for (int t = 0; t < holdMs; t += 30) { System.Threading.Thread.Sleep(30); if (holdMs > 60) InjectTouchInput(1, new[] { c }); }
    c.pointerInfo.pointerFlags = 0x40000;                       // UP
    return InjectTouchInput(1, new[] { c });
  }
  public static bool Swipe(int x1, int y1, int x2, int y2, int ms) {
    var c = new POINTER_TOUCH_INFO();
    c.pointerInfo.pointerType = 2; c.pointerInfo.pointerId = 0;
    c.touchMask = 7; c.orientation = 90; c.pressure = 32000;
    int steps = System.Math.Max(2, ms / 16);
    for (int i = 0; i <= steps + 1; i++) {
      int k = System.Math.Min(i, steps);
      int x = x1 + (x2 - x1) * k / steps, y = y1 + (y2 - y1) * k / steps;
      c.pointerInfo.ptPixelLocation.X = x; c.pointerInfo.ptPixelLocation.Y = y;
      c.rcContact.L = x - 4; c.rcContact.R = x + 4; c.rcContact.T = y - 4; c.rcContact.B = y + 4;
      c.pointerInfo.pointerFlags = i == 0 ? 0x10000u | 0x2 | 0x4    // DOWN|INRANGE|INCONTACT
        : i <= steps ? 0x20000u | 0x2 | 0x4                         // UPDATE|INRANGE|INCONTACT
        : 0x40000u;                                                 // UP
      if (!InjectTouchInput(1, new[] { c })) return false;
      if (i < steps) System.Threading.Thread.Sleep(16);
    }
    return true;
  }
  public static void Click(int x, int y) {
    POINT old; GetCursorPos(out old); SetCursorPos(x, y);
    var i = new INPUT[2]; i[0].type = 0; i[0].mi.dwFlags = 0x2; i[1].type = 0; i[1].mi.dwFlags = 0x4;
    SendInput(2, i, Marshal.SizeOf(typeof(INPUT)));
    System.Threading.Thread.Sleep(100); SetCursorPos(old.X, old.Y);
  }
}
'@
[void][FT]::SetProcessDpiAwarenessContext([IntPtr]-4)
Add-Type -AssemblyName System.Windows.Forms
$s = [System.Windows.Forms.Screen]::AllScreens | Where-Object { -not $_.Primary } | Select-Object -First 1
if ($X -lt 0) { $X = $s.Bounds.X + [int]($s.Bounds.Width / 2); $Y = $s.Bounds.Y + [int]($s.Bounds.Height / 2) }

$before = [FT]::Fg(); $p0 = New-Object FT+POINT; [void][FT]::GetCursorPos([ref]$p0)
"Foreground before : $before"
[void][FT]::InitializeTouchInjection(1, 1)
if ($Swipes) {
  foreach ($t in $Swipes -split ';') {
    $v = $t -split ',' | ForEach-Object { [int]$_ }
    $ms = if ($v.Count -gt 4) { $v[4] } else { 250 }
    "swipe ($($v[0]),$($v[1])) -> ($($v[2]),$($v[3])) in ${ms}ms: " + [FT]::Swipe($v[0], $v[1], $v[2], $v[3], $ms) + "  foreground now: " + [FT]::Fg()
    Start-Sleep -Milliseconds 700
  }
  $after = [FT]::Fg()
  "Foreground after swipes : $after -> " + $(if ($after -eq $before) { 'UNCHANGED (good)' } else { 'CHANGED (focus stolen)' })
  return
}
if ($Taps) {
  foreach ($t in $Taps -split ';') {
    $v = $t -split ',' | ForEach-Object { [int]$_ }
    $hold = if ($v.Count -gt 2) { $v[2] } else { 60 }
    "tap ($($v[0]),$($v[1])) hold ${hold}ms: " + [FT]::Touch($v[0], $v[1], $hold) + "  foreground now: " + [FT]::Fg()
    Start-Sleep -Milliseconds 700
  }
  $after = [FT]::Fg()
  "Foreground after taps : $after -> " + $(if ($after -eq $before) { 'UNCHANGED (good)' } else { 'CHANGED (focus stolen)' })
  return
}
"Inject touch at ($X,$Y): " + [FT]::Touch($X, $Y)
Start-Sleep -Milliseconds 400
$p1 = New-Object FT+POINT; [void][FT]::GetCursorPos([ref]$p1)
$afterTouch = [FT]::Fg()
"Foreground after touch : $afterTouch  -> " + $(if ($afterTouch -eq $before) { 'UNCHANGED (good)' } else { 'CHANGED (focus stolen)' })
"Cursor moved by touch  : " + $(if ($p0.X -ne $p1.X -or $p0.Y -ne $p1.Y) { "yes ($($p0.X),$($p0.Y)) -> ($($p1.X),$($p1.Y))" } else { 'no' })
[FT]::Click($X, $Y); Start-Sleep -Milliseconds 400
$afterClick = [FT]::Fg()
"Foreground after click : $afterClick  -> " + $(if ($afterClick -eq $before) { 'UNCHANGED (good)' } else { 'CHANGED (focus stolen)' })
