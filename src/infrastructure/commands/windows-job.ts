// 复用 Windows 内核进程组；命令挂起创建、纳管后才恢复，兼容商店版解释器的包进程初始化。
export const WINDOWS_JOB_SOURCE = String.raw`
using System;
using System.Text;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Runtime.InteropServices;
using System.ComponentModel;
public static partial class LimeCommandJob {
 [StructLayout(LayoutKind.Sequential, CharSet=CharSet.Unicode)] struct SI {
  public int cb; public string reserved, desktop, title; public int x,y,xs,ys,xc,yc,fill,flags; public short show,cb2; public IntPtr reserved2,input,output,error;
 }
 [StructLayout(LayoutKind.Sequential)] struct SX {public SI si; public IntPtr attrs;}
 [StructLayout(LayoutKind.Sequential)] struct PI {public IntPtr process,thread; public uint pid,tid;}
 [StructLayout(LayoutKind.Sequential)] struct Limits {public long processTime,jobTime;public uint flags;public UIntPtr min,max;public uint active;public UIntPtr affinity;public uint priority,scheduling;}
 [StructLayout(LayoutKind.Sequential)] struct IO {public ulong a,b,c,d,e,f;}
 [StructLayout(LayoutKind.Sequential)] struct Extended {public Limits basic;public IO io;public UIntPtr processMemory,jobMemory,peakProcess,peakJob;}
 [StructLayout(LayoutKind.Sequential)] struct Accounting {public long a,b,c,d;public uint faults,total,active,terminated;}
 [StructLayout(LayoutKind.Sequential)] struct Security {public int length; public IntPtr descriptor; public int inherit;}
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateJobObject(IntPtr a,string n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetInformationJobObject(IntPtr j,int c,ref Extended x,int n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool QueryInformationJobObject(IntPtr j,int c,out Accounting x,int n,IntPtr r);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool AssignProcessToJobObject(IntPtr j,IntPtr p);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool IsProcessInJob(IntPtr p,IntPtr j,out bool result);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint ResumeThread(IntPtr t);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateProcess(IntPtr p,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern uint WaitForSingleObject(IntPtr h,uint timeout);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool InitializeProcThreadAttributeList(IntPtr p,int c,int f,ref IntPtr n);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool UpdateProcThreadAttribute(IntPtr p,uint f,IntPtr a,IntPtr v,IntPtr n,IntPtr old,IntPtr size);
 [DllImport("kernel32.dll")] static extern void DeleteProcThreadAttributeList(IntPtr p);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern bool CreateProcess(string app,StringBuilder cmd,IntPtr pa,IntPtr ta,bool inherit,uint flags,IntPtr env,string cwd,ref SX si,out PI pi);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool TerminateJobObject(IntPtr j,uint code);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetExitCodeProcess(IntPtr p,out uint code);
 [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
 [DllImport("kernel32.dll")] static extern uint GetCurrentProcessId();
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr process,out long creation,out long exit,out long kernel,out long user);
 [DllImport("kernel32.dll")] static extern IntPtr GetStdHandle(int n);
 [DllImport("kernel32.dll")] static extern uint GetFileType(IntPtr h);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool PeekNamedPipe(IntPtr h,IntPtr buf,uint size,IntPtr read,out uint avail,IntPtr left);
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool SetHandleInformation(IntPtr h,uint mask,uint flags);
 [DllImport("kernel32.dll",CharSet=CharSet.Unicode,SetLastError=true)] static extern IntPtr CreateFile(string n,uint a,uint share,ref Security s,uint disposition,uint flags,IntPtr t);
 [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr h);
 static bool StopPending(){IntPtr input=GetStdHandle(-10);if(input==IntPtr.Zero||input==new IntPtr(-1)||GetFileType(input)!=3)return false;uint avail;if(PeekNamedPipe(input,IntPtr.Zero,0,IntPtr.Zero,out avail,IntPtr.Zero))return avail>0;int err=Marshal.GetLastWin32Error();return err==109||err==233;}
 static void Check(bool value,string step="native"){if(!value){int code=Marshal.GetLastWin32Error();throw new Win32Exception(code,step+": "+new Win32Exception(code).Message+" ("+code+")");}}
 public static int Run(string exe,string commandLine,string cwd,string status,int timeoutMs){
  IntPtr job=IntPtr.Zero,attrs=IntPtr.Zero,handles=IntPtr.Zero,nul=IntPtr.Zero;PI pi=new PI();bool started=false;long startedAt=0;string step="CreateJobObject";
  try {
   if(StopPending()){step="CancelledBeforeStart";throw new Exception("cancelled_before_start");}
   job=CreateJobObject(IntPtr.Zero,null);if(job==IntPtr.Zero)throw new Win32Exception();
   step="SetInformationJobObject";Extended limit=new Extended();limit.basic.flags=0x2000;Check(SetInformationJobObject(job,9,ref limit,Marshal.SizeOf(typeof(Extended))),step);
   step="InitializeProcThreadAttributeList";IntPtr size=IntPtr.Zero;InitializeProcThreadAttributeList(IntPtr.Zero,1,0,ref size);attrs=Marshal.AllocHGlobal(size);Check(InitializeProcThreadAttributeList(attrs,1,0,ref size),step);
   step="CreateFile";
   Security security=new Security();security.length=Marshal.SizeOf(typeof(Security));security.inherit=1;nul=CreateFile("NUL",0x80000000,3,ref security,3,0,IntPtr.Zero);if(nul==new IntPtr(-1))throw new Win32Exception();
   step="SetHandleInformation";IntPtr stdout=GetStdHandle(-11),stderr=GetStdHandle(-12);Check(SetHandleInformation(stdout,1,1),step);Check(SetHandleInformation(stderr,1,1),step);
   handles=Marshal.AllocHGlobal(IntPtr.Size*3);Marshal.WriteIntPtr(handles,0,nul);Marshal.WriteIntPtr(handles,IntPtr.Size,stdout);Marshal.WriteIntPtr(handles,IntPtr.Size*2,stderr);
   step="UpdateProcThreadAttribute";Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero),step);
   SX sx=new SX();sx.si.cb=Marshal.SizeOf(typeof(SX));sx.si.flags=0x100;sx.si.input=nul;sx.si.output=stdout;sx.si.error=stderr;sx.attrs=attrs;
   // JOB_LIST 在商店版 PowerShell 的包初始化阶段会被拒绝。挂起创建期间不执行命令，
   // Assign 和成员核对均成功后才恢复主线程；失败时直接清理尚未执行的进程，不普通重跑。
   if(StopPending()){step="CancelledBeforeStart";throw new Exception("cancelled_before_start");}
   step="CreateProcessW";Check(CreateProcess(exe,new StringBuilder(commandLine),IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,cwd,ref sx,out pi),step);startedAt=DateTimeOffset.UtcNow.ToUnixTimeMilliseconds();
   File.WriteAllText(status,"{\"phase\":\"created\",\"started\":false,\"startedAt\":"+startedAt+",\"pid\":"+pi.pid+"}",new UTF8Encoding(false));
   step="AssignProcessToJobObject";Check(AssignProcessToJobObject(job,pi.process),step);
   step="IsProcessInJob";bool inJob;Check(IsProcessInJob(pi.process,job,out inJob),step);if(!inJob)throw new Exception("job_membership_unconfirmed");
   if(StopPending()){step="CancelledBeforeStart";throw new Exception("cancelled_before_start");}
   long ctrlCreate=0,childCreate=0,t1,t2,t3;
   if(!GetProcessTimes(GetCurrentProcess(),out ctrlCreate,out t1,out t2,out t3)||ctrlCreate<=0)ctrlCreate=0;
   if(!GetProcessTimes(pi.process,out childCreate,out t1,out t2,out t3)||childCreate<=0)childCreate=0;
   step="ResumeThread";Check(ResumeThread(pi.thread)!=uint.MaxValue,step);started=true;
   var inv=System.Globalization.CultureInfo.InvariantCulture;
   File.WriteAllText(status,"{\"phase\":\"running\",\"startedAt\":"+startedAt.ToString(inv)+",\"pid\":"+pi.pid.ToString(inv)+",\"controllerPid\":"+GetCurrentProcessId().ToString(inv)+(ctrlCreate>0?",\"controllerCreationTime\":\""+ctrlCreate.ToString(inv)+"\"":"")+(childCreate>0?",\"childCreationTime\":\""+childCreate.ToString(inv)+"\"":"")+"}",new UTF8Encoding(false));
   // 控制管道不传给命令。父进程退出导致 EOF 时同样收掉整个进程组。
   Task<string> stop=Task.Factory.StartNew(()=>Console.ReadLine(),TaskCreationOptions.LongRunning);bool stopping=false;long stopAt=0;var lifetime=System.Diagnostics.Stopwatch.StartNew();string stopReason="";
   for(;;){
    step="QueryInformationJobObject";Accounting a;Check(QueryInformationJobObject(job,1,out a,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero),step);
    if(a.active==0)break;
    bool stopNow=stop!=null&&stop.IsCompleted;
    if(timeoutMs>0&&lifetime.ElapsedMilliseconds>=timeoutMs){stopNow=true;stopReason="timeout";}
    if(stopNow&&!stopping){step="TerminateJobObject";Check(TerminateJobObject(job,137),step);stopping=true;stopAt=Environment.TickCount;}
    if(stopping&&unchecked(Environment.TickCount-stopAt)>10000)throw new Exception("job_cleanup_unconfirmed");
    Thread.Sleep(20);
   }
   step="GetExitCodeProcess";uint code;Check(GetExitCodeProcess(pi.process,out code),step);
   File.WriteAllText(status,"{\"phase\":\"finished\",\"reason\":\""+stopReason+"\",\"verified\":true,\"startedAt\":"+startedAt+",\"pid\":"+pi.pid+",\"exitCode\":"+unchecked((int)code)+"}",new UTF8Encoding(false));return unchecked((int)code);
  } catch(Exception error){
   if(job!=IntPtr.Zero)TerminateJobObject(job,137);
   // 创建成功但纳管/恢复失败也必须核对退出，不能只凭 started=false 释放执行权。
   bool verified=pi.process==IntPtr.Zero;
   if(!started&&pi.process!=IntPtr.Zero){TerminateProcess(pi.process,125);verified=WaitForSingleObject(pi.process,10000)==0;}
   Console.Error.WriteLine("LimeA process controller: "+error.Message);
   Win32Exception native=error as Win32Exception;
   File.WriteAllText(status,"{\"phase\":\"failed\",\"started\":"+(started?"true":"false")+",\"verified\":"+(verified?"true":"false")+",\"pid\":"+pi.pid+",\"errorStep\":\""+step+"\",\"errorCode\":"+(native==null?"null":native.NativeErrorCode.ToString(System.Globalization.CultureInfo.InvariantCulture))+"}",new UTF8Encoding(false));return 125;
  } finally {if(pi.thread!=IntPtr.Zero)CloseHandle(pi.thread);if(pi.process!=IntPtr.Zero)CloseHandle(pi.process);if(nul!=IntPtr.Zero&&nul!=new IntPtr(-1))CloseHandle(nul);if(attrs!=IntPtr.Zero){DeleteProcThreadAttributeList(attrs);Marshal.FreeHGlobal(attrs);}if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);if(job!=IntPtr.Zero)CloseHandle(job);}
 }
}`;

function quote(value: string): string {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}
export function windowsCommandLine(file: string, args: readonly string[], cmd = false): string {
  return cmd
    ? `${quote(file)} /d /s /c "${args.at(-1) ?? ''}"`
    : [file, ...args].map(quote).join(' ');
}
export function windowsJobScript(
  file: string,
  args: readonly string[],
  cwd: string,
  statusPath: string,
  cmd = false,
  timeoutMs = 0,
): string {
  const b64 = (value: string) => Buffer.from(value, 'utf8').toString('base64');
  const decode = (value: string) =>
    `[Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${b64(value)}'))`;
  return `$ErrorActionPreference='Stop'; $ProgressPreference='SilentlyContinue'; [Console]::OutputEncoding=New-Object Text.UTF8Encoding($false); Add-Type -TypeDefinition (${decode(WINDOWS_JOB_SOURCE)}); $r=[LimeCommandJob]::Run((${decode(file)}),(${decode(windowsCommandLine(file, args, cmd))}),(${decode(cwd)}),(${decode(statusPath)}),${timeoutMs});exit $r`;
}
