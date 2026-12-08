// A test stand-in for a process started inside a job object, for
// conpty-helper-exe.test.ts. Compiled by csc into the test's temporary
// directory. It starts the program it is given with its own standard input
// and output, so that whoever started it speaks to that program through it,
// and exits with that program's exit code:
//
//   job-host.exe kill-on-close <program> [args...]   in a new job that kills on close
//   job-host.exe breakaway-ok <program> [args...]    in a new job that allows breakaway
//   job-host.exe outside <program> [args...]         broken away from every job; exit
//                                                    code 3 when a job forbids that
//
// Each argument after the program is passed on quoted (none may hold a quote).
//
// The job's handle closes with this process, so a program in a job that
// kills on close ends with it.
using System;
using System.Runtime.InteropServices;

public static class JobHost
{
    [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
    struct StartupInfo
    {
        public int Size;
        public string Reserved, Desktop, Title;
        public int X, Y, XSize, YSize, XCountChars, YCountChars, FillAttribute, Flags;
        public short ShowWindow, Reserved2;
        public IntPtr Reserved3, StdInput, StdOutput, StdError;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProcessInformation
    {
        public IntPtr Process, Thread;
        public int ProcessId, ThreadId;
    }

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

    [StructLayout(LayoutKind.Sequential)]
    struct IoCounters
    {
        public ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ExtendedLimits
    {
        public BasicLimits Basic;
        public IoCounters Io;
        public UIntPtr ProcessMemoryLimit, JobMemoryLimit, PeakProcessMemoryUsed, PeakJobMemoryUsed;
    }

    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern bool CreateProcessW(string application, string commandLine, IntPtr processAttributes,
        IntPtr threadAttributes, bool inheritHandles, uint flags, IntPtr environment, string directory,
        ref StartupInfo startup, out ProcessInformation information);
    [DllImport("kernel32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
    static extern IntPtr CreateJobObjectW(IntPtr attributes, string name);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool SetInformationJobObject(IntPtr job, int infoClass, ref ExtendedLimits info, int length);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint ResumeThread(IntPtr thread);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern uint WaitForSingleObject(IntPtr handle, uint ms);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool GetExitCodeProcess(IntPtr process, out uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern bool TerminateProcess(IntPtr process, uint code);
    [DllImport("kernel32.dll", SetLastError = true)]
    static extern IntPtr GetStdHandle(int which);

    const uint CREATE_SUSPENDED = 0x4, CREATE_BREAKAWAY_FROM_JOB = 0x01000000;
    const int STARTF_USESTDHANDLES = 0x100, EXTENDED_LIMITS = 9;
    const uint KILL_ON_JOB_CLOSE = 0x2000, BREAKAWAY_OK = 0x800;

    public static int Main(string[] args)
    {
        if (args.Length < 2) return Fail(2, "usage: job-host <kill-on-close|breakaway-ok|outside> <program> [args...]");
        string mode = args[0];
        IntPtr job = IntPtr.Zero;
        if (mode == "kill-on-close" || mode == "breakaway-ok")
        {
            job = CreateJobObjectW(IntPtr.Zero, null);
            if (job == IntPtr.Zero) return Fail(4, "CreateJobObject failed: " + Marshal.GetLastWin32Error());
            var limits = new ExtendedLimits();
            limits.Basic.LimitFlags = mode == "kill-on-close" ? KILL_ON_JOB_CLOSE : BREAKAWAY_OK;
            if (!SetInformationJobObject(job, EXTENDED_LIMITS, ref limits, Marshal.SizeOf(typeof(ExtendedLimits))))
                return Fail(4, "SetInformationJobObject failed: " + Marshal.GetLastWin32Error());
        }
        else if (mode != "outside") return Fail(2, "unknown mode " + mode);

        var startup = new StartupInfo();
        startup.Size = Marshal.SizeOf(typeof(StartupInfo));
        startup.Flags = STARTF_USESTDHANDLES;
        startup.StdInput = GetStdHandle(-10);
        startup.StdOutput = GetStdHandle(-11);
        startup.StdError = GetStdHandle(-12);
        uint flags = CREATE_SUSPENDED | (mode == "outside" ? CREATE_BREAKAWAY_FROM_JOB : 0);
        ProcessInformation started;
        var line = new System.Text.StringBuilder();
        for (int i = 1; i < args.Length; i++) line.Append(i > 1 ? " " : "").Append('"').Append(args[i]).Append('"');
        if (!CreateProcessW(args[1], line.ToString(), IntPtr.Zero, IntPtr.Zero, true, flags,
            IntPtr.Zero, null, ref startup, out started))
        {
            int error = Marshal.GetLastWin32Error();
            // ERROR_ACCESS_DENIED: a job this process is in forbids breaking away.
            return Fail(mode == "outside" && error == 5 ? 3 : 4, "CreateProcess failed: " + error);
        }
        if (job != IntPtr.Zero && !AssignProcessToJobObject(job, started.Process))
        {
            int error = Marshal.GetLastWin32Error();
            TerminateProcess(started.Process, 1);
            return Fail(4, "AssignProcessToJobObject failed: " + error);
        }
        ResumeThread(started.Thread);
        WaitForSingleObject(started.Process, 0xFFFFFFFF);
        uint code;
        GetExitCodeProcess(started.Process, out code);
        return (int)code;
    }

    static int Fail(int code, string message)
    {
        Console.Error.WriteLine("job-host: " + message);
        return code;
    }
}
