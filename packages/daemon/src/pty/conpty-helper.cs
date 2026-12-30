// The ConPTY helper (src/pty/conpty-jobs.ts): one request per stdin line,
// `<seq> <verb> <args...>`, one reply line each. Built into
// dist\bin\puddle-conpty.exe by scripts/build-conpty-helper.mjs with the
// .NET Framework's own csc (C# 5), so it must stay C# 5.
using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;

public static class PuddleConsoles
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct Entry
    {
        public uint Size, Usage, Pid;
        public IntPtr Heap;
        public uint Module, Threads, Parent;
        public int Priority;
        public uint Flags;
        [MarshalAs(UnmanagedType.ByValTStr, SizeConst = 260)] public string Exe;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct UnicodeString
    {
        public ushort Length, MaximumLength;
        public IntPtr Buffer;
    }

    // JOBOBJECT_BASIC_LIMIT_INFORMATION
    [StructLayout(LayoutKind.Sequential)]
    struct BasicLimits
    {
        public long PerProcessUserTimeLimit, PerJobUserTimeLimit;
        public uint LimitFlags;
        public UIntPtr MinimumWorkingSetSize, MaximumWorkingSetSize;
        public uint ActiveProcessLimit;
        public UIntPtr Affinity;
        public uint PriorityClass, SchedulingClass;
    }

    delegate bool CtrlHandler(int type);

    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool QueryFullProcessImageNameW(IntPtr process, int flags, StringBuilder name, ref int size);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int infoClass, out IntPtr info, int length, IntPtr returned);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int infoClass, IntPtr info, int length, out int returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool FreeConsole();
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AttachConsole(int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern int GetConsoleProcessList(int[] list, int count);
    [DllImport("kernel32.dll")]
    static extern IntPtr GetCurrentProcess();
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool result);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool QueryInformationJobObject(IntPtr job, int infoClass, out BasicLimits info, int length, IntPtr returned);
    [DllImport("kernel32.dll")]
    static extern bool SetConsoleCtrlHandler(CtrlHandler handler, bool add);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr CreateToolhelp32Snapshot(uint flags, int pid);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool Process32FirstW(IntPtr snapshot, ref Entry entry);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool Process32NextW(IntPtr snapshot, ref Entry entry);

    const uint TERMINATE = 0x0001, QUERY_LIMITED = 0x1000, SYNCHRONIZE = 0x00100000;
    const uint WAIT_TIMEOUT = 0x102;
    const long UNIX_EPOCH = 116444736000000000L;
    const int CONSOLE_HOST = 49, COMMAND_LINE = 60;
    const int JOB_BASIC_LIMITS = 2;
    const uint KILL_ON_JOB_CLOSE = 0x2000, BREAKAWAY_OK = 0x800, SILENT_BREAKAWAY_OK = 0x1000;

    // A process held open: its pid cannot name another process while it is.
    class Pin
    {
        public int Pid;
        public long Created;
        public IntPtr Handle;
        // Its parent's pid as the process table showed it (0: not known).
        public int Parent;
        // Its image's subsystem, once read (-1 until then).
        public int Subsystem = -1;
        // A GUI programme started it, or an ancestor of it below the PTY's root.
        public bool GuiStarted;
        public string Key { get { return Pid + "@" + Created; } }
    }

    class Pty
    {
        public long From, To;
        // The process that spawned the PTY: its root's and its console host's parent.
        public int Parent;
        public Pin Root, Host;
        public readonly Dictionary<string, Pin> Members = new Dictionary<string, Pin>();
    }

    static readonly Dictionary<string, Pty> ptys = new Dictionary<string, Pty>();
    static readonly Dictionary<string, int> subsystems = new Dictionary<string, int>(StringComparer.OrdinalIgnoreCase);
    static readonly object attaching = new object();
    static readonly object attributing = new object();
    static readonly object writing = new object();
    static readonly int self = System.Diagnostics.Process.GetCurrentProcess().Id;
    // The first line the helper writes: a client refuses any other, so an
    // executable built from an older source is never spoken to.
    public const string Greeting = "ready 3";
    static CtrlHandler ignore;
    static StreamWriter output;

    public static void Serve()
    {
        // Attached to a PTY's console for a moment, this process must not
        // stop for a Ctrl+C or Ctrl+Break typed there.
        ignore = delegate(int type) { return type == 0 || type == 1; };
        SetConsoleCtrlHandler(ignore, true);
        FreeConsole();
        var input = new StreamReader(Console.OpenStandardInput(), new UTF8Encoding(false));
        output = new StreamWriter(Console.OpenStandardOutput(), new UTF8Encoding(false));
        output.NewLine = "\n";
        output.AutoFlush = true;
        Write(Greeting);
        string line;
        // End of input: the daemon has gone, and every handle closes with this process.
        while ((line = input.ReadLine()) != null)
        {
            string request = line;
            ThreadPool.QueueUserWorkItem(delegate(object state)
            {
                var f = request.Split(' ');
                string reply;
                try { reply = Handle(f); }
                catch (Exception error) { reply = "error " + error.GetType().Name; }
                Write(f[0] + " " + reply);
            });
        }
    }

    static void Write(string line)
    {
        lock (writing) output.WriteLine(line);
    }

    static string Handle(string[] f)
    {
        if (f.Length == 7 && f[1] == "track") return Track(f[2], int.Parse(f[3]), long.Parse(f[4]), long.Parse(f[5]), int.Parse(f[6]));
        if (f.Length == 6 && f[1] == "claim") return Claim(f[2], f[3] == "1", int.Parse(f[4]), long.Parse(f[5]));
        if (f.Length == 3 && f[1] == "alive") return Alive(f[2]);
        if (f.Length == 5 && f[1] == "scan") return Scan(f[2], f[3] == "1", long.Parse(f[4]));
        if (f.Length >= 3 && f[1] == "terminate") return Terminate(f[2], f, 3);
        if (f.Length == 3 && f[1] == "release") return Release(f[2]);
        if (f.Length == 8 && f[1] == "adopt") return Adopt(f[2], int.Parse(f[3]), long.Parse(f[4]), int.Parse(f[5]), int.Parse(f[6]), long.Parse(f[7]));
        if (f.Length >= 3 && f[1] == "classify") return Classify(f[2], f, 3);
        if (f.Length == 3 && f[1] == "job") return Job(int.Parse(f[2]));
        if (f.Length == 7 && f[1] == "own") return Own(f[2], int.Parse(f[3]), long.Parse(f[4]), long.Parse(f[5]), int.Parse(f[6]));
        if (f.Length == 3 && f[1] == "created") return Created(int.Parse(f[2]));
        if (f.Length == 5 && f[1] == "console") return ConsoleOf(f[2], int.Parse(f[3]), long.Parse(f[4]));
        if (f.Length == 4 && f[1] == "members") return Members(f[2], long.Parse(f[3]));
        if (f.Length == 2 && f[1] == "processes") return PuddleProcessTable.Reply();
        return "error usage";
    }

    // Holds a terminal root another process spawned (a runtime owner's), for
    // a read of its console ('scan') and nothing else: the root, while it
    // runs and was created no later than 'notAfter' (Unix ms; a process
    // created later holds a pid the root gave up), and the console host it
    // runs in, a headless conhost.exe the root's parent created no later than
    // the root, held in turn while the root still names it. Replies
    // `ok <root created> <host pid> <host created>`; `gone` when no process
    // runs as 'pid', `other` when it was created later or is a console host
    // itself, `none` when it runs in no such host (a GUI root, or one in a
    // console of its own). Holds nothing but on `ok`.
    static string ConsoleOf(string id, int pid, long notAfter)
    {
        Pin root = Open(pid);
        if (root == null) return "gone";
        var table = Table();
        Entry entry;
        if (root.Created > notAfter || !table.TryGetValue(pid, out entry) || IsHeadlessHost(root, entry))
        {
            Close(root);
            return "other";
        }
        int parent = (int)entry.Parent;
        long named = ConsoleHost(root.Handle);
        Pin host = null;
        Entry hostEntry;
        if (named > 0 && named <= int.MaxValue && table.TryGetValue((int)named, out hostEntry) &&
            (int)hostEntry.Parent == parent)
        {
            // Held, its pid is its own: a host created after the root, or one
            // the root no longer names, is not the root's console.
            host = Open((int)named);
            if (host != null && (host.Created > root.Created || !IsHeadlessHost(host, hostEntry) ||
                ConsoleHost(root.Handle) != host.Pid))
            {
                Close(host);
                host = null;
            }
        }
        if (host == null)
        {
            Close(root);
            return "none";
        }
        root.Parent = parent;
        host.Parent = parent;
        var pty = new Pty();
        pty.From = host.Created;
        pty.To = root.Created;
        pty.Parent = parent;
        pty.Root = root;
        pty.Host = host;
        Put(id, pty);
        return "ok " + root.Created + " " + host.Pid + " " + host.Created;
    }

    // The creation time of 'pid', which must be this helper's parent (the
    // process that asks, alive while it does): with its pid it names that
    // process for whoever confirms its death later (pty-roots.ts).
    static string Created(int pid)
    {
        if (pid <= 4 || ParentOf(self, Table()) != pid) return "unknown";
        IntPtr handle = OpenProcess(QUERY_LIMITED, false, pid);
        if (handle == IntPtr.Zero) return "unknown";
        long created = CreatedMs(handle);
        CloseHandle(handle);
        return created > 0 ? "ok " + created : "unknown";
    }

    static long CreatedMs(IntPtr handle)
    {
        long created, exited, kernel, user;
        if (!GetProcessTimes(handle, out created, out exited, out kernel, out user)) return -1;
        return (created - UNIX_EPOCH) / 10000;
    }

    // Now, Unix ms, by the system clock (which the daemon's Date.now()
    // follows within milliseconds).
    static long NowMs()
    {
        return (DateTime.UtcNow.ToFileTimeUtc() - UNIX_EPOCH) / 10000;
    }

    static bool Running(IntPtr handle)
    {
        return handle != IntPtr.Zero && WaitForSingleObject(handle, 0) == WAIT_TIMEOUT;
    }

    static Pin Open(int pid)
    {
        if (pid <= 4 || pid == self) return null;
        IntPtr handle = OpenProcess(SYNCHRONIZE | QUERY_LIMITED | TERMINATE, false, pid);
        if (handle == IntPtr.Zero) return null;
        long created = CreatedMs(handle);
        if (created < 0 || !Running(handle))
        {
            CloseHandle(handle);
            return null;
        }
        var pin = new Pin();
        pin.Pid = pid;
        pin.Created = created;
        pin.Handle = handle;
        return pin;
    }

    static void Close(Pin pin)
    {
        if (pin != null && pin.Handle != IntPtr.Zero)
        {
            CloseHandle(pin.Handle);
            pin.Handle = IntPtr.Zero;
        }
    }

    // The console host Windows records for the process: its pid, 0 for none,
    // -1 when Windows will not say. Not cleared when that host is terminated.
    static long ConsoleHost(IntPtr handle)
    {
        IntPtr value;
        if (NtQueryInformationProcess(handle, CONSOLE_HOST, out value, IntPtr.Size, IntPtr.Zero) != 0) return -1;
        long raw = value.ToInt64();
        return (raw & 3) == 1 ? raw & ~3L : 0;
    }

    // Attached to 'host' now: it names 'host', and was created after it (a
    // process whose host was terminated keeps naming that pid, which a later
    // host may hold).
    static bool AttachedTo(Pin pin, Pin host)
    {
        return host != null && pin.Created >= host.Created && ConsoleHost(pin.Handle) == host.Pid;
    }

    static string ImagePath(IntPtr handle)
    {
        var name = new StringBuilder(1024);
        int size = name.Capacity;
        return QueryFullProcessImageNameW(handle, 0, name, ref size) ? name.ToString() : null;
    }

    static string CommandLine(IntPtr handle)
    {
        int length;
        NtQueryInformationProcess(handle, COMMAND_LINE, IntPtr.Zero, 0, out length);
        if (length <= 0 || length > 1 << 20) return null;
        IntPtr buffer = Marshal.AllocHGlobal(length);
        try
        {
            if (NtQueryInformationProcess(handle, COMMAND_LINE, buffer, length, out length) != 0) return null;
            var text = (UnicodeString)Marshal.PtrToStructure(buffer, typeof(UnicodeString));
            return text.Buffer == IntPtr.Zero ? "" : Marshal.PtrToStringUni(text.Buffer, text.Length / 2);
        }
        finally { Marshal.FreeHGlobal(buffer); }
    }

    // The image's subsystem from its PE header: 2 for a GUI programme, 3 for a console one, 0 unknown.
    static int Subsystem(IntPtr handle)
    {
        string path = ImagePath(handle);
        if (path == null) return 0;
        lock (subsystems)
        {
            int known;
            if (subsystems.TryGetValue(path, out known)) return known;
        }
        int subsystem = 0;
        try
        {
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            {
                var reader = new BinaryReader(file);
                file.Seek(0x3C, SeekOrigin.Begin);
                int header = reader.ReadInt32();
                file.Seek(header, SeekOrigin.Begin);
                if (reader.ReadUInt32() == 0x00004550)
                {
                    file.Seek(header + 4 + 20 + 68, SeekOrigin.Begin);
                    subsystem = reader.ReadUInt16();
                }
            }
        }
        catch (Exception) { return 0; }
        lock (subsystems) subsystems[path] = subsystem;
        return subsystem;
    }

    static int SubsystemOf(Pin pin)
    {
        if (pin.Subsystem < 0 && pin.Handle != IntPtr.Zero) pin.Subsystem = Subsystem(pin.Handle);
        return pin.Subsystem;
    }

    static Dictionary<int, Entry> Table()
    {
        var table = new Dictionary<int, Entry>();
        IntPtr snapshot = CreateToolhelp32Snapshot(2, 0);
        if (snapshot == new IntPtr(-1)) return table;
        try
        {
            var entry = new Entry();
            entry.Size = (uint)Marshal.SizeOf(typeof(Entry));
            if (Process32FirstW(snapshot, ref entry))
            {
                do { table[(int)entry.Pid] = entry; } while (Process32NextW(snapshot, ref entry));
            }
        }
        finally { CloseHandle(snapshot); }
        return table;
    }

    static int ParentOf(int pid, Dictionary<int, Entry> table)
    {
        Entry entry;
        return table.TryGetValue(pid, out entry) ? (int)entry.Parent : 0;
    }

    static bool IsHeadlessHost(Pin pin, Entry entry)
    {
        if (!string.Equals(entry.Exe, "conhost.exe", StringComparison.OrdinalIgnoreCase)) return false;
        string line = CommandLine(pin.Handle);
        return line != null && line.IndexOf("--headless", StringComparison.OrdinalIgnoreCase) >= 0;
    }

    static bool Assigned(Pin host, Pty except)
    {
        lock (ptys)
        {
            foreach (var other in ptys.Values)
            {
                if (other != except && other.Host != null && other.Host.Handle != IntPtr.Zero && other.Host.Key == host.Key) return true;
            }
        }
        return false;
    }

    // A headless console host that process 'parent' created between pty.From and pty.To, held by no other PTY.
    static Pin OpenHost(int pid, Pty pty, int parent, Dictionary<int, Entry> table)
    {
        Entry entry;
        if (!table.TryGetValue(pid, out entry) || entry.Parent != parent) return null;
        Pin pin = Open(pid);
        if (pin == null) return null;
        if (pin.Created < pty.From || pin.Created > pty.To || !IsHeadlessHost(pin, entry) || Assigned(pin, pty))
        {
            Close(pin);
            return null;
        }
        pin.Parent = parent;
        return pin;
    }

    static void Put(string id, Pty pty)
    {
        Pty old;
        lock (ptys)
        {
            if (!ptys.TryGetValue(id, out old)) old = null;
            ptys[id] = pty;
        }
        if (old != null) Drop(old);
    }

    static Pty Find(string id)
    {
        lock (ptys)
        {
            Pty pty;
            return ptys.TryGetValue(id, out pty) ? pty : null;
        }
    }

    // Holds the root, if 'parent' created it between from and to and it is
    // no console host itself, and names the console host it runs in and
    // every headless host 'parent' created in that window that no other PTY
    // holds, holding none of them: the daemon, which knows every PTY it has
    // spawned, says which is this PTY's ('claim').
    static string Track(string id, int pid, long fromMs, long toMs, int parent)
    {
        var pty = new Pty();
        pty.From = fromMs;
        pty.To = toMs;
        pty.Parent = parent;
        string state = "gone";
        Pin root = Open(pid);
        if (root != null)
        {
            Entry entry;
            var table = Table();
            if (root.Created < fromMs || root.Created > toMs || !table.TryGetValue(pid, out entry) ||
                (int)entry.Parent != parent || IsHeadlessHost(root, entry))
            {
                state = "other";
                Close(root);
                root = null;
            }
            else
            {
                root.Parent = parent;
                state = "ok";
            }
        }
        pty.Root = root;
        // The console the root runs in names its host: wait for the root to
        // attach to it (as it initialises), unless it exits first.
        long named = 0;
        if (root != null)
        {
            for (int waited = 0; waited <= 2000; waited += 5)
            {
                long host = ConsoleHost(root.Handle);
                if (host > 0) named = host;
                if (host != 0 || !Running(root.Handle)) break;
                Thread.Sleep(5);
            }
        }
        var reply = new StringBuilder(state + " " + (root != null ? root.Created : 0) + " " + named);
        var hosts = Table();
        foreach (var entry in hosts.Values)
        {
            if ((int)entry.Parent != parent) continue;
            Pin candidate = OpenHost((int)entry.Pid, pty, parent, hosts);
            if (candidate == null) continue;
            reply.Append(' ').Append(candidate.Pid).Append('@').Append(candidate.Created);
            Close(candidate);
        }
        Put(id, pty);
        return reply.ToString();
    }

    // The daemon's word on a tracked PTY: whether the root it holds is the
    // PTY's, and which console host is (0 for none). One attribution at a
    // time, so that no host is ever two PTYs'.
    static string Claim(string id, bool rootOk, int hostPid, long hostCreated)
    {
        Pty pty = Find(id);
        if (pty == null) return "none";
        if (!rootOk && pty.Root != null)
        {
            Close(pty.Root);
            pty.Root = null;
        }
        if (hostPid > 0)
        {
            lock (attributing)
            {
                Pin host = OpenHost(hostPid, pty, pty.Parent, Table());
                if (host != null && host.Created == hostCreated) pty.Host = host;
                else Close(host);
            }
        }
        return "ok " + (pty.Host != null ? pty.Host.Pid + " " + pty.Host.Created : "0 0");
    }

    static string Alive(string id)
    {
        Pty pty = Find(id);
        if (pty == null) return "ok 0 0";
        return "ok " + (pty.Root != null && Running(pty.Root.Handle) ? 1 : 0) + " " +
            (pty.Host != null && Running(pty.Host.Handle) ? 1 : 0);
    }

    static void Keep(Pty pty, Pin pin, Dictionary<int, Entry> table)
    {
        lock (pty)
        {
            Pin known;
            if (pty.Members.TryGetValue(pin.Key, out known) && known.Handle != IntPtr.Zero)
            {
                Close(pin);
                return;
            }
            if (pin.Parent == 0) pin.Parent = ParentOf(pin.Pid, table);
            pty.Members[pin.Key] = pin;
        }
    }

    // What is attached to the PTY's console now, each process held open: by
    // each process's console host, by the console's own list (when 'attach',
    // through the root, else a member, until 'attachBy'), and what an
    // earlier scan held that still runs.
    static string Scan(string id, bool attach, long attachBy)
    {
        Pty pty = Find(id);
        if (pty == null) return "none";
        bool rootAlive = pty.Root != null && Running(pty.Root.Handle);
        Pin host = pty.Host != null && Running(pty.Host.Handle) ? pty.Host : null;
        var table = Table();
        var listed = new HashSet<string>();
        if (host != null)
        {
            foreach (var entry in table.Values)
            {
                Pin pin = Open((int)entry.Pid);
                if (pin == null) continue;
                if (AttachedTo(pin, host))
                {
                    pin.Parent = (int)entry.Parent;
                    Keep(pty, pin, table);
                }
                else Close(pin);
            }
        }
        if (attach && (rootAlive || host != null))
        {
            // The console to read: the PTY's own, or, while its host is not
            // told apart, the one the root runs in, provided this PTY's spawn
            // could have created it. Never another console the root attached
            // to (its parent's, as a GUI root such as Electron's does), whose
            // list names the daemon and whatever shares its console.
            Pin console = host;
            Pin found = null;
            if (console == null) console = found = RootConsole(pty, table);
            try
            {
                int through = console != null && rootAlive && AttachedTo(pty.Root, console) ? pty.Root.Pid : 0;
                if (through == 0 && host != null)
                {
                    lock (pty)
                    {
                        foreach (var member in pty.Members.Values)
                        {
                            if (Running(member.Handle) && AttachedTo(member, host))
                            {
                                through = member.Pid;
                                break;
                            }
                        }
                    }
                }
                if (through != 0) Listed(pty, through, console, attachBy, listed, table);
            }
            finally { Close(found); }
        }
        return Report(pty, rootAlive, host, listed, table);
    }

    // What is attached to the console, read from the console's own list
    // through the root alone (a read: 'consoleOf'), each process held open;
    // the whole 'scan' only when that list cannot be read (the root is no
    // longer attached, or 'attachBy' has passed). The list names every
    // process attached at that moment, so this spares opening every process
    // on the host to read its console host, which costs some 0.3 s.
    static string Members(string id, long attachBy)
    {
        Pty pty = Find(id);
        if (pty == null) return "none";
        bool rootAlive = pty.Root != null && Running(pty.Root.Handle);
        Pin host = pty.Host != null && Running(pty.Host.Handle) ? pty.Host : null;
        var table = Table();
        var listed = new HashSet<string>();
        if (host == null || !rootAlive || !AttachedTo(pty.Root, host) ||
            !Listed(pty, pty.Root.Pid, host, attachBy, listed, table))
            return Scan(id, true, attachBy);
        return Report(pty, rootAlive, host, listed, table);
    }

    static string Report(Pty pty, bool rootAlive, Pin host, HashSet<string> listed, Dictionary<int, Entry> table)
    {
        var reply = new StringBuilder("ok " + (rootAlive ? 1 : 0) + " " + (host != null ? 1 : 0));
        var members = new List<Pin>();
        lock (pty) members.AddRange(pty.Members.Values);
        foreach (var member in members)
        {
            if (!Running(member.Handle)) continue;
            if (member.Parent == 0) member.Parent = ParentOf(member.Pid, table);
            bool guiStarted = StartedByGui(pty, member, table);
            reply.Append(' ').Append(member.Pid).Append(':').Append(member.Created).Append(':')
                .Append(SubsystemOf(member)).Append(':').Append(ConsoleHost(member.Handle)).Append(':')
                .Append(listed.Contains(member.Key) ? 1 : 0).Append(':').Append(guiStarted ? 1 : 0);
        }
        return reply.ToString();
    }

    // The console host the root runs in, held open, when this PTY's spawn
    // could have created it: a headless host the PTY's parent created within
    // the spawn's window, before the root, that no other PTY holds. Null
    // otherwise, as for a GUI root that attached to its parent's console.
    static Pin RootConsole(Pty pty, Dictionary<int, Entry> table)
    {
        if (pty.Root == null || pty.Root.Handle == IntPtr.Zero) return null;
        long named = ConsoleHost(pty.Root.Handle);
        if (named <= 0 || named > int.MaxValue) return null;
        Pin pin = OpenHost((int)named, pty, pty.Parent, table);
        if (pin != null && pin.Created > pty.Root.Created)
        {
            Close(pin);
            pin = null;
        }
        return pin;
    }

    // The console's own list, through 'through', which must be attached to
    // 'host' (held open meanwhile, so that its pid stays its own): each pid
    // listed again once held open is the process listed the first time.
    // Only a process attached to 'host' counts, created after it and after
    // the PTY's spawn began; never the PTY's parent. Never once 'attachBy'
    // (Unix ms) has passed: the daemon may have stopped waiting for this
    // answer and closed the console by then, and its close would end this
    // process with what is attached to it (its handler does not outlast
    // CTRL_CLOSE_EVENT), and every hold with this process. Whether it read
    // the list (which names this process too while it is attached).
    // Attached, it only reads the list: it reads no input, writes no output,
    // sets no title and sends no control event, and Ctrl+C or Ctrl+Break
    // typed meanwhile do not stop it (Serve).
    static bool Listed(Pty pty, int through, Pin host, long attachBy, HashSet<string> listed, Dictionary<int, Entry> table)
    {
        var opened = new List<Pin>();
        bool read = false;
        lock (attaching)
        {
            // (Read once this scan's turn has come: other scans may have held it up.)
            if (NowMs() > attachBy || !AttachConsole(through)) return false;
            try
            {
                // An attach that took until past it reads nothing, and lets go at once.
                if (NowMs() > attachBy || ConsoleHost(GetCurrentProcess()) != host.Pid) return false;
                int[] first = List();
                foreach (int pid in first)
                {
                    if (pid == pty.Parent) continue;
                    Pin pin = Open(pid);
                    if (pin != null) opened.Add(pin);
                }
                int[] second = List();
                read = first.Length > 0 && second.Length > 0;
                var again = new HashSet<int>(second);
                foreach (var pin in opened)
                {
                    if (again.Contains(pin.Pid) && pin.Created >= pty.From && AttachedTo(pin, host)) listed.Add(pin.Key);
                }
            }
            finally { FreeConsole(); }
        }
        foreach (var pin in opened)
        {
            if (listed.Contains(pin.Key)) Keep(pty, pin, table);
            else Close(pin);
        }
        return read;
    }

    static int[] List()
    {
        var list = new int[64];
        int count = GetConsoleProcessList(list, list.Length);
        if (count > list.Length)
        {
            list = new int[count + 16];
            count = GetConsoleProcessList(list, list.Length);
        }
        if (count < 0 || count > list.Length) count = 0;
        var result = new int[count];
        Array.Copy(list, result, count);
        return result;
    }

    // A process held for this PTY as 'pid', created no later than 'before':
    // held open, its pid is still its own, though it may have exited.
    static Pin Held(Pty pty, int pid, long before)
    {
        Pin root = pty.Root;
        if (root != null && root.Pid == pid && root.Created <= before && root.Handle != IntPtr.Zero) return root;
        lock (pty)
        {
            foreach (var member in pty.Members.Values)
            {
                if (member.Pid == pid && member.Created <= before && member.Handle != IntPtr.Zero) return member;
            }
        }
        return null;
    }

    // Whether a GUI programme started 'member', or one of its ancestors
    // below the PTY's root (whose own image never counts: it is the
    // session's process): what a GUI programme starts is never ended.
    // Once found, it stays so. Found only through an ancestor that runs or
    // that a scan has held: Windows keeps nothing of an exited process
    // nobody holds, and scans run only as the PTY ends, so what a GUI
    // launcher started on the console and left there by exiting before then
    // is taken for a console programme (an accepted limitation: only a
    // record made as each process is created could tell).
    static bool StartedByGui(Pty pty, Pin member, Dictionary<int, Entry> table)
    {
        if (member.GuiStarted) return true;
        int pid = member.Parent;
        long created = member.Created;
        for (int depth = 0; depth < 64; depth++)
        {
            if (pid <= 4 || pid == pty.Parent || pid == self) return false;
            int next, subsystem;
            long ancestorCreated;
            bool started = false;
            Pin held = Held(pty, pid, created);
            if (held != null)
            {
                next = held.Parent;
                ancestorCreated = held.Created;
                subsystem = SubsystemOf(held);
                started = held.GuiStarted;
            }
            else
            {
                Entry entry;
                if (!table.TryGetValue(pid, out entry)) return false;
                IntPtr handle = OpenProcess(QUERY_LIMITED, false, pid);
                if (handle == IntPtr.Zero) return false;
                try
                {
                    ancestorCreated = CreatedMs(handle);
                    subsystem = Subsystem(handle);
                }
                finally { CloseHandle(handle); }
                // A pid taken after its child was created is not its parent.
                if (ancestorCreated < 0 || ancestorCreated > created) return false;
                next = (int)entry.Parent;
            }
            if (next == 0 || next == pty.Parent) return false;
            if (subsystem == 2 || started)
            {
                member.GuiStarted = true;
                return true;
            }
            pid = next;
            created = ancestorCreated;
        }
        return false;
    }

    // Ends the held processes named: 'root', 'host', or a member's key
    // (never a GUI programme, nor what one started).
    static string Terminate(string id, string[] f, int from)
    {
        Pty pty = Find(id);
        if (pty == null) return "ok 0";
        var ended = new List<IntPtr>();
        for (int i = from; i < f.Length; i++)
        {
            Pin pin = null;
            bool member = false;
            if (f[i] == "root") pin = pty.Root;
            else if (f[i] == "host") pin = pty.Host;
            else
            {
                member = true;
                lock (pty) pty.Members.TryGetValue(f[i], out pin);
            }
            if (pin == null || !Running(pin.Handle)) continue;
            if (member && (SubsystemOf(pin) == 2 || pin.GuiStarted)) continue;
            if (TerminateProcess(pin.Handle, 1)) ended.Add(pin.Handle);
        }
        // TerminateProcess returns before the process has gone: wait a little.
        int deadline = Environment.TickCount + 500;
        foreach (var handle in ended)
        {
            int left = deadline - Environment.TickCount;
            if (left > 0) WaitForSingleObject(handle, (uint)left);
        }
        return "ok " + ended.Count;
    }

    static void Drop(Pty pty)
    {
        Close(pty.Root);
        Close(pty.Host);
        lock (pty)
        {
            foreach (var member in pty.Members.Values) Close(member);
            pty.Members.Clear();
        }
    }

    static string Release(string id)
    {
        Pty pty;
        lock (ptys)
        {
            if (!ptys.TryGetValue(id, out pty)) return "ok";
            ptys.Remove(id);
        }
        Drop(pty);
        return "ok";
    }

    // A console host a crashed daemon recorded, held while it is still that
    // process, and the PTY's root (rootPid 0: none recorded) while it is
    // still the one recorded, a process that daemon created then. Replies
    // with the host's creation and the root's (0: not held).
    static string Adopt(string id, int pid, long createdMs, int parent, int rootPid, long rootCreated)
    {
        var pty = new Pty();
        pty.From = createdMs - 1;
        pty.To = createdMs + 1;
        pty.Parent = parent;
        var table = Table();
        pty.Host = OpenHost(pid, pty, parent, table);
        if (pty.Host != null && rootPid > 0)
        {
            Pin root = Open(rootPid);
            Entry entry;
            if (root != null && Math.Abs(root.Created - rootCreated) <= 1 &&
                table.TryGetValue(rootPid, out entry) && (int)entry.Parent == parent && !IsHeadlessHost(root, entry))
            {
                root.Parent = parent;
                pty.Root = root;
            }
            else Close(root);
        }
        Put(id, pty);
        return pty.Host != null ? "ok " + pty.Host.Created + " " + (pty.Root != null ? pty.Root.Created : 0) : "gone";
    }

    // Holds 'pid', provided 'parent' created it between fromMs and toMs, as
    // the root, and the console of its own it was started in (as a hidden
    // child is, with CREATE_NO_WINDOW) as the host: the conhost.exe it
    // names, which it created itself. For the headless driver's CLI
    // (agents/headless/terminal-source.ts): that console stands for its
    // POSIX process group. Replies with the root's and the host's creation.
    static string Own(string id, int pid, long fromMs, long toMs, int parent)
    {
        var pty = new Pty();
        pty.From = fromMs;
        pty.To = toMs;
        pty.Parent = parent;
        string state = "gone";
        Pin root = Open(pid);
        if (root != null)
        {
            Entry entry;
            if (root.Created < fromMs || root.Created > toMs || !Table().TryGetValue(pid, out entry) ||
                (int)entry.Parent != parent)
            {
                state = "other";
                Close(root);
                root = null;
            }
            else
            {
                root.Parent = parent;
                state = "ok";
            }
        }
        pty.Root = root;
        if (root != null)
        {
            // Its console is created as it initialises: wait for it, unless it exits first.
            long named = 0;
            for (int waited = 0; waited <= 2000; waited += 5)
            {
                long host = ConsoleHost(root.Handle);
                if (host > 0) named = host;
                if (host != 0 || !Running(root.Handle)) break;
                Thread.Sleep(5);
            }
            Entry entry;
            if (named > 0 && named <= int.MaxValue && Table().TryGetValue((int)named, out entry) &&
                (int)entry.Parent == pid &&
                string.Equals(entry.Exe, "conhost.exe", StringComparison.OrdinalIgnoreCase))
            {
                // Held, the root's pid is its own: a conhost.exe naming it as
                // its parent, created after it, is the one it created. Held
                // in turn, the host is still the one the root names.
                Pin host = Open((int)named);
                if (host != null && host.Created >= root.Created &&
                    ConsoleHost(root.Handle) == host.Pid && !Assigned(host, pty))
                {
                    host.Parent = pid;
                    pty.Host = host;
                }
                else Close(host);
            }
        }
        Put(id, pty);
        return state + " " + (root != null ? root.Created : 0) + " " +
            (pty.Host != null ? pty.Host.Pid + " " + pty.Host.Created : "0 0");
    }

    // Holds each pid@created still running as created then, and says what it is.
    static string Classify(string id, string[] f, int from)
    {
        var pty = new Pty();
        var table = Table();
        var seen = new HashSet<string>();
        var reply = new StringBuilder("ok");
        for (int i = from; i < f.Length; i++)
        {
            var parts = f[i].Split('@');
            if (parts.Length != 2) continue;
            Pin pin = Open(int.Parse(parts[0]));
            if (pin == null) continue;
            if (Math.Abs(pin.Created - long.Parse(parts[1])) > 1 || !seen.Add(pin.Key))
            {
                Close(pin);
                continue;
            }
            Keep(pty, pin, table);
            reply.Append(' ').Append(pin.Pid).Append(':').Append(pin.Created).Append(':')
                .Append(SubsystemOf(pin)).Append(':').Append(ConsoleHost(pin.Handle));
        }
        Put(id, pty);
        return reply.ToString();
    }

    // The job the caller (this process's parent, `pid`) was started in, as
    // `ok <in a job> <kill on close> <breakaway allowed>` (1 or 0 each), or
    // `unknown` when that cannot be shown. Started detached, the helper is in
    // its caller's job, unless that job lets children leave silently (as
    // libuv's own job does): the helper then falls through to the first job
    // up the chain that forbids breaking away, or to none, and its own job
    // says nothing of the caller's. So the answer fails closed:
    //  - a caller in no job is in none (`ok 0 0 0`);
    //  - a helper in no job under a caller in one shows nothing (`unknown`);
    //  - a helper's job that kills on close is the caller's or one above it,
    //    and either ends the caller when it closes (`ok 1 1 b`);
    //  - a helper's job that allows breakaway, not silently, is not one a
    //    child falls through to, so it is the caller's own (`ok 1 0 1`);
    //  - any other job may be one above the caller's (`unknown`).
    // Only the helper's immediate job is read: a job above it that kills on
    // close is not seen. The helper's job is taken as inherited from the
    // caller's chain: one it was put in after it started (as libuv does to a
    // non-detached child, or test/helpers/job-host.cs) is read as if it were.
    // A job that will not say counts as one that kills on close.
    static string Job(int pid)
    {
        if (pid <= 4 || ParentOf(self, Table()) != pid) return "unknown";
        IntPtr caller = OpenProcess(QUERY_LIMITED, false, pid);
        if (caller == IntPtr.Zero) return "unknown";
        bool callerInJob;
        bool read = IsProcessInJob(caller, IntPtr.Zero, out callerInJob);
        CloseHandle(caller);
        if (!read) return "unknown";
        if (!callerInJob) return "ok 0 0 0";
        bool inJob;
        if (!IsProcessInJob(GetCurrentProcess(), IntPtr.Zero, out inJob) || !inJob) return "unknown";
        BasicLimits limits;
        if (!QueryInformationJobObject(IntPtr.Zero, JOB_BASIC_LIMITS, out limits, Marshal.SizeOf(typeof(BasicLimits)), IntPtr.Zero))
            return "ok 1 1 0";
        bool breakaway = (limits.LimitFlags & (BREAKAWAY_OK | SILENT_BREAKAWAY_OK)) != 0;
        if ((limits.LimitFlags & KILL_ON_JOB_CLOSE) != 0) return "ok 1 1 " + (breakaway ? 1 : 0);
        if ((limits.LimitFlags & BREAKAWAY_OK) != 0 && (limits.LimitFlags & SILENT_BREAKAWAY_OK) == 0) return "ok 1 0 1";
        return "unknown";
    }
}

