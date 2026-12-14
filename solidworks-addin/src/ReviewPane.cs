using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Net.Http;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using SolidWorks.Interop.sldworks;

namespace ZhiqianReview
{
    [ComVisible(false)]
    public sealed class ReviewPane : UserControl
    {
        private const int MaximumJson = 40 * 1024 * 1024;
        [StructLayout(LayoutKind.Sequential)]
        private struct NativeRect
        {
            public int Left, Top, Right, Bottom;
        }
        [DllImport("user32.dll", ExactSpelling = true)]
        private static extern IntPtr GetParent(IntPtr window);
        [DllImport("user32.dll", ExactSpelling = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetClientRect(IntPtr window, out NativeRect rectangle);
        private ISldWorks application;
        private readonly string packageRoot;
        private readonly ServiceManager service = new ServiceManager();
        private readonly WebView2 web = new WebView2();
        private readonly Label status = new Label();
        private readonly System.Windows.Forms.Timer monitor = new System.Windows.Forms.Timer();
        private readonly HttpClient http;
        private bool initialized, closed, ready, busy, exporting;
        private long generation = 1;
        private ModelState lastState;
        private SnapshotLease cachedSnapshot;
        private CancellationTokenSource activeRequest;
        private string lastRequestId = "", lastAnalysisState = "none", lastAnalysisCode = "", lastAnalysisAt = "";

        public string GetStatusJson()
        {
            if (InvokeRequired) return (string)Invoke(new Func<string>(GetStatusJson));
            return Serializer().Serialize(new { version = "0.11.0", connected = !closed, webReady = ready,
                pageUri = web.IsDisposed || web.Source == null ? "" : web.Source.AbsoluteUri, busy = busy,
                generation = generation, model = lastState == null ? null : lastState.ToBridgeMetadata(),
                lastAnalysis = new { requestId = lastRequestId, state = lastAnalysisState, code = lastAnalysisCode, completedAt = lastAnalysisAt } });
        }

        public ReviewPane(ISldWorks sw, string root)
        {
            application = sw; packageRoot = root;
            Dock = DockStyle.Fill;
            status.Dock = DockStyle.Top; status.Height = 34; status.Padding = new Padding(8);
            status.Text = "正在启动本机审图服务……"; status.BackColor = Color.FromArgb(242, 245, 242);
            web.Dock = DockStyle.Fill; Controls.Add(web); Controls.Add(status);
            HttpClientHandler handler = new HttpClientHandler(); handler.UseProxy = false;
            http = new HttpClient(handler); http.Timeout = TimeSpan.FromSeconds(150); http.MaxResponseContentBufferSize = MaximumJson;
            monitor.Interval = 700; monitor.Tick += MonitorTick;
        }

        protected override async void OnLoad(EventArgs e)
        {
            base.OnLoad(e);
            SyncNativeParentBounds();
            if (initialized || closed) return;
            initialized = true;
            ReviewAddin.HostLog("ReviewPane.OnLoad entered; starting service");
            try
            {
                await service.EnsureStartedAsync(packageRoot);
                ReviewAddin.HostLog("Service EnsureStartedAsync completed");
                if (closed) return;
                string userData = Path.Combine(System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData), "ZhiqianReview", "WebView2");
                Directory.CreateDirectory(userData);
                CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(null, userData, null);
                if (closed) return;
                await web.EnsureCoreWebView2Async(environment);
                ReviewAddin.HostLog("WebView2 core initialized");
                if (closed) return;
                web.CoreWebView2.Settings.AreDevToolsEnabled = false;
                web.CoreWebView2.Settings.AreDefaultContextMenusEnabled = false;
                web.CoreWebView2.Settings.AreHostObjectsAllowed = false;
                web.CoreWebView2.Settings.IsStatusBarEnabled = false;
                web.CoreWebView2.Settings.IsWebMessageEnabled = true;
                web.CoreWebView2.NavigationStarting += NavigationStarting;
                web.CoreWebView2.NewWindowRequested += NewWindowRequested;
                web.CoreWebView2.WebMessageReceived += WebMessageReceived;
                lastState = ReadCurrentState();
                web.Source = new Uri(ServiceManager.BaseUrl + "/?sw=1");
                ReviewAddin.HostLog("WebView2 navigation requested: " + web.Source.AbsoluteUri);
                monitor.Start(); status.Visible = false;
            }
            catch (Exception error)
            {
                ReviewAddin.HostLog("ReviewPane.OnLoad failed: " + error.ToString());
                if (!closed) { status.Text = "审图界面未能启动：" + error.Message; status.Height = 90; status.Visible = true; }
            }
        }

        private static JavaScriptSerializer Serializer()
        {
            return new JavaScriptSerializer { MaxJsonLength = MaximumJson, RecursionLimit = 160 };
        }
        private static bool IsLocal(string value)
        {
            Uri uri;
            return Uri.TryCreate(value, UriKind.Absolute, out uri) && uri.Scheme == "http" && uri.Host == "127.0.0.1"
                && uri.Port == 8770 && String.IsNullOrEmpty(uri.UserInfo);
        }
        private void NavigationStarting(object sender, CoreWebView2NavigationStartingEventArgs e) { if (!IsLocal(e.Uri)) e.Cancel = true; }
        private void NewWindowRequested(object sender, CoreWebView2NewWindowRequestedEventArgs e) { e.Handled = true; }

        private ModelState ReadCurrentState()
        {
            if (InvokeRequired) return (ModelState)Invoke(new Func<ModelState>(ReadCurrentState));
            return SwSnapshot.ReadState(application);
        }
        private SnapshotLease ExportSnapshot()
        {
            if (InvokeRequired) return (SnapshotLease)Invoke(new Func<SnapshotLease>(ExportSnapshot));
            exporting = true;
            try { return SwSnapshot.ExportCurrentPart(application, generation); }
            finally { exporting = false; }
        }
        private void ClearSnapshot()
        {
            SnapshotLease previous = cachedSnapshot; cachedSnapshot = null;
            if (previous != null) previous.Dispose();
        }
        private void SyncNativeParentBounds()
        {
            if (closed || IsDisposed || !IsHandleCreated) return;
            // SolidWorks attaches this HWND to its native task pane. There is
            // no managed Parent layout to make DockStyle.Fill resize us, and
            // the parent may belong to another process in the QA host.
            IntPtr parent = GetParent(Handle);
            NativeRect rectangle;
            if (parent == IntPtr.Zero || !GetClientRect(parent, out rectangle)) return;
            int width = rectangle.Right - rectangle.Left;
            int height = rectangle.Bottom - rectangle.Top;
            if (width <= 0 || height <= 0) return; // collapsed/hidden host
            if (Left != 0 || Top != 0 || Width != width || Height != height)
                SetBounds(0, 0, width, height, BoundsSpecified.All);
        }
        private void MonitorTick(object sender, EventArgs e)
        {
            if (closed) return;
            SyncNativeParentBounds();
            if (exporting) return;
            try { RefreshState(true); }
            catch (COMException) { /* A modal command may reject a poll; retry later. */ }
            catch (InvalidOperationException) { }
        }
        private ModelState RefreshState(bool notify)
        {
            ModelState current = ReadCurrentState();
            if (lastState == null) lastState = current;
            else if (!lastState.SameAs(current))
            {
                ModelState previous = lastState;
                List<string> reasons = new List<string>();
                if (previous.DocumentIdentity != current.DocumentIdentity) reasons.Add("documentIdentity");
                if (previous.Title != current.Title) reasons.Add("title");
                if (previous.Configuration != current.Configuration) reasons.Add("configuration");
                if (previous.UpdateStamp != current.UpdateStamp) reasons.Add("updateStamp");
                if (previous.DocumentType != current.DocumentType) reasons.Add("documentType");
                ReviewAddin.HostLog("ModelChanged: " + Serializer().Serialize(new
                {
                    reason = String.Join(",", reasons.ToArray()),
                    previousGeneration = generation,
                    nextGeneration = generation + 1,
                    before = previous.ToBridgeMetadata(),
                    after = current.ToBridgeMetadata()
                }));
                lastState = current; generation++; ClearSnapshot();
                if (activeRequest != null) activeRequest.Cancel();
                if (notify && ready) PostModelState("modelChanged", current);
            }
            return current;
        }

        private void Post(object message)
        {
            if (closed || web.IsDisposed) return;
            if (InvokeRequired)
            {
                try { BeginInvoke(new Action<object>(Post), message); } catch (InvalidOperationException) { }
                return;
            }
            if (web.CoreWebView2 == null) return;
            try { web.CoreWebView2.PostWebMessageAsJson(Serializer().Serialize(message)); }
            catch (InvalidOperationException) { }
            catch (COMException) { }
        }

        private void PostError(string requestId, string code, string message, object snapshot)
        {
            lastRequestId = requestId; lastAnalysisState = "error"; lastAnalysisCode = code; lastAnalysisAt = DateTime.UtcNow.ToString("o");
            Post(new { type = "analysisError", requestId = requestId,
                error = new { code = code, message = message, detail = message }, snapshot = snapshot });
        }

        private void PostModelState(string type, ModelState current)
        {
            Post(new { type = type, version = "0.11.0", generation = generation,
                documentIdentity = current.DocumentIdentity, title = current.Title, fileName = current.Title,
                configuration = current.Configuration, hasActivePart = current.DocumentType == 1, isPart = current.DocumentType == 1,
                model = current.ToBridgeMetadata(),
                capabilities = new { analyzeActiveModel = true, nativeFaceHighlight = false, partOnly = true } });
        }

        private async void WebMessageReceived(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (closed || !IsLocal(e.Source)) return;
            string requestId = "";
            try
            {
                string json = e.WebMessageAsJson;
                if (json.Length > 65536) throw new SnapshotException("INVALID_MESSAGE", "请求过大，已取消。");
                Dictionary<string, object> message = Serializer().DeserializeObject(json) as Dictionary<string, object>;
                if (message == null) throw new SnapshotException("INVALID_MESSAGE", "请求格式无效。");
                object value; string type = message.TryGetValue("type", out value) ? value as string : null;
                if (type == "ready")
                {
                    ReviewAddin.HostLog("Web bridge ready received");
                    ready = true;
                    ModelState current = RefreshState(true);
                    PostModelState("hostReady", current);
                    return;
                }
                if (type == "cancelAnalysis") { if (activeRequest != null) activeRequest.Cancel(); return; }
                requestId = message.TryGetValue("requestId", out value) ? value as string : null;
                if (type != "analyzeActiveModel" || String.IsNullOrEmpty(requestId) || requestId.Length > 128)
                    throw new SnapshotException("INVALID_MESSAGE", "未知命令或请求编号无效。");
                Dictionary<string, object> settings = message.TryGetValue("settings", out value) ? value as Dictionary<string, object> : null;
                if (settings == null) throw new SnapshotException("INVALID_SETTINGS", "缺少审图参数。");
                await AnalyzeActiveModel(requestId, settings);
            }
            catch (SnapshotException error) { PostError(requestId, error.Code, error.Message, null); }
            catch (Exception error) { PostError(requestId, "HOST_REQUEST_FAILED", "加载项未能处理请求：" + error.Message, null); }
        }

        private async Task AnalyzeActiveModel(string requestId, Dictionary<string, object> settings)
        {
            if (busy) { PostError(requestId, "ANALYSIS_BUSY", "已有检测正在执行，请稍后重试。", null); return; }
            string[] allowed = { "process", "material", "reviewMode", "minToolDiameter", "minWall", "maxHoleRatio", "maxToolLength", "direction", "shankDiameter", "holderDiameter", "fluteLength", "kFactor", "dieOpening", "bodyIndex" };
            foreach (string key in settings.Keys) if (Array.IndexOf(allowed, key) < 0) throw new SnapshotException("INVALID_SETTINGS", "审图参数包含不支持的字段：" + key);
            busy = true;
            SnapshotLease snapshot = null;
            CancellationTokenSource cancellation = new CancellationTokenSource();
            try
            {
                ModelState current = RefreshState(true);
                activeRequest = cancellation;
                lastRequestId = requestId; lastAnalysisState = "running"; lastAnalysisCode = ""; lastAnalysisAt = "";
                ReviewAddin.HostLog("Analysis started; request=" + requestId + "; generation=" + generation);
                if (current.DocumentType != 1) throw new SnapshotException("PART_ONLY", "请先打开当前零件；首版不检测装配体或工程图。");
                object body;
                bool bodyRetry = settings.TryGetValue("bodyIndex", out body) && body != null;
                if (bodyRetry)
                {
                    if (cachedSnapshot == null || !cachedSnapshot.State.SameAs(current) || cachedSnapshot.Generation != generation)
                        throw new SnapshotException("SNAPSHOT_EXPIRED", "模型快照已变化，请先重新检测当前零件，再选择实体。");
                    snapshot = cachedSnapshot;
                }
                else
                {
                    ClearSnapshot(); snapshot = ExportSnapshot(); cachedSnapshot = snapshot;
                    lastState = snapshot.State;
                }
                // This helper has no SolidWorks COM calls; HTTP/deserialization
                // may run off-thread, while snapshot export and final stamp
                // checks are explicitly marshalled back to the SW UI thread.
                ServerReply reply = await SendSnapshot(snapshot, settings, cancellation.Token);
                if (closed) return;
                ModelState after = RefreshState(true);
                if (snapshot.Generation != generation || !snapshot.State.SameAs(after))
                    throw new SnapshotException("STALE_SNAPSHOT", "检测期间模型或配置已改变，结果已作废，请重新检测。");
                if (reply.Error != null)
                {
                    lastAnalysisState = "error"; lastAnalysisCode = "SERVICE_REJECTED"; lastAnalysisAt = DateTime.UtcNow.ToString("o");
                    Post(new { type = "analysisError", requestId = requestId, error = reply.Error, snapshot = snapshot.ToBridgeMetadata() });
                }
                else
                {
                    lastAnalysisState = "success"; lastAnalysisCode = ""; lastAnalysisAt = DateTime.UtcNow.ToString("o");
                    ReviewAddin.HostLog("Analysis success; request=" + requestId + "; snapshot=" + snapshot.Id);
                    Post(new { type = "analysisResult", requestId = requestId, result = reply.Result, snapshot = snapshot.ToBridgeMetadata() });
                }
            }
            catch (SnapshotException error) { if (!closed) PostError(requestId, error.Code, error.Message, snapshot == null ? null : snapshot.ToBridgeMetadata()); }
            catch (OperationCanceledException)
            {
                if (!closed) PostError(requestId, snapshot != null && snapshot.Generation != generation ? "STALE_SNAPSHOT" : "ANALYSIS_CANCELLED",
                    snapshot != null && snapshot.Generation != generation ? "模型已改变，检测结果已作废。" : "检测已取消或超过等待时间，请稍后重试。", null);
            }
            catch (HttpRequestException error) { if (!closed) PostError(requestId, "SERVICE_CONNECTION_FAILED", "无法连接本机审图服务：" + error.Message, null); }
            catch (Exception error) { if (!closed) PostError(requestId, "ANALYSIS_FAILED", "本次检测失败：" + error.Message, null); }
            finally
            {
                if (Object.ReferenceEquals(activeRequest, cancellation)) activeRequest = null;
                cancellation.Dispose(); busy = false;
            }
        }

        private sealed class ServerReply { public object Result; public object Error; }
        private async Task<ServerReply> SendSnapshot(SnapshotLease snapshot, Dictionary<string, object> settings, CancellationToken token)
        {
            using (snapshot.Retain())
            using (FileStream file = new FileStream(snapshot.StepPath, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (MultipartFormDataContent content = new MultipartFormDataContent())
            {
                if (file.Length > 30L * 1024 * 1024) throw new SnapshotException("STEP_SIZE_LIMIT", "临时 STEP 超过 30 MB。");
                // Keep the wire filename ASCII. HttpClient encodes a Chinese
                // filename as RFC 2047, which multipart readers may preserve
                // literally instead of recognizing the .step extension.
                content.Add(new StreamContent(file), "file", "snapshot.step");
                content.Add(new StringContent(Serializer().Serialize(settings), System.Text.Encoding.UTF8), "settings");
                using (HttpResponseMessage response = await http.PostAsync(ServiceManager.BaseUrl + "/api/analyze", content, token).ConfigureAwait(false))
                {
                    string text = await response.Content.ReadAsStringAsync().ConfigureAwait(false);
                    Dictionary<string, object> body;
                    try { body = Serializer().DeserializeObject(text) as Dictionary<string, object>; }
                    catch (ArgumentException) { body = null; }
                    catch (InvalidOperationException) { body = null; }
                    if (body == null)
                        return new ServerReply { Error = new { code = "INVALID_SERVICE_RESPONSE", message = "本机服务返回非 JSON 结果（HTTP " + (int)response.StatusCode + "），请检查服务日志。", detail = "未读取到有效几何报告。" } };
                    if (!response.IsSuccessStatusCode)
                    {
                        object detail, code;
                        string message = body.TryGetValue("detail", out detail) && detail is string ? (string)detail : "本机服务检测失败（HTTP " + (int)response.StatusCode + "）。";
                        body["message"] = message; body["detail"] = message;
                        if (!body.TryGetValue("code", out code)) body["code"] = "HTTP_" + (int)response.StatusCode;
                        return new ServerReply { Error = body };
                    }
                    if (!body.ContainsKey("mesh") || !body.ContainsKey("stats"))
                        return new ServerReply { Error = new { code = "INVALID_SERVICE_RESPONSE", message = "服务结果缺少实体网格或几何统计，未发布检测结果。", detail = "请检查服务版本及日志。" } };
                    body["fileName"] = snapshot.DisplayFileName;
                    return new ServerReply { Result = body };
                }
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !closed)
            {
                closed = true; monitor.Stop(); monitor.Dispose();
                if (activeRequest != null) activeRequest.Cancel();
                ClearSnapshot(); http.Dispose();
                if (web.CoreWebView2 != null)
                {
                    web.CoreWebView2.NavigationStarting -= NavigationStarting;
                    web.CoreWebView2.NewWindowRequested -= NewWindowRequested;
                    web.CoreWebView2.WebMessageReceived -= WebMessageReceived;
                }
                try { web.Dispose(); }
                finally { service.Dispose(); application = null; }
            }
            base.Dispose(disposing);
        }
    }
}
