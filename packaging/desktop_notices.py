"""Assemble the desktop installer's notices from cargo metadata --filter-platform."""

from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
LICENSES = ROOT / "apps" / "desktop-windows" / "installer" / "licenses"
WEBVIEW2_LICENSE = "https://www.nuget.org/packages/Microsoft.Web.WebView2/1.0.3800.47/License"


def write_notices(metadata, output):
    sections = ["AgentFleets Desktop", (ROOT / "LICENSE").read_text(encoding="utf-8")]
    # The pinned webview2-com-sys crate redistributes the loader from Microsoft's
    # NuGet SDK without its original LICENSE.txt and NOTICE.txt.
    sections.extend(["Microsoft Edge WebView2 SDK loader", WEBVIEW2_LICENSE])
    for filename in ("WebView2Loader-LICENSE.txt", "WebView2Loader-NOTICE.txt"):
        sections.append((LICENSES / filename).read_text(encoding="utf-8"))

    sections.append("Rust dependencies")
    for package in sorted(metadata["packages"], key=lambda p: (p["name"], p["version"])):
        if package["id"] in metadata["workspace_members"]:
            continue
        name, version = package["name"], package["version"]
        root = Path(package["manifest_path"]).parent
        files = {
            path for path in root.iterdir()
            if path.is_file() and path.name.lower().startswith(("license", "licence", "notice", "copying", "copyright"))
        }
        if package["license_file"]:
            files.add(root / package["license_file"])
        if not files and package["repository"] == "https://github.com/wravery/webview2-rs":
            # All three bindings crates omit the shared workspace license.
            files.add(LICENSES / "webview2-rs-LICENSE.txt")
        url = f"https://crates.io/crates/{name}/{version}"
        sections.append(f"--- {name} {version} ---\n{package['license'] or 'See license file'}\n{url}")
        for path in sorted(files):
            sections.append(f"{path.name}\n{path.read_text(encoding='utf-8-sig').rstrip()}")

    output.write_text("\n\n".join(section.rstrip() for section in sections) + "\n", encoding="utf-8")
