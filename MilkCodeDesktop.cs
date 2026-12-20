using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Reflection;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.Text.RegularExpressions;

[assembly: AssemblyTitle("MilkCode Desktop")]
[assembly: AssemblyDescription("MilkCode Desktop 1.4.0 - OpenAI-compatible AI chat and local agent workbench")]
[assembly: AssemblyInformationalVersion("1.4.0")]
[assembly: AssemblyVersion("1.4.0.0")]
[assembly: AssemblyFileVersion("1.4.0.0")]

static class Program
{
    [STAThread]
    static void Main()
    {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Application.Run(new MainForm());
    }
}

public partial class MainForm : Form
{
    private Microsoft.Web.WebView2.WinForms.WebView2 web;
    private readonly string BaseDir = AppDomain.CurrentDomain.BaseDirectory;
    private string ConfigDir = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), "MilkCodeDesktop-Release");
    private string DiagFile { get { return Path.Combine(ConfigDir, "diag.log"); } }
    private HttpClient http;
    private HttpClient httpProxy;
    private readonly Dictionary<int, CancellationTokenSource> activeFetches = new Dictionary<int, CancellationTokenSource>();
    private readonly object ctsLock = new object();
    private readonly Dictionary<string, Process> procs = new Dictionary<string, Process>();
    private readonly object procsLock = new object();


    private string DefaultWorkspace { get { return Path.Combine(ConfigDir, "workspace"); } }

    public MainForm()
    {
        Text = "MilkCode Desktop (PC)";
        Width = 1340; Height = 880;
        MinimumSize = new System.Drawing.Size(980, 640);
        StartPosition = FormStartPosition.CenterScreen;
        Directory.CreateDirectory(ConfigDir);
        web = new Microsoft.Web.WebView2.WinForms.WebView2();
        web.Dock = DockStyle.Fill;
        Controls.Add(web);
        /* The host is a .NET Framework 4.x app: ServicePointManager.DefaultConnectionLimit and SecurityProtocol must be set explicitly or TLS can default to old Ssl3/Tls (the relay rejects with 'unable to create SSL/TLS channel'). */
        try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)768 | SecurityProtocolType.Tls11 | SecurityProtocolType.Tls; } catch { }
        ServicePointManager.DefaultConnectionLimit = 32;
        var httpHandler = new HttpClientHandler { AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate, AllowAutoRedirect = false, UseProxy = false };
        var proxyHandler = new HttpClientHandler { AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate, AllowAutoRedirect = false, UseProxy = true };
        /* Local stub/mock and localhost targets never traverse the system proxy. External hosts use direct first when no system proxy is active, or system proxy with direct fallback when active. */
        http = new HttpClient(httpHandler) { Timeout = Timeout.InfiniteTimeSpan };
        httpProxy = new HttpClient(proxyHandler) { Timeout = Timeout.InfiniteTimeSpan };
        Load += OnLoad;
        FormClosed += (s, e) => { StopTerminals(); lock(procsLock) foreach(var p in procs.Values) try{p.Kill();}catch{} lock (ctsLock) { foreach (var c in activeFetches.Values) try { c.Cancel(); } catch { } activeFetches.Clear(); } };
    }

    NotifyIcon tray; Form bubble; bool hideOnMinimize;
    System.Windows.Forms.Timer pulse;
    System.Speech.Synthesis.SpeechSynthesizer speaker;
    System.Speech.Recognition.SpeechRecognitionEngine listener;
    void RestoreDesktop() { Show(); WindowState=FormWindowState.Normal; Activate(); }
    void SetBubble(bool visible) {
        if (!visible) { if(bubble!=null) bubble.Hide(); return; }
        if(bubble==null || bubble.IsDisposed) {
            var area=Screen.FromControl(this).WorkingArea;
            bubble=new Form { Text="MilkCode", TopMost=true, ShowInTaskbar=false, FormBorderStyle=FormBorderStyle.FixedToolWindow, StartPosition=FormStartPosition.Manual, Width=174, Height=84 };
            bubble.Left=area.Right-bubble.Width-20; bubble.Top=area.Bottom-bubble.Height-40;
            var open=new Button { Text="打开对话", Dock=DockStyle.Fill };
            var mic=new Button { Text="听写", Width=62, Dock=DockStyle.Right };
            open.Click+=(s,e)=>RestoreDesktop();
            mic.Click+=(s,e)=>{ RestoreDesktop(); Reply("{\"type\":\"startVoice\"}"); };
            bubble.Controls.Add(open); bubble.Controls.Add(mic);
        }
        bubble.Show();
    }
    void SetupDesktop() {
        var menu=new ContextMenuStrip();
        menu.Items.Add("打开 MilkCode",null,(s,e)=>RestoreDesktop());
        menu.Items.Add("显示 / 隐藏悬浮助手",null,(s,e)=>SetBubble(bubble==null||!bubble.Visible));
        menu.Items.Add("退出",null,(s,e)=>Close());
        tray=new NotifyIcon { Icon=System.Drawing.SystemIcons.Application,Text="MilkCode Desktop 1.4.0",ContextMenuStrip=menu,Visible=true };
        tray.DoubleClick+=(s,e)=>RestoreDesktop(); tray.BalloonTipClicked+=(s,e)=>RestoreDesktop();
        Resize+=(s,e)=>{if(hideOnMinimize && WindowState==FormWindowState.Minimized) Hide();};
        pulse=new System.Windows.Forms.Timer {Interval=5000};
        pulse.Tick+=(s,e)=>{if(!Visible || WindowState==FormWindowState.Minimized) Reply("{\"type\":\"schedulePulse\"}");}; pulse.Start();
        FormClosed+=(s,e)=>{pulse.Dispose();tray.Visible=false;tray.Dispose();menu.Dispose();if(bubble!=null)bubble.Dispose();if(speaker!=null)speaker.Dispose();if(listener!=null) listener.Dispose();};
    }
    async Task DesktopAction(string raw,string cmd) {
        int id=JsonEx.GetInt(raw,"id");string text="";
        try {
            if(cmd=="desktop.tray") hideOnMinimize=JsonEx.GetBool(raw,"value");
            else if(cmd=="desktop.bubble") SetBubble(JsonEx.GetBool(raw,"value"));
            else if(cmd=="desktop.notify") tray.ShowBalloonTip(4000,"MilkCode","任务状态已更新，点击查看。",ToolTipIcon.Info);
            else if(cmd=="desktop.stop") { if(speaker!=null)speaker.SpeakAsyncCancelAll(); if(listener!=null)listener.RecognizeAsyncCancel(); }
            else if(cmd=="desktop.speak") {
                string message=JsonEx.GetString(raw,"text");
                if(message.Length==0||message.Length>8000)throw new IOException("朗读长度应为 1 至 8000 个字符");
                if(speaker==null) speaker=new System.Speech.Synthesis.SpeechSynthesizer();
                speaker.SpeakAsyncCancelAll();speaker.SpeakAsync(message);
            } else if(cmd=="desktop.listen") {
                if(listener!=null)throw new IOException("正在听写");
                Approve("启用麦克风进行一次本地听写，最多 20 秒，内容只填入输入框。");
                var done=new TaskCompletionSource<string>();
                using(var input=new System.Speech.Recognition.SpeechRecognitionEngine()){
                    listener=input;
                    try {
                        input.LoadGrammar(new System.Speech.Recognition.DictationGrammar()); input.SetInputToDefaultAudioDevice();
                        input.RecognizeCompleted+=(s,e)=>{if(e.Error!=null) done.TrySetException(e.Error);else done.TrySetResult(e.Cancelled||e.Result==null?"":e.Result.Text);};
                        input.RecognizeAsync(System.Speech.Recognition.RecognizeMode.Single);
                        if(await Task.WhenAny(done.Task,Task.Delay(20000))!=done.Task){input.RecognizeAsyncCancel();throw new IOException("听写超时");}
                        text=await done.Task;
                    } finally {listener=null;}
                }
            } else throw new IOException("未知桌面操作");
            Reply("{\"type\":\"hostResult\",\"id\":"+id+",\"text\":"+JsonEx.Quote(text)+"}");
        }catch(Exception ex){Reply("{\"type\":\"hostError\",\"id\":"+id+",\"message\":"+JsonEx.Quote(ex.Message)+"}");}
    }
    private void Log(string s)
    {
        try { File.AppendAllText(DiagFile, s + "\r\n"); } catch { }
    }

    private async void OnLoad(object sender, EventArgs e)
    {
        try
        {
            Log("load start " + DateTime.Now.ToString("HH:mm:ss") + " ui=" + UiDir);
            var env = await Microsoft.Web.WebView2.Core.CoreWebView2Environment.CreateAsync(null, Path.Combine(ConfigDir, "WebView2"));
            await web.EnsureCoreWebView2Async(env);
            web.CoreWebView2.Settings.AreDevToolsEnabled = true;
            web.CoreWebView2.Settings.IsStatusBarEnabled = false;
            web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
            Directory.CreateDirectory(WorkspaceDir);
            var core = web.CoreWebView2;
            core.NavigationStarting += (o,a) => { if(a.Uri != "https://app.milkcode.local/ui.html") a.Cancel=true; else StopTerminals(); };
            core.NewWindowRequested += (o,a) => { a.Handled=true; };
            SetupDesktop();
            core.AddHostObjectToScript("milkStore",new MilkStore(ConfigDir));
            web.CoreWebView2.WebMessageReceived += OnWebMessage;
            Log("webview ready " + web.CoreWebView2.Environment.BrowserVersionString);
            // Serve the UI files from disk via a virtual host so relative <script src> / <link> all load.
            string uiDir = UiDir;
            web.CoreWebView2.SetVirtualHostNameToFolderMapping("app.milkcode.local", uiDir, Microsoft.Web.WebView2.Core.CoreWebView2HostResourceAccessKind.Allow);
            web.CoreWebView2.Navigate("https://app.milkcode.local/ui.html");
        }
        catch (Exception ex)
        {
            Log("ERR " + ex);
            MessageBox.Show("WebView2 init failed: " + ex.Message, Text);
        }
    }

    private string UiDir
    {
        get
        {
            string local = Path.Combine(BaseDir, "ui");
            if (File.Exists(Path.Combine(local, "ui.html"))) return local;
            // dev fallback when running from source tree
            string dev = Path.Combine(BaseDir, "milk_analysis", "desktop");
            if (File.Exists(Path.Combine(dev, "ui.html"))) return dev;
            return local;
        }
    }

    private async void OnWebMessage(object sender, Microsoft.Web.WebView2.Core.CoreWebView2WebMessageReceivedEventArgs e)
    {
        if(e.Source!="https://app.milkcode.local/ui.html")return;
        string raw = e.WebMessageAsJson;
        try
        {
            /* JS sends JSON.stringify(obj); WebView2 then serialises that string as a JSON string literal, so WebMessageAsJson is quoted and escaped. Unwrap one level so key lookups see {"cmd":...}. */
            if (raw != null)
            {
                string tt = raw.Trim();
                if (tt.Length >= 2 && tt[0] == '"' && tt[tt.Length - 1] == '"')
                {
                    int pp = 1; raw = JsonEx.ReadString(tt, ref pp);
                }
            }
            string cmd = JsonEx.GetString(raw, "cmd");
            if (cmd == "log") { Log("js: " + JsonEx.GetString(raw, "message")); return; }
            Log("msg cmd=[" + cmd + "]");
            if (cmd == "abort")
            {
                lock (tcLock) tcState.Clear();
                lock (ctsLock)
                {
                    foreach (var c in activeFetches.Values) { try { c.Cancel(); } catch { } }
                }
                return;
            }
            if (cmd == "fs.create" || cmd == "fs.mkdir" || cmd == "fs.save" || cmd == "fs.rename" || cmd == "fs.remove") { ManageFile(raw,cmd); return; }
            if (cmd == "fs.read" || cmd == "fs.write" || cmd == "fs.list" || cmd == "fs.delete")
            {
                HandleFs(raw, cmd);
                return;
            }
            if (cmd == "mcp.stdio") { await RunMcp(raw); return; }
            if (cmd == "workspace.pick" || cmd == "workspace.reset") { ChangeWorkspace(JsonEx.GetInt(raw,"id"),cmd == "workspace.reset"); return; }
            if(cmd!=null && cmd.StartsWith("desktop.")){await DesktopAction(raw,cmd);return;}
            if (cmd == "term.send" || cmd == "term.stop") { await HandleTerminal(raw,cmd=="term.stop"); return; }
            if (cmd == "sh.run") { await HandleSh(raw); return; }
            if (cmd == "sh.kill")
            {
                string kid = JsonEx.GetString(raw, "id");
                lock (procsLock)
                {
                    Process p;
                    if (procs.TryGetValue(kid, out p)) { try { p.Kill(); } catch { } procs.Remove(kid); }
                }
                return;
            }
            if (cmd == "fs.readImage" || cmd == "env.info" || cmd == "env.check" || cmd == "fs.stat")
            {
                int id0 = JsonEx.GetInt(raw, "id");
                if (cmd == "env.info")
                {
                    Reply("{\"type\":\"hostResult\",\"id\":" + id0 + ",\"workspace\":" + JsonEx.Quote(WorkspaceDir) + ",\"os\":" + JsonEx.Quote(Environment.OSVersion.ToString()) + ",\"user\":" + JsonEx.Quote(Environment.UserName) + "}");
                    return;
                }
                if (cmd == "env.check")
                {
                    string checkJson = await Task.Run(() => BuildEnvCheckJson(id0));
                    Reply(checkJson);
                    return;
                }
                if (cmd == "fs.stat")
                {
                    Reply(BuildFsStatJson(id0, JsonEx.RawValue(raw, "paths")));
                    return;
                }
                try
                {
                    string p0 = ResolvePath(JsonEx.GetString(raw,"path"));
                    Approve(cmd+"\n"+p0);
                    p0 = ResolvePath(p0);
                    byte[] b;
                    using (var imageStream = File.OpenRead(p0)) {
                        if (imageStream.Length > 4194304) throw new IOException("图片预览上限 4 MiB");
                        using (var reader = new BinaryReader(imageStream)) b = reader.ReadBytes((int)imageStream.Length);
                    }
                    string mime = p0.EndsWith(".png", StringComparison.OrdinalIgnoreCase) ? "image/png" : (p0.EndsWith(".jpg", StringComparison.OrdinalIgnoreCase) || p0.EndsWith(".jpeg", StringComparison.OrdinalIgnoreCase)) ? "image/jpeg" : (p0.EndsWith(".webp", StringComparison.OrdinalIgnoreCase) ? "image/webp" : (p0.EndsWith(".gif", StringComparison.OrdinalIgnoreCase) ? "image/gif" : "application/octet-stream"));
                    Reply("{\"type\":\"hostResult\",\"id\":" + id0 + ",\"mime\":" + JsonEx.Quote(mime) + ",\"size\":" + b.Length + ",\"data\":" + JsonEx.Quote(Convert.ToBase64String(b)) + "}");
                }
                catch (Exception ex) { Reply("{\"type\":\"hostError\",\"id\":" + id0 + ",\"message\":" + JsonEx.Quote(ex.Message) + "}"); }
                return;
            }
            if (cmd != null && cmd.StartsWith("bs.")) { var ignored = OnBrowserMessage(raw, cmd); return; }
            if (cmd != "fetch") return;

            int id = JsonEx.GetInt(raw, "id");
            string _b = JsonEx.GetString(raw, "body");
            string _m = ""; try { _m = JsonEx.GetString(_b, "model"); } catch { }
            Log("fetch id=" + id + " model=" + _m + " bodyLen=" + (_b == null ? 0 : _b.Length));
            lock (tcLock) tcState.Remove(id);
            string url = JsonEx.GetString(raw, "url");
            string token = JsonEx.GetString(raw, "token");
            string body = JsonEx.GetString(raw, "body");
            bool stream = JsonEx.GetBool(raw, "stream");
            string method = (JsonEx.GetString(raw, "method") ?? "").Trim().ToUpperInvariant();
            if (method.Length == 0) method = "POST";
            string headersRaw = JsonEx.RawValue(raw, "headers");

            CancellationTokenSource cts = new CancellationTokenSource();
            lock (ctsLock) activeFetches[id] = cts;

            try
            {
                bool isWebGet = id < 0 && (method == "GET" || method == "HEAD") && string.IsNullOrWhiteSpace(token);
                string defaultUa = isWebGet
                    ? "Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0"
                    : "MilkCode/1.0 (Android)";
                HttpResponseMessage resp = await SendWithRoutingAsync(method, url, token, body, stream, headersRaw, defaultUa, isWebGet ? 3 : 0, cts.Token);
                using (resp)
                {
                    int code = (int)resp.StatusCode;
                    if (stream && resp.IsSuccessStatusCode)
                    {
                        using (cts.Token.Register(() => resp.Dispose())) await HandleStream(id, resp, cts.Token, JsonEx.GetBool(raw, "rawEvents"));
                        Log("stream done id=" + id + " code=" + code); Reply("{\"type\":\"fetchResult\",\"id\":" + id + ",\"status\":" + code + ",\"body\":\"\"}");
                    }
                    else
                    {
                        string text = await resp.Content.ReadAsStringAsync();
                        Log("fetch ok id=" + id + " code=" + code + " len=" + (text == null ? 0 : text.Length)); Reply("{\"type\":\"fetchResult\",\"id\":" + id + ",\"status\":" + code + ",\"body\":" + JsonEx.Quote(text) + "}");
                    }
                }
            }
            catch (OperationCanceledException)
            {
                Reply("{\"type\":\"fetchError\",\"id\":" + id + ",\"status\":0,\"message\":" + JsonEx.Quote("已停止") + "}");
            }
            catch (Exception ex)
            {
                Log("fetch EX " + ex.GetType().Name + ": " + ex.Message + (ex.InnerException != null ? " / inner: " + ex.InnerException.Message : ""));
                Reply("{\"type\":\"fetchError\",\"id\":" + id + ",\"status\":0,\"message\":" + JsonEx.Quote(ex.Message) + "}");
            }
            finally
            {
                lock (ctsLock) { CancellationTokenSource cur; if (activeFetches.TryGetValue(id, out cur) && cur == cts) activeFetches.Remove(id); }
                cts.Dispose();
            }
        }
        catch (Exception ex)
        {
            Log("MSGERR " + ex); 
            Reply("{\"type\":\"fetchError\",\"id\":0,\"status\":0,\"message\":" + JsonEx.Quote(ex.Message) + "}");
        }
    }

    /* Host filesystem helper for the agent tool layer. Relative paths resolve inside the workspace. */
    private string selectedWorkspace;
    private string WorkspaceDir { get { return selectedWorkspace ?? DefaultWorkspace; } }
    private void SelectWorkspace(string folder)
    {
        string full = Path.GetFullPath(folder);
        var dir = new DirectoryInfo(full);
        if (!dir.Exists || dir.Parent == null || full.StartsWith(@"\\") || new DriveInfo(dir.Root.FullName).DriveType != DriveType.Fixed)
            throw new IOException("请选择本地固定磁盘上的非根目录");
        for (var at = dir; at != null; at = at.Parent)
            if ((at.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("不支持链接目录");
        selectedWorkspace = dir.FullName;
    }
    private static string ArgMcp(string s) {
        if (s.IndexOfAny(new[]{(char)0,(char)10,(char)13,(char)34}) >= 0) throw new IOException("参数不支持引号和换行");
        return "\"" + s + new string((char)92,s.Length - s.TrimEnd((char)92).Length) + "\"";
    }
    private static string McpLine(StreamReader output, string wanted) {
        var line = new StringBuilder();
        for (int n=0;n<1048576;n++) {
            int c=output.Read(); if(c<0) throw new IOException("MCP 服务提前退出");
            if(c!=10){line.Append((char)c); continue;}
            string value=line.ToString(); line.Clear();
            if(JsonEx.GetString(value,"id")==wanted) return value;
        }
        throw new IOException("MCP 响应超过限制");
    }
    private async Task RunMcp(string raw) {
        int id=JsonEx.GetInt(raw,"id");
        try {
            string exe=JsonEx.GetString(raw,"exe"), args=JsonEx.RawValue(raw,"argv"), request=JsonEx.GetString(raw,"request");
            if(!Regex.IsMatch(exe,@"^[A-Za-z]:[\\/]") || !exe.EndsWith(".exe",StringComparison.OrdinalIgnoreCase) || !File.Exists(exe)) throw new IOException("需要本地 EXE 绝对路径");
            exe=Path.GetFullPath(exe);
            string method=JsonEx.GetString(request,"method");
            if((method!="tools/list" && method!="tools/call") || request.Length>65536 || request.Contains("\n") || request.Contains("\r")) throw new IOException("无效 MCP 请求");
            int count=JsonEx.ArrayLength(args); if(count>32) throw new IOException("参数过多");
            var launch=new List<string>();
            for(int i=0;i<count;i++){string v=JsonEx.ArrayItem(args,i); int pos=0; if(!v.StartsWith("\"")) throw new IOException("无效参数"); launch.Add(ArgMcp(JsonEx.ReadString(v,ref pos)));}
            var info = new ProcessStartInfo(exe,string.Join(" ",launch)){WorkingDirectory=WorkspaceDir,UseShellExecute=false,CreateNoWindow=true,RedirectStandardInput=true,RedirectStandardOutput=true,RedirectStandardError=true,StandardOutputEncoding=Encoding.UTF8};
            Approve("MCP STDIO 本地进程，具有当前用户权限："+method+"\n"+exe+"\n"+info.Arguments+"\n"+WorkspaceDir);
            using(var p=new Process{StartInfo=info}) {
                string key="mcp-"+id; lock(procsLock){if(procs.Count>=8) throw new IOException("进程繁忙"); procs.Add(key,p);}
                try {
                    p.Start(); p.ErrorDataReceived+=(s,e)=>{}; p.BeginErrorReadLine();
                    var job=Task.Run(()=>{
                        var input=new StreamWriter(p.StandardInput.BaseStream,new UTF8Encoding(false)){AutoFlush=true,NewLine="\n"};
                        input.WriteLine("{\"jsonrpc\":\"2.0\",\"id\":\"init\",\"method\":\"initialize\",\"params\":{\"protocolVersion\":\"2025-06-18\",\"capabilities\":{},\"clientInfo\":{\"name\":\"MilkCode\",\"version\":\"1.4.0\"}}}");
                        string init=McpLine(p.StandardOutput,"init");
                        if(String.IsNullOrEmpty(JsonEx.RawValue(init,"result"))) throw new IOException("MCP 初始化失败");
                        input.WriteLine("{\"jsonrpc\":\"2.0\",\"method\":\"notifications/initialized\"}");
                        input.WriteLine(request); return McpLine(p.StandardOutput,JsonEx.GetString(request,"id"));
                    });
                    if(await Task.WhenAny(job,Task.Delay(20000))!=job){var observed=job.ContinueWith(t=>{var fault=t.Exception;},TaskContinuationOptions.OnlyOnFaulted); throw new TimeoutException("MCP STDIO 超时");}
                    Reply("{\"type\":\"hostResult\",\"id\":"+id+",\"response\":"+JsonEx.Quote(await job)+"}");
                } finally {
                    try { p.StandardInput.Close(); if(!p.WaitForExit(150)) p.Kill(); } catch { try{p.Kill();}catch{} }
                    lock(procsLock) procs.Remove(key);
                }
            }
        } catch(Exception e){Reply("{\"type\":\"hostError\",\"id\":"+id+",\"message\":"+JsonEx.Quote(e.Message)+"}");}
    }
    private void ChangeWorkspace(int id, bool reset)
    {
        try {
            lock (procsLock) if (terminals.Count != 0 || procs.Count != 0) throw new IOException("请先结束正在运行的命令");
            if (reset) SelectWorkspace(DefaultWorkspace);
            else using (var dialog = new FolderBrowserDialog { Description = "选择本窗口的工作区（重启后恢复默认目录）", SelectedPath = WorkspaceDir }) {
                if (dialog.ShowDialog(this) != DialogResult.OK) throw new OperationCanceledException("已取消选择");
                SelectWorkspace(dialog.SelectedPath);
            }
            Reply("{\"type\":\"hostResult\",\"id\":"+id+",\"workspace\":"+JsonEx.Quote(WorkspaceDir)+"}");
        } catch (Exception e) {
            Reply("{\"type\":\"hostError\",\"id\":"+id+",\"message\":"+JsonEx.Quote(e.Message)+"}");
        }
    }
    private string ResolvePath(string p)
    {
        if (string.IsNullOrWhiteSpace(p)) p = ".";
        p = p.Replace('/', '\\').Trim();
        return InRoot(WorkspaceDir,p);
    }

    static void ManageEntry(string cmd,string path,string dest,string raw) {
        if(cmd=="fs.create") { using(File.Open(path,FileMode.CreateNew,FileAccess.Write)){} }
        else if(cmd=="fs.mkdir") { if(Directory.Exists(path)) throw new IOException("目录已存在"); Directory.CreateDirectory(path); }
        else if(cmd=="fs.rename") { if(Directory.Exists(path)) Directory.Move(path,dest); else File.Move(path,dest); }
        else if(cmd=="fs.remove") { if(Directory.Exists(path)) Directory.Delete(path,false); else File.Delete(path); }
        else if(cmd=="fs.save") {
            var utf=new UTF8Encoding(false,true); string text=JsonEx.GetString(raw,"content");
            if(text.IndexOf((char)0)>=0 || utf.GetByteCount(text)>65536) throw new IOException("仅支持 64 KiB 以内 UTF-8 文本");
            string tmp=Path.Combine(Path.GetDirectoryName(path),Path.GetRandomFileName());
            var stream=new FileStream(tmp,FileMode.CreateNew,FileAccess.Write);
            try {
                using(stream) {
                    var bytes=utf.GetBytes(text); stream.Write(bytes,0,bytes.Length); stream.Flush(true);
                }
                using(var current=new FileStream(path,FileMode.Open,FileAccess.Read,FileShare.Read|FileShare.Delete)) {
                    if(current.Length>65536) throw new IOException("原文件过大");
                    using(var reader=new BinaryReader(current)) {
                        string before=utf.GetString(reader.ReadBytes((int)current.Length));
                        if(before.IndexOf((char)0)>=0 || before!=JsonEx.GetString(raw,"original")) throw new IOException("文件已变化，请重新加载");
                        File.Replace(tmp,path,null);
                    }
                }
            } finally { if(File.Exists(tmp)) File.Delete(tmp); }
        } else throw new IOException("未知文件操作");
    }
    void ManageFile(string raw,string cmd) {
        int id=JsonEx.GetInt(raw,"id");
        try {
            string path=ResolvePath(JsonEx.GetString(raw,"path")),dest=null;
            if(String.Equals(path,ResolvePath("."),StringComparison.OrdinalIgnoreCase))throw new IOException("不能修改工作区根目录");
            if(cmd=="fs.rename"){
                string name=JsonEx.GetString(raw,"newName");
                if(String.IsNullOrWhiteSpace(name)||name.IndexOfAny(Path.GetInvalidFileNameChars())>=0||name.TrimEnd((char)32,(char)46)!=name)throw new IOException("名称无效");
                dest=ResolvePath(Path.Combine(Path.GetDirectoryName(path),name));
            }
            Approve(cmd+"\n"+path+(dest==null?"":"\n→ "+dest)+(cmd=="fs.remove"?"\n永久删除，不经过回收站":""));
            ManageEntry(cmd,ResolvePath(path),dest==null?null:ResolvePath(dest),raw);
            Reply("{\"type\":\"hostResult\",\"id\":"+id+"}");
        } catch(Exception ex) { Reply("{\"type\":\"hostError\",\"id\":"+id+",\"message\":"+JsonEx.Quote(ex.Message)+"}"); }
    }
    private void HandleFs(string raw, string cmd)
    {
        int id = JsonEx.GetInt(raw, "id");
        try
        {
            string path = ResolvePath(JsonEx.GetString(raw, "path"));
            Approve(cmd+"\n"+path);
            path=ResolvePath(path);
            if (cmd == "fs.read")
            {
                long offset = JsonEx.GetInt(raw, "offset_bytes");
                int maxBytes = JsonEx.GetInt(raw, "max_bytes");
                if (maxBytes <= 0 || maxBytes > 1048576) maxBytes = 65536;
                if (offset < 0) offset = 0;
                using (FileStream fs = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
                {
                    if (offset > fs.Length) offset = fs.Length;
                    fs.Seek(offset, SeekOrigin.Begin);
                    byte[] buf = new byte[(int)Math.Min(maxBytes, fs.Length - offset)];
                    int n = 0, r;
                    while (n < buf.Length && (r = fs.Read(buf, n, buf.Length - n)) > 0) n += r;
                    string text = Encoding.UTF8.GetString(buf, 0, n);
                    Reply("{\"type\":\"hostResult\",\"id\":" + id + ",\"size\":" + fs.Length + ",\"offset_bytes\":" + offset + ",\"read_bytes\":" + n + ",\"truncated\":" + (offset + n < fs.Length ? "true" : "false") + ",\"content\":" + JsonEx.Quote(text) + "}");
                }
            }
            else if (cmd == "fs.write")
            {
                Directory.CreateDirectory(Path.GetDirectoryName(path));
                string content = JsonEx.GetString(raw, "content");
                bool append = JsonEx.GetBool(raw, "append");
                if (append) File.AppendAllText(path, content ?? "", new UTF8Encoding(false));
                else File.WriteAllText(path, content ?? "", new UTF8Encoding(false));
                Reply("{\"type\":\"hostResult\",\"id\":" + id + ",\"bytes\":" + Encoding.UTF8.GetByteCount(content ?? "") + ",\"appended\":" + (append ? "true" : "false") + "}");
            }
            else if (cmd == "fs.list")
            {
                int limit = JsonEx.GetInt(raw, "limit"); if (limit <= 0 || limit > 500) limit = 80;
                int offset = JsonEx.GetInt(raw, "offset"); if (offset < 0) offset = 0;
                bool hidden = JsonEx.GetBool(raw, "show_hidden");
                string[] entries = Directory.GetFileSystemEntries(path);
                Array.Sort(entries, StringComparer.OrdinalIgnoreCase);
                var sb = new StringBuilder();
                sb.Append("{\"type\":\"hostResult\",\"id\":").Append(id).Append(",\"path\":").Append(JsonEx.Quote(path)).Append(",\"total\":").Append(entries.Length).Append(",\"entries\":[");
                int shown = 0;
                for (int i = offset; i < entries.Length && shown < limit; i++)
                {
                    string name = Path.GetFileName(entries[i]);
                    if (!hidden && name.StartsWith(".")) continue;
                    bool dir = Directory.Exists(entries[i]);
                    long len = 0; try { if (!dir) len = new FileInfo(entries[i]).Length; } catch { }
                    if (shown > 0) sb.Append(',');
                    sb.Append("{\"name\":").Append(JsonEx.Quote(name)).Append(",\"type\":").Append(JsonEx.Quote(dir ? "dir" : "file")).Append(",\"size\":").Append(len).Append('}');
                    shown++;
                }
                sb.Append("],\"truncated\":").Append(offset + shown < entries.Length ? "true" : "false").Append('}');
                Reply(sb.ToString());
            }
            else if (cmd == "fs.delete")
            {
                if (Directory.Exists(path)) throw new IOException("不允许递归删除目录");
                else if (File.Exists(path)) File.Delete(path);
                Reply("{\"type\":\"hostResult\",\"id\":" + id + ",\"deleted\":true}");
            }
        }
        catch (Exception ex)
        {
            Reply("{\"type\":\"hostError\",\"id\":" + id + ",\"message\":" + JsonEx.Quote(ex.Message) + "}");
        }
    }

    [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
    static extern Microsoft.Win32.SafeHandles.SafeFileHandle CreateJobObject(IntPtr attributes, string name);
    [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
    static extern bool SetInformationJobObject(Microsoft.Win32.SafeHandles.SafeFileHandle job,int kind,byte[] info,int size);
    [System.Runtime.InteropServices.DllImport("kernel32.dll", SetLastError=true)]
    static extern bool AssignProcessToJobObject(Microsoft.Win32.SafeHandles.SafeFileHandle job,IntPtr process);
    [System.Runtime.InteropServices.DllImport("kernel32.dll")] static extern uint GetOEMCP();
    sealed class Terminal : IDisposable {
        public readonly Process Shell = new Process();
        readonly Microsoft.Win32.SafeHandles.SafeFileHandle job = CreateJobObject(IntPtr.Zero,null);
        static void RequireWsl2() {
            using(var lx=Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Lxss")){
                string id=lx==null?null:lx.GetValue("DefaultDistribution") as string;
                if(String.IsNullOrEmpty(id))throw new IOException("未配置 WSL2 默认发行版，请先在 Windows 中安装并初始化 Linux 发行版");
                using(var distro=lx.OpenSubKey(id)){
                    if(distro==null||Convert.ToInt32(distro.GetValue("Version",0))!=2) throw new IOException("默认发行版不是 WSL2，请先检查 wsl -l -v");
                }
            }
        }
        public bool Linux;
        public void Start(string cwd,bool linux=false) {
            Linux=linux;
            if(linux) RequireWsl2();
            if(linux && !File.Exists(Path.Combine(Environment.SystemDirectory,"wsl.exe"))) throw new IOException("未安装 WSL2，请先配置默认 Linux 发行版");
            // x64 JOBOBJECT_EXTENDED_LIMIT_INFORMATION: KILL_ON_JOB_CLOSE.
            byte[] limits = new byte[144]; limits[17] = 0x20;
            if(IntPtr.Size!=8 || job.IsInvalid || !SetInformationJobObject(job,9,limits,limits.Length)) throw new IOException("无法建立终端进程组");
            Encoding oem = linux ? (Encoding)new UTF8Encoding(false,true) : Encoding.GetEncoding((int)GetOEMCP(),EncoderFallback.ExceptionFallback,DecoderFallback.ReplacementFallback);
            Shell.StartInfo = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory,linux?"wsl.exe":"cmd.exe"),linux?"--exec /bin/sh -s":"/d /q") {
                WorkingDirectory=cwd, UseShellExecute=false, CreateNoWindow=true, RedirectStandardInput=true, RedirectStandardOutput=true, RedirectStandardError=true, StandardOutputEncoding=oem, StandardErrorEncoding=oem };
            Shell.Start();
            if(!AssignProcessToJobObject(job,Shell.Handle)) { Shell.Kill(); throw new IOException("终端进程组绑定失败"); }
        }
        public void Dispose() { job.Dispose(); Shell.Dispose(); }
    }
    readonly Dictionary<int,Terminal> terminals = new Dictionary<int,Terminal>();
    void StopTerminals() { foreach(var t in terminals.Values) t.Dispose(); terminals.Clear(); }
    async Task PipeTerminal(int key,Terminal t,StreamReader stream) {
        char[] buf = new char[4096]; int count;
        while((count=await stream.ReadAsync(buf,0,buf.Length))>0) {
            Terminal live; if(!terminals.TryGetValue(key,out live)||live!=t) return;
            Reply("{\"type\":\"termData\",\"key\":"+key+",\"text\":"+JsonEx.Quote(new string(buf,0,count))+"}");
            await Task.Delay(15);
        }
    }
    async void WatchTerminal(int key,Terminal t) {
        try { await Task.WhenAll(PipeTerminal(key,t,t.Shell.StandardOutput),PipeTerminal(key,t,t.Shell.StandardError)); }
        catch(Exception ex) { Log("terminal: "+ex.GetType().Name); }
        Terminal live; if(!terminals.TryGetValue(key,out live)||live!=t) return;
        terminals.Remove(key); t.Dispose(); Reply("{\"type\":\"termExit\",\"key\":"+key+"}");
    }
    async Task HandleTerminal(string raw,bool stop) {
        int id=JsonEx.GetInt(raw,"id"), key=JsonEx.GetInt(raw,"key"); Terminal t;
        terminals.TryGetValue(key,out t);
        try {
            if(stop) { if(t!=null){ terminals.Remove(key); t.Dispose(); } }
            else {
                string line=JsonEx.GetString(raw,"line")??"";
                if(key<=0 || line.Length>500 || Regex.IsMatch(line,@"[\p{Cc}\p{Cf}]")) throw new IOException("请输入单行命令（最多 500 字符）");
                string cwd=t==null?ResolvePath(JsonEx.GetString(raw,"cwd")):"延续当前 Shell 目录";
                bool linux=t==null?JsonEx.GetBool(raw,"linux"):t.Linux;
                Approve((linux?"WSL 默认发行版 ":"CMD ")+"交互终端 #"+key+"，当前用户权限，不受工作区限制。输入：\n"+line+"\n"+cwd);
                if(t==null) {
                    if(terminals.Count>=8) throw new IOException("最多 8 个终端");
                    t=new Terminal(); try { t.Start(ResolvePath(cwd),linux); } catch { t.Dispose(); throw; }
                    terminals.Add(key,t); WatchTerminal(key,t);
                }
                try {
                    byte[] bytes=t.Shell.StartInfo.StandardOutputEncoding.GetBytes(line+(t.Linux?"\n":"\r\n"));
                    await t.Shell.StandardInput.BaseStream.WriteAsync(bytes,0,bytes.Length);
                    await t.Shell.StandardInput.BaseStream.FlushAsync();
                } catch {
                    Terminal live; if(terminals.TryGetValue(key,out live) && live==t){ terminals.Remove(key); t.Dispose(); Reply("{\"type\":\"termExit\",\"key\":"+key+"}"); }
                    throw;
                }
            }
            Reply("{\"type\":\"hostResult\",\"id\":"+id+"}");
        } catch(Exception ex) { Reply("{\"type\":\"hostError\",\"id\":"+id+",\"message\":"+JsonEx.Quote(ex.Message)+"}"); }
    }
    /* Shell: runs a real Windows process under cmd.exe with output capture, timeout and kill. */
    private static async Task CaptureOutput(StreamReader reader, StringBuilder buffer)
    {
        char[] block = new char[4096];
        int n;
        while ((n = await reader.ReadAsync(block, 0, block.Length).ConfigureAwait(false)) > 0) {
            lock (buffer) {
                int left = 131072 - buffer.Length;
                if (left > 0) buffer.Append(block, 0, Math.Min(n, left));
                if (left >= 0 && n > left) buffer.Append("\n[输出已截断]");
            }
        }
    }
    private async Task HandleSh(string raw)
    {
        int id = JsonEx.GetInt(raw, "id");
        string command = JsonEx.GetString(raw, "command");
        string cwd = JsonEx.GetString(raw, "cwd");
        int timeout = JsonEx.GetInt(raw, "timeout_seconds");
        if (timeout <= 0 || timeout > 600) timeout = 60;
        try
        {
            string dir = ResolvePath(cwd);
            Approve("命令将以当前用户权限运行，不受工作区限制。\n"+dir+"\n"+command);
            dir=ResolvePath(dir);
            if (!Directory.Exists(dir)) { Reply("{\"type\":\"hostError\",\"id\":" + id + ",\"message\":" + JsonEx.Quote("cwd not found: " + dir) + "}"); return; }
            Directory.CreateDirectory(WorkspaceDir);
            ProcessStartInfo psi = new ProcessStartInfo("cmd.exe", "/d /s /c " + command);
            psi.WorkingDirectory = dir;
            psi.UseShellExecute = false;
            psi.RedirectStandardOutput = true;
            psi.RedirectStandardError = true;
            psi.RedirectStandardInput = true;
            psi.CreateNoWindow = true;
            psi.StandardOutputEncoding = Encoding.UTF8;
            psi.StandardErrorEncoding = Encoding.UTF8;
            psi.EnvironmentVariables["PYTHONIOENCODING"] = "utf-8";
            using (var p = new Process { StartInfo = psi }) {
                string key = id.ToString();
                lock (procsLock) {
                    if (procs.Count >= 8 || procs.ContainsKey(key)) throw new IOException("终端繁忙或请求重复");
                    procs.Add(key,p);
                }
                try {
                    var so = new StringBuilder(); var se = new StringBuilder();
                    p.Start();
                    p.StandardInput.Close();
                    var drain = Task.WhenAll(CaptureOutput(p.StandardOutput,so),CaptureOutput(p.StandardError,se));
                    bool exited = await Task.Run(() => p.WaitForExit(timeout * 1000));
                    if (!exited) { try { p.Kill(); } catch (InvalidOperationException) {} }
                    bool drained = await Task.WhenAny(drain,Task.Delay(1500)) == drain;
                    if (drained) await drain;
                    else {
                        var observe = drain.ContinueWith(t => { var failure = t.Exception; },TaskContinuationOptions.OnlyOnFaulted);
                        lock (se) se.Append("\n[输出读取超时]");
                    }
                    int code = exited ? p.ExitCode : -1;
                    string outText, errText;
                    lock (so) outText = so.ToString();
                    lock (se) errText = se.ToString();
                    Reply("{\"type\":\"hostResult\",\"id\":" + id + ",\"exit_code\":" + code + ",\"timed_out\":" + (exited ? "false" : "true") + ",\"stdout\":" + JsonEx.Quote(outText) + ",\"stderr\":" + JsonEx.Quote(errText) + "}");
                } finally { lock (procsLock) procs.Remove(key); }
            }
        }
        catch (Exception ex)
        {
            Reply("{\"type\":\"hostError\",\"id\":" + id + ",\"message\":" + JsonEx.Quote(ex.Message) + "}");
        }
    }

    private readonly object tcLock = new object();
    private readonly Dictionary<int, Dictionary<int, StringBuilder[]>> tcState = new Dictionary<int, Dictionary<int, StringBuilder[]>>();

    private void ApplyToolCallsDelta(int id, string arrayJson)
    {
        int n = JsonEx.ArrayLength(arrayJson);
        for (int i = 0; i < n; i++)
        {
            string obj = JsonEx.ArrayItem(arrayJson, i);
            if (obj != null) ApplyToolCallDelta(id, obj);
        }
    }

    // Accumulates {index,id,type,function:{name,arguments}} fragments: name is concatenated only when it changed,
    // arguments are always concatenated (they are streamed token by token).
    private void ApplyToolCallDelta(int id, string objJson)
    {
        lock (tcLock)
        {
            Dictionary<int, StringBuilder[]> m;
            if (!tcState.TryGetValue(id, out m)) { m = new Dictionary<int, StringBuilder[]>(); tcState[id] = m; }
            int idx = JsonEx.GetInt(objJson, "index");
            StringBuilder[] b;
            if (!m.TryGetValue(idx, out b)) { b = new StringBuilder[] { new StringBuilder(), new StringBuilder(), new StringBuilder(), new StringBuilder() }; m[idx] = b; }
            string tid = JsonEx.GetString(objJson, "id");
            if (!string.IsNullOrEmpty(tid)) b[0].Length = 0; if (!string.IsNullOrEmpty(tid)) b[0].Append(tid);
            string name = JsonEx.DeepString(objJson, "function", "name");
            if (!string.IsNullOrEmpty(name) && b[1].ToString() != name) b[1].Append(name);
            string arg = JsonEx.DeepString(objJson, "function", "arguments");
            if (!string.IsNullOrEmpty(arg)) b[2].Append(arg);
            else
            {
                string direct = JsonEx.GetString(objJson, "arguments");
                if (!string.IsNullOrEmpty(direct)) b[2].Append(direct);
            }
        }
    }

    private string ToolCallsJson(int id)
    {
        lock (tcLock)
        {
            // Only the current request's calls: state for other ids must never leak into this response.
            Dictionary<int, StringBuilder[]> cur;
            if (!tcState.TryGetValue(id, out cur)) cur = new Dictionary<int, StringBuilder[]>();
            var all = new SortedDictionary<int, StringBuilder[]>();
            foreach (var kv in cur) all[kv.Key] = kv.Value;
            var sb = new StringBuilder("[");
            bool first = true;
            foreach (var kv in all)
            {
                if (!first) sb.Append(",");
                first = false;
                sb.Append("{\"index\":").Append(kv.Key).Append(",\"id\":").Append(JsonEx.Quote(kv.Value[0].ToString()))
                  .Append(",\"type\":\"function\",\"function\":{\"name\":").Append(JsonEx.Quote(kv.Value[1].ToString()))
                  .Append(",\"arguments\":").Append(JsonEx.Quote(kv.Value[2].ToString())).Append("}}");
            }
            sb.Append("]");
            return sb.ToString();
        }
    }
    private async Task HandleStream(int id, HttpResponseMessage resp, CancellationToken ct, bool rawEvents)
    {
        using (Stream s = await resp.Content.ReadAsStreamAsync())
        using (var sr = new StreamReader(s, Encoding.UTF8))
        {
            while (true)
            {
                string line;
                try { line = await sr.ReadLineAsync(); }
                catch (OperationCanceledException) { break; }
                if (line == null) break;
                line = line.Trim();
                if (line.Length == 0) continue;
                if (line.StartsWith(":")) continue;
                if (!line.StartsWith("data:")) continue;
                string data = line.Substring(5).Trim();
                if(rawEvents && data!="[DONE]"){ Reply("{\"type\":\"stream\",\"id\":"+id+",\"packet\":"+JsonEx.Quote(data)+"}");continue; }
                if (data == "[DONE]")
                {
                    Reply("{\"type\":\"stream\",\"id\":" + id + ",\"done\":true}");
                    break;
                }
                // parse choices[0].delta.content / delta.reasoning_content
                string delta = JsonEx.DeepString(data, "choices", "content");
                string reasoning = JsonEx.DeepString(data, "choices", "reasoning_content");
                string usage = null;
                if (data.Contains("\"usage\"")) usage = JsonEx.RawValue(data, "usage");
                // OpenAI streams tool_calls as deltas that must be accumulated by index; also tolerate an accumulated array.
                string tcs = JsonEx.RawValue(data, "tool_calls");
                if (tcs != null && tcs.StartsWith("["))
                {
                    ApplyToolCallsDelta(id, tcs);
                    Reply("{\"type\":\"stream\",\"id\":" + id + ",\"tool_calls\":" + ToolCallsJson(id) + "}");
                }
                else
                {
                    string tc = JsonEx.RawValue(data, "tool_call");
                    if (tc != null && tc.StartsWith("{"))
                    {
                        ApplyToolCallDelta(id, tc);
                        Reply("{\"type\":\"stream\",\"id\":" + id + ",\"tool_calls\":" + ToolCallsJson(id) + "}");
                    }
                }
                if (!string.IsNullOrEmpty(delta) || !string.IsNullOrEmpty(reasoning) || usage != null)
                {
                    var sb = new StringBuilder();
                    sb.Append("{\"type\":\"stream\",\"id\":").Append(id);
                    if (!string.IsNullOrEmpty(delta)) sb.Append(",\"delta\":").Append(JsonEx.Quote(delta));
                    if (!string.IsNullOrEmpty(reasoning)) sb.Append(",\"reasoning\":").Append(JsonEx.Quote(reasoning));
                    if (usage != null) sb.Append(",\"usage\":").Append(JsonEx.Quote("tokens " + usage));
                    sb.Append("}");
                    Reply(sb.ToString());
                }
            }
        }
        ct.ThrowIfCancellationRequested();
    }

    /* -------- embedded browser: CDP runtime (execute inside the real page) + screenshot -------- */
    private string ExtractV(string cdpResp)
    {
        /* {"id":n,"result":{"result":{"type":"string","value":"..."}}} */
        int i = cdpResp.IndexOf("\"result\":{\"result\":{", StringComparison.Ordinal);
        if (i < 0) return null;
        i = cdpResp.IndexOf("\"value\"", i, StringComparison.Ordinal);
        if (i < 0) return null;
        i += 7;
        while (i < cdpResp.Length && (cdpResp[i] == ' ' || cdpResp[i] == '\t' || cdpResp[i] == '\r' || cdpResp[i] == '\n')) i++;
        if (i >= cdpResp.Length || cdpResp[i] != '"') return null;
        i++;
        var sb = new StringBuilder();
        while (i < cdpResp.Length)
        {
            char c = cdpResp[i++];
            if (c == '"') break;
            if (c == '\\' && i < cdpResp.Length)
            {
                char e = cdpResp[i++];
                if (e == 'u' && i + 4 <= cdpResp.Length) { sb.Append((char)Convert.ToInt32(cdpResp.Substring(i, 4), 16)); i += 4; }
                else if (e == 'n') sb.Append('\n'); else if (e == 'r') sb.Append('\r'); else if (e == 't') sb.Append('\t');
                else if (e == 'b') sb.Append('\b'); else if (e == 'f') sb.Append('\f'); else sb.Append(e);
            }
            else sb.Append(c);
        }
        return sb.ToString();
    }

    private static string EscapeShort(string s)
    {
        if (s == null) return "";
        s = s.Replace("\\", "/").Replace("\r", " ").Replace("\n", " ");
        return s.Length > 300 ? s.Substring(0, 300) : s;
    }

    private void RealReply(string id, string jsonBody)
    {
        string body = jsonBody ?? "";
        if (body.StartsWith("{\"type\":\"hostResult\",", StringComparison.Ordinal))
            body = "{\"type\":\"hostResult\",\"id\":" + JsonEx.Quote(id) + "," + body.Substring("{\"type\":\"hostResult\",".Length);
        else if (body.StartsWith("{\"type\":\"hostError\",", StringComparison.Ordinal))
            body = "{\"type\":\"hostError\",\"id\":" + JsonEx.Quote(id) + "," + body.Substring("{\"type\":\"hostError\",".Length);
        Reply(body);
    }

    private async Task OnBrowserMessage(string raw, string cmd)
    {
        string id = JsonEx.GetString(raw, "id");
        string payload = JsonEx.RawValue(raw, "payload");
        if (string.IsNullOrEmpty(payload)) payload = "{}";
        try
        {
            if (cmd == "bs.exec") { await BsExec(id, payload); return; }
            if (cmd == "bs.title" || cmd == "bs.html") { await BsInfo(id, cmd); return; }
            if (cmd == "bs.screenshot") { await BsScreenshot(id); return; }
        }
        catch (Exception ex) { RealReply(id, "{\"type\":\"hostError\",\"message\":" + SerStr(ex.Message) + "}"); }
    }

    private string SerStr(string s) { return JsonEx.Quote(s ?? ""); }

    private async Task BsInfo(string id, string cmd)
    {
        string js = "(function(){return JSON.stringify({title:document.title,url:location.href,html:" + (cmd == "bs.html" ? "document.documentElement.outerHTML" : "\"\"") + "});})()";
        string ev = "{\"expression\":" + SerStr(js) + ",\"returnByValue\":true}";
        string r = await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", ev);
        string val = ExtractV(r);
        if (val != null)
        {
            RealReply(id, "{\"type\":\"hostResult\",\"title\":" + SerStr(JsonEx.GetString(val, "title")) + ",\"url\":" + SerStr(JsonEx.GetString(val, "url")) + ",\"html\":" + SerStr(JsonEx.GetString(val, "html")) + "}");
            return;
        }
        /* fallback: the UI page itself (title only) */
        RealReply(id, "{\"type\":\"hostResult\",\"title\":" + SerStr(web.CoreWebView2.DocumentTitle) + ",\"url\":" + SerStr(web.CoreWebView2.Source) + ",\"html\":\"\"}");
    }

    private async Task BsExec(string id, string payload)
    {
        string source = JsonEx.GetString(payload, "source");
        string argRaw = JsonEx.RawValue(payload, "arg");
        if (string.IsNullOrEmpty(argRaw) || argRaw == "null") argRaw = "null";
        /* The bridge sends sources as self-invoking expressions, e.g. (function(a){...})(args).  Evaluate the expression and return its value. */
        string js = "(function(){try{ var args=" + argRaw + "; with(args){ var __sev=" + JsonEx.Quote(source) + "; var __r=(new Function(__sev))(); } return JSON.stringify({ok:true,result:__r===undefined?null:__r}); }catch(e){ return JSON.stringify({ok:false,error:String(e&&e.message||e)}); }})()";
        string ev = "{\"expression\":" + SerStr(js) + ",\"returnByValue\":true}";
        string r = await web.CoreWebView2.CallDevToolsProtocolMethodAsync("Runtime.evaluate", ev);
        string val = ExtractV(r);
        if (val == null) { RealReply(id, "{\"type\":\"hostError\",\"message\":" + SerStr("evaluate failed: " + EscapeShort(r)) + "}"); return; }
        RealReply(id, "{\"type\":\"hostResult\",\"result\":" + SerStr(val) + "}");
    }

    private async Task BsScreenshot(string id)
    {
        if (web == null || web.Width <= 0 || web.Height <= 0) { RealReply(id, "{\"type\":\"hostError\",\"message\":" + SerStr("webview not ready") + "}"); return; }
        using (var ms = new MemoryStream())
        {
            await web.CoreWebView2.CapturePreviewAsync(Microsoft.Web.WebView2.Core.CoreWebView2CapturePreviewImageFormat.Png, ms);
            string b64 = Convert.ToBase64String(ms.ToArray());
            RealReply(id, "{\"type\":\"hostResult\",\"dataUrl\":\"data:image/png;base64," + b64 + "\",\"width\":" + web.Width + ",\"height\":" + web.Height + "}");
        }
    }
    [System.Runtime.InteropServices.DllImport("winmm.dll")] static extern uint waveInGetNumDevs();
    [System.Runtime.InteropServices.DllImport("winmm.dll")] static extern uint waveOutGetNumDevs();

    internal static bool IsRestrictedIp(IPAddress ip)
    {
        if (ip == null) return true;
        if (IPAddress.IsLoopback(ip) || ip.Equals(IPAddress.Any) || ip.Equals(IPAddress.IPv6Any) || ip.Equals(IPAddress.IPv6None)) return true;
        if (ip.IsIPv4MappedToIPv6) ip = ip.MapToIPv4();
        byte[] b = ip.GetAddressBytes();
        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetwork)
        {
            if (b[0] == 0 || b[0] == 10 || b[0] == 127) return true;
            if (b[0] == 169 && b[1] == 254) return true;
            if (b[0] == 172 && b[1] >= 16 && b[1] <= 31) return true;
            if (b[0] == 192 && b[1] == 168) return true;
            if (b[0] == 100 && b[1] >= 64 && b[1] <= 127) return true;
            if (b[0] >= 224) return true;
            return false;
        }
        if (ip.AddressFamily == System.Net.Sockets.AddressFamily.InterNetworkV6)
        {
            if (ip.IsIPv6LinkLocal || ip.IsIPv6SiteLocal || ip.IsIPv6Multicast) return true;
            if ((b[0] & 0xFE) == 0xFC) return true; // fc00::/7 unique local
        }
        return false;
    }

    internal static bool IsRestrictedRedirectTarget(Uri target)
    {
        if (target == null || (target.Scheme != "https" && target.Scheme != "http")) return true;
        if (target.IsLoopback || string.Equals(target.Host, "localhost", StringComparison.OrdinalIgnoreCase)) return true;
        IPAddress parsed;
        if (IPAddress.TryParse(target.Host, out parsed)) return IsRestrictedIp(parsed);
        try
        {
            IPAddress[] addrs = Dns.GetHostAddresses(target.Host);
            if (addrs == null || addrs.Length == 0) return true;
            foreach (var a in addrs) if (IsRestrictedIp(a)) return true;
            return false;
        }
        catch { return false; /* When a system HTTP proxy resolves DNS remotely, local DNS may not resolve external hosts. */ }
    }

    internal static Uri ValidateRedirectHop(Uri current, Uri locationHeader)
    {
        if (current == null || locationHeader == null) throw new IOException("无效重定向目标");
        Uri next = locationHeader.IsAbsoluteUri ? locationHeader : new Uri(current, locationHeader);
        if (next.Scheme != "https" && next.Scheme != "http") throw new IOException("不支持的重定向协议");
        if (!string.IsNullOrEmpty(next.UserInfo)) throw new IOException("拒绝含凭据的重定向地址");
        if (current.Scheme == "https" && next.Scheme != "https") throw new IOException("拒绝 HTTPS 降级重定向");
        if (!current.IsLoopback && IsRestrictedRedirectTarget(next)) throw new IOException("拒绝重定向到内网或本机地址");
        return next;
    }

    private static HttpRequestMessage BuildOutboundRequest(string method, Uri uri, string token, string body, bool stream, string headersRaw, string defaultUa, bool stripAuth)
    {
        var req = new HttpRequestMessage(new HttpMethod(method), uri);
        if (method != "GET" && method != "HEAD") req.Content = new StringContent(body ?? "", Encoding.UTF8, "application/json");
        bool hasCustomUa = false;
        if (!string.IsNullOrWhiteSpace(headersRaw) && headersRaw.StartsWith("{"))
        {
            foreach (Match hm in Regex.Matches(headersRaw, "\"([^\"]+)\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\""))
            {
                string hk = hm.Groups[1].Value;
                if (stripAuth && (string.Equals(hk, "Authorization", StringComparison.OrdinalIgnoreCase) || string.Equals(hk, "Cookie", StringComparison.OrdinalIgnoreCase) || hk.IndexOf("api-key", StringComparison.OrdinalIgnoreCase) >= 0)) continue;
                if (string.Equals(hk, "User-Agent", StringComparison.OrdinalIgnoreCase)) hasCustomUa = true;
                req.Headers.TryAddWithoutValidation(hk, hm.Groups[2].Value);
            }
        }
        if (!hasCustomUa) req.Headers.TryAddWithoutValidation("User-Agent", defaultUa);
        if (defaultUa.StartsWith("Mozilla/", StringComparison.Ordinal))
            req.Headers.TryAddWithoutValidation("Accept-Language", "zh-CN,zh;q=0.9,en;q=0.8");
        if (!stripAuth && !string.IsNullOrWhiteSpace(token)) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + token);
        if (stream) req.Headers.TryAddWithoutValidation("Accept", "text/event-stream");
        return req;
    }

    private static bool SystemProxyActiveFor(Uri uri)
    {
        if (uri == null || uri.IsLoopback) return false;
        try
        {
            IWebProxy wp = WebRequest.GetSystemWebProxy();
            if (wp == null || wp.IsBypassed(uri)) return false;
            Uri p = wp.GetProxy(uri);
            return p != null && (!string.Equals(p.Host, uri.Host, StringComparison.OrdinalIgnoreCase) || p.Port != uri.Port);
        }
        catch { return false; }
    }

    private async Task<HttpResponseMessage> SendOnceWithProxyFallbackAsync(string method, Uri uri, string token, string body, bool stream, string headersRaw, string defaultUa, bool stripAuth, CancellationToken ct)
    {
        HttpCompletionOption opt = stream ? HttpCompletionOption.ResponseHeadersRead : HttpCompletionOption.ResponseContentRead;
        if (uri.IsLoopback || uri.Host.EndsWith(".baidu.com", StringComparison.OrdinalIgnoreCase))
        {
            try
            {
                using (var req = BuildOutboundRequest(method, uri, token, body, stream, headersRaw, defaultUa, stripAuth))
                    return await http.SendAsync(req, opt, ct);
            }
            catch { if (uri.IsLoopback || ct.IsCancellationRequested) throw; }
        }
        bool preferProxy = SystemProxyActiveFor(uri);
        bool isSafeMethod = method == "GET" || method == "HEAD";
        if (!preferProxy && !isSafeMethod)
        {
            using (var req = BuildOutboundRequest(method, uri, token, body, stream, headersRaw, defaultUa, stripAuth))
                return await http.SendAsync(req, opt, ct);
        }
        HttpClient primary = preferProxy ? httpProxy : http;
        HttpClient secondary = preferProxy ? http : httpProxy;
        try
        {
            using (var probeCts = CancellationTokenSource.CreateLinkedTokenSource(ct))
            {
                if (!preferProxy) probeCts.CancelAfter(6000);
                using (var req = BuildOutboundRequest(method, uri, token, body, stream, headersRaw, defaultUa, stripAuth))
                    return await primary.SendAsync(req, opt, probeCts.Token);
            }
        }
        catch (Exception ex)
        {
            if (ct.IsCancellationRequested) throw;
            Log("http fallback (" + (preferProxy ? "proxy->direct" : "direct->proxy") + ") for " + uri.Host + ": " + ex.GetType().Name);
        }
        using (var req2 = BuildOutboundRequest(method, uri, token, body, stream, headersRaw, defaultUa, stripAuth))
            return await secondary.SendAsync(req2, opt, ct);
    }

    private async Task<HttpResponseMessage> SendWithRoutingAsync(string method, string url, string token, string body, bool stream, string headersRaw, string defaultUa, int maxRedirects, CancellationToken ct)
    {
        Uri current = new Uri(url);
        bool stripAuth = false;
        string curMethod = method;
        for (int hop = 0; ; hop++)
        {
            HttpResponseMessage resp = await SendOnceWithProxyFallbackAsync(curMethod, current, token, body, stream, headersRaw, defaultUa, stripAuth, ct);
            int code = (int)resp.StatusCode;
            bool isRedirect = (code == 301 || code == 302 || code == 303 || code == 307 || code == 308) && resp.Headers.Location != null;
            if (!isRedirect || hop >= maxRedirects || (curMethod != "GET" && curMethod != "HEAD")) return resp;
            Uri next;
            try { next = ValidateRedirectHop(current, resp.Headers.Location); }
            catch { resp.Dispose(); throw; }
            if (!string.Equals(current.Host, next.Host, StringComparison.OrdinalIgnoreCase)) stripAuth = true;
            if (code == 303 && curMethod != "HEAD") curMethod = "GET";
            resp.Dispose();
            current = next;
        }
    }

    private string BuildFsStatJson(int id, string pathsArr)
    {
        try
        {
            int count = JsonEx.ArrayLength(pathsArr);
            if (count > 200) count = 200;
            var sb = new StringBuilder();
            sb.Append("{\"type\":\"hostResult\",\"id\":").Append(id).Append(",\"items\":[");
            int written = 0;
            for (int i = 0; i < count; i++)
            {
                string item = JsonEx.ArrayItem(pathsArr, i);
                if (item == null || !item.StartsWith("\"")) continue;
                int pos = 0;
                string rel = JsonEx.ReadString(item, ref pos);
                bool exists = false; long size = 0;
                try
                {
                    string full = ResolvePath(rel);
                    if (File.Exists(full)) { exists = true; size = new FileInfo(full).Length; }
                    else if (Directory.Exists(full)) { exists = true; }
                }
                catch { exists = false; }
                if (written++ > 0) sb.Append(',');
                sb.Append("{\"path\":").Append(JsonEx.Quote(rel)).Append(",\"exists\":").Append(exists ? "true" : "false").Append(",\"size\":").Append(size).Append('}');
            }
            sb.Append("]}");
            return sb.ToString();
        }
        catch (Exception ex) { return "{\"type\":\"hostError\",\"id\":" + id + ",\"message\":" + JsonEx.Quote(ex.Message) + "}"; }
    }

    private string BuildEnvCheckJson(int id)
    {
        string wv = "";
        try { if (web != null && web.CoreWebView2 != null) wv = web.CoreWebView2.Environment.BrowserVersionString; } catch { }
        bool sqliteOk = false;
        try { string tmp = Path.Combine(ConfigDir, ".probe"); Directory.CreateDirectory(ConfigDir); sqliteOk = File.Exists(Path.Combine(Environment.SystemDirectory, "winsqlite3.dll")); } catch { }
        bool wsOk = false;
        try { Directory.CreateDirectory(WorkspaceDir); wsOk = (File.GetAttributes(WorkspaceDir) & FileAttributes.ReparsePoint) == 0; } catch { }
        bool proxyOn = SystemProxyActiveFor(new Uri("https://www.bing.com"));
        string wsl = "未安装";
        try
        {
            if (File.Exists(Path.Combine(Environment.SystemDirectory, "wsl.exe")))
            {
                using (var lx = Microsoft.Win32.Registry.CurrentUser.OpenSubKey(@"Software\Microsoft\Windows\CurrentVersion\Lxss"))
                {
                    string defId = lx == null ? null : lx.GetValue("DefaultDistribution") as string;
                    if (!string.IsNullOrEmpty(defId))
                    {
                        using (var d = lx.OpenSubKey(defId))
                        {
                            int ver = d == null ? 0 : Convert.ToInt32(d.GetValue("Version", 0));
                            string dName = d == null ? defId : (d.GetValue("DistributionName") as string ?? defId);
                            wsl = ver == 2 ? ("WSL2 就绪 (" + dName + ")") : ("非 WSL2 (" + dName + ")");
                        }
                    }
                    else wsl = "未配置默认 Linux 发行版";
                }
            }
        }
        catch { }
        int ttsCount = 0, sttCount = 0; bool micOk = false;
        uint outDevs = 0, inDevs = 0;
        try { outDevs = waveOutGetNumDevs(); inDevs = waveInGetNumDevs(); } catch { }
        try { using (var sp = new System.Speech.Synthesis.SpeechSynthesizer()) ttsCount = sp.GetInstalledVoices().Count; } catch { }
        try
        {
            var recs = System.Speech.Recognition.SpeechRecognitionEngine.InstalledRecognizers();
            sttCount = recs.Count;
            if (sttCount > 0 && inDevs > 0)
            {
                using (var sr = new System.Speech.Recognition.SpeechRecognitionEngine()) { sr.LoadGrammar(new System.Speech.Recognition.DictationGrammar()); sr.SetInputToDefaultAudioDevice(); micOk = true; }
            }
        }
        catch { micOk = false; }
        return "{\"type\":\"hostResult\",\"id\":" + id
            + ",\"version\":\"1.4.0\""
            + ",\"webview\":" + JsonEx.Quote(wv)
            + ",\"sqlite\":" + (sqliteOk ? "true" : "false")
            + ",\"workspace\":" + JsonEx.Quote(WorkspaceDir)
            + ",\"workspaceOk\":" + (wsOk ? "true" : "false")
            + ",\"systemProxy\":" + (proxyOn ? "true" : "false")
            + ",\"wsl\":" + JsonEx.Quote(wsl)
            + ",\"ttsVoices\":" + ttsCount
            + ",\"sttRecognizers\":" + sttCount
            + ",\"audioOut\":" + outDevs
            + ",\"audioIn\":" + inDevs
            + ",\"micReady\":" + (micOk ? "true" : "false") + "}";
    }

    private void Reply(string json)
    {
        try
        {
            if (web != null && web.CoreWebView2 != null)
                web.CoreWebView2.PostWebMessageAsJson(json);
        }
        catch { }
    }
}

