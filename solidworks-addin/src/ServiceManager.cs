using System;
using System.Diagnostics;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Sockets;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Collections.Generic;

namespace ZhiqianReview
{
    // The CAD process is never assigned to a kill-on-close job. Only the
    // bundled runner owns its own server/Node job, with an owner-exit watcher.
    public sealed class ServiceManager : IDisposable
    {
        public const string BaseUrl = "http://127.0.0.1:8770";
        private readonly SemaphoreSlim gate = new SemaphoreSlim(1, 1);
        private readonly object logLock = new object();
        private readonly object runnerLock = new object();
        private Process runner;
        private volatile bool disposed;
        private string logFile;

        private async Task<int> ProbeAsync()
        {
            try
            {
                using (var handler = new HttpClientHandler { UseProxy = false, AllowAutoRedirect = false })
                using (var client = new HttpClient(handler) { Timeout = TimeSpan.FromSeconds(1), MaxResponseContentBufferSize = 65536 })
                {
                    using (var response = await client.GetAsync(BaseUrl + "/api/health"))
                    {
                    if (!response.IsSuccessStatusCode) return 2;
                    string body = await response.Content.ReadAsStringAsync();
                    if (body.Length > 65536) return 2;
                    var info = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(body);
                    return info != null && info.ContainsKey("ok") && Object.Equals(info["ok"], true)
                        && info.ContainsKey("ready") && Object.Equals(info["ready"], true)
                        && info.ContainsKey("engine") && Object.Equals(info["engine"], "OpenCascade WASM")
                        && info.ContainsKey("hostIntegration") && Object.Equals(info["hostIntegration"], "solidworks")
                        && info.ContainsKey("taskPaneVersion") && Object.Equals(info["taskPaneVersion"], "0.11.0")
                        && info.ContainsKey("pluginProtocol") && Convert.ToInt32(info["pluginProtocol"]) == 1 ? 1 : 2;
                    }
                }
            }
            catch (HttpRequestException) { return 0; }
            catch (TaskCanceledException) { return 0; }
            catch (Exception) { return 2; }
        }

        private static bool PortIsFree()
        {
            using (var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp))
            {
                socket.ExclusiveAddressUse = true;
                try { socket.Bind(new IPEndPoint(IPAddress.Loopback, 8770)); return true; }
                catch (SocketException) { return false; }
            }
        }

        private void WriteLog(string value)
        {
            if (String.IsNullOrEmpty(value) || logFile == null) return;
            lock (logLock)
            {
                try { File.AppendAllText(logFile, value + Environment.NewLine, Encoding.UTF8); }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        public async Task EnsureStartedAsync(string packageRoot)
        {
            await gate.WaitAsync();
            try
            {
                if (disposed) throw new ObjectDisposedException("ServiceManager");
                int status = await ProbeAsync();
                if (disposed) throw new ObjectDisposedException("ServiceManager");
                if (status == 1) return;
                // A failed prior start may still own a live runner. Closing its
                // Process wrapper alone would orphan it and its service job.
                StopOwnedRunner();
                if (status == 2 || !PortIsFree())
                    throw new InvalidOperationException("本机 8770 端口被其它服务占用，未启动或结束其它进程。请关闭旧插件服务后重试。");
                string python = Path.Combine(packageRoot, "runtime", "python", "python.exe");
                string script = Path.Combine(packageRoot, "sw_service.py");
                if (!File.Exists(python) || !File.Exists(script))
                    throw new FileNotFoundException("插件运行环境不完整，请重新安装完整安装包。");
                string logs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "ZhiqianReview", "Logs");
                Directory.CreateDirectory(logs);
                logFile = Path.Combine(logs, "solidworks-service.log");
                var start = new ProcessStartInfo(python, "-u \"" + script + "\" --no-browser")
                {
                    WorkingDirectory = packageRoot, UseShellExecute = false,
                    CreateNoWindow = true, WindowStyle = ProcessWindowStyle.Hidden,
                    RedirectStandardOutput = true, RedirectStandardError = true
                };
                start.EnvironmentVariables["ZHIQIAN_SW_OWNER_PID"] = Process.GetCurrentProcess().Id.ToString();
                start.EnvironmentVariables["ZHIQIAN_SW_PLUGIN"] = "1";
                start.EnvironmentVariables["CNC_REVIEW_RUNTIME_DIR"] = logs;
                Process started;
                lock (runnerLock)
                {
                    if (disposed) throw new ObjectDisposedException("ServiceManager");
                    started = new Process { StartInfo = start }; runner = started;
                    started.OutputDataReceived += delegate(object sender, DataReceivedEventArgs e) { WriteLog(e.Data); };
                    started.ErrorDataReceived += delegate(object sender, DataReceivedEventArgs e) { WriteLog(e.Data); };
                    if (!started.Start()) throw new InvalidOperationException("无法启动插件本机引擎。");
                    started.BeginOutputReadLine(); started.BeginErrorReadLine();
                }
                var timer = Stopwatch.StartNew();
                while (timer.Elapsed < TimeSpan.FromSeconds(25))
                {
                    if (disposed) throw new ObjectDisposedException("ServiceManager");
                    status = await ProbeAsync();
                    if (disposed) throw new ObjectDisposedException("ServiceManager");
                    if (status == 1) return;
                    if (started.HasExited) throw new InvalidOperationException("本机引擎提前退出，请查看 " + logFile);
                    await Task.Delay(150);
                }
                StopOwnedRunner();
                throw new TimeoutException("本机审图引擎启动超时，请查看 " + logFile);
            }
            catch { StopOwnedRunner(); throw; }
            finally { gate.Release(); }
        }

        private void StopOwnedRunner()
        {
            Process owned;
            lock (runnerLock) { owned = runner; runner = null; }
            if (owned == null) return;
            try { if (!owned.HasExited) { owned.Kill(); owned.WaitForExit(5000); } }
            catch (InvalidOperationException) { }
            catch (System.ComponentModel.Win32Exception) { }
            owned.Dispose();
        }

        public void Dispose()
        {
            disposed = true;
            StopOwnedRunner();
        }
    }
}
