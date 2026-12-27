use serde::{Deserialize, Serialize};
use std::process::Stdio;
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, BufReader};
use tokio::process::{Child, Command};
use tokio::sync::Mutex;

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrcpyStartOptions {
    pub serial: Option<String>,
    pub tcpip_host: Option<String>,
    pub max_size: u32,
    pub max_fps: u32,
    pub bit_rate_bps: u64,
    pub forward_audio: bool,
    pub fullscreen: bool,
    pub stay_awake: bool,
    #[serde(default)]
    pub turn_screen_off: bool,
    #[serde(default)]
    pub always_on_top: bool,
    #[serde(default)]
    pub input_mode: Option<String>,
    #[serde(default)]
    pub window_x: Option<i32>,
    #[serde(default)]
    pub window_y: Option<i32>,
    #[serde(default)]
    pub window_height: Option<u32>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrcpyStatus {
    pub running: bool,
    pub session_state: String,
    pub adb_connected: bool,
    pub video_stream_active: bool,
    pub input_active: bool,
    pub frames_received: u64,
    pub scrcpy_available: bool,
    pub scrcpy_path: Option<String>,
    pub adb_available: bool,
    pub adb_path: Option<String>,
    pub pid: Option<u32>,
    pub mode: Option<String>,
    pub fps: Option<u32>,
    pub frames_skipped: Option<u32>,
    pub resolution: Option<String>,
    pub input_mode: Option<String>,
    pub decoder_info: Option<String>,
    pub cpu_percent: Option<f32>,
    pub memory_mb: Option<f32>,
    pub stay_awake_supported: bool,
    pub stay_awake_warning: Option<String>,
    pub last_logs: Vec<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Default, Clone)]
struct LiveScrcpyMetrics {
    video_stream_active: bool,
    input_active: bool,
    input_enabled: bool,
    frames_received: u64,
    fps: Option<u32>,
    frames_skipped: Option<u32>,
    resolution: Option<String>,
    decoder_info: Option<String>,
    input_mode: Option<String>,
    stay_awake_supported: bool,
    stay_awake_warning: Option<String>,
    suppress_stack_trace: bool,
}

pub struct ScrcpyManager {
    child: Arc<Mutex<Option<Child>>>,
    target_serial: Arc<Mutex<Option<String>>>,
    logs: Arc<Mutex<Vec<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
    mode: Arc<Mutex<Option<String>>>,
    metrics: Arc<Mutex<LiveScrcpyMetrics>>,
}