public static class JsonEx
{
    public static string GetString(string json, string key)
    {
        int i = FindKey(json, key);
        if (i < 0) return "";
        i = SkipWs(json, i);
        if (i >= json.Length || json[i] != '"') return "";
        return ReadString(json, ref i);
    }

    public static string ReadString(string json, ref int i)
    {
        i++; // opening quote
        var sb = new StringBuilder();
        while (i < json.Length)
        {
            char c = json[i++];
            if (c == '"') break;
            if (c == '\\' && i < json.Length)
            {
                char n = json[i++];
                switch (n)
                {
                    case 'n': sb.Append('\n'); break;
                    case 'r': sb.Append('\r'); break;
                    case 't': sb.Append('\t'); break;
                    case 'b': sb.Append('\b'); break;
                    case 'f': sb.Append('\f'); break;
                    case 'u':
                        if (i + 4 <= json.Length)
                        {
                            int code;
                            if (int.TryParse(json.Substring(i, 4), System.Globalization.NumberStyles.HexNumber, null, out code))
                                sb.Append((char)code);
                            i += 4;
                        }
                        break;
                    default: sb.Append(n); break;
                }
            }
            else sb.Append(c);
        }
        return sb.ToString();
    }

    public static int GetInt(string json, string key)
    {
        int i = FindKey(json, key);
        if (i < 0) return 0;
        i = SkipWs(json, i);
        int start = i;
        while (i < json.Length && (char.IsDigit(json[i]) || json[i] == '-')) i++;
        int v;
        return int.TryParse(json.Substring(start, i - start), out v) ? v : 0;
    }

