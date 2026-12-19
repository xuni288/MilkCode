using System;
using System.IO;
using System.Text;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Windows.Forms;

[ComVisible(true), ClassInterface(ClassInterfaceType.AutoDual)]
public sealed class MilkStore {
    const string Lib="winsqlite3.dll";
    [DllImport(Lib, CharSet=CharSet.Unicode,ExactSpelling=true)] static extern int sqlite3_open16(string file,out IntPtr db);
    [DllImport(Lib)] static extern int sqlite3_close(IntPtr db);
    [DllImport(Lib,CharSet=CharSet.Unicode,ExactSpelling=true)] static extern int sqlite3_prepare16_v2(IntPtr db,string sql,int len,out IntPtr stmt,IntPtr tail);
    [DllImport(Lib)] static extern int sqlite3_bind_blob(IntPtr stmt,int index,byte[] bytes,int size,IntPtr copy);
    [DllImport(Lib)] static extern int sqlite3_step(IntPtr stmt);
    [DllImport(Lib)] static extern int sqlite3_finalize(IntPtr stmt);
    [DllImport(Lib)] static extern int sqlite3_column_bytes(IntPtr stmt,int col);
    [DllImport(Lib)] static extern IntPtr sqlite3_column_blob(IntPtr stmt,int col);
    [DllImport(Lib)] static extern int sqlite3_changes(IntPtr db);
    readonly string file;
    byte[] previous;
    bool loaded;
    public MilkStore(string dir){ file=Path.Combine(dir,"milkcode.db"); }
    static void Check(int rc){if(rc!=0)throw new IOException("SQLite: "+rc);}
    static byte[] Query(IntPtr db,string sql,params byte[][] args){
        IntPtr st;Check(sqlite3_prepare16_v2(db,sql,-1,out st,IntPtr.Zero));
        try {
            for(int i=0;i<args.Length;i++) Check(sqlite3_bind_blob(st,i+1,args[i],args[i].Length,new IntPtr(-1)));
            int rc=sqlite3_step(st);if(rc==101)return null; if(rc!=100)Check(rc);
            var ptr=sqlite3_column_blob(st,0);var b=new byte[sqlite3_column_bytes(st,0)];
            Marshal.Copy(ptr,b,0,b.Length);return b;
        } finally {sqlite3_finalize(st);}
    }
    static string Decode(byte[] b){return Encoding.UTF8.GetString(ProtectedData.Unprotect(b,null,DataProtectionScope.CurrentUser));}
    public string Load(){
        IntPtr db;int rc=sqlite3_open16(file,out db);
        try{ Check(rc);Query(db,"CREATE TABLE IF NOT EXISTS snapshots(id INTEGER PRIMARY KEY, payload BLOB NOT NULL)");
            previous=Query(db,"SELECT payload FROM snapshots WHERE id=1");
            string text=previous==null?"":Decode(previous);loaded=true;return text;
        }finally{sqlite3_close(db);}
    }
    public bool Save(string json){
        if(!loaded||String.IsNullOrEmpty(json))return false;
        byte[] b=ProtectedData.Protect(Encoding.UTF8.GetBytes(json),null,DataProtectionScope.CurrentUser);
        IntPtr db;int rc=sqlite3_open16(file,out db);
        try{ Check(rc);Query(db,"BEGIN IMMEDIATE");
            if(previous==null)Query(db,"INSERT INTO snapshots VALUES(1,?)",b);
            else Query(db,"UPDATE snapshots SET payload=? WHERE id=1 AND payload=?",b,previous);
            if(sqlite3_changes(db)!=1)throw new IOException("配置已被其他窗口修改，请重新打开");
            if(Decode(Query(db,"SELECT payload FROM snapshots WHERE id=1"))!=json)throw new IOException("回读失败");
            Query(db,"COMMIT");previous=b;return true;
        }finally{sqlite3_close(db);}
    }
}

public partial class MainForm {
    internal static string InRoot(string root,string p){
        root=Path.GetFullPath(root).TrimEnd((char)92);
        p=String.IsNullOrWhiteSpace(p)?".":p.Trim().Replace((char)47,(char)92);
        if(p.IndexOf((char)58,Math.Min(2,p.Length))>=0)throw new IOException("无效路径");
        string full=Path.GetFullPath(Path.Combine(root,p));
        if(!full.Equals(root,StringComparison.OrdinalIgnoreCase)&&!full.StartsWith(root+(char)92,StringComparison.OrdinalIgnoreCase))throw new IOException("超出工作区");
        if((File.GetAttributes(root)&FileAttributes.ReparsePoint)!=0)throw new IOException("工作区不能是链接");
        string at=root;
        foreach(string seg in full.Substring(root.Length).Split((char)92)){
            if(seg.IndexOfAny(new char[]{(char)58,(char)42,(char)63})>=0||seg.TrimEnd((char)32,(char)46)!=seg)throw new IOException("路径无效");
            at=Path.Combine(at,seg);
            try{if((File.GetAttributes(at)&FileAttributes.ReparsePoint)!=0)throw new IOException("禁止链接目录");}catch(FileNotFoundException){}catch(DirectoryNotFoundException){}
        }
        return full;
    }
    void Approve(string detail){
        bool allowed = detail.Length<=650 && MessageBox.Show(this,detail,"允许本次操作？",MessageBoxButtons.YesNo,MessageBoxIcon.Warning,MessageBoxDefaultButton.Button2)==DialogResult.Yes;
        string operation = detail.StartsWith("fs.") ? detail.Split((char)10)[0] : "本地命令";
        Reply("{\"type\":\"approvalDecision\",\"operation\":"+JsonEx.Quote(operation)+",\"allowed\":"+(allowed?"true":"false")+"}");
        if(!allowed) throw new UnauthorizedAccessException("未批准操作或内容过长");
    }
}