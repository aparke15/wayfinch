// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using Microsoft.Win32.SafeHandles;

namespace Wayfinch.Setup
{
    // Gives the browser's sandboxed utilities read and execute access to the
    // runtime, and to nothing else.
    internal static class RuntimeAccess
    {
        // Keep in sync with INSTALL_CAPABILITIES in windows/packages.py:
        // chromeInstallFiles and lpacChromeInstallFiles.
        private static readonly SecurityIdentifier[] Capabilities =
        {
            new SecurityIdentifier("S-1-15-3-1024-3424233489-972189580-2057154623-747635277-1604371224-316187997-3786583170-1043257646"),
            new SecurityIdentifier("S-1-15-3-1024-2302894289-466761758-1166120688-1039016420-2430351297-4240214049-4028510897-3317428798")
        };

        // What icacls calls (RX): FILE_GENERIC_READ | FILE_GENERIC_EXECUTE.
        private const FileSystemRights ReadExecute = FileSystemRights.ReadAndExecute | FileSystemRights.Synchronize;
        private const int GenericReadExecute = unchecked((int)0xA0000000);
        private const AceFlags Inheritable = AceFlags.ObjectInherit | AceFlags.ContainerInherit;

        private const uint ListDirectory = 0x1;
        private const uint ReadAttributes = 0x80;
        private const uint ReadControl = 0x20000;
        private const uint WriteDac = 0x40000;
        private const uint OpenExisting = 3;
        private const uint BackupSemantics = 0x02000000;
        private const uint OpenReparsePoint = 0x00200000;

        internal static void Grant(string browserDir)
        {
            string root = Normalize(browserDir);
            // The rules are changed through this handle, not by name. While it
            // is open the directory and its ancestors cannot be renamed.
            using (SafeFileHandle handle = OpenRoot(root, WriteDac))
            {
                foreach (string entry in Directory.EnumerateFileSystemEntries(root))
                    throw new IOException("Refusing to configure a browser directory that is not empty: " + root);

                Acl acl = new Acl(true, handle);
                RefuseSandboxWrites(acl, root);
                foreach (CommonAce ace in acl.Entries())
                {
                    if (Array.IndexOf(Capabilities, ace.SecurityIdentifier) >= 0 && !ace.IsInherited)
                        throw new IOException("Refusing to configure a browser directory that is not new: " + root);
                }
                foreach (SecurityIdentifier sid in Capabilities)
                    acl.AllowReadExecute(sid);
                acl.Save(handle);
                Check(new Acl(true, handle), root, true, true);
            }
        }

        // Checks the directory and everything in it, whatever the file type.
        internal static void Verify(string browserDir)
        {
            string root = Normalize(browserDir);
            using (SafeFileHandle handle = OpenRoot(root, 0))
            {
                Check(new Acl(true, handle), root, true, true);
                VerifyChildren(root);
            }
        }

        private static void VerifyChildren(string directory)
        {
            foreach (string path in Directory.EnumerateFileSystemEntries(directory))
            {
                bool isDirectory;
                using (SafeFileHandle handle = Open(path, ReadControl | ReadAttributes, out isDirectory))
                {
                    Check(new Acl(isDirectory, handle), path, isDirectory, false);
                    if (isDirectory) VerifyChildren(path);
                }
            }
        }

        private static void Check(Acl acl, string path, bool isDirectory, bool isRoot)
        {
            RefuseSandboxWrites(acl, path);
            foreach (SecurityIdentifier sid in Capabilities)
            {
                bool found = false;
                foreach (CommonAce ace in acl.Entries())
                {
                    if (ace.SecurityIdentifier != sid) continue;
                    // The rule belongs to the browser directory. Everything
                    // below must inherit it instead of carrying its own.
                    if (ace.AceQualifier != AceQualifier.AccessAllowed || ace.IsCallback ||
                        ace.AccessMask != (int)ReadExecute ||
                        (ace.AceFlags & ~AceFlags.Inherited) != (isDirectory ? Inheritable : AceFlags.None) ||
                        (!isRoot && !ace.IsInherited))
                        throw new IOException("Unexpected Windows sandbox access rule on " + path);
                    if (ace.IsInherited != isRoot) found = true;
                }
                if (!found)
                    throw new IOException("Missing Windows sandbox read and execute access on " + path);
            }
        }

