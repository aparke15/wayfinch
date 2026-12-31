// SPDX-License-Identifier: MPL-2.0
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;

namespace Wayfinch.Setup
{
    // Reads signed .wfu packages and the signed receipts they leave behind.
    // The only trust anchor is the key compiled in as ReleaseKey.
    internal static class Payload
    {
        private const string Product = "Wayfinch.Development";
        private const string Platform = "windows-x64";
        private const string ManifestName = "manifest.json";
        private const string SignatureName = "manifest.sig";
        private const string CatalogName = "catalog.json";
        private const string SetupName = "setup/WayfinchSetup.exe";
        private const string ModuleDirectory = "browser/wayfinch-modules";

        private const long MaxPackage = 4L << 30;
        private const long MaxTotal = 4L << 30;
        private const long MaxFile = 1L << 30;
        private const int MaxEntries = 8192;
        private const int MaxManifest = 4 << 20;
        private const int MaxCatalog = 4096;
        private const int MaxSetup = 8 << 20;
        private const int MinKeyBits = 3072;
        private const int MaxSignature = 1024;
        private const int MaxName = 128;
        // Enough for 8192 of our longest names, with generous extra fields.
        private const int MaxZipDirectory = 4 << 20;

        private static readonly string[] Modules = { "blocking", "recall" };
        private static readonly string[] Required =
        {
            CatalogName, "browser/wayfinch.exe", "browser/wayfinch.dll", "browser/chrome.dll",
            "browser/chrome_elf.dll", "browser/resources.pak", "browser/icudtl.dat"
        };

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CreateDirectoryW(string path, IntPtr security);

        // Validates the signed metadata, the archive listing, the module catalog
        // and any setup program. Other files are hashed when they are extracted.
        internal static Release Inspect(string packagePath)
        {
            using (var package = new Package(packagePath))
            {
                return package.Release;
            }
        }

        // The destination must not exist. On failure the caller removes it.
        // The receipt is written last, so a partial copy never has one.
        internal static Release Extract(string packagePath, string destination, Action<int, string> report)
        {
            string root = FullPath(destination);
            string parent = Path.GetDirectoryName(root);
            if (parent == null)
                throw new ArgumentException("The staging folder cannot be a drive root.");
            using (var package = new Package(packagePath))
            {
                CheckDirectory(parent);
                CreateNew(root);
                string browser = Path.Combine(root, "browser");
                CreateNew(browser);
                // Files inherit these rules, so they must come first.
                RuntimeAccess.Grant(browser);

                long total = 0;
                foreach (ReleaseFile file in package.Release.Files)
                    total += file.Size;
                var meter = new Meter(report, "Unpacking Wayfinch", 0, 70, total);
                foreach (ReleaseFile file in package.Release.Files)
                {
                    string path = Local(root, file.Path);
                    string folder = Path.GetDirectoryName(path);
                    if (!Directory.Exists(folder))
                        CreateNew(folder);
                    using (Stream input = package.Open(file.Path))
                    using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                    {
                        CheckContents(input, output, file, meter);
                        output.Flush(true);
                    }
                }
                WriteNew(Path.Combine(root, ManifestName), package.Manifest);
                WriteNew(Path.Combine(root, SignatureName), package.Signature);
                VerifyTree(root, new Meter(report, "Checking files", 70, 100, total), false);
                return package.Release;
            }
        }

        // Verifies every file on disk against the signed receipt. Leftovers that
        // only a running browser makes are skipped, never read or trusted.
        internal static Release VerifyInstalled(string directory, Action<int, string> report)
        {
            return VerifyTree(FullPath(directory), new Meter(report, "Checking files", 0, 100, 0), true);
        }

        // Verifies only the signed receipt, not the files it lists.
        internal static Release Receipt(string directory)
        {
            string root = FullPath(directory);
            CheckDirectory(root);
            byte[] manifest = ReadFile(Path.Combine(root, ManifestName), MaxManifest);
            byte[] signature = ReadFile(Path.Combine(root, SignatureName), MaxSignature);
            return ReadManifest(manifest, signature);
        }

