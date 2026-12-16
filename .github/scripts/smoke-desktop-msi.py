"""Exercise the installed Windows client on a disposable Windows CI runner."""

import os
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
import subprocess
import tempfile
import threading


def exercise_client(executable, profile):
    rendered = threading.Event()

    class Panel(BaseHTTPRequestHandler):
        def do_GET(self):
            if self.path == "/ready":
                rendered.set()
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.end_headers()
            if self.path == "/workbench":
                self.wfile.write(b"<title>Desktop smoke test</title><script>fetch('/ready')</script>")

    with ThreadingHTTPServer(("127.0.0.1", 0), Panel) as server:
        threading.Thread(target=server.serve_forever, daemon=True).start()
        settings = profile / "AgentFleets" / "Desktop"
        settings.mkdir(parents=True)
        (settings / "panel-url.txt").write_text(
            f"http://127.0.0.1:{server.server_port}/", encoding="utf-8"
        )
        client = subprocess.Popen([executable], env={**os.environ, "LOCALAPPDATA": str(profile)})
        try:
            if not rendered.wait(60):
                raise RuntimeError(f"WebView2 did not render the local panel. Exit code {client.poll()}")
            subprocess.run(
                ["powershell", "-NoProfile", "-Command",
                 f"if (-not (Get-Process -Id {client.pid}).CloseMainWindow()) {{ exit 1 }}"],
                check=True,
            )
            if client.wait(timeout=15) != 0:
                raise RuntimeError("The desktop client failed to close cleanly")
        finally:
            if client.poll() is None:
                subprocess.run(["taskkill", "/PID", str(client.pid), "/T", "/F"], check=False)
                client.wait(timeout=15)
            server.shutdown()


def main():
    (package,) = Path("apps/desktop-windows/dist").resolve().glob("*.msi")
    executable = Path(os.environ["ProgramFiles"]) / "AgentFleets Desktop" / "agentfleets-desktop.exe"
    shortcut = (Path(os.environ["ProgramData"]) / "Microsoft/Windows/Start Menu/Programs"
                / "AgentFleets Desktop.lnk")
    if executable.exists() or shortcut.exists():
        raise RuntimeError("The installer smoke test needs a clean Windows runner")
    with tempfile.TemporaryDirectory() as tmp:
        subprocess.run(["msiexec", "/i", package, "/qn", "/norestart"], check=True, timeout=120)
        try:
            if not shortcut.is_file():
                raise RuntimeError(f"Missing Start menu shortcut {shortcut}")
            exercise_client(executable, Path(tmp))
        finally:
            subprocess.run(["msiexec", "/x", package, "/qn", "/norestart"], check=True, timeout=120)
    if executable.exists() or shortcut.exists():
        raise RuntimeError("The uninstaller left the executable or shortcut in place")


if __name__ == "__main__":
    main()