        // No AppContainer or capability may modify the runtime, including one
        // that a parent directory lets in.
        private static void RefuseSandboxWrites(Acl acl, string path)
        {
            foreach (CommonAce ace in acl.Entries())
            {
                string sid = ace.SecurityIdentifier.Value;
                if (ace.AceQualifier == AceQualifier.AccessAllowed &&
                    (sid.StartsWith("S-1-15-2-", StringComparison.Ordinal) ||
                     sid.StartsWith("S-1-15-3-", StringComparison.Ordinal)) &&
                    (ace.AccessMask & ~((int)ReadExecute | GenericReadExecute)) != 0)
                    throw new IOException("Sandboxed apps have more than read and execute access to " + path);
            }
        }

        private static string Normalize(string path)
        {
            if (path == null) throw new ArgumentNullException("browserDir");
            if (path.Length < 4 || path[1] != ':' || (path[2] != '\\' && path[2] != '/') ||
                !((path[0] >= 'A' && path[0] <= 'Z') || (path[0] >= 'a' && path[0] <= 'z')))
                throw new ArgumentException("The browser directory must be a full path on a local drive", "browserDir");
            string full = Path.GetFullPath(path).TrimEnd('\\');
            if (full.Length < 4)
                throw new ArgumentException("The browser directory cannot be a whole drive", "browserDir");
            if (new DriveInfo(full.Substring(0, 3)).DriveType == DriveType.Network)
                throw new ArgumentException("The browser directory cannot be on a network drive", "browserDir");
            return full;
        }

        private static SafeFileHandle OpenRoot(string root, uint access)
        {
            bool isDirectory;
            SafeFileHandle handle = Open(root, access | ListDirectory | ReadControl | ReadAttributes, out isDirectory);
            try
            {
                if (!isDirectory) throw new IOException("Not a directory: " + root);
                for (string parent = Path.GetDirectoryName(root); parent != null && parent.Length > 3;
                     parent = Path.GetDirectoryName(parent))
                {
                    if ((File.GetAttributes(parent) & FileAttributes.ReparsePoint) != 0)
                        throw new IOException("Refusing a redirected directory: " + parent);
                }
                return handle;
            }
            catch
            {
                handle.Dispose();
                throw;
            }
        }

        // Opens a link itself, never its target, and then refuses it.
        private static SafeFileHandle Open(string path, uint access, out bool isDirectory)
        {
            SafeFileHandle handle = CreateFile(@"\\?\" + path, access, FileShare.Read | FileShare.Write,
                IntPtr.Zero, OpenExisting, BackupSemantics | OpenReparsePoint, IntPtr.Zero);
            try
            {
                FileInformation information = new FileInformation();
                if (handle.IsInvalid || !GetFileInformationByHandle(handle, out information))
                {
                    Win32Exception error = new Win32Exception(Marshal.GetLastWin32Error());
                    throw new IOException("Could not check " + path + ": " + error.Message, error);
                }
                FileAttributes attributes = (FileAttributes)information.Attributes;
                if ((attributes & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("Refusing a redirected file or directory: " + path);
                isDirectory = (attributes & FileAttributes.Directory) != 0;
                return handle;
            }
            catch
            {
                handle.Dispose();
                throw;
            }
        }

        // The framework's handle-based ACL support. Only the access rules are
        // read or written; owner, group and auditing stay untouched.
        private sealed class Acl : ObjectSecurity<FileSystemRights>
        {
            internal Acl(bool isDirectory, SafeFileHandle handle)
                : base(isDirectory, ResourceType.FileObject, handle, AccessControlSections.Access) { }

            internal void AllowReadExecute(SecurityIdentifier sid)
            {
                AddAccessRule(new AccessRule<FileSystemRights>(sid, ReadExecute,
                    InheritanceFlags.ContainerInherit | InheritanceFlags.ObjectInherit,
                    PropagationFlags.None, AccessControlType.Allow));
            }

            internal void Save(SafeFileHandle handle) { Persist(handle); }

            internal IEnumerable<CommonAce> Entries()
            {
                RawSecurityDescriptor descriptor = new RawSecurityDescriptor(GetSecurityDescriptorBinaryForm(), 0);
                if (descriptor.DiscretionaryAcl == null) yield break;
                foreach (GenericAce ace in descriptor.DiscretionaryAcl)
                {
                    CommonAce common = ace as CommonAce;
                    if (common == null) throw new IOException("Unsupported Windows access rule");
                    yield return common;
                }
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct FileInformation
        {
            internal uint Attributes;
            internal System.Runtime.InteropServices.ComTypes.FILETIME Created, Accessed, Written;
            internal uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }

        [DllImport("kernel32.dll", EntryPoint = "CreateFileW", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        private static extern SafeFileHandle CreateFile(string path, uint access, FileShare share, IntPtr security,
            uint disposition, uint flags, IntPtr template);

        [DllImport("kernel32.dll", SetLastError = true, ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle handle, out FileInformation information);
    }
}
