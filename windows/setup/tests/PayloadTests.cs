// SPDX-License-Identifier: MPL-2.0
// Offline tests with synthetic packages. Compile with Payload.cs, Contracts.cs,
// RuntimeAccess.cs (or a double) and a ReleaseKey.cs holding a throwaway key.
// Usage: PayloadTests.exe <new scratch folder>, with that key's private
// RSA XML on standard input. It is never written to disk.
// PayloadTests.exe --weak <package> and --package <package> <new folder> cover
// an unsuitable build key and a package made by another tool.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Security.Cryptography;
using System.Text;

namespace Wayfinch.Setup
{
    internal static class PayloadTests
    {
        private const string SetupName = "setup/WayfinchSetup.exe";
        private const int MaxSetup = 8 << 20;
        private const string Digits = "0123456789abcdef0123456789abcdef";

        private static string scratch;
        private static RSACng key;
        private static int counter;
        private static int passed;
        private static int failed;

        // One package under construction. Each test alters a valid one.
        private sealed class Kit
        {
            internal readonly SortedDictionary<string, byte[]> Files =
                new SortedDictionary<string, byte[]>(StringComparer.Ordinal);
            internal Func<string, string> Manifest = delegate(string text) { return text; };
            internal Func<byte[], byte[]> Signature = delegate(byte[] bytes) { return bytes; };
            internal Action<ZipArchive> Zip = delegate { };
            // Contents placed in the ZIP in place of the signed ones.
            internal readonly Dictionary<string, byte[]> Swap = new Dictionary<string, byte[]>();
            internal readonly HashSet<string> Omit = new HashSet<string>();

            internal Kit(params string[] modules)
            {
                foreach (string name in new[] { "wayfinch.exe", "wayfinch.dll", "chrome.dll", "chrome_elf.dll",
                    "resources.pak", "icudtl.dat", "libc++.dll", "160.1.104.0.manifest", "snapshot_blob.bin",
                    "vk_swiftshader_icd.json", "third_party_abseil-cpp_absl.dll",
                    "locales/en-US.pak", "locales/en-US_FEMININE.pak" })
                    Files["browser/" + name] = Bytes("content of " + name);
                Files["browser/chrome.dll"] = new byte[300000];
                Files["browser/empty.dll"] = new byte[0];
                Files["notices/LICENSE (BSD-3).txt"] = Bytes("notice");
                Files["notices/third-party.html"] = Bytes("<p>notice</p>");
                foreach (string module in modules)
                    Files["packages/" + module + ".dll"] = Bytes("module " + module);
                Catalog(modules);
            }

            internal void Catalog(params string[] modules)
            {
                string text = "{\r\n";
                foreach (string module in modules)
                    text += "  \"" + module + "\": \"" + Hash(Files["packages/" + module + ".dll"]) + "\",\r\n";
                Files["catalog.json"] = Bytes(text + "  \"base\": \"" + Hash(Files["browser/wayfinch.dll"]) + "\"\r\n}\r\n");
            }

            internal string Write()
            {
                var text = new StringBuilder("{\"schema\":1,\"product\":\"Wayfinch.Development\","
                    + "\"platform\":\"windows-x64\",\"build\":7,\"version\":\"0.1.0.7\",\"files\":[");
                string comma = "";
                foreach (KeyValuePair<string, byte[]> file in Files)
                {
                    text.Append(comma).Append(Entry(file.Key, file.Value));
                    comma = ",";
                }
                byte[] manifest = Encoding.UTF8.GetBytes(Manifest(text.Append("]}").ToString()));
                string path = Fresh() + ".wfu";
                using (var archive = new ZipArchive(File.Create(path), ZipArchiveMode.Create))
                {
                    if (!Omit.Contains("manifest.json"))
                        Add(archive, "manifest.json", manifest);
                    if (!Omit.Contains("manifest.sig"))
                        Add(archive, "manifest.sig", Signature(Sign(manifest)));
                    foreach (KeyValuePair<string, byte[]> file in Files)
                    {
                        if (!Omit.Contains(file.Key))
                            Add(archive, file.Key, Swap.ContainsKey(file.Key) ? Swap[file.Key] : file.Value);
                    }
                    Zip(archive);
                }
                return path;
            }
        }

        private static int Main(string[] args)
        {
            if (args.Length == 2 && args[0] == "--weak")
            {
                scratch = Path.GetDirectoryName(Path.GetFullPath(args[1]));
                Refuse("a release key below 3072 bits", "unsuitable release key",
                    delegate { Payload.Inspect(args[1]); });
                return Finish();
            }
            if (args.Length == 3 && args[0] == "--package")
                return External(args[1], args[2]);
            scratch = Path.GetFullPath(args[0]);
            Directory.CreateDirectory(scratch);
            key = new RSACng();
            key.FromXmlString(Console.In.ReadToEnd());

            Accepted();
            Signatures();
            Manifests();
            Paths();
            Catalogs();
            Archives();
            Destinations();
            Installed();
            SetupProgram();
            RuntimeFiles();
            return Finish();
        }

        private static int Finish()
        {
            Console.WriteLine(passed + " passed, " + failed + " failed");
            return failed == 0 ? 0 : 1;
        }

        private static int External(string package, string destination)
        {
            Stopwatch watch = Stopwatch.StartNew();
            Release release = Payload.Inspect(package);
            Console.WriteLine("Inspect " + release.Files.Length + " files: " + watch.Elapsed.TotalSeconds.ToString("0.0") + " s");
            watch.Restart();
            Payload.Extract(package, destination, null);
            Console.WriteLine("Extract: " + watch.Elapsed.TotalSeconds.ToString("0.0") + " s");
            watch.Restart();
            Payload.VerifyInstalled(destination, null);
            Console.WriteLine("VerifyInstalled: " + watch.Elapsed.TotalSeconds.ToString("0.0") + " s");
            return 0;
        }