    public static bool GetBool(string json, string key)
    {
        int i = FindKey(json, key);
        if (i < 0) return false;
        i = SkipWs(json, i);
        return string.CompareOrdinal(json, i, "true", 0, 4) == 0;
    }

    private static int FindKey(string json, string key)
    {
        string pat = "\"" + key + "\":";
        int i = json.IndexOf(pat, StringComparison.Ordinal);
        return i < 0 ? -1 : i + pat.Length;
    }

    private static int SkipWs(string s, int i)
    {
        while (i < s.Length && char.IsWhiteSpace(s[i])) i++;
        return i;
    }

    // Find a string value anywhere under a container key (e.g. choices[0].delta.content).
    public static string DeepString(string json, string containerKey, string leafKey)
    {
        int pos = 0;
        string leafPat = "\"" + leafKey + "\":";
        while (true)
        {
            int idx = json.IndexOf(leafPat, pos, StringComparison.Ordinal);
            if (idx < 0) return "";
            int v = SkipWs(json, idx + leafPat.Length);
            if (v < json.Length && json[v] == '"')
            {
                string val = ReadString(json, ref v);
                // ensure reasonably scoped: container key should appear before this location
                if (containerKey == null || json.Substring(0, idx).Contains("\"" + containerKey + "\"")) return val;
            }
            pos = idx + leafPat.Length;
        }
    }

