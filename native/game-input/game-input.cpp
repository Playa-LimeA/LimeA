// A single-window, short-lived input broker for the signed Windows build of Star Rail.
// No capture, general keyboard, file, process, or command channel is exposed to the caller.
#define UNICODE
#define _UNICODE
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <shellapi.h>
#include <wintrust.h>
#include <softpub.h>
#include <wincrypt.h>
#include <bcrypt.h>
#include <string>
#include <vector>
#include <sstream>
#include <cstdint>
#include <algorithm>

using namespace std;
using U64 = unsigned long long;
struct Handle {
    HANDLE h;
    explicit Handle(HANDLE v = nullptr) : h(v) {}
    ~Handle() { if (good()) CloseHandle(h); }
    bool good() const { return h && h != INVALID_HANDLE_VALUE; }
    Handle(const Handle&) = delete;
    Handle& operator=(const Handle&) = delete;
};
static bool alive(HANDLE p) { return WaitForSingleObject(p, 0) == WAIT_TIMEOUT; }
static wstring image(HANDLE p) {
    wchar_t buf[32768]; DWORD len = 32768;
    return QueryFullProcessImageNameW(p, 0, buf, &len) ? wstring(buf, len) : L"";
}
static bool number(const wchar_t* arg, U64& n) {
    if (!*arg || wcsspn(arg, L"0123456789") != wcslen(arg)) return false;
    errno = 0; n = wcstoull(arg, nullptr, 10); return !errno && n;
}
static HANDLE lockFile(const wstring& path) {
    return CreateFileW(path.c_str(), GENERIC_READ, FILE_SHARE_READ, nullptr, OPEN_EXISTING,
                       FILE_FLAG_OPEN_REPARSE_POINT, nullptr);
}
static bool official(const wstring& path, HANDLE file) {
    const wchar_t* base = wcsrchr(path.c_str(), L'\\');
    BY_HANDLE_FILE_INFORMATION info{};
    if (!base || _wcsicmp(base + 1, L"StarRail.exe") || !GetFileInformationByHandle(file,&info) ||
        (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)) return false;
    WINTRUST_FILE_INFO subject{sizeof(subject), path.c_str(), file};
    WINTRUST_DATA data{};
    data.cbStruct = sizeof(data);
    data.dwUIChoice = WTD_UI_NONE;
    data.fdwRevocationChecks = WTD_REVOKE_WHOLECHAIN;
    data.dwUnionChoice = WTD_CHOICE_FILE;
    data.pFile = &subject;
    data.dwStateAction = WTD_STATEACTION_VERIFY;
    data.dwProvFlags = WTD_REVOCATION_CHECK_CHAIN_EXCLUDE_ROOT | WTD_CACHE_ONLY_URL_RETRIEVAL;
    GUID action = WINTRUST_ACTION_GENERIC_VERIFY_V2;
    bool good = false;
    if (WinVerifyTrust(nullptr, &action, &data) == ERROR_SUCCESS) {
        auto chain = WTHelperProvDataFromStateData(data.hWVTStateData);
        auto signer = chain ? WTHelperGetProvSignerFromChain(chain, 0, FALSE, 0) : nullptr;
        auto cert = signer ? WTHelperGetProvCertFromChain(signer, 0) : nullptr;
        // miHoYo Co.,Ltd. Exact signer certificate, NOT a publisher-name comparison.
        const BYTE expected[] = {0xFE,0x38,0xD9,0xE7,0xDD,0x58,0x79,0x7F,0xFD,0x13,0xF9,0xC9,0x9F,0x7A,0x59,0x36,
            0x3B,0x2E,0x87,0x78,0xF3,0x87,0x97,0x49,0x7B,0x1C,0x4E,0x29,0x80,0x4E,0x97,0x75};
        BYTE digest[32]; DWORD length = sizeof(digest);
        if (cert && cert->pCert && CryptHashCertificate2(BCRYPT_SHA256_ALGORITHM,0,nullptr,
            cert->pCert->pbCertEncoded,cert->pCert->cbCertEncoded,digest,&length))
            good = length == sizeof(expected) && !memcmp(expected,digest,length);
    }
    data.dwStateAction = WTD_STATEACTION_CLOSE;
    WinVerifyTrust(nullptr, &action, &data);
    return good;
}
struct Game {
    HWND window = nullptr;
    DWORD pid = 0;
    Handle process, file;
    RECT original{};
    UINT dpi = 0;
    bool owns(HWND w) const {
        DWORD id = 0;
        return w && GetWindowThreadProcessId(w, &id) && id == pid &&
               GetAncestor(w, GA_ROOT) == window && IsWindowVisible(w) && IsWindowEnabled(w);
    }
    bool valid() const {
        RECT r{}; wchar_t cl[128]{};
        return alive(process.h) && owns(window) && !IsIconic(window) &&
               GetLastActivePopup(window) == window && !GetWindow(window,GW_OWNER) &&
               GetClassNameW(window,cl,128) && !wcscmp(cl,L"UnityWndClass") &&
               GetWindowRect(window,&r) && EqualRect(&original,&r) && GetDpiForWindow(window)==dpi;
    }
    bool bind(const wchar_t* hwnd, const wchar_t* id, const wchar_t* started) {
        U64 hw, p, time;
        if (!number(hwnd,hw)||!number(id,p)||p>MAXDWORD||!number(started,time)) return false;
        window = reinterpret_cast<HWND>(hw); pid = DWORD(p);
        process.h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION | SYNCHRONIZE,FALSE,pid);
        FILETIME birth{},x{},y{},z{};
        if(!process.good() || !GetProcessTimes(process.h,&birth,&x,&y,&z) ||
           ((U64(birth.dwHighDateTime)<<32)|birth.dwLowDateTime)!=time ||
           !GetWindowRect(window,&original) || !(dpi=GetDpiForWindow(window)) || !valid()) return false;
        const auto path = image(process.h);
        file.h = lockFile(path);
        return file.good() && official(path,file.h) && valid();
    }
};
static DWORD tick() {
    LASTINPUTINFO info{sizeof(info)};
    return GetLastInputInfo(&info) ? info.dwTime : 0;
}
static bool held(bool confirmation = false) {
    for (int i=1;i<255;i++) {
        if (confirmation && ((i>=16&&i<=18)||(i>=160&&i<=165)||i==VK_F8)) continue;
        if (GetAsyncKeyState(i)&0x8000) return true;
    }
    return false;
}
struct Step {
    unsigned seq = 0;
    char mode = 0;
    int x = 0, y = 0;
    DWORD observed = 0;
    bool parse(const string& text,unsigned expected,bool continuous=false) {
        istringstream in(text); string tag, extra;
        if (!(in>>tag>>seq>>mode>>x>>y)||tag!="P"||!seq||seq!=expected)return false;
        if(continuous){
            U64 marker=0;
            if(!(in>>marker)||!marker||marker>MAXDWORD)return false;
            observed=DWORD(marker);
        }else if(seq>50)return false;
        if(in>>extra)return false;
        if(mode=='K') return !y && ((x>0&&x<128&&strchr("WASDQEFRTMBJCVGILUPXZ12345",x))||
            x==VK_SPACE||x==VK_ESCAPE||x==VK_TAB||x==VK_HOME||x==VK_END||(x>=VK_LEFT&&x<=VK_DOWN));
        return (mode=='M'||mode=='C')&&x>=-32768&&x<=32767&&y>=-32768&&y<=32767;
    }
    bool matches(bool continuous,DWORD current) const {return current&&(!continuous||current==observed);}
    bool safe(const Game& g) const {
        if(!g.valid()||GetForegroundWindow()!=g.window)return false;
        GUITHREADINFO gui{sizeof(gui)};
        if(!GetGUIThreadInfo(0,&gui)||gui.hwndActive!=g.window||(gui.flags&0x1e)||!g.owns(gui.hwndFocus))return false;
        if(mode=='K')return true;
        POINT at{x,y}; RECT r{};
        return g.owns(WindowFromPoint(at))&&ScreenToClient(g.window,&at)&&GetClientRect(g.window,&r)&&PtInRect(&r,at);
    }
    bool send(const Game& g,DWORD approved) const {
        INPUT list[3]{}; UINT count = 0;
        if(mode=='K'){
            list[0].type=INPUT_KEYBOARD;
            list[0].ki.wScan=WORD(MapVirtualKeyW(x,MAPVK_VK_TO_VSC));
            if(!list[0].ki.wScan)return false;
            list[0].ki.dwFlags=KEYEVENTF_SCANCODE | ((x>=VK_END&&x<=VK_DOWN)?KEYEVENTF_EXTENDEDKEY:0);
            list[1]=list[0]; list[1].ki.dwFlags|=KEYEVENTF_KEYUP; count=2;
        }else{
            const int width=GetSystemMetrics(SM_CXVIRTUALSCREEN),height=GetSystemMetrics(SM_CYVIRTUALSCREEN);
            const int a=x-GetSystemMetrics(SM_XVIRTUALSCREEN),b=y-GetSystemMetrics(SM_YVIRTUALSCREEN);
            if(width<=0||height<=0||a<0||b<0||a>=width||b>=height)return false;
            list[0].mi.dx=LONG((65536LL*a+32768)/width); list[0].mi.dy=LONG((65536LL*b+32768)/height);
            list[0].mi.dwFlags=MOUSEEVENTF_MOVE|MOUSEEVENTF_VIRTUALDESK|MOUSEEVENTF_ABSOLUTE;
            count=1;
            if(mode=='C'){
                list[1].mi.dwFlags=MOUSEEVENTF_LEFTDOWN;list[2].mi.dwFlags=MOUSEEVENTF_LEFTUP;count=3;
            }
        }
        if(!approved||GetTickCount()-approved<600||!safe(g)||held()||tick()!=approved)return false;
        const auto sent=SendInput(count,list,sizeof(INPUT));
        if(sent && sent<count && (mode=='K'||sent==2))SendInput(1,&list[count-1],sizeof(INPUT));
        return sent==count;
    }
};
static bool pipeLive(HANDLE pipe) {DWORD n=0;return PeekNamedPipe(pipe,nullptr,0,nullptr,&n,nullptr)!=0;}
static bool put(HANDLE pipe, string msg) {
    msg+='\n'; DWORD n=0;
    return WriteFile(pipe,msg.data(),DWORD(msg.size()),&n,nullptr)&&n==msg.size();
}
static bool readLine(HANDLE pipe,string& msg,U64 until,HANDLE peer) {
    msg.clear();
    while(GetTickCount64()<until&&alive(peer)){
        DWORD n=0;
        if(!PeekNamedPipe(pipe,nullptr,0,nullptr,&n,nullptr))return false;
        if(!n){ Sleep(12);continue; }
        char c;
        if(!ReadFile(pipe,&c,1,&n,nullptr)||!n)return false;
        if(c=='\n')return true;
        if(c<32||c>126||msg.size()>=100)return false;
        msg+=c;
    }
    return false;
}
static bool sameImage(HANDLE p){
    const auto self=image(GetCurrentProcess());
    return !self.empty()&&!_wcsicmp(self.c_str(),image(p).c_str());
}
static bool commit(const string& line,unsigned seq,U64 now,U64 expires){
    return now<expires && line=="C "+to_string(seq);
}
static bool hotkey(const MSG& msg,unsigned seq,DWORD armed){
    return msg.message==WM_HOTKEY&&msg.wParam==seq&&HIWORD(msg.lParam)==VK_F8&&
        (LOWORD(msg.lParam)&~MOD_NOREPEAT)==(MOD_CONTROL|MOD_ALT|MOD_SHIFT)&&
        DWORD(msg.time-armed)<20000;
}
static bool confirmStep(const Game& game,const Step& step,unsigned seq,HANDLE pipe,HANDLE parent){
    MSG stale{};
    while(PeekMessageW(&stale,nullptr,WM_HOTKEY,WM_HOTKEY,PM_REMOVE)){}
    const DWORD armed=GetTickCount();
    if(!RegisterHotKey(nullptr,seq,MOD_CONTROL|MOD_ALT|MOD_SHIFT|MOD_NOREPEAT,VK_F8))return false;
    bool yes=false, confirmed=false;
    const auto deadline=GetTickCount64()+20000;
    POINT cursor{},now{};
    if(!GetCursorPos(&cursor))return false;
    while(GetTickCount64()<deadline && pipeLive(pipe) && alive(parent) && step.safe(game) &&
          GetCursorPos(&now)&&cursor.x==now.x&&cursor.y==now.y&&!held(true)){
        MSG msg{};
        if(PeekMessageW(&msg,nullptr,WM_HOTKEY,WM_HOTKEY,PM_REMOVE)&&hotkey(msg,seq,armed))yes=true;
        if(yes&&!held()){ confirmed=true; break; }
        Sleep(15);
    }
    UnregisterHotKey(nullptr,seq);
    return confirmed && GetTickCount64()<deadline;
}
static bool readMode(const string& start,bool& continuous){
    if(start!="B step"&&start!="B continuous")return false;
    continuous=start=="B continuous";return true;
}
static bool worker(const Game& game, const wstring& name, DWORD server) {
    Handle parent(OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,server));
    if(!parent.good()||!sameImage(parent.h))return false;
    Handle pipe(CreateFileW(name.c_str(),GENERIC_READ|GENERIC_WRITE,0,nullptr,OPEN_EXISTING,
        SECURITY_SQOS_PRESENT|SECURITY_IDENTIFICATION,nullptr));
    ULONG actual=0;
    if(!pipe.good()||!GetNamedPipeServerProcessId(pipe.h,&actual)||actual!=server||
        !alive(parent.h))return false;
    // The authenticated launcher chooses the policy once, before any action is accepted.
    string start;
    bool continuous=false;
    if(!readLine(pipe.h,start,GetTickCount64()+5000,parent.h)||!readMode(start,continuous)||
       !put(pipe.h,continuous?"READY continuous":"READY step"))return false;
    for(unsigned seq=1;seq&&(continuous||seq<=50);seq++){
        Step step; string line;
        if(!readLine(pipe.h,line,GetTickCount64()+300000,parent.h)||!step.parse(line,seq,continuous)||!step.safe(game)||held())return false;
        if(!continuous&&!confirmStep(game,step,seq,pipe.h,parent.h))return false;
        const auto approved=tick();
        const auto expires=GetTickCount64()+3000;
        if(!step.matches(continuous,approved)||held()||!step.safe(game)||!put(pipe.h,"A "+to_string(seq)+" "+to_string(approved)))return false;
        if(!readLine(pipe.h,line,expires,parent.h)||!commit(line,seq,GetTickCount64(),expires)||
           !alive(parent.h)||!pipeLive(pipe.h)||!step.send(game,approved)||!put(pipe.h,"D "+to_string(seq)))return false;
    }
    return true;
}