        private static void Accepted()
        {
            foreach (string[] modules in new[] { new string[0], new[] { "blocking" }, new[] { "recall" },
                new[] { "blocking", "recall" } })
            {
                string[] selected = modules;
                Pass("round trip with modules: " + string.Join(", ", selected), delegate
                {
                    var kit = new Kit(selected);
                    string package = kit.Write();
                    Release release = Payload.Inspect(package);
                    Check(release.Build == 7 && release.Version == "0.1.0.7" && release.Files.Length == kit.Files.Count);
                    string target = Fresh();
                    int last = 0;
                    Payload.Extract(package, target, delegate(int percent, string text)
                    {
                        Check(percent >= last && percent <= 100 && text.Length > 0);
                        last = percent;
                    });
                    Check(last == 100);
                    foreach (KeyValuePair<string, byte[]> file in kit.Files)
                        Check(Hash(File.ReadAllBytes(Path.Combine(target, file.Key))) == Hash(file.Value));
                    Check(Payload.VerifyInstalled(target, null).Build == 7);
                    Check(Payload.Receipt(target).Files.Length == kit.Files.Count);
                });
            }
            Pass("whitespace and field order in signed JSON", delegate
            {
                var kit = new Kit();
                kit.Manifest = delegate(string text)
                {
                    return text.Replace("{\"schema\":1,", "{ ").Replace("]}", "],\r\n\t\"schema\" : 1 }\n");
                };
                Payload.Inspect(kit.Write());
            });
            Pass("a throwing progress callback cancels", delegate
            {
                try
                {
                    Payload.Extract(new Kit().Write(), Fresh(),
                        delegate { throw new OperationCanceledException(); });
                }
                catch (OperationCanceledException)
                {
                    return;
                }
                Check(false);
            });
        }

