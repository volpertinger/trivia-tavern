using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Windows.Forms;

internal static class Program
{
    [STAThread]
    private static void Main(string[] args)
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        bool first;
        using (var instance = new Mutex(true, @"Local\TriviaTavern.Launcher", out first))
        {
            if (!first)
            {
                MessageBox.Show("Trivia Tavern уже запущена. Откройте её окно на панели задач.",
                    "Trivia Tavern", MessageBoxButtons.OK, MessageBoxIcon.Information);
                return;
            }
            Application.Run(new Launcher(Array.IndexOf(args, "--no-browser") < 0));
        }
    }
}

internal sealed class NetworkChoice
{
    internal readonly string Name;
    internal readonly string Ip;

    internal NetworkChoice(string name, string ip)
    {
        Name = name;
        Ip = ip;
    }

    public override string ToString()
    {
        return Name + " · " + Ip;
    }
}

internal sealed class Launcher : Form
{
    private readonly Label status = new Label();
    private readonly ComboBox adapter = new ComboBox();
    private readonly TextBox address = new TextBox();\n    private readonly TextBox phoneHostAddress = new TextBox();\n    private readonly WebBrowser hostQr = new WebBrowser();
    private readonly Button hostButton = new Button();
    private readonly Button screenButton = new Button();
    private readonly Button serverButton = new Button();
    private readonly bool openAutomatically;
    private readonly System.Windows.Forms.Timer startup = new System.Windows.Forms.Timer { Interval = 15000 };
    private Process server;
    private Uri hostUrl;
    private Uri screenUrl;\n    private Uri phoneHostUrl;

