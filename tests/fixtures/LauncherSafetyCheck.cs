using System;
using System.Diagnostics;
using System.Reflection;
using System.Windows.Forms;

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
        Console.WriteLine("Launcher confirmation event handlers passed.");
        return 0;
    }
}
