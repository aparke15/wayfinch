// SPDX-License-Identifier: MPL-2.0
using System;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Runtime.InteropServices.ComTypes;
using System.Text;
using System.Threading;

namespace Wayfinch.Setup
{
    internal sealed class ShellLink
    {
        internal string Target = "";
        internal string Arguments = "";
        internal string Description = "";
        internal string Icon = "";
        internal int IconIndex;
        internal string AppId = "";
    }

    internal static class WindowsShellNative
    {
        private const int TextLength = 1024;

        // Reads the stored text and never resolves or repairs the link. Target is the path
        // Windows would open: variables count only in a link that is marked as expandable.
        internal static ShellLink ReadLink(string path)
        {
            ShellLink result = null;
            RunSta(delegate
            {
                object instance = new ShellLinkObject();
                try
                {
                    ((IPersistFile)instance).Load(path, 0x40); // STGM_READ | STGM_SHARE_DENY_NONE
                    IShellLink link = (IShellLink)instance;
                    ShellLink read = new ShellLink();
                    StringBuilder text = new StringBuilder(TextLength);
                    link.GetPath(text, text.Capacity, IntPtr.Zero, 4); // SLGP_RAWPATH
                    read.Target = text.ToString();
                    uint flags;
                    ((IShellLinkDataList)instance).GetFlags(out flags);
                    if ((flags & 0x200) != 0) // SLDF_HAS_EXP_SZ
                        read.Target = Environment.ExpandEnvironmentVariables(read.Target);
                    text = new StringBuilder(TextLength);
                    link.GetArguments(text, text.Capacity);
                    read.Arguments = text.ToString();
                    text = new StringBuilder(TextLength);
                    link.GetDescription(text, text.Capacity);
                    read.Description = text.ToString();
                    text = new StringBuilder(TextLength);
                    link.GetIconLocation(text, text.Capacity, out read.IconIndex);
                    read.Icon = text.ToString();
                    PropertyKey key = AppIdKey();
                    PropertyValue value;
                    ((IPropertyStore)instance).GetValue(ref key, out value);
                    try { if (value.Type == 31) read.AppId = Marshal.PtrToStringUni(value.Data); } // VT_LPWSTR
                    finally { PropVariantClear(ref value); }
                    result = read;
                }
                finally { Marshal.FinalReleaseComObject(instance); }
            });
            return result;
        }

        internal static void WriteLink(string path, ShellLink desired)
        {
            RunSta(delegate
            {
                object instance = new ShellLinkObject();
                try
                {
                    IShellLink link = (IShellLink)instance;
                    SetTarget(link, desired.Target);
                    link.SetArguments(desired.Arguments);
                    link.SetDescription(desired.Description);
                    link.SetIconLocation(desired.Icon, desired.IconIndex);
                    IPropertyStore properties = (IPropertyStore)instance;
                    PropertyKey key = AppIdKey();
                    PropertyValue value = new PropertyValue();
                    value.Type = 31;
                    value.Data = Marshal.StringToCoTaskMemUni(desired.AppId);
                    try { properties.SetValue(ref key, ref value); }
                    finally { PropVariantClear(ref value); }
                    properties.Commit();
                    ((IPersistFile)instance).Save(path, false);
                }
                finally { Marshal.FinalReleaseComObject(instance); }
            });
        }

        // SetPath expands variables, so a folder really named "%TEMP% x" would become a
        // different path. An item ID list always names the file itself.
        private static void SetTarget(IShellLink link, string target)
        {
            if (target.IndexOf('%') < 0) { link.SetPath(target); return; }
            IntPtr list;
            uint attributes;
            SHParseDisplayName(target, IntPtr.Zero, out list, 0, out attributes);
            try { link.SetIDList(list); }
            finally { Marshal.FreeCoTaskMem(list); }
        }

        // The ProgID Windows uses now for a URL scheme, or null if there is none.
        internal static string DefaultForScheme(string scheme)
        {
            string result = null;
            RunSta(delegate
            {
                object instance = new AssociationRegistrationObject();
                try
                {
                    string found;
                    // AT_URLPROTOCOL, AL_EFFECTIVE
                    if (((IAssociationRegistration)instance).QueryCurrentDefault(scheme, 1, 1, out found) >= 0)
                        result = found;
                }
                finally { Marshal.FinalReleaseComObject(instance); }
            });
            return result;
        }

        internal static void NotifyAssociations()
        {
            SHChangeNotify(0x08000000, 0, IntPtr.Zero, IntPtr.Zero); // SHCNE_ASSOCCHANGED, SHCNF_IDLIST
        }