        // A fresh copy has never run, so only an installed one may have leftovers.
        private static Release VerifyTree(string root, Meter meter, bool installed)
        {
            Release release = Receipt(root);
            var expected = new Dictionary<string, ReleaseFile>(StringComparer.Ordinal);
            var folders = new HashSet<string>(StringComparer.Ordinal);
            foreach (ReleaseFile file in release.Files)
            {
                expected.Add(file.Path, file);
                int slash = file.Path.LastIndexOf('/');
                if (slash >= 0)
                    folders.Add(file.Path.Substring(0, slash));
            }

            // List everything first. An unknown name or a link stops the check
            // before any file is read or any unexpected folder is entered.
            var found = new List<ReleaseFile>();
            var pending = new Stack<string>();
            int remaining = expected.Count;
            pending.Push("");
            while (pending.Count > 0)
            {
                string prefix = pending.Pop();
                var folder = new DirectoryInfo(prefix.Length == 0 ? root : Local(root, prefix));
                foreach (FileSystemInfo item in folder.EnumerateFileSystemInfos())
                {
                    string name = prefix.Length == 0 ? item.Name : prefix + "/" + item.Name;
                    FileAttributes attributes = item.Attributes;
                    if ((attributes & FileAttributes.ReparsePoint) != 0)
                        throw Invalid("The installation contains a link: " + name);
                    if ((attributes & FileAttributes.Directory) != 0)
                    {
                        if (!folders.Contains(name) && name != ModuleDirectory)
                            throw Invalid("The installation contains an unknown folder: " + name);
                        pending.Push(name);
                        continue;
                    }
                    if (name == ManifestName || name == SignatureName)
                        continue;
                    ReleaseFile file;
                    if (expected.TryGetValue(name, out file))
                        remaining--;
                    else if (prefix != ModuleDirectory
                             || !expected.TryGetValue("packages/" + item.Name, out file))
                    {
                        // A folder listing can report an outdated size.
                        item.Refresh();
                        if (installed && InstalledRuntimeFile.Accepts(name, item as FileInfo))
                            continue;
                        throw Invalid("The installation contains an unknown file: " + name);
                    }
                    // An active module must be the signed offline copy.
                    found.Add(new ReleaseFile(name, file.Size, file.Sha256));
                }
            }
            if (remaining != 0)
            {
                foreach (ReleaseFile file in found)
                    expected.Remove(file.Path);
                foreach (string missing in expected.Keys)
                    throw Invalid("The installation is missing " + missing);
            }

            long total = 0;
            foreach (ReleaseFile file in found)
                total += file.Size;
            meter.Total = total;
            foreach (ReleaseFile file in found)
            {
                using (FileStream input = OpenRead(Local(root, file.Path)))
                {
                    if (input.Length != file.Size)
                        throw Damaged(file.Path);
                    if (file.Path == CatalogName)
                    {
                        CheckCatalog(ReadStream(input, MaxCatalog, CatalogName), release);
                        input.Position = 0;
                    }
                    else if (file.Path == SetupName)
                    {
                        CheckSetup(ReadStream(input, MaxSetup, SetupName), release);
                        input.Position = 0;
                    }
                    CheckContents(input, null, file, meter);
                }
            }
            meter.Finish();
            return release;
        }