// The process table as Windows' WMI provider reports it for Win32_Process,
// read through the Windows API in a few milliseconds rather than half a
// second (`processes`, read by sessions/migration/fast-processes.ts). One
// NtQuerySystemInformation snapshot gives every process's pid, parent pid,
// image name and creation time. The command line and the executable path
// come from the process's own memory, as WMI reads them: the command line
// from its process parameters and the path from the first module the loader
// lists, through a handle with query and memory read rights. Where Windows
// refuses that handle or that read, WMI reports neither, and nor does this.
// A row it cannot read for any other reason (the process exited, its pid
// was reused, a read failed partway) is kept and marked `"u":1`, so the
// caller can tell a doubtful table from a complete one.
public static class PuddleProcessTable
{
    [DllImport("ntdll.dll")]
    static extern int NtQuerySystemInformation(int infoClass, IntPtr info, int length, out int returned);
    [DllImport("ntdll.dll")]
    static extern int NtQueryInformationProcess(IntPtr process, int infoClass, IntPtr info, int length, out int returned);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool CloseHandle(IntPtr handle);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetProcessTimes(IntPtr process, out long created, out long exited, out long kernel, out long user);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool ReadProcessMemory(IntPtr process, IntPtr address, byte[] buffer, IntPtr size, out IntPtr read);

