// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;

namespace Wayfinch.Setup
{
    internal static class DeploymentFiles
    {
        private const int ReplaceExisting = 1;
        private const int WriteThrough = 8;
        private const int AccessDenied = 5;
        private const int SharingViolation = 32;
        private const int LockViolation = 33;
        private const int DirectoryNotEmpty = 145;
        private const int UnableToRemoveReplaced = 1175;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool MoveFileExW(string source, string destination, int flags);

        // Renames within one volume. Scanners often hold new files briefly.
        internal static void Move(string source, string destination)
        {
            Rename(source, destination, WriteThrough);
        }

        internal static void Replace(string path, string temporary, byte[] contents)
        {
            using (FileStream file = new FileStream(temporary, FileMode.Create, FileAccess.Write, FileShare.None))
            {
                file.Write(contents, 0, contents.Length);
                file.Flush(true);
            }
            Rename(temporary, path, WriteThrough | ReplaceExisting);
        }

        private static void Rename(string source, string destination, int flags)
        {
            for (int attempt = 0; !MoveFileExW(source, destination, flags); attempt++)
            {
                int error = Marshal.GetLastWin32Error();
                if ((error != AccessDenied && error != SharingViolation) || attempt == 10)
                    throw new IOException("Could not move " + source + ". Close any program using it and try again. " +
                        new Win32Exception(error).Message);
                Thread.Sleep(200);
            }
        }

        // Windows refuses write access to a running image. Nothing is written.
        internal static bool InUse(string path)
        {
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    using (new FileStream(path, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) return false;
                }
                catch (IOException)
                {
                    if (attempt == 5) return true;
                }
                catch (UnauthorizedAccessException)
                {
                    if (attempt == 5) return true;
                }
                Thread.Sleep(200);
            }
        }

        internal static string Hash(string path)
        {
            using (FileStream file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (SHA256 sha = SHA256.Create())
                return Hex(sha.ComputeHash(file));
        }

        internal static string Hash(byte[] bytes)
        {
            using (SHA256 sha = SHA256.Create()) return Hex(sha.ComputeHash(bytes));
        }

        private static string Hex(byte[] bytes)
        {
            StringBuilder text = new StringBuilder(bytes.Length * 2);
            foreach (byte value in bytes) text.Append(value.ToString("x2", CultureInfo.InvariantCulture));
            return text.ToString();
        }

        // Creates the copy in place so it inherits the folder's access rules.
        internal static void CopyVerified(string source, string destination, string hash)
        {
            using (FileStream input = new FileStream(source, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (FileStream output = new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                input.CopyTo(output);
                output.Flush(true);
            }
            if (Hash(destination) != hash)
                throw new InvalidDataException(Path.GetFileName(source) + " changed while it was being copied.");
        }

        // Swaps in a file and keeps the displaced one, so nothing is lost if
        // it was not the file we expected.
        internal static void Exchange(string replacement, string path, string backup)
        {
            if (RefuseLink(backup).HasValue) throw new IOException("Setup needs the name " + backup + ". Move that file.");
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    File.Replace(replacement, path, backup, true);
                    return;
                }
                catch (IOException error)
                {
                    if (!Transient(error) || attempt == 10) throw NotReplaced(path, error);
                }
                catch (UnauthorizedAccessException error)
                {
                    if (attempt == 10) throw NotReplaced(path, error);
                }
                Thread.Sleep(200);
            }
        }

        private static IOException NotReplaced(string path, Exception error)
        {
            return new IOException("Could not replace " + path + ". Close any program using it and try again. " +
                error.Message, error);
        }

        private static bool Transient(IOException error)
        {
            int code = error.HResult & 0xffff;
            return code == SharingViolation || code == LockViolation || code == DirectoryNotEmpty ||
                code == UnableToRemoveReplaced;
        }

        internal static void Delete(string path)
        {
            Retry(delegate
            {
                File.SetAttributes(path, FileAttributes.Normal);
                File.Delete(path);
            });
        }

        internal static void DeleteDirectory(string path)
        {
            Retry(delegate { Directory.Delete(path); });
        }

        // Gives scanners two seconds to let go. A folder can also look full
        // while Windows finishes deleting what was in it.
        private static void Retry(Action delete)
        {
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    delete();
                    return;
                }
                catch (FileNotFoundException) { return; }
                catch (DirectoryNotFoundException) { return; }
                catch (IOException error)
                {
                    if (!Transient(error) || attempt == 10) throw;
                }
                catch (UnauthorizedAccessException)
                {
                    if (attempt == 10) throw;
                }
                Thread.Sleep(200);
            }
        }

        internal static void DeleteStaging(string directory)
        {
            List<FileSystemInfo> entries = Walk(directory);
            entries.Reverse();
            foreach (FileSystemInfo entry in entries)
            {
                if (entry is DirectoryInfo) DeleteDirectory(entry.FullName);
                else Delete(entry.FullName);
            }
            DeleteDirectory(directory);
        }

        // Lists parents before children. Never enters or returns a link.
        internal static List<FileSystemInfo> Walk(string directory)
        {
            List<FileSystemInfo> result = new List<FileSystemInfo>();
            RefuseLink(directory);
            Walk(new DirectoryInfo(directory), result);
            return result;
        }

        private static void Walk(DirectoryInfo directory, List<FileSystemInfo> result)
        {
            foreach (FileSystemInfo entry in directory.GetFileSystemInfos())
            {
                RefuseLink(entry.FullName);
                result.Add(entry);
                DirectoryInfo child = entry as DirectoryInfo;
                if (child != null) Walk(child, result);
            }
        }

        // Null when nothing exists at the path.
        internal static FileAttributes? RefuseLink(string path)
        {
            FileAttributes attributes;
            try
            {
                attributes = File.GetAttributes(path);
            }
            catch (FileNotFoundException)
            {
                return null;
            }
            catch (DirectoryNotFoundException)
            {
                return null;
            }
            if ((attributes & FileAttributes.ReparsePoint) != 0)
                throw new IOException("Setup does not follow links. Remove the link at " + path + " and try again.");
            return attributes;
        }
    }
}