        private static Release ReadManifest(byte[] manifest, byte[] signature)
        {
            // Nothing in the manifest is interpreted before this succeeds.
            VerifySignature(manifest, signature);
            Dictionary<string, object> root = StrictJson.ParseObject(manifest, "release manifest");
            RequireKeys(root, "release manifest", "schema", "product", "platform", "build", "version", "files");
            if (Number(root, "schema") != 1)
                throw Invalid("The release manifest uses an unsupported schema.");
            if (Text(root, "product") != Product)
                throw Invalid("The release is for a different product.");
            if (Text(root, "platform") != Platform)
                throw Invalid("The release is for a different platform.");
            long build = Number(root, "build");
            if (build < 1 || build > int.MaxValue)
                throw Invalid("The release build number is invalid.");
            string version = Text(root, "version");
            CheckVersion(version);
            var list = root["files"] as List<object>;
            if (list == null || list.Count == 0 || list.Count > MaxEntries - 2)
                throw Invalid("The release file list is invalid.");

            var files = new ReleaseFile[list.Count];
            // Windows treats names that differ only by case as one file.
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            long total = manifest.Length + signature.Length;
            for (int i = 0; i < files.Length; i++)
            {
                var item = list[i] as Dictionary<string, object>;
                if (item == null)
                    throw Invalid("The release file list is invalid.");
                RequireKeys(item, "release file entry", "path", "size", "sha256");
                string path = Text(item, "path");
                long size = Number(item, "size");
                string hash = Text(item, "sha256");
                if (!AllowedPath(path))
                    throw Invalid("The release contains a file that is not allowed: " + path);
                if (i > 0 && string.CompareOrdinal(files[i - 1].Path, path) >= 0 || !names.Add(path))
                    throw Invalid("The release file list is unsorted or has duplicates: " + path);
                if (size > MaxFile)
                    throw Invalid("The release contains a file that is too large: " + path);
                total += size;
                if (total > MaxTotal)
                    throw Invalid("The release is too large.");
                if (!IsDigest(hash))
                    throw Invalid("The release has an invalid SHA-256 digest for " + path);
                files[i] = new ReleaseFile(path, size, hash);
            }
            foreach (string name in Required)
            {
                if (Find(files, name) == null)
                    throw Invalid("The release is missing " + name);
            }
            if (Find(files, CatalogName).Size > MaxCatalog)
                throw Invalid("The module catalog is too large.");
            ReleaseFile setup = Find(files, SetupName);
            if (setup != null && (setup.Size < 1 || setup.Size > MaxSetup))
                throw Invalid("The setup program is empty or too large.");
            bool notices = false;
            foreach (ReleaseFile file in files)
                notices |= file.Path.StartsWith("notices/", StringComparison.Ordinal);
            if (!notices)
                throw Invalid("The release is missing its license notices.");
            return new Release((int)build, version, files);
        }

