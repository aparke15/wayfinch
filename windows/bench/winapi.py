# SPDX-License-Identifier: MPL-2.0
"""The few Windows calls the benchmark needs. Reads counters, changes no settings."""

import ctypes
from ctypes import wintypes
import os
from pathlib import Path
import time
import winreg

kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
user32 = ctypes.WinDLL("user32", use_last_error=True)
pdh = ctypes.WinDLL("pdh")

QUERY_LIMITED = 0x1000
TICKS = 10_000  # FILETIME units in a millisecond
COMPILERS = {"clang-cl.exe", "clang.exe", "clang++.exe", "lld-link.exe", "ninja.exe", "siso.exe", "rustc.exe",
             "cl.exe", "link.exe", "midl.exe", "cargo.exe"}


class BasicLimits(ctypes.Structure):
    _fields_ = [("PerProcessUserTimeLimit", ctypes.c_int64), ("PerJobUserTimeLimit", ctypes.c_int64),
                ("LimitFlags", wintypes.DWORD), ("MinimumWorkingSetSize", ctypes.c_size_t),
                ("MaximumWorkingSetSize", ctypes.c_size_t), ("ActiveProcessLimit", wintypes.DWORD),
                ("Affinity", ctypes.c_size_t), ("PriorityClass", wintypes.DWORD), ("SchedulingClass", wintypes.DWORD)]


class ExtendedLimits(ctypes.Structure):
    _fields_ = [("Basic", BasicLimits), ("Io", ctypes.c_uint64 * 6), ("ProcessMemoryLimit", ctypes.c_size_t),
                ("JobMemoryLimit", ctypes.c_size_t), ("PeakProcessMemoryUsed", ctypes.c_size_t),
                ("PeakJobMemoryUsed", ctypes.c_size_t)]


class Accounting(ctypes.Structure):
    _fields_ = [("TotalUserTime", ctypes.c_int64), ("TotalKernelTime", ctypes.c_int64),
                ("ThisPeriodTotalUserTime", ctypes.c_int64), ("ThisPeriodTotalKernelTime", ctypes.c_int64),
                ("TotalPageFaultCount", wintypes.DWORD), ("TotalProcesses", wintypes.DWORD),
                ("ActiveProcesses", wintypes.DWORD), ("TotalTerminatedProcesses", wintypes.DWORD)]


class ProcessIds(ctypes.Structure):
    _fields_ = [("Assigned", wintypes.DWORD), ("Listed", wintypes.DWORD), ("Ids", ctypes.c_size_t * 1024)]


class Memory(ctypes.Structure):  # PROCESS_MEMORY_COUNTERS_EX2, Windows 10 22H2 and later
    _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                *((name, ctypes.c_size_t) for name in (
                    "PeakWorkingSetSize", "WorkingSetSize", "QuotaPeakPagedPoolUsage", "QuotaPagedPoolUsage",
                    "QuotaPeakNonPagedPoolUsage", "QuotaNonPagedPoolUsage", "PagefileUsage", "PeakPagefileUsage",
                    "PrivateUsage", "PrivateWorkingSetSize")),
                ("SharedCommitUsage", ctypes.c_uint64)]


class MemoryStatus(ctypes.Structure):
    _fields_ = [("dwLength", wintypes.DWORD), ("dwMemoryLoad", wintypes.DWORD),
                *((name, ctypes.c_uint64) for name in ("TotalPhys", "AvailPhys", "TotalPage", "AvailPage",
                                                       "TotalVirtual", "AvailVirtual", "AvailExtended"))]


class ProcessEntry(ctypes.Structure):
    _fields_ = [("dwSize", wintypes.DWORD), ("cntUsage", wintypes.DWORD), ("th32ProcessID", wintypes.DWORD),
                ("th32DefaultHeapID", ctypes.c_size_t), ("th32ModuleID", wintypes.DWORD),
                ("cntThreads", wintypes.DWORD), ("th32ParentProcessID", wintypes.DWORD),
                ("pcPriClassBase", wintypes.LONG), ("dwFlags", wintypes.DWORD),
                ("szExeFile", wintypes.WCHAR * 260)]


class LastInput(ctypes.Structure):
    _fields_ = [("cbSize", wintypes.UINT), ("dwTime", wintypes.DWORD)]


class PowerStatus(ctypes.Structure):
    _fields_ = [("ACLineStatus", ctypes.c_ubyte), ("BatteryFlag", ctypes.c_ubyte),
                ("BatteryLifePercent", ctypes.c_ubyte), ("SystemStatusFlag", ctypes.c_ubyte),
                ("BatteryLifeTime", wintypes.DWORD), ("BatteryFullLifeTime", wintypes.DWORD)]