    // Return raw JSON text of a value by key (e.g. usage object).
    public static string RawValue(string json, string key)
    {
        int i = FindKey(json, key);
        if (i < 0) return null;
        i = SkipWs(json, i);
        if (i >= json.Length) return null;
        int start = i;
        char c = json[i];
        if (c == '{' || c == '[')
        {
            char open = c, close = c == '{' ? '}' : ']';
            int depth = 0; bool inStr = false;
            for (; i < json.Length; i++)
            {
                char x = json[i];
                if (inStr)
                {
                    if (x == '\\') { i++; continue; }
                    if (x == '"') inStr = false;
                }
                else
                {
                    if (x == '"') inStr = true;
                    else if (x == open) depth++;
                    else if (x == close) { depth--; if (depth == 0) { i++; break; } }
                }
            }
            return json.Substring(start, i - start);
        }
        if (c == '"') { int p = i; return ReadString(json, ref p); }
        while (i < json.Length && json[i] != ',' && json[i] != '}' && json[i] != ']' && !char.IsWhiteSpace(json[i])) i++;
        return json.Substring(start, i - start);
    }

    // ---- minimal JSON array helpers for OpenAI tool_calls deltas ----
    public static int ArrayLength(string arr)
    {
        if (arr == null) return 0;
        int n = 0, i = 0;
        while (i < arr.Length && arr[i] != '[') i++;
        if (i >= arr.Length) return 0;
        i++;
        while (i < arr.Length)
        {
            i = SkipWs(arr, i);
            if (i >= arr.Length) break;
            if (arr[i] == ']') break;
            if (arr[i] == ',') { i++; continue; }
            i = SkipValue(arr, i);
            n++;
            i = SkipWs(arr, i);
            if (i < arr.Length && arr[i] == ',') i++;
        }
        return n;
    }

