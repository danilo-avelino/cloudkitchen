@echo off
rem PDV para Windows: abre o PDV em tela cheia, fica na bandeja e imprime cada pedido novo.
rem Gerado em PDV > Configurar (o app preenche o endereco em $url e o icone em $icoData). Aqui em cima, so ASCII.
set "PDV_BAT=%~f0"
set "PDV_ARG=%~1"
start "" /min powershell -NoProfile -STA -WindowStyle Hidden -Command "$t=[IO.File]::ReadAllText($env:PDV_BAT); Invoke-Expression $t.Substring($t.LastIndexOf('#INICIO'))"
exit /b
#INICIO
# Duas janelas do Chrome no mesmo perfil (login compartilhado):
#   oculta  -> $url com ?impressao=1, imprime sozinha; o titulo dela diz se esta funcionando
#   visivel -> $url com ?pdv=1, em tela cheia, abre junto com o programa; fechar nao para a impressao
$url = '__URL__'
$icoData = '__ICO__'
$batUrl = '__BAT__'
$appName = 'PDV'
$id = 'CloudKitchenPDV'
Add-Type -AssemblyName System.Windows.Forms, System.Drawing
[Windows.Forms.Application]::EnableVisualStyles()
Add-Type @'
using System; using System.Collections.Generic; using System.Runtime.InteropServices; using System.Text;
public static class PdvWin {
  delegate bool Cb(IntPtr h, IntPtr l);
  [DllImport("user32.dll")] static extern bool EnumWindows(Cb cb, IntPtr l);
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetClassName(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
  [DllImport("user32.dll")] static extern IntPtr GetWindow(IntPtr h, uint cmd);
  [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr h);
  [DllImport("user32.dll")] public static extern bool ShowWindow(IntPtr h, int cmd);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
  public struct Rect { public int L, T, R, B; }
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr h, out Rect r);
  public static int[] Size(IntPtr h) { Rect r; GetWindowRect(h, out r); return new int[] { r.R - r.L, r.B - r.T }; }
  [DllImport("user32.dll")] public static extern bool PostMessage(IntPtr h, uint m, IntPtr w, IntPtr l);
  [StructLayout(LayoutKind.Sequential)] struct LastInput { public uint Size, Time; }
  [DllImport("user32.dll")] static extern bool GetLastInputInfo(ref LastInput i);
  public static double IdleSeconds() { var i = new LastInput(); i.Size = 8; GetLastInputInfo(ref i); return unchecked((uint)Environment.TickCount - i.Time) / 1000.0; }
  public static string Title(IntPtr h) { var s = new StringBuilder(300); GetWindowText(h, s, 300); return s.ToString(); }
  // Janelas principais (com titulo e sem dona) de um processo do Chrome.
  public static IntPtr[] Of(int pid) {
    var r = new List<IntPtr>();
    EnumWindows((h, l) => { uint p; GetWindowThreadProcessId(h, out p);
      if (p == pid && GetWindow(h, 4) == IntPtr.Zero) { var c = new StringBuilder(64); GetClassName(h, c, 64); if (c.ToString() == "Chrome_WidgetWin_1" && Title(h) != "") r.Add(h); }
      return true; }, IntPtr.Zero);
    return r.ToArray();
  }
}
'@

function Show-Error($text) { [void][Windows.Forms.MessageBox]::Show($text, $appName, 'OK', 'Warning') }

$exe = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) { Show-Error 'Instale o Google Chrome e tente de novo.'; return }