static wstring channel(const wstring& id) { return L"\\\\.\\pipe\\LimeA.Game."+id; }

static bool sameFile(const wstring& a,const wstring& b){
    Handle first(lockFile(a)), second(lockFile(b));
    BY_HANDLE_FILE_INFORMATION x{},y{};
    return first.good()&&second.good()&&GetFileInformationByHandle(first.h,&x)&&
        GetFileInformationByHandle(second.h,&y)&&!(x.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT)&&
        !(y.dwFileAttributes&FILE_ATTRIBUTE_REPARSE_POINT)&&x.dwVolumeSerialNumber==y.dwVolumeSerialNumber&&
        x.nFileIndexHigh==y.nFileIndexHigh&&x.nFileIndexLow==y.nFileIndexLow;
}
static bool hostImage(const wstring& path){
    const wstring suffix=L"\\resources\\game-input\\win-x64\\LimeAGame.exe";
    const auto self=image(GetCurrentProcess());
    if(self.size()<=suffix.size()||_wcsicmp(self.c_str()+self.size()-suffix.size(),suffix.c_str()))return false;
    const auto root=self.substr(0,self.size()-suffix.size());
    const auto installed=root+L"\\LimeA.exe";
    if(!_wcsicmp(installed.c_str(),path.c_str()))return sameFile(path,installed);
    // Only accept the checkout's own Electron runtime in the development layout.
    return GetFileAttributesW((root+L"\\package.json").c_str())!=INVALID_FILE_ATTRIBUTES&&
        GetFileAttributesW(installed.c_str())==INVALID_FILE_ATTRIBUTES&&
        sameFile(path,root+L"\\node_modules\\electron\\dist\\electron.exe");
}
static int hostError=9;
static bool hostBind(Handle& host,const wchar_t* rawPid,const wchar_t* rawTime){
    U64 pid,born;
    if(!number(rawPid,pid)||pid>MAXDWORD||!number(rawTime,born))return false;
    host.h=OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION|SYNCHRONIZE,FALSE,DWORD(pid));
    FILETIME t{},a{},b{},c{};
    if(!host.good()||!GetProcessTimes(host.h,&t,&a,&b,&c)||
        ((U64(t.dwHighDateTime)<<32)|t.dwLowDateTime)!=born)return false;
    if(!hostImage(image(host.h))){hostError=10;return false;}
    for(DWORD type:{STD_INPUT_HANDLE,STD_OUTPUT_HANDLE}){
        ULONG server=0;
        if(!GetNamedPipeServerProcessId(GetStdHandle(type),&server)||server!=pid){hostError=11;return false;}
    }
    hostError=12;
    return alive(host.h)&&pipeLive(GetStdHandle(STD_INPUT_HANDLE));
}
static bool launch(const Game& game,wchar_t** args,HANDLE host,bool continuous) {
    const HANDLE input=GetStdHandle(STD_INPUT_HANDLE),output=GetStdHandle(STD_OUTPUT_HANDLE);
    if(!alive(host)||!pipeLive(input)||!game.valid())return false;
    BYTE nonce[24]{};
    if(BCryptGenRandom(nullptr,nonce,sizeof(nonce),BCRYPT_USE_SYSTEM_PREFERRED_RNG))return false;
    wstring suffix;
    for(auto b:nonce){suffix+=L"0123456789abcdef"[b>>4];suffix+=L"0123456789abcdef"[b&15];}
    Handle pipe(CreateNamedPipeW(channel(suffix).c_str(),PIPE_ACCESS_DUPLEX|FILE_FLAG_FIRST_PIPE_INSTANCE,
        PIPE_TYPE_BYTE|PIPE_READMODE_BYTE|PIPE_NOWAIT|PIPE_REJECT_REMOTE_CLIENTS,1,1024,1024,0,nullptr));
    if(!pipe.good())return false;
    auto self=image(GetCurrentProcess());
    Handle file(lockFile(self));
    if(!file.good())return false;
    wchar_t sys[MAX_PATH]{};
    if(!GetSystemDirectoryW(sys,MAX_PATH))return false;
    wstring params=L"--worker "+wstring(args[2])+L" "+args[3]+L" "+args[4]+L" "+suffix+L" "+to_wstring(GetCurrentProcessId());
    SHELLEXECUTEINFOW launch{sizeof(launch)};
    launch.fMask=SEE_MASK_NOCLOSEPROCESS|SEE_MASK_NOASYNC|SEE_MASK_FLAG_NO_UI;
    launch.lpVerb=L"runas"; launch.lpFile=self.c_str(); launch.lpParameters=params.c_str();launch.lpDirectory=sys;
    launch.nShow=SW_HIDE;
    if(!ShellExecuteExW(&launch))return false;
    Handle child(launch.hProcess);
    if(!child.good()||!pipeLive(input))return false;
    const auto until=GetTickCount64()+10000;
    while(!ConnectNamedPipe(pipe.h,nullptr)){
        auto err=GetLastError();
        if(err==ERROR_PIPE_CONNECTED)break;
        if(err!=ERROR_PIPE_LISTENING||!alive(child.h)||GetTickCount64()>until||!pipeLive(input))return false;
        Sleep(20);
    }
    ULONG pid=0;
    if(!GetNamedPipeClientProcessId(pipe.h,&pid)||pid!=GetProcessId(child.h)||!sameImage(child.h))return false;
    string line;
    if(!alive(host)||!pipeLive(input)||!put(pipe.h,continuous?"B continuous":"B step")||
       !readLine(pipe.h,line,until,child.h)||line!=(continuous?"READY continuous":"READY step")||
       !pipeLive(input)||!put(output,line))return false;
    while(alive(host)&&game.valid()&&alive(child.h)&&pipeLive(input)){
        DWORD n=0;
        if(!PeekNamedPipe(input,nullptr,0,nullptr,&n,nullptr))return false;
        if(n&&(!readLine(input,line,GetTickCount64()+250,child.h)||!put(pipe.h,line)))return false;
        if(!PeekNamedPipe(pipe.h,nullptr,0,nullptr,&n,nullptr))return false;
        if(n&&(!readLine(pipe.h,line,GetTickCount64()+250,child.h)||!put(output,line)))return false;
        Sleep(10);
    }
    return false;
}
static bool selfTest() {
    MSG msg{};msg.message=WM_HOTKEY;msg.wParam=1;msg.time=10;
    msg.lParam=MAKELPARAM(MOD_CONTROL|MOD_ALT|MOD_SHIFT,VK_F8);
    if(!hotkey(msg,1,9)||hotkey(msg,2,9)||hotkey(msg,1,11))return false;
    Step s;
    bool continuous=false;
    if(!readMode("B continuous",continuous)||!continuous||readMode("B full",continuous)||
       !readMode("B step",continuous)||continuous||!s.parse("P 51 C 99 300 45678",51,true)||
       !s.matches(true,45678)||s.matches(true,45679)||s.parse("P 52 K 87 0",52,true)||
       s.parse("P 53 C 99 300 0",53,true)||s.parse("P 1 C 99 300 345",1,false)||
       s.parse("P 52 M 0 0 45678",53,true)||s.parse("B continuous",52,false)||
       s.parse("P 54 K 13 0 45678",54,true))return false;
    return s.parse("P 1 C -100 13",1)&&s.parse("P 2 K 87 0",2)&&s.parse("P 3 M 300 250",3)&&
           !s.parse("P 1 K 87 0",2)&&!s.parse("P 2 K 13 0",2)&&!s.parse("P 1 K 18 0",1)&&
           !s.parse("P 1 X 0 0",1)&&!s.parse("P 1 C 0 0 extra",1)&&!s.parse("P 51 C 0 0",51)&&
           !commit("C 1",2,1,3)&&!commit("C 2",2,4,3)&&commit("C 2",2,1,3);
}
int WINAPI wWinMain(HINSTANCE,HINSTANCE,PWSTR,int) {
    SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_SYSTEM32);
    SetDllDirectoryW(L"");
    SetProcessDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    int n=0;
    wchar_t** args=CommandLineToArgvW(GetCommandLineW(),&n);
    if(!args||n<2)return 1;
    const wstring verb=args[1];
    if(n==2&&verb==L"--self-test")return selfTest()?0:2;
    if(n==3&&verb==L"--verify-file"){
        Handle h(lockFile(args[2]));
        return h.good()&&official(args[2],h.h)?0:3;
    }
    Handle host;
    if(n==4&&verb==L"--check-host")return hostBind(host,args[2],args[3])?0:hostError;
    if(n<5)return 4;
    Game game;
    if(!game.bind(args[2],args[3],args[4]))return 5;
    if(n==5&&verb==L"--probe")return 0;
    if(n==8&&verb==L"--launch"){
        const wstring mode=args[7];
        if(mode!=L"step"&&mode!=L"continuous")return 6;
        return hostBind(host,args[5],args[6])&&launch(game,args,host.h,mode==L"continuous")?0:6;
    }
    U64 server=0;
    if(n==7&&verb==L"--worker"&&wcslen(args[5])==48&&wcsspn(args[5],L"0123456789abcdef")==48&&
       number(args[6],server)&&server<=MAXDWORD)
        return worker(game,channel(args[5]),DWORD(server))?0:7;
    return 8;
}
