using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using SolidWorks.Interop.sldworks;

namespace ZhiqianReview
{
    public sealed class SnapshotException : Exception
    {
        public readonly string Code;
        public SnapshotException(string code, string message) : base(message) { Code = code; }
    }

    public sealed class ModelState
    {
        // Keep the borrowed RCW alive while a monitored/cached state is alive.
        // An out-of-process COM proxy can otherwise be collected and recreated
        // with another canonical IUnknown address for the same SW document.
        // Never FinalRelease this reference and never expose it over JSON.
        internal IModelDoc2 DocumentLease;
        public string DocumentIdentity;
        public string Title;
        public string Configuration;
        public int UpdateStamp;
        public int DocumentType;

        public bool SameAs(ModelState other)
        {
            return other != null && DocumentIdentity == other.DocumentIdentity && Title == other.Title
                && Configuration == other.Configuration && UpdateStamp == other.UpdateStamp && DocumentType == other.DocumentType;
        }

        public object ToBridgeMetadata()
        {
            return new { documentIdentity = DocumentIdentity, title = Title, fileName = Title, configuration = Configuration,
                updateStamp = UpdateStamp, documentType = DocumentType, hasActivePart = DocumentType == 1, isPart = DocumentType == 1 };
        }
    }

    public sealed class SnapshotLease : IDisposable
    {
        public readonly string Id;
        public readonly string StepPath;
        public readonly ModelState State;
        public readonly long Generation;
        public readonly int SaveWarnings;
        private readonly string folder;
        private int references = 1;
        private int ownerReleased;

        internal SnapshotLease(string id, string directory, string path, ModelState state, long generation, int warnings)
        { Id = id; folder = directory; StepPath = path; State = state; Generation = generation; SaveWarnings = warnings; }

        public string DisplayFileName
        {
            get
            {
                string title = Path.GetFileNameWithoutExtension(State.Title ?? "当前零件");
                foreach (char c in Path.GetInvalidFileNameChars()) title = title.Replace(c, '_');
                return (String.IsNullOrWhiteSpace(title) ? "当前零件" : title) + ".step";
            }
        }

        public object ToBridgeMetadata()
        {
            return new { id = Id, title = State.Title, configuration = State.Configuration,
                documentIdentity = State.DocumentIdentity, generation = Generation,
                updateStamp = State.UpdateStamp, saveWarnings = SaveWarnings };
        }

        // The cache owns one reference. An HTTP upload owns another so a model
        // switch cannot remove its STEP while the request is still reading it.
        public IDisposable Retain()
        {
            if (Interlocked.CompareExchange(ref ownerReleased, 0, 0) != 0) throw new ObjectDisposedException("SnapshotLease");
            Interlocked.Increment(ref references);
            return new Reference(this);
        }

        private void Release()
        {
            if (Interlocked.Decrement(ref references) == 0) SwSnapshot.DeleteOwnedFolder(folder, Id);
        }
        public void Dispose() { if (Interlocked.Exchange(ref ownerReleased, 1) == 0) Release(); }
        private sealed class Reference : IDisposable
        {
            private SnapshotLease owner;
            internal Reference(SnapshotLease value) { owner = value; }
            public void Dispose() { SnapshotLease value = Interlocked.Exchange(ref owner, null); if (value != null) value.Release(); }
        }
    }

    public static class SwSnapshot
    {
        private static readonly string TempRoot = Path.Combine(Path.GetTempPath(), "ZhiqianReview", "snapshots");

        // All methods touching COM must be invoked on the SolidWorks UI thread.
        public static ModelState ReadState(ISldWorks application)
        {
            IModelDoc2 document = application == null ? null : application.ActiveDoc as IModelDoc2;
            if (document == null) return new ModelState { DocumentIdentity = "", Title = "", Configuration = "", DocumentType = 0, UpdateStamp = 0 };
            IntPtr identity = Marshal.GetIUnknownForObject(document);
            string key;
            try { key = "swdoc-" + identity.ToInt64().ToString("X16"); }
            finally { Marshal.Release(identity); }
            string configuration = "";
            IConfigurationManager manager = document.ConfigurationManager;
            if (manager != null)
            {
                IConfiguration active = manager.ActiveConfiguration;
                if (active != null) configuration = active.Name ?? "";
            }
            return new ModelState { DocumentLease = document, DocumentIdentity = key, Title = document.GetTitle() ?? "",
                Configuration = configuration, UpdateStamp = document.GetUpdateStamp(), DocumentType = document.GetType() };
        }

