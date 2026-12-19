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
[assembly: AssemblyDescription("MilkCode Desktop 1.1.0 - OpenAI-compatible AI chat and local agent workbench")]
[assembly: AssemblyInformationalVersion("1.1.0")]
[assembly: AssemblyVersion("1.1.0.0")]
[assembly: AssemblyFileVersion("1.1.0.0")]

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
    private CancellationTokenSource currentCts;
    private readonly object ctsLock = new object();
    private readonly Dictionary<string, Process> procs = new Dictionary<string, Process>();
    private readonly object procsLock = new object();


    private string WorkspaceDir { get { return Path.Combine(ConfigDir, "workspace"); } }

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
        /* WebView2's WinINET stack may use the system proxy (registry internet settings) for localhost too, but .NET Framework's HttpClientHandler defaults to IE proxy; for a local stub/mock (or an explicit localhost target) never send it through the system proxy. For remote hosts, probe if direct works, otherwise fall back to system proxy. */
        http = new HttpClient(httpHandler);
        http.Timeout = Timeout.InfiniteTimeSpan;
        Load += OnLoad;
        FormClosed += (s, e) => { try { if (currentCts != null) currentCts.Cancel(); } catch { } };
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
            core.NavigationStarting += (o,a) => { if(a.Uri != "https://app.milkcode.local/ui.html") a.Cancel=true; };
            core.NewWindowRequested += (o,a) => { a.Handled=true; };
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
                CancellationTokenSource c;
                lock (ctsLock) c = currentCts;
                if (c != null) { try { c.Cancel(); } catch { } }
                return;
            }
            if (cmd == "fs.read" || cmd == "fs.write" || cmd == "fs.list" || cmd == "fs.delete")
            {
                HandleFs(raw, cmd);
                return;
            }
            if (cmd == "sh.run") { HandleSh(raw); return; }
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
            if (cmd == "fs.readImage" || cmd == "env.info")
            {
                int id0 = JsonEx.GetInt(raw, "id");
                if (cmd == "env.info")
                {
                    Reply("{\"type\":\"hostResult\",\"id\":" + id0 + ",\"workspace\":" + JsonEx.Quote(WorkspaceDir) + ",\"os\":" + JsonEx.Quote(Environment.OSVersion.ToString()) + ",\"user\":" + JsonEx.Quote(Environment.UserName) + "}");
                    return;
                }
                try
                {
                    string p0 = ResolvePath(JsonEx.GetString(raw,"path"));
                    Approve(cmd+"\n"+p0);
                    byte[] b = File.ReadAllBytes(p0);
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
            lock (ctsLock) currentCts = cts;

            using (var req = new HttpRequestMessage(new HttpMethod(method), url))
            {
                if (method != "GET" && method != "HEAD") req.Content = new StringContent(body ?? "", Encoding.UTF8, "application/json");
                req.Headers.TryAddWithoutValidation("User-Agent", "MilkCode/1.0 (Android)");
                if (!string.IsNullOrWhiteSpace(token)) req.Headers.TryAddWithoutValidation("Authorization", "Bearer " + token);
                if (stream) req.Headers.TryAddWithoutValidation("Accept", "text/event-stream");
                if (!string.IsNullOrWhiteSpace(headersRaw) && headersRaw.StartsWith("{"))
                {
                    foreach (System.Text.RegularExpressions.Match hm in System.Text.RegularExpressions.Regex.Matches(headersRaw, "\"([^\"]+)\"\\s*:\\s*\"((?:[^\"\\\\]|\\\\.)*)\""))
                    {
                        req.Headers.TryAddWithoutValidation(hm.Groups[1].Value, hm.Groups[2].Value);
                    }
                }

                try
                {
                    HttpResponseMessage resp = await http.SendAsync(req, stream ? HttpCompletionOption.ResponseHeadersRead : HttpCompletionOption.ResponseContentRead, cts.Token);
                    int code = (int)resp.StatusCode;
                    if (stream && resp.IsSuccessStatusCode)
                    {
                        using(cts.Token.Register(()=>resp.Dispose())) await HandleStream(id, resp, cts.Token, JsonEx.GetBool(raw,"rawEvents"));
                        Log("stream done id=" + id + " code=" + code); Reply("{\"type\":\"fetchResult\",\"id\":" + id + ",\"status\":" + code + ",\"body\":\"\"}");
                    }
                    else
                    {
                        string text = await resp.Content.ReadAsStringAsync();
                        Log("fetch ok id=" + id + " code=" + code + " len=" + (text==null?0:text.Length)); Reply("{\"type\":\"fetchResult\",\"id\":" + id + ",\"status\":" + code + ",\"body\":" + JsonEx.Quote(text) + "}");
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
                    lock (ctsLock) { if (currentCts == cts) currentCts = null; }
                    cts.Dispose();
                }
            }
        }
        catch (Exception ex)
        {
            Log("MSGERR " + ex); 
            Reply("{\"type\":\"fetchError\",\"id\":0,\"status\":0,\"message\":" + JsonEx.Quote(ex.Message) + "}");
        }
    }

    /* Host filesystem helper for the agent tool layer. Relative paths resolve inside the workspace. */
    private string ResolvePath(string p)
    {
        if (string.IsNullOrWhiteSpace(p)) p = ".";
        p = p.Replace('/', '\\').Trim();
        return InRoot(WorkspaceDir,p);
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

    /* Shell: runs a real Windows process under cmd.exe with output capture, timeout and kill. */
    private void HandleSh(string raw)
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
            Process p = new Process { StartInfo = psi };
            int pid = id;
            lock (procsLock) procs[pid.ToString()] = p;
            StringBuilder so = new StringBuilder(), se = new StringBuilder();
            p.OutputDataReceived += (s, a) => { if (a.Data != null) { lock (so) so.AppendLine(a.Data); } };
            p.ErrorDataReceived += (s, a) => { if (a.Data != null) { lock (se) se.AppendLine(a.Data); } };
            p.Start();
            p.BeginOutputReadLine();
            p.BeginErrorReadLine();
            bool exited = p.WaitForExit(timeout * 1000);
            if (!exited)
            {
                try { p.Kill(); } catch { }
                p.WaitForExit(2000);
            }
            p.WaitForExit(500);
            int code = exited ? p.ExitCode : -1;
            string outText, errText;
            lock (so) outText = so.ToString();
            lock (se) errText = se.ToString();
            lock (procsLock) procs.Remove(pid.ToString());
            p.Dispose();
            string body = "{\"type\":\"hostResult\",\"id\":" + id + ",\"exit_code\":" + code + ",\"timed_out\":" + (exited ? "false" : "true") + ",\"stdout\":" + JsonEx.Quote(outText) + ",\"stderr\":" + JsonEx.Quote(errText) + "}";
            Reply(body);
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
