# AgentFleets Desktop for Windows

## 安装与连接

1. 在 Windows 10/11 x64 上双击 `AgentFleets-Desktop-<版本>-x64.msi`，在安装向导中选择目标文件夹，确认路径后点击“安装”。安装结束后点击“完成”退出向导。已安装 0.1.x 旧版本的电脑可直接运行新版 MSI 升级。
2. 从开始菜单打开 **AgentFleets Desktop**。默认打开官方工作台。首次使用时会显示登录表单，已有有效登录会话时直接进入工作区。如果电脑缺少 WebView2，启动提示可以打开微软下载页。安装 **Evergreen Runtime** 后再次启动桌面版。[Microsoft WebView2 下载](https://developer.microsoft.com/microsoft-edge/webview2/#download-section)
3. 使用自托管服务时，打开 **面板 → 面板连接…**，输入面板的 HTTPS 地址和可选端口，然后选择 **保存并连接**。同一台电脑上的服务也支持 `http://localhost:端口`。网络恢复后可以用 **面板 → 刷新** 重试。

连不上面板（断网、DNS 失败或面板更新期间返回 502–504）时，窗口显示内置的离线页，按 3、5、10、20、30 秒逐步退避自动重连，也可以立即重试或更改面板连接。重连会回到出错前打开的页面。语音通话进行中关闭窗口时会先确认，避免误挂断。其他网站的链接在默认浏览器中打开；文件预览和直播画面等弹出窗口仍沿用面板的链接规则。窗口会记住面板主题的背景色，启动时不再白屏闪烁。

桌面窗口通过 WebView2 显示已部署的工作台，需要能连接所选面板。面板地址和登录状态保存在当前 Windows 用户的 `%LOCALAPPDATA%\AgentFleets\Desktop` 目录。需要让这台电脑运行 AI 任务时，请登录面板后选择“添加主机”，按现有 Windows 主机流程安装连接服务。[主机连接说明](../../README.zh-CN.md#快速安装)

可在 Windows“设置 → 应用”中卸载客户端。卸载会移除程序文件和开始菜单入口，保留该用户的桌面版设置和登录数据。若要彻底清除，请在退出应用后删除上述 `Desktop` 目录。

## Build the MSI

Run these commands from the repository root on Windows with stable Rust (x64 MSVC), Visual Studio C++ Build Tools and Windows SDK, WiX Toolset 3 and Python 3 installed. The build script finds `candle.exe` and `light.exe` through `PATH` or the WiX 3 `WIX` environment variable.

```powershell
cargo test --locked --manifest-path apps/desktop-windows/Cargo.toml
python packaging/build-windows-desktop.py
```

The package version comes from `Cargo.toml`. The unsigned development installer is written to `apps/desktop-windows/dist/AgentFleets-Desktop-<version>-x64.msi`. The Windows desktop workflow exercises the directory chooser and the Finish button on a disposable Windows runner. It also runs a silent installation, checks that the installed client opens a loopback panel at `/workbench` and executes JavaScript, then uninstalls it. A successful run makes the installer available under **Artifacts → AgentFleets-Desktop-windows-x64**. [Windows desktop MSI workflow](../../.github/workflows/windows-desktop.yml)

Linux developers can cross-build the x64 installer with MinGW-w64 (including `windres`), `wixl` 0.106 with its UI extension, `msitools` and the Rust Windows GNU target.

```sh
rustup target add x86_64-pc-windows-gnu
python3 packaging/build-windows-desktop.py
```
