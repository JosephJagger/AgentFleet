use std::fs;
use std::io::{ErrorKind, Write};
use std::path::Path;

use tempfile::NamedTempFile;
use url::{Host, Url};

const SETTINGS_FILE: &str = "panel-url.txt";
const HOSTED_PANEL: &str = "https://agentfleets.cn";
const LEGACY_HOSTED_PANEL: &str = "https://www.agentfleets.cn/";

pub fn default_panel() -> Url {
    Url::parse(HOSTED_PANEL).expect("valid built-in panel URL")
}

pub fn workbench_url(origin: &Url) -> Url {
    let mut url = origin.clone();
    url.set_path("/workbench");
    url
}

pub fn can_navigate(panel: &Url, raw: &str) -> bool {
    let Ok(url) = Url::parse(raw) else {
        return false;
    };
    if !matches!(url.scheme(), "https" | "http")
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return false;
    }
    // The panel's Apple web sign-in performs a top-level redirect, then Apple
    // posts the result back to the panel in the same browser context.
    url.origin() == panel.origin()
        || (panel.scheme() == "https"
            && url.origin().ascii_serialization() == "https://appleid.apple.com")
}

/// Where a top-level navigation in a panel window should go.
#[derive(Debug, PartialEq, Eq)]
pub enum Navigation {
    /// Stay in the desktop window.
    Panel,
    /// Hand an ordinary web link to the default browser.
    External(Url),
    /// Drop it: unsupported schemes and URLs with embedded credentials.
    Block,
}

pub fn classify(panel: &Url, raw: &str) -> Navigation {
    if can_navigate(panel, raw) {
        return Navigation::Panel;
    }
    match Url::parse(raw) {
        Ok(url)
            if matches!(url.scheme(), "https" | "http")
                && url.has_host()
                && url.username().is_empty()
                && url.password().is_none() =>
        {
            Navigation::External(url)
        }
        _ => Navigation::Block,
    }
}

/// Popups additionally start at about:blank and may show a panel blob (file previews).
pub fn popup_navigation(panel: &Url, raw: &str) -> Navigation {
    if raw == "about:blank" {
        return Navigation::Panel;
    }
    if let Ok(url) = Url::parse(raw)
        && url.scheme() == "blob"
    {
        return if url.origin() == panel.origin() {
            Navigation::Panel
        } else {
            Navigation::Block
        };
    }
    classify(panel, raw)
}

/// Panel load failures that mean the server is unreachable or restarting.
pub fn is_gateway_failure(http_status: i32) -> bool {
    matches!(http_status, 502..=504)
}

/// Seconds before the offline page retries on its own, backing off to 30s.
pub fn retry_delay(failures: u32) -> u32 {
    match failures {
        0 | 1 => 3,
        2 => 5,
        3 => 10,
        4 => 20,
        _ => 30,
    }
}

const BACKGROUND_FILE: &str = "background.txt";
/// The panel's default (eyecare) theme colour, used before the first visit.
const DEFAULT_BACKGROUND: (u8, u8, u8) = (0xf4, 0xec, 0xd6);

pub fn parse_color(raw: &str) -> Option<(u8, u8, u8)> {
    let hex = raw.trim().strip_prefix('#')?;
    if hex.len() != 6 || !hex.bytes().all(|b| b.is_ascii_hexdigit()) {
        return None;
    }
    let channel = |i: usize| u8::from_str_radix(&hex[i..i + 2], 16).ok();
    Some((channel(0)?, channel(2)?, channel(4)?))
}

/// The last panel theme colour, so the window opens without a white flash.
pub fn load_background(dir: &Path) -> (u8, u8, u8) {
    fs::read_to_string(dir.join(BACKGROUND_FILE))
        .ok()
        .and_then(|value| parse_color(&value))
        .unwrap_or(DEFAULT_BACKGROUND)
}