    const int SYSTEM_PROCESS_INFORMATION = 5, PROCESS_BASIC_INFORMATION = 0;
    const uint STATUS_INFO_LENGTH_MISMATCH = 0xC0000004;
    const uint QUERY_INFORMATION = 0x0400, VM_READ = 0x0010;
    const int ACCESS_DENIED = 5;
    const long UNIX_EPOCH = 116444736000000000L;
    // The same bound as the WMI worker's answer (windows-process-table.ts), in characters.
    const int MAX_ANSWER = 16 * 1024 * 1024;

    // How one row was read: in full, withheld by Windows (no command line and
    // no path, as WMI), or not known.
    enum Read { Full, Withheld, Unknown }

    public static string Reply()
    {
        // The layouts below are those of a 64-bit process (x64 and Arm64);
        // a 32-bit helper leaves the table to WMI.
        if (IntPtr.Size != 8) return "error platform";
        int size = 1 << 20;
        IntPtr buffer = IntPtr.Zero;
        try
        {
            for (int attempt = 0; ; attempt++)
            {
                buffer = Marshal.AllocHGlobal(size);
                int returned;
                int status = NtQuerySystemInformation(SYSTEM_PROCESS_INFORMATION, buffer, size, out returned);
                if (status == 0) break;
                Marshal.FreeHGlobal(buffer);
                buffer = IntPtr.Zero;
                if ((uint)status != STATUS_INFO_LENGTH_MISMATCH || attempt >= 8) return "error snapshot";
                size = Math.Max(size * 2, returned + 65536);
            }
            var json = new StringBuilder(256 * 1024);
            json.Append("ok [");
            int offset = 0;
            for (bool first = true; ; first = false)
            {
                IntPtr at = new IntPtr(buffer.ToInt64() + offset);
                // SYSTEM_PROCESS_INFORMATION on 64-bit Windows.
                int next = Marshal.ReadInt32(at, 0);
                long created = Marshal.ReadInt64(at, 32);
                int nameBytes = (ushort)Marshal.ReadInt16(at, 56);
                IntPtr nameBuffer = Marshal.ReadIntPtr(at, 64);
                long pid = Marshal.ReadIntPtr(at, 80).ToInt64();
                long parent = Marshal.ReadIntPtr(at, 88).ToInt64();
                // WMI's name for the idle process, which has no image name.
                string name = pid == 0 ? "System Idle Process"
                    : nameBuffer == IntPtr.Zero ? "" : Marshal.PtrToStringUni(nameBuffer, nameBytes / 2);
                string line = null, path = null;
                Read read = pid == 0 ? Read.Withheld : Detail((int)pid, created, out line, out path);
                if (!first) json.Append(',');
                json.Append("{\"p\":").Append(pid).Append(",\"q\":").Append(parent).Append(",\"n\":");
                Json(json, name);
                json.Append(",\"t\":");
                // A process Windows records no creation time for has none, as in WMI.
                if (created == 0) json.Append("null");
                else json.Append((created - UNIX_EPOCH) / 10000);
                json.Append(",\"c\":");
                if (line == null) json.Append("null"); else Json(json, line);
                json.Append(",\"e\":");
                if (path == null) json.Append("null"); else Json(json, path);
                if (read == Read.Unknown) json.Append(",\"u\":1");
                json.Append('}');
                if (json.Length > MAX_ANSWER) return "error size";
                if (next == 0) break;
                offset += next;
            }
            json.Append(']');
            return json.ToString();
        }
        finally
        {
            if (buffer != IntPtr.Zero) Marshal.FreeHGlobal(buffer);
        }
    }