        private static void VerifySignature(byte[] manifest, byte[] signature)
        {
            byte[] modulus = Convert.FromBase64String(ReleaseKey.Modulus);
            byte[] exponent = Convert.FromBase64String(ReleaseKey.Exponent);
            bool valid;
            using (var rsa = new RSACng())
            {
                rsa.ImportParameters(new RSAParameters { Modulus = modulus, Exponent = exponent });
                if (rsa.KeySize < MinKeyBits || modulus.Length > MaxSignature
                    || (long)modulus.Length * 8 - rsa.KeySize >= 8)
                    throw new CryptographicException("This setup program was built with an unsuitable release key.");
                valid = signature.Length == modulus.Length
                    && rsa.VerifyData(manifest, signature, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            }
            if (!valid)
                throw Invalid("The release signature is not valid. It was altered or comes from another publisher.");
        }

        private static void CheckCatalog(byte[] contents, Release release)
        {
            CheckContents(new MemoryStream(contents, false), null, Find(release.Files, CatalogName), null);
            Dictionary<string, object> catalog = StrictJson.ParseObject(contents, "module catalog");
            int known = 1;
            if (!catalog.ContainsKey("base")
                || Text(catalog, "base") != Find(release.Files, "browser/wayfinch.dll").Sha256)
                throw Invalid("The module catalog does not match the browser.");
            foreach (string name in Modules)
            {
                ReleaseFile file = Find(release.Files, "packages/" + name + ".dll");
                bool listed = catalog.ContainsKey(name);
                if (listed)
                    known++;
                if (listed != (file != null) || listed && Text(catalog, name) != file.Sha256)
                    throw Invalid("The module catalog does not match the " + name + " package.");
            }
            if (catalog.Count != known)
                throw Invalid("The module catalog lists an unknown module.");
        }

        // Setup replaces itself with this file, so it must at least be a program
        // for this platform. The offsets are those of the DOS and PE headers.
        private static void CheckSetup(byte[] contents, Release release)
        {
            CheckContents(new MemoryStream(contents, false), null, Find(release.Files, SetupName), null);
            bool valid = contents.Length >= 0x40 && contents[0] == 'M' && contents[1] == 'Z';
            if (valid)
            {
                long header = BitConverter.ToUInt32(contents, 0x3C);
                valid = header + 6 <= contents.Length
                    && BitConverter.ToUInt32(contents, (int)header) == 0x00004550
                    && BitConverter.ToUInt16(contents, (int)header + 4) == 0x8664;
            }
            if (!valid)
                throw Invalid("The setup program in the release is not an x64 Windows program.");
        }

        // Mirrors stage_browser in windows/packages.py, plus the one setup
        // program. Matching is exact, including case.
        private static bool AllowedPath(string path)
        {
            if (path == CatalogName || path == SetupName)
                return true;
            foreach (string module in Modules)
            {
                if (path == "packages/" + module + ".dll")
                    return true;
            }
            int slash = path.LastIndexOf('/');
            if (slash < 0)
                return false;
            string folder = path.Substring(0, slash);
            string name = path.Substring(slash + 1);
            if (!SafeName(name, folder == "notices"))
                return false;
            switch (folder)
            {
                case "browser":
                    return name == "wayfinch.exe" || name == "icudtl.dat" || name == "vk_swiftshader_icd.json"
                        || HasExtension(name, ".dll", ".manifest", ".pak", ".bin");
                case "browser/locales":
                    return HasExtension(name, ".pak");
                case "notices":
                    return HasExtension(name, ".txt", ".html");
                default:
                    return false;
            }
        }

        private static bool HasExtension(string name, params string[] extensions)
        {
            foreach (string extension in extensions)
            {
                if (name.EndsWith(extension, StringComparison.Ordinal))
                    return true;
            }
            return false;
        }

        private static bool SafeName(string name, bool notice)
        {
            if (name.Length == 0 || name.Length > MaxName || name[0] == '.' || name[0] == ' ')
                return false;
            foreach (char c in name)
            {
                bool plain = c >= 'a' && c <= 'z' || c >= 'A' && c <= 'Z' || c >= '0' && c <= '9'
                    || "._+-".IndexOf(c) >= 0;
                // License files may carry any printable ASCII Windows accepts.
                if (!plain && !(notice && c >= ' ' && c <= '~' && "<>:\"/\\|?*".IndexOf(c) < 0))
                    return false;
            }
            // Windows reserves device names whatever extension follows them.
            string stem = name.Substring(0, name.IndexOf('.') < 0 ? name.Length : name.IndexOf('.'))
                .TrimEnd(' ').ToUpperInvariant();
            if (stem == "CON" || stem == "PRN" || stem == "AUX" || stem == "NUL"
                || stem == "CONIN$" || stem == "CONOUT$")
                return false;
            return !(stem.Length == 4 && char.IsDigit(stem[3])
                && (stem.StartsWith("COM", StringComparison.Ordinal) || stem.StartsWith("LPT", StringComparison.Ordinal)));
        }

        private static void CheckVersion(string version)
        {
            string[] parts = version.Split('.');
            bool valid = parts.Length == 4;
            foreach (string part in parts)
            {
                ushort value;
                valid = valid
                    && ushort.TryParse(part, NumberStyles.None, CultureInfo.InvariantCulture, out value)
                    && value.ToString(CultureInfo.InvariantCulture) == part;
            }
            if (!valid)
                throw Invalid("The release version is invalid.");
        }

        private static bool IsDigest(string text)
        {
            if (text.Length != 64)
                return false;
            foreach (char c in text)
            {
                if (!(c >= '0' && c <= '9' || c >= 'a' && c <= 'f'))
                    return false;
            }
            return true;
        }

        private static void RequireKeys(Dictionary<string, object> item, string what, params string[] keys)
        {
            bool valid = item.Count == keys.Length;
            foreach (string key in keys)
                valid &= item.ContainsKey(key);
            if (!valid)
                throw Invalid("The " + what + " has missing or unknown fields.");
        }

        private static string Text(Dictionary<string, object> item, string key)
        {
            var value = item[key] as string;
            if (value == null)
                throw Invalid("The field " + key + " must be text.");
            return value;
        }

        private static long Number(Dictionary<string, object> item, string key)
        {
            if (!(item[key] is long))
                throw Invalid("The field " + key + " must be a whole number.");
            return (long)item[key];
        }

        private static ReleaseFile Find(ReleaseFile[] files, string path)
        {
            foreach (ReleaseFile file in files)
            {
                if (file.Path == path)
                    return file;
            }
            return null;
        }

        // Copies at most the signed size, so a compressed bomb cannot fill the
        // disk, and requires the exact size and digest.
        private static void CheckContents(Stream input, Stream output, ReleaseFile file, Meter meter)
        {
            var buffer = new byte[128 * 1024];
            long total = 0;
            using (var sha = new SHA256Cng())
            {
                int count;
                while ((count = Read(input, buffer, buffer.Length, file.Path)) > 0)
                {
                    total += count;
                    if (total > file.Size)
                        throw Damaged(file.Path);
                    sha.TransformBlock(buffer, 0, count, null, 0);
                    if (output != null)
                        output.Write(buffer, 0, count);
                    if (meter != null)
                        meter.Add(count);
                }
                sha.TransformFinalBlock(buffer, 0, 0);
                if (total != file.Size
                    || BitConverter.ToString(sha.Hash).Replace("-", "").ToLowerInvariant() != file.Sha256)
                    throw Damaged(file.Path);
            }
        }

        private static byte[] ReadStream(Stream input, int limit, string name)
        {
            var output = new MemoryStream();
            var buffer = new byte[64 * 1024];
            int count;
            while ((count = Read(input, buffer, buffer.Length, name)) > 0)
            {
                if (output.Length + count > limit)
                    throw Invalid(name + " is too large.");
                output.Write(buffer, 0, count);
            }
            return output.ToArray();
        }

        private static int Read(Stream input, byte[] buffer, int count, string name)
        {
            try
            {
                return input.Read(buffer, 0, count);
            }
            catch (InvalidDataException e)
            {
                throw new InvalidDataException("Damaged compressed data in " + name, e);
            }
        }

        private static byte[] ReadFile(string path, int limit)
        {
            using (FileStream input = OpenRead(path))
            {
                return ReadStream(input, limit, Path.GetFileName(path));
            }
        }

        // Keeps writers out while the contents are checked.
        private static FileStream OpenRead(string path)
        {
            if ((File.GetAttributes(path) & (FileAttributes.ReparsePoint | FileAttributes.Directory)) != 0)
                throw Invalid("A regular file was expected at " + path);
            return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        }

        private static void WriteNew(string path, byte[] contents)
        {
            using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                output.Write(contents, 0, contents.Length);
                output.Flush(true);
            }
        }