        public static SnapshotLease ExportCurrentPart(ISldWorks application, long generation)
        {
            ModelState before = ReadState(application);
            if (before.DocumentType == 0) throw new SnapshotException("NO_ACTIVE_PART", "请先在 SolidWorks 中打开一个零件文档。");
            if (before.DocumentType != 1) throw new SnapshotException("PART_ONLY", "首版只检测当前零件；请打开零件文档，装配体和工程图暂不支持。");
            IModelDoc2 document = application.ActiveDoc as IModelDoc2;
            if (document == null) throw new SnapshotException("MODEL_CHANGED", "当前文档已切换，请重新检测。");
            string id = Guid.NewGuid().ToString("N");
            string folder = Path.Combine(TempRoot, id);
            string step = Path.Combine(folder, "snapshot.step");
            Directory.CreateDirectory(folder);
            try
            {
                ISelectionMgr selections = document.SelectionManager as ISelectionMgr;
                if (selections == null) throw new SnapshotException("SELECTION_UNAVAILABLE", "无法保存当前选择集，本次未导出模型。");
                bool suspended = false;
                int errors = 0, warnings = 0;
                bool saved = false;
                try
                {
                    // This API preserves original objects, marks and selection
                    // order while supplying an empty temporary selection list.
                    selections.SuspendSelectionList();
                    suspended = true;
                    if (selections.GetSelectedObjectCount2(-1) != 0)
                        throw new SnapshotException("SELECTION_NOT_EMPTY", "临时选择列表未清空，已取消导出，避免只导出部分模型。");
                    // Current-version + Silent|Copy, to a fresh neutral-format
                    // path. No source save, configuration/feature/material edit,
                    // STEP preference or original selection change is requested.
                    saved = document.Extension.SaveAs3(step, 0, 3, null, null, ref errors, ref warnings);
                }
                finally
                {
                    if (suspended)
                    {
                        try { selections.ResumeSelectionList(); }
                        catch (COMException) { throw new SnapshotException("SELECTION_RESTORE_FAILED", "导出后未能恢复选择集，请检查当前选中状态；本次结果未发布。"); }
                    }
                }
                if (!saved || errors != 0 || !File.Exists(step))
                    throw new SnapshotException("STEP_EXPORT_FAILED", "临时 STEP 导出失败（错误 " + errors + "，警告 " + warnings + "）。请检查模型状态。");
                long size = new FileInfo(step).Length;
                if (size <= 0 || size > 30L * 1024 * 1024)
                    throw new SnapshotException("STEP_SIZE_LIMIT", "临时 STEP 为空或超过 30 MB，请先简化模型。");
                ModelState after = ReadState(application);
                if (!before.SameAs(after)) throw new SnapshotException("MODEL_CHANGED", "导出期间模型或配置发生变化，请重新检测。");
                return new SnapshotLease(id, folder, step, after, generation, warnings);
            }
            catch { DeleteOwnedFolder(folder, id); throw; }
        }

        internal static void DeleteOwnedFolder(string folder, string id)
        {
            try
            {
                string root = Path.GetFullPath(TempRoot).TrimEnd(Path.DirectorySeparatorChar) + Path.DirectorySeparatorChar;
                string target = Path.GetFullPath(folder);
                if (!target.StartsWith(root, StringComparison.OrdinalIgnoreCase) || Path.GetFileName(target) != id) return;
                if (Directory.Exists(target)) Directory.Delete(target, true);
            }
            catch (IOException) { /* OS/antivirus may hold a temporary file. */ }
            catch (UnauthorizedAccessException) { }
        }
    }
}