        private static void Signatures()
        {
            RefuseKit("an altered signature", "signature", delegate(Kit kit)
            {
                kit.Signature = delegate(byte[] bytes) { bytes[100] ^= 1; return bytes; };
            });
            RefuseKit("a truncated signature", "signature", delegate(Kit kit)
            {
                kit.Signature = delegate(byte[] bytes) { Array.Resize(ref bytes, bytes.Length - 1); return bytes; };
            });
            RefuseKit("a zero-padded signature", "signature", delegate(Kit kit)
            {
                kit.Signature = delegate(byte[] bytes) { Array.Resize(ref bytes, bytes.Length + 1); return bytes; };
            });
            RefuseKit("an empty signature", "signature", delegate(Kit kit)
            {
                kit.Signature = delegate { return new byte[0]; };
            });
            RefuseKit("an oversized signature", "too large", delegate(Kit kit)
            {
                kit.Signature = delegate { return new byte[1025]; };
            });
            RefuseKit("a signature from another key", "signature", delegate(Kit kit)
            {
                kit.Signature = delegate
                {
                    using (var other = new RSACng(3072))
                        return other.SignData(new byte[] { 1 }, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
                };
            });
            foreach (string scheme in new[] { "PSS", "SHA-512" })
            {
                string name = scheme;
                RefuseKit("a " + name + " signature", "signature", delegate(Kit kit)
                {
                    byte[] manifest = null;
                    kit.Manifest = delegate(string text) { manifest = Encoding.UTF8.GetBytes(text); return text; };
                    kit.Signature = delegate
                    {
                        return name == "PSS"
                            ? key.SignData(manifest, HashAlgorithmName.SHA256, RSASignaturePadding.Pss)
                            : key.SignData(manifest, HashAlgorithmName.SHA512, RSASignaturePadding.Pkcs1);
                    };
                });
            }
        }

        private static void Manifests()
        {
            Edit("another schema", "schema", "\"schema\":1", "\"schema\":2");
            Edit("a text schema", "whole number", "\"schema\":1", "\"schema\":\"1\"");
            Edit("another product", "different product", "Wayfinch.Development", "Wayfinch.Release");
            Edit("another platform", "different platform", "windows-x64", "windows-arm64");
            foreach (string build in new[] { "0", "2147483648", "\"7\"", "-1", "07", "7.0", "7e0", "true", "null",
                "9999999999999999999999" })
                Edit("build " + build, "", "\"build\":7", "\"build\":" + build);
            foreach (string version in new[] { "0.1.0", "0.1.0.7.1", "0.1.0.07", "0.1.0.65536", "0.1.0.-1",
                "0.1.0. 7", "0.1.0.", "+0.1.0.7", "0.1.0.7a", "" })
                Edit("version '" + version + "'", "version", "0.1.0.7", version);
            Edit("an extra field", "unknown fields", "\"schema\":1", "\"schema\":1,\"key\":\"x\"");
            Edit("a missing field", "missing", "\"build\":7,", "");
            Edit("a differently cased field", "unknown fields", "\"build\"", "\"Build\"");
            Edit("a duplicate field", "manifest is not valid", "\"schema\":1", "\"schema\":1,\"schema\":1");
            Edit("an extra file field", "unknown fields", "\"size\":0", "\"size\":0,\"url\":\"x\"");
            Edit("a negative size", "not valid", "\"size\":0", "\"size\":-1");
            Edit("a size over 1 GiB", "too large", "\"size\":0", "\"size\":1073741825");
            Edit("an upper-case digest", "digest", Hash(new byte[0]), Hash(new byte[0]).ToUpperInvariant());
            Edit("a short digest", "digest", Hash(new byte[0]), "abc");
            Edit("an escaped string", "not valid", "windows-x64", "windows\\u002dx64");
            Edit("a non-ASCII string", "not valid", "windows-x64", "windows-x64\u00e9");
            Edit("a comment", "not valid", "{\"schema\"", "{/**/\"schema\"");
            Edit("a trailing comma", "not valid", "]}", "],}");
            Edit("single quotes", "not valid", "\"schema\"", "'schema'");
            Edit("deep nesting", "not valid", "\"schema\":1", "\"schema\":[[[[[[1]]]]]]");
            RefuseManifest("a files object", "file list", delegate(string text)
            {
                return text.Substring(0, text.IndexOf("[")) + "{}}";
            });
            RefuseManifest("a byte order mark", "not valid", delegate(string text) { return "\uFEFF" + text; });
            RefuseManifest("trailing data", "not valid", delegate(string text) { return text + "{}"; });
            RefuseManifest("a truncated manifest", "not valid", delegate(string text) { return text.Substring(0, text.Length - 1); });
            RefuseManifest("an array", "not valid", delegate { return "[]"; });
            RefuseManifest("an empty manifest", "not valid", delegate { return ""; });
            RefuseManifest("an empty file list", "file list", delegate(string text)
            {
                return text.Substring(0, text.IndexOf("[")) + "[]}";
            });
            RefuseManifest("an oversized manifest", "too large", delegate(string text)
            {
                return text + new string(' ', 4 << 20);
            });
            RefuseManifest("too many files", "file list", delegate(string text)
            {
                var list = new StringBuilder(text.Substring(0, text.IndexOf("[") + 1));
                for (int i = 0; i < 8191; i++)
                    list.Append(i == 0 ? "" : ",").Append(Entry("browser/f" + i.ToString("0000") + ".dll", new byte[0]));
                return list + "]}";
            });
            RefuseManifest("a total over 4 GiB", "release is too large", delegate(string text)
            {
                foreach (string size in new[] { "21", "23", "24" })
                    text = text.Replace("\"size\":" + size + ",", "\"size\":1073741824,");
                return text;
            });
            RefuseManifest("an unsorted list", "unsorted", delegate(string text)
            {
                string first = Entry("browser/empty.dll", new byte[0]);
                return text.Replace(first + ",", "").Replace("]}", "," + first + "]}");
            });
            RefuseManifest("a duplicate path", "unsorted", delegate(string text)
            {
                string entry = Entry("browser/empty.dll", new byte[0]);
                return text.Replace(entry, entry + "," + entry);
            });
        }

        private static void Paths()
        {
            foreach (string path in new[] { "../evil.dll", "browser/../evil.dll", "/browser/evil.dll", "C:/evil.dll",
                "browser//evil.dll", "browser/./evil.dll", "browser/evil.dll/", "evil.dll", "Browser/evil.dll",
                "browser/evil.DLL", "browser/evil.exe", "browser/chrome.exe", "browser/evil.pdb", "browser/evil.dll:x.dll",
                "browser/evil.dll.", "browser/evil.dll ", "browser/ evil.dll", "browser/e vil.dll", "browser/.dll",
                "browser/con.dll", "browser/NUL.dll", "browser/com1.x.dll", "browser/debug.log", "browser/settings.json",
                "browser/ICUDTL2.dat", "browser/locales/evil.dll", "browser/locales/x/evil.pak", "browser/sub/evil.dll",
                "browser/wayfinch-modules/blocking.dll", "packages/evil.dll", "packages/Blocking.dll", "notices/evil.exe",
                "notices/evil.TXT", "notices/sub/evil.txt", "notices/lpt1.txt", "notices/con .txt", "notices/a?.txt",
                "notices/.txt", "setup/wayfinchsetup.exe",
                "Setup/WayfinchSetup.exe", "setup/WayfinchSetup.EXE", "setup/other.exe", "setup/WayfinchSetup.exe.config",
                "setup/WayfinchSetup.dll", "setup/x/WayfinchSetup.exe", "setup/WayfinchSetup.exe/x.dll", "setup/chrome.dll",
                "setup/notice.txt", "setup/", "WayfinchSetup.exe", "browser/WayfinchSetup.exe",
                "packages/WayfinchSetup.exe", "browser/setup/WayfinchSetup.exe", "debug.log", "setup/debug.log",
                "browser/wayfinch-modules/blocking.dll." + Digits + ".tmp", "browser/blocking.dll." + Digits + ".tmp",
                "packages/blocking.dll." + Digits + ".tmp", "Catalog.json", "package_hashes.h", "wayfinch.dll",
                "browser/evil%\u0001.dll", "browser/" + new string('a', 125) + ".dll" })
            {
                string name = path;
                // Left out of the ZIP so that only the signed list can object.
                RefuseKit("path " + name.Replace('\u0001', '^'), name.IndexOf('\u0001') < 0 ? "not allowed" : "not valid",
                    delegate(Kit kit) { kit.Files[name] = Bytes("x"); kit.Omit.Add(name); });
            }
            Edit("a manifest that lists itself", "not allowed", "browser/empty.dll", "manifest.json");
            Edit("a manifest that lists its signature", "not allowed", "browser/empty.dll", "manifest.sig");
            Edit("a backslash path", "not valid", "browser/empty.dll", "browser\\\\empty.dll");
            RefuseKit("paths that differ only by case", "duplicates", delegate(Kit kit)
            {
                kit.Files["browser/Empty.dll"] = Bytes("x");
            });
            foreach (string path in new[] { "catalog.json", "browser/wayfinch.exe", "browser/wayfinch.dll", "browser/chrome.dll",
                "browser/chrome_elf.dll", "browser/resources.pak", "browser/icudtl.dat" })
            {
                string name = path;
                RefuseKit("a release without " + name, "missing", delegate(Kit kit) { kit.Files.Remove(name); });
            }
            RefuseKit("a release without notices", "notices", delegate(Kit kit)
            {
                kit.Files.Remove("notices/LICENSE (BSD-3).txt");
                kit.Files.Remove("notices/third-party.html");
            });
        }

        private static void Catalogs()
        {
            RefuseKit("a catalog for another base", "browser", delegate(Kit kit)
            {
                kit.Files["browser/wayfinch.dll"] = Bytes("other");
            });
            RefuseKit("an unlisted module", "blocking package", delegate(Kit kit)
            {
                kit.Files["packages/blocking.dll"] = Bytes("x");
            });
            RefuseKit("a listed module without a file", "recall package", delegate(Kit kit)
            {
                kit.Files["packages/recall.dll"] = Bytes("x");
                kit.Catalog("recall");
                kit.Files.Remove("packages/recall.dll");
            });
            RefuseKit("a module with another digest", "recall package", delegate(Kit kit)
            {
                kit.Files["packages/recall.dll"] = Bytes("x");
                kit.Catalog("recall");
                kit.Files["packages/recall.dll"] = Bytes("y");
            });
            RefuseKit("an unknown module", "unknown module", delegate(Kit kit)
            {
                kit.Files["catalog.json"] = Bytes(Encoding.ASCII.GetString(kit.Files["catalog.json"])
                    .Replace("{", "{\"extra\":\"\","));
            });
            RefuseKit("a duplicate catalog key", "catalog is not valid", delegate(Kit kit)
            {
                kit.Files["catalog.json"] = Bytes(Encoding.ASCII.GetString(kit.Files["catalog.json"])
                    .Replace("{", "{\"base\":\"\","));
            });
            RefuseKit("an empty catalog", "browser", delegate(Kit kit) { kit.Files["catalog.json"] = Bytes("{}"); });
            RefuseKit("an oversized catalog", "too large", delegate(Kit kit) { kit.Files["catalog.json"] = new byte[4097]; });
            RefuseKit("an altered catalog", "signed release", delegate(Kit kit)
            {
                byte[] altered = (byte[])kit.Files["catalog.json"].Clone();
                altered[altered.Length - 1] = (byte)' ';
                kit.Swap["catalog.json"] = altered;
            });
        }

        private static void Archives()
        {
            RefuseKit("a missing manifest", "missing manifest.json", delegate(Kit kit) { kit.Omit.Add("manifest.json"); });
            RefuseKit("a missing signature", "missing manifest.sig", delegate(Kit kit) { kit.Omit.Add("manifest.sig"); });
            RefuseKit("a missing file", "signed file list", delegate(Kit kit) { kit.Omit.Add("browser/empty.dll"); });
            RefuseKit("a wrong size", "signed file list", delegate(Kit kit) { kit.Swap["browser/empty.dll"] = Bytes("x"); });
            foreach (string path in new[] { "extra.txt", "browser/", "../evil.dll", "browser\\evil.dll", "Manifest.json" })
            {
                string name = path;
                RefuseKit("unlisted entry " + name, "", delegate(Kit kit)
                {
                    kit.Zip = delegate(ZipArchive zip) { Add(zip, name, Bytes("x")); };
                });
            }
            RefuseKit("a renamed entry", "signed file list", delegate(Kit kit)
            {
                kit.Omit.Add("browser/empty.dll");
                kit.Zip = delegate(ZipArchive zip) { Add(zip, "browser/EMPTY.dll", new byte[0]); };
            });
            foreach (string path in new[] { "manifest.json", "browser/chrome.dll" })
            {
                string name = path;
                RefuseKit("duplicate entry " + name, "duplicate", delegate(Kit kit)
                {
                    kit.Zip = delegate(ZipArchive zip) { Add(zip, name, Bytes("x")); };
                });
            }
            foreach (int attributes in new[] { unchecked((int)0xA1FF0000), 0x41FF0000, 0x10, 0x400 })
            {
                int value = attributes;
                RefuseKit("entry attributes " + value.ToString("x8"), "link or folder", delegate(Kit kit)
                {
                    kit.Omit.Add("browser/empty.dll");
                    kit.Zip = delegate(ZipArchive zip)
                    {
                        zip.CreateEntry("browser/empty.dll").ExternalAttributes = value;
                    };
                });
            }

            byte[] good = File.ReadAllBytes(new Kit().Write());
            RefuseBytes("an empty file", new byte[0]);
            RefuseBytes("a file that is not a ZIP", new byte[4096]);
            RefuseBytes("a truncated ZIP", Slice(good, good.Length / 2));
            RefuseBytes("data after the ZIP", Slice(good, good.Length + 1));
            RefuseBytes("an archive comment", Patch(good, good.Length - 2, 1));
            RefuseBytes("a multi-disk ZIP", Patch(good, good.Length - 18, 1));
            RefuseBytes("a wrong entry count", Patch(Patch(good, good.Length - 14, 5), good.Length - 12, 5));
            RefuseBytes("too many entries", Patch(Patch(good, good.Length - 13, 0x21), good.Length - 11, 0x21));
            RefuseBytes("ZIP64 markers", Patch(Patch(Patch(Patch(good, good.Length - 6, 255), good.Length - 5, 255),
                good.Length - 4, 255), good.Length - 3, 255));
            byte[] control = Patch(good, Listing(good, "browser/empty.dll") + 46, 1);
            Refuse("an entry name with a control character", "invalid name", delegate
            {
                string path = Fresh() + ".wfu";
                File.WriteAllBytes(path, control);
                Payload.Inspect(path);
            });
            Refuse("an oversized ZIP listing", "listing", delegate
            {
                string path = Fresh() + ".wfu";
                using (FileStream file = File.Create(path))
                {
                    file.SetLength(8 << 20);
                    file.Position = file.Length;
                    var end = new byte[22];
                    BitConverter.GetBytes(0x06054b50).CopyTo(end, 0);
                    file.Write(end, 0, end.Length);
                }
                Payload.Inspect(path);
            });
            Refuse("a package over 4 GiB", "too large", delegate
            {
                string path = Fresh() + ".wfu";
                Sparse(path, (4L << 30) + 1);
                Payload.Inspect(path);
            });
            Refuse("a folder as a package", "regular file", delegate { Payload.Inspect(scratch); });

            // The listing states the signed size, but the data expands further.
            Refuse("a compression bomb", "signed release", delegate
            {
                var kit = new Kit();
                kit.Swap["browser/chrome.dll"] = new byte[50000000];
                byte[] bytes = File.ReadAllBytes(kit.Write());
                int size = Listing(bytes, "browser/chrome.dll") + 24;
                BitConverter.GetBytes(kit.Files["browser/chrome.dll"].Length).CopyTo(bytes, size);
                string path = Fresh() + ".wfu";
                File.WriteAllBytes(path, bytes);
                Payload.Inspect(path);
                string target = Fresh();
                try
                {
                    Payload.Extract(path, target, null);
                }
                finally
                {
                    Check(new FileInfo(Path.Combine(target, "browser", "chrome.dll")).Length <= 300000);
                    Check(!File.Exists(Path.Combine(target, "manifest.json")));
                }
            });
            Refuse("same-size altered contents", "signed release: browser/wayfinch.exe", delegate
            {
                var kit = new Kit();
                byte[] altered = (byte[])kit.Files["browser/wayfinch.exe"].Clone();
                altered[0] ^= 1;
                kit.Swap["browser/wayfinch.exe"] = altered;
                Payload.Extract(kit.Write(), Fresh(), null);
            });
        }

        private static void Destinations()
        {
            string package = new Kit().Write();
            Refuse("an existing destination", "new folder", delegate
            {
                string target = Fresh();
                Directory.CreateDirectory(target);
                Payload.Extract(package, target, null);
            });
            Refuse("a file as destination", "new folder", delegate
            {
                string target = Fresh();
                File.WriteAllText(target, "x");
                Payload.Extract(package, target, null);
            });
            Refuse("a missing parent", "", delegate { Payload.Extract(package, Path.Combine(Fresh(), "child"), null); });
            Refuse("a redirected parent", "regular folder", delegate
            {
                string real = Fresh(), link = Fresh();
                Directory.CreateDirectory(real);
                Junction(link, real);
                Payload.Extract(package, Path.Combine(link, "child"), null);
            });
            Pass("an invalid package creates nothing", delegate
            {
                var kit = new Kit();
                kit.Signature = delegate(byte[] bytes) { bytes[0] ^= 1; return bytes; };
                string path = kit.Write(), target = Fresh();
                Expect("signature", delegate { Payload.Extract(path, target, null); });
                Check(!Directory.Exists(target));
            });
        }

        private static void Installed()
        {
            string package = new Kit("blocking").Write();
            Action<string, string, Action<string>> refuse = delegate(string name, string message, Action<string> change)
            {
                Refuse(name, message, delegate
                {
                    string target = Fresh();
                    Payload.Extract(package, target, null);
                    change(target);
                    Payload.VerifyInstalled(target, null);
                });
            };
            Pass("an empty module folder and a matching active module", delegate
            {
                string target = Fresh();
                Payload.Extract(package, target, null);
                string modules = Path.Combine(target, "browser", "wayfinch-modules");
                Directory.CreateDirectory(modules);
                Payload.VerifyInstalled(target, null);
                File.Copy(Path.Combine(target, "packages", "blocking.dll"), Path.Combine(modules, "blocking.dll"));
                Payload.VerifyInstalled(target, null);
            });
            refuse("an altered active module", "signed release", delegate(string target)
            {
                Put(target, "browser/wayfinch-modules/blocking.dll", "module blockinG");
            });
            refuse("an active module that is not in the release", "unknown file", delegate(string target)
            {
                Put(target, "browser/wayfinch-modules/recall.dll", "module recall");
            });
            refuse("a leftover in the module folder", "unknown file", delegate(string target)
            {
                Put(target, "browser/wayfinch-modules/x.tmp", "x");
            });
            refuse("a folder in the module folder", "unknown folder", delegate(string target)
            {
                Directory.CreateDirectory(Path.Combine(target, "browser", "wayfinch-modules", "blocking.dll"));
            });
            refuse("an unknown root file", "unknown file", delegate(string target) { Put(target, "x.txt", "x"); });
            refuse("an unknown browser file", "unknown file", delegate(string target) { Put(target, "browser/version.dll", "x"); });
            refuse("an unknown folder", "unknown folder", delegate(string target)
            {
                Directory.CreateDirectory(Path.Combine(target, "browser", "extra"));
            });
            refuse("a missing file", "missing browser/icudtl.dat", delegate(string target)
            {
                File.Delete(Path.Combine(target, "browser", "icudtl.dat"));
            });
            refuse("a shortened file", "signed release", delegate(string target) { Put(target, "browser/icudtl.dat", "x"); });
            refuse("an altered file", "signed release", delegate(string target)
            {
                Put(target, "browser/icudtl.dat", "Content of icudtl.dat");
            });
            refuse("an altered installed catalog", "signed release", delegate(string target)
            {
                string path = Path.Combine(target, "catalog.json");
                File.WriteAllText(path, File.ReadAllText(path).Replace("base", "Base"));
            });
            refuse("a name with different case", "unknown file", delegate(string target)
            {
                string path = Path.Combine(target, "browser", "icudtl.dat");
                File.Move(path, path + ".x");
                File.Move(path + ".x", Path.Combine(target, "browser", "ICUDTL.dat"));
            });
            refuse("an altered receipt", "signature", delegate(string target)
            {
                File.AppendAllText(Path.Combine(target, "manifest.json"), " ");
            });
            refuse("a missing receipt", "", delegate(string target) { File.Delete(Path.Combine(target, "manifest.sig")); });
            refuse("a redirected notices folder", "link", delegate(string target)
            {
                string moved = Fresh();
                Directory.Move(Path.Combine(target, "notices"), moved);
                Junction(Path.Combine(target, "notices"), moved);
            });
            refuse("a redirected module folder", "link", delegate(string target)
            {
                string empty = Fresh();
                Directory.CreateDirectory(empty);
                Junction(Path.Combine(target, "browser", "wayfinch-modules"), empty);
            });
            Refuse("a redirected installation", "regular folder", delegate
            {
                string target = Fresh(), link = Fresh();
                Payload.Extract(package, target, null);
                Junction(link, target);
                Payload.VerifyInstalled(link, null);
            });
            Pass("Receipt checks only the signed manifest", delegate
            {
                string target = Fresh();
                Payload.Extract(package, target, null);
                File.Delete(Path.Combine(target, "browser", "chrome.dll"));
                Check(Payload.Receipt(target).Build == 7);
                Put(target, "manifest.json", "{}");
                Expect("signature", delegate { Payload.Receipt(target); });
            });
        }

        private static void SetupProgram()
        {
            foreach (string[] modules in new[] { new string[0], new[] { "blocking", "recall" } })
            {
                string[] selected = modules;
                Pass("round trip with a setup program and " + selected.Length + " modules", delegate
                {
                    var kit = new Kit(selected);
                    kit.Files[SetupName] = Program(5000, 0x80, 0x8664);
                    string package = kit.Write(), target = Fresh();
                    Check(Payload.Inspect(package).Files.Length == kit.Files.Count);
                    Payload.Extract(package, target, null);
                    Check(Hash(File.ReadAllBytes(Path.Combine(target, "setup", "WayfinchSetup.exe")))
                        == Hash(kit.Files[SetupName]));
                    Check(Payload.VerifyInstalled(target, null).Files.Length == kit.Files.Count);
                });
            }
            foreach (int size in new[] { 0x46, MaxSetup })
            {
                int length = size;
                Pass("a setup program of " + length + " bytes", delegate
                {
                    var kit = new Kit();
                    kit.Files[SetupName] = Program(length, 0x40, 0x8664);
                    string target = Fresh();
                    Payload.Extract(kit.Write(), target, null);
                    Payload.VerifyInstalled(target, null);
                });
            }
            Action<string, string, byte[]> refuseContents = delegate(string name, string message, byte[] contents)
            {
                RefuseKit(name, message, delegate(Kit kit) { kit.Files[SetupName] = contents; });
            };
            refuseContents("an empty setup program", "empty or too large", new byte[0]);
            refuseContents("a setup program over 8 MiB", "empty or too large", Program(MaxSetup + 1, 0x80, 0x8664));
            refuseContents("a setup program of 1 byte", "not an x64", Bytes("M"));
            refuseContents("a text file as setup", "not an x64", Bytes(new string('x', 500)));
            refuseContents("an x86 setup program", "not an x64", Program(500, 0x80, 0x014C));
            refuseContents("an Arm64 setup program", "not an x64", Program(500, 0x80, 0xAA64));
            refuseContents("a setup program cut inside its DOS header", "not an x64", Slice(Program(500, 0x80, 0x8664), 0x3F));
            refuseContents("a setup program cut inside its PE header", "not an x64", Slice(Program(500, 0x80, 0x8664), 0x85));
            foreach (uint offset in new[] { 495u, 0x7FFFFFFFu, 0xFFFFFFFFu })
            {
                byte[] contents = Program(500, 0x80, 0x8664);
                BitConverter.GetBytes(offset).CopyTo(contents, 0x3C);
                refuseContents("a PE header at " + offset, "not an x64", contents);
            }
            refuseContents("a setup program without a DOS signature", "not an x64", Patch(Program(500, 0x80, 0x8664), 0, 0));
            refuseContents("a setup program without a PE signature", "not an x64", Patch(Program(500, 0x80, 0x8664), 0x80, 0));

            RefuseKit("a signed setup program that is not in the ZIP", "signed file list", delegate(Kit kit)
            {
                kit.Files[SetupName] = Program(500, 0x80, 0x8664);
                kit.Omit.Add(SetupName);
            });
            RefuseKit("a setup program that is not signed", "signed file list", delegate(Kit kit)
            {
                kit.Zip = delegate(ZipArchive zip) { Add(zip, SetupName, Program(500, 0x80, 0x8664)); };
            });
            RefuseKit("an altered setup program", "signed release: " + SetupName, delegate(Kit kit)
            {
                kit.Files[SetupName] = Program(500, 0x80, 0x8664);
                kit.Swap[SetupName] = Patch(kit.Files[SetupName], 499, 1);
            });
            RefuseKit("a longer setup program", "signed file list", delegate(Kit kit)
            {
                kit.Files[SetupName] = Program(500, 0x80, 0x8664);
                kit.Swap[SetupName] = Program(501, 0x80, 0x8664);
            });

            var signed = new Kit();
            signed.Files[SetupName] = Program(500, 0x80, 0x8664);
            string with = signed.Write(), without = new Kit().Write();
            Action<string, string, string, Action<string>> refuse =
                delegate(string name, string message, string package, Action<string> change)
            {
                Refuse("installed: " + name, message, delegate
                {
                    string target = Fresh();
                    Payload.Extract(package, target, null);
                    change(target);
                    Payload.VerifyInstalled(target, null);
                });
            };
            // Extract refuses this package, so the installation is laid out by hand.
            Refuse("installed: a signed setup program for another platform", "not an x64", delegate
            {
                var kit = new Kit();
                kit.Files[SetupName] = Program(500, 0x80, 0x014C);
                string target = Fresh();
                using (ZipArchive zip = new ZipArchive(File.OpenRead(kit.Write()), ZipArchiveMode.Read))
                {
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        string path = Path.Combine(target, entry.FullName.Replace('/', '\\'));
                        Directory.CreateDirectory(Path.GetDirectoryName(path));
                        using (Stream input = entry.Open())
                        using (FileStream output = File.Create(path))
                            input.CopyTo(output);
                    }
                }
                Payload.VerifyInstalled(target, null);
            });
            refuse("a missing setup program", "missing " + SetupName, with, delegate(string target)
            {
                File.Delete(Path.Combine(target, "setup", "WayfinchSetup.exe"));
            });
            refuse("a missing setup folder", "missing " + SetupName, with, delegate(string target)
            {
                Directory.Delete(Path.Combine(target, "setup"), true);
            });
            refuse("an altered setup program", "signed release: " + SetupName, with, delegate(string target)
            {
                File.WriteAllBytes(Path.Combine(target, "setup", "WayfinchSetup.exe"),
                    Patch(signed.Files[SetupName], 499, 1));
            });
            refuse("a shortened setup program", "signed release: " + SetupName, with, delegate(string target)
            {
                File.WriteAllBytes(Path.Combine(target, "setup", "WayfinchSetup.exe"), Program(499, 0x80, 0x8664));
            });
            refuse("another file in the setup folder", "unknown file", with, delegate(string target)
            {
                Put(target, "setup/other.exe", "x");
            });
            refuse("a renamed setup program", "unknown file", with, delegate(string target)
            {
                string folder = Path.Combine(target, "setup");
                File.Move(Path.Combine(folder, "WayfinchSetup.exe"), Path.Combine(folder, "WayfinchSetup2.exe"));
            });
            refuse("a redirected setup folder", "link", with, delegate(string target)
            {
                string moved = Fresh();
                Directory.Move(Path.Combine(target, "setup"), moved);
                Junction(Path.Combine(target, "setup"), moved);
            });
            refuse("a setup program that is not in the release", "unknown folder", without, delegate(string target)
            {
                Put(target, SetupName, "x");
            });
        }