    internal Launcher(bool openAutomatically)
    {
        this.openAutomatically = openAutomatically;
        Text = "Trivia Tavern";
        ClientSize = new Size(600, 500);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        AutoScaleMode = AutoScaleMode.Font;
        Font = new Font("Segoe UI", 10);
        BackColor = Color.FromArgb(23, 39, 33);
        ForeColor = Color.FromArgb(255, 245, 221);

        var panel = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22),
            ColumnCount = 1, RowCount = 7 };
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 46));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 40));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 34));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 30));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));\n        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 130));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 42));\n        panel.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        var heading = new Label { AutoSize = true, Text = "Trivia Tavern",
            Font = new Font("Segoe UI", 25, FontStyle.Bold), ForeColor = Color.FromArgb(255, 200, 117) };
        status.Dock = DockStyle.Fill;
        status.TextAlign = ContentAlignment.MiddleLeft;
        status.AutoEllipsis = true;
        adapter.Dock = DockStyle.Fill;
        adapter.DropDownStyle = ComboBoxStyle.DropDownList;
        LoadNetworks();
        address.Dock = DockStyle.Top;
        address.ReadOnly = true;\n        phoneHostAddress.Dock = DockStyle.Top;\n        phoneHostAddress.ReadOnly = true;\n        hostQr.Dock = DockStyle.Fill;\n        hostQr.ScriptErrorsSuppressed = true;

        var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, WrapContents = false };
        ConfigureButton(serverButton, "Запустить игру", 145);
        ConfigureButton(hostButton, "Панель ведущего", 150);
        ConfigureButton(screenButton, "Экран игроков", 165);
        hostButton.Enabled = false;
        screenButton.Enabled = false;
        hostButton.Click += delegate { OpenUrl(hostUrl); };
        screenButton.Click += delegate { OpenUrl(screenUrl); };
        serverButton.Click += delegate
        {
            if (server == null) StartServer();
            else StopServer("Игра остановлена.");
        };
        buttons.Controls.Add(serverButton);
        buttons.Controls.Add(hostButton);
        buttons.Controls.Add(screenButton);

        panel.Controls.Add(heading);
        panel.Controls.Add(status);
        panel.Controls.Add(new Label { AutoSize = true, Text = "Сеть для подключения игроков" });
        panel.Controls.Add(adapter);
        panel.Controls.Add(new Label { AutoSize = true, Text = "Адрес для телефонов" });
        panel.Controls.Add(address);
        panel.Controls.Add(new Label { AutoSize = true, Text = "Ведущий с телефона · сканируйте QR" });\n        panel.Controls.Add(phoneHostAddress);\n        panel.Controls.Add(hostQr);\n        panel.Controls.Add(buttons);
        Controls.Add(panel);
        startup.Tick += delegate { StopServer("Сервер долго запускается. Проверьте порт и запустите игру ещё раз."); };
        Shown += delegate { status.Text = "Выберите сеть и нажмите «Запустить игру»."; };
        FormClosed += delegate { StopServer(null); startup.Dispose(); };
    }

    private void LoadNetworks()
    {
        var choices = new List<NetworkChoice>();
        var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
        try
        {
            foreach (var network in NetworkInterface.GetAllNetworkInterfaces())
            {
                if (network.OperationalStatus != OperationalStatus.Up ||
                    network.NetworkInterfaceType == NetworkInterfaceType.Loopback) continue;
                foreach (var unicast in network.GetIPProperties().UnicastAddresses)
                {
                    if (unicast.Address.AddressFamily != AddressFamily.InterNetwork ||
                        unicast.Address.Equals(System.Net.IPAddress.Loopback)) continue;
                    string ip = unicast.Address.ToString();
                    if (seen.Add(ip)) choices.Add(new NetworkChoice(network.Name, ip));
                }
            }
        }
        catch (NetworkInformationException) { }

        choices.Sort(delegate(NetworkChoice left, NetworkChoice right)
        {
            int byPriority = InterfacePriority(left.Name, left.Ip).CompareTo(InterfacePriority(right.Name, right.Ip));
            return byPriority != 0 ? byPriority : String.Compare(left.Name, right.Name, StringComparison.OrdinalIgnoreCase);
        });
        foreach (var choice in choices) adapter.Items.Add(choice);
        if (adapter.Items.Count == 0)
            adapter.Items.Add(new NetworkChoice("Только этот компьютер", "127.0.0.1"));
        adapter.SelectedIndex = 0;
    }

    private static int InterfacePriority(string name, string ip)
    {
        if (ip.StartsWith("169.254.", StringComparison.Ordinal)) return 4;
        if (name.IndexOf("virtual", StringComparison.OrdinalIgnoreCase) >= 0 ||
            name.IndexOf("vpn", StringComparison.OrdinalIgnoreCase) >= 0 ||
            name.IndexOf("wireguard", StringComparison.OrdinalIgnoreCase) >= 0 ||
            name.IndexOf("tailscale", StringComparison.OrdinalIgnoreCase) >= 0 ||
            name.IndexOf("vbox", StringComparison.OrdinalIgnoreCase) >= 0 ||
            name.IndexOf("vmware", StringComparison.OrdinalIgnoreCase) >= 0) return 3;
        if (name.IndexOf("wi-fi", StringComparison.OrdinalIgnoreCase) >= 0 ||
            name.IndexOf("wireless", StringComparison.OrdinalIgnoreCase) >= 0 ||
            name.IndexOf("беспровод", StringComparison.OrdinalIgnoreCase) >= 0) return 0;
        if (name.IndexOf("ethernet", StringComparison.OrdinalIgnoreCase) >= 0) return 1;
        return 2;
    }

    private static void ConfigureButton(Button button, string label, int width)
    {
        button.Text = label;
        button.Width = width;
        button.Height = 35;
        button.ForeColor = Color.FromArgb(27, 31, 24);
        button.BackColor = Color.FromArgb(255, 200, 117);
        button.FlatStyle = FlatStyle.Flat;
    }

    private void StartServer()
    {
        var choice = adapter.SelectedItem as NetworkChoice;
        if (choice == null) return;
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(folder, "runtime", "node.exe");
        string script = Path.Combine(folder, "server.js");
        if (!File.Exists(node) || !File.Exists(script))
        {
            StopServer("Распакуйте весь ZIP-архив и запустите файл из распакованной папки.");
            return;
        }
        status.Text = "Запускаем сервер через сеть " + choice.Name + "…";
        serverButton.Text = "Остановить игру";
        adapter.Enabled = false;
        string serverError = null;
        var info = new ProcessStartInfo(node, "server.js") { WorkingDirectory = folder,
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        info.EnvironmentVariables["TRIVIA_LAUNCHER"] = "1";
        info.EnvironmentVariables["TRIVIA_IP"] = choice.Ip;
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        var process = new Process { StartInfo = info, EnableRaisingEvents = true };
        server = process;
        process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
        {
            if (args.Data != null) OnUi(delegate { if (server == process) ReadStartup(args.Data); });
        };
        process.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs args)
        {
            if (args.Data == null) return;
            if (args.Data.StartsWith("settings.json — ", StringComparison.Ordinal))
                serverError = args.Data;
            else if (args.Data.IndexOf("EADDRINUSE", StringComparison.Ordinal) >= 0)
                serverError = "Порт занят. Закройте другой сервер или укажите PORT.";
        };
        process.Exited += delegate
        {
            OnUi(delegate
            {
                if (server != process) return;
                process.WaitForExit();
                StopServer(serverError ?? "Сервер завершился. Попробуйте запустить игру ещё раз.");
            });
        };
        try
        {
            process.Start();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            startup.Start();
        }
        catch (System.ComponentModel.Win32Exception)
        {
            StopServer("Windows не смогла запустить сервер. Проверьте, что архив распакован полностью.");
        }
        catch (InvalidOperationException)
        {
            StopServer("Сервер не запустился. Попробуйте запустить игру ещё раз.");
        }
    }

    private void OnUi(Action action)
    {
        if (IsDisposed || !IsHandleCreated) return;
        try { BeginInvoke(action); }
        catch (InvalidOperationException) { }
    }

    private void ReadStartup(string line)
    {
        string[] data = line.Split('\t');
        Uri host;
        Uri join;
        Uri screen;
        Uri phoneHost;
        if (data.Length != 5 || data[0] != "TRIVIA_READY" ||
            !Uri.TryCreate(data[1], UriKind.Absolute, out host) ||
            host.Scheme != "http" || host.Host != "127.0.0.1" || host.AbsolutePath != "/host" ||
            !Uri.TryCreate(data[2], UriKind.Absolute, out join) || join.Scheme != "http" ||
            !Uri.TryCreate(data[3], UriKind.Absolute, out screen) || screen.Scheme != "http" ||
            !String.Equals(join.Host, screen.Host, StringComparison.OrdinalIgnoreCase) ||
            !screen.AbsolutePath.EndsWith("/screen.html", StringComparison.Ordinal) ||
            !screen.Query.Contains("room=1") ||\n            !Uri.TryCreate(data[4], UriKind.Absolute, out phoneHost) || phoneHost.Scheme != "http" ||\n            !String.Equals(join.Host, phoneHost.Host, StringComparison.OrdinalIgnoreCase) || phoneHost.AbsolutePath != "/host") return;
        phoneHostUrl = phoneHost;
        phoneHostAddress.Text = phoneHost.AbsoluteUri;
        string qrScript = new Uri(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "core", "qrcode.js")).AbsoluteUri;
        hostQr.DocumentText = "<!doctype html><meta charset='utf-8'><body style='margin:0;background:#fff;display:grid;place-items:center'><div id='qr'></div><script src='" + qrScript + "'></script><script>new QRCode(document.getElementById('qr'),{text:'" + phoneHost.AbsoluteUri + "',width:120,height:120});</script></body>";
        startup.Stop();
        hostUrl = host;
        screenUrl = screen;
        address.Text = join.AbsoluteUri;
        status.Text = "Игра запущена через " + adapter.SelectedItem + ".";
        hostButton.Enabled = true;
        screenButton.Enabled = true;
        if (openAutomatically) OpenUrl(hostUrl);
    }

    private void OpenUrl(Uri url)
    {
        if (url == null) return;
        try { Process.Start(new ProcessStartInfo(url.AbsoluteUri) { UseShellExecute = true }); }
        catch (System.ComponentModel.Win32Exception)
        {
            status.Text = "Не удалось открыть браузер по умолчанию. Проверьте настройки Windows.";
        }
    }

    private void StopServer(string message)
    {
        startup.Stop();
        var process = server;
        server = null;
        hostUrl = null;\n        phoneHostUrl = null;\n        phoneHostAddress.Clear();\n        hostQr.DocumentText = "about:blank";
        screenUrl = null;
        if (process != null)
        {
            try
            {
                if (!process.HasExited)
                {
                    process.StandardInput.Close();
                    if (!process.WaitForExit(700)) process.Kill();
                }
            }
            catch (InvalidOperationException) { }
            finally { process.Dispose(); }
        }
        if (message == null) return;
        address.Clear();
        hostButton.Enabled = false;
        screenButton.Enabled = false;
        adapter.Enabled = true;
        serverButton.Text = "Запустить игру";
        status.Text = message;
    }
}