    // The command line and the executable path of the process the snapshot
    // saw as `pid`, created at `created` (FILETIME).
    static Read Detail(int pid, long created, out string line, out string path)
    {
        line = null;
        path = null;
        IntPtr handle = OpenProcess(QUERY_INFORMATION | VM_READ, false, pid);
        if (handle == IntPtr.Zero)
            return Marshal.GetLastWin32Error() == ACCESS_DENIED ? Read.Withheld : Read.Unknown;
        try
        {
            long opened, exited, kernel, user;
            // Another process holding the pid by now is not the one the snapshot saw.
            if (!GetProcessTimes(handle, out opened, out exited, out kernel, out user) || opened != created)
                return Read.Unknown;
            long peb = PebAddress(handle);
            if (peb < 0) return Read.Unknown;
            // A process with no environment block (a minimal process) has neither.
            if (peb == 0) return Read.Withheld;
            int error;
            byte[] pointer = ReadAt(handle, peb + 0x20, 8, out error);
            if (pointer == null) return Failed(error);
            long parameters = BitConverter.ToInt64(pointer, 0);
            if (parameters == 0) return Read.Unknown;
            // RTL_USER_PROCESS_PARAMETERS: CommandLine at 0x70.
            byte[] block = ReadAt(handle, parameters + 0x70, 16, out error);
            if (block == null) return Failed(error);
            Read result = Text(handle, block, 0, out line);
            if (result != Read.Full) { line = null; return result; }
            result = LoaderPath(handle, peb, out path);
            if (result != Read.Full) { line = null; path = null; }
            return result;
        }
        finally { CloseHandle(handle); }
    }