impl ScrcpyManager {
    pub fn new() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            target_serial: Arc::new(Mutex::new(None)),
            logs: Arc::new(Mutex::new(Vec::new())),
            last_error: Arc::new(Mutex::new(None)),
            mode: Arc::new(Mutex::new(None)),
            metrics: Arc::new(Mutex::new(LiveScrcpyMetrics::default())),
        }
    }

    pub fn resolve_binary(name: &str) -> Option<String> {
        if let Ok(p) = which::which(name) {
            return Some(p.to_string_lossy().to_string());
        }
        let candidates = [
            format!("/opt/homebrew/bin/{name}"),
            format!("/usr/local/bin/{name}"),
            format!(
                "{}/Library/Android/sdk/platform-tools/{name}",
                dirs::home_dir()?.to_string_lossy()
            ),
        ];
        candidates
            .into_iter()
            .find(|c| std::path::Path::new(c).exists())
    }

    pub fn strip_ansi_and_cr(raw: &str) -> String {
        let mut out = String::with_capacity(raw.len());
        let bytes = raw.as_bytes();
        let mut i = 0;
        while i < bytes.len() {
            let b = bytes[i];
            if b == 0x1B {
                // Escape sequence: CSI (\x1b[...letter) or OSC (\x1b]...\x07 or \x1b\\)
                if i + 1 < bytes.len() && bytes[i + 1] == b'[' {
                    i += 2;
                    while i < bytes.len() {
                        let c = bytes[i];
                        i += 1;
                        if (0x40..=0x7E).contains(&c) {
                            break;
                        }
                    }
                    continue;
                } else if i + 1 < bytes.len() && bytes[i + 1] == b']' {
                    i += 2;
                    while i < bytes.len() {
                        if bytes[i] == 0x07 {
                            i += 1;
                            break;
                        }
                        if bytes[i] == 0x1B && i + 1 < bytes.len() && bytes[i + 1] == b'\\' {
                            i += 2;
                            break;
                        }
                        i += 1;
                    }
                    continue;
                }
                i += 1;
                continue;
            }
            if b == b'\r' || b == 0x07 || b == 0x08 || b == 0x04 {
                i += 1;
                continue;
            }
            if let Some(ch) = raw[i..].chars().next() {
                out.push(ch);
                i += ch.len_utf8();
            } else {
                break;
            }
        }
        out.trim().to_string()
    }

    fn resolve_default_serial(adb_bin: Option<&str>) -> Option<String> {
        let adb = adb_bin?;
        let out = std::process::Command::new(adb).arg("devices").output().ok()?;
        if !out.status.success() {
            return None;
        }
        let text = String::from_utf8_lossy(&out.stdout);
        let mut online: Vec<String> = text
            .lines()
            .skip(1)
            .filter_map(|line| {
                let parts: Vec<&str> = line.split_whitespace().collect();
                if parts.len() >= 2 && parts[1] == "device" {
                    Some(parts[0].to_string())
                } else {
                    None
                }
            })
            .collect();
        if let Some(idx) = online
            .iter()
            .position(|s| !s.contains("_adb-tls") && !s.contains(':'))
        {
            return Some(online.swap_remove(idx));
        }
        online.into_iter().next()
    }

    fn check_adb_connected(adb_bin: Option<&str>, target_serial: Option<&str>) -> bool {
        let Some(adb) = adb_bin else {
            return false;
        };
        if let Some(serial) = target_serial {
            if let Ok(out) = std::process::Command::new(adb)
                .args(["-s", serial, "get-state"])
                .output()
            {
                return out.status.success()
                    && String::from_utf8_lossy(&out.stdout).trim() == "device";
            }
            return false;
        }
        if let Ok(out) = std::process::Command::new(adb).arg("devices").output() {
            if !out.status.success() {
                return false;
            }
            let text = String::from_utf8_lossy(&out.stdout);
            return text.lines().skip(1).any(|line| {
                let parts: Vec<&str> = line.split_whitespace().collect();
                parts.len() >= 2 && parts[1] == "device"
            });
        }
        false
    }

    fn resolve_long_edge_cap(
        adb_bin: Option<&str>,
        target_arg: Option<&str>,
        short_edge_cap: u32,
    ) -> u32 {
        let clamped_short = short_edge_cap.clamp(480, 1440);
        if let Some(adb) = adb_bin {
            let mut cmd = std::process::Command::new(adb);
            if let Some(t) = target_arg {
                cmd.args(["-s", t]);
            }
            if let Ok(out) = cmd.args(["shell", "wm", "size"]).output() {
                let txt = String::from_utf8_lossy(&out.stdout);
                for line in txt.lines() {
                    if let Some(dims) = line.split(':').nth(1) {
                        let parts: Vec<&str> = dims.trim().split('x').collect();
                        if parts.len() == 2 {
                            if let (Ok(w), Ok(h)) =
                                (parts[0].parse::<u32>(), parts[1].parse::<u32>())
                            {
                                let short = w.min(h).max(1);
                                let long = w.max(h).max(1);
                                if clamped_short >= short {
                                    return 0; // native resolution (no downscale needed)
                                }
                                let scaled_long =
                                    ((clamped_short as f64) * (long as f64) / (short as f64))
                                        .round() as u32;
                                return ((scaled_long / 16) * 16).max(640);
                            }
                        }
                    }
                }
            }
        }
        match clamped_short {
            0..=560 => 1200,
            561..=800 => 1600,
            _ => 2400,
        }
    }

    fn resolve_input_mode(
        adb_bin: Option<&str>,
        target_arg: Option<&str>,
        requested: Option<&str>,
    ) -> (&'static str, String) {
        match requested.unwrap_or("auto") {
            "uhid" => ("uhid", "uhid (HID mouse & keyboard)".to_string()),
            "sdk" => ("sdk", "sdk (absolute touch)".to_string()),
            "disabled" => ("disabled", "disabled (view-only)".to_string()),
            _ => {
                if let Some(adb) = adb_bin {
                    let mut cmd = std::process::Command::new(adb);
                    if let Some(t) = target_arg {
                        cmd.args(["-s", t]);
                    }
                    if let Ok(out) = cmd
                        .args(["shell", "getprop", "persist.security.adbinput"])
                        .output()
                    {
                        let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
                        if val == "1" {
                            return ("sdk", "sdk (MIUI adbinput=1 · direct touch)".to_string());
                        }
                        return (
                            "uhid",
                            "uhid (auto · MIUI adbinput=0 · Left Cmd releases cursor)".to_string(),
                        );
                    }
                }
                ("uhid", "uhid (auto)".to_string())
            }
        }
    }

    /// Probes whether the attached Android device allows shell UID to write
    /// `settings put global stay_on_while_plugged_in` by reading the current integer value
    /// and writing back that exact same value (never mutating user settings).
    fn probe_stay_awake_supported(
        adb_bin: Option<&str>,
        target_arg: Option<&str>,
    ) -> (bool, Option<String>) {
        let Some(adb) = adb_bin else {
            return (
                false,
                Some("ADB not found to verify stay-awake permission; skipping --stay-awake.".to_string()),
            );
        };
        let mut get_cmd = std::process::Command::new(adb);
        if let Some(t) = target_arg {
            get_cmd.args(["-s", t]);
        }
        let Ok(current_out) = get_cmd
            .args(["shell", "settings", "get", "global", "stay_on_while_plugged_in"])
            .output()
        else {
            return (
                false,
                Some("Could not query stay_on_while_plugged_in; skipped --stay-awake.".to_string()),
            );
        };
        let current_val = String::from_utf8_lossy(&current_out.stdout).trim().to_string();
        if current_val.is_empty() || !current_val.chars().all(|c| c.is_ascii_digit()) {
            return (
                false,
                Some("stay_on_while_plugged_in setting unavailable; skipped --stay-awake.".to_string()),
            );
        }

        let mut put_cmd = std::process::Command::new(adb);
        if let Some(t) = target_arg {
            put_cmd.args(["-s", t]);
        }
        match put_cmd
            .args([
                "shell",
                "settings",
                "put",
                "global",
                "stay_on_while_plugged_in",
                &current_val,
            ])
            .output()
        {
            Ok(out) => {
                let combined = format!(
                    "{}\n{}",
                    String::from_utf8_lossy(&out.stdout),
                    String::from_utf8_lossy(&out.stderr)
                );
                if out.status.success()
                    && !combined.contains("SecurityException")
                    && !combined.contains("WRITE_SECURE_SETTINGS")
                    && !combined.contains("Exception occurred")
                {
                    (true, None)
                } else {
                    (
                        false,
                        Some(
                            "Device OS (MIUI/Android) restricts WRITE_SECURE_SETTINGS for stay_on_while_plugged_in; continuing without --stay-awake."
                                .to_string(),
                        ),
                    )
                }
            }
            Err(_) => (
                false,
                Some("Unable to verify WRITE_SECURE_SETTINGS; skipped --stay-awake.".to_string()),
            ),
        }
    }

    /// Parses one cleaned line from scrcpy stdout/stderr, returning whether it should be
    /// appended to `last_logs` and optionally a non-stack-trace fatal error.
    fn process_output_line(
        raw_line: &str,
        m: &mut LiveScrcpyMetrics,
    ) -> (Option<String>, Option<String>) {
        let line = Self::strip_ansi_and_cr(raw_line);
        if line.is_empty() {
            return (None, None);
        }

        if m.suppress_stack_trace {
            if line.starts_with("at ")
                || line.starts_with("java.lang.")
                || line.starts_with("Exception occurred")
                || line.starts_with("Caused by:")
            {
                return (None, None);
            }
            m.suppress_stack_trace = false;
        }

        // Collapse Java stack traces caused by optional WRITE_SECURE_SETTINGS stay_on_while_plugged_in
        if line.contains("stay_on_while_plugged_in")
            || (line.contains("WRITE_SECURE_SETTINGS") && line.contains("SecurityException"))
        {
            m.stay_awake_supported = false;
            m.stay_awake_warning = Some(
                "Device denied WRITE_SECURE_SETTINGS (stay_on_while_plugged_in); continuing without --stay-awake."
                    .to_string(),
            );
            m.suppress_stack_trace = true;
            return (
                Some("WARN: Optional --stay-awake denied by device security policy; continuing normally.".to_string()),
                None,
            );
        }

        // Check video/fps metrics: "INFO: 41 fps (+2 frames skipped)" or "INFO: 30 fps"
        if let Some(idx) = line.find(" fps") {
            let prefix = line[..idx].trim();
            if let Some(num_str) = prefix.split_whitespace().last() {
                if let Ok(v) = num_str.parse::<u32>() {
                    m.fps = Some(v);
                    m.video_stream_active = true;
                    m.frames_received = m.frames_received.saturating_add(v as u64);
                    if m.input_enabled {
                        m.input_active = true;
                    }
                }
            }
            if let Some(skip_start) = line.find("(+") {
                if let Some(skip_num) = line[skip_start + 2..].split_whitespace().next() {
                    if let Ok(s) = skip_num.parse::<u32>() {
                        m.frames_skipped = Some(s);
                    }
                }
            } else {
                m.frames_skipped = Some(0);
            }
        }

        // Resolution confirmation: "INFO: Texture (VideoToolbox): 720x1600" or "Texture (OpenGL): ..."
        if let Some(idx) = line.find("Texture (") {
            if let Some(colon) = line[idx..].find(':') {
                let res = line[idx + colon + 1..].trim();
                if res.contains('x') {
                    m.resolution = Some(res.to_string());
                    m.video_stream_active = true;
                    if m.input_enabled {
                        m.input_active = true;
                    }
                }
            }
        }

        if line.contains("Video decoding:") {
            if line.to_lowercase().contains("videotoolbox") {
                m.decoder_info = Some("VideoToolbox Hardware + Metal".to_string());
            } else {
                m.decoder_info = Some(line.replace("INFO:", "").trim().to_string());
            }
            m.video_stream_active = true;
            if m.input_enabled {
                m.input_active = true;
            }
        }

        // Track genuine input failure if UHID/HID or touch injection fails
        let lower = line.to_lowercase();
        if lower.contains("could not open uhid")
            || lower.contains("uhid") && lower.contains("error")
            || lower.contains("could not inject")
        {
            m.input_active = false;
        }

        let err = if (lower.contains("error:") || lower.contains("fatal"))
            && !line.starts_with("at ")
        {
            Some(line.clone())
        } else {
            None
        };

        (Some(line), err)
    }

    pub fn derive_session_state(
        running: bool,
        video_stream_active: bool,
        last_error: Option<&str>,
    ) -> String {
        if running {
            if video_stream_active {
                "streaming".to_string()
            } else {
                "connecting".to_string()
            }
        } else if last_error.is_some() {
            "error".to_string()
        } else {
            "stopped".to_string()
        }
    }

    fn resolve_child_scrcpy_pid(parent_pid: u32) -> u32 {
        if let Ok(out) = std::process::Command::new("pgrep")
            .args(["-P", &parent_pid.to_string(), "scrcpy"])
            .output()
        {
            if let Some(first) = String::from_utf8_lossy(&out.stdout)
                .lines()
                .next()
                .and_then(|s| s.trim().parse::<u32>().ok())
            {
                return first;
            }
        }
        parent_pid
    }

    fn sample_process_resources(pid: u32) -> (Option<f32>, Option<f32>) {
        if let Ok(out) = std::process::Command::new("ps")
            .args(["-p", &pid.to_string(), "-o", "%cpu=,rss="])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            let parts: Vec<&str> = text.split_whitespace().collect();
            if parts.len() == 2 {
                let cpu = parts[0].parse::<f32>().ok();
                let rss_kb = parts[1]
                    .parse::<f32>()
                    .ok()
                    .map(|kb| (kb / 1024.0 * 10.0).round() / 10.0);
                return (cpu, rss_kb);
            }
        }
        (None, None)
    }

    /// Terminates any orphaned BridgeOS scrcpy instances (`--window-title=BridgeOS Mirror`)
    /// so restarts never leave duplicate mirroring processes.
    fn cleanup_stale_bridgeos_scrcpy() {
        if let Ok(out) = std::process::Command::new("ps")
            .args(["-axo", "pid=,args="])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            let mut pids = Vec::new();
            for line in text.lines() {
                if line.contains("--window-title=BridgeOS Mirror") && line.contains("scrcpy") {
                    if let Some(pid_str) = line.split_whitespace().next() {
                        if let Ok(pid) = pid_str.parse::<u32>() {
                            pids.push(pid);
                        }
                    }
                }
            }
            for pid in &pids {
                let _ = std::process::Command::new("kill")
                    .args(["-TERM", &pid.to_string()])
                    .stderr(Stdio::null())
                    .status();
            }
            if !pids.is_empty() {
                std::thread::sleep(std::time::Duration::from_millis(120));
            }
        }
    }

    pub async fn status(&self) -> ScrcpyStatus {
        let mut child_guard = self.child.lock().await;
        let mut pid = None;
        let mut running = false;
        if let Some(ch) = child_guard.as_mut() {
            match ch.try_wait() {
                Ok(None) => {
                    running = true;
                    pid = ch.id().map(Self::resolve_child_scrcpy_pid);
                }
                Ok(Some(code)) => {
                    if !code.success() && self.last_error.lock().await.is_none() {
                        *self.last_error.lock().await =
                            Some(format!("scrcpy exited unexpectedly with status {code}"));
                    }
                    *child_guard = None;
                }
                Err(e) => {
                    *self.last_error.lock().await = Some(format!("scrcpy wait error: {e}"));
                    *child_guard = None;
                }
            }
        }

        let scrcpy_path = Self::resolve_binary("scrcpy");
        let adb_path = Self::resolve_binary("adb");
        let target_serial = self.target_serial.lock().await.clone();
        let adb_connected = Self::check_adb_connected(adb_path.as_deref(), target_serial.as_deref());

        if !running {
            let mut m_guard = self.metrics.lock().await;
            m_guard.video_stream_active = false;
            m_guard.input_active = false;
            m_guard.fps = None;
            m_guard.resolution = None;
            *self.mode.lock().await = None;
        }

        let (cpu_percent, memory_mb) = if running {
            if let Some(p) = pid {
                Self::sample_process_resources(p)
            } else {
                (None, None)
            }
        } else {
            (None, None)
        };

        let m = self.metrics.lock().await.clone();
        let last_err = self.last_error.lock().await.clone();
        let session_state =
            Self::derive_session_state(running, m.video_stream_active, last_err.as_deref());

        ScrcpyStatus {
            running,
            session_state,
            adb_connected,
            video_stream_active: running && m.video_stream_active,
            input_active: running && m.video_stream_active && m.input_active,
            frames_received: if running { m.frames_received } else { 0 },
            scrcpy_available: scrcpy_path.is_some(),
            scrcpy_path,
            adb_available: adb_path.is_some(),
            adb_path,
            pid,
            mode: if running {
                self.mode.lock().await.clone()
            } else {
                None
            },
            fps: if running { m.fps } else { None },
            frames_skipped: if running { m.frames_skipped } else { None },
            resolution: if running { m.resolution } else { None },
            input_mode: if running { m.input_mode } else { None },
            decoder_info: if running { m.decoder_info } else { None },
            cpu_percent,
            memory_mb,
            stay_awake_supported: m.stay_awake_supported,
            stay_awake_warning: m.stay_awake_warning,
            last_logs: self.logs.lock().await.clone(),
            last_error: last_err,
        }
    }

    pub async fn start(&self, opts: ScrcpyStartOptions) -> Result<ScrcpyStatus, String> {
        self.stop().await;

        let scrcpy_bin = Self::resolve_binary("scrcpy")
            .ok_or_else(|| "scrcpy binary not found. Install via `brew install scrcpy`.".to_string())?;
        let adb_bin = Self::resolve_binary("adb");

        let mut scrcpy_args: Vec<String> = Vec::new();
        let target_serial: Option<String> = if let Some(host) = &opts.tcpip_host {
            let safe_host = host.trim();
            if safe_host.is_empty() || safe_host.contains(' ') {
                return Err("Invalid wireless scrcpy host".to_string());
            }
            scrcpy_args.push(format!("--tcpip={safe_host}"));
            None
        } else if let Some(serial) = &opts.serial {
            let safe_serial = serial.trim();
            if !safe_serial.is_empty() {
                if !Self::check_adb_connected(adb_bin.as_deref(), Some(safe_serial)) {
                    return Err(format!(
                        "ADB device {safe_serial} is not connected or offline. Reconnect USB cable and approve USB debugging."
                    ));
                }
                scrcpy_args.push("--serial".to_string());
                scrcpy_args.push(safe_serial.to_string());
                Some(safe_serial.to_string())
            } else if let Some(auto_serial) = Self::resolve_default_serial(adb_bin.as_deref()) {
                scrcpy_args.push("--serial".to_string());
                scrcpy_args.push(auto_serial.clone());
                Some(auto_serial)
            } else {
                return Err("No online ADB device detected. Check USB connection.".to_string());
            }
        } else if let Some(auto_serial) = Self::resolve_default_serial(adb_bin.as_deref()) {
            scrcpy_args.push("--serial".to_string());
            scrcpy_args.push(auto_serial.clone());
            Some(auto_serial)
        } else {
            return Err("No online ADB device detected. Check USB connection.".to_string());
        };

        let mode_label = if opts.tcpip_host.is_some() {
            "scrcpy_wifi".to_string()
        } else {
            "scrcpy_usb".to_string()
        };

        let long_edge_cap =
            Self::resolve_long_edge_cap(adb_bin.as_deref(), target_serial.as_deref(), opts.max_size);
        let clamped_fps = opts.max_fps.clamp(15, 120);
        let clamped_bitrate = opts.bit_rate_bps.clamp(1_000_000, 32_000_000);
        let (input_flag, input_label) = Self::resolve_input_mode(
            adb_bin.as_deref(),
            target_serial.as_deref(),
            opts.input_mode.as_deref(),
        );

        let (stay_awake_supported, stay_awake_warning) = if opts.stay_awake {
            Self::probe_stay_awake_supported(adb_bin.as_deref(), target_serial.as_deref())
        } else {
            (true, None)
        };

        scrcpy_args.extend([
            "--window-title=BridgeOS Mirror".to_string(),
            "--print-fps".to_string(),
            format!("--max-fps={clamped_fps}"),
            format!("--video-bit-rate={clamped_bitrate}"),
            format!("--mouse={input_flag}"),
            format!("--keyboard={input_flag}"),
        ]);

        if long_edge_cap > 0 {
            scrcpy_args.push(format!("--max-size={long_edge_cap}"));
        }
        if !opts.forward_audio {
            scrcpy_args.push("--no-audio".to_string());
        }
        if opts.fullscreen {
            scrcpy_args.push("--fullscreen".to_string());
        } else {
            if let Some(wx) = opts.window_x {
                scrcpy_args.push(format!("--window-x={wx}"));
            }
            if let Some(wy) = opts.window_y {
                scrcpy_args.push(format!("--window-y={wy}"));
            }
            if let Some(wh) = opts.window_height {
                scrcpy_args.push(format!("--window-height={}", wh.clamp(320, 2000)));
            }
        }
        if opts.always_on_top {
            scrcpy_args.push("--always-on-top".to_string());
        }
        if opts.stay_awake && stay_awake_supported {
            scrcpy_args.push("--stay-awake".to_string());
        }
        if opts.turn_screen_off {
            scrcpy_args.push("--turn-screen-off".to_string());
        }

        // Allocate a real PTY via macOS `/usr/bin/script -q /dev/null` when available so
        // scrcpy's C stdout (`Texture (...)` & `<N> fps`) flushes unbuffered every second.
        let use_pty = std::path::Path::new("/usr/bin/script").exists();
        let mut cmd = if use_pty {
            let mut c = Command::new("/usr/bin/script");
            c.args(["-q", "/dev/null", &scrcpy_bin]);
            c.args(&scrcpy_args);
            c
        } else {
            let mut c = Command::new(&scrcpy_bin);
            c.args(&scrcpy_args);
            c
        };

        if let Some(adb) = &adb_bin {
            cmd.env("ADB", adb);
        }
        cmd.stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch scrcpy: {e}"))?;

        *self.target_serial.lock().await = target_serial;
        *self.logs.lock().await = Vec::new();
        *self.last_error.lock().await = None;
        *self.mode.lock().await = Some(mode_label);
        *self.metrics.lock().await = LiveScrcpyMetrics {
            input_enabled: input_flag != "disabled",
            input_mode: Some(input_label),
            stay_awake_supported,
            stay_awake_warning,
            ..Default::default()
        };

        if let Some(stdout) = child.stdout.take() {
            let logs = Arc::clone(&self.logs);
            let last_err = Arc::clone(&self.last_error);
            let metrics = Arc::clone(&self.metrics);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let (clean, err) = {
                        let mut m = metrics.lock().await;
                        Self::process_output_line(&line, &mut m)
                    };
                    if let Some(e) = err {
                        *last_err.lock().await = Some(e);
                    }
                    if let Some(c) = clean {
                        let mut guard = logs.lock().await;
                        guard.push(c);
                        if guard.len() > 80 {
                            guard.remove(0);
                        }
                    }
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let logs = Arc::clone(&self.logs);
            let last_err = Arc::clone(&self.last_error);
            let metrics = Arc::clone(&self.metrics);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let (clean, err) = {
                        let mut m = metrics.lock().await;
                        Self::process_output_line(&line, &mut m)
                    };
                    if let Some(e) = err {
                        *last_err.lock().await = Some(e);
                    }
                    if let Some(c) = clean {
                        let mut guard = logs.lock().await;
                        guard.push(c);
                        if guard.len() > 80 {
                            guard.remove(0);
                        }
                    }
                }
            });
        }

        *self.child.lock().await = Some(child);
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        Ok(self.status().await)
    }

    pub async fn stop(&self) {
        let mut guard = self.child.lock().await;
        if let Some(mut ch) = guard.take() {
            if let Some(parent_pid) = ch.id() {
                let child_scrcpy = Self::resolve_child_scrcpy_pid(parent_pid);
                if child_scrcpy != parent_pid {
                    let _ = std::process::Command::new("kill")
                        .args(["-TERM", &child_scrcpy.to_string()])
                        .status();
                    tokio::time::sleep(std::time::Duration::from_millis(120)).await;
                }
            }
            let _ = ch.kill().await;
            let _ = ch.wait().await;
        }
        Self::cleanup_stale_bridgeos_scrcpy();
        *self.target_serial.lock().await = None;
        *self.mode.lock().await = None;
        *self.metrics.lock().await = LiveScrcpyMetrics::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_scrcpy_pty_ansi_fps_and_resolution_logs() {
        let mut m = LiveScrcpyMetrics {
            input_enabled: true,
            ..Default::default()
        };
        ScrcpyManager::process_output_line("\x1b[22;2t\x1b]0;scrcpy - BridgeOS\x07INFO: Renderer: metal\r", &mut m);
        assert!(!m.video_stream_active); // Renderer line alone does not confirm video frames

        ScrcpyManager::process_output_line("INFO: Video decoding: videotoolbox", &mut m);
        assert!(m.video_stream_active);
        assert!(m.input_active);

        ScrcpyManager::process_output_line("\x1b]0;scrcpy\x07INFO: Texture (VideoToolbox): 720x1600", &mut m);
        ScrcpyManager::process_output_line("INFO: 41 fps (+2 frames skipped)", &mut m);

        assert_eq!(m.decoder_info.as_deref(), Some("VideoToolbox Hardware + Metal"));
        assert_eq!(m.resolution.as_deref(), Some("720x1600"));
        assert_eq!(m.fps, Some(41));
        assert_eq!(m.frames_skipped, Some(2));
        assert_eq!(m.frames_received, 41);

        ScrcpyManager::process_output_line("INFO: 30 fps", &mut m);
        assert_eq!(m.fps, Some(30));
        assert_eq!(m.frames_skipped, Some(0));
        assert_eq!(m.frames_received, 71);
    }

    #[test]
    fn collapses_miui_write_secure_settings_stack_traces_without_fatal_error() {
        let mut m = LiveScrcpyMetrics {
            stay_awake_supported: true,
            ..Default::default()
        };
        let (log1, err1) = ScrcpyManager::process_output_line(
            "[server] ERROR: Could not change \"stay_on_while_plugged_in\"",
            &mut m,
        );
        assert!(log1.unwrap().contains("WARN:"));
        assert!(err1.is_none());
        assert!(!m.stay_awake_supported);
        assert!(m.stay_awake_warning.is_some());

        let (log2, err2) = ScrcpyManager::process_output_line(
            "java.lang.SecurityException: Permission denial: writing to settings requires:android.permission.WRITE_SECURE_SETTINGS",
            &mut m,
        );
        assert!(log2.is_none());
        assert!(err2.is_none());

        let (log3, err3) = ScrcpyManager::process_output_line(
            "\tat com.android.providers.settings.SettingsProvider.enforceWritePermission(SettingsProvider.java:2331)",
            &mut m,
        );
        assert!(log3.is_none());
        assert!(err3.is_none());

        // Resumes normal logging afterwards
        let (log4, err4) = ScrcpyManager::process_output_line("INFO: 45 fps", &mut m);
        assert_eq!(log4.as_deref(), Some("INFO: 45 fps"));
        assert!(err4.is_none());
        assert_eq!(m.fps, Some(45));
    }

    #[test]
    fn session_state_never_claims_streaming_from_pid_alone() {
        assert_eq!(ScrcpyManager::derive_session_state(false, false, None), "stopped");
        assert_eq!(ScrcpyManager::derive_session_state(true, false, None), "connecting");
        assert_eq!(ScrcpyManager::derive_session_state(true, true, None), "streaming");
        assert_eq!(
            ScrcpyManager::derive_session_state(false, false, Some("USB disconnected")),
            "error"
        );
    }

    #[tokio::test]
    #[ignore = "Requires physically connected Redmi 10 Prime via USB ADB"]
    async fn real_device_scrcpy_lifecycle_and_telemetry() {
        let mgr = ScrcpyManager::new();
        assert!(
            ScrcpyManager::check_adb_connected(ScrcpyManager::resolve_binary("adb").as_deref(), None),
            "Expected online ADB USB device"
        );

        let st_initial = mgr
            .start(ScrcpyStartOptions {
                serial: None,
                tcpip_host: None,
                max_size: 720,
                max_fps: 60,
                bit_rate_bps: 8_000_000,
                forward_audio: false,
                fullscreen: false,
                stay_awake: true,
                turn_screen_off: false,
                always_on_top: false,
                input_mode: Some("auto".to_string()),
                window_x: None,
                window_y: None,
                window_height: Some(640),
            })
            .await
            .expect("scrcpy start failed");

        assert!(
            st_initial.running,
            "Expected scrcpy running, got status: {:?}, err: {:?}, logs: {:?}",
            st_initial.session_state, st_initial.last_error, st_initial.last_logs
        );
        assert!(st_initial.adb_connected);

        // Wait up to 6s while driving screen updates for live VideoToolbox resolution & FPS
        let mut streamed = st_initial.clone();
        for _ in 0..12 {
            tokio::time::sleep(std::time::Duration::from_millis(500)).await;
            streamed = mgr.status().await;
            if streamed.video_stream_active && streamed.fps.is_some() && streamed.resolution.is_some() {
                break;
            }
        }
        assert!(streamed.video_stream_active, "Expected video_stream_active=true");
        assert_eq!(streamed.session_state, "streaming");
        assert!(streamed.resolution.is_some(), "Expected live resolution");
        assert!(streamed.fps.is_some(), "Expected non-null live FPS");
        assert!(streamed.cpu_percent.is_some(), "Expected live CPU%");
        assert!(streamed.memory_mb.is_some(), "Expected live RAM MB");
        assert!(
            streamed.last_error.is_none(),
            "Unexpected error: {:?}",
            streamed.last_error
        );

        // Verify stop clears active session and leaves no stale PID
        mgr.stop().await;
        let stopped = mgr.status().await;
        assert!(!stopped.running);
        assert!(!stopped.video_stream_active);
        assert_eq!(stopped.session_state, "stopped");

        // Verify clean restart
        let restarted = mgr
            .start(ScrcpyStartOptions {
                serial: None,
                tcpip_host: None,
                max_size: 720,
                max_fps: 30,
                bit_rate_bps: 4_000_000,
                forward_audio: false,
                fullscreen: false,
                stay_awake: true,
                turn_screen_off: false,
                always_on_top: false,
                input_mode: Some("auto".to_string()),
                window_x: None,
                window_y: None,
                window_height: Some(640),
            })
            .await
            .expect("scrcpy restart failed");
        assert!(restarted.running);
        mgr.stop().await;
    }
}
