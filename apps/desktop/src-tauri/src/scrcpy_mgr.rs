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
    pub last_logs: Vec<String>,
    pub last_error: Option<String>,
}

#[derive(Debug, Default, Clone)]
struct LiveScrcpyMetrics {
    fps: Option<u32>,
    frames_skipped: Option<u32>,
    resolution: Option<String>,
    decoder_info: Option<String>,
    input_mode: Option<String>,
}

pub struct ScrcpyManager {
    child: Arc<Mutex<Option<Child>>>,
    logs: Arc<Mutex<Vec<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
    mode: Arc<Mutex<Option<String>>>,
    metrics: Arc<Mutex<LiveScrcpyMetrics>>,
}

impl ScrcpyManager {
    pub fn new() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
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

    fn resolve_long_edge_cap(adb_bin: Option<&str>, target_arg: Option<&str>, short_edge_cap: u32) -> u32 {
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
                            if let (Ok(w), Ok(h)) = (parts[0].parse::<u32>(), parts[1].parse::<u32>()) {
                                let short = w.min(h).max(1);
                                let long = w.max(h).max(1);
                                if clamped_short >= short {
                                    return 0; // native resolution (no downscale needed)
                                }
                                let scaled_long = ((clamped_short as f64) * (long as f64) / (short as f64)).round() as u32;
                                return ((scaled_long / 16) * 16).max(640);
                            }
                        }
                    }
                }
            }
        }
        // Fallback assuming common ~20:9 phone display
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
                    if let Ok(out) = cmd.args(["shell", "getprop", "persist.security.adbinput"]).output() {
                        let val = String::from_utf8_lossy(&out.stdout).trim().to_string();
                        if val == "1" {
                            return ("sdk", "sdk (MIUI adbinput=1 · direct touch)".to_string());
                        }
                        return ("uhid", "uhid (auto · MIUI adbinput=0 · Left Cmd releases cursor)".to_string());
                    }
                }
                ("uhid", "uhid (auto)".to_string())
            }
        }
    }

    fn parse_metrics_line(line: &str, m: &mut LiveScrcpyMetrics) {
        // Example: "INFO: 41 fps (+2 frames skipped)" or "INFO: 30 fps"
        if let Some(idx) = line.find(" fps") {
            let prefix = line[..idx].trim();
            if let Some(num_str) = prefix.split_whitespace().last() {
                if let Ok(v) = num_str.parse::<u32>() {
                    m.fps = Some(v);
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
        // Example: "INFO: Texture (VideoToolbox): 720x1600"
        if let Some(idx) = line.find("Texture (") {
            if let Some(colon) = line[idx..].find(':') {
                let res = line[idx + colon + 1..].trim();
                if res.contains('x') {
                    m.resolution = Some(res.to_string());
                }
            }
        }
        if line.contains("Video decoding:") || line.contains("Renderer:") {
            if line.contains("videotoolbox") {
                m.decoder_info = Some("VideoToolbox Hardware + Metal".to_string());
            } else if line.contains("Decoder") || line.contains("decoding:") {
                m.decoder_info = Some(line.trim().to_string());
            }
        }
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
                let rss_kb = parts[1].parse::<f32>().ok().map(|kb| (kb / 1024.0 * 10.0).round() / 10.0);
                return (cpu, rss_kb);
            }
        }
        (None, None)
    }

    pub async fn status(&self) -> ScrcpyStatus {
        let mut child_guard = self.child.lock().await;
        let mut pid = None;
        let mut running = false;
        if let Some(ch) = child_guard.as_mut() {
            match ch.try_wait() {
                Ok(None) => {
                    running = true;
                    pid = ch.id();
                }
                Ok(Some(code)) => {
                    *self.last_error.lock().await = if code.success() {
                        None
                    } else {
                        Some(format!("scrcpy exited with status {code}"))
                    };
                    *child_guard = None;
                }
                Err(e) => {
                    *self.last_error.lock().await = Some(format!("scrcpy wait error: {e}"));
                    *child_guard = None;
                }
            }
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
        let scrcpy_path = Self::resolve_binary("scrcpy");
        let adb_path = Self::resolve_binary("adb");
        let m = self.metrics.lock().await.clone();
        ScrcpyStatus {
            running,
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
            last_logs: self.logs.lock().await.clone(),
            last_error: self.last_error.lock().await.clone(),
        }
    }

    pub async fn start(&self, opts: ScrcpyStartOptions) -> Result<ScrcpyStatus, String> {
        self.stop().await;

        let scrcpy_bin = Self::resolve_binary("scrcpy")
            .ok_or_else(|| "scrcpy binary not found. Install via `brew install scrcpy`.".to_string())?;
        let adb_bin = Self::resolve_binary("adb");

        let mut cmd = Command::new(&scrcpy_bin);
        if let Some(adb) = &adb_bin {
            cmd.env("ADB", adb);
        }

        let target_serial = if let Some(host) = &opts.tcpip_host {
            let safe_host = host.trim();
            if safe_host.is_empty() || safe_host.contains(' ') {
                return Err("Invalid wireless scrcpy host".to_string());
            }
            cmd.arg(format!("--tcpip={safe_host}"));
            None
        } else if let Some(serial) = &opts.serial {
            let safe_serial = serial.trim();
            if !safe_serial.is_empty() {
                cmd.args(["--serial", safe_serial]);
                Some(safe_serial)
            } else {
                None
            }
        } else {
            None
        };

        let mode_label = if opts.tcpip_host.is_some() {
            "scrcpy_wifi".to_string()
        } else {
            "scrcpy_usb".to_string()
        };

        let long_edge_cap = Self::resolve_long_edge_cap(adb_bin.as_deref(), target_serial, opts.max_size);
        let clamped_fps = opts.max_fps.clamp(15, 120);
        let clamped_bitrate = opts.bit_rate_bps.clamp(1_000_000, 32_000_000);
        let (input_flag, input_label) =
            Self::resolve_input_mode(adb_bin.as_deref(), target_serial, opts.input_mode.as_deref());

        cmd.args([
            "--window-title=BridgeOS Mirror",
            "--print-fps",
            &format!("--max-fps={clamped_fps}"),
            &format!("--video-bit-rate={clamped_bitrate}"),
            &format!("--mouse={input_flag}"),
            &format!("--keyboard={input_flag}"),
        ]);

        if long_edge_cap > 0 {
            cmd.arg(format!("--max-size={long_edge_cap}"));
        }
        if !opts.forward_audio {
            cmd.arg("--no-audio");
        }
        if opts.fullscreen {
            cmd.arg("--fullscreen");
        } else {
            if let Some(wx) = opts.window_x {
                cmd.arg(format!("--window-x={wx}"));
            }
            if let Some(wy) = opts.window_y {
                cmd.arg(format!("--window-y={wy}"));
            }
            if let Some(wh) = opts.window_height {
                cmd.arg(format!("--window-height={}", wh.clamp(320, 2000)));
            }
        }
        if opts.always_on_top {
            cmd.arg("--always-on-top");
        }
        if opts.stay_awake {
            cmd.arg("--stay-awake");
        }
        if opts.turn_screen_off {
            cmd.arg("--turn-screen-off");
        }

        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch scrcpy: {e}"))?;

        *self.logs.lock().await = Vec::new();
        *self.last_error.lock().await = None;
        *self.mode.lock().await = Some(mode_label);
        *self.metrics.lock().await = LiveScrcpyMetrics {
            input_mode: Some(input_label),
            ..Default::default()
        };

        if let Some(stdout) = child.stdout.take() {
            let logs = Arc::clone(&self.logs);
            let metrics = Arc::clone(&self.metrics);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    Self::parse_metrics_line(&line, &mut *metrics.lock().await);
                    let mut guard = logs.lock().await;
                    guard.push(line);
                    if guard.len() > 80 {
                        guard.remove(0);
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
                    Self::parse_metrics_line(&line, &mut *metrics.lock().await);
                    if line.to_lowercase().contains("error") || line.to_lowercase().contains("fail") {
                        *last_err.lock().await = Some(line.clone());
                    }
                    let mut guard = logs.lock().await;
                    guard.push(line);
                    if guard.len() > 80 {
                        guard.remove(0);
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
            let _ = ch.kill().await;
            let _ = ch.wait().await;
        }
        *self.mode.lock().await = None;
        *self.metrics.lock().await = LiveScrcpyMetrics::default();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_scrcpy_fps_skip_and_videotoolbox_resolution_logs() {
        let mut m = LiveScrcpyMetrics::default();
        ScrcpyManager::parse_metrics_line("INFO: Renderer: metal", &mut m);
        ScrcpyManager::parse_metrics_line("INFO: Video decoding: videotoolbox", &mut m);
        ScrcpyManager::parse_metrics_line("INFO: Texture (VideoToolbox): 720x1600", &mut m);
        ScrcpyManager::parse_metrics_line("INFO: 41 fps (+2 frames skipped)", &mut m);

        assert_eq!(m.decoder_info.as_deref(), Some("VideoToolbox Hardware + Metal"));
        assert_eq!(m.resolution.as_deref(), Some("720x1600"));
        assert_eq!(m.fps, Some(41));
        assert_eq!(m.frames_skipped, Some(2));

        ScrcpyManager::parse_metrics_line("INFO: 30 fps", &mut m);
        assert_eq!(m.fps, Some(30));
        assert_eq!(m.frames_skipped, Some(0));
    }
}
