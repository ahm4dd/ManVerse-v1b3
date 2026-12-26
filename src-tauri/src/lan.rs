use serde::{Deserialize, Serialize};
use std::net::{IpAddr, Ipv6Addr};
use std::time::Duration;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanAddress {
    pub address: String,
    pub family: String,
    pub name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanAccessInfo {
    pub enabled: bool,
    pub host: Option<String>,
    pub ui_port: u16,
    pub api_port: u16,
    pub ui_url: String,
    pub api_url: String,
    pub bind_host: String,
    pub addresses: Vec<LanAddress>,
    pub ui_running: bool,
    pub api_running: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LanHealth {
    pub api: bool,
    pub ui: bool,
}

const VIRTUAL_IFACE_PATTERNS: &[&str] = &[
    "vethernet",
    "wsl",
    "hyper-v",
    "docker",
    "virtualbox",
    "vbox",
    "vmware",
    "loopback",
    "tailscale",
    "zerotier",
    "wg",
    "nordlynx",
    "hamachi",
    "radmin",
    "bluetooth",
];

const PHYSICAL_IFACE_PATTERNS: &[&str] = &["wi-fi", "wifi", "ethernet", "en", "wl"];

fn is_link_local_ipv6(ip: &IpAddr) -> bool {
    matches!(ip, IpAddr::V6(v6) if (v6.segments()[0] & 0xffc0) == 0xfe80)
}

fn is_usable_lan_ip(ip: &IpAddr) -> bool {
    if ip.is_loopback() || ip.is_unspecified() {
        return false;
    }
    match ip {
        IpAddr::V4(v4) => !v4.is_link_local(),
        IpAddr::V6(_) => !is_link_local_ipv6(ip),
    }
}

fn is_virtual_interface(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    VIRTUAL_IFACE_PATTERNS
        .iter()
        .any(|pattern| lower.contains(pattern))
}

fn is_physical_interface(name: &str) -> bool {
    let lower = name.to_ascii_lowercase();
    PHYSICAL_IFACE_PATTERNS
        .iter()
        .any(|pattern| lower.contains(pattern))
}

fn ipv4_subnet_tier(v4: &std::net::Ipv4Addr) -> u8 {
    let [a, b, _, _] = v4.octets();
    if a == 192 && b == 168 {
        0
    } else if a == 10 {
        1
    } else if a == 172 && (16..=31).contains(&b) {
        2
    } else if a == 100 && (64..=127).contains(&b) {
        3
    } else {
        4
    }
}

fn address_priority(name: &str, ip: &IpAddr, default_ip: Option<IpAddr>) -> u8 {
    if ip.is_ipv4() && default_ip == Some(*ip) {
        return 0;
    }
    let adapter_tier = if is_virtual_interface(name) {
        2
    } else if is_physical_interface(name) {
        0
    } else {
        1
    };
    match ip {
        IpAddr::V4(v4) => 1 + adapter_tier * 5 + ipv4_subnet_tier(v4),
        IpAddr::V6(_) => 20 + adapter_tier,
    }
}

fn is_loopback_host(host: &str) -> bool {
    let trimmed = host.trim().to_ascii_lowercase();
    let stripped = trimmed.trim_start_matches('[').trim_end_matches(']');
    matches!(stripped, "127.0.0.1" | "localhost" | "::1")
}

pub(crate) fn rank_lan_addresses(
    ifaces: Vec<(String, IpAddr)>,
    default_ip: Option<IpAddr>,
) -> Vec<LanAddress> {
    let mut entries: Vec<(u8, String, LanAddress)> = ifaces
        .into_iter()
        .filter(|(_, ip)| is_usable_lan_ip(ip))
        .map(|(name, ip)| {
            let priority = address_priority(&name, &ip, default_ip);
            let address = ip.to_string();
            let lan_addr = LanAddress {
                address: address.clone(),
                family: if ip.is_ipv4() {
                    "IPv4".to_string()
                } else {
                    "IPv6".to_string()
                },
                name,
            };
            (priority, address, lan_addr)
        })
        .collect();
    entries.sort_by(|a, b| {
        a.0.cmp(&b.0)
            .then_with(|| a.1.cmp(&b.1))
            .then_with(|| a.2.name.cmp(&b.2.name))
    });
    entries.into_iter().map(|(_, _, addr)| addr).collect()
}

pub fn discover_lan_addresses() -> Vec<LanAddress> {
    let Ok(ifaces) = local_ip_address::list_afinet_netifas() else {
        return Vec::new();
    };
    let default_ip = local_ip_address::local_ip().ok();
    rank_lan_addresses(ifaces, default_ip)
}

pub fn normalize_lan_target(raw: &str) -> Result<Option<String>, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.chars().any(|c| c.is_whitespace() || c.is_control()) {
        return Err("LAN host or URL must not contain whitespace or control characters".to_string());
    }

    if trimmed.contains("://") {
        let parsed = reqwest::Url::parse(trimmed).map_err(|e| format!("Invalid LAN URL: {e}"))?;
        if !matches!(parsed.scheme(), "http" | "https") {
            return Err("LAN URL must use http:// or https://".to_string());
        }
        if parsed.host_str().is_none_or(|h| h.is_empty()) {
            return Err("LAN URL must include a host".to_string());
        }
        let origin = parsed.origin().ascii_serialization();
        if origin == "null" {
            return Err("Invalid LAN URL origin".to_string());
        }
        return Ok(Some(origin));
    }

    if trimmed
        .chars()
        .any(|c| matches!(c, '/' | '?' | '#' | '@' | '\\'))
    {
        return Err(
            "Invalid LAN host (include http:// or https:// for full URLs)".to_string(),
        );
    }

    if trimmed.starts_with('[') || trimmed.matches(':').count() == 1 {
        reqwest::Url::parse(&format!("http://{trimmed}"))
            .map_err(|e| format!("Invalid LAN host: {e}"))?;
    } else if trimmed.contains(':') {
        if trimmed.parse::<Ipv6Addr>().is_err() {
            return Err("Invalid IPv6 LAN host".to_string());
        }
    } else {
        reqwest::Url::parse(&format!("http://{trimmed}"))
            .map_err(|e| format!("Invalid LAN host: {e}"))?;
    }

    Ok(Some(trimmed.to_string()))
}

pub fn format_advertised_url(host_or_url: &str, port: u16) -> String {
    let trimmed = host_or_url.trim().trim_end_matches('/');
    let lower = trimmed.to_ascii_lowercase();
    if lower.starts_with("http://") || lower.starts_with("https://") {
        return trimmed.to_string();
    }
    if trimmed.starts_with('[') {
        if trimmed.contains("]:") {
            return format!("http://{trimmed}");
        }
        return format!("http://{trimmed}:{port}");
    }
    if let Some((host, p)) = trimmed.rsplit_once(':') {
        if !host.is_empty() && !host.contains(':') && p.parse::<u16>().is_ok() {
            return format!("http://{trimmed}");
        }
    }
    if trimmed.contains(':') {
        return format!("http://[{trimmed}]:{port}");
    }
    format!("http://{trimmed}:{port}")
}

pub fn extract_origin_and_host(url_str: &str) -> Option<(String, String)> {
    let parsed = reqwest::Url::parse(url_str).ok()?;
    let origin = parsed.origin().ascii_serialization();
    if origin == "null" {
        return None;
    }
    let host = parsed
        .host_str()?
        .trim_start_matches('[')
        .trim_end_matches(']')
        .to_ascii_lowercase();
    Some((origin, host))
}

pub fn build_lan_info(
    enabled: bool,
    saved_host: Option<String>,
    port: u16,
    api_running: bool,
    ui_available: bool,
) -> LanAccessInfo {
    let addresses = discover_lan_addresses();
    let cleaned_host = saved_host
        .map(|h| h.trim().to_string())
        .filter(|h| !h.is_empty());

    if !enabled {
        let url = format!("http://127.0.0.1:{port}");
        return LanAccessInfo {
            enabled: false,
            host: cleaned_host,
            ui_port: port,
            api_port: port,
            ui_url: url.clone(),
            api_url: url,
            bind_host: "127.0.0.1".to_string(),
            addresses,
            ui_running: false,
            api_running,
        };
    }

    let effective_host = cleaned_host
        .filter(|h| !is_loopback_host(h))
        .or_else(|| {
            addresses
                .iter()
                .find(|a| a.family == "IPv4")
                .map(|a| a.address.clone())
        })
        .unwrap_or_else(|| "127.0.0.1".to_string());

    // Single-port architecture: API serves app/dist directly on the same port when LAN is enabled.
    let url = format_advertised_url(&effective_host, port);
    LanAccessInfo {
        enabled: true,
        host: Some(effective_host),
        ui_port: port,
        api_port: port,
        ui_url: url.clone(),
        api_url: url,
        bind_host: "0.0.0.0".to_string(),
        addresses,
        ui_running: api_running && ui_available,
        api_running,
    }
}

pub async fn check_health(host_or_url: &str, port: u16) -> LanHealth {
    let base = format_advertised_url(host_or_url, port);
    let client = match reqwest::Client::builder()
        .timeout(Duration::from_secs(2))
        .build()
    {
        Ok(c) => c,
        Err(_) => {
            return LanHealth {
                api: false,
                ui: false,
            }
        }
    };

    let api_ok = client
        .get(format!("{base}/health"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);

    let ui_ok = client
        .get(format!("{base}/"))
        .send()
        .await
        .map(|r| r.status().is_success())
        .unwrap_or(false);

    LanHealth {
        api: api_ok,
        ui: ui_ok,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn builds_single_port_lan_info() {
        let local = build_lan_info(false, Some("https://manverse.example.com".into()), 3001, true, true);
        assert_eq!(local.bind_host, "127.0.0.1");
        assert_eq!(local.host.as_deref(), Some("https://manverse.example.com"));
        assert_eq!(local.api_url, "http://127.0.0.1:3001");
        assert_eq!(local.ui_url, local.api_url);
        assert!(!local.ui_running);
        assert!(local.api_running);

        let lan = build_lan_info(true, Some("192.168.1.42".into()), 3001, true, true);
        assert_eq!(lan.bind_host, "0.0.0.0");
        assert_eq!(lan.api_url, "http://192.168.1.42:3001");
        assert_eq!(lan.ui_url, lan.api_url);
        assert!(lan.ui_running);
        assert!(lan.api_running);

        let no_ui = build_lan_info(true, Some("192.168.1.42".into()), 3001, true, false);
        assert!(!no_ui.ui_running);
        assert!(no_ui.api_running);
    }

    #[test]
    fn formats_advertised_urls_for_hosts_ports_ipv6_and_full_urls() {
        assert_eq!(format_advertised_url("192.168.1.25", 3001), "http://192.168.1.25:3001");
        assert_eq!(format_advertised_url("my-pc.local", 3001), "http://my-pc.local:3001");
        assert_eq!(format_advertised_url("192.168.1.25:8080", 3001), "http://192.168.1.25:8080");
        assert_eq!(format_advertised_url("my-pc.local:8443", 3001), "http://my-pc.local:8443");
        assert_eq!(
            format_advertised_url("https://manverse.example.com/", 3001),
            "https://manverse.example.com"
        );
        assert_eq!(
            format_advertised_url("http://custom.domain:8080/", 3001),
            "http://custom.domain:8080"
        );
        assert_eq!(format_advertised_url("2001:db8::1", 3001), "http://[2001:db8::1]:3001");
    }

    #[test]
    fn normalizes_and_validates_lan_targets() {
        assert_eq!(normalize_lan_target("").unwrap(), None);
        assert_eq!(normalize_lan_target("   ").unwrap(), None);
        assert_eq!(
            normalize_lan_target("192.168.1.25").unwrap().as_deref(),
            Some("192.168.1.25")
        );
        assert_eq!(
            normalize_lan_target("my-pc.local").unwrap().as_deref(),
            Some("my-pc.local")
        );
        assert_eq!(
            normalize_lan_target("192.168.1.25:8080").unwrap().as_deref(),
            Some("192.168.1.25:8080")
        );
        assert_eq!(
            normalize_lan_target("https://manverse.example.com/").unwrap().as_deref(),
            Some("https://manverse.example.com")
        );
        assert_eq!(
            normalize_lan_target("http://custom.domain:8080/some/path").unwrap().as_deref(),
            Some("http://custom.domain:8080")
        );
        assert_eq!(
            normalize_lan_target("2001:db8::1").unwrap().as_deref(),
            Some("2001:db8::1")
        );
        assert!(normalize_lan_target("ftp://foo").is_err());
        assert!(normalize_lan_target("not a url").is_err());
        assert!(normalize_lan_target("javascript:alert(1)").is_err());
    }

    #[test]
    fn extracts_origin_and_host_and_ignores_loopback_when_enabled() {
        assert_eq!(
            extract_origin_and_host("https://ManVerse.Example.com/"),
            Some((
                "https://manverse.example.com".to_string(),
                "manverse.example.com".to_string()
            ))
        );
        assert_eq!(
            extract_origin_and_host("http://[2001:db8::1]:3001"),
            Some(("http://[2001:db8::1]:3001".to_string(), "2001:db8::1".to_string()))
        );

        let info = build_lan_info(true, Some("127.0.0.1".into()), 3001, true, true);
        let expected_host = info
            .addresses
            .iter()
            .find(|a| a.family == "IPv4")
            .map(|a| a.address.as_str())
            .unwrap_or("127.0.0.1");
        assert_eq!(info.host.as_deref(), Some(expected_host));
    }

    #[test]
    fn filters_link_local_ipv6_and_orders_ipv4_first() {
        let addrs = discover_lan_addresses();
        for addr in &addrs {
            assert!(!addr.address.to_ascii_lowercase().starts_with("fe80:"));
            assert!(!addr.address.starts_with("169.254."));
        }
        let mut seen_ipv6 = false;
        for addr in &addrs {
            if addr.family == "IPv6" {
                seen_ipv6 = true;
            } else {
                assert!(!seen_ipv6, "IPv4 addresses must precede IPv6 addresses");
            }
        }
    }

    #[test]
    fn filters_apipa_and_prioritizes_default_route_and_physical_adapters() {
        let ifaces = vec![
            ("vEthernet (WSL)".to_string(), "172.25.16.1".parse().unwrap()),
            (
                "Ethernet 2".to_string(),
                "169.254.12.34".parse().unwrap(),
            ),
            (
                "VirtualBox Host-Only Network".to_string(),
                "192.168.56.1".parse().unwrap(),
            ),
            ("Tailscale".to_string(), "100.80.10.5".parse().unwrap()),
            ("Wi-Fi".to_string(), "10.0.0.15".parse().unwrap()),
            ("Ethernet".to_string(), "192.168.1.42".parse().unwrap()),
            ("en0".to_string(), "2001:db8::10".parse().unwrap()),
            ("fe80-link".to_string(), "fe80::1".parse().unwrap()),
        ];

        // With default outbound IP = 10.0.0.15 (Wi-Fi), it ranks first (priority 0).
        let with_default = rank_lan_addresses(ifaces.clone(), Some("10.0.0.15".parse().unwrap()));
        let addresses_with_default: Vec<&str> =
            with_default.iter().map(|a| a.address.as_str()).collect();
        assert!(!addresses_with_default.contains(&"169.254.12.34"));
        assert!(!addresses_with_default.contains(&"fe80::1"));
        assert_eq!(addresses_with_default[0], "10.0.0.15");
        assert_eq!(addresses_with_default[1], "192.168.1.42");
        assert_eq!(addresses_with_default[2], "192.168.56.1");
        assert_eq!(addresses_with_default[3], "172.25.16.1");
        assert_eq!(addresses_with_default[4], "100.80.10.5");
        assert_eq!(addresses_with_default[5], "2001:db8::10");

        // Without default route, 192.168.x.x on physical adapter ranks above 172.16-31.x.x and virtual adapters.
        let no_default = rank_lan_addresses(
            vec![
                ("vEthernet (Default Switch)".to_string(), "172.20.0.1".parse().unwrap()),
                ("VirtualBox Host-Only".to_string(), "192.168.56.1".parse().unwrap()),
                ("Ethernet".to_string(), "172.16.5.20".parse().unwrap()),
                ("Wi-Fi".to_string(), "192.168.1.50".parse().unwrap()),
            ],
            None,
        );
        let addresses_no_default: Vec<&str> =
            no_default.iter().map(|a| a.address.as_str()).collect();
        assert_eq!(
            addresses_no_default,
            vec!["192.168.1.50", "172.16.5.20", "192.168.56.1", "172.20.0.1"]
        );
    }

    #[test]
    fn demotes_all_virtual_interface_patterns_below_physical() {
        for pattern in [
            "vEthernet (Hyper-V)",
            "WSL",
            "Hyper-V Virtual Ethernet Adapter",
            "docker0",
            "VirtualBox Host-Only",
            "vboxnet0",
            "VMware Network Adapter VMnet8",
            "Loopback Pseudo-Interface 1",
            "Tailscale",
            "ZeroTier One",
            "wg0",
            "NordLynx",
            "Hamachi",
            "Radmin VPN",
            "Bluetooth Network Connection",
        ] {
            assert!(
                is_virtual_interface(pattern),
                "expected {pattern:?} to be classified as virtual"
            );
            let ranked = rank_lan_addresses(
                vec![
                    (pattern.to_string(), "192.168.99.1".parse().unwrap()),
                    ("wl0".to_string(), "172.16.0.10".parse().unwrap()),
                ],
                None,
            );
            assert_eq!(
                ranked[0].name, "wl0",
                "physical adapter should beat virtual {pattern:?}"
            );
        }
    }
}
