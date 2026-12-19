// Windows: node approval.test.cjs <directory containing WebView2 DLLs>
const fs = require('node:fs'), path = require('node:path');
const {execFileSync} = require('node:child_process');
const deps = path.resolve(process.argv[2] || __dirname);
const temp = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'milk-approval-'));
const source = name => fs.readFileSync(path.join(__dirname, name), 'utf8');
const save = (name, data) => fs.writeFileSync(path.join(temp, name), data, {flag:'wx'});
try {
  const refs = ['System.Security','System.Net.Http','System.Windows.Forms','System.Drawing'];
  for (const part of ['Core','WinForms']) {
    const lib = 'Microsoft.Web.WebView2.' + part;
    save(lib+'.dll', fs.readFileSync(path.join(deps, lib+'.dll')));
    refs.push(lib);
  }
  const host = source('MilkCodeDesktop.cs').replace('Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), "MilkCode", "workspace"', 'ConfigDir, "workspace"');
  if (!host.includes('private string DefaultWorkspace { get { return Path.Combine(ConfigDir, "workspace"); } }')) throw Error('Workspace not isolated');
  save('Host.cs', host.replace(/private void Reply\(string json\)\s*\{/, '$& lastReply = json;'));
  const store = source('PhaseOne.cs').replace('MessageBox.Show(this,detail','Mock(this,detail');
  if (!store.includes('Mock(this,detail')) throw Error('Missing dialog mock');
  save('Store.cs', store);
  save('Check.cs', String.raw`using System;
using System.IO;
using System.Windows.Forms;
public partial class MainForm {
    static int count;
    static string lastReply;
    static DialogResult answer;
    static DialogResult Mock(MainForm owner,string detail,string title,MessageBoxButtons buttons,MessageBoxIcon icon,MessageBoxDefaultButton def) {
        if (def != MessageBoxDefaultButton.Button2 || buttons != MessageBoxButtons.YesNo || (!detail.Contains("sample.txt") && !(detail.StartsWith("MCP STDIO") && detail.Contains(Environment.GetEnvironmentVariable("MILK_TEST_MCP")??"<none>")))) throw new Exception("approval prompt");
        count++;
        return answer;
    }
    public static void Main() {
        var form = (MainForm)System.Runtime.Serialization.FormatterServices.GetUninitializedObject(typeof(MainForm));
        GC.SuppressFinalize(form);
        form.ConfigDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "profile");
        if (form.WorkspaceDir != Path.Combine(form.ConfigDir, "workspace")) throw new Exception("not isolated");
        Directory.CreateDirectory(form.WorkspaceDir);
        string original = form.WorkspaceDir;
        string other = Directory.CreateDirectory(Path.Combine(form.ConfigDir,"second")).FullName;
        form.SelectWorkspace(other);
        if(form.ResolvePath("demo") != Path.Combine(other,"demo")) throw new Exception("switch");
        try { form.ResolvePath(Path.Combine(original,"demo")); throw new Exception("old root"); } catch(IOException) {}
        try { form.SelectWorkspace(Path.GetPathRoot(other)); throw new Exception("drive root"); } catch(IOException) {}
        if(form.WorkspaceDir != other) throw new Exception("invalid switch");
        form.SelectWorkspace(form.DefaultWorkspace);
        if(form.WorkspaceDir != original) throw new Exception("restore");
        Console.WriteLine("PASS switch, reject old path, reject drive root, reset");
        var first = new MilkStore(form.ConfigDir);
        var stale = new MilkStore(form.ConfigDir);
        const string initial = "{\"key\":\"fixture-private-43927\"}";
        const string latest = "{\"memory\":\"跨窗口更新\"}";
        if (first.Save(initial) || first.Load() != "" || !first.Save(initial)) throw new Exception("initial save");
        string db = Path.Combine(form.ConfigDir, "milkcode.db");
        if (System.Text.Encoding.ASCII.GetString(File.ReadAllBytes(db)).Contains("fixture-private-43927")) throw new Exception("plaintext");
        if (stale.Load() != initial || !first.Save(latest)) throw new Exception("reload");
        try { stale.Save(initial); throw new Exception("stale save accepted"); }
        catch (IOException ex) { if (!ex.Message.Contains("其他窗口")) throw; }
        if (new MilkStore(form.ConfigDir).Load() != latest) throw new Exception("rollback");
        Console.WriteLine("PASS database initialization, plaintext marker, reload, stale write rollback");
        string file = Path.Combine(form.WorkspaceDir, "sample.txt");
        string raw = "{\"id\":1,\"path\":\"sample.txt\",\"content\":\"ok\"}";
        foreach (var choice in new[]{DialogResult.No,DialogResult.Cancel,DialogResult.Yes}) {
            answer = choice;
            form.HandleFs(raw, "fs.write");
            if (File.Exists(file) != (choice == DialogResult.Yes)) throw new Exception("write");
        }
        if (File.ReadAllText(file) != "ok") throw new Exception("content");
        answer = DialogResult.No;
        form.HandleFs(raw, "fs.delete");
        if (!File.Exists(file)) throw new Exception("delete denied");
        answer = DialogResult.Yes;
        try { form.Approve(new string((char)65,651)); throw new Exception("length"); }
        catch (UnauthorizedAccessException) {}
        form.HandleFs(raw, "fs.delete");
        if (File.Exists(file) || count != 5) throw new Exception("approval count");
        // The uninitialized test form skips both process field initializers.
        var flags = System.Reflection.BindingFlags.NonPublic | System.Reflection.BindingFlags.Instance;
        foreach (string name in new[]{"procs", "procsLock"}) {
            var field = typeof(MainForm).GetField(name, flags);
            field.SetValue(form, Activator.CreateInstance(field.FieldType));
        }
        foreach (var choice in new[]{DialogResult.No, DialogResult.Cancel, DialogResult.Yes}) {
            answer = choice;
            lastReply = null;
            int before = count;
            form.HandleSh("{\"id\":2,\"command\":\"echo ok>sample.txt\",\"timeout_seconds\":5}").GetAwaiter().GetResult();
            bool allowed = choice == DialogResult.Yes;
            if (count != before + 1 || File.Exists(file) != allowed || lastReply == null ||
                !lastReply.Contains(allowed ? "\"exit_code\":0" : "未批准操作")) throw new Exception("shell approval: " + choice);
        }
        if (File.ReadAllText(file).Trim() != "ok") throw new Exception("shell output");
        Console.WriteLine("PASS shell deny/cancel/allow and process output");
        var one = form.HandleSh("{\"id\":3,\"command\":\"echo sample.txt>one.txt\"}");
        var two = form.HandleSh("{\"id\":4,\"command\":\"echo sample.txt>two.txt\"}");
        System.Threading.Tasks.Task.WaitAll(one,two);
        foreach (var name in new[]{"one.txt","two.txt"})
            if (File.ReadAllText(form.ResolvePath(name)).Trim() != "sample.txt") throw new Exception("session output");
        form.HandleSh("{\"id\":5,\"command\":\"echo sample.txt & echo testerr 1>&2\"}").GetAwaiter().GetResult();
        if (form.procs.Count != 0 || !lastReply.Contains("sample.txt") || !lastReply.Contains("testerr")) throw new Exception("output drain");
        var buf = new System.Text.StringBuilder();
        using (var reader = new StreamReader(new MemoryStream(new byte[200000]))) CaptureOutput(reader,buf).GetAwaiter().GetResult();
        if (buf.Length > 131100 || !buf.ToString().EndsWith("[输出已截断]")) throw new Exception("output limit");
        Console.WriteLine("PASS two shell tasks, stdout/stderr, process cleanup and output limit");
        Console.OutputEncoding=System.Text.Encoding.UTF8;
        string node = Environment.GetEnvironmentVariable("MILK_TEST_NODE");
        string packet = "{\"id\":8,\"exe\":"+JsonEx.Quote(node)+",\"argv\":[\"sample.txt.cjs\"],\"request\":"+JsonEx.Quote("{\"jsonrpc\":\"2.0\",\"id\":\"fixture\",\"method\":\"tools/list\",\"params\":{}}")+"}";
        File.WriteAllText(form.ResolvePath("sample.txt.cjs"),"const rl=require('node:readline').createInterface({input:process.stdin});let ready=false;rl.on('line',line=>{const {id,method}=JSON.parse(line);if(method==='notifications/initialized'){ready=true;return}console.log(JSON.stringify({jsonrpc:'2.0',id,result:ready?{tools:[{name:'fixture_pass'}]}:{capabilities:{}}}))});");
        answer=DialogResult.No; form.RunMcp(packet).GetAwaiter().GetResult();
        if(!lastReply.Contains("未批准"))throw new Exception("MCP deny "+lastReply);
        answer=DialogResult.Yes; form.RunMcp(packet).GetAwaiter().GetResult();
        if(!lastReply.Contains("fixture_pass") || form.procs.Count!=0)throw new Exception(lastReply);
        Console.WriteLine("PASS real STDIO initialize, notification, list, denial and cleanup");
        string folder=form.ResolvePath("fixtureDir"), textFile=Path.Combine(folder,"note.txt"), moved=Path.Combine(folder,"new.txt");
        ManageEntry("fs.mkdir",folder,null,""); ManageEntry("fs.create",textFile,null,"");
        ManageEntry("fs.save",textFile,null,"{\"original\":\"\",\"content\":\"中文\"}");
        try { ManageEntry("fs.save",textFile,null,"{\"original\":\"old\"}"); throw new Exception("lost update"); } catch(IOException){}
        ManageEntry("fs.rename",textFile,moved,"");
        if(File.ReadAllText(moved)!="中文") throw new Exception("file edit");
        try { ManageEntry("fs.remove",folder,null,""); throw new Exception("recursive"); } catch(IOException){}
        ManageEntry("fs.remove",moved,null,"");ManageEntry("fs.remove",folder,null,"");
        Console.WriteLine("PASS create, edit, conflict, rename, delete, nonempty directory protection");
        string service=Environment.GetEnvironmentVariable("MILK_TEST_MCP");
        if(!String.IsNullOrEmpty(service)){
            File.WriteAllText(form.ResolvePath("readme.txt"),"MilkCode-MCP-120");
            string payload="{\"id\":9,\"exe\":"+JsonEx.Quote(node)+",\"argv\":["+JsonEx.Quote(service)+","+JsonEx.Quote(form.WorkspaceDir)+"],\"request\":";
            foreach(string method in new[]{"tools/list","tools/call"}) {
                string args=method=="tools/list"?"{}":"{\"name\":\"read_text_file\",\"arguments\":{\"path\":"+JsonEx.Quote(form.ResolvePath("readme.txt"))+"}}";
                string req="{\"jsonrpc\":\"2.0\",\"id\":\"integration\",\"method\":"+JsonEx.Quote(method)+",\"params\":"+args+"}";
                form.RunMcp(payload+JsonEx.Quote(req)+"}").GetAwaiter().GetResult();
                if(!lastReply.Contains(method=="tools/list"?"read_text_file":"MilkCode-MCP-120")||form.procs.Count!=0) throw new Exception(lastReply);
                Console.WriteLine("PASS external STDIO "+method);
            }
        }
        Console.WriteLine("PASS isolated write/delete, default No, 651 denied");
    }
}`);
  const opts = {cwd:temp,stdio:'inherit',timeout:30000,env:{...process.env,MILK_TEST_NODE:process.execPath}};
  const csc = path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  execFileSync(csc,['/nologo','/codepage:65001','/main:MainForm','/out:Check.exe','/r:'+path.join(process.env.SystemRoot,'Microsoft.NET/assembly/GAC_MSIL/System.Speech/v4.0_4.0.0.0__31bf3856ad364e35/System.Speech.dll'),...refs.map(r=>'/r:'+r+'.dll'),'Host.cs','Store.cs','Check.cs'],opts);
  execFileSync(path.join(temp,'Check.exe'),[],opts);
} finally {
  fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