class CounterValue(ctypes.Structure):
    _fields_ = [("CStatus", wintypes.DWORD), ("doubleValue", ctypes.c_double)]


def declare(library, name, result, *arguments):
    function = getattr(library, name)
    function.restype, function.argtypes = result, arguments
    return function


HANDLE, DWORD, BOOL, POINTER = wintypes.HANDLE, wintypes.DWORD, wintypes.BOOL, ctypes.POINTER
CreateJobObject = declare(kernel32, "CreateJobObjectW", HANDLE, ctypes.c_void_p, wintypes.LPCWSTR)
SetInformationJobObject = declare(kernel32, "SetInformationJobObject", BOOL, HANDLE, ctypes.c_int, ctypes.c_void_p, DWORD)
QueryInformationJobObject = declare(kernel32, "QueryInformationJobObject", BOOL, HANDLE, ctypes.c_int, ctypes.c_void_p,
                                    DWORD, ctypes.c_void_p)
AssignProcessToJobObject = declare(kernel32, "AssignProcessToJobObject", BOOL, HANDLE, HANDLE)
CloseHandle = declare(kernel32, "CloseHandle", BOOL, HANDLE)
OpenProcess = declare(kernel32, "OpenProcess", HANDLE, DWORD, BOOL, DWORD)
GetProcessMemoryInfo = declare(kernel32, "K32GetProcessMemoryInfo", BOOL, HANDLE, ctypes.c_void_p, DWORD)
QueryProcessCycleTime = declare(kernel32, "QueryProcessCycleTime", BOOL, HANDLE, POINTER(ctypes.c_uint64))
EnumProcessModules = declare(kernel32, "K32EnumProcessModules", BOOL, HANDLE, ctypes.c_void_p, DWORD, POINTER(DWORD))
GetModuleFileNameEx = declare(kernel32, "K32GetModuleFileNameExW", DWORD, HANDLE, HANDLE, wintypes.LPWSTR, DWORD)
CreateFile = declare(kernel32, "CreateFileW", HANDLE, wintypes.LPCWSTR, DWORD, DWORD, ctypes.c_void_p, DWORD, DWORD, HANDLE)
GetFileTime = declare(kernel32, "GetFileTime", BOOL, HANDLE, *[POINTER(wintypes.FILETIME)] * 3)
SetFileTime = declare(kernel32, "SetFileTime", BOOL, HANDLE, *[POINTER(wintypes.FILETIME)] * 3)
GetSystemTimes = declare(kernel32, "GetSystemTimes", BOOL, *[POINTER(ctypes.c_int64)] * 3)
GlobalMemoryStatusEx = declare(kernel32, "GlobalMemoryStatusEx", BOOL, ctypes.c_void_p)
CreateSnapshot = declare(kernel32, "CreateToolhelp32Snapshot", HANDLE, DWORD, DWORD)
ProcessFirst = declare(kernel32, "Process32FirstW", BOOL, HANDLE, ctypes.c_void_p)
ProcessNext = declare(kernel32, "Process32NextW", BOOL, HANDLE, ctypes.c_void_p)
DeviceIoControl = declare(kernel32, "DeviceIoControl", BOOL, HANDLE, DWORD, ctypes.c_void_p, DWORD, ctypes.c_void_p, DWORD,
                          POINTER(DWORD), ctypes.c_void_p)
GetVolumeInformation = declare(kernel32, "GetVolumeInformationW", BOOL, wintypes.LPCWSTR, ctypes.c_void_p, DWORD,
                               ctypes.c_void_p, ctypes.c_void_p, ctypes.c_void_p, wintypes.LPWSTR, DWORD)
GetTickCount = declare(kernel32, "GetTickCount", DWORD)
GetSystemPowerStatus = declare(kernel32, "GetSystemPowerStatus", BOOL, ctypes.c_void_p)
GetForegroundWindow = declare(user32, "GetForegroundWindow", HANDLE)
GetWindowThreadProcessId = declare(user32, "GetWindowThreadProcessId", DWORD, HANDLE, POINTER(DWORD))
GetLastInputInfo = declare(user32, "GetLastInputInfo", BOOL, ctypes.c_void_p)
PdhOpenQuery = declare(pdh, "PdhOpenQueryW", wintypes.LONG, wintypes.LPCWSTR, ctypes.c_size_t, POINTER(HANDLE))
PdhAddCounter = declare(pdh, "PdhAddEnglishCounterW", wintypes.LONG, HANDLE, wintypes.LPCWSTR, ctypes.c_size_t, POINTER(HANDLE))
PdhCollect = declare(pdh, "PdhCollectQueryData", wintypes.LONG, HANDLE)
PdhValue = declare(pdh, "PdhGetFormattedCounterValue", wintypes.LONG, HANDLE, DWORD, ctypes.c_void_p, ctypes.c_void_p)
PdhClose = declare(pdh, "PdhCloseQuery", wintypes.LONG, HANDLE)


