using System;
using System.IO;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using SolidWorks.Interop.sldworks;
using SolidWorks.Interop.swpublished;

namespace ZhiqianReview
{
    [ComVisible(true)]
    [Guid("C40D430D-5B69-4960-99A9-A4F1DA05C777")]
    [InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    public interface IReviewDiagnostics
    {
        [DispId(1)] string GetStatusJson();
    }

    [ComVisible(true)]
    [Guid("D5356374-629E-4C6B-BA23-C32E61F50267")]
    [ProgId("Zhiqian.SolidWorks.ReviewAddin")]
    [ClassInterface(ClassInterfaceType.None)]
    [ComDefaultInterface(typeof(IReviewDiagnostics))]
    public sealed class ReviewAddin : ISwAddin, IReviewDiagnostics
    {
        private ISldWorks application;
        private ITaskpaneView taskpane;
        private ReviewPane pane;
        private static readonly object logLock = new object();

        public ReviewAddin() { HostLog("ReviewAddin constructed; assembly=" + Assembly.GetExecutingAssembly().FullName); }

        internal static void HostLog(string message)
        {
            lock (logLock)
            {
                try
                {
                    string folder = Path.Combine(System.Environment.GetFolderPath(System.Environment.SpecialFolder.LocalApplicationData), "ZhiqianReview", "Logs");
                    Directory.CreateDirectory(folder);
                    File.AppendAllText(Path.Combine(folder, "addin-host.log"), DateTime.UtcNow.ToString("o") + " " + message + System.Environment.NewLine, System.Text.Encoding.UTF8);
                }
                catch (IOException) { }
                catch (UnauthorizedAccessException) { }
            }
        }

        // A read-only verification endpoint. No export, selection, file opening
        // or model commands can be issued through this COM interface.
        public string GetStatusJson()
        {
            ReviewPane value = pane;
            return value == null ? "{\"version\":\"0.11.0\",\"connected\":false}" : value.GetStatusJson();
        }

        public bool ConnectToSW(object thisSw, int cookie)
        {
            try
            {
                HostLog("ConnectToSW entered; cookie=" + cookie);
                application = thisSw as ISldWorks;
                HostLog("ISldWorks cast=" + (application != null));
                if (application == null) throw new InvalidOperationException("SolidWorks 未传入有效 ISldWorks 接口。");
                bool callbackReady = application.SetAddinCallbackInfo2(0, this, cookie);
                HostLog("SetAddinCallbackInfo2=" + callbackReady);
                if (!callbackReady) throw new InvalidOperationException("SolidWorks 未接受加载项回调注册。");
                string root = Path.GetDirectoryName(Assembly.GetExecutingAssembly().Location);
                string[] icons = new string[6];
                int[] sizes = new int[] { 20, 32, 40, 64, 96, 128 };
                for (int i = 0; i < sizes.Length; i++) icons[i] = Path.Combine(root, "icons", sizes[i] + ".png");
                try { taskpane = application.CreateTaskpaneView3(icons, "制前 · CNC / 钣金审图") as ITaskpaneView; }
                catch (COMException) { taskpane = null; }
                if (taskpane == null) taskpane = application.CreateTaskpaneView2(icons[1], "制前 · CNC / 钣金审图") as ITaskpaneView;
                HostLog("Taskpane created=" + (taskpane != null));
                if (taskpane == null) throw new InvalidOperationException("SolidWorks 未能创建审图任务窗格。");
                pane = new ReviewPane(application, root);
                HostLog("ReviewPane constructed; attaching x64 HWND");
                if (!taskpane.DisplayWindowFromHandlex64(pane.Handle.ToInt64()))
                    throw new InvalidOperationException("任务窗格无法承载审图界面。");
                taskpane.ShowView();
                HostLog("Taskpane attached and shown; ConnectToSW success");
                return true;
            }
            catch (Exception error)
            {
                HostLog("ConnectToSW failed: " + error.ToString());
                DisconnectFromSW();
                MessageBox.Show("审图加载项启动失败：" + error.Message, "制前审图", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return false;
            }
        }

        public bool DisconnectFromSW()
        {
            HostLog("DisconnectFromSW entered");
            ReviewPane previous = pane; pane = null;
            if (previous != null)
            {
                try { previous.Dispose(); }
                catch (Exception error) { System.Diagnostics.Debug.WriteLine("Review pane cleanup: " + error.Message); }
            }
            if (taskpane != null)
            {
                try { taskpane.DeleteView(); } catch (COMException) { }
                taskpane = null;
            }
            // These are borrowed SolidWorks RCWs. Never FinalReleaseComObject
            // the application/document or terminate SolidWorks on disconnect.
            application = null;
            return true;
        }
    }
}
