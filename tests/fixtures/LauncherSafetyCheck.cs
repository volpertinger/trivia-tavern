using System;
using System.Diagnostics;
using System.Reflection;
using System.Windows.Forms;
using System.Drawing;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading.Tasks;

// Exercise the real Launcher event handlers without a visible window, a running
// server or a blocking native dialog. Only the user's confirmation is injected.
internal static class LauncherSafetyCheck
{
    private static readonly FieldInfo Server = typeof(Launcher).GetField("server", BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly FieldInfo Button = typeof(Launcher).GetField("serverButton", BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly MethodInfo Click = typeof(Control).GetMethod("OnClick", BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly MethodInfo Closing = typeof(Form).GetMethod("OnFormClosing", BindingFlags.Instance | BindingFlags.NonPublic);
    private static readonly MethodInfo Closed = typeof(Form).GetMethod("OnFormClosed", BindingFlags.Instance | BindingFlags.NonPublic);

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private static T Field<T>(Launcher launcher, string name) where T : Control
    {
        return (T)typeof(Launcher).GetField(name, BindingFlags.Instance | BindingFlags.NonPublic).GetValue(launcher);
    }

    private static void CheckProbe(int status, bool expected)
    {
        var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        try
        {
            var worker = Task.Run(() =>
            {
                using (var client = listener.AcceptTcpClient())
                using (var stream = client.GetStream())
                {
                    stream.ReadTimeout = 3000;
                    var buffer = new byte[4096];
                    var request = new StringBuilder();
                    while (!request.ToString().Contains("\r\n\r\n"))
                    {
                        int count = stream.Read(buffer, 0, buffer.Length);
                        if (count == 0) break;
                        request.Append(Encoding.ASCII.GetString(buffer, 0, count));
                    }
                    var response = Encoding.ASCII.GetBytes("HTTP/1.1 " + status + " Test\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
                    stream.Write(response, 0, response.Length);
                }
            });
            var url = new Uri("http://127.0.0.1:" + ((IPEndPoint)listener.LocalEndpoint).Port + "/");
            Check(Launcher.ProbeAddress(url) == expected, "Local reachability check must distinguish HTTP success and failure.");
            worker.GetAwaiter().GetResult();
        }
        finally { listener.Stop(); }
    }

    [STAThread]
    private static int Main()
    {
        Application.EnableVisualStyles();
        bool consent = false;
        bool closingWindow = false;
        int prompts = 0;
        Func<bool, bool> confirm = closing => { prompts++; closingWindow = closing; return consent; };

        using (var launcher = new Launcher(false, confirm))
        {
            var process = new Process(); // no subprocess is started
            Server.SetValue(launcher, process);
            var button = Button.GetValue(launcher);
            Click.Invoke(button, new object[] { EventArgs.Empty });
            Check(prompts == 1 && !closingWindow && Server.GetValue(launcher) == process, "No must keep the server on Stop.");
            consent = true;
            Click.Invoke(button, new object[] { EventArgs.Empty });
            Check(prompts == 2 && Server.GetValue(launcher) == null, "Yes must stop the server.");
            Closed.Invoke(launcher, new object[] { new FormClosedEventArgs(CloseReason.UserClosing) });
        }

        consent = false;
        prompts = 0;
        using (var launcher = new Launcher(false, confirm))
        {
            var process = new Process();
            Server.SetValue(launcher, process);
            var userClose = new FormClosingEventArgs(CloseReason.UserClosing, false);
            Closing.Invoke(launcher, new object[] { userClose });
            Check(userClose.Cancel && prompts == 1 && closingWindow && Server.GetValue(launcher) == process,
                "No must cancel X/Alt+F4 without stopping the server.");
            var shutdown = new FormClosingEventArgs(CloseReason.WindowsShutDown, false);
            Closing.Invoke(launcher, new object[] { shutdown });
            Check(!shutdown.Cancel && prompts == 1, "System shutdown must not show a prompt.");
            consent = true;
            var accepted = new FormClosingEventArgs(CloseReason.UserClosing, false);
            Closing.Invoke(launcher, new object[] { accepted });
            Check(!accepted.Cancel && prompts == 2, "Yes must allow user close.");
            Closed.Invoke(launcher, new object[] { new FormClosedEventArgs(CloseReason.UserClosing) });
            Check(Server.GetValue(launcher) == null, "Closing must clean up the server.");
        }

        prompts = 0;
        using (var launcher = new Launcher(false, confirm))
        {
            var noGame = new FormClosingEventArgs(CloseReason.UserClosing, false);
            Closing.Invoke(launcher, new object[] { noGame });
            Check(!noGame.Cancel && prompts == 0, "Closing with no server must not prompt.");
            Closed.Invoke(launcher, new object[] { new FormClosedEventArgs(CloseReason.UserClosing) });
        }
        using (var launcher = new Launcher(false, confirm))
        {
            var copyPlayers = Field<Button>(launcher, "copyPlayerAddress");
            var copyHost = Field<Button>(launcher, "copyHostAddress");
            var diagnose = Field<Button>(launcher, "diagnoseNetwork");
            var qr = Field<PictureBox>(launcher, "hostQr");
            Check(!copyPlayers.Enabled && !copyHost.Enabled && !diagnose.Enabled, "No URL actions before startup.");
            var row = new string('0', 21);
            var matrix = String.Join("/", new string[] { row,row,row,row,row,row,row,row,row,row,row,row,row,row,row,row,row,row,row,row,row });
            typeof(Launcher).GetMethod("ReadStartup", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(launcher,
                new object[] { "TRIVIA_READY\thttp://127.0.0.1:12345/host?key=private\thttp://127.0.0.1:12345/\t" +
                    "http://127.0.0.1:12345/host-phone?key=private\t" + matrix });
            Check(copyPlayers.Enabled && copyHost.Enabled && diagnose.Enabled && qr.Image != null, "URL actions unlock on valid readiness.");
            Check(Field<Label>(launcher, "networkNote").Text.Contains("127") || Field<Label>(launcher, "networkNote").Text.Contains("компьютер"),
                "Loopback needs explicit phone access guidance.");
            // Exercise scaled layouts without claiming a physical monitor DPI test.
            var scroll = (Panel)launcher.Controls[0];
            Check(scroll.AutoScroll, "The launcher must scroll on constrained screens.");
            foreach (float scale in new float[] { 1f, 1.25f, 1.5f, 2f })
            {
                launcher.ClientSize = new Size(680, 480);
                launcher.Scale(new SizeF(scale, scale));
                launcher.PerformLayout();
                Check(qr.Parent != null && qr.Parent.Height >= qr.Bottom && qr.Height > 0, "Private QR remains in the scrollable layout.");
                launcher.Scale(new SizeF(1f / scale, 1f / scale));
            }
            typeof(Launcher).GetMethod("StopServer", BindingFlags.Instance | BindingFlags.NonPublic).Invoke(launcher,
                new object[] { "Stopped" });
            Check(!copyPlayers.Enabled && !copyHost.Enabled && !diagnose.Enabled && qr.Image == null, "No stale addresses or QR after stop.");
            Closed.Invoke(launcher, new object[] { new FormClosedEventArgs(CloseReason.UserClosing) });
        }
        CheckProbe(200, true);
        CheckProbe(503, false);
        Console.WriteLine("Launcher confirmation event handlers passed.");
        return 0;
    }
}