def check(result):
    if not result:
        raise ctypes.WinError(ctypes.get_last_error())
    return result


class Job:
    """Hold one browser and everything it starts. Closing the job ends them all."""

    def __init__(self):
        self.handle = check(CreateJobObject(None, None))
        limits = ExtendedLimits()
        limits.Basic.LimitFlags = 0x2000  # kill on close
        check(SetInformationJobObject(self.handle, 9, ctypes.byref(limits), ctypes.sizeof(limits)))

    def add(self, process_handle):
        check(AssignProcessToJobObject(self.handle, int(process_handle)))

    def _query(self, kind, value):
        check(QueryInformationJobObject(self.handle, kind, ctypes.byref(value), ctypes.sizeof(value), None))
        return value

    def pids(self):
        listed = self._query(3, ProcessIds())
        return list(listed.Ids[:listed.Listed])

    def cpu_ms(self):
        """CPU time of live and finished processes. Windows updates it in coarse ticks."""
        used = self._query(1, Accounting())
        return (used.TotalUserTime + used.TotalKernelTime) / TICKS

    def processes_started(self):
        return self._query(1, Accounting()).TotalProcesses

    def close(self):
        if self.handle:
            CloseHandle(self.handle)
            self.handle = None


class _Process:
    def __init__(self, pid, access=QUERY_LIMITED):
        self.pid, self.access = pid, access

    def __enter__(self):
        self.handle = check(OpenProcess(self.access, False, self.pid))
        return self.handle

    def __exit__(self, *_):
        CloseHandle(self.handle)


def memory(pid):
    """Return private commit and private working set in bytes."""
    with _Process(pid) as handle:
        value = Memory()
        value.cb = ctypes.sizeof(value)
        check(GetProcessMemoryInfo(handle, ctypes.byref(value), value.cb))
        return value.PrivateUsage, value.PrivateWorkingSetSize


def cycles(pid):
    with _Process(pid) as handle:
        value = ctypes.c_uint64()
        check(QueryProcessCycleTime(handle, ctypes.byref(value)))
        return value.value


