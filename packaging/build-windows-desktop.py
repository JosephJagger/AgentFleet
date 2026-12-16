#!/usr/bin/env python3
"""Build a local x64 AgentFleets Desktop MSI with WiX 3 (Windows) or wixl (Linux)."""

import csv
import json
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import uuid

from desktop_notices import write_notices

APP = Path(__file__).resolve().parents[1] / "apps" / "desktop-windows"
WINDOWS = os.name == "nt"
TARGET = "x86_64-pc-windows-msvc" if WINDOWS else "x86_64-pc-windows-gnu"
# Keep one Windows Installer product identity per desktop version.
PRODUCT_NAMESPACE = uuid.UUID("06577454-656d-42c8-9d8a-67f5db8089a9")


def wix_tool(name):
    executable = shutil.which(name)
    if not executable and "WIX" in os.environ:
        candidate = Path(os.environ["WIX"]) / "bin" / (name + ".exe")
        if candidate.is_file():
            executable = candidate
    if not executable:
        raise SystemExit(f"WiX Toolset 3 is required: could not find {name}.exe")
    return executable


def build_with_wixl(stage, name, defines):
    # wixl 0.106 writes localized strings using libgsf's active Windows locale,
    # but leaves the database string pool marked as code page 0.
    env = {**os.environ, "WINDOWS_LANGUAGE": "zh_CN"}
    subprocess.run(["wixl", "--ext", "ui", "-a", "x64",
                    *[arg for define in defines for arg in ("-D", define)],
                    "-o", name, "desktop.wxs"], cwd=stage, env=env, check=True)
    (stage / "_ForceCodepage.idt").write_bytes(b"\r\n\r\n936\t_ForceCodepage\r\n")

    # Older wixl also omits Secure=yes directory properties from the elevated
    # install and skips directory controls when linking the keyboard tab order.
    properties = subprocess.check_output(
        ["msiinfo", "export", name, "Property"], cwd=stage, env=env, encoding="utf-8"
    )
    secure = next(row[1] for row in csv.reader(properties.splitlines(), delimiter="\t")
                  if row[0] == "SecureCustomProperties").split(";")
    if "INSTALLFOLDER" not in secure:
        secure.append("INSTALLFOLDER")
    updates = [
        "UPDATE `Property` SET `Value`='{}' WHERE `Property`='SecureCustomProperties'".format(";".join(secure))
    ]
    for dialog, controls in {
        "DestinationDlg": ["Path", "Browse", "Next", "Cancel"],
        "BrowseFolderDlg": ["Path", "Drive", "Up", "NewFolder", "Folders", "OK", "Cancel"],
    }.items():
        for current, following in zip(controls, controls[1:] + controls[:1]):
            updates.append(f"UPDATE `Control` SET `Control_Next`='{following}' "
                           f"WHERE `Dialog_`='{dialog}' AND `Control`='{current}'")

    subprocess.run(["msibuild", name, "-i", "_ForceCodepage.idt",
                    *[arg for update in updates for arg in ("-q", update)],
                    "-s", "AgentFleets Desktop", "AgentFleets", "x64;2052"],
                   cwd=stage, env=env, check=True)


def main():
    metadata = json.loads(subprocess.check_output(
        ["cargo", "metadata", "--locked", "--format-version=1", "--filter-platform", TARGET], cwd=APP
    ))
    packages = {p["name"]: p for p in metadata["packages"]}
    version = packages["agentfleets-desktop"]["version"]
    product_code = str(uuid.uuid5(PRODUCT_NAMESPACE, "x64/" + version)).upper()
    build = ["cargo", "build", "--release", "--target", TARGET, "--locked"]
    if WINDOWS:
        build += ["--config", 'target.x86_64-pc-windows-msvc.rustflags=["-C","target-feature=+crt-static"]']
    subprocess.run(build, cwd=APP, check=True)
    exe = Path(metadata["target_directory"]) / TARGET / "release" / "agentfleets-desktop.exe"

    dist = APP / "dist"
    dist.mkdir(exist_ok=True)
    name = f"AgentFleets-Desktop-{version}-x64.msi"
    with tempfile.TemporaryDirectory(dir=dist) as work:
        stage = Path(work)
        shutil.copy2(APP / "installer" / "desktop.wxs", stage)
        shutil.copy2(APP / "installer" / "wizard.wxi", stage)
        shutil.copy2(APP / "assets" / "agentfleets.ico", stage)
        shutil.copy2(exe, stage)
        write_notices(metadata, stage / "ThirdPartyNotices.txt")
        if not WINDOWS:
            # webview2-com-sys links its bundled loader DLL dynamically for GNU.
            sdk = Path(packages["webview2-com-sys"]["manifest_path"]).parent
            shutil.copy2(sdk / "x64" / "WebView2Loader.dll", stage)
        defines = [f"ProductVersion={version}", f"ProductCode={product_code}",
                   f"LoaderDll={int(not WINDOWS)}"]
        if WINDOWS:
            subprocess.run([wix_tool("candle"), "-nologo", "-arch", "x64",
                            *["-d" + d for d in defines], "desktop.wxs"], cwd=stage, check=True)
            subprocess.run([wix_tool("light"), "-nologo", "-ext", "WixUIExtension", "-cultures:zh-CN", "-out", name, "desktop.wixobj"],
                           cwd=stage, check=True)
        else:
            build_with_wixl(stage, name, defines)
        (stage / name).replace(dist / name)
    print(dist / name)


if __name__ == "__main__":
    main()