    static Read Failed(int error)
    {
        return error == ACCESS_DENIED ? Read.Withheld : Read.Unknown;
    }

    // Its PEB's address, -1 when Windows will not say.
    static long PebAddress(IntPtr handle)
    {
        IntPtr basic = Marshal.AllocHGlobal(48);
        try
        {
            int returned;
            if (NtQueryInformationProcess(handle, PROCESS_BASIC_INFORMATION, basic, 48, out returned) != 0) return -1;
            return Marshal.ReadInt64(basic, 8);
        }
        finally { Marshal.FreeHGlobal(basic); }
    }

    // The main module's full name, from the head of the loader's
    // load-order list, as psapi's GetModuleFileNameEx reads it: null while
    // the list is empty (a process whose loader has not run yet).
    static Read LoaderPath(IntPtr handle, long peb, out string path)
    {
        path = null;
        int error;
        byte[] pointer = ReadAt(handle, peb + 0x18, 8, out error);
        if (pointer == null) return Failed(error);
        long ldr = BitConverter.ToInt64(pointer, 0);
        if (ldr == 0) return Read.Full;
        byte[] head = ReadAt(handle, ldr + 0x10, 8, out error);
        if (head == null) return Failed(error);
        long first = BitConverter.ToInt64(head, 0);
        if (first == 0 || first == ldr + 0x10) return Read.Full;
        // LDR_DATA_TABLE_ENTRY: FullDllName at 0x48.
        byte[] entry = ReadAt(handle, first + 0x48, 16, out error);
        if (entry == null) return Failed(error);
        return Text(handle, entry, 0, out path);
    }