        private static void RuntimeFiles()
        {
            const string Log = "browser/debug.log";
            const string Blocking = "browser/wayfinch-modules/blocking.dll.";
            const string Recall = "browser/wayfinch-modules/recall.dll.";
            // No modules are signed here, so none of these names has a digest.
            string package = new Kit().Write();
            Func<string> install = delegate
            {
                string target = Fresh();
                Payload.Extract(package, target, null);
                Directory.CreateDirectory(Path.Combine(target, "browser", "wayfinch-modules"));
                return target;
            };
            Pass("an installed log and interrupted module copies", delegate
            {
                string target = install();
                Put(target, Log, "");
                Payload.VerifyInstalled(target, null);
                Put(target, Log, "log");
                Put(target, Blocking + Digits + ".tmp", "partial");
                Put(target, Recall + Digits + ".tmp", "");
                Put(target, Recall + new string('f', 32) + ".tmp", "x");
                Check(Payload.VerifyInstalled(target, null).Build == 7);
                Check(File.ReadAllText(Path.Combine(target, "browser", "debug.log")) == "log");
            });
            foreach (string path in new[] { Log, Blocking + Digits + ".tmp", Recall + Digits + ".tmp" })
            {
                string name = path;
                long limit = name == Log ? 16L << 20 : 64L << 20;
                Pass("the largest " + name, delegate
                {
                    string target = install();
                    Sparse(Path.Combine(target, name.Replace('/', '\\')), limit);
                    Payload.VerifyInstalled(target, null);
                });
                Refuse("an oversized " + name, "unknown file: " + name, delegate
                {
                    string target = install();
                    Sparse(Path.Combine(target, name.Replace('/', '\\')), limit + 1);
                    Payload.VerifyInstalled(target, null);
                });
                Refuse("a folder named " + name, "unknown folder: " + name, delegate
                {
                    string target = install();
                    Directory.CreateDirectory(Path.Combine(target, name.Replace('/', '\\')));
                    Payload.VerifyInstalled(target, null);
                });
                Refuse("a link named " + name, "link: " + name, delegate
                {
                    string target = install(), other = Fresh();
                    Directory.CreateDirectory(other);
                    Junction(Path.Combine(target, name.Replace('/', '\\')), other);
                    Payload.VerifyInstalled(target, null);
                });
                Refuse("a fresh copy that already has " + name, "unknown file: " + name, delegate
                {
                    string target = Fresh();
                    Payload.Extract(package, target, delegate { Put(target, name, "x"); });
                });
            }
            foreach (string path in new[] { "debug.log", "browser/Debug.log", "browser/debug.log.old", "browser/debug.log.exe",
                "browser/debug.txt", "browser/chrome_debug.log", "browser/locales/debug.log", "notices/debug.log",
                "browser/wayfinch-modules/debug.log", "browser/blocking.dll." + Digits + ".tmp",
                Blocking + "tmp", Blocking + Digits, Blocking + Digits + ".dll", Blocking + Digits + ".TMP",
                Blocking + Digits + ".tmp.exe", Blocking + Digits.Substring(1) + ".tmp", Blocking + Digits + "0.tmp",
                Blocking + Digits.ToUpperInvariant() + ".tmp", Blocking + Digits.Substring(1) + "g.tmp",
                "browser/wayfinch-modules/Blocking.dll." + Digits + ".tmp",
                "browser/wayfinch-modules/other.dll." + Digits + ".tmp",
                "browser/wayfinch-modules/" + Digits + ".tmp" })
            {
                string name = path;
                Refuse("an installed file " + name, "unknown file: " + name, delegate
                {
                    string target = install();
                    Put(target, name, "x");
                    Payload.VerifyInstalled(target, null);
                });
            }
            Refuse("a damaged file beside a runtime file", "signed release: browser/icudtl.dat", delegate
            {
                string target = install();
                Put(target, Log, "log");
                Put(target, "browser/icudtl.dat", "Content of icudtl.dat");
                Payload.VerifyInstalled(target, null);
            });
        }