    public static string ArrayItem(string arr, int index)
    {
        if (arr == null) return null;
        int i = 0;
        while (i < arr.Length && arr[i] != '[') i++;
        if (i >= arr.Length) return null;
        i++;
        int n = 0;
        while (i < arr.Length)
        {
            i = SkipWs(arr, i);
            if (i >= arr.Length || arr[i] == ']') break;
            if (arr[i] == ',') { i++; continue; }
            int start = i;
            i = SkipValue(arr, i);
            if (n == index) return arr.Substring(start, i - start);
            n++;
            i = SkipWs(arr, i);
            if (i < arr.Length && arr[i] == ',') i++;
        }
        return null;
    }

    // Returns the index just past one JSON value starting at i (handles strings with escapes, nesting).
    private static int SkipValue(string s, int i)
    {
        i = SkipWs(s, i);
        if (i >= s.Length) return i;
        char c = s[i];
        if (c == '"')
        {
            i++;
            while (i < s.Length)
            {
                if (s[i] == '\\') { i += 2; continue; }
                if (s[i] == '"') { i++; break; }
                i++;
            }
            return i;
        }
        if (c == '{' || c == '[')
        {
            char close = c == '{' ? '}' : ']';
            int depth = 0;
            while (i < s.Length)
            {
                char x = s[i];
                if (x == '"')
                {
                    i++;
                    while (i < s.Length)
                    {
                        if (s[i] == '\\') { i += 2; continue; }
                        if (s[i] == '"') { i++; break; }
                        i++;
                    }
                    continue;
                }
                if (x == c || x == '{' || x == '[') depth++;
                else if (x == close || x == '}' || x == ']') { depth--; if (depth == 0) { i++; break; } }
                i++;
            }
            return i;
        }
        while (i < s.Length && s[i] != ',' && s[i] != ']' && s[i] != '}' && !char.IsWhiteSpace(s[i])) i++;
        return i;
    }

    public static string Quote(string s)
    {
        if (s == null) s = "";
        var sb = new StringBuilder("\"");
        foreach (char c in s)
        {
            switch (c)
            {
                case '"': sb.Append("\\\""); break;
                case '\\': sb.Append("\\\\"); break;
                case '\n': sb.Append("\\n"); break;
                case '\r': sb.Append("\\r"); break;
                case '\t': sb.Append("\\t"); break;
                case '\b': sb.Append("\\b"); break;
                case '\f': sb.Append("\\f"); break;
                default:
                    if (c < 0x20) sb.Append("\\u").Append(((int)c).ToString("x4"));
                    else sb.Append(c);
                    break;
            }
        }
        return sb.Append("\"").ToString();
    }
}
