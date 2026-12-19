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
  if (!host.includes('private string WorkspaceDir { get { return Path.Combine(ConfigDir, "workspace"); } }')) throw Error('Workspace not isolated');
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
        if (def != MessageBoxDefaultButton.Button2 || buttons != MessageBoxButtons.YesNo || !detail.Contains("sample.txt")) throw new Exception("approval prompt");
        count++;
        return answer;
    }
    public static void Main() {
        var form = (MainForm)System.Runtime.Serialization.FormatterServices.GetUninitializedObject(typeof(MainForm));
        GC.SuppressFinalize(form);
        form.ConfigDir = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "profile");
        if (form.WorkspaceDir != Path.Combine(form.ConfigDir, "workspace")) throw new Exception("not isolated");
        Directory.CreateDirectory(form.WorkspaceDir);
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
            form.HandleSh("{\"id\":2,\"command\":\"echo ok>sample.txt\",\"timeout_seconds\":5}");
            bool allowed = choice == DialogResult.Yes;
            if (count != before + 1 || File.Exists(file) != allowed || lastReply == null ||
                !lastReply.Contains(allowed ? "\"exit_code\":0" : "未批准操作")) throw new Exception("shell approval: " + choice);
        }
        if (File.ReadAllText(file).Trim() != "ok") throw new Exception("shell output");
        Console.WriteLine("PASS shell deny/cancel/allow and process output");
        Console.WriteLine("PASS isolated write/delete, default No, 651 denied");
    }
}`);
  const opts = {cwd:temp,stdio:'inherit',timeout:30000};
  const csc = path.join(process.env.SystemRoot,'Microsoft.NET','Framework64','v4.0.30319','csc.exe');
  execFileSync(csc,['/nologo','/codepage:65001','/main:MainForm','/out:Check.exe',...refs.map(r=>'/r:'+r+'.dll'),'Host.cs','Store.cs','Check.cs'],opts);
  execFileSync(path.join(temp,'Check.exe'),[],opts);
} finally {
  fs.rmSync(temp,{recursive:true,force:true,maxRetries:3});
}
