"""Drive the real, full MSI user interface on a clean Windows test runner."""

import ctypes as c
from ctypes import wintypes as w
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time

user32 = c.windll.user32
WindowCallback = c.WINFUNCTYPE(w.BOOL, w.HWND, w.LPARAM)
user32.EnumWindows.argtypes = [WindowCallback, w.LPARAM]
user32.EnumChildWindows.argtypes = [w.HWND, WindowCallback, w.LPARAM]
user32.GetClassNameW.argtypes = [w.HWND, w.LPWSTR, c.c_int]
user32.GetWindowThreadProcessId.argtypes = [w.HWND, c.POINTER(w.DWORD)]
user32.IsWindowVisible.argtypes = [w.HWND]
user32.IsWindowEnabled.argtypes = [w.HWND]
user32.PostMessageW.argtypes = [w.HWND, w.UINT, w.WPARAM, w.LPARAM]
user32.SendMessageTimeoutW.argtypes = [
    w.HWND, w.UINT, w.WPARAM, w.LPARAM, w.UINT, w.UINT, c.POINTER(c.c_size_t)
]
WM_GETTEXT, WM_SETTEXT, BM_CLICK = 0x000D, 0x000C, 0x00F5


def windows(parent=None):
    found = []

    @WindowCallback
    def collect(hwnd, _):
        if user32.IsWindowVisible(hwnd) and user32.IsWindowEnabled(hwnd):
            found.append(hwnd)
        return True

    if parent is None:
        user32.EnumWindows(collect, 0)
    else:
        user32.EnumChildWindows(parent, collect, 0)
    return found


def class_name(hwnd):
    name = c.create_unicode_buffer(100)
    user32.GetClassNameW(hwnd, name, len(name))
    return name.value.lower()


def control_text(hwnd, value=None):
    # GetWindowText cannot read edit controls in another process.
    buffer = c.create_unicode_buffer(1024 if value is None else value)
    message = WM_GETTEXT if value is None else WM_SETTEXT
    if not user32.SendMessageTimeoutW(
        hwnd, message, len(buffer), c.addressof(buffer), 2, 2000, None
    ):
        if value is None:
            return ""  # The installer can dispose controls while changing pages.
        raise RuntimeError("The installer stopped responding")
    return buffer.value if value is None else None


def wait_button(process, label):
    deadline = time.monotonic() + 60
    visible = []
    while time.monotonic() < deadline:
        if process.poll() is not None:
            raise RuntimeError(f"Installer exited before {label} with code {process.returncode}")
        visible = []
        for dialog in windows():
            pid = w.DWORD()
            user32.GetWindowThreadProcessId(dialog, c.byref(pid))
            if pid.value != process.pid:
                continue
            controls = windows(dialog)
            for control in controls:
                if class_name(control) == "button":
                    caption = control_text(control).replace("&", "")
                    visible.append(caption)
                    if caption.startswith(label):
                        return dialog, control
        time.sleep(0.1)
    raise RuntimeError(f"Missing {label} button. Visible buttons: {visible}")


def click(control):
    if not user32.PostMessageW(control, BM_CLICK, 0, 0):
        raise RuntimeError("Could not click installer button")


def test_wizard(package, target):
    process = subprocess.Popen(["msiexec", "/i", str(package), "/qf", "/norestart"])
    try:
        _, browse = wait_button(process, "浏览")
        click(browse)
        dialog, accept = wait_button(process, "确定")
        (folder,) = [hwnd for hwnd in windows(dialog) if class_name(hwnd) == "edit"]
        control_text(folder, str(target))
        click(accept)
        dialog, advance = wait_button(process, "下一步")
        (folder,) = [hwnd for hwnd in windows(dialog) if class_name(hwnd) == "edit"]
        assert Path(control_text(folder)) == target, "The browser did not apply the selected directory"
        click(advance)
        _, install = wait_button(process, "安装")
        click(install)
        _, finish = wait_button(process, "完成")
        assert (target / "agentfleets-desktop.exe").is_file(), "The selected directory was ignored"
        # An interactive installation must wait for the user to finish.
        time.sleep(1)
        assert process.poll() is None, "The completion page closed itself"
        click(finish)
        if process.wait(timeout=30) != 0:
            raise RuntimeError(f"Interactive installation failed with code {process.returncode}")
    finally:
        if process.poll() is None:
            process.kill()
            process.wait(timeout=15)


def main():
    if len(sys.argv) > 1:
        package = Path(sys.argv[1]).resolve(strict=True)
    else:
        (package,) = Path("apps/desktop-windows/dist").resolve().glob("*.msi")
    if (Path(os.environ["ProgramFiles"]) / "AgentFleets Desktop" / "agentfleets-desktop.exe").exists():
        raise RuntimeError("The installer UI smoke test requires a clean Windows runner")
    with tempfile.TemporaryDirectory() as tmp:
        target = Path(tmp) / "工具 Custom Install"
        target.mkdir()
        try:
            test_wizard(package, target)
        finally:
            if (target / "agentfleets-desktop.exe").exists():
                subprocess.run(["msiexec", "/x", str(package), "/qn", "/norestart"], check=True, timeout=120)
        assert not (target / "agentfleets-desktop.exe").exists(), "Uninstall left the executable behind"
    print("Browse, custom-folder install, explicit Finish and uninstall passed")


if __name__ == "__main__":
    main()
