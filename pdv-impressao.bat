@echo off
rem Janela do PDV que imprime cada pedido novo sem abrir o dialogo do Windows.
rem Gerado em PDV > Configurar (o app preenche o endereco em $url). So ASCII aqui.
title Impressao automatica do PDV
set "PDV_BAT=%~f0"
powershell -NoProfile -Command "$t=[IO.File]::ReadAllText($env:PDV_BAT); Invoke-Expression $t.Substring($t.LastIndexOf('#INICIO'))"
exit /b
#INICIO
$url = '__URL__'
$exe = @(
  "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
  "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe",
  "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe"
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $exe) { Read-Host 'Instale o Google Chrome e tente de novo. ENTER para sair'; return }

# Perfil separado: o login fica salvo aqui e o navegador do dia a dia nao muda.
$name = Split-Path $exe -Leaf
$dir = Join-Path $env:LOCALAPPDATA ('CloudKitchenPDV\' + $name.Replace('.exe', ''))
$cfg = Join-Path $dir 'impressora.txt'

# Abrir com o Windows: atalho na pasta Inicializar, apontando para uma copia deste arquivo.
$copy = Join-Path $dir 'pdv-impressao.bat'
$link = Join-Path ([Environment]::GetFolderPath('Startup')) 'PDV - Impressao automatica.lnk'
function Set-AutoStart($on) {
  if (-not $on) {
    if (Test-Path $link) { Remove-Item $link }
    Write-Host 'Abrir com o Windows: DESLIGADO'; return
  }
  [void][IO.Directory]::CreateDirectory($dir)
  if ($env:PDV_BAT -ne $copy) { Copy-Item -LiteralPath $env:PDV_BAT -Destination $copy -Force }
  $s = (New-Object -ComObject WScript.Shell).CreateShortcut($link)
  $s.TargetPath = $copy; $s.WorkingDirectory = $dir; $s.Save()
  Write-Host 'Abrir com o Windows: LIGADO'
}

if (Get-CimInstance Win32_Process -Filter "Name='$name'" | Where-Object { $_.CommandLine -like "*$dir*" }) {
  Write-Host 'A janela de impressao ja esta aberta. Para trocar a impressora, feche a janela e abra este arquivo de novo.'
  Start-Sleep 6; return
}

$printers = @(Get-CimInstance Win32_Printer | Sort-Object Name | ForEach-Object { $_.Name })
$printer = if (Test-Path $cfg) { [IO.File]::ReadAllText($cfg) } else { '' }
if ($printers -contains $printer) {
  $auto = Test-Path $link
  Write-Host "Impressora: $printer"
  Write-Host ('Abrir com o Windows: ' + $(if ($auto) { 'LIGADO' } else { 'DESLIGADO' }))
  Write-Host ('  T - trocar de impressora')
  Write-Host ('  A - ' + $(if ($auto) { 'desligar' } else { 'ligar' }) + ' a abertura com o Windows')
  & choice.exe /c TAN /n /t 4 /d N /m 'Aperte T ou A, ou aguarde 4 segundos'
  if ($LASTEXITCODE -eq 1) { $printer = '' }
  elseif ($LASTEXITCODE -eq 2) { Set-AutoStart (-not $auto) }
  elseif ($auto) { Set-AutoStart $true } # atualiza a copia se o arquivo foi baixado de novo
} else { $printer = '' }

if (-not $printer) {
  if (-not $printers.Count) { Read-Host 'Nenhuma impressora instalada no Windows. ENTER para sair'; return }
  Write-Host 'Qual e a impressora termica dos pedidos?'
  for ($i = 0; $i -lt $printers.Count; $i++) { Write-Host ('  {0} - {1}' -f ($i + 1), $printers[$i]) }
  do { $n = 0; $ok = [int]::TryParse((Read-Host 'Digite o numero e aperte ENTER'), [ref]$n) } until ($ok -and $n -ge 1 -and $n -le $printers.Count)
  $printer = $printers[$n - 1]
  # A impressora escolhida vira o destino fixo deste perfil. O login fica fora deste arquivo.
  $state = @{ version = 2; recentDestinations = @(@{ id = $printer; origin = 'local'; account = '' }); isHeaderFooterEnabled = $false } | ConvertTo-Json -Compress -Depth 5
  $prefs = @{ printing = @{ print_preview_sticky_settings = @{ appState = $state } } } | ConvertTo-Json -Compress -Depth 5
  [void][IO.Directory]::CreateDirectory("$dir\Default")
  [IO.File]::WriteAllText("$dir\Default\Preferences", $prefs)
  [IO.File]::WriteAllText($cfg, $printer)
  do { $r = Read-Host 'Abrir sozinho sempre que o Windows ligar? (S/N)' } until ($r -match '^[sn]')
  Set-AutoStart ($r -match '^s')
}

Start-Process $exe -ArgumentList @("--user-data-dir=`"$dir`"", '--kiosk-printing', "--app=$url", '--no-first-run', '--no-default-browser-check',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding')