def modules(pid):
    """List module paths loaded in a process of the same user."""
    with _Process(pid, 0x0410) as handle:  # query information and read
        found = (HANDLE * 4096)()
        needed = DWORD()
        check(EnumProcessModules(handle, found, ctypes.sizeof(found), ctypes.byref(needed)))
        names = []
        for module in found[:needed.value // ctypes.sizeof(HANDLE)]:
            name = ctypes.create_unicode_buffer(1024)
            if GetModuleFileNameEx(handle, module, name, len(name)):
                names.append(name.value)
        return names


def cycles_per_ms():
    """Calibrate process cycle time against the clock on this processor."""
    own = os.getpid()
    best = 0
    for _ in range(3):
        started, before = time.perf_counter(), cycles(own)
        while time.perf_counter() - started < 0.1:
            pass
        # The busiest try had the fewest interruptions.
        best = max(best, (cycles(own) - before) / ((time.perf_counter() - started) * 1000))
    return best


def evict(path):
    """Drop one closed file from the Windows file cache, as Chromium's cold start tests do.

    Opening it unbuffered and rewriting its existing times makes Windows discard
    the cached pages. The contents and times stay the same.
    """
    handle = CreateFile("\\\\?\\" + str(path), 0xC0000000, 0, None, 3, 0x20000000, None)
    if handle in (None, ctypes.c_void_p(-1).value):
        return False
    try:
        times = [wintypes.FILETIME() for _ in range(3)]
        check(GetFileTime(handle, *map(ctypes.byref, times)))
        check(SetFileTime(handle, *map(ctypes.byref, times)))
        return True
    finally:
        CloseHandle(handle)


def system_busy_ms():
    idle, kernel, user = (ctypes.c_int64() for _ in range(3))
    check(GetSystemTimes(ctypes.byref(idle), ctypes.byref(kernel), ctypes.byref(user)))
    return (kernel.value + user.value - idle.value) / TICKS  # kernel time includes idle


def memory_status():
    value = MemoryStatus()
    value.dwLength = ctypes.sizeof(value)
    check(GlobalMemoryStatusEx(ctypes.byref(value)))
    return value


def compilers():
    """Count running compiler and linker processes. No other process is named or kept."""
    snapshot = CreateSnapshot(2, 0)
    entry = ProcessEntry()
    entry.dwSize = ctypes.sizeof(entry)
    count, more = 0, ProcessFirst(snapshot, ctypes.byref(entry))
    while more:
        count += entry.szExeFile.lower() in COMPILERS
        more = ProcessNext(snapshot, ctypes.byref(entry))
    CloseHandle(snapshot)
    return count


def input_idle_s():
    value = LastInput()
    value.cbSize = ctypes.sizeof(value)
    check(GetLastInputInfo(ctypes.byref(value)))
    return ((GetTickCount() - value.dwTime) & 0xFFFFFFFF) / 1000


def foreground_pid():
    """Return None when no window has focus, for example on a locked session."""
    window = GetForegroundWindow()
    pid = DWORD()
    return pid.value if window and GetWindowThreadProcessId(window, ctypes.byref(pid)) else None


class DiskRate:
    """Bytes per second across all physical disks between start and stop."""

    def __init__(self):
        self.query, self.counter = HANDLE(), HANDLE()
        self.ready = (PdhOpenQuery(None, 0, ctypes.byref(self.query)) == 0 and
                      PdhAddCounter(self.query, r"\PhysicalDisk(_Total)\Disk Bytes/sec", 0, ctypes.byref(self.counter)) == 0
                      and PdhCollect(self.query) == 0)

    def stop(self):
        value = CounterValue()
        ready = (self.ready and PdhCollect(self.query) == 0 and
                 PdhValue(self.counter, 0x200, None, ctypes.byref(value)) == 0)
        PdhClose(self.query)
        return value.doubleValue if ready else None


def registry(path, name):
    with winreg.OpenKey(winreg.HKEY_LOCAL_MACHINE, path) as key:
        return winreg.QueryValueEx(key, name)[0]


def drive_model(drive):
    """Return the product name of the disk behind a drive such as "C:". The serial number is not read."""
    handle = CreateFile("\\\\.\\" + drive, 0, 3, None, 3, 0, None)
    if handle in (None, ctypes.c_void_p(-1).value):
        return "unknown"
    try:
        query, reply, size = (DWORD * 3)(0, 0, 0), ctypes.create_string_buffer(4096), DWORD()
        if not DeviceIoControl(handle, 0x2D1400, query, 12, reply, len(reply), ctypes.byref(size), None):
            return "unknown"
        offset = int.from_bytes(reply.raw[16:20], "little")  # STORAGE_DEVICE_DESCRIPTOR.ProductIdOffset
        name = reply.raw[offset:].split(b"\0")[0] if 0 < offset < size.value else b""
        return name.decode("ascii", "replace").strip() or "unknown"
    finally:
        CloseHandle(handle)


def location(folder):
    """Describe where a folder lives without its path. Start times depend on this."""
    folder = Path(folder).resolve()
    kind = ctypes.create_unicode_buffer(64)
    known = GetVolumeInformation(folder.anchor, None, 0, None, None, None, kind, len(kind))
    return {
        "drive": "system" if folder.drive.lower() == os.environ["SystemDrive"].lower() else "other",
        "drive_model": drive_model(folder.drive),
        "file_system": kind.value if known else "unknown",
        "in_user_profile": folder.is_relative_to(Path.home().resolve()),
    }


def machine():
    """Describe the hardware without a host name, user name or serial number."""
    power = PowerStatus()
    check(GetSystemPowerStatus(ctypes.byref(power)))
    windows = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion"
    return {
        "processor": registry(r"HARDWARE\DESCRIPTION\System\CentralProcessor\0", "ProcessorNameString").strip(),
        "logical_processors": os.cpu_count(),
        "memory_gb": round(memory_status().TotalPhys / 2**30),
        "windows_build": f'{registry(windows, "CurrentBuildNumber")}.{registry(windows, "UBR")}',
        "display": f"{user32.GetSystemMetrics(0)}x{user32.GetSystemMetrics(1)}",
        "power": {0: "battery", 1: "mains"}.get(power.ACLineStatus, "unknown"),
    }
