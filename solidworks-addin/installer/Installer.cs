// Build with .NET Framework 4.8 csc.exe /langversion:5 /platform:x64.
// Embed the reviewed ZIP using /resource:payload.zip,payload.zip.
// This source never downloads prerequisites, starts SOLIDWORKS, or kills processes.
using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Reflection;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Win32;

[assembly: AssemblyTitle("制前 SOLIDWORKS 插件安装器")]
[assembly: AssemblyVersion("0.12.0.0")]
[assembly: AssemblyFileVersion("0.12.0.0")]

namespace ZhiqianReview.Installer
{
    internal static class Program
    {
        [STAThread]
        private static int Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--verify-only")
            {
                try { Package.Process(null, null); Console.WriteLine("payload 校验通过；未安装或修改注册表。"); return 0; }
                catch (Exception ex) { Console.Error.WriteLine("payload 校验失败：" + ex.Message); return 1; }
            }
            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);
            Application.Run(new InstallerForm());
            return 0;
        }
    }

    internal static class Product
    {
        internal const string Version = "0.12.0";
        internal const string AssemblyVersion = "0.12.0.0";
        internal const string Guid = "{D5356374-629E-4C6B-BA23-C32E61F50267}";
        internal const string ClassName = "ZhiqianReview.ReviewAddin";
        internal const string ProgId = "Zhiqian.SolidWorks.ReviewAddin";
        internal const string Dll = "Zhiqian.SolidWorks.Review.dll";
        internal const string Title = "制前 · 零件设计审查";
        internal const string Description = "制前本机几何预检：定位加工风险，结果仍需厂家确认。";
        internal const string Marker = ".zhiqian-installed.txt";
        internal const string HashFile = "SHA256SUMS.txt";
        internal static string Parent { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ZhiqianReview", "SolidWorksAddin"); } }
        internal static string DirectoryPath { get { return Path.Combine(Parent, Version); } }
        internal static string DllPath { get { return Path.Combine(DirectoryPath, Dll); } }
        internal static string MarkerText { get { return "ZhiqianReview\r\n" + Guid + "\r\n" + Version + "\r\n"; } }
    }

    internal static class SafePaths
    {
        internal static string Relative(string name)
        {
            if (String.IsNullOrEmpty(name) || name.Length > 230 || Path.IsPathRooted(name)) throw new InvalidDataException("安装包路径无效。");
            string path = name.Replace('\\', '/');
            if (path.StartsWith("/", StringComparison.Ordinal) || path.IndexOfAny(new char[] { ':', '\0', '<', '>', '"', '|', '?', '*' }) >= 0)
                throw new InvalidDataException("安装包包含绝对路径或非法路径：" + name);
            foreach (string part in path.Split('/'))
            {
                if (part.Length == 0 || part == "." || part == ".." || part.EndsWith(".", StringComparison.Ordinal) || part.EndsWith(" ", StringComparison.Ordinal))
                    throw new InvalidDataException("安装包路径不能包含空段、上级目录或 Windows 别名：" + name);
                string stem = part.Split('.')[0];
                if (Regex.IsMatch(stem, "^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$", RegexOptions.IgnoreCase))
                    throw new InvalidDataException("安装包包含 Windows 保留文件名。");
            }
            return path;
        }

        internal static bool Approved(string relative)
        {
            string p = Relative(relative);
            if (p == Product.HashFile || p == "payload-manifest.json" || p == Product.Dll || p == "sw_service.py" || p == "安装说明.txt") return true;
            if (p == "Microsoft.Web.WebView2.Core.dll" || p == "Microsoft.Web.WebView2.WinForms.dll" || p == "WebView2Loader.dll") return true;
            if (p == "SolidWorks.Interop.sldworks.dll" || p == "SolidWorks.Interop.swconst.dll" || p == "SolidWorks.Interop.swpublished.dll") return true;
            if (p.StartsWith("app/", StringComparison.Ordinal) || p.StartsWith("runtime/", StringComparison.Ordinal) || p.StartsWith("licenses/", StringComparison.Ordinal) || p.StartsWith("icons/", StringComparison.Ordinal) || p.StartsWith("runtimes/win-x64/native/", StringComparison.Ordinal)) return true;
            return p.IndexOf('/') < 0 && Regex.IsMatch(p, "^[A-Za-z0-9_.-]+\\.(png|bmp|ico)$", RegexOptions.IgnoreCase);
        }

        internal static string Under(string root, string relative)
        {
            string fullRoot = Path.GetFullPath(root).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
            string full = Path.GetFullPath(Path.Combine(fullRoot, Relative(relative).Replace('/', Path.DirectorySeparatorChar)));
            if (!full.StartsWith(fullRoot, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("路径超出固定安装目录。");
            return full;
        }

        internal static void NoLinks(string path)
        {
            string current = Path.GetFullPath(path);
            while (!String.IsNullOrEmpty(current))
            {
                if ((File.Exists(current) || Directory.Exists(current)) && (File.GetAttributes(current) & FileAttributes.ReparsePoint) != 0)
                    throw new IOException("安装路径包含符号链接或重解析点，请改用普通目录：" + current);
                string parent = Path.GetDirectoryName(current);
                if (parent == current) break;
                current = parent;
            }
        }

        internal static void CheckFixedInstall()
        {
            string expected = Path.GetFullPath(Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), "ZhiqianReview", "SolidWorksAddin", Product.Version));
            if (!String.Equals(expected, Path.GetFullPath(Product.DirectoryPath), StringComparison.OrdinalIgnoreCase)) throw new IOException("安装目录校验失败。");
            NoLinks(Product.DirectoryPath);
        }

        internal static void CleanTemporaryTree(string directory)
        {
            string full = Path.GetFullPath(directory), parent = Path.GetFullPath(Product.Parent);
            string name = Path.GetFileName(full);
            if (!String.Equals(Path.GetDirectoryName(full), parent, StringComparison.OrdinalIgnoreCase) ||
                !(name.StartsWith(".stage-" + Product.Version + "-", StringComparison.Ordinal) || name.StartsWith(".backup-" + Product.Version + "-", StringComparison.Ordinal)))
                throw new IOException("拒绝清理非本安装器的临时目录。");
            NoLinks(full);
            if (Directory.Exists(full)) CleanTree(full);
        }

        private static void CleanTree(string directory)
        {
            NoLinks(directory);
            foreach (string file in Directory.GetFiles(directory)) { NoLinks(file); File.Delete(file); }
            foreach (string child in Directory.GetDirectories(directory)) CleanTree(child);
            Directory.Delete(directory, false);
        }

        internal static void RemoveEmptyParents(string directory)
        {
            string root = Path.GetFullPath(Product.DirectoryPath).TrimEnd('\\') + "\\";
            string current = directory;
            while (current != null && (String.Equals(current, Product.DirectoryPath, StringComparison.OrdinalIgnoreCase) || Path.GetFullPath(current).StartsWith(root, StringComparison.OrdinalIgnoreCase)))
            {
                NoLinks(current);
                if (!Directory.Exists(current) || Directory.GetFileSystemEntries(current).Length != 0) break;
                Directory.Delete(current, false);
                if (String.Equals(current, Product.DirectoryPath, StringComparison.OrdinalIgnoreCase)) break;
                current = Path.GetDirectoryName(current);
            }
        }
    }

    internal static class Package
    {
        private const long MaximumFile = 512L * 1024 * 1024;
        private const long MaximumTotal = 3L * 1024 * 1024 * 1024;

        internal static Dictionary<string, string> Process(string target, Action<int, string> progress)
        {
            using (Stream source = Assembly.GetExecutingAssembly().GetManifestResourceStream("payload.zip"))
            {
                if (source == null) throw new InvalidDataException("缺少嵌入资源 payload.zip，请使用完整安装包。");
                using (ZipArchive zip = new ZipArchive(source, ZipArchiveMode.Read, false))
                {
                    if (zip.Entries.Count > 30000) throw new InvalidDataException("安装包文件数量异常。");
                    var entries = new Dictionary<string, ZipArchiveEntry>(StringComparer.OrdinalIgnoreCase);
                    long total = 0;
                    foreach (ZipArchiveEntry entry in zip.Entries)
                    {
                        int kind = (entry.ExternalAttributes >> 16) & 0xF000;
                        if (kind == 0xA000 || (entry.ExternalAttributes & (int)FileAttributes.ReparsePoint) != 0 || (kind != 0 && kind != 0x8000 && kind != 0x4000))
                            throw new InvalidDataException("安装包不允许链接或特殊文件。");
                        bool directory = entry.FullName.EndsWith("/", StringComparison.Ordinal);
                        string relative = SafePaths.Relative(directory ? entry.FullName.TrimEnd('/') : entry.FullName);
                        if (entries.ContainsKey(relative)) throw new InvalidDataException("安装包含重复路径：" + relative);
                        entries.Add(relative, entry);
                        if (directory) continue;
                        if (!SafePaths.Approved(relative)) throw new InvalidDataException("安装包文件不在允许的程序范围：" + relative);
                        if (entry.Length < 0 || entry.Length > MaximumFile || (total += entry.Length) > MaximumTotal) throw new InvalidDataException("安装包展开大小异常。");
                    }
                    ZipArchiveEntry sums;
                    if (!entries.TryGetValue(Product.HashFile, out sums) || sums.Length > 4 * 1024 * 1024) throw new InvalidDataException("缺少有效 SHA256SUMS.txt。");
                    string text;
                    using (var reader = new StreamReader(sums.Open(), Encoding.UTF8, true)) text = reader.ReadToEnd();
                    Dictionary<string, string> hashes = ReadHashes(text);
                    if (!hashes.ContainsKey(Product.Dll) || !hashes.ContainsKey("sw_service.py")) throw new InvalidDataException("安装包缺少插件主程序。");
                    foreach (var item in entries)
                        if (!item.Value.FullName.EndsWith("/", StringComparison.Ordinal) && item.Key != Product.HashFile && !hashes.ContainsKey(item.Key))
                            throw new InvalidDataException("文件未列入 SHA256 白名单：" + item.Key);
                    int index = 0;
                    byte[] buffer = new byte[1024 * 1024];
                    foreach (var item in hashes.OrderBy(p => p.Key, StringComparer.OrdinalIgnoreCase))
                    {
                        ZipArchiveEntry entry;
                        if (!entries.TryGetValue(item.Key, out entry) || entry.FullName.EndsWith("/", StringComparison.Ordinal)) throw new InvalidDataException("缺少清单文件：" + item.Key);
                        string destination = target == null ? null : SafePaths.Under(target, item.Key);
                        if (destination != null) { SafePaths.NoLinks(destination); Directory.CreateDirectory(Path.GetDirectoryName(destination)); }
                        using (Stream input = entry.Open())
                        using (Stream output = destination == null ? (Stream)Stream.Null : new FileStream(destination, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        using (SHA256 sha = SHA256.Create())
                        {
                            int count; long written = 0;
                            while ((count = input.Read(buffer, 0, buffer.Length)) > 0)
                            {
                                written += count;
                                if (written > MaximumFile || written > entry.Length) throw new InvalidDataException("展开大小不符：" + item.Key);
                                sha.TransformBlock(buffer, 0, count, null, 0); output.Write(buffer, 0, count);
                            }
                            sha.TransformFinalBlock(new byte[0], 0, 0);
                            string actual = BitConverter.ToString(sha.Hash).Replace("-", "").ToLowerInvariant();
                            if (written != entry.Length || !String.Equals(actual, item.Value, StringComparison.OrdinalIgnoreCase)) throw new InvalidDataException("SHA256 校验失败：" + item.Key);
                        }
                        index++;
                        if (progress != null) progress(index * 70 / Math.Max(1, hashes.Count), "校验 " + index + "/" + hashes.Count + " · " + item.Key);
                    }
                    if (target != null) File.WriteAllText(SafePaths.Under(target, Product.HashFile), text, new UTF8Encoding(false));
                    return hashes;
                }
            }
        }

        private static Dictionary<string, string> ReadHashes(string text)
        {
            var result = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            using (var reader = new StringReader(text))
            {
                string line;
                while ((line = reader.ReadLine()) != null)
                {
                    if (String.IsNullOrWhiteSpace(line) || line.StartsWith("#", StringComparison.Ordinal)) continue;
                    if (line.Length < 67 || !Regex.IsMatch(line.Substring(0, 64), "^[0-9A-Fa-f]{64}$") || !Char.IsWhiteSpace(line[64])) throw new InvalidDataException("SHA256 清单格式错误。");
                    string name = line.Substring(64).TrimStart(' ', '\t');
                    if (name.StartsWith("*", StringComparison.Ordinal)) name = name.Substring(1);
                    name = SafePaths.Relative(name);
                    if (name == Product.HashFile || !SafePaths.Approved(name) || result.ContainsKey(name)) throw new InvalidDataException("SHA256 白名单含非法或重复路径。");
                    result.Add(name, line.Substring(0, 64));
                }
            }
            if (result.Count == 0) throw new InvalidDataException("SHA256 白名单为空。");
            return result;
        }
    }

    internal static class EnvironmentChecks
    {
        internal static bool IsAdministrator()
        {
            using (WindowsIdentity identity = WindowsIdentity.GetCurrent()) return new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator);
        }

        internal static bool SolidWorksInstalled()
        {
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.ClassesRoot, RegistryView.Registry64))
            using (RegistryKey key = root.OpenSubKey(@"SldWorks.Application\CLSID"))
                return key != null && !String.IsNullOrEmpty(key.GetValue(null) as string);
        }

        internal static bool HasWebView2()
        {
            const string path = @"Software\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}";
            foreach (RegistryHive hive in new RegistryHive[] { RegistryHive.LocalMachine, RegistryHive.CurrentUser })
                foreach (RegistryView view in new RegistryView[] { RegistryView.Registry32, RegistryView.Registry64 })
                    using (RegistryKey root = RegistryKey.OpenBaseKey(hive, view))
                    using (RegistryKey key = root.OpenSubKey(path))
                    {
                        Version version;
                        if (key != null && System.Version.TryParse(key.GetValue("pv") as string, out version) && version > new Version(0, 0, 0, 0)) return true;
                    }
            return false;
        }

        internal static bool HasFramework48()
        {
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry32))
            using (RegistryKey key = root.OpenSubKey(@"SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full"))
                return key != null && Convert.ToInt32(key.GetValue("Release", 0), CultureInfo.InvariantCulture) >= 528040;
        }

        internal static bool SolidWorksRunning() { return Process.GetProcessesByName("SLDWORKS").Length != 0; }

        internal static bool AddinLoaded()
        {
            foreach (Process process in Process.GetProcessesByName("SLDWORKS"))
                using (process)
                {
                    try
                    {
                        foreach (ProcessModule module in process.Modules)
                            if (String.Equals(module.FileName, Product.DllPath, StringComparison.OrdinalIgnoreCase)) return true;
                    }
                    catch (Win32Exception) { /* Exclusive file-open checks below remain authoritative. */ }
                    catch (InvalidOperationException) { /* The process may have exited during inspection. */ }
                }
            return false;
        }

        internal static void CheckPrerequisites()
        {
            if (!Environment.Is64BitOperatingSystem || !Environment.Is64BitProcess) throw new InvalidOperationException("本安装包需要 Windows x64；请使用 64 位正式安装器。");
            if (!IsAdministrator()) throw new InvalidOperationException("标准 SOLIDWORKS 加载项注册需要管理员权限，请通过 Windows UAC 启动正式安装器。");
            if (!HasFramework48()) throw new InvalidOperationException("未检测到 .NET Framework 4.8。请先由系统管理员安装微软官方离线运行库，本安装器不会联网下载。");
            if (!SolidWorksInstalled()) throw new InvalidOperationException("未检测到已注册的 64 位 SOLIDWORKS。请先安装或修复 SOLIDWORKS，再运行本安装器。");
            if (!HasWebView2()) throw new InvalidOperationException("未检测到 Microsoft Edge WebView2 Runtime。请先安装微软官方 x64 Evergreen 离线运行库；本安装器不会静默下载或安装它。");
        }
    }

    internal sealed class RegistryTree
    {
        internal readonly Dictionary<string, object> Values = new Dictionary<string, object>();
        internal readonly Dictionary<string, RegistryValueKind> Kinds = new Dictionary<string, RegistryValueKind>();
        internal readonly Dictionary<string, RegistryTree> Children = new Dictionary<string, RegistryTree>();
        internal static RegistryTree Read(RegistryKey key)
        {
            if (key == null) return null;
            var tree = new RegistryTree();
            foreach (string name in key.GetValueNames()) { tree.Values[name] = key.GetValue(name, null, RegistryValueOptions.DoNotExpandEnvironmentNames); tree.Kinds[name] = key.GetValueKind(name); }
            foreach (string name in key.GetSubKeyNames()) using (RegistryKey child = key.OpenSubKey(name)) tree.Children[name] = Read(child);
            return tree;
        }
        internal void Write(RegistryKey key)
        {
            foreach (var value in Values) key.SetValue(value.Key, value.Value, Kinds[value.Key]);
            foreach (var child in Children) using (RegistryKey sub = key.CreateSubKey(child.Key)) child.Value.Write(sub);
        }
    }

    internal sealed class RegistryBackup
    {
        internal RegistryHive Hive;
        internal string Path;
        internal RegistryTree Tree;
        internal static RegistryBackup Capture(RegistryHive hive, string path)
        {
            using (RegistryKey root = RegistryKey.OpenBaseKey(hive, RegistryView.Registry64))
            using (RegistryKey key = root.OpenSubKey(path)) return new RegistryBackup { Hive = hive, Path = path, Tree = RegistryTree.Read(key) };
        }
        internal void Restore()
        {
            using (RegistryKey root = RegistryKey.OpenBaseKey(Hive, RegistryView.Registry64))
            {
                root.DeleteSubKeyTree(Path, false);
                if (Tree != null) using (RegistryKey key = root.CreateSubKey(Path)) Tree.Write(key);
            }
        }
    }

    internal static class Registration
    {
        internal static string ComPath { get { return @"Software\Classes\CLSID\" + Product.Guid; } }
        internal static string ProgIdPath { get { return @"Software\Classes\" + Product.ProgId; } }
        internal static string AddinPath { get { return @"Software\SolidWorks\Addins\" + Product.Guid; } }
        internal static string StartupPath { get { return @"Software\SolidWorks\AddInsStartup\" + Product.Guid; } }

        internal static List<RegistryBackup> Backup()
        {
            return new List<RegistryBackup> {
                RegistryBackup.Capture(RegistryHive.LocalMachine, ComPath), RegistryBackup.Capture(RegistryHive.LocalMachine, ProgIdPath),
                RegistryBackup.Capture(RegistryHive.LocalMachine, AddinPath), RegistryBackup.Capture(RegistryHive.CurrentUser, StartupPath) };
        }

        internal static string CodeBaseForPath(string dllPath)
        {
            // Match the .NET Framework RegAsm /codebase representation: keep
            // spaces and Unicode characters literal in this local file URI.
            // Percent-encoding this value prevented COM activation in SW.
            return "file:///" + System.IO.Path.GetFullPath(dllPath).Replace('\\', '/');
        }

        internal static bool MatchesCodeBase(string codebase, string dllPath)
        {
            // The prior installer wrote AbsoluteUri. Recognize exactly that
            // legacy representation for this same install, so repair/removal
            // remain possible. Compare only these two exact forms; do not
            // decode or normalize arbitrary incoming URI values.
            return String.Equals(codebase, CodeBaseForPath(dllPath), StringComparison.OrdinalIgnoreCase) ||
                String.Equals(codebase, new Uri(System.IO.Path.GetFullPath(dllPath)).AbsoluteUri, StringComparison.OrdinalIgnoreCase);
        }

        internal static void Register(string assemblyFullName)
        {
            string codebase = CodeBaseForPath(Product.DllPath);
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            {
                using (RegistryKey clsid = root.CreateSubKey(ComPath))
                {
                    clsid.SetValue(null, Product.ClassName);
                    using (RegistryKey prog = clsid.CreateSubKey("ProgId")) prog.SetValue(null, Product.ProgId);
                    using (RegistryKey server = clsid.CreateSubKey("InprocServer32"))
                    {
                        // Only supersede registrations pointing to our known release directories.
                        foreach (string release in new[] { "0.8.0", "0.9.0", "0.10.0", "0.11.0" })
                        {
                            string prior = release + ".0";
                            bool removePrior = false;
                            using (RegistryKey previous = server.OpenSubKey(prior))
                            {
                                removePrior = previous != null &&
                                    String.Equals(previous.GetValue("Class") as string, Product.ClassName, StringComparison.Ordinal) &&
                                    MatchesCodeBase(previous.GetValue("CodeBase") as string, Path.Combine(Product.Parent, release, Product.Dll));
                            }
                            if (removePrior) server.DeleteSubKey(prior, false);
                        }
                        server.SetValue(null, "mscoree.dll"); server.SetValue("ThreadingModel", "Both");
                        WriteManaged(server, assemblyFullName, codebase);
                        using (RegistryKey version = server.CreateSubKey(Product.AssemblyVersion)) WriteManaged(version, assemblyFullName, codebase);
                    }
                }
                using (RegistryKey prog = root.CreateSubKey(ProgIdPath))
                {
                    prog.SetValue(null, Product.Title);
                    using (RegistryKey id = prog.CreateSubKey("CLSID")) id.SetValue(null, Product.Guid);
                }
                using (RegistryKey addin = root.CreateSubKey(AddinPath))
                {
                    addin.SetValue(null, 0, RegistryValueKind.DWord); addin.SetValue("Title", Product.Title); addin.SetValue("Description", Product.Description);
                }
            }
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64))
            using (RegistryKey startup = root.CreateSubKey(StartupPath)) startup.SetValue(null, 1, RegistryValueKind.DWord);
        }

        private static void WriteManaged(RegistryKey key, string fullName, string codebase)
        {
            key.SetValue("Class", Product.ClassName); key.SetValue("Assembly", fullName);
            key.SetValue("RuntimeVersion", "v4.0.30319"); key.SetValue("CodeBase", codebase);
        }

        internal static bool PointsToThisInstall()
        {
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (RegistryKey key = root.OpenSubKey(ComPath + @"\InprocServer32"))
            {
                if (key == null) return true;
                return String.Equals(key.GetValue("Class") as string, Product.ClassName, StringComparison.Ordinal) &&
                    MatchesCodeBase(key.GetValue("CodeBase") as string, Product.DllPath);
            }
        }

        internal static bool HasMachineRegistration()
        {
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            using (RegistryKey key = root.OpenSubKey(ComPath + @"\InprocServer32"))
                return key != null && MatchesCodeBase(key.GetValue("CodeBase") as string, Product.DllPath);
        }

        internal static void Unregister()
        {
            if (!PointsToThisInstall()) throw new InvalidOperationException("本 GUID 已指向其它版本；为保护该版本，未移除其注册信息。");
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.LocalMachine, RegistryView.Registry64))
            {
                root.DeleteSubKeyTree(ComPath, false); root.DeleteSubKeyTree(ProgIdPath, false); root.DeleteSubKeyTree(AddinPath, false);
            }
            using (RegistryKey root = RegistryKey.OpenBaseKey(RegistryHive.CurrentUser, RegistryView.Registry64)) root.DeleteSubKeyTree(StartupPath, false);
        }
    }

    internal sealed class FileChange { internal string Destination; internal string Backup; }

    internal static class Operations
    {
        private const string Locked = "插件文件正在使用，未关闭任何进程。请在 SOLIDWORKS 的“工具 → 加载项”取消本插件，必要时退出 SOLIDWORKS 后重试。";

        private static void CheckExisting()
        {
            SafePaths.CheckFixedInstall();
            if (!Directory.Exists(Product.DirectoryPath)) return;
            string marker = SafePaths.Under(Product.DirectoryPath, Product.Marker);
            if (!File.Exists(marker) || File.ReadAllText(marker) != Product.MarkerText) throw new IOException("固定安装目录已有非本安装器管理的内容；为避免覆盖，安装已停止。请联系维护者检查该目录。");
        }

        private static void CheckUnlocked(IEnumerable<string> files)
        {
            if (EnvironmentChecks.AddinLoaded()) throw new IOException(Locked);
            foreach (string relative in files)
            {
                string full = SafePaths.Under(Product.DirectoryPath, relative); SafePaths.NoLinks(full);
                if (!File.Exists(full)) continue;
                try { using (FileStream check = new FileStream(full, FileMode.Open, FileAccess.ReadWrite, FileShare.None)) { } }
                catch (IOException ex) { throw new IOException(Locked + "\r\n文件：" + relative, ex); }
                catch (UnauthorizedAccessException ex) { throw new IOException(Locked + "\r\n也请检查此文件的写入权限：" + relative, ex); }
            }
        }

        internal static void Install(Action<int, string> progress)
        {
            EnvironmentChecks.CheckPrerequisites(); CheckExisting();
            Directory.CreateDirectory(Product.Parent);
            string stage = Path.Combine(Product.Parent, ".stage-" + Product.Version + "-" + System.Guid.NewGuid().ToString("N"));
            string backup = Path.Combine(Product.Parent, ".backup-" + Product.Version + "-" + System.Guid.NewGuid().ToString("N"));
            var changes = new List<FileChange>(); List<RegistryBackup> registry = null; bool registered = false;
            try
            {
                SafePaths.NoLinks(stage); Directory.CreateDirectory(stage);
                Dictionary<string, string> hashes = Package.Process(stage, progress);
                AssemblyName name = AssemblyName.GetAssemblyName(SafePaths.Under(stage, Product.Dll));
                if (name.Name != "Zhiqian.SolidWorks.Review" || name.Version.ToString() != Product.AssemblyVersion) throw new InvalidDataException("插件 DLL 的程序集名称或版本不匹配。");
                var paths = hashes.Keys.OrderBy(p => p, StringComparer.OrdinalIgnoreCase).ToList(); paths.Add(Product.HashFile);
                CheckUnlocked(paths.Concat(new string[] { Product.Marker }));
                registry = Registration.Backup();
                Directory.CreateDirectory(Product.DirectoryPath); Directory.CreateDirectory(backup);
                File.WriteAllText(SafePaths.Under(stage, Product.Marker), Product.MarkerText, new UTF8Encoding(false)); paths.Add(Product.Marker);
                int done = 0;
                foreach (string relative in paths)
                {
                    string destination = SafePaths.Under(Product.DirectoryPath, relative), old = SafePaths.Under(backup, relative);
                    SafePaths.NoLinks(destination); Directory.CreateDirectory(Path.GetDirectoryName(destination));
                    var change = new FileChange { Destination = destination };
                    if (File.Exists(destination)) { Directory.CreateDirectory(Path.GetDirectoryName(old)); File.Move(destination, old); change.Backup = old; }
                    changes.Add(change);
                    File.Move(SafePaths.Under(stage, relative), destination);
                    if (progress != null) progress(70 + (++done * 20 / paths.Count), "安装程序文件 " + done + "/" + paths.Count);
                }
                if (progress != null) progress(93, "注册 64 位 COM 与 SOLIDWORKS 标准加载项…");
                Registration.Register(name.FullName); registered = true;
                if (progress != null) progress(100, "Installed. Enable via Tools → Add-Ins. 已安装，请在“工具 → 加载项”启用“" + Product.Title + "”；若列表未刷新，请重启 SOLIDWORKS。");
            }
            catch
            {
                if (registry != null) foreach (RegistryBackup item in registry) { try { item.Restore(); } catch { if (progress != null) progress(0, "注册表回滚未全部完成，请保留错误信息联系维护者。"); } }
                for (int i = changes.Count - 1; i >= 0; i--)
                {
                    FileChange change = changes[i];
                    try { SafePaths.NoLinks(change.Destination); if (File.Exists(change.Destination)) File.Delete(change.Destination); if (change.Backup != null) File.Move(change.Backup, change.Destination); }
                    catch { if (progress != null) progress(0, "部分程序文件回滚失败，原文件保留在：" + backup); }
                }
                throw;
            }
            finally
            {
                try { SafePaths.CleanTemporaryTree(stage); } catch { if (progress != null) progress(registered ? 100 : 0, "临时文件保留在：" + stage); }
                if (registered) try { SafePaths.CleanTemporaryTree(backup); } catch { if (progress != null) progress(100, "旧程序备份暂未清理：" + backup); }
                if (!registered)
                {
                    foreach (FileChange change in changes) try { SafePaths.RemoveEmptyParents(Path.GetDirectoryName(change.Destination)); } catch { }
                    try { SafePaths.RemoveEmptyParents(Product.DirectoryPath); } catch { }
                }
            }
        }

        internal static void Uninstall(Action<int, string> progress)
        {
            if (!EnvironmentChecks.IsAdministrator()) throw new InvalidOperationException("卸载机器级注册需要管理员权限。");
            CheckExisting();
            if (!Directory.Exists(Product.DirectoryPath) && !Registration.HasMachineRegistration()) throw new InvalidOperationException("未找到本版本程序或注册信息；没有删除文件或其它版本。");
            Dictionary<string, string> hashes = Package.Process(null, progress);
            var paths = hashes.Keys.ToList(); paths.Add(Product.HashFile);
            CheckUnlocked(paths.Concat(new string[] { Product.Marker }));
            if (!Registration.PointsToThisInstall()) throw new InvalidOperationException("当前注册已指向其它版本；请使用该版本安装器卸载，未删除任何内容。");
            Registration.Unregister();
            int done = 0;
            foreach (string relative in paths)
            {
                string full = SafePaths.Under(Product.DirectoryPath, relative); SafePaths.NoLinks(full);
                if (File.Exists(full)) File.Delete(full);
                SafePaths.RemoveEmptyParents(Path.GetDirectoryName(full));
                if (progress != null) progress(70 + (++done * 30 / paths.Count), "卸载程序文件 " + done + "/" + paths.Count);
            }
            string marker = SafePaths.Under(Product.DirectoryPath, Product.Marker);
            SafePaths.NoLinks(marker);
            if (Directory.Exists(Product.DirectoryPath))
            {
                bool retained = Directory.GetFileSystemEntries(Product.DirectoryPath).Any(p => !String.Equals(p, marker, StringComparison.OrdinalIgnoreCase));
                // Keep an ownership marker with retained user files, so a later
                // reinstall can safely reuse this folder without deleting them.
                if (retained) File.WriteAllText(marker, Product.MarkerText, new UTF8Encoding(false));
                else { if (File.Exists(marker)) File.Delete(marker); SafePaths.RemoveEmptyParents(Product.DirectoryPath); }
            }
            if (progress != null) progress(100, "已卸载本版本插件。WebView2 用户资料、模型、报告及其它未列入程序白名单的文件均保留。");
        }
    }

    internal sealed class InstallerForm : Form
    {
        private readonly Label status = new Label();
        private readonly TextBox log = new TextBox();
        private readonly Button install = new Button();
        private readonly Button uninstall = new Button();
        private readonly Button close = new Button();
        private readonly ProgressBar progress = new ProgressBar();
        private readonly BackgroundWorker worker = new BackgroundWorker();
        private bool busy;

        internal InstallerForm()
        {
            Text = "SOLIDWORKS DFM Review | 插件安装"; Font = new Font("Microsoft YaHei UI", 9F); ClientSize = new Size(760, 510);
            FormBorderStyle = FormBorderStyle.FixedDialog; MaximizeBox = false; StartPosition = FormStartPosition.CenterScreen;
            var heading = new Label { Text = "SOLIDWORKS DFM Review · 零件审图", Font = new Font(Font.FontFamily, 17F, FontStyle.Bold), AutoSize = true, Location = new Point(25, 22) };
            var subtitle = new Label { Text = "0.12.0 · Windows x64 · Administrator required / 需管理员权限", AutoSize = true, ForeColor = Color.DimGray, Location = new Point(27, 67) };
            var folder = new TextBox { Text = Product.DirectoryPath, ReadOnly = true, Location = new Point(27, 101), Size = new Size(705, 28), BorderStyle = BorderStyle.FixedSingle };
            status.SetBounds(27, 147, 705, 48); status.Text = "正在检查安装环境…";
            log.SetBounds(27, 204, 705, 195); log.Multiline = true; log.ReadOnly = true; log.ScrollBars = ScrollBars.Vertical; log.BackColor = Color.White;
            progress.SetBounds(27, 415, 705, 12);
            install.Text = "Install or repair / 安装或修复"; install.SetBounds(209, 451, 214, 35);
            uninstall.Text = "Uninstall / 卸载"; uninstall.SetBounds(435, 451, 150, 35);
            close.Text = "Close / 关闭"; close.SetBounds(597, 451, 135, 35); close.Click += delegate { Close(); };
            Controls.AddRange(new Control[] { heading, subtitle, folder, status, log, progress, install, uninstall, close });
            install.Click += delegate { BeginOperation(false); }; uninstall.Click += delegate { BeginOperation(true); };
            worker.WorkerReportsProgress = true;
            worker.DoWork += delegate(object sender, DoWorkEventArgs e) {
                Action<int, string> report = delegate(int percent, string message) { worker.ReportProgress(Math.Max(0, Math.Min(100, percent)), message); };
                if ((bool)e.Argument) Operations.Uninstall(report); else Operations.Install(report);
            };
            worker.ProgressChanged += delegate(object sender, ProgressChangedEventArgs e) { progress.Value = e.ProgressPercentage; status.Text = (string)e.UserState; if (e.ProgressPercentage >= 90 || e.ProgressPercentage == 0) Append((string)e.UserState); };
            worker.RunWorkerCompleted += delegate(object sender, RunWorkerCompletedEventArgs e) {
                busy = false; close.Enabled = true;
                if (e.Error != null) { status.Text = "操作未完成"; Append(e.Error.Message); MessageBox.Show(this, e.Error.Message, "操作未完成", MessageBoxButtons.OK, MessageBoxIcon.Warning); }
                RefreshAvailability();
            };
            Shown += delegate { RefreshAvailability(); if (EnvironmentChecks.SolidWorksRunning()) Append("检测到 SOLIDWORKS 正在运行。首次安装可以继续；安装后可在“工具 → 加载项”启用。修复/卸载若文件被占用，请先取消本插件或退出 SOLIDWORKS。本安装器不会结束任何进程。"); };
            FormClosing += delegate(object sender, FormClosingEventArgs e) { if (busy) { e.Cancel = true; MessageBox.Show(this, "正在校验或写入程序，请等待当前操作结束。", "请稍候"); } };
        }

        private void Append(string message) { log.AppendText(message + Environment.NewLine); }
        private void RefreshAvailability()
        {
            uninstall.Enabled = !busy && EnvironmentChecks.IsAdministrator() && (File.Exists(Product.DllPath) || File.Exists(SafePaths.Under(Product.DirectoryPath, Product.HashFile)) || Registration.HasMachineRegistration());
            try { EnvironmentChecks.CheckPrerequisites(); install.Enabled = !busy; if (progress.Value == 0) status.Text = "Ready to install / 环境已就绪"; }
            catch (Exception ex) { install.Enabled = false; status.Text = ex.Message; if (log.Text.IndexOf(ex.Message, StringComparison.Ordinal) < 0) Append(ex.Message); }
        }
        private void BeginOperation(bool remove)
        {
            if (busy) return;
            if (remove && MessageBox.Show(this, "卸载本插件程序及其本机注册？用户模型、报告和 WebView2 用户资料将保留。", "确认卸载", MessageBoxButtons.YesNo, MessageBoxIcon.Question) != DialogResult.Yes) return;
            busy = true; install.Enabled = false; uninstall.Enabled = false; close.Enabled = false; progress.Value = 0;
            Append(remove ? "开始卸载本版本插件…" : "开始校验离线安装包…"); worker.RunWorkerAsync(remove);
        }
    }
}