pub fn save_background(dir: &Path, color: (u8, u8, u8)) -> std::io::Result<()> {
    let (r, g, b) = color;
    let mut tmp = NamedTempFile::new_in(dir)?;
    writeln!(tmp, "#{r:02x}{g:02x}{b:02x}")?;
    tmp.persist(dir.join(BACKGROUND_FILE))?;
    Ok(())
}

pub fn validate(raw: &str) -> Result<Url, String> {
    let raw = raw.trim();
    let invalid = "请输入完整的面板地址。 Enter a full panel URL.";
    let invalid_origin =
        "请输入服务器地址或工作台地址。 Enter the server address or its /workbench URL.";
    let (_, address) = raw.split_once("://").ok_or(invalid)?;
    let (authority, path) = address.split_once('/').unwrap_or((address, ""));
    if authority.is_empty() || raw.chars().any(|c| c.is_control() || c == '\\') {
        return Err(invalid.into());
    }
    // Check the original input before URL parsing can strip user info or simplify paths.
    if authority.contains(['?', '#', '@']) || !matches!(path, "" | "workbench" | "workbench/") {
        return Err(invalid_origin.into());
    }
    let mut url = Url::parse(raw).map_err(|_| invalid)?;
    let host = url.host().ok_or(invalid)?;
    let loopback = match host {
        Host::Domain(name) => name.eq_ignore_ascii_case("localhost"),
        Host::Ipv4(ip) => ip.is_loopback(),
        Host::Ipv6(ip) => ip.is_loopback(),
    };
    if url.scheme() != "https" && !(url.scheme() == "http" && loopback) {
        return Err("请使用 HTTPS，本机可用 HTTP。 Use HTTPS or a loopback HTTP address.".into());
    }
    url.set_path("/");
    // Version 0.1.0 offered the public marketing site as its hosted panel.
    if url.as_str() == LEGACY_HOSTED_PANEL {
        return Ok(default_panel());
    }
    Ok(url)
}

pub fn load(dir: &Path) -> Result<Option<Url>, String> {
    match fs::read_to_string(dir.join(SETTINGS_FILE)) {
        Ok(value) => validate(&value).map(Some),
        Err(err) if err.kind() == ErrorKind::NotFound => Ok(None),
        Err(err) => Err(format!(
            "读取面板设置失败。 Could not read panel settings. {err}"
        )),
    }
}

pub fn save(dir: &Path, panel: &Url) -> Result<(), String> {
    let url = validate(panel.as_str())?;
    let write = || -> std::io::Result<()> {
        fs::create_dir_all(dir)?;
        let mut tmp = NamedTempFile::new_in(dir)?;
        writeln!(tmp, "{}", url.as_str())?;
        tmp.as_file().sync_all()?;
        tmp.persist(dir.join(SETTINGS_FILE))?;
        Ok(())
    };
    write().map_err(|err| format!("保存面板设置失败。 Could not save panel settings. {err}"))
}

#[cfg(windows)]
pub fn html(panel: &Url) -> String {
    let value = escape_html(panel.as_str());
    include_str!("settings.html")
        .replace(
            "{{BRAND_MARK}}",
            include_str!("../../web/public/favicon.svg"),
        )
        .replace("{{HOSTED_PANEL}}", HOSTED_PANEL)
        .replace("{{PANEL_URL}}", &value)
}

