// Impressão de Requisições · fica na bandeja do Windows e imprime cada requisição nova.
// Só imprime e marca como impressa; separar e entregar continuam no sistema.
//
// Login: abre o navegador, que já está logado no sistema, e recebe dele um código em http://127.0.0.1:<porta>.
// A chave é <segredo criado aqui>.<código do navegador>: nenhum dos dois serve sozinho.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Printing;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace CloudKitchen {

static class Program {
  const string Id = "CloudKitchenImpressao";
  public const string Title = "Impressão de Requisições";
#if DEBUG
  public static readonly string Site = Environment.GetEnvironmentVariable("CK_SITE");
  public static readonly string Api = Environment.GetEnvironmentVariable("CK_API");
  public static readonly string Dir = Environment.GetEnvironmentVariable("CK_DIR");
  static readonly string Exe = Application.ExecutablePath; // não instala
#else
  public const string Site = "https://danilo-avelino.github.io/cloudkitchen/app/";
  public const string Api = "https://dnvrerivultswuirxnns.supabase.co/functions/v1/request-printer";
  public static readonly string Dir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), Id);
  static readonly string Exe = Path.Combine(Dir, "ImpressaoRequisicoes.exe");
#endif

  [STAThread]
  static void Main(string[] args) {
    Application.EnableVisualStyles();
    Application.SetCompatibleTextRenderingDefault(false);
    bool inTray = args.Contains("/bandeja"), installed = string.Equals(Application.ExecutablePath, Exe, StringComparison.OrdinalIgnoreCase);

    // Um programa só: abrir de novo mostra a janela; abrir um arquivo recém-baixado substitui o que está aberto.
    using (var open = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\" + Id + "-abrir"))
    using (var quit = new EventWaitHandle(false, EventResetMode.AutoReset, @"Local\" + Id + "-sair"))
    using (var mutex = new Mutex(false, @"Local\" + Id)) {
      if (!Lock(mutex, 0)) {
        if (installed) { if (!inTray) open.Set(); return; }
        quit.Set();
        if (!Lock(mutex, 15000)) { MessageBox.Show("O programa já está aberto. Saia dele pelo ícone perto do relógio e tente de novo.", Title); return; }
      }
      open.Reset(); quit.Reset();
      if (!installed) {
        try { Install(); } catch (Exception e) { MessageBox.Show("Não foi possível instalar: " + e.Message, Title); return; }
        mutex.ReleaseMutex();
        Process.Start(Exe);
        return;
      }
      using (var form = new MainForm(inTray)) {
        ThreadPool.RegisterWaitForSingleObject(open, (s, t) => form.Post(form.Open), null, -1, false);
        ThreadPool.RegisterWaitForSingleObject(quit, (s, t) => form.Post(form.Quit), null, -1, false);
        Application.Run(form);
      }
      mutex.ReleaseMutex();
    }
  }

  static bool Lock(Mutex m, int ms) { try { return m.WaitOne(ms); } catch (AbandonedMutexException) { return true; } }

  // Copia para a pasta do usuário (o arquivo de Downloads pode ser apagado) e cria o atalho na área de trabalho.
  static void Install() {
    bool first = !Directory.Exists(Dir);
    Directory.CreateDirectory(Dir);
    for (int i = 0; ; i++) { // o programa que acabou de sair ainda segura o arquivo por um instante
      try { File.WriteAllBytes(Exe, File.ReadAllBytes(Application.ExecutablePath)); break; }
      catch (IOException) when (i < 50) { Thread.Sleep(200); }
    }
    if (first) AutoStart = true;
    dynamic shell = Activator.CreateInstance(Type.GetTypeFromProgID("WScript.Shell"));
    dynamic link = shell.CreateShortcut(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.DesktopDirectory), Title + ".lnk"));
    link.TargetPath = Exe;
    link.WorkingDirectory = Dir;
    link.Save();
  }

  const string RunKey = @"Software\Microsoft\Windows\CurrentVersion\Run";
  public static bool AutoStart {
    get { using (var k = Registry.CurrentUser.OpenSubKey(RunKey)) return k?.GetValue(Id) != null; }
    set {
      using (var k = Registry.CurrentUser.CreateSubKey(RunKey))
        if (value) k.SetValue(Id, "\"" + Exe + "\" /bandeja"); else k.DeleteValue(Id, false);
    }
  }
}

// ---- Configurações deste computador ----
class Config {
  public string Key = "", Printer = "", Unit = "", User = "";
  public List<string> Done = new List<string>(); // impressas que o servidor ainda não confirmou: não podem sair de novo

  static string FilePath => Path.Combine(Program.Dir, "config.json");
  public static readonly JavaScriptSerializer Json = new JavaScriptSerializer();

  public static Config Load() {
    try {
      var c = Json.Deserialize<Config>(File.ReadAllText(FilePath));
      if (c.Key != "") c.Key = Encoding.UTF8.GetString(ProtectedData.Unprotect(Convert.FromBase64String(c.Key), null, DataProtectionScope.CurrentUser));
      return c;
    } catch { return new Config(); } // primeira vez, ou arquivo de outro usuário do Windows: entra de novo
  }
  // A chave fica cifrada para este usuário do Windows. Grava à parte e troca: queda de energia não deixa o arquivo pela metade.
  public void Save() {
    var copy = new Config { Printer = Printer, Unit = Unit, User = User, Done = Done };
    if (Key != "") copy.Key = Convert.ToBase64String(ProtectedData.Protect(Encoding.UTF8.GetBytes(Key), null, DataProtectionScope.CurrentUser));
    Directory.CreateDirectory(Program.Dir);
    string tmp = FilePath + ".tmp";
    File.WriteAllText(tmp, Json.Serialize(copy));
    if (File.Exists(FilePath)) File.Replace(tmp, FilePath, null); else File.Move(tmp, FilePath);
  }
}

// ---- Servidor (edge function request-printer) ----
#pragma warning disable 0649 // preenchidos pelo JSON
class Line { public string l, r; public int c, hr; }
class Ticket { public string id, title; public List<Line> lines; }
class Reply { public string unit, user; public List<Ticket> tickets; }
#pragma warning restore 0649

static class Server {
  static readonly HttpClient http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
  static Server() { ServicePointManager.FindServicePoint(new Uri(Program.Api)).ConnectionLeaseTimeout = 60000; } // refaz o DNS: o programa fica aberto por dias

  public static async Task<Reply> Call(string key, string action, IEnumerable<string> printed = null) {
    using (var req = new HttpRequestMessage(HttpMethod.Post, Program.Api)) {
      req.Headers.Add("x-printer-key", key);
      req.Content = new StringContent(Config.Json.Serialize(new { action, printed = printed ?? new string[0] }), Encoding.UTF8, "application/json");
      using (var res = await http.SendAsync(req)) {
        if (res.StatusCode == HttpStatusCode.Unauthorized) throw new UnauthorizedAccessException();
        res.EnsureSuccessStatusCode();
        return Config.Json.Deserialize<Reply>(await res.Content.ReadAsStringAsync());
      }
    }
  }
}

// ---- Papel ----
static class Paper {
  // Medidas em centésimos de polegada: 80 mm = 315. Na térmica, a folha fica do tamanho do cupom.
  public static void Print(string printer, List<Line> lines) {
    using (var doc = new PrintDocument())
    using (var font = new Font("Courier New", 11, FontStyle.Bold))
    using (var wrap = new StringFormat())
    using (var center = new StringFormat { Alignment = StringAlignment.Center })
    using (var right = new StringFormat(StringFormatFlags.NoWrap) { Alignment = StringAlignment.Far }) {
      doc.PrinterSettings.PrinterName = printer;
      if (!doc.PrinterSettings.IsValid) throw new InvalidPrinterException(doc.PrinterSettings);
      doc.DocumentName = Program.Title;
      doc.PrintController = new StandardPrintController(); // sem janela de progresso
      var page = doc.DefaultPageSettings;
      float width = Math.Min(283, page.PrintableArea.Width - 8);

      var heights = new List<float>(); var rightWidths = new List<float>();
      using (var g = doc.PrinterSettings.CreateMeasurementGraphics()) {
        g.PageUnit = GraphicsUnit.Display;
        foreach (var line in lines) {
          if (line.hr > 0) { heights.Add(12); rightWidths.Add(0); continue; }
          float rw = string.IsNullOrEmpty(line.r) ? 0 : g.MeasureString(line.r, font, new SizeF(2000, 100), right).Width + 2;
          rightWidths.Add(rw);
          heights.Add((float)Math.Ceiling(g.MeasureString(line.l, font, new SizeF(Math.Max(width - rw, 60), 5000), line.c > 0 ? center : wrap).Height) + 2);
        }
      }
      if (page.PaperSize.Width <= 354) page.PaperSize = new PaperSize("Requisicao", page.PaperSize.Width, (int)heights.Sum() + 60);

      int at = 0;
      doc.PrintPage += (s, e) => {
        float y = 8, bottom = e.PageSettings.PrintableArea.Height - 8;
        for (; at < lines.Count; at++) {
          var line = lines[at]; float h = heights[at], rw = rightWidths[at];
          if (y + h > bottom && y > 8) { e.HasMorePages = true; return; }
          if (line.hr > 0) {
            using (var pen = new Pen(Color.Black, line.hr > 1 ? 2 : 1) { DashStyle = line.hr > 1 ? DashStyle.Solid : DashStyle.Dash })
              e.Graphics.DrawLine(pen, 4, y + 6, 4 + width, y + 6);
          } else {
            e.Graphics.DrawString(line.l, font, Brushes.Black, new RectangleF(4, y, Math.Max(width - rw, 60), h), line.c > 0 ? center : wrap);
            if (rw > 0) e.Graphics.DrawString(line.r, font, Brushes.Black, new RectangleF(4 + width - rw, y, rw, h), right);
          }
          y += h;
        }
        e.HasMorePages = false;
      };
#if DEBUG
      var preview = Environment.GetEnvironmentVariable("CK_PREVIEW");
      if (!string.IsNullOrEmpty(preview)) {
        var pages = new PreviewPrintController();
        doc.PrintController = pages; doc.Print();
        foreach (var p in pages.GetPreviewPageInfo()) {
          int w = p.PhysicalSize.Width * 2, h = p.PhysicalSize.Height * 2;
          using (var bmp = new Bitmap(w, h)) {
            using (var g = Graphics.FromImage(bmp)) { g.Clear(Color.White); g.DrawImage(p.Image, 0, 0, w, h); }
            bmp.Save(Path.Combine(preview, DateTime.Now.Ticks + ".png"));
          }
        }
        return;
      }
#endif
      doc.Print();
    }
  }
}

// ---- Janela e bandeja ----
class MainForm : Form {
  static readonly Color Accent = ColorTranslator.FromHtml("#0b5670"), Ink = ColorTranslator.FromHtml("#16181b"), Muted = ColorTranslator.FromHtml("#5f666d"),
    Good = ColorTranslator.FromHtml("#1e7a4c"), Bad = ColorTranslator.FromHtml("#b42318");

  readonly Config cfg = Config.Load();
  readonly System.Windows.Forms.Timer timer = new System.Windows.Forms.Timer { Interval = 10000 };
  readonly NotifyIcon tray = new NotifyIcon();
  readonly Icon iconOk = Icon.ExtractAssociatedIcon(Application.ExecutablePath), iconBad;
  readonly Panel login = NewPanel(), home = NewPanel();
  readonly Label loginNote, status, unit, last;
  readonly Button enter, test;
  readonly ComboBox printers;
  TcpListener waiting;       // esperando o navegador
  DateTime? badSince;        // impressão parada desde
  bool warned, toldTray, hidden, quitting, cycling;

  static Panel NewPanel() => new Panel { Location = new Point(0, 84), Size = new Size(400, 256) };
  static T At<T>(Control parent, T c, int x, int y, int w, int h) where T : Control { c.SetBounds(x, y, w, h); parent.Controls.Add(c); return c; }
  static Label Say(Control parent, string text, int x, int y, int w, int h, float size = 9.5f, FontStyle style = FontStyle.Regular, Color? color = null) =>
    At(parent, new Label { Text = text, Font = new Font("Segoe UI", size, style), ForeColor = color ?? Ink, AutoEllipsis = true, UseMnemonic = false }, x, y, w, h);

  public MainForm(bool inTray) {
    hidden = inTray;
    AutoScaleDimensions = new SizeF(96, 96); AutoScaleMode = AutoScaleMode.Dpi;
    Text = Program.Title; Icon = iconOk; BackColor = Color.White; Font = new Font("Segoe UI", 9.5f);
    ClientSize = new Size(400, 340); FormBorderStyle = FormBorderStyle.FixedSingle; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
    At(this, new PictureBox { Image = iconOk.ToBitmap(), SizeMode = PictureBoxSizeMode.Zoom }, 28, 26, 32, 32);
    Say(this, Program.Title, 74, 28, 310, 30, 14, FontStyle.Bold);
    Controls.Add(login); Controls.Add(home);

    Say(login, "As requisições novas saem sozinhas na impressora deste computador.", 24, 6, 352, 44);
    enter = At(login, new Button { Text = "Entrar pelo navegador", FlatStyle = FlatStyle.Flat, BackColor = Accent, ForeColor = Color.White, Font = new Font("Segoe UI", 11, FontStyle.Bold), Cursor = Cursors.Hand }, 24, 60, 352, 48);
    enter.FlatAppearance.BorderSize = 0;
    enter.Click += (s, e) => Connect();
    loginNote = Say(login, "", 24, 120, 352, 90, 9.5f, FontStyle.Regular, Muted);

    status = Say(home, "", 24, 0, 352, 26, 11, FontStyle.Bold);
    unit = Say(home, "", 24, 28, 352, 20, 9.5f, FontStyle.Regular, Muted);
    Say(home, "Impressora", 24, 64, 200, 20);
    printers = At(home, new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList }, 24, 86, 240, 28);
    test = At(home, new Button { Text = "Imprimir teste" }, 272, 85, 104, 28);
    var auto = At(home, new CheckBox { Text = "Abrir junto com o Windows", Checked = Program.AutoStart }, 24, 126, 300, 24);
    last = Say(home, "", 24, 164, 352, 20, 9.5f, FontStyle.Regular, Muted);
    var leave = At(home, new LinkLabel { Text = "Sair desta conta", LinkColor = Accent }, 24, 216, 200, 20);

    ListPrinters();
    printers.DropDown += (s, e) => ListPrinters();
    printers.SelectionChangeCommitted += (s, e) => { cfg.Printer = (string)printers.SelectedItem; cfg.Save(); Cycle(); };
    test.Click += (s, e) => PrintTest();
    auto.CheckedChanged += (s, e) => Program.AutoStart = auto.Checked;
    leave.LinkClicked += (s, e) => SignOut();

    iconBad = WithRedDot(iconOk);
    var menu = new ContextMenuStrip();
    menu.Items.Add("Abrir", null, (s, e) => Open());
    menu.Items.Add("Sair (para a impressão)", null, (s, e) => Quit());
    tray.ContextMenuStrip = menu;
    tray.MouseClick += (s, e) => { if (e.Button == MouseButtons.Left) Open(); };
    tray.BalloonTipClicked += (s, e) => Open();
    timer.Tick += (s, e) => Cycle();
    timer.Start();
    Render();
    tray.Visible = true;
    Cycle();
  }

  // Aberto pelo Windows ao ligar: nasce só na bandeja.
  protected override void SetVisibleCore(bool value) {
    if (hidden) { hidden = false; value = false; if (!IsHandleCreated) CreateHandle(); }
    base.SetVisibleCore(value);
  }
  protected override void OnFormClosing(FormClosingEventArgs e) {
    if (!quitting && e.CloseReason == CloseReason.UserClosing) {
      e.Cancel = true; Hide();
      if (!toldTray && cfg.Key != "") { toldTray = true; tray.ShowBalloonTip(5000, "Continuo imprimindo aqui", "Para abrir de novo, clique na baleia perto do relógio.", ToolTipIcon.Info); }
    }
    base.OnFormClosing(e);
  }
  protected override void Dispose(bool disposing) { if (disposing) { tray.Dispose(); timer.Dispose(); } base.Dispose(disposing); }
  public void Post(Action action) { try { BeginInvoke(action); } catch (InvalidOperationException) { } } // janela já fechada
  public void Open() { Show(); WindowState = FormWindowState.Normal; TopMost = true; Activate(); TopMost = false; }
  public void Quit() { quitting = true; tray.Visible = false; Application.Exit(); }

  static Icon WithRedDot(Icon icon) {
    using (var bmp = new Bitmap(icon.ToBitmap(), 32, 32)) {
      using (var g = Graphics.FromImage(bmp)) {
        g.SmoothingMode = SmoothingMode.AntiAlias;
        g.FillEllipse(Brushes.White, 13, 13, 19, 19); g.FillEllipse(Brushes.Red, 15, 15, 15, 15);
      }
      return Icon.FromHandle(bmp.GetHicon());
    }
  }

  void Render() {
    bool on = cfg.Key != "";
    login.Visible = !on; home.Visible = on;
    unit.Text = cfg.Unit + (string.IsNullOrEmpty(cfg.User) ? "" : " · " + cfg.User);
    if (!on) { tray.Icon = iconBad; tray.Text = "Requisições: entre para imprimir"; }
    else if (status.Text == "") SetState(false, "Conectando…");
  }

  void SetState(bool ok, string text) {
    status.Text = "●  " + text; status.ForeColor = ok ? Good : Bad;
    tray.Icon = ok ? iconOk : iconBad;
    tray.Text = ok ? "Requisições: imprimindo" : "Requisições: impressão parada";
    if (ok) { badSince = null; warned = false; return; }
    badSince = badSince ?? DateTime.Now;
    if (!warned && !Visible && DateTime.Now - badSince > TimeSpan.FromMinutes(1)) {
      warned = true;
      tray.ShowBalloonTip(15000, "A impressão das requisições está parada", text, ToolTipIcon.Warning);
    }
  }

  void ListPrinters() {
    var names = PrinterSettings.InstalledPrinters.Cast<string>().OrderBy(n => n).ToArray();
    if (names.SequenceEqual(printers.Items.Cast<string>())) return;
    printers.Items.Clear(); printers.Items.AddRange(names);
    printers.SelectedItem = names.Contains(cfg.Printer) ? cfg.Printer : null;
  }

  // ---- Buscar, imprimir e marcar ----
  async void Cycle() {
    if (cycling) return;
    cycling = true;
    string key = cfg.Key;
    try {
      while (key != "" && key == cfg.Key) {
        if (cfg.Printer == "") { SetState(false, "Escolha a impressora para começar"); return; }
        if (!new PrinterSettings { PrinterName = cfg.Printer }.IsValid) { SetState(false, "Impressora não encontrada"); return; }
        var sent = cfg.Done.ToArray();
        var reply = await Server.Call(key, "poll", sent);
        if (key != cfg.Key) return; // saiu da conta enquanto esperava
        if (sent.Length > 0) { cfg.Done.RemoveAll(sent.Contains); cfg.Save(); }
        if (reply.unit != cfg.Unit) { cfg.Unit = reply.unit; cfg.Save(); Render(); }
        foreach (var t in reply.tickets) {
          Paper.Print(cfg.Printer, t.lines);
          cfg.Done.Add(t.id); cfg.Save();
          last.Text = "Última: " + t.title + ", às " + DateTime.Now.ToString("HH:mm");
        }
        SetState(true, "Imprimindo sozinho");
        if (reply.tickets.Count == 0) return; // imprimiu algo: volta na hora para marcar
      }
    }
    catch (UnauthorizedAccessException) { if (key == cfg.Key) Disconnected(); }
    catch (HttpRequestException) { SetState(false, "Sem conexão. Tentando de novo…"); }
    catch (TaskCanceledException) { SetState(false, "Sem conexão. Tentando de novo…"); }
    catch (Exception e) { SetState(false, "Não imprimiu: " + e.Message); }
    finally { cycling = false; }
  }

  async void PrintTest() {
    if (cfg.Printer == "") { SetState(false, "Escolha a impressora para começar"); return; }
    test.Enabled = false; test.Text = "Carregando…";
    try {
      Paper.Print(cfg.Printer, new List<Line> { new Line { hr = 2 }, new Line { l = "TESTE DE IMPRESSÃO", c = 1 }, new Line { hr = 2 },
        new Line { l = cfg.Unit }, new Line { l = "Hora:", r = DateTime.Now.ToString("HH:mm") }, new Line { hr = 2 } });
      await Task.Delay(1500); // segura o segundo clique
    }
    catch (Exception e) { SetState(false, "Não imprimiu: " + e.Message); }
    finally { test.Enabled = true; test.Text = "Imprimir teste"; }
  }

  // ---- Conta ----
  void SetAccount(string key, Reply r) {
    cfg.Key = key; cfg.Unit = r?.unit ?? ""; cfg.User = r?.user ?? ""; cfg.Done.Clear(); cfg.Save();
    status.Text = last.Text = ""; badSince = null; warned = false;
    enter.Text = "Entrar pelo navegador"; enter.Enabled = true;
    loginNote.Text = ""; loginNote.ForeColor = Muted;
    Render();
  }
  void Disconnected() {
    SetAccount("", null);
    loginNote.ForeColor = Bad;
    loginNote.Text = "Este computador foi desconectado: outro computador assumiu a impressão da unidade ou o acesso da conta mudou. Entre de novo para imprimir aqui.";
    tray.ShowBalloonTip(15000, "A impressão das requisições parou", "Este computador foi desconectado. Clique para entrar de novo.", ToolTipIcon.Warning);
  }
  async void SignOut() {
    string key = cfg.Key;
    SetAccount("", null);
    try { await Server.Call(key, "disconnect"); } catch { } // sem internet: ao entrar de novo, a autorização antiga é apagada
  }

  async void Connect() {
    waiting?.Stop();
    string secret = Hex(32);
    var listener = waiting = new TcpListener(IPAddress.Loopback, 0);
    listener.Start();
    int port = ((IPEndPoint)listener.LocalEndpoint).Port;
    enter.Enabled = false; enter.Text = "Esperando o navegador…";
    loginNote.ForeColor = Muted; loginNote.Text = "Se o navegador pedir, entre no sistema como sempre. Este programa conecta sozinho.";
    try { Process.Start(new ProcessStartInfo(Program.Site + "?impressora=" + port + "&desafio=" + Sha256(secret) + "&pc=" + Uri.EscapeDataString(Environment.MachineName)) { UseShellExecute = true }); }
    catch (Exception e) { loginNote.ForeColor = Bad; loginNote.Text = "O navegador não abriu: " + e.Message; }
    AllowRetry(listener);
    while (true) {
      TcpClient client;
      try { client = await listener.AcceptTcpClientAsync(); } catch { return; } // nova tentativa, ou já entrou
      Answer(client, listener, secret);
    }
  }
  async void AllowRetry(TcpListener mine) {
    await Task.Delay(6000);
    if (waiting == mine) { enter.Enabled = true; enter.Text = "Abrir o navegador de novo"; }
  }

  // Cada conexão por conta própria: o navegador costuma abrir uma de reserva que nunca manda nada.
  async void Answer(TcpClient client, TcpListener mine, string secret) {
    using (client) try {
      var stream = client.GetStream(); var buffer = new byte[16384];
      var read = stream.ReadAsync(buffer, 0, buffer.Length);
      if (await Task.WhenAny(read, Task.Delay(5000)) != read) return;
      var m = Regex.Match(Encoding.ASCII.GetString(buffer, 0, read.Result), @"^GET /\?code=([0-9a-f]{64}) ");
      string http = "404 Not Found", title = "Nada por aqui", text = "";
      if (m.Success && waiting == mine) {
        try {
          string key = secret + "." + m.Groups[1].Value;
          var reply = await Server.Call(key, "poll");
          waiting = null; mine.Stop();
          SetAccount(key, reply);
          http = "200 OK"; title = "Pronto, programa conectado"; text = "As requisições de " + WebUtility.HtmlEncode(reply.unit) + " vão sair neste computador. Pode fechar esta aba.";
          Open(); Cycle();
        } catch { title = "Não conectou"; text = "Volte ao programa e clique de novo para abrir o navegador."; }
      }
      var body = Encoding.UTF8.GetBytes("<!doctype html><html lang=\"pt-BR\"><meta charset=\"utf-8\"><meta name=\"viewport\" content=\"width=device-width\"><title>" + title + "</title>" +
        "<body style=\"margin:0;min-height:100vh;display:grid;place-content:center;gap:10px;text-align:center;padding:24px;font:17px/1.5 'Segoe UI',sans-serif;background:#f3f1ec;color:#16181b\">" +
        "<h1 style=\"margin:0;font-size:28px\">" + title + "</h1><div>" + text + "</div>");
      var head = Encoding.ASCII.GetBytes("HTTP/1.1 " + http + "\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: " + body.Length + "\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n");
      await stream.WriteAsync(head, 0, head.Length);
      await stream.WriteAsync(body, 0, body.Length);
      client.Client.Shutdown(SocketShutdown.Send);
    } catch { } // o navegador desistiu da conexão
  }

  static string Hex(byte[] b) => string.Concat(b.Select(x => x.ToString("x2")));
  static string Hex(int bytes) { var b = new byte[bytes]; using (var r = RandomNumberGenerator.Create()) r.GetBytes(b); return Hex(b); }
  static string Sha256(string s) { using (var h = SHA256.Create()) return Hex(h.ComputeHash(Encoding.UTF8.GetBytes(s))); }
}

}
