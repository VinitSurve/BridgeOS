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
    pub last_logs: Vec<String>,
    pub last_error: Option<String>,
}

pub struct ScrcpyManager {
    child: Arc<Mutex<Option<Child>>>,
    logs: Arc<Mutex<Vec<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
    mode: Arc<Mutex<Option<String>>>,
}

impl ScrcpyManager {
    pub fn new() -> Self {
        Self {
            child: Arc::new(Mutex::new(None)),
            logs: Arc::new(Mutex::new(Vec::new())),
            last_error: Arc::new(Mutex::new(None)),
            mode: Arc::new(Mutex::new(None)),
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
        let scrcpy_path = Self::resolve_binary("scrcpy");
        let adb_path = Self::resolve_binary("adb");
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

        let mode_label = if let Some(host) = &opts.tcpip_host {
            let safe_host = host.trim();
            if safe_host.is_empty() || safe_host.contains(' ') {
                return Err("Invalid wireless scrcpy host".to_string());
            }
            cmd.arg(format!("--tcpip={safe_host}"));
            "scrcpy_wifi".to_string()
        } else if let Some(serial) = &opts.serial {
            let safe_serial = serial.trim();
            if !safe_serial.is_empty() {
                cmd.args(["--serial", safe_serial]);
            }
            "scrcpy_usb".to_string()
        } else {
            "scrcpy_usb".to_string()
        };

        let clamped_size = opts.max_size.clamp(480, 2400);
        let clamped_fps = opts.max_fps.clamp(15, 120);
        let clamped_bitrate = opts.bit_rate_bps.clamp(1_000_000, 32_000_000);

        cmd.args([
            "--window-title=BridgeOS Mirror",
            &format!("--max-size={clamped_size}"),
            &format!("--max-fps={clamped_fps}"),
            &format!("--video-bit-rate={clamped_bitrate}"),
        ]);

        if !opts.forward_audio {
            cmd.arg("--no-audio");
        }
        if opts.fullscreen {
            cmd.arg("--fullscreen");
        }
        if opts.stay_awake {
            cmd.arg("--stay-awake");
        }

        cmd.stdout(Stdio::piped()).stderr(Stdio::piped());

        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to launch scrcpy: {e}"))?;

        *self.logs.lock().await = Vec::new();
        *self.last_error.lock().await = None;
        *self.mode.lock().await = Some(mode_label);

        if let Some(stdout) = child.stdout.take() {
            let logs = Arc::clone(&self.logs);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout).lines();
                while let Ok(Some(line)) = reader.next_line().await {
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
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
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
        tokio::time::sleep(std::time::Duration::from_millis(250)).await;
        Ok(self.status().await)
    }

    pub async fn stop(&self) {
        let mut guard = self.child.lock().await;
        if let Some(mut ch) = guard.take() {
            let _ = ch.kill().await;
            let _ = ch.wait().await;
        }
        *self.mode.lock().await = None;
    }
}