        // The smallest headers that identify a Windows program. It cannot run.
        private static byte[] Program(int size, int header, int machine)
        {
            var contents = new byte[size];
            Bytes("MZ").CopyTo(contents, 0);
            BitConverter.GetBytes(header).CopyTo(contents, 0x3C);
            Bytes("PE").CopyTo(contents, header);
            BitConverter.GetBytes((ushort)machine).CopyTo(contents, header + 4);
            return contents;
        }

        private static void Edit(string name, string message, string from, string to)
        {
            RefuseManifest(name, message, delegate(string text)
            {
                Check(text.Contains(from));
                return text.Replace(from, to);
            });
        }

        private static void RefuseManifest(string name, string message, Func<string, string> change)
        {
            RefuseKit(name, message, delegate(Kit kit) { kit.Manifest = change; });
        }

        private static void RefuseKit(string name, string message, Action<Kit> change)
        {
            var kit = new Kit();
            change(kit);
            string package = kit.Write();
            Refuse(name, message, delegate { Payload.Inspect(package); });
        }

        private static void RefuseBytes(string name, byte[] contents)
        {
            string path = Fresh() + ".wfu";
            File.WriteAllBytes(path, contents);
            Refuse(name, "", delegate { Payload.Inspect(path); });
        }

        private static void Refuse(string name, string message, Action action)
        {
            Pass("refuses " + name, delegate { Expect(message, action); });
        }