    // A UNICODE_STRING at `at` in `block`, read from the process.
    static Read Text(IntPtr handle, byte[] block, int at, out string text)
    {
        text = null;
        int length = BitConverter.ToUInt16(block, at);
        long address = BitConverter.ToInt64(block, at + 8);
        if ((length & 1) != 0) return Read.Unknown;
        if (length == 0)
        {
            text = "";
            return Read.Full;
        }
        if (address == 0) return Read.Unknown;
        int error;
        byte[] bytes = ReadAt(handle, address, length, out error);
        if (bytes == null) return Failed(error);
        text = Encoding.Unicode.GetString(bytes);
        return Read.Full;
    }

    static byte[] ReadAt(IntPtr handle, long address, int size, out int error)
    {
        error = 0;
        var bytes = new byte[size];
        IntPtr read;
        if (ReadProcessMemory(handle, new IntPtr(address), bytes, new IntPtr(size), out read) && read.ToInt64() == size)
            return bytes;
        error = Marshal.GetLastWin32Error();
        return null;
    }

    // A JSON string. A lone surrogate becomes U+FFFD, as the WMI worker's
    // UTF-8 output turns it, so both tables carry the same text.
    static void Json(StringBuilder json, string text)
    {
        json.Append('"');
        for (int i = 0; i < text.Length; i++)
        {
            char c = text[i];
            if (char.IsHighSurrogate(c) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                json.Append(c).Append(text[++i]);
                continue;
            }
            if (char.IsSurrogate(c)) c = '\uFFFD';
            if (c == '"') json.Append("\\\"");
            else if (c == '\\') json.Append("\\\\");
            else if (c < 0x20 || c == 0x2028 || c == 0x2029) json.Append("\\u").Append(((int)c).ToString("x4"));
            else json.Append(c);
        }
        json.Append('"');
    }
}

public static class PuddleConptyHelper
{
    public static void Main()
    {
        PuddleConsoles.Serve();
    }
}
