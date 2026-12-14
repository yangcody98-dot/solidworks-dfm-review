"""Prepare the packaged-only SW runner from the existing portable owner loop."""
from pathlib import Path

WATCHER = '''
def watch_solidworks_owner():
    # Wait-only access: the host CAD process is never terminated or job-owned.
    import threading
    raw = os.environ.get("ZHIQIAN_SW_OWNER_PID", "")
    if not raw.isdigit() or int(raw) < 1:
        raise RuntimeError("SolidWorks owner PID is missing")
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [ctypes.c_ulong, ctypes.c_int, ctypes.c_ulong]
    kernel.OpenProcess.restype = ctypes.c_void_p
    kernel.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_ulong]
    kernel.WaitForSingleObject.restype = ctypes.c_ulong
    kernel.CloseHandle.argtypes = [ctypes.c_void_p]
    handle = kernel.OpenProcess(0x00100000, False, int(raw))
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    def owner_ended():
        try:
            result = kernel.WaitForSingleObject(handle, 0xffffffff)
            if result in (0, 0xffffffff):
                os._exit(0)  # OS closes our private job handle, ending workers.
        finally:
            kernel.CloseHandle(handle)
    threading.Thread(target=owner_ended, daemon=True).start()
    os.environ["ZHIQIAN_SW_PLUGIN"] = "1"

'''


def prepare(project: Path, destination: Path):
    source = (project / 'packaging/portable_start.py').read_text(encoding='utf-8')
    source = source.replace('PORT = 8767', 'PORT = 8770')
    source = source.replace('if __name__ == "__main__":\n    raise SystemExit(main())', WATCHER + '\nif __name__ == "__main__":\n    watch_solidworks_owner()\n    raise SystemExit(main())')
    destination.write_text(source, encoding='utf-8')


if __name__ == '__main__':
    project = Path(__file__).resolve().parents[1]
    prepare(project, project / 'solidworks-addin/sw_service.py')