        // Unlike Directory.CreateDirectory, fails when anything is there.
        private static void CreateNew(string path)
        {
            if (!CreateDirectoryW(path, IntPtr.Zero))
            {
                var error = new Win32Exception(Marshal.GetLastWin32Error());
                throw new IOException("Could not create the new folder " + path + ": " + error.Message, error);
            }
        }

        private static void CheckDirectory(string path)
        {
            FileAttributes attributes = File.GetAttributes(path);
            if ((attributes & FileAttributes.Directory) == 0 || (attributes & FileAttributes.ReparsePoint) != 0)
                throw Invalid("A regular folder was expected at " + path);
        }

        private static string FullPath(string path)
        {
            if (string.IsNullOrEmpty(path))
                throw new ArgumentException("A path is required.");
            string full = Path.GetFullPath(path);
            return full.Length > Path.GetPathRoot(full).Length ? full.TrimEnd('\\') : full;
        }

        // Only for names that passed AllowedPath, or the fixed module folder.
        private static string Local(string root, string name)
        {
            return Path.Combine(root, name.Replace('/', '\\'));
        }

        private static InvalidDataException Invalid(string message)
        {
            return new InvalidDataException(message);
        }

        private static InvalidDataException Damaged(string name)
        {
            return Invalid("The file does not match the signed release: " + name);
        }

        // An open package whose signature, listing and catalog were checked.
        // One handle without write sharing covers validation and extraction.
        private sealed class Package : IDisposable
        {
            internal readonly Release Release;
            internal readonly byte[] Manifest;
            internal readonly byte[] Signature;
            private readonly FileStream file;
            private readonly ZipArchive archive;
            private readonly Dictionary<string, ZipArchiveEntry> entries =
                new Dictionary<string, ZipArchiveEntry>(StringComparer.Ordinal);