        // These objects need an STA. Deployment may run on a worker thread.
        private static void RunSta(ThreadStart action)
        {
            if (Thread.CurrentThread.GetApartmentState() == ApartmentState.STA) { action(); return; }
            ExceptionDispatchInfo failure = null;
            Thread thread = new Thread(delegate()
            {
                try { action(); }
                catch (Exception error) { failure = ExceptionDispatchInfo.Capture(error); }
            });
            thread.SetApartmentState(ApartmentState.STA);
            thread.IsBackground = true;
            thread.Start();
            thread.Join();
            if (failure != null) failure.Throw();
        }

        // PKEY_AppUserModel_ID
        private static PropertyKey AppIdKey()
        {
            PropertyKey key = new PropertyKey();
            key.Format = new Guid("9f4c2855-9f79-4b39-a8d0-e1d42de1d5f3");
            key.Id = 5;
            return key;
        }

        [StructLayout(LayoutKind.Sequential, Pack = 4)]
        private struct PropertyKey { public Guid Format; public uint Id; }

        [StructLayout(LayoutKind.Sequential)]
        private struct PropertyValue
        {
            public ushort Type;
            private ushort reserved1, reserved2, reserved3;
            public IntPtr Data;
            private IntPtr extra;
        }

        [ComImport, Guid("00021401-0000-0000-c000-000000000046")]
        private class ShellLinkObject { }

        [ComImport, Guid("591209c7-767b-42b2-9fba-44ee4615f2c7")]
        private class AssociationRegistrationObject { }

        [ComImport, Guid("000214f9-0000-0000-c000-000000000046"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellLink
        {
            void GetPath([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int length, IntPtr data, uint flags);
            void GetIDList(out IntPtr list);
            void SetIDList(IntPtr list);
            void GetDescription([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int length);
            void SetDescription([MarshalAs(UnmanagedType.LPWStr)] string text);
            void GetWorkingDirectory([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int length);
            void SetWorkingDirectory([MarshalAs(UnmanagedType.LPWStr)] string text);
            void GetArguments([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int length);
            void SetArguments([MarshalAs(UnmanagedType.LPWStr)] string text);
            void GetHotkey(out short key);
            void SetHotkey(short key);
            void GetShowCmd(out int command);
            void SetShowCmd(int command);
            void GetIconLocation([Out, MarshalAs(UnmanagedType.LPWStr)] StringBuilder text, int length, out int index);
            void SetIconLocation([MarshalAs(UnmanagedType.LPWStr)] string text, int index);
            void SetRelativePath([MarshalAs(UnmanagedType.LPWStr)] string text, uint reserved);
            void Resolve(IntPtr window, uint flags);
            void SetPath([MarshalAs(UnmanagedType.LPWStr)] string text);
        }

        [ComImport, Guid("45e2b4ae-b1c3-11d0-b92f-00a0c90312e1"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IShellLinkDataList
        {
            void AddDataBlock(IntPtr block);
            void CopyDataBlock(uint signature, out IntPtr block);
            void RemoveDataBlock(uint signature);
            void GetFlags(out uint flags);
            void SetFlags(uint flags);
        }

        [ComImport, Guid("886d8eeb-8cf2-4446-8d02-cdba1dbdcf99"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IPropertyStore
        {
            void GetCount(out uint count);
            void GetAt(uint index, out PropertyKey key);
            void GetValue(ref PropertyKey key, out PropertyValue value);
            void SetValue(ref PropertyKey key, ref PropertyValue value);
            void Commit();
        }

        // Only the query is declared. The interface's methods that change defaults are left out.
        [ComImport, Guid("4e530b0a-e611-4c77-a3ac-9031d022281b"), InterfaceType(ComInterfaceType.InterfaceIsIUnknown)]
        private interface IAssociationRegistration
        {
            [PreserveSig]
            int QueryCurrentDefault([MarshalAs(UnmanagedType.LPWStr)] string query, int type, int level,
                                    [MarshalAs(UnmanagedType.LPWStr)] out string progId);
        }

        [DllImport("ole32.dll")]
        private static extern int PropVariantClear(ref PropertyValue value);

        [DllImport("shell32.dll", CharSet = CharSet.Unicode, PreserveSig = false)]
        private static extern void SHParseDisplayName(string name, IntPtr context, out IntPtr list, uint wanted,
                                                      out uint attributes);

        [DllImport("shell32.dll")]
        private static extern void SHChangeNotify(int change, uint flags, IntPtr first, IntPtr second);
    }
}