        // Only deliberate errors count. A stray null reference is a failure.
        private static void Expect(string message, Action action)
        {
            try
            {
                action();
            }
            catch (Exception e)
            {
                if ((e is IOException || e is InvalidDataException || e is CryptographicException)
                    && e.Message.IndexOf(message, StringComparison.OrdinalIgnoreCase) >= 0)
                    return;
                throw;
            }
            throw new Exception("It was accepted.");
        }

        private static void Pass(string name, Action action)
        {
            try
            {
                action();
                passed++;
            }
            catch (Exception e)
            {
                failed++;
                Console.WriteLine("FAILED " + name + ": " + e);
            }
        }

        private static void Check(bool condition)
        {
            if (!condition)
                throw new Exception("Check failed.");
        }

        private static string Fresh()
        {
            return Path.Combine(scratch, "t" + ++counter);
        }

        private static byte[] Bytes(string text)
        {
            return Encoding.ASCII.GetBytes(text);
        }

        private static string Hash(byte[] contents)
        {
            using (var sha = new SHA256Cng())
                return BitConverter.ToString(sha.ComputeHash(contents)).Replace("-", "").ToLowerInvariant();
        }

        private static byte[] Sign(byte[] contents)
        {
            return key.SignData(contents, HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
        }

        private static string Entry(string path, byte[] contents)
        {
            return "{\"path\":\"" + path + "\",\"size\":" + contents.Length + ",\"sha256\":\"" + Hash(contents) + "\"}";
        }

        private static void Add(ZipArchive archive, string name, byte[] contents)
        {
            using (Stream output = archive.CreateEntry(name).Open())
                output.Write(contents, 0, contents.Length);
        }

        private static void Put(string root, string name, string contents)
        {
            string path = Path.Combine(root, name.Replace('/', '\\'));
            Directory.CreateDirectory(Path.GetDirectoryName(path));
            File.WriteAllText(path, contents);
        }

        private static byte[] Slice(byte[] contents, int length)
        {
            Array.Resize(ref contents, length);
            return contents;
        }

        private static byte[] Patch(byte[] contents, int position, byte value)
        {
            var copy = (byte[])contents.Clone();
            copy[position] = value;
            return copy;
        }

        // Finds the central directory record for a name.
        private static int Listing(byte[] zip, string name)
        {
            for (int i = zip.Length - 46; i >= 0; i--)
            {
                if (BitConverter.ToUInt32(zip, i) == 0x02014b50
                    && Encoding.ASCII.GetString(zip, i + 46, BitConverter.ToUInt16(zip, i + 28)) == name)
                    return i;
            }
            throw new Exception("No entry named " + name);
        }

        private static void Junction(string link, string target)
        {
            Command("cmd.exe", "/d /c mklink /J \"" + link + "\" \"" + target + "\"");
        }

        private static void Sparse(string path, long length)
        {
            File.WriteAllBytes(path, new byte[0]);
            Command("fsutil.exe", "sparse setflag \"" + path + "\"");
            using (FileStream file = File.OpenWrite(path))
                file.SetLength(length);
        }

        private static void Command(string program, string arguments)
        {
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, program), arguments);
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            start.RedirectStandardOutput = true;
            using (Process process = Process.Start(start))
            {
                process.StandardOutput.ReadToEnd();
                process.WaitForExit();
                if (process.ExitCode != 0)
                    throw new Exception(program + " failed");
            }
        }
    }
}