            internal Package(string path)
            {
                file = OpenRead(FullPath(path));
                try
                {
                    CheckEnd(file);
                    archive = ReadArchive(file);
                    foreach (ZipArchiveEntry entry in archive.Entries)
                    {
                        // Zip tools record the Unix file type in the top bits.
                        int type = (entry.ExternalAttributes >> 28) & 0xF;
                        if (type != 0 && type != 8 || (entry.ExternalAttributes
                            & (int)(FileAttributes.Directory | FileAttributes.ReparsePoint)) != 0)
                            throw Invalid("The package contains a link or folder entry.");
                        if (entries.ContainsKey(entry.FullName))
                            throw Invalid("The package contains duplicate entries.");
                        entries.Add(entry.FullName, entry);
                    }
                    Manifest = ReadSmall(ManifestName, MaxManifest);
                    Signature = ReadSmall(SignatureName, MaxSignature);
                    Release = ReadManifest(Manifest, Signature);
                    if (entries.Count != Release.Files.Length + 2)
                        throw Invalid("The package contents do not match its signed file list.");
                    foreach (ReleaseFile item in Release.Files)
                    {
                        ZipArchiveEntry entry;
                        if (!entries.TryGetValue(item.Path, out entry) || entry.Length != item.Size)
                            throw Invalid("The package contents do not match its signed file list: " + item.Path);
                    }
                    CheckCatalog(ReadSmall(CatalogName, MaxCatalog), Release);
                    if (entries.ContainsKey(SetupName))
                        CheckSetup(ReadSmall(SetupName, MaxSetup), Release);
                }
                catch
                {
                    Dispose();
                    throw;
                }
            }

            public void Dispose()
            {
                if (archive != null)
                    archive.Dispose();
                file.Dispose();
            }

            internal Stream Open(string name)
            {
                try
                {
                    return entries[name].Open();
                }
                catch (InvalidDataException e)
                {
                    throw new InvalidDataException("Damaged compressed data in " + name, e);
                }
            }

            private byte[] ReadSmall(string name, int limit)
            {
                ZipArchiveEntry entry;
                if (!entries.TryGetValue(name, out entry))
                    throw Invalid("The package is missing " + name);
                if (entry.Length > limit)
                    throw Invalid(name + " is too large.");
                using (Stream input = Open(name))
                {
                    return ReadStream(input, limit, name);
                }
            }

            private static ZipArchive ReadArchive(Stream stream)
            {
                try
                {
                    var zip = new ZipArchive(stream, ZipArchiveMode.Read, true, Encoding.UTF8);
                    // The listing is read on first use.
                    int count = zip.Entries.Count;
                    return zip;
                }
                catch (InvalidDataException e)
                {
                    throw new InvalidDataException("The update package is not a valid ZIP file.", e);
                }
                catch (ArgumentException e)
                {
                    // Names with characters that Windows paths cannot hold.
                    throw new InvalidDataException("The update package contains an invalid name.", e);
                }
            }

            // ZipArchive reads the whole listing into memory, however long it
            // is. Bound it first from the end record, which must be last.
            // No package within our limits needs ZIP64 values here.
            private static void CheckEnd(Stream stream)
            {
                const int Size = 22;
                if (stream.Length < Size)
                    throw Invalid("The update package is not a valid ZIP file.");
                if (stream.Length > MaxPackage)
                    throw Invalid("The update package is too large.");
                long end = stream.Length - Size;
                stream.Position = end;
                var record = new BinaryReader(stream).ReadBytes(Size);
                stream.Position = 0;
                if (record.Length != Size || BitConverter.ToUInt32(record, 0) != 0x06054b50
                    || BitConverter.ToUInt32(record, 4) != 0 || BitConverter.ToUInt16(record, 20) != 0
                    || BitConverter.ToUInt16(record, 8) != BitConverter.ToUInt16(record, 10))
                    throw Invalid("The update package is not a plain ZIP file.");
                long size = BitConverter.ToUInt32(record, 12);
                long offset = BitConverter.ToUInt32(record, 16);
                if (BitConverter.ToUInt16(record, 10) > MaxEntries || offset + size > end
                    || end - offset > MaxZipDirectory)
                    throw Invalid("The update package listing is invalid or too large.");
            }
        }

