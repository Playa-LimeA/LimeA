using System;
using System.IO;
using System.Drawing;
using System.Windows.Forms;

class CanvasForm : Form {
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr handle);
    [System.Runtime.InteropServices.DllImport("user32.dll")] static extern bool SetProcessDpiAwarenessContext(IntPtr ctx);
    static bool Inactive { get { return Environment.GetCommandLineArgs().Length>1; } }
    protected override bool ShowWithoutActivation {get {return Inactive;}}
    private int frame;
    protected override void OnPaint(PaintEventArgs e) {
        e.Graphics.Clear(Color.FromArgb(15,33,63));
        e.Graphics.FillRectangle(Brushes.Gold,150,90,130,65);
        e.Graphics.FillEllipse(Brushes.White,20+frame%60,20,12,12);
        e.Graphics.DrawString("LimeA fixture", Font, Brushes.Black,160,110);
    }
    protected override void OnMouseMove(MouseEventArgs e) {
        if (Math.Abs(e.X-180)<4 && Math.Abs(e.Y-105)<4) File.WriteAllText("move.txt","hit");
        if (ClientRectangle.Contains(e.Location)) File.WriteAllText("hover.txt", e.X+","+e.Y);
    }
    protected override void OnMouseDown(MouseEventArgs e) {
        if (new Rectangle(150,90,130,65).Contains(e.Location)) File.WriteAllText("click.txt", "hit");
    }
    protected override void OnKeyDown(KeyEventArgs e) {
        if(e.KeyCode==Keys.W)File.WriteAllText("key.txt","hit");
    }
    protected override void OnKeyPress(KeyPressEventArgs e) {
        if(e.KeyChar=='测'||e.KeyChar=='试')File.AppendAllText("unicode.txt",e.KeyChar.ToString());
    }
    [STAThread]
    static void Main(){
        SetProcessDpiAwarenessContext(new IntPtr(-4));
        var f=new CanvasForm{Text="Lime canvas fixture",StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.None,ClientSize=new Size(440,265),TopMost=true,DoubleBuffered=true};
        var timer=new Timer{Interval=120};
        var end=DateTime.Now.AddSeconds(45);
        Form occluder=null;
        timer.Tick+=(s,e)=>{
            f.frame++;f.Invalidate();
            if(File.Exists("focus.txt")){ File.Delete("focus.txt"); f.Activate();SetForegroundWindow(f.Handle); }
            if(File.Exists("cover.txt")&&occluder==null) {
                occluder=new Form{Text="Cover",FormBorderStyle=FormBorderStyle.None,TopMost=true,StartPosition=FormStartPosition.Manual,Location=f.PointToScreen(new Point(120,60)),Size=new Size(180,130)};
                occluder.Show();
            }
            if(File.Exists("close.txt")||DateTime.Now>end){if(occluder!=null)occluder.Close();f.Close();}
        };
        timer.Start();
        f.Shown+=(s,e)=>{
          if(Array.IndexOf(Environment.GetCommandLineArgs(),"desktop")>=0){
            var second=new CanvasForm{Text="Lime desktop peer",FormBorderStyle=FormBorderStyle.None,ClientSize=new Size(250,150),TopMost=true,StartPosition=FormStartPosition.Manual,Location=new Point(f.Left-130,f.Top+125)};
            second.Show();
            File.WriteAllText("peer.txt",second.Handle.ToString());
          }
          if(!Inactive){ f.Activate(); SetForegroundWindow(f.Handle); } File.WriteAllText("ready.txt",f.Handle.ToString());};
        Application.Run(f);
    }
}