# Perfil separado: o login fica salvo aqui e o navegador do dia a dia não muda.
$leaf = Split-Path $exe -Leaf
$dir = Join-Path $env:LOCALAPPDATA ($id + '\' + $leaf.Replace('.exe', ''))
$cfg = Join-Path $dir 'impressora.txt'
$copy = Join-Path $dir 'pdv-impressao.bat'
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'PDV Cloud Kitchen.lnk'
$fromWindows = $env:PDV_ARG -eq '/bandeja'
$updating = $env:PDV_ARG -eq '/atualizar'

# Um programa só: abrir de novo mostra a janela; um arquivo mais novo substitui o que está aberto.
$evOpen = New-Object Threading.EventWaitHandle($false, 'AutoReset', "Local\$id-abrir")
$evQuit = New-Object Threading.EventWaitHandle($false, 'AutoReset', "Local\$id-sair")
$mutex = New-Object Threading.Mutex($false, "Local\$id")
function Enter-Mutex($ms) { try { $mutex.WaitOne($ms) } catch [Threading.AbandonedMutexException] { $true } }
if (-not (Enter-Mutex 0)) {
  if ((Test-Path $copy) -and [IO.File]::ReadAllText($copy) -eq [IO.File]::ReadAllText($env:PDV_BAT)) {
    if (-not $fromWindows) { [void]$evOpen.Set() }
    return
  }
  [void]$evQuit.Set()
  if (-not (Enter-Mutex 20000)) { Show-Error 'O programa já está aberto. Saia dele pelo ícone na bandeja e tente de novo.'; return }
}
[void]$evQuit.Reset(); [void]$evOpen.Reset()
[void][IO.Directory]::CreateDirectory("$dir\Default")

# ---- Atalhos com a baleia: Inicializar (abre com o Windows) e área de trabalho ----
$ico = Join-Path $dir 'pdv.ico'
[IO.File]::WriteAllBytes($ico, [Convert]::FromBase64String($icoData))
function New-Link($path, $arguments) {
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($path)
  $s.TargetPath = $copy; $s.Arguments = $arguments; $s.WorkingDirectory = $dir; $s.WindowStyle = 7; $s.IconLocation = "$ico,0"; $s.Save()
}
function Set-AutoStart($on) {
  if ($on) { New-Link $link '/bandeja' } elseif (Test-Path $link) { Remove-Item $link }
}
# Atalhos com o nome antigo: troca pelos novos, mantendo a escolha de abrir com o Windows.
$oldName = 'PDV - Impressao automatica.lnk'
$oldStart = Join-Path ([Environment]::GetFolderPath('Startup')) $oldName
$oldDesktop = Join-Path ([Environment]::GetFolderPath('Desktop')) $oldName
if ((Test-Path $link) -or (Test-Path $oldStart)) { Set-AutoStart $true }
foreach ($o in $oldStart, $oldDesktop) { if (Test-Path $o) { Remove-Item $o } }
if ($env:PDV_BAT -ne $copy) { # arquivo recém-baixado: instala
  Copy-Item -LiteralPath $env:PDV_BAT -Destination $copy -Force
  if (-not $updating) { New-Link (Join-Path ([Environment]::GetFolderPath('Desktop')) 'PDV Cloud Kitchen.lnk') '' }
}

# ---- Chrome ----
$script:printWnd = [IntPtr]::Zero
$script:chromePid = 0
function Get-ChromePid {
  if ($script:chromePid -and (Get-Process -Id $script:chromePid -ErrorAction SilentlyContinue)) { return $script:chromePid }
  $p = Get-CimInstance Win32_Process -Filter "Name='$leaf'" | Where-Object { $_.CommandLine -like "*$dir*" -and $_.CommandLine -notlike '*--type=*' } | Select-Object -First 1
  $script:chromePid = if ($p) { [int]$p.ProcessId } else { 0 }
  $script:chromePid
}
function Get-Windows { $p = Get-ChromePid; if ($p) { @([PdvWin]::Of($p)) } else { @() } }
function Start-Chrome($address, $style) {
  Start-Process $exe -WindowStyle $style -ArgumentList @("--user-data-dir=`"$dir`"", '--kiosk-printing', "--app=$address", '--no-first-run', '--no-default-browser-check',
    '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    '--disable-features=LocalNetworkAccessChecks') # deixa a página falar com o Receive-Page
}
function Stop-Chrome {
  foreach ($h in Get-Windows) { [void][PdvWin]::PostMessage($h, 0x10, [IntPtr]::Zero, [IntPtr]::Zero) }
  for ($i = 0; $i -lt 50 -and (Get-ChromePid); $i++) { Start-Sleep -Milliseconds 200 }
  if (Get-ChromePid) { Stop-Process -Id $script:chromePid -Force -ErrorAction SilentlyContinue; Start-Sleep 1 }
  $script:printWnd = [IntPtr]::Zero
}
function Start-PrintWindow {
  if ([PdvWin]::IsWindow($script:printWnd)) {
    [void][PdvWin]::PostMessage($script:printWnd, 0x10, [IntPtr]::Zero, [IntPtr]::Zero); Start-Sleep 1
  }
  $before = @(Get-Windows)
  Start-Chrome $url.Replace('#', '?impressao=1#') 'Minimized'
  $script:printWnd = [IntPtr]::Zero
  for ($i = 0; $i -lt 300; $i++) {
    $new = @(Get-Windows | Where-Object { $before -notcontains $_ })
    if ($new.Count) { $script:printWnd = $new[0]; [void][PdvWin]::ShowWindow($new[0], 0); return }
    Start-Sleep -Milliseconds 50
  }
}
function Get-PdvWindow { @(Get-Windows | Where-Object { $_ -ne $script:printWnd -and [PdvWin]::IsWindowVisible($_) }) | Select-Object -First 1 }
function Open-Pdv {
  $h = Get-PdvWindow
  $new = -not $h
  if ($new) {
    Start-Chrome $url.Replace('#', '?pdv=1#') 'Normal'
    for ($i = 0; $i -lt 150 -and -not $h; $i++) { Start-Sleep -Milliseconds 100; $h = Get-PdvWindow }
    if (-not $h) { return }
  }
  # A janela nasce minimizada, como a da impressão.
  if ([PdvWin]::IsIconic($h)) { [void][PdvWin]::ShowWindow($h, 9) }
  [void][PdvWin]::SetForegroundWindow($h)
  # Tela cheia: aperta F11 na janela nova até ela cobrir o monitor.
  # Espera o efeito antes de apertar de novo: em computador lento, dois F11 seguidos desfazem a tela cheia.
  for ($i = 0; $new -and $i -lt 3; $i++) {
    for ($k = 0; $k -lt $(if ($i) { 12 } else { 3 }); $k++) {
      Start-Sleep -Milliseconds 500
      $b = [Windows.Forms.Screen]::FromHandle($h).Bounds; $s = [PdvWin]::Size($h)
      if ([Math]::Abs($s[0] - $b.Width) -le 2 -and [Math]::Abs($s[1] - $b.Height) -le 2) { return } # o Chrome às vezes usa 1 ponto a menos
    }
    [void][PdvWin]::PostMessage($h, 0x100, [IntPtr]0x7A, [IntPtr]0x570001); [void][PdvWin]::PostMessage($h, 0x101, [IntPtr]0x7A, [IntPtr]::Zero)
  }
}

# ---- Atualização automática: confere o arquivo do site e se substitui com o computador parado ----
[Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor 3072 # TLS 1.2
$mine = [IO.File]::ReadAllText($env:PDV_BAT) -replace "`r?`n", "`r`n"
$newBat = Join-Path $dir 'novo.bat'
$script:web = $null; $script:nextCheck = (Get-Date).AddMinutes(1); $script:hasUpdate = $false
function Update-Program($title) {
  if ($script:hasUpdate) {
    if ([PdvWin]::IdleSeconds() -lt 300 -or $title -like '*CUPOM*') { return }
    $script:hasUpdate = $false
    Start-Process $newBat -ArgumentList '/atualizar' -WindowStyle Hidden # ele pede para este sair
  } elseif ($script:web) {
    if (-not $script:web.IsCompleted) { return }
    $task = $script:web; $script:web = $null
    if ($task.Status -ne 'RanToCompletion') { return } # sem internet: tenta na próxima
    # Os marcadores vão partidos para não serem trocados aqui dentro.
    $t = ($task.Result -replace "`r?`n", "`r`n").Replace('__UR' + 'L__', $url).Replace('__IC' + 'O__', $icoData).Replace('__BA' + 'T__', $batUrl)
    if ($t -ceq $mine -or -not $t.StartsWith('@echo off') -or -not $t.TrimEnd().EndsWith('#FI' + 'M')) { return } # igual, ou veio pela metade
    try { [void][ScriptBlock]::Create($t.Substring($t.LastIndexOf('#INI' + 'CIO'))) } catch { return }
    [IO.File]::WriteAllText($newBat, $t); $script:hasUpdate = $true
  } elseif ((Get-Date) -gt $script:nextCheck -and $batUrl -like 'http*') {
    $script:nextCheck = (Get-Date).AddMinutes(10)
    $wc = New-Object Net.WebClient; $wc.Encoding = [Text.Encoding]::UTF8
    $script:web = $wc.DownloadStringTaskAsync("${batUrl}?v=$([DateTime]::Now.Ticks)")
  }
}

# ---- Configuração: impressora e abertura com o Windows ----
$script:printer = if (Test-Path $cfg) { [IO.File]::ReadAllText($cfg) } else { '' }
function Show-Setup {
  $names = @(Get-CimInstance Win32_Printer | Sort-Object Name | ForEach-Object { $_.Name })
  if (-not $names.Count) { Show-Error 'Nenhuma impressora instalada no Windows.'; return $false }
  $f = New-Object Windows.Forms.Form -Property @{ Text = $appName; ClientSize = '380,290'; FormBorderStyle = 'FixedDialog'; MaximizeBox = $false; MinimizeBox = $false; Icon = (New-Object Drawing.Icon $ico); StartPosition = 'CenterScreen'; TopMost = $true; Font = New-Object Drawing.Font('Segoe UI', 9.5) }
  $l = New-Object Windows.Forms.Label -Property @{ Text = 'Impressora padrão dos pedidos:'; Location = '16,14'; AutoSize = $true }
  $b = New-Object Windows.Forms.ListBox -Property @{ Location = '16,40'; Size = '348,150'; IntegralHeight = $false }
  [void]$b.Items.AddRange($names); $b.SelectedItem = $script:printer
  $c = New-Object Windows.Forms.CheckBox -Property @{ Text = 'Abrir sozinho sempre que o Windows ligar'; Location = '16,200'; AutoSize = $true; Checked = ((Test-Path $link) -or -not $script:printer) }
  $ok = New-Object Windows.Forms.Button -Property @{ Text = 'Salvar'; Location = '264,244'; Size = '100,32'; DialogResult = 'OK'; Enabled = ($b.SelectedIndex -ge 0) }
  $b.Add_SelectedIndexChanged({ $ok.Enabled = $b.SelectedIndex -ge 0 }.GetNewClosure())
  $f.Controls.AddRange(@($l, $b, $c, $ok)); $f.AcceptButton = $ok
  $saved = $f.ShowDialog() -eq 'OK'
  $name = [string]$b.SelectedItem; $auto = $c.Checked; $f.Dispose()
  if (-not $saved) { return $false }
  Set-AutoStart $auto
  if ($name -ne $script:printer) {
    # A impressora vira o destino fixo deste perfil. Só dá para gravar com o Chrome fechado; o login fica em outro arquivo.
    Stop-Chrome
    $state = @{ version = 2; recentDestinations = @(@{ id = $name; origin = 'local'; account = '' }); isHeaderFooterEnabled = $false } | ConvertTo-Json -Compress -Depth 5
    $prefs = @{ printing = @{ print_preview_sticky_settings = @{ appState = $state } } } | ConvertTo-Json -Compress -Depth 5
    [IO.File]::WriteAllText("$dir\Default\Preferences", $prefs)
    [IO.File]::WriteAllText($cfg, $name)
    $script:printer = $name
  }
  return $true
}
if (-not $script:printer -and -not (Show-Setup)) { return }

# ---- Impressora por categoria: a página manda o cupom em linhas e o programa imprime na impressora pedida ----
$site = ([Uri]$url).GetLeftPart('Authority')
$script:server = $null; $script:ctx = $null
try {
  $script:server = New-Object Net.HttpListener; $script:server.Prefixes.Add('http://localhost:47813/'); $script:server.Start()
  $script:ctx = $script:server.GetContextAsync()
} catch { $script:server = $null } # sem isto, tudo sai na impressora padrão
function Print-Ticket($name, $lines, $file) {
  $doc = New-Object Drawing.Printing.PrintDocument
  $doc.PrinterSettings.PrinterName = $name
  if (-not $doc.PrinterSettings.IsValid) { throw 'Impressora não encontrada' }
  if ($file) { $doc.PrinterSettings.PrintToFile = $true; $doc.PrinterSettings.PrintFileName = $file }
  $doc.DocumentName = 'PDV'
  $doc.PrintController = New-Object Drawing.Printing.StandardPrintController # sem janela de progresso
  $doc.OriginAtMargins = $false
  $fonts = @(11, 13, 14 | ForEach-Object { New-Object Drawing.Font('Courier New', $_, [Drawing.FontStyle]::Bold) })
  $mid = New-Object Drawing.StringFormat -Property @{ Alignment = 'Center' }; $left = New-Object Drawing.StringFormat
  # Medidas em centésimos de polegada: 80 mm = 315. O papel da térmica fica do tamanho do cupom.
  $page = $doc.DefaultPageSettings
  $width = [int][Math]::Min(283, $page.PrintableArea.Width - 8)
  $measure = $doc.PrinterSettings.CreateMeasurementGraphics(); $measure.PageUnit = 'Display'
  $rows = foreach ($l in $lines) {
    $x = if ($l.n) { 12 } else { 0 }
    $h = if ($l.hr) { 12 } else { [Math]::Ceiling($measure.MeasureString([string]$l.t, $fonts[[int]$l.s], ($width - $x)).Height) + 1 }
    [pscustomobject]@{ L = $l; X = $x; H = $h }
  }
  $measure.Dispose()
  if ($page.PaperSize.Width -le 354) {
    $doc.DefaultPageSettings.PaperSize = New-Object Drawing.Printing.PaperSize('PDV', $page.PaperSize.Width, [int](($rows | Measure-Object H -Sum).Sum + 60))
  }
  $state = @{ At = 0 }
  $doc.add_PrintPage({
    param($s, $e)
    $area = $e.PageSettings.PrintableArea; $y = 8; $bottom = $area.Height - 8
    while ($state.At -lt $rows.Count) {
      $r = $rows[$state.At]
      if ($y + $r.H -gt $bottom -and $y -gt 8) { $e.HasMorePages = $true; return }
      if ($r.L.hr) { $pen = New-Object Drawing.Pen([Drawing.Color]::Black, 1); $pen.DashStyle = 'Dash'; $e.Graphics.DrawLine($pen, 4, $y + 6, 4 + $width, $y + 6); $pen.Dispose() }
      else { $e.Graphics.DrawString([string]$r.L.t, $fonts[[int]$r.L.s], [Drawing.Brushes]::Black, (New-Object Drawing.RectangleF((4 + $r.X), $y, ($width - $r.X), $r.H)), $(if ($r.L.c) { $mid } else { $left })) }
      $y += $r.H; $state.At++
    }
    $e.HasMorePages = $false
  }.GetNewClosure())
  try { $doc.Print() } finally { $doc.Dispose(); $fonts | ForEach-Object { $_.Dispose() } }
}
function Receive-Page {
  for ($i = 0; $i -lt 20 -and $script:ctx -and $script:ctx.IsCompleted; $i++) {
    $c = $script:ctx.Result; $script:ctx = $script:server.GetContextAsync()
    $answer = @{ ok = $false }; $c.Response.StatusCode = 200
    try {
      if ($c.Request.Headers['Origin'] -ne $site) { $c.Response.StatusCode = 403 } # só o site do PDV imprime
      else {
        $c.Response.AddHeader('Access-Control-Allow-Origin', $site); $c.Response.AddHeader('Access-Control-Allow-Private-Network', 'true')
        if ($c.Request.RawUrl -eq '/impressoras') { $answer = @{ ok = $true; printers = @(Get-CimInstance Win32_Printer | Sort-Object Name | ForEach-Object { $_.Name }) } }
        elseif ($c.Request.RawUrl -eq '/imprimir' -and $c.Request.HttpMethod -eq 'POST') {
          $job = (New-Object IO.StreamReader($c.Request.InputStream, [Text.Encoding]::UTF8)).ReadToEnd() | ConvertFrom-Json
          Print-Ticket ([string]$job.printer) @($job.lines); $answer.ok = $true
        }
      }
    } catch { $answer = @{ ok = $false; error = "$_" } }
    try {
      $bytes = [Text.Encoding]::UTF8.GetBytes(($answer | ConvertTo-Json -Compress)); $c.Response.ContentType = 'application/json; charset=utf-8'
      $c.Response.OutputStream.Write($bytes, 0, $bytes.Length); $c.Response.Close()
    } catch { } # a página desistiu de esperar
  }
}

# ---- Bandeja ----
function New-TrayIcon($stopped) {
  $bmp = (New-Object Drawing.Icon $ico, 32, 32).ToBitmap()
  if ($stopped) {
    $g = [Drawing.Graphics]::FromImage($bmp); $g.SmoothingMode = 'AntiAlias'
    $g.FillEllipse([Drawing.Brushes]::White, 13, 13, 19, 19); $g.FillEllipse([Drawing.Brushes]::Red, 15, 15, 15, 15); $g.Dispose()
  }
  [Drawing.Icon]::FromHandle($bmp.GetHicon())
}
$iconOk = New-TrayIcon $false
$iconBad = New-TrayIcon $true
$tray = New-Object Windows.Forms.NotifyIcon -Property @{ Icon = $iconBad; Text = 'PDV: iniciando'; Visible = $true }
$menu = New-Object Windows.Forms.ContextMenuStrip
$status = $menu.Items.Add('Iniciando...'); $status.Enabled = $false
[void]$menu.Items.Add('-')
$menu.Items.Add('Abrir PDV').Add_Click({ Open-Pdv })
$menu.Items.Add('Configurar impressora...').Add_Click({ $old = $script:printer; if ((Show-Setup) -and $old -ne $script:printer) { Start-PrintWindow } })
[void]$menu.Items.Add('-')
$menu.Items.Add('Sair (para a impressão)').Add_Click({ [Windows.Forms.Application]::Exit() })
$tray.ContextMenuStrip = $menu
$tray.Add_MouseClick({ if ($_.Button -eq 'Left') { Open-Pdv } })
$tray.Add_BalloonTipClicked({ Open-Pdv })

$script:okState = $null; $script:badSince = Get-Date; $script:warned = $false; $script:relaunched = Get-Date
$timer = New-Object Windows.Forms.Timer -Property @{ Interval = 1000 }
$timer.Add_Tick({
  $timer.Stop()
  try {
    if ($evQuit.WaitOne(0)) { [Windows.Forms.Application]::Exit(); return }
    if ($evOpen.WaitOne(0)) { Open-Pdv }
    Receive-Page
    # Botão Minimizar do PDV (em tela cheia não há moldura): a página pede pelo título.
    foreach ($h in Get-Windows) { if ([PdvWin]::Title($h) -like '*PDV-MINIMIZAR*' -and -not [PdvWin]::IsIconic($h)) { [void][PdvWin]::ShowWindow($h, 6) } }
    $now = Get-Date
    $alive = [PdvWin]::IsWindow($script:printWnd)
    # O Chrome pode mostrar a janela de novo ao terminar de abrir.
    if ($alive -and [PdvWin]::IsWindowVisible($script:printWnd)) { [void][PdvWin]::ShowWindow($script:printWnd, 0) }
    $title = if ($alive) { [PdvWin]::Title($script:printWnd) } else { '' }
    # Janela morta, ou parada numa página de erro (sem o título do PDV): abre outra.
    if ((-not $alive -and ($now - $script:relaunched).TotalSeconds -gt 5) -or ($title -notlike '*PDV-*' -and ($now - $script:relaunched).TotalSeconds -gt 120)) {
      $script:relaunched = $now; Start-PrintWindow
    }
    $good = $title -like '*PDV-IMPRIMINDO*'
    if ($good) { $script:badSince = $now; $script:warned = $false }
    elseif (-not $script:warned -and ($now - $script:badSince).TotalSeconds -gt 40) {
      $script:warned = $true
      $tray.ShowBalloonTip(15000, 'A impressão dos pedidos está parada', 'Clique aqui para abrir o PDV e confira o login e a internet.', 'Warning')
    }
    if ($good -ne $script:okState) {
      if ($good -and $null -ne $script:okState) { $tray.ShowBalloonTip(5000, 'Impressão automática ligada', 'Os pedidos saem mesmo com a janela do PDV fechada.', 'Info') }
      $script:okState = $good
      $tray.Icon = if ($good) { $iconOk } else { $iconBad }
      $tray.Text = if ($good) { 'PDV: imprimindo os pedidos' } else { 'PDV: impressão parada' }
    }
    Update-Program $title
    $status.Text = $(if ($good) { 'Imprimindo em ' } else { 'Parada: confira login e internet - ' }) + $script:printer
  } finally { $timer.Start() }
})

try {
  Stop-Chrome # sobra de uma execução anterior imprimiria em dobro
  Start-PrintWindow
  $script:relaunched = Get-Date
  Open-Pdv
  $timer.Start()
  [Windows.Forms.Application]::Run()
} finally {
  $timer.Dispose(); $tray.Visible = $false; $tray.Dispose()
  Stop-Chrome
  if ($script:server) { $script:server.Close() }
  $mutex.ReleaseMutex()
}
#FIM