        private sealed class Meter
        {
            internal long Total;
            private readonly Action<int, string> report;
            private readonly string text;
            private readonly int from;
            private readonly int to;
            private long done;
            private int last = -1;

            internal Meter(Action<int, string> report, string text, int from, int to, long total)
            {
                this.report = report;
                this.text = text;
                this.from = from;
                this.to = to;
                Total = total;
            }

            internal void Add(int count)
            {
                done += count;
                Show(Total <= 0 ? from : from + (int)((to - from) * Math.Min(done, Total) / Total));
            }

            internal void Finish()
            {
                Show(to);
            }

            private void Show(int percent)
            {
                if (report == null || percent == last)
                    return;
                last = percent;
                report(percent, text);
            }
        }

        // The JSON subset our signed files use: objects, arrays, whole numbers
        // and unescaped ASCII text. The framework parsers accept duplicate
        // names and loose syntax, so they cannot enforce the schema.
        private sealed class StrictJson
        {
            private const int MaxDepth = 4;
            private readonly byte[] data;
            private readonly string what;
            private int position;

            private StrictJson(byte[] data, string what)
            {
                this.data = data;
                this.what = what;
            }

            internal static Dictionary<string, object> ParseObject(byte[] data, string what)
            {
                var parser = new StrictJson(data, what);
                var result = parser.Value(0) as Dictionary<string, object>;
                if (result == null || parser.Peek() != -1)
                    throw parser.Error();
                return result;
            }

            private object Value(int depth)
            {
                int next = Peek();
                if (depth >= MaxDepth)
                    throw Error();
                if (next == '"')
                    return String();
                if (next >= '0' && next <= '9')
                    return Integer();
                if (next == '{')
                {
                    var item = new Dictionary<string, object>(StringComparer.Ordinal);
                    position++;
                    if (Accept('}'))
                        return item;
                    do
                    {
                        if (Peek() != '"')
                            throw Error();
                        string key = String();
                        Expect(':');
                        if (item.ContainsKey(key))
                            throw Error();
                        item.Add(key, Value(depth + 1));
                    }
                    while (Accept(','));
                    Expect('}');
                    return item;
                }
                if (next == '[')
                {
                    var list = new List<object>();
                    position++;
                    if (Accept(']'))
                        return list;
                    do
                    {
                        list.Add(Value(depth + 1));
                    }
                    while (Accept(','));
                    Expect(']');
                    return list;
                }
                throw Error();
            }

            private string String()
            {
                int start = ++position;
                while (position < data.Length && data[position] != '"')
                {
                    if (data[position] < 0x20 || data[position] > 0x7E || data[position] == '\\')
                        throw Error();
                    position++;
                }
                if (position == data.Length)
                    throw Error();
                return Encoding.ASCII.GetString(data, start, position++ - start);
            }

            private object Integer()
            {
                int start = position;
                long value = 0;
                while (position < data.Length && data[position] >= '0' && data[position] <= '9')
                {
                    // Far above every limit here, and no overflow.
                    if (position - start >= 18)
                        throw Error();
                    value = value * 10 + (data[position++] - '0');
                }
                if (position - start > 1 && data[start] == '0')
                    throw Error();
                return value;
            }

            private int Peek()
            {
                while (position < data.Length && (data[position] == ' ' || data[position] == '\t'
                                                  || data[position] == '\r' || data[position] == '\n'))
                    position++;
                return position < data.Length ? data[position] : -1;
            }

            private bool Accept(char expected)
            {
                if (Peek() != expected)
                    return false;
                position++;
                return true;
            }

            private void Expect(char expected)
            {
                if (!Accept(expected))
                    throw Error();
            }

            private InvalidDataException Error()
            {
                return Invalid("The " + what + " is not valid.");
            }
        }
    }
}
