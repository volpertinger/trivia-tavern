using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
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

internal sealed class Launcher : Form
{
    private readonly Label status = new Label();
    private readonly TextBox address = new TextBox();
    private readonly Button openButton = new Button();
    private readonly Button serverButton = new Button();
    private readonly bool openAutomatically;
    private readonly System.Windows.Forms.Timer startup = new System.Windows.Forms.Timer { Interval = 15000 };
    private Process server;
    private Uri hostUrl;

    internal Launcher(bool openAutomatically)
    {
        this.openAutomatically = openAutomatically;
        Text = "Trivia Tavern";
        ClientSize = new Size(525, 265);
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MaximizeBox = false;
        AutoScaleMode = AutoScaleMode.Font;
        Font = new Font("Segoe UI", 10);
        BackColor = Color.FromArgb(23, 39, 33);
        ForeColor = Color.FromArgb(255, 245, 221);

        var panel = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(22),
            ColumnCount = 1, RowCount = 5 };
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 46));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 56));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 28));
        panel.RowStyles.Add(new RowStyle(SizeType.Absolute, 35));
        panel.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
        var heading = new Label { AutoSize = true, Text = "Trivia Tavern",
            Font = new Font("Segoe UI", 25, FontStyle.Bold), ForeColor = Color.FromArgb(255, 200, 117) };
        status.Dock = DockStyle.Fill;
        address.Dock = DockStyle.Top;
        address.ReadOnly = true;
        var buttons = new FlowLayoutPanel { Dock = DockStyle.Fill, WrapContents = false };
        ConfigureButton(openButton, "Панель ведущего", 185);
        ConfigureButton(serverButton, "Остановить игру", 172);
        openButton.Enabled = false;
        openButton.Click += delegate { OpenHost(); };
        serverButton.Click += delegate { if (server == null) StartServer(); else StopServer("Игра остановлена."); };
        buttons.Controls.Add(openButton);
        buttons.Controls.Add(serverButton);
        panel.Controls.Add(heading);
        panel.Controls.Add(status);
        panel.Controls.Add(new Label { AutoSize = true, Text = "Адрес для телефонов" });
        panel.Controls.Add(address);
        panel.Controls.Add(buttons);
        Controls.Add(panel);
        startup.Tick += delegate { StopServer("Сервер долго запускается. Проверьте порт и запустите игру ещё раз."); };
        Shown += delegate { StartServer(); };
        FormClosed += delegate { StopServer(null); startup.Dispose(); };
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
        string folder = AppDomain.CurrentDomain.BaseDirectory;
        string node = Path.Combine(folder, "runtime", "node.exe");
        string script = Path.Combine(folder, "server.js");
        if (!File.Exists(node) || !File.Exists(script))
        {
            StopServer("Распакуйте весь ZIP-архив и запустите файл из распакованной папки.");
            return;
        }
        status.Text = "Запускаем сервер…";
        serverButton.Text = "Остановить игру";
        string serverError = null;
        var info = new ProcessStartInfo(node, "server.js") { WorkingDirectory = folder,
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true,
            RedirectStandardOutput = true, RedirectStandardError = true,
            StandardOutputEncoding = Encoding.UTF8, StandardErrorEncoding = Encoding.UTF8 };
        info.EnvironmentVariables["TRIVIA_LAUNCHER"] = "1";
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
        if (data.Length != 3 || data[0] != "TRIVIA_READY" ||
            !Uri.TryCreate(data[1], UriKind.Absolute, out host) ||
            host.Scheme != "http" || host.Host != "127.0.0.1" || host.AbsolutePath != "/host" ||
            !Uri.TryCreate(data[2], UriKind.Absolute, out join) || join.Scheme != "http") return;
        startup.Stop();
        hostUrl = host;
        address.Text = join.AbsoluteUri;
        status.Text = "Игра запущена. Откройте экран игроков в панели ведущего, чтобы показать QR-код.";
        openButton.Enabled = true;
        if (openAutomatically) OpenHost();
    }

    private void OpenHost()
    {
        if (hostUrl == null) return;
        try { Process.Start(new ProcessStartInfo(hostUrl.AbsoluteUri) { UseShellExecute = true }); }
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
        openButton.Enabled = false;
        serverButton.Text = "Запустить игру";
        status.Text = message;
    }
}
