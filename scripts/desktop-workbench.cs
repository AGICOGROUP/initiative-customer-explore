using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Threading;
using System.Windows.Forms;

internal sealed class DesktopWorkbench : Form
{
    private readonly string root = Path.GetFullPath(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "..", ".."));
    private readonly Label status = new Label();
    private readonly TextBox detail = new TextBox();
    private readonly Button retry = new Button();
    private readonly Button logs = new Button();

    private DesktopWorkbench()
    {
        Text = "AGICO 客户挖掘工作台";
        StartPosition = FormStartPosition.CenterScreen;
        FormBorderStyle = FormBorderStyle.FixedDialog;
        MinimizeBox = false;
        MaximizeBox = false;
        AutoScaleMode = AutoScaleMode.Dpi;
        ClientSize = new Size(500, 240);
        Font = new Font("Microsoft YaHei UI", 10);

        status.SetBounds(20, 18, 460, 42);
        detail.SetBounds(20, 68, 460, 100);
        detail.Multiline = true;
        detail.ReadOnly = true;
        detail.ScrollBars = ScrollBars.Vertical;
        detail.TabStop = false;
        detail.Text = "正在连接本机工作台并检查 Codex 执行器心跳。";

        retry.Text = "重试";
        retry.SetBounds(374, 186, 106, 34);
        retry.Click += delegate { Connect(); };
        logs.Text = "打开日志";
        logs.SetBounds(20, 186, 106, 34);
        var logDirectory = Path.Combine(root, "data", "web-demo-validation", "logs");
        logs.Click += delegate
        {
            if (Directory.Exists(logDirectory))
                Process.Start(new ProcessStartInfo(logDirectory) { UseShellExecute = true });
        };
        Controls.AddRange(new Control[] { status, detail, retry, logs });
        AcceptButton = retry;
        Shown += delegate { Connect(); };
    }

    private static string FindExecutable(string filename, params string[] standardPaths)
    {
        foreach (string path in standardPaths)
            if (File.Exists(path)) return path;
        foreach (string entry in (Environment.GetEnvironmentVariable("PATH") ?? "").Split(Path.PathSeparator))
        {
            var folder = entry.Trim().Trim('"');
            if (folder.Length == 0) continue;
            var path = Path.Combine(folder, filename);
            if (File.Exists(path)) return path;
        }
        return null;
    }

    private async void Connect()
    {
        retry.Enabled = false;
        logs.Enabled = false;
        status.Text = "正在启动工作台";
        detail.Text = "等待网站响应和 Codex 执行器心跳。";
        try
        {
            var programFiles = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles);
            var programFilesX86 = Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86);
            var localAppData = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
            const string browserPath = "Microsoft\\Edge\\Application\\msedge.exe";
            var edge = FindExecutable("msedge.exe", Path.Combine(programFilesX86, browserPath),
                Path.Combine(programFiles, browserPath), Path.Combine(localAppData, browserPath));
            if (edge == null) throw new InvalidOperationException("未找到 Microsoft Edge，请安装 Edge 后重试。");

            var node = FindExecutable("node.exe", Path.Combine(programFiles, "nodejs", "node.exe"));
            if (node == null) throw new InvalidOperationException("未找到 Node.js，请检查执行机的 Node.js 安装。");
            if (!File.Exists(Path.Combine(root, "scripts", "start-workbench.ts")))
                throw new InvalidOperationException("找不到项目启动脚本，请在原项目目录重新安装桌面入口。");

            var start = new ProcessStartInfo(node, "--import tsx scripts/start-workbench.ts --print-origin")
            {
                WorkingDirectory = root,
                UseShellExecute = false,
                CreateNoWindow = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
                StandardOutputEncoding = System.Text.Encoding.UTF8,
                StandardErrorEncoding = System.Text.Encoding.UTF8
            };
            string origin;
            using (var process = Process.Start(start))
            {
                var output = process.StandardOutput.ReadToEndAsync();
                var error = process.StandardError.ReadToEndAsync();
                origin = (await output).Trim();
                var reason = (await error).Trim();
                process.WaitForExit();
                if (process.ExitCode != 0)
                    throw new InvalidOperationException(reason.Length == 0 ? "本机服务未启动，请查看日志。" : reason);
            }
            Uri address;
            if (!Uri.TryCreate(origin, UriKind.Absolute, out address) ||
                address.Scheme != "http" || address.Port != 3115 || address.AbsolutePath != "/" ||
                address.UserInfo.Length > 0 || address.Query.Length > 0 || address.Fragment.Length > 0)
                throw new InvalidOperationException("启动器未返回有效的工作台地址。");

            var profile = Path.Combine(localAppData, "AGICO", "WorkbenchEdge");
            Directory.CreateDirectory(profile);
            Process.Start(new ProcessStartInfo(edge,
                "--no-first-run --no-default-browser-check --user-data-dir=\"" + profile + "\" --app=" + address.AbsoluteUri)
            {
                UseShellExecute = false
            });
            Close();
        }
        catch (Exception error)
        {
            if (IsDisposed) return;
            status.Text = "工作台连接失败";
            detail.Text = error.Message;
            retry.Enabled = true;
            logs.Enabled = Directory.Exists(Path.Combine(root, "data", "web-demo-validation", "logs"));
        }
    }

    [STAThread]
    private static void Main()
    {
        bool first;
        using (var instance = new Mutex(true, @"Local\AGICO.DesktopWorkbench", out first))
        {
            if (!first) return;
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new DesktopWorkbench());
        }
    }
}
