using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Globalization;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Windows.Forms;
using System.Web.Script.Serialization;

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
            Application.Run(new Launcher(Array.IndexOf(args, "--studio") >= 0));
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
    private readonly TextBox address = new TextBox();
    private readonly TextBox phoneHostAddress = new TextBox();
    private readonly PictureBox hostQr = new PictureBox();
    private readonly Button hostButton = new Button();
    private readonly Button serverButton = new Button();
    private readonly Button studioButton = new Button();
    private readonly CheckBox testMode = new CheckBox { Text = "Тестовый режим (можно без игроков)", AutoSize = true };
    private readonly CheckBox startFinal = new CheckBox { Text = "Сразу открыть финал", AutoSize = true, Enabled = false };
    private readonly ComboBox scenario = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 245 };
    private readonly FlowLayoutPanel setup = new FlowLayoutPanel { Dock = DockStyle.Fill };
    private readonly JavaScriptSerializer serializer = new JavaScriptSerializer();
    private readonly List<string> scenarioIds = new List<string>();
    private readonly List<int> scenarioRounds = new List<int>();
    private readonly System.Windows.Forms.Timer startup = new System.Windows.Forms.Timer { Interval = 15000 };
    private Process server;
    private Uri hostUrl;
    private Process studio;
    private bool scenariosBound;
    private Uri studioUrl;
    private readonly System.Windows.Forms.Timer studioStartup = new System.Windows.Forms.Timer { Interval = 120000 };
    private readonly Func<bool, bool> confirmStop;

    internal Launcher(bool openStudio = false, Func<bool, bool> stopConfirmation = null)
    {
        confirmStop = stopConfirmation ?? ConfirmServerStop;
        Text = "Trivia Tavern";
        ClientSize = new Size(640, 630);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        AutoScaleMode = AutoScaleMode.Font;
        Font = new Font("Segoe UI", 10);
        BackColor = Color.FromArgb(23, 39, 33);
        ForeColor = Color.FromArgb(255, 245, 221);

        var panel = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22),
            ColumnCount = 1, RowCount = 11 };
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 46));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 40));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 34));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 115));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 30));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 26));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 30));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 163));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 42));
        var heading = new Label { AutoSize = true, Text = "Trivia Tavern",
            Font = new Font("Segoe UI", 25, FontStyle.Bold), ForeColor = Color.FromArgb(255, 200, 117) };
        status.Dock = DockStyle.Fill;
        status.TextAlign = ContentAlignment.MiddleLeft;
        status.AutoEllipsis = true;
        adapter.Dock = DockStyle.Fill;
        adapter.DropDownStyle = ComboBoxStyle.DropDownList;
        LoadNetworks();
        address.Dock = DockStyle.Top;
        address.ReadOnly = true;
        phoneHostAddress.Dock = DockStyle.Top;
        phoneHostAddress.ReadOnly = true;
        hostQr.Dock = DockStyle.Fill;
        hostQr.SizeMode = PictureBoxSizeMode.CenterImage;
        LoadScenarios();
        Activated += delegate { if (server == null) LoadScenarios(); };

        var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, WrapContents = false };
        ConfigureButton(serverButton, "Запустить игру", 145);
        ConfigureButton(hostButton, "Общий экран", 175);
        ConfigureButton(studioButton, "Банк вопросов", 160);
        studioButton.Click += delegate
        {
            if (studio == null) StartStudio();
            else OpenUrl(studioUrl);
        };
        hostButton.Enabled = false;
        hostButton.Click += delegate { OpenUrl(hostUrl); };
        serverButton.Click += delegate
        {
            if (server == null) StartServer();
            else if (confirmStop(false)) StopServer("Игра остановлена.");
        };
        buttons.Controls.Add(serverButton);
        buttons.Controls.Add(hostButton);
        buttons.Controls.Add(studioButton);

        panel.Controls.Add(heading);
        panel.Controls.Add(status);
        panel.Controls.Add(new Label { AutoSize = true, Text = "Сеть для подключения игроков" });
        panel.Controls.Add(adapter);
        panel.Controls.Add(setup);
        panel.Controls.Add(new Label { AutoSize = true, Text = "Адрес для телефонов" });
        panel.Controls.Add(address);
        panel.Controls.Add(new Label { AutoSize = true, Text = "Ведущий с телефона · сканируйте QR" });
        panel.Controls.Add(phoneHostAddress);
        panel.Controls.Add(hostQr);
        panel.Controls.Add(buttons);
        Controls.Add(panel);
        startup.Tick += delegate { StopServer("Сервер долго запускается. Проверьте порт и запустите игру ещё раз."); };
        Shown += delegate
        {
            if (openStudio) StartStudio();
            if (scenario.SelectedIndex < 0 || scenarioRounds[scenario.SelectedIndex] > 0)
                status.Text = "Выберите сеть и нажмите «Запустить игру».";
        };
        studioStartup.Tick += delegate { StopStudio("Банк вопросов долго запускается. Повторите попытку."); };
        FormClosing += delegate(object sender, FormClosingEventArgs args)
        {
            // Do not interfere with OS shutdown or internal process cleanup.
            if (args.CloseReason == CloseReason.UserClosing && server != null && !confirmStop(true))
                args.Cancel = true;
        };
        FormClosed += delegate { StopStudio(null); studioStartup.Dispose(); StopServer(null); startup.Dispose(); };
    }

    private bool ConfirmServerStop(bool closingWindow)
    {
        string title = closingWindow ? "Закрыть Trivia Tavern?" : "Остановить игру?";
        string message = (closingWindow ? "При закрытии окна игровой сервер будет остановлен. " : "Игровой сервер будет остановлен. ") +
            "Текущая партия, включая очки, ставки и ответы, будет потеряна; все игроки отключатся. " +
            "Восстановить её после остановки сервера нельзя.\n\nПродолжить?";
        return MessageBox.Show(this, message, title, MessageBoxButtons.YesNo,
            MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
    }

    private void LoadScenarios()
    {
        string pack = Environment.GetEnvironmentVariable("TRIVIA_PACK") ?? "polnoch";
        if (!System.Text.RegularExpressions.Regex.IsMatch(pack, "^[a-z0-9]+(?:-[a-z0-9]+)*$")) return;
        string path = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "games", pack, "questions", "sets.json");
        if (!File.Exists(path)) return;
        try
        {
            string selectedId = scenario.SelectedIndex >= 0 && scenario.SelectedIndex < scenarioIds.Count ? scenarioIds[scenario.SelectedIndex] : null;
            string json = File.ReadAllText(path);
            string folder = AppDomain.CurrentDomain.BaseDirectory;
            string node = Path.Combine(folder, "runtime", "node.exe");
            if (File.Exists(node) && File.Exists(Path.Combine(folder, "studio", "server.cjs")))
            {
                var info = new ProcessStartInfo(node, "studio/server.cjs --catalog") { WorkingDirectory = folder,
                    UseShellExecute = false, CreateNoWindow = true, RedirectStandardOutput = true, RedirectStandardError = true,
                    StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
                info.EnvironmentVariables.Remove("NODE_OPTIONS");
                using (var process = Process.Start(info))
                {
                    var output = process.StandardOutput.ReadToEndAsync();
                    if (!process.WaitForExit(10000)) { process.Kill(); throw new InvalidOperationException("Catalog timed out"); }
                    process.WaitForExit();
                    if (process.ExitCode != 0) throw new InvalidOperationException("Catalog unavailable");
                    json = output.Result;
                }
            }
            scenario.Items.Clear();
            scenarioIds.Clear();
            scenarioRounds.Clear();
            var data = (Dictionary<string, object>)serializer.DeserializeObject(json);
            var entries = new List<Dictionary<string, object>>();
            foreach (var item in (object[])data["sets"])
                entries.Add((Dictionary<string, object>)item);
            var comparer = StringComparer.Create(CultureInfo.GetCultureInfo("ru-RU"), true);
            entries.Sort((a, b) => comparer.Compare((string)a["name"], (string)b["name"]));
            foreach (var set in entries)
            {
                int max = ((object[])set["rounds"]).Length;
                object stage;
                if ((set.TryGetValue("status", out stage) && (string)stage == "draft") ||
                    !set.ContainsKey("final") || set["final"] == null) max = 0;
                scenarioIds.Add((string)set["id"]);
                scenarioRounds.Add(max);
                scenario.Items.Add((string)set["name"] + (max > 0 ? " · раундов: " + max : " · в подготовке"));
            }
            int nextIndex = selectedId == null ? -1 : scenarioIds.IndexOf(selectedId);
            if (nextIndex < 0) nextIndex = scenarioIds.IndexOf("polnoch-complete");
            if (scenario.Items.Count > 0) scenario.SelectedIndex = nextIndex >= 0 ? nextIndex : 0;
        }
        catch (Exception error)
        {
            if (!(error is IOException || error is ArgumentException || error is InvalidOperationException || error is System.ComponentModel.Win32Exception ||
                error is InvalidCastException || error is KeyNotFoundException)) throw;
            scenario.Items.Clear();
            scenarioIds.Clear();
            scenarioRounds.Clear();
            serverButton.Enabled = false;
            status.Text = "Не удалось прочитать наборы. Проверьте и примените банк в Studio.";
            return;
        }
        if (scenariosBound) return;
        scenariosBound = true;
        scenario.SelectedIndexChanged += delegate
        {
            int max = scenario.SelectedIndex >= 0 ? scenarioRounds[scenario.SelectedIndex] : 0;
            serverButton.Enabled = max > 0;
            status.Text = max > 0 ? "Выберите сеть и нажмите «Запустить игру»." :
                "Набор в подготовке. В нём пока нет вопросов.";
        };
        int defaultIndex = scenarioIds.IndexOf("polnoch-complete");
        if (scenario.Items.Count > 0)
            scenario.SelectedIndex = defaultIndex >= 0 ? defaultIndex : 0;
        setup.Controls.Add(scenario);
        setup.Controls.Add(testMode);
        setup.Controls.Add(startFinal);
        testMode.CheckedChanged += delegate { startFinal.Enabled = testMode.Checked; if (!testMode.Checked) startFinal.Checked = false; };
    }

    private static Bitmap DrawQr(string matrix)
    {
        string[] rows = matrix.Split('/');
        int size = rows.Length;
        if (size < 21 || size > 45) return null;
        foreach (string row in rows)
            if (row.Length != size || row.Trim('0', '1').Length != 0) return null;

        const int scale = 3;
        const int border = 4;
        var bitmap = new Bitmap((size + border * 2) * scale, (size + border * 2) * scale);
        using (var graphics = Graphics.FromImage(bitmap))
        {
            graphics.Clear(Color.White);
            for (int y = 0; y < size; y++)
                for (int x = 0; x < size; x++)
                    if (rows[y][x] == '1')
                        graphics.FillRectangle(Brushes.Black, (x + border) * scale, (y + border) * scale, scale, scale);
        }
        return bitmap;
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
        if (scenario.SelectedIndex >= 0 && scenarioRounds[scenario.SelectedIndex] == 0)
        {
            status.Text = "Набор в подготовке. В нём пока нет вопросов.";
            return;
        }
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
        info.EnvironmentVariables.Remove("TRIVIA_SETUP");
        if (scenario.SelectedIndex >= 0)
        {
            info.EnvironmentVariables["TRIVIA_SETUP"] = serializer.Serialize(new {
                setId = scenarioIds[scenario.SelectedIndex],
                testMode = testMode.Checked,
                startFinal = testMode.Checked && startFinal.Checked
            });
        }
        setup.Enabled = false;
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

    private void StartStudio()
    {
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(folder, "runtime", "node.exe");
        if (!File.Exists(node) || !File.Exists(Path.Combine(folder, "studio", "server.cjs")))
        {
            status.Text = "Банк вопросов отсутствует. Распакуйте весь ZIP-архив.";
            return;
        }
        var info = new ProcessStartInfo(node, "studio/server.cjs") { WorkingDirectory = folder,
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        info.EnvironmentVariables["TRIVIA_STUDIO_LAUNCHER"] = "1";
        info.EnvironmentVariables.Remove("NODE_OPTIONS");
        var process = new Process { StartInfo = info, EnableRaisingEvents = true };
        studio = process;
        studioButton.Enabled = false;
        studioButton.Text = "Загрузка…";
        status.Text = "Открываем локальный банк вопросов…";
        process.OutputDataReceived += delegate(object sender, DataReceivedEventArgs args)
        {
            if (args.Data == null) return;
            OnUi(delegate
            {
                if (studio != process) return;
                string[] data = args.Data.Split('\t');
                Uri login;
                if (data.Length != 2 || data[0] != "TRIVIA_STUDIO_READY" ||
                    !Uri.TryCreate(data[1], UriKind.Absolute, out login) ||
                    login.Scheme != "http" || login.Host != "127.0.0.1" || login.AbsolutePath != "/studio/login") return;
                studioStartup.Stop();
                studioUrl = new Uri(login, "/studio/");
                studioButton.Text = "Банк вопросов";
                studioButton.Enabled = true;
                status.Text = "Банк вопросов готов. Игра не изменена.";
                OpenUrl(login);
            });
        };
        process.ErrorDataReceived += delegate { };
        process.Exited += delegate
        {
            OnUi(delegate
            {
                if (studio == process) StopStudio("Банк вопросов завершился. Нажмите кнопку для повторного запуска.");
            });
        };
        try
        {
            process.Start();
            process.BeginOutputReadLine();
            process.BeginErrorReadLine();
            studioStartup.Start();
        }
        catch (System.ComponentModel.Win32Exception) { StopStudio("Не удалось запустить Банк вопросов."); }
        catch (InvalidOperationException) { StopStudio("Не удалось запустить Банк вопросов."); }
    }

    private void StopStudio(string message)
    {
        studioStartup.Stop();
        var process = studio;
        studio = null;
        studioUrl = null;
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
        studioButton.Enabled = true;
        studioButton.Text = "Банк вопросов";
        if (message != null) status.Text = message;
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
        Uri phoneHost;
        if (data.Length != 5 || data[0] != "TRIVIA_READY" ||
            !Uri.TryCreate(data[1], UriKind.Absolute, out host) ||
            host.Scheme != "http" || host.Host != "127.0.0.1" || host.AbsolutePath != "/host" ||
            !Uri.TryCreate(data[2], UriKind.Absolute, out join) || join.Scheme != "http" ||
            !Uri.TryCreate(data[3], UriKind.Absolute, out phoneHost) || phoneHost.Scheme != "http" ||
            !String.Equals(join.Host, phoneHost.Host, StringComparison.OrdinalIgnoreCase) || phoneHost.AbsolutePath != "/host-phone") return;
        Bitmap qr = DrawQr(data[4]);
        if (qr == null) return;
        hostQr.Image = qr;
        phoneHostAddress.Text = phoneHost.AbsoluteUri;
        startup.Stop();
        hostUrl = host;
        address.Text = join.AbsoluteUri;
        status.Text = "Сервер готов. Откройте общий экран игры.";
        phoneHostAddress.SelectionStart = 0;
        hostButton.Enabled = true;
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
        hostUrl = null;
        phoneHostAddress.Clear();
        var oldQr = hostQr.Image;
        hostQr.Image = null;
        if (oldQr != null) oldQr.Dispose();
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
        adapter.Enabled = true;
        setup.Enabled = true;
        serverButton.Text = "Запустить игру";
        status.Text = message;
    }
}