fn escape_html(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('"', "&quot;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

/// Packaged page shown in the panel window when the panel cannot be reached.
pub fn offline_html(panel: &Url, retry_seconds: u32, background: (u8, u8, u8)) -> String {
    let (r, g, b) = background;
    // Pick readable ink for the remembered panel background.
    let dark = u32::from(r) * 299 + u32::from(g) * 587 + u32::from(b) * 114 < 128_000;
    include_str!("offline.html")
        .replace(
            "{{BRAND_MARK}}",
            include_str!("../../web/public/favicon.svg"),
        )
        .replace("{{SCHEME}}", if dark { "dark" } else { "light" })
        .replace("{{BACKGROUND}}", &format!("#{r:02x}{g:02x}{b:02x}"))
        .replace("{{PANEL_URL}}", &escape_html(panel.as_str()))
        .replace("{{RETRY_SECONDS}}", &retry_seconds.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn accepts_panel_origins_and_local_http() {
        assert_eq!(
            validate(" HTTPS://Panel.Example:443/ ").unwrap().as_str(),
            "https://panel.example/"
        );
        for url in [
            "http://localhost:3215",
            "http://127.0.0.2:80",
            "http://[::1]:3215/",
        ] {
            assert!(validate(url).is_ok(), "{url}");
        }
    }

    #[test]
    fn opens_the_workbench_on_the_configured_panel() {
        assert_eq!(
            workbench_url(&default_panel()).as_str(),
            "https://agentfleets.cn/workbench"
        );
        let local = validate("http://127.0.0.1:3215").unwrap();
        assert_eq!(
            workbench_url(&local).as_str(),
            "http://127.0.0.1:3215/workbench"
        );
        assert_eq!(local.as_str(), "http://127.0.0.1:3215/");
    }

    #[test]
    fn saves_only_the_origin_for_a_pasted_workbench_link() {
        for suffix in ["/workbench", "/workbench/"] {
            assert_eq!(
                validate(&format!("https://panel.example:8443{suffix}"))
                    .unwrap()
                    .as_str(),
                "https://panel.example:8443/"
            );
        }
        assert_eq!(
            validate("https://www.agentfleets.cn/workbench").unwrap(),
            default_panel()
        );
    }

    #[test]
    fn migrates_the_saved_hosted_origin_from_0_1_0() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(
            dir.path().join(SETTINGS_FILE),
            "https://www.agentfleets.cn/\n",
        )
        .unwrap();
        assert_eq!(load(dir.path()).unwrap(), Some(default_panel()));
        let custom = validate("https://www.agentfleets.cn:8443").unwrap();
        assert_eq!(
            workbench_url(&custom).as_str(),
            "https://www.agentfleets.cn:8443/workbench"
        );
    }

    #[test]
    fn allows_the_panel_and_apple_sign_in_round_trip() {
        let panel = validate("https://panel.example:8443").unwrap();
        for url in [
            "https://panel.example:8443/api/auth/apple/web/start",
            "https://appleid.apple.com/auth/authorize",
            "https://panel.example:8443/api/auth/apple/web/callback",
        ] {
            assert!(can_navigate(&panel, url), "{url}");
        }
        for url in [
            "https://agentfleets.cn/workbench",
            "https://panel.example/api/auth/apple/web/callback",
            "http://appleid.apple.com/auth/authorize",
            "https://appleid.apple.com:8443/auth/authorize",
            "https://appleid.apple.com.example/auth/authorize",
            "https://user@appleid.apple.com/auth/authorize",
            "blob:https://appleid.apple.com/file",
        ] {
            assert!(!can_navigate(&panel, url), "{url}");
        }
    }

    #[test]
    fn sends_other_sites_to_the_browser_and_drops_unsafe_links() {
        let panel = validate("https://panel.example").unwrap();
        assert_eq!(
            classify(&panel, "https://panel.example/workbench?s=1"),
            Navigation::Panel
        );
        assert_eq!(
            classify(&panel, "https://appleid.apple.com/auth/authorize"),
            Navigation::Panel
        );
        for url in [
            "https://github.com/JosephJagger",
            "http://example.com/docs",
            "https://panel.example:8443/",
        ] {
            assert!(
                matches!(classify(&panel, url), Navigation::External(_)),
                "{url}"
            );
        }
        for url in [
            "file:///C:/Windows",
            "javascript:alert(1)",
            "ms-settings:privacy",
            "https://user:pw@example.com/",
            "about:blank",
            "data:text/html,hi",
        ] {
            assert_eq!(classify(&panel, url), Navigation::Block, "{url}");
        }
    }

    #[test]
    fn popups_allow_blank_and_panel_blobs_only() {
        let panel = validate("https://panel.example").unwrap();
        for url in [
            "about:blank",
            "blob:https://panel.example/3c1e7a52-90b4-4f0e-9a4e-1f5f0d6f2b10",
            "https://panel.example/workbench?broadcast=1",
        ] {
            assert_eq!(popup_navigation(&panel, url), Navigation::Panel, "{url}");
        }
        for url in [
            "blob:https://evil.example/3c1e7a52",
            "blob:null/3c1e7a52",
            "data:text/html,hi",
        ] {
            assert_eq!(popup_navigation(&panel, url), Navigation::Block, "{url}");
        }
        assert!(matches!(
            popup_navigation(&panel, "https://example.com/"),
            Navigation::External(_)
        ));
    }

    #[test]
    fn remembers_the_panel_background() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load_background(dir.path()), DEFAULT_BACKGROUND);
        assert_eq!(parse_color(" #1E1e1e "), Some((0x1e, 0x1e, 0x1e)));
        for bad in ["1e1e1e", "#1e1e1", "#1e1e1g", "rgb(0,0,0)", "#ff\u{e9}000"] {
            assert_eq!(parse_color(bad), None, "{bad}");
        }
        save_background(dir.path(), (0x14, 0x17, 0x1c)).unwrap();
        assert_eq!(load_background(dir.path()), (0x14, 0x17, 0x1c));
        fs::write(dir.path().join(BACKGROUND_FILE), "garbage").unwrap();
        assert_eq!(load_background(dir.path()), DEFAULT_BACKGROUND);
    }

    #[test]
    fn backs_off_offline_retries_and_detects_gateway_errors() {
        let delays: Vec<_> = (0..7).map(retry_delay).collect();
        assert_eq!(delays, [3, 3, 5, 10, 20, 30, 30]);
        assert!(is_gateway_failure(502) && is_gateway_failure(504));
        assert!(!is_gateway_failure(500) && !is_gateway_failure(404) && !is_gateway_failure(200));
    }

    #[test]
    fn offline_page_escapes_the_panel_and_matches_the_theme() {
        let panel = Url::parse("https://panel.example/").unwrap();
        let page = offline_html(&panel, 5, (0x1e, 0x1e, 0x1e));
        assert!(page.contains("color-scheme: dark"));
        assert!(page.contains("#1e1e1e"));
        assert!(page.contains("https://panel.example/"));
        assert!(!page.contains("{{"));
        let light = offline_html(&panel, 3, DEFAULT_BACKGROUND);
        assert!(light.contains("color-scheme: light"));
        assert_eq!(
            escape_html("<a href=\"x\">&"),
            "&lt;a href=&quot;x&quot;&gt;&amp;"
        );
    }

    #[test]
    fn rejects_non_origins_and_remote_plaintext() {
        for url in [
            "panel.example",
            "https://",
            "file:///C:/",
            "javascript:alert(1)",
            "https://example.com/path/..",
            "https://example.com/?ticket=secret",
            "https://example.com/workbench?ticket=secret",
            "https://example.com/workbench/#fragment",
            "https://example.com//workbench",
            "https://admin:secret@example.com",
            "https://@example.com",
            "https://example.com/#fragment",
            "https://example.com\\other",
            "https://exa\nmple.com",
            "http://localhost.example",
            "http://192.168.1.20",
        ] {
            assert!(validate(url).is_err(), "{url}");
        }
    }

    #[test]
    fn loads_missing_saved_replaced_and_invalid_settings() {
        let tmp = tempfile::tempdir().unwrap();
        let dir = tmp.path().join("profile");
        assert_eq!(load(&dir).unwrap(), None);
        for url in [default_panel(), validate("http://localhost:3215").unwrap()] {
            save(&dir, &url).unwrap();
            assert_eq!(load(&dir).unwrap(), Some(url));
        }
        fs::write(dir.join(SETTINGS_FILE), "file:///broken").unwrap();
        assert!(load(&dir).is_err());
    }
}
