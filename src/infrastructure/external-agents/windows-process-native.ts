import { WINDOWS_JOB_SOURCE } from '../commands/windows-job.ts';

export const WINDOWS_AGENT_LAUNCHER_SOURCE =
  WINDOWS_JOB_SOURCE +
  String.raw`
public static partial class LimeCommandJob {
 [DllImport("kernel32.dll",SetLastError=true)] static extern bool GetProcessTimes(IntPtr process,out long creation,out long exit,out long kernel,out long user);

 static string AgentIdentity(string launchId,int controllerPid,long controllerCreationTime,uint targetPid,long targetCreationTime) {
  return "{\"launchId\":\""+launchId+"\",\"controllerPid\":"+controllerPid+",\"controllerCreationTime\":\""+controllerCreationTime+"\",\"targetPid\":"+targetPid+",\"targetCreationTime\":\""+targetCreationTime+"\"}";
 }

 static uint AgentActiveCount(IntPtr job) {
  Accounting accounting;
  Check(QueryInformationJobObject(job,1,out accounting,Marshal.SizeOf(typeof(Accounting)),IntPtr.Zero),"QueryInformationJobObject");
  return accounting.active;
 }

 static void AgentTerminateAndWait(IntPtr job) {
  if(AgentActiveCount(job)==0)return;
  Check(TerminateJobObject(job,137),"TerminateJobObject");
  var timer=System.Diagnostics.Stopwatch.StartNew();
  while(AgentActiveCount(job)>0) {
   if(timer.ElapsedMilliseconds>=10000)throw new TimeoutException("job_cleanup_unconfirmed");
   Thread.Sleep(20);
  }
 }

 static void WriteAgentReceipt(string receipt,string launchId,string identity,bool released,string reason,string code,string diagnostic) {
  string temp=receipt+".tmp";
  string data="{\"launchId\":\""+launchId+"\",\"treeExited\":true,\"identity\":"+identity+",\"released\":"+(released?"true":"false")+",\"reason\":\""+reason+"\",\"exitCode\":"+code+",\"diagnostic\":"+diagnostic+"}";
  using(var file=new FileStream(temp,FileMode.CreateNew,FileAccess.Write,FileShare.None)) {
   byte[] bytes=new UTF8Encoding(false).GetBytes(data);
   file.Write(bytes,0,bytes.Length);
   file.Flush(true);
  }
  File.Replace(temp,receipt,null);
 }

 public static int RunAgent(string executable,string commandLine,string cwd,string pipeName,string receipt,string launchId) {
  IntPtr job=IntPtr.Zero,attrs=IntPtr.Zero,handles=IntPtr.Zero,jobList=IntPtr.Zero;
  bool attrsInitialized=false,released=false;
  PI process=new PI();
  string identity="null",step="ConnectControlPipe";
  try {
   using(var control=new System.IO.Pipes.NamedPipeClientStream(".",pipeName,System.IO.Pipes.PipeDirection.InOut)) {
    control.Connect(10000);
    step="CreateJobObject";
    job=CreateJobObject(IntPtr.Zero,null);
    if(job==IntPtr.Zero)throw new Win32Exception();
    step="SetInformationJobObject";
    Extended limit=new Extended();
    limit.basic.flags=0x2000;
    Check(SetInformationJobObject(job,9,ref limit,Marshal.SizeOf(typeof(Extended))),step);

    step="InitializeProcThreadAttributeList";
    IntPtr size=IntPtr.Zero;
    InitializeProcThreadAttributeList(IntPtr.Zero,2,0,ref size);
    attrs=Marshal.AllocHGlobal(size);
    Check(InitializeProcThreadAttributeList(attrs,2,0,ref size),step);
    attrsInitialized=true;
    step="SetHandleInformation";
    IntPtr input=GetStdHandle(-10),output=GetStdHandle(-11),error=GetStdHandle(-12);
    Check(SetHandleInformation(input,1,1),step);
    Check(SetHandleInformation(output,1,1),step);
    Check(SetHandleInformation(error,1,1),step);
    handles=Marshal.AllocHGlobal(IntPtr.Size*3);
    Marshal.WriteIntPtr(handles,0,input);
    Marshal.WriteIntPtr(handles,IntPtr.Size,output);
    Marshal.WriteIntPtr(handles,IntPtr.Size*2,error);
    step="SetHandleList";
    Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x20002),handles,new IntPtr(IntPtr.Size*3),IntPtr.Zero,IntPtr.Zero),step);
    jobList=Marshal.AllocHGlobal(IntPtr.Size);
    Marshal.WriteIntPtr(jobList,job);
    step="SetJobList";
    Check(UpdateProcThreadAttribute(attrs,0,new IntPtr(0x2000D),jobList,new IntPtr(IntPtr.Size),IntPtr.Zero,IntPtr.Zero),step);

    SX startup=new SX();
    startup.si.cb=Marshal.SizeOf(typeof(SX));
    startup.si.flags=0x100;
    startup.si.input=input;
    startup.si.output=output;
    startup.si.error=error;
    startup.attrs=attrs;
    // Creation is atomic with job assignment. If the launcher dies before the identity is sent,
    // closing its job handle still reclaims the suspended process.
    step="CreateProcessW";
    Check(CreateProcess(executable,new StringBuilder(commandLine),IntPtr.Zero,IntPtr.Zero,true,0x08080004,IntPtr.Zero,cwd,ref startup,out process),step);
    step="IsProcessInJob";
    bool member;
    Check(IsProcessInJob(process.process,job,out member),step);
    if(!member)throw new Exception("job_membership_unconfirmed");
    step="GetProcessTimes";
    long creation,exit,kernel,user;
    Check(GetProcessTimes(process.process,out creation,out exit,out kernel,out user),step);
    using(var self=System.Diagnostics.Process.GetCurrentProcess()) {
     long controllerCreation;
     Check(GetProcessTimes(self.Handle,out controllerCreation,out exit,out kernel,out user),step);
     identity=AgentIdentity(launchId,self.Id,controllerCreation,process.pid,creation);
    }
    step="PublishIdentity";
    byte[] ready=new UTF8Encoding(false).GetBytes(identity+"\n");
    control.Write(ready,0,ready.Length);
    control.Flush();
    step="WaitForRelease";
    Task<int> release=Task.Factory.StartNew(()=>control.ReadByte(),TaskCreationOptions.LongRunning);
    string reason="stopped";
    if(release.Wait(25000)&&release.Result=='R') {
     step="ResumeThread";
     Check(ResumeThread(process.thread)!=uint.MaxValue,step);
     released=true;
     control.WriteByte((byte)'A');
     control.Flush();
     step="WaitForExit";
     Task<int> stop=Task.Factory.StartNew(()=>control.ReadByte(),TaskCreationOptions.LongRunning);
     reason="natural";
     while(AgentActiveCount(job)>0) {
      if(stop.IsCompleted) {
       reason="stopped";
       AgentTerminateAndWait(job);
       break;
      }
      if(WaitForSingleObject(process.process,0)==0) {
       AgentTerminateAndWait(job);
       break;
      }
      Thread.Sleep(20);
     }
    } else {
     AgentTerminateAndWait(job);
    }
    step="GetExitCodeProcess";
    uint code;
    Check(GetExitCodeProcess(process.process,out code),step);
    step="WriteExitReceipt";
    WriteAgentReceipt(receipt,launchId,identity,released,reason,unchecked((int)code).ToString(System.Globalization.CultureInfo.InvariantCulture),"null");
    return unchecked((int)code);
   }
  } catch(Exception error) {
   var native=error as Win32Exception;
   string diagnostic="{\"step\":\""+step+"\",\"code\":"+(native==null?"null":native.NativeErrorCode.ToString(System.Globalization.CultureInfo.InvariantCulture))+"}";
   try {
    if(process.process!=IntPtr.Zero) {
     // An unconfirmed membership can never be treated as a verified job exit.
     bool member;
     Check(IsProcessInJob(process.process,job,out member),"IsProcessInJob");
     if(!member) {
      TerminateProcess(process.process,125);
      if(WaitForSingleObject(process.process,10000)!=0)throw new Exception("root_cleanup_unconfirmed");
     }
     AgentTerminateAndWait(job);
    }
    WriteAgentReceipt(receipt,launchId,identity,released,"failed","null",diagnostic);
   } catch(Exception) {
    // The host keeps an unknown result when it cannot read a verified receipt.
   }
   return 125;
  } finally {
   if(process.thread!=IntPtr.Zero)CloseHandle(process.thread);
   if(process.process!=IntPtr.Zero)CloseHandle(process.process);
   if(attrs!=IntPtr.Zero) {
    if(attrsInitialized)DeleteProcThreadAttributeList(attrs);
    Marshal.FreeHGlobal(attrs);
   }
   if(handles!=IntPtr.Zero)Marshal.FreeHGlobal(handles);
   if(jobList!=IntPtr.Zero)Marshal.FreeHGlobal(jobList);
   if(job!=IntPtr.Zero)CloseHandle(job);
  }
 }
 public static int Main(string[] args) {
  if(args.Length!=6)return 125;
  return RunAgent(args[0],args[1],args[2],args[3],args[4],args[5]);
 }
}`;
