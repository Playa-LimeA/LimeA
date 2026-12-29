using System;
using System.IO;
using System.Windows.Forms;
using System.Drawing;

class TestForm:Form {
    protected override bool ShowWithoutActivation {get{return true;}}
    protected override CreateParams CreateParams {get{var p=base.CreateParams;p.ExStyle|=0x08000020;return p;}}
    class RowList:ListBox {
        protected override void WndProc(ref Message m) {
            base.WndProc(ref m);
            if (m.Msg==0x20a) File.WriteAllText("wheel.txt", TopIndex.ToString());
        }
    }
    [STAThread]
    static void Main(){
        var f=new TestForm{Text="Lime fixture",ShowInTaskbar=true,Opacity=.01,StartPosition=FormStartPosition.Manual,Location=new Point(85,90),Size=new Size(390,225)};
        var label=new Label{Text="Waiting",Location=new Point(20,85),AutoSize=true};
        var button=new Button{Text="Run test",AccessibleName="Run test",Location=new Point(20,43)};
        var input=new TextBox{AccessibleName="Notes",TabStop=false,ImeMode=ImeMode.Disable,Text="memo",Location=new Point(20,10),Width=195};
        button.Click+=(s,e)=>{label.Text="Confirmed";File.WriteAllText("clicked.txt",input.Text);};
        f.Controls.AddRange(new Control[]{button,label,input}); f.ActiveControl=button;
        var rows=new RowList{AccessibleName="Rows",TabStop=false,Location=new Point(225,10),Size=new Size(120,130)};
        for(int i=1;i<=25;i++) rows.Items.Add("Row "+i);
        f.Controls.Add(rows);
        var end=DateTime.Now.AddSeconds(50);
        var timer=new Timer{Interval=200};
        timer.Tick+=(s,e)=>{if(File.Exists("move.txt"))f.Left=100; if(File.Exists("close.txt")||DateTime.Now>end)f.Close();};
        timer.Start();
        f.Shown+=(s,e)=>File.WriteAllText("ready.txt",f.Handle.ToString());
        Application.Run(f);
    }
}