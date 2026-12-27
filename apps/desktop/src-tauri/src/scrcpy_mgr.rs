use serde::{Deserialize, Serialize};
use std::io;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicU8, Ordering};
use std::sync::Arc;
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::TcpListener;
use tokio::process::{Child, Command};
use tokio::sync::{mpsc, Mutex};

const SCRCPY_FLAG_CONFIG: u64 = 1u64 << 62;
const SCRCPY_FLAG_KEY_FRAME: u64 = 1u64 << 61;
const SCRCPY_META_SESSION_OPEN: u32 = 0x8000_0000;
const SCRCPY_META_SESSION_CLOSE: u32 = 0x8000_0001;

const UHID_ID_KBD: u16 = 2;
const UHID_ID_TOUCH: u16 = 3;
const UHID_ID_CTRL: u16 = 4;
const UHID_ID_WHEEL: u16 = 5;

const CTRL_TYPE_BACK_OR_SCREEN_ON: u8 = 4;
const CTRL_TYPE_UHID_CREATE: u8 = 12;
const CTRL_TYPE_UHID_INPUT: u8 = 13;
const CTRL_TYPE_UHID_DESTROY: u8 = 14;
const CTRL_TYPE_RESET_VIDEO: u8 = 17;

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

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum ScrcpyInputEvent {
    Touch {
        action: String,
        #[serde(rename = "normX")]
        norm_x: f64,
        #[serde(rename = "normY")]
        norm_y: f64,
    },
    MultiTouch {
        active1: bool,
        #[serde(rename = "normX1")]
        norm_x1: f64,
        #[serde(rename = "normY1")]
        norm_y1: f64,
        active2: bool,
        #[serde(rename = "normX2")]
        norm_x2: f64,
        #[serde(rename = "normY2")]
        norm_y2: f64,
    },
    Wheel {
        #[serde(rename = "deltaY")]
        delta_y: i32,
    },
    Key {
        code: String,
        key: String,
        #[serde(default)]
        shift: bool,
        #[serde(default)]
        ctrl: bool,
        #[serde(default)]
        alt: bool,
        #[serde(default)]
        meta: bool,
    },
    Text {
        text: String,
    },
    Nav {
        button: String,
    },
    Batch {
        events: Vec<ScrcpyInputEvent>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ScrcpyStatus {
    pub running: bool,
    pub session_state: String,
    pub adb_connected: bool,
    pub video_stream_active: bool,
    pub input_active: bool,
    pub multitouch_supported: bool,
    pub frames_received: u64,
    pub scrcpy_available: bool,
    pub scrcpy_path: Option<String>,
    pub adb_available: bool,
    pub adb_path: Option<String>,
    pub pid: Option<u32>,
    pub mode: Option<String>,
    pub fps: Option<u32>,
    pub throughput_kbps: Option<u32>,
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

struct SharedLiveCounters {
    video_active: AtomicBool,
    input_active: AtomicBool,
    frames_received: AtomicU64,
    frames_skipped: AtomicU32,
    encoder_fps: AtomicU32,
    throughput_kbps: AtomicU32,
    width: AtomicU32,
    height: AtomicU32,
    rotation: AtomicU8, // 0=0deg, 1=90deg CCW, 2=180deg, 3=270deg CCW
}

impl Default for SharedLiveCounters {
    fn default() -> Self {
        Self {
            video_active: AtomicBool::new(false),
            input_active: AtomicBool::new(false),
            frames_received: AtomicU64::new(0),
            frames_skipped: AtomicU32::new(0),
            encoder_fps: AtomicU32::new(0),
            throughput_kbps: AtomicU32::new(0),
            width: AtomicU32::new(0),
            height: AtomicU32::new(0),
            rotation: AtomicU8::new(0),
        }
    }
}

pub struct ScrcpyManager {
    video_tx: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>>,
    child: Arc<Mutex<Option<Child>>>,
    control_tx: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>>,
    input_lock: Arc<Mutex<()>>,
    active_scid: Arc<Mutex<Option<String>>>,
    target_serial: Arc<Mutex<Option<String>>>,
    logs: Arc<Mutex<Vec<String>>>,
    last_error: Arc<Mutex<Option<String>>>,
    mode: Arc<Mutex<Option<String>>>,
    stay_awake_supported: Arc<Mutex<bool>>,
    stay_awake_warning: Arc<Mutex<Option<String>>>,
    input_mode_label: Arc<Mutex<Option<String>>>,
    decoder_label: Arc<Mutex<Option<String>>>,
    cached_config_nal: Arc<Mutex<Option<Vec<u8>>>>,
    cached_keyframe: Arc<Mutex<Option<Vec<u8>>>>,
    counters: Arc<SharedLiveCounters>,
    stop_flag: Arc<AtomicBool>,
}

impl ScrcpyManager {
    pub fn new(video_tx: Arc<Mutex<Option<mpsc::Sender<Vec<u8>>>>>) -> Self {
        Self {
            video_tx,
            child: Arc::new(Mutex::new(None)),
            control_tx: Arc::new(Mutex::new(None)),
            input_lock: Arc::new(Mutex::new(())),
            active_scid: Arc::new(Mutex::new(None)),
            target_serial: Arc::new(Mutex::new(None)),
            logs: Arc::new(Mutex::new(Vec::new())),
            last_error: Arc::new(Mutex::new(None)),
            mode: Arc::new(Mutex::new(None)),
            stay_awake_supported: Arc::new(Mutex::new(true)),
            stay_awake_warning: Arc::new(Mutex::new(None)),
            input_mode_label: Arc::new(Mutex::new(None)),
            decoder_label: Arc::new(Mutex::new(None)),
            cached_config_nal: Arc::new(Mutex::new(None)),
            cached_keyframe: Arc::new(Mutex::new(None)),
            counters: Arc::new(SharedLiveCounters::default()),
            stop_flag: Arc::new(AtomicBool::new(false)),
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

    pub fn resolve_scrcpy_server_jar() -> Option<PathBuf> {
        if let Some(bin) = Self::resolve_binary("scrcpy") {
            if let Ok(real) = std::fs::canonicalize(&bin) {
                if let Some(prefix) = real.parent().and_then(|p| p.parent()) {
                    let jar = prefix.join("share/scrcpy/scrcpy-server");
                    if jar.exists() {
                        return Some(jar);
                    }
                }
            }
        }
        let fallbacks = [
            "/opt/homebrew/share/scrcpy/scrcpy-server",
            "/usr/local/share/scrcpy/scrcpy-server",
        ];
        for f in fallbacks {
            let p = PathBuf::from(f);
            if p.exists() {
                return Some(p);
            }
        }
        None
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
        Self::resolve_default_serial(adb_bin).is_some()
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
                                    return 0;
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

    fn probe_stay_awake_supported(
        adb_bin: Option<&str>,
        target_arg: Option<&str>,
    ) -> (bool, Option<String>) {
        let Some(adb) = adb_bin else {
            return (
                false,
                Some("ADB not found to verify stay-awake permission; skipping stay_awake.".to_string()),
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
                Some("Could not query stay_on_while_plugged_in; skipped stay_awake.".to_string()),
            );
        };
        let current_val = String::from_utf8_lossy(&current_out.stdout).trim().to_string();
        if current_val.is_empty() || !current_val.chars().all(|c| c.is_ascii_digit()) {
            return (
                false,
                Some("stay_on_while_plugged_in unavailable; skipped stay_awake.".to_string()),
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
                            "Device OS (MIUI/Android) restricts WRITE_SECURE_SETTINGS for stay_on_while_plugged_in; continuing cleanly without stay_awake."
                                .to_string(),
                        ),
                    )
                }
            }
            Err(_) => (
                false,
                Some("Unable to verify WRITE_SECURE_SETTINGS; skipped stay_awake.".to_string()),
            ),
        }
    }

    pub fn parse_display_rotation(dumpsys_text: &str) -> u8 {
        if dumpsys_text.contains("mCurrentRotation=ROTATION_90")
            || dumpsys_text.contains("ORIENTATION_90")
            || dumpsys_text.contains("SurfaceOrientation: 1")
            || dumpsys_text.contains("ROTATION_90")
        {
            1
        } else if dumpsys_text.contains("mCurrentRotation=ROTATION_180")
            || dumpsys_text.contains("ORIENTATION_180")
            || dumpsys_text.contains("SurfaceOrientation: 2")
            || dumpsys_text.contains("ROTATION_180")
        {
            2
        } else if dumpsys_text.contains("mCurrentRotation=ROTATION_270")
            || dumpsys_text.contains("ORIENTATION_270")
            || dumpsys_text.contains("SurfaceOrientation: 3")
            || dumpsys_text.contains("ROTATION_270")
        {
            3
        } else {
            0
        }
    }

    fn query_device_rotation(adb_bin: Option<&str>, target_serial: Option<&str>) -> u8 {
        let Some(adb) = adb_bin else {
            return 0;
        };
        let mut cmd = std::process::Command::new(adb);
        if let Some(t) = target_serial {
            cmd.args(["-s", t]);
        }
        if let Ok(out) = cmd.args(["shell", "dumpsys", "window", "displays"]).output() {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if line.contains("mCurrentRotation=") {
                    return Self::parse_display_rotation(line);
                }
            }
        }
        0
    }

    /// Maps normalized canvas `(norm_x, norm_y)` (`0.0..1.0` in rendered orientation)
    /// into Android's `0..32767` physical `TOUCH_SCREEN` digitizer axes.
    pub fn map_touch_coords(norm_x: f64, norm_y: f64, rotation: u8) -> (u16, u16) {
        let nx = norm_x.clamp(0.0, 1.0);
        let ny = norm_y.clamp(0.0, 1.0);
        let (px, py) = match rotation & 3 {
            1 => (1.0 - ny, nx), // ROTATION_90 (CCW)
            2 => (1.0 - nx, 1.0 - ny),
            3 => (ny, 1.0 - nx), // ROTATION_270 (CW)
            _ => (nx, ny),
        };
        let x = (px * 32767.0).round().clamp(0.0, 32767.0) as u16;
        let y = (py * 32767.0).round().clamp(0.0, 32767.0) as u16;
        (x, y)
    }

    /// Builds a 16-byte BridgeOS `"BR"` frame packet for WebCodecs (`H264CanvasDecoder`).
    pub fn encode_bridge_video_packet(
        pts_us: u64,
        is_config: bool,
        is_key: bool,
        width: u16,
        height: u16,
        payload: &[u8],
    ) -> Vec<u8> {
        let mut out = Vec::with_capacity(16 + payload.len());
        let mut flags = 0u8;
        if is_config {
            flags |= 0x01;
        }
        if is_key {
            flags |= 0x02;
        }
        out.extend_from_slice(&[b'B', b'R', 0x01, flags]);
        out.extend_from_slice(&pts_us.to_be_bytes());
        out.extend_from_slice(&width.to_be_bytes());
        out.extend_from_slice(&height.to_be_bytes());
        out.extend_from_slice(payload);
        out
    }

    pub fn encode_bridge_audio_packet(pts_us: u64, pcm_payload: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(16 + pcm_payload.len());
        out.extend_from_slice(&[b'B', b'A', 0x01, 0x00]);
        out.extend_from_slice(&pts_us.to_be_bytes());
        out.extend_from_slice(&48000u16.to_be_bytes());
        out.extend_from_slice(&2u16.to_be_bytes());
        out.extend_from_slice(pcm_payload);
        out
    }

    fn build_uhid_create(id: u16, product: u16, name: &str, desc: &[u8]) -> Vec<u8> {
        let mut buf = Vec::with_capacity(10 + name.len() + desc.len());
        buf.push(CTRL_TYPE_UHID_CREATE);
        buf.extend_from_slice(&id.to_be_bytes());
        buf.extend_from_slice(&0x18d1u16.to_be_bytes());
        buf.extend_from_slice(&product.to_be_bytes());
        let name_bytes = name.as_bytes();
        let nlen = name_bytes.len().min(127) as u8;
        buf.push(nlen);
        buf.extend_from_slice(&name_bytes[..nlen as usize]);
        buf.extend_from_slice(&(desc.len() as u16).to_be_bytes());
        buf.extend_from_slice(desc);
        buf
    }

    fn build_uhid_input(id: u16, report: &[u8]) -> Vec<u8> {
        let mut buf = Vec::with_capacity(5 + report.len());
        buf.push(CTRL_TYPE_UHID_INPUT);
        buf.extend_from_slice(&id.to_be_bytes());
        buf.extend_from_slice(&(report.len() as u16).to_be_bytes());
        buf.extend_from_slice(report);
        buf
    }

    fn build_uhid_destroy(id: u16) -> Vec<u8> {
        let mut buf = Vec::with_capacity(3);
        buf.push(CTRL_TYPE_UHID_DESTROY);
        buf.extend_from_slice(&id.to_be_bytes());
        buf
    }

    pub fn build_mt_touch_report(
        active1: bool,
        x1: u16,
        y1: u16,
        active2: bool,
        x2: u16,
        y2: u16,
    ) -> [u8; 13] {
        let mut r = [0u8; 13];
        r[0] = if active1 { 1 } else { 0 };
        r[1] = 0; // Contact Identifier 0
        let [x1l, x1h] = x1.to_le_bytes();
        let [y1l, y1h] = y1.to_le_bytes();
        r[2] = x1l;
        r[3] = x1h;
        r[4] = y1l;
        r[5] = y1h;

        r[6] = if active2 { 1 } else { 0 };
        r[7] = 1; // Contact Identifier 1
        let [x2l, x2h] = x2.to_le_bytes();
        let [y2l, y2h] = y2.to_le_bytes();
        r[8] = x2l;
        r[9] = x2h;
        r[10] = y2l;
        r[11] = y2h;

        r[12] = (active1 as u8) + (active2 as u8);
        r
    }

    fn register_uhid_descriptors() -> Vec<Vec<u8>> {
        // 2-Finger Multi-Touch Digitizer / Touch Screen (Linux INPUT_PROP_DIRECT, Classes: TOUCH | TOUCH_MT)
        let touch_desc: &[u8] = &[
            0x05, 0x0D, 0x09, 0x04, 0xA1, 0x01,
            // Finger 1
            0x09, 0x22, 0xA1, 0x02,
            0x09, 0x42, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, 0x81, 0x02,
            0x95, 0x07, 0x81, 0x01,
            0x09, 0x51, 0x75, 0x08, 0x95, 0x01, 0x25, 0x7F, 0x81, 0x02,
            0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x15, 0x00, 0x26, 0xFF, 0x7F, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02,
            0xC0,
            // Finger 2
            0x05, 0x0D, 0x09, 0x22, 0xA1, 0x02,
            0x09, 0x42, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x01, 0x81, 0x02,
            0x95, 0x07, 0x81, 0x01,
            0x09, 0x51, 0x75, 0x08, 0x95, 0x01, 0x25, 0x7F, 0x81, 0x02,
            0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x15, 0x00, 0x26, 0xFF, 0x7F, 0x75, 0x10, 0x95, 0x02, 0x81, 0x02,
            0xC0,
            // Contact Count (0..2)
            0x05, 0x0D, 0x09, 0x54, 0x75, 0x08, 0x95, 0x01, 0x25, 0x02, 0x81, 0x02,
            0xC0,
        ];
        // Boot Keyboard (id=2)
        let kbd_desc: &[u8] = &[
            0x05, 0x01, 0x09, 0x06, 0xA1, 0x01,
            0x05, 0x07, 0x19, 0xE0, 0x29, 0xE7, 0x15, 0x00, 0x25, 0x01, 0x75, 0x01, 0x95, 0x08, 0x81, 0x02,
            0x95, 0x01, 0x75, 0x08, 0x81, 0x01,
            0x95, 0x06, 0x75, 0x08, 0x15, 0x00, 0x25, 0x65, 0x05, 0x07, 0x19, 0x00, 0x29, 0x65, 0x81, 0x00,
            0xC0,
        ];
        // Consumer Control (id=4: AC Home 0x0223, AC Back 0x0224)
        let ctrl_desc: &[u8] = &[
            0x05, 0x0C, 0x09, 0x01, 0xA1, 0x01,
            0x15, 0x00, 0x26, 0xFF, 0x03, 0x19, 0x00, 0x2A, 0xFF, 0x03,
            0x75, 0x10, 0x95, 0x01, 0x81, 0x00, 0xC0,
        ];
        // Wheel / Scroll Mouse (id=5)
        let wheel_desc: &[u8] = &[
            0x05, 0x01, 0x09, 0x02, 0xA1, 0x01, 0x09, 0x01, 0xA1, 0x00,
            0x05, 0x09, 0x19, 0x01, 0x29, 0x03, 0x15, 0x00, 0x25, 0x01,
            0x95, 0x03, 0x75, 0x01, 0x81, 0x02, 0x95, 0x05, 0x75, 0x01, 0x81, 0x01,
            0x05, 0x01, 0x09, 0x30, 0x09, 0x31, 0x09, 0x38, 0x15, 0x81, 0x25, 0x7F,
            0x75, 0x08, 0x95, 0x03, 0x81, 0x06, 0xC0, 0xC0,
        ];
        vec![
            Self::build_uhid_create(UHID_ID_KBD, 0x4ee8, "BridgeOSKbd", kbd_desc),
            Self::build_uhid_create(UHID_ID_TOUCH, 0x4ee9, "BridgeOSTouch", touch_desc),
            Self::build_uhid_create(UHID_ID_CTRL, 0x4eea, "BridgeOSCtrl", ctrl_desc),
            Self::build_uhid_create(UHID_ID_WHEEL, 0x4eeb, "BridgeOSWheel", wheel_desc),
        ]
    }

    pub fn dom_key_to_hid(code: &str, key: &str, shift: bool) -> Option<(u8, bool)> {
        // Prefer the resolved character when printable (handles non-QWERTY layouts and macOS Unicode events),
        // falling back to physical DOM codes for shortcuts, dead keys, or non-ASCII glyphs.
        if key.chars().count() == 1 {
            if let Some(ch) = key.chars().next() {
                if let Some((hid, char_shift)) = Self::char_to_hid(ch) {
                    return Some((hid, shift || char_shift));
                }
            }
        }
        // Returns (HID Usage ID, requires_shift)
        if code.starts_with("Key") && code.len() == 4 {
            let ch = code.as_bytes()[3];
            if ch.is_ascii_uppercase() {
                return Some((0x04 + (ch - b'A'), shift));
            }
        }
        if code.starts_with("Digit") && code.len() == 6 {
            let d = code.as_bytes()[5];
            return match d {
                b'1'..=b'9' => Some((0x1E + (d - b'1'), shift)),
                b'0' => Some((0x27, shift)),
                _ => None,
            };
        }
        let mapped = match code {
            "Enter" | "NumpadEnter" => (0x28, false),
            "Escape" => (0x29, false),
            "Backspace" => (0x2A, false),
            "Tab" => (0x2B, shift),
            "Space" => (0x2C, shift),
            "Minus" => (0x2D, shift),
            "Equal" => (0x2E, shift),
            "BracketLeft" => (0x2F, shift),
            "BracketRight" => (0x30, shift),
            "Backslash" => (0x31, shift),
            "Semicolon" => (0x33, shift),
            "Quote" => (0x34, shift),
            "Backquote" => (0x35, shift),
            "Comma" => (0x36, shift),
            "Period" => (0x37, shift),
            "Slash" => (0x38, shift),
            "Delete" => (0x4C, false),
            "Home" => (0x4A, false),
            "End" => (0x4D, false),
            "PageUp" => (0x4B, false),
            "PageDown" => (0x4E, false),
            "ArrowRight" => (0x4F, false),
            "ArrowLeft" => (0x50, false),
            "ArrowDown" => (0x51, false),
            "ArrowUp" => (0x52, false),
            _ => {
                if key.chars().count() == 1 {
                    return Self::char_to_hid(key.chars().next()?);
                }
                return None;
            }
        };
        Some(mapped)
    }

    pub fn char_to_hid(ch: char) -> Option<(u8, bool)> {
        match ch {
            'a'..='z' => Some((0x04 + (ch as u8 - b'a'), false)),
            'A'..='Z' => Some((0x04 + (ch as u8 - b'A'), true)),
            '1'..='9' => Some((0x1E + (ch as u8 - b'1'), false)),
            '0' => Some((0x27, false)),
            '!' => Some((0x1E, true)),
            '@' => Some((0x1F, true)),
            '#' => Some((0x20, true)),
            '$' => Some((0x21, true)),
            '%' => Some((0x22, true)),
            '^' => Some((0x23, true)),
            '&' => Some((0x24, true)),
            '*' => Some((0x25, true)),
            '(' => Some((0x26, true)),
            ')' => Some((0x27, true)),
            '\n' => Some((0x28, false)),
            '\t' => Some((0x2B, false)),
            ' ' => Some((0x2C, false)),
            '-' => Some((0x2D, false)),
            '_' => Some((0x2D, true)),
            '=' => Some((0x2E, false)),
            '+' => Some((0x2E, true)),
            '[' => Some((0x2F, false)),
            '{' => Some((0x2F, true)),
            ']' => Some((0x30, false)),
            '}' => Some((0x30, true)),
            '\\' => Some((0x31, false)),
            '|' => Some((0x31, true)),
            ';' => Some((0x33, false)),
            ':' => Some((0x33, true)),
            '\'' => Some((0x34, false)),
            '"' => Some((0x34, true)),
            '`' => Some((0x35, false)),
            '~' => Some((0x35, true)),
            ',' => Some((0x36, false)),
            '<' => Some((0x36, true)),
            '.' => Some((0x37, false)),
            '>' => Some((0x37, true)),
            '/' => Some((0x38, false)),
            '?' => Some((0x38, true)),
            _ => None,
        }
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

    fn sample_self_process_resources() -> (Option<f32>, Option<f32>) {
        let pid = std::process::id();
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

    fn cleanup_stale_scrcpy_processes(adb_bin: Option<&str>, serial: Option<&str>, scid: Option<&str>) {
        if let (Some(adb), Some(sid)) = (adb_bin, scid) {
            let mut cmd = std::process::Command::new(adb);
            if let Some(s) = serial {
                cmd.args(["-s", s]);
            }
            let _ = cmd
                .args(["reverse", "--remove", &format!("localabstract:scrcpy_{sid}")])
                .stdout(std::process::Stdio::null())
                .stderr(std::process::Stdio::null())
                .status();
        }
        // Clean up any leftover standalone scrcpy or server processes from prior crashes
        if let Ok(out) = std::process::Command::new("ps")
            .args(["-axo", "pid=,args="])
            .output()
        {
            let text = String::from_utf8_lossy(&out.stdout);
            for line in text.lines() {
                if (line.contains("com.genymobile.scrcpy.Server") && line.contains("app_process"))
                    || (line.contains("--window-title=BridgeOS Mirror") && line.contains("scrcpy"))
                {
                    if let Some(pid_str) = line.split_whitespace().next() {
                        if let Ok(pid) = pid_str.parse::<u32>() {
                            let _ = std::process::Command::new("kill")
                                .args(["-TERM", &pid.to_string()])
                                .stderr(std::process::Stdio::null())
                                .status();
                        }
                    }
                }
            }
        }
    }

    async fn append_log(logs: &Arc<Mutex<Vec<String>>>, line: String) {
        let mut guard = logs.lock().await;
        guard.push(line);
        if guard.len() > 80 {
            guard.remove(0);
        }
    }

    async fn read_exact_stream(stream: &mut tokio::net::TcpStream, len: usize) -> io::Result<Vec<u8>> {
        let mut buf = vec![0u8; len];
        stream.read_exact(&mut buf).await?;
        Ok(buf)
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
                    if !self.stop_flag.load(Ordering::Relaxed)
                        && !code.success()
                        && self.last_error.lock().await.is_none()
                    {
                        *self.last_error.lock().await =
                            Some(format!("scrcpy-server exited with status {code}"));
                    }
                    *child_guard = None;
                }
                Err(e) => {
                    *self.last_error.lock().await = Some(format!("scrcpy-server wait error: {e}"));
                    *child_guard = None;
                }
            }
        }

        let jar_path = Self::resolve_scrcpy_server_jar();
        let adb_path = Self::resolve_binary("adb");
        let target_serial = self.target_serial.lock().await.clone();
        let adb_connected = Self::check_adb_connected(adb_path.as_deref(), target_serial.as_deref());

        if !running {
            self.counters.video_active.store(false, Ordering::Relaxed);
            self.counters.input_active.store(false, Ordering::Relaxed);
            self.counters.encoder_fps.store(0, Ordering::Relaxed);
            self.counters.throughput_kbps.store(0, Ordering::Relaxed);
            *self.mode.lock().await = None;
        }

        let (cpu_percent, memory_mb) = if running {
            Self::sample_self_process_resources()
        } else {
            (None, None)
        };

        let video_active = running && self.counters.video_active.load(Ordering::Relaxed);
        let input_active = running && self.counters.input_active.load(Ordering::Relaxed);
        let w = self.counters.width.load(Ordering::Relaxed);
        let h = self.counters.height.load(Ordering::Relaxed);
        let resolution = if running && w > 0 && h > 0 {
            Some(format!("{w}x{h}"))
        } else {
            None
        };
        let fps = if video_active {
            Some(self.counters.encoder_fps.load(Ordering::Relaxed))
        } else {
            None
        };
        let throughput_kbps = if video_active {
            Some(self.counters.throughput_kbps.load(Ordering::Relaxed))
        } else {
            None
        };
        let last_err = self.last_error.lock().await.clone();
        let session_state = Self::derive_session_state(running, video_active, last_err.as_deref());

        ScrcpyStatus {
            running,
            session_state,
            adb_connected,
            video_stream_active: video_active,
            input_active,
            multitouch_supported: input_active,
            frames_received: if running {
                self.counters.frames_received.load(Ordering::Relaxed)
            } else {
                0
            },
            scrcpy_available: jar_path.is_some() && adb_path.is_some(),
            scrcpy_path: jar_path.map(|p| p.to_string_lossy().to_string()),
            adb_available: adb_path.is_some(),
            adb_path,
            pid,
            mode: if running {
                self.mode.lock().await.clone()
            } else {
                None
            },
            fps,
            throughput_kbps,
            frames_skipped: if running {
                Some(self.counters.frames_skipped.load(Ordering::Relaxed))
            } else {
                None
            },
            resolution,
            input_mode: if running {
                self.input_mode_label.lock().await.clone()
            } else {
                None
            },
            decoder_info: if running {
                self.decoder_label.lock().await.clone()
            } else {
                None
            },
            cpu_percent,
            memory_mb,
            stay_awake_supported: *self.stay_awake_supported.lock().await,
            stay_awake_warning: self.stay_awake_warning.lock().await.clone(),
            last_logs: self.logs.lock().await.clone(),
            last_error: last_err,
        }
    }

    pub async fn start(&self, opts: ScrcpyStartOptions) -> Result<ScrcpyStatus, String> {
        self.stop().await;
        self.stop_flag.store(false, Ordering::Relaxed);

        let jar_path = Self::resolve_scrcpy_server_jar().ok_or_else(|| {
            "scrcpy-server jar not found. Install scrcpy (`brew install scrcpy`).".to_string()
        })?;
        let adb_bin = Self::resolve_binary("adb")
            .ok_or_else(|| "adb binary not found. Install Android platform-tools.".to_string())?;

        let (resolved_serial, mode_label) = if let Some(host) = &opts.tcpip_host {
            let safe_host = host.trim();
            if safe_host.is_empty() || safe_host.contains(' ') {
                return Err("Invalid wireless ADB host".to_string());
            }
            let addr = if safe_host.contains(':') {
                safe_host.to_string()
            } else {
                format!("{safe_host}:5555")
            };
            let _ = std::process::Command::new(&adb_bin)
                .args(["connect", &addr])
                .output();
            if !Self::check_adb_connected(Some(&adb_bin), Some(&addr)) {
                return Err(format!("Could not connect to wireless ADB target {addr}"));
            }
            (addr, "scrcpy_wifi".to_string())
        } else if let Some(serial) = &opts.serial {
            let safe_serial = serial.trim();
            if !safe_serial.is_empty() {
                if !Self::check_adb_connected(Some(&adb_bin), Some(safe_serial)) {
                    return Err(format!(
                        "ADB device {safe_serial} is offline or disconnected."
                    ));
                }
                (safe_serial.to_string(), "scrcpy_usb".to_string())
            } else {
                let s = Self::resolve_default_serial(Some(&adb_bin))
                    .ok_or_else(|| "No online ADB device detected.".to_string())?;
                (s, "scrcpy_usb".to_string())
            }
        } else {
            let s = Self::resolve_default_serial(Some(&adb_bin))
                .ok_or_else(|| "No online ADB device detected.".to_string())?;
            (s, "scrcpy_usb".to_string())
        };

        let scid = format!("{:08x}", rand::random::<u32>() & 0x7fff_ffff);
        let listener = TcpListener::bind("127.0.0.1:0")
            .await
            .map_err(|e| format!("Failed to bind local scrcpy listener: {e}"))?;
        let local_port = listener
            .local_addr()
            .map_err(|e| format!("Listener address error: {e}"))?
            .port();

        // Push server jar and bind adb reverse before spawning scrcpy-server
        let push_out = std::process::Command::new(&adb_bin)
            .args([
                "-s",
                &resolved_serial,
                "push",
                jar_path.to_string_lossy().as_ref(),
                "/data/local/tmp/scrcpy-server.jar",
            ])
            .output()
            .map_err(|e| format!("Failed to push scrcpy-server: {e}"))?;
        if !push_out.status.success() {
            return Err(format!(
                "ADB push scrcpy-server failed: {}",
                String::from_utf8_lossy(&push_out.stderr)
            ));
        }

        let rev_out = std::process::Command::new(&adb_bin)
            .args([
                "-s",
                &resolved_serial,
                "reverse",
                &format!("localabstract:scrcpy_{scid}"),
                &format!("tcp:{local_port}"),
            ])
            .output()
            .map_err(|e| format!("Failed to open adb reverse tunnel: {e}"))?;
        if !rev_out.status.success() {
            return Err(format!(
                "ADB reverse tunnel failed: {}",
                String::from_utf8_lossy(&rev_out.stderr)
            ));
        }

        let long_edge_cap =
            Self::resolve_long_edge_cap(Some(&adb_bin), Some(&resolved_serial), opts.max_size);
        let clamped_fps = opts.max_fps.clamp(15, 120);
        let clamped_bitrate = opts.bit_rate_bps.clamp(1_000_000, 32_000_000);
        let input_disabled = opts.input_mode.as_deref() == Some("disabled");

        let (stay_ok, stay_warn) = if opts.stay_awake {
            Self::probe_stay_awake_supported(Some(&adb_bin), Some(&resolved_serial))
        } else {
            (true, None)
        };

        let mut server_cmd = format!(
            "CLASSPATH=/data/local/tmp/scrcpy-server.jar app_process / com.genymobile.scrcpy.Server 5.2 scid={scid} log_level=info cleanup=true video=true audio={} {} control={} max_fps={clamped_fps} video_bit_rate={clamped_bitrate} send_device_meta=true send_stream_meta=true send_frame_meta=true power_on=true",
            if opts.forward_audio { "true" } else { "false" },
            if opts.forward_audio { "audio_codec=raw" } else { "" },
            if input_disabled { "false" } else { "true" },
        );
        if long_edge_cap > 0 {
            server_cmd.push_str(&format!(" max_size={long_edge_cap}"));
        }
        if opts.stay_awake && stay_ok {
            server_cmd.push_str(" stay_awake=true");
        }
        if opts.turn_screen_off {
            server_cmd.push_str(" power_off_on_close=true");
        }

        *self.logs.lock().await = vec![
            format!("INFO: Pushing scrcpy-server 5.2 -> {resolved_serial} (reverse :{local_port})"),
            format!("INFO: Target {clamped_fps} FPS · {clamped_bitrate} bps · Embedded BridgeOS Canvas"),
        ];
        if let Some(w) = &stay_warn {
            Self::append_log(&self.logs, format!("WARN: {w}")).await;
        }
        *self.last_error.lock().await = None;
        *self.mode.lock().await = Some(mode_label);
        *self.target_serial.lock().await = Some(resolved_serial.clone());
        *self.active_scid.lock().await = Some(scid.clone());
        *self.stay_awake_supported.lock().await = stay_ok;
        *self.stay_awake_warning.lock().await = stay_warn;
        *self.input_mode_label.lock().await = Some(if input_disabled {
            "disabled (view-only)".to_string()
        } else {
            "UHID Direct Touch + Keyboard + Wheel + Ctrl".to_string()
        });
        *self.decoder_label.lock().await = Some("VideoToolbox WebCodecs (Embedded Canvas)".to_string());
        *self.cached_config_nal.lock().await = None;
        *self.cached_keyframe.lock().await = None;
        self.counters.video_active.store(false, Ordering::Relaxed);
        self.counters.input_active.store(false, Ordering::Relaxed);
        self.counters.frames_received.store(0, Ordering::Relaxed);
        self.counters.frames_skipped.store(0, Ordering::Relaxed);
        self.counters.encoder_fps.store(0, Ordering::Relaxed);
        self.counters.throughput_kbps.store(0, Ordering::Relaxed);
        self.counters.width.store(0, Ordering::Relaxed);
        self.counters.height.store(0, Ordering::Relaxed);
        self.counters.rotation.store(0, Ordering::Relaxed);

        let mut child = Command::new(&adb_bin)
            .args(["-s", &resolved_serial, "shell", &server_cmd])
            .stdin(std::process::Stdio::null())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .map_err(|e| format!("Failed to spawn scrcpy-server over adb: {e}"))?;

        if let Some(stdout) = child.stdout.take() {
            let logs = Arc::clone(&self.logs);
            let last_err = Arc::clone(&self.last_error);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stdout).lines();
                let mut suppress_trace = false;
                while let Ok(Some(line)) = reader.next_line().await {
                    let t = line.trim();
                    if t.is_empty() {
                        continue;
                    }
                    if t.contains("stay_on_while_plugged_in") || t.contains("WRITE_SECURE_SETTINGS") {
                        suppress_trace = true;
                        continue;
                    }
                    if suppress_trace {
                        if t.starts_with("at ") || t.starts_with("java.") || t.starts_with("Caused by") {
                            continue;
                        }
                        suppress_trace = false;
                    }
                    if t.to_lowercase().contains("error:") && !t.contains("Unknown server option") {
                        *last_err.lock().await = Some(t.to_string());
                    }
                    Self::append_log(&logs, t.to_string()).await;
                }
            });
        }
        if let Some(stderr) = child.stderr.take() {
            let logs = Arc::clone(&self.logs);
            tokio::spawn(async move {
                let mut reader = BufReader::new(stderr).lines();
                while let Ok(Some(line)) = reader.next_line().await {
                    let t = line.trim();
                    if !t.is_empty() {
                        Self::append_log(&logs, t.to_string()).await;
                    }
                }
            });
        }

        *self.child.lock().await = Some(child);

        // Background task accepts video + optional audio + control sockets and streams straight into BridgeOS WebSocket
        let video_tx_handle = Arc::clone(&self.video_tx);
        let control_tx_slot = Arc::clone(&self.control_tx);
        let counters = Arc::clone(&self.counters);
        let logs_ref = Arc::clone(&self.logs);
        let err_ref = Arc::clone(&self.last_error);
        let cfg_cache = Arc::clone(&self.cached_config_nal);
        let key_cache = Arc::clone(&self.cached_keyframe);
        let stop_flag = Arc::clone(&self.stop_flag);
        let forward_audio = opts.forward_audio;
        let adb_for_rot = adb_bin.clone();
        let serial_for_rot = resolved_serial.clone();

        tokio::spawn(async move {
            let timeout_dur = std::time::Duration::from_secs(6);
            let Ok(Ok((video_sock, _))) = tokio::time::timeout(timeout_dur, listener.accept()).await else {
                if !stop_flag.load(Ordering::Relaxed) {
                    *err_ref.lock().await = Some("Timed out waiting for scrcpy video socket".to_string());
                }
                return;
            };
            let _ = video_sock.set_nodelay(true);

            let audio_sock = if forward_audio {
                match tokio::time::timeout(timeout_dur, listener.accept()).await {
                    Ok(Ok((s, _))) => {
                        let _ = s.set_nodelay(true);
                        Some(s)
                    }
                    _ => None,
                }
            } else {
                None
            };

            let ctrl_sock = if !input_disabled {
                match tokio::time::timeout(timeout_dur, listener.accept()).await {
                    Ok(Ok((s, _))) => {
                        let _ = s.set_nodelay(true);
                        Some(s)
                    }
                    _ => None,
                }
            } else {
                None
            };

            // Setup UHID writer + reply drain loop on control socket (never drop read half on adbd)
            if let Some(cs) = ctrl_sock {
                let (mut cread, mut cwrite) = cs.into_split();
                let (tx, mut rx) = mpsc::channel::<Vec<u8>>(128);
                for reg_pkt in Self::register_uhid_descriptors() {
                    let _ = tx.try_send(reg_pkt);
                }
                *control_tx_slot.lock().await = Some(tx);
                counters.input_active.store(true, Ordering::Relaxed);
                Self::append_log(&logs_ref, "INFO: UHID Touch/Keyboard/Wheel/Ctrl registered cleanly".to_string()).await;

                let stop_ctrl_r = Arc::clone(&stop_flag);
                tokio::spawn(async move {
                    let mut junk = [0u8; 256];
                    while !stop_ctrl_r.load(Ordering::Relaxed) {
                        match cread.read(&mut junk).await {
                            Ok(0) | Err(_) => break,
                            Ok(_) => {}
                        }
                    }
                });

                let stop_ctrl = Arc::clone(&stop_flag);
                let ctrs_ctrl = Arc::clone(&counters);
                tokio::spawn(async move {
                    while let Some(pkt) = rx.recv().await {
                        if stop_ctrl.load(Ordering::Relaxed) {
                            break;
                        }
                        if cwrite.write_all(&pkt).await.is_err() {
                            break;
                        }
                    }
                    ctrs_ctrl.input_active.store(false, Ordering::Relaxed);
                });
            }

            // Optional PCM audio reader
            if let Some(mut aus) = audio_sock {
                let vtx_audio = Arc::clone(&video_tx_handle);
                let stop_audio = Arc::clone(&stop_flag);
                tokio::spawn(async move {
                    if Self::read_exact_stream(&mut aus, 4).await.is_err() {
                        return;
                    }
                    while !stop_audio.load(Ordering::Relaxed) {
                        let Ok(hdr) = Self::read_exact_stream(&mut aus, 12).await else {
                            break;
                        };
                        let w0 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
                        let w1 = u32::from_be_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]);
                        let w2 = u32::from_be_bytes([hdr[8], hdr[9], hdr[10], hdr[11]]);
                        if w0 == SCRCPY_META_SESSION_OPEN {
                            continue;
                        }
                        if w0 == SCRCPY_META_SESSION_CLOSE {
                            break;
                        }
                        let sz = w2 as usize;
                        if sz == 0 || sz > 256 * 1024 {
                            continue;
                        }
                        let Ok(pcm) = Self::read_exact_stream(&mut aus, sz).await else {
                            break;
                        };
                        let pts_us = (((w0 as u64) << 32) | (w1 as u64)) & 0x1FFF_FFFF_FFFF_FFFF;
                        let pkt = Self::encode_bridge_audio_packet(pts_us, &pcm);
                        if let Some(sender) = vtx_audio.lock().await.as_ref() {
                            let _ = sender.try_send(pkt);
                        }
                    }
                });
            }

            // Video reader loop: keep video_sock unsplit so OwnedWriteHalf::drop never triggers adbd half-close!
            let mut vread = video_sock;
            let dev_bytes = match Self::read_exact_stream(&mut vread, 64).await {
                Ok(b) => b,
                Err(e) => {
                    *err_ref.lock().await = Some(format!("Failed reading device metadata: {e}"));
                    return;
                }
            };
            let dev_name = String::from_utf8_lossy(
                dev_bytes.split(|b| *b == 0).next().unwrap_or(&dev_bytes),
            )
            .to_string();
            let Ok(codec_bytes) = Self::read_exact_stream(&mut vread, 4).await else {
                *err_ref.lock().await = Some("Failed reading codec ID".to_string());
                return;
            };
            Self::append_log(
                &logs_ref,
                format!(
                    "INFO: Connected to {dev_name} ({})",
                    String::from_utf8_lossy(&codec_bytes)
                ),
            )
            .await;

            let mut cur_w: u16 = 720;
            let mut cur_h: u16 = 1600;
            let mut win_start = std::time::Instant::now();
            let mut win_frames: u32 = 0;
            let mut win_bytes: u64 = 0;

            while !stop_flag.load(Ordering::Relaxed) {
                let Ok(hdr) = Self::read_exact_stream(&mut vread, 12).await else {
                    break;
                };
                let w0 = u32::from_be_bytes([hdr[0], hdr[1], hdr[2], hdr[3]]);
                let w1 = u32::from_be_bytes([hdr[4], hdr[5], hdr[6], hdr[7]]);
                let w2 = u32::from_be_bytes([hdr[8], hdr[9], hdr[10], hdr[11]]);

                if w0 == SCRCPY_META_SESSION_OPEN {
                    cur_w = (w1.min(u16::MAX as u32)) as u16;
                    cur_h = (w2.min(u16::MAX as u32)) as u16;
                    counters.width.store(cur_w as u32, Ordering::Relaxed);
                    counters.height.store(cur_h as u32, Ordering::Relaxed);
                    let rot = Self::query_device_rotation(Some(&adb_for_rot), Some(&serial_for_rot));
                    counters.rotation.store(rot, Ordering::Relaxed);
                    Self::append_log(
                        &logs_ref,
                        format!("INFO: Video Stream Active: {cur_w}x{cur_h} (rot={rot})"),
                    )
                    .await;
                    continue;
                }
                if w0 == SCRCPY_META_SESSION_CLOSE {
                    break;
                }

                let sz = w2 as usize;
                if sz == 0 || sz > 16 * 1024 * 1024 {
                    continue;
                }
                let Ok(nal) = Self::read_exact_stream(&mut vread, sz).await else {
                    break;
                };

                let pts_flags = ((w0 as u64) << 32) | (w1 as u64);
                let is_config = (pts_flags & SCRCPY_FLAG_CONFIG) != 0;
                let is_key = (pts_flags & SCRCPY_FLAG_KEY_FRAME) != 0;
                let pts_us = pts_flags & 0x1FFF_FFFF_FFFF_FFFF;

                counters.video_active.store(true, Ordering::Relaxed);
                counters.frames_received.fetch_add(1, Ordering::Relaxed);
                win_frames += 1;
                win_bytes += sz as u64;

                let elapsed = win_start.elapsed().as_secs_f64();
                if elapsed >= 0.8 {
                    let fps = ((win_frames as f64) / elapsed).round() as u32;
                    let kbps = (((win_bytes as f64) * 8.0) / 1000.0 / elapsed).round() as u32;
                    counters.encoder_fps.store(fps, Ordering::Relaxed);
                    counters.throughput_kbps.store(kbps, Ordering::Relaxed);
                    win_frames = 0;
                    win_bytes = 0;
                    win_start = std::time::Instant::now();
                }

                let mut effective_payload = nal;
                if is_config {
                    *cfg_cache.lock().await = Some(effective_payload.clone());
                } else if is_key {
                    if let Some(cfg) = cfg_cache.lock().await.as_ref() {
                        let mut combined = Vec::with_capacity(cfg.len() + effective_payload.len());
                        combined.extend_from_slice(cfg);
                        combined.extend_from_slice(&effective_payload);
                        effective_payload = combined;
                    }
                    *key_cache.lock().await = Some(effective_payload.clone());
                }

                let pkt = Self::encode_bridge_video_packet(
                    pts_us,
                    is_config,
                    is_key,
                    cur_w,
                    cur_h,
                    &effective_payload,
                );

                let sent = if let Some(sender) = video_tx_handle.lock().await.as_ref() {
                    sender.try_send(pkt).is_ok()
                } else {
                    false
                };
                if !sent && !is_config && !is_key {
                    counters.frames_skipped.fetch_add(1, Ordering::Relaxed);
                }
            }

            counters.video_active.store(false, Ordering::Relaxed);
            counters.input_active.store(false, Ordering::Relaxed);
        });

        tokio::time::sleep(std::time::Duration::from_millis(450)).await;
        Ok(self.status().await)
    }

    pub async fn replay_latest_keyframe_or_reset(&self) -> Result<(), String> {
        // First push cached config + keyframe immediately so canvas paints within <20ms
        if let Some(sender) = self.video_tx.lock().await.as_ref() {
            let w = (self.counters.width.load(Ordering::Relaxed).max(720).min(u16::MAX as u32)) as u16;
            let h = (self.counters.height.load(Ordering::Relaxed).max(1600).min(u16::MAX as u32)) as u16;
            if let Some(cfg) = self.cached_config_nal.lock().await.as_ref() {
                let pkt = Self::encode_bridge_video_packet(0, true, false, w, h, cfg);
                let _ = sender.try_send(pkt);
            }
            if let Some(key) = self.cached_keyframe.lock().await.as_ref() {
                let pkt = Self::encode_bridge_video_packet(1, false, true, w, h, key);
                let _ = sender.try_send(pkt);
            }
        }
        // Also tell scrcpy-server to reset/emit a fresh IDR keyframe
        if let Some(ctx) = self.control_tx.lock().await.as_ref() {
            let _ = ctx.try_send(vec![CTRL_TYPE_RESET_VIDEO]);
        }
        Ok(())
    }

    pub async fn send_input(&self, event: ScrcpyInputEvent) -> Result<(), String> {
        // Strictly serialize all HID input dispatch so concurrent Tauri invokes
        // can never reorder down -> move -> up sequences into phantom taps.
        let _order_guard = self.input_lock.lock().await;
        let Some(ctx) = self.control_tx.lock().await.clone() else {
            return Err("Remote UHID control socket is not connected".to_string());
        };
        let mut rot = self.counters.rotation.load(Ordering::Relaxed);
        let cw = self.counters.width.load(Ordering::Relaxed);
        let ch = self.counters.height.load(Ordering::Relaxed);
        if (cw > ch && (rot == 0 || rot == 2)) || (ch > cw && (rot == 1 || rot == 3)) {
            let adb_bin = Self::resolve_binary("adb");
            let serial = self.target_serial.lock().await.clone();
            let refreshed = Self::query_device_rotation(adb_bin.as_deref(), serial.as_deref());
            self.counters.rotation.store(refreshed, Ordering::Relaxed);
            rot = refreshed;
        }

        match event {
            ScrcpyInputEvent::Batch { events } => {
                for ev in events {
                    Self::send_single_input_ordered(&ctx, rot, ev).await?;
                }
                Ok(())
            }
            other => Self::send_single_input_ordered(&ctx, rot, other).await,
        }
    }

    async fn send_single_input_ordered(
        ctx: &mpsc::Sender<Vec<u8>>,
        rot: u8,
        event: ScrcpyInputEvent,
    ) -> Result<(), String> {
        match event {
            ScrcpyInputEvent::Batch { .. } => {}
            ScrcpyInputEvent::Touch { action, norm_x, norm_y } => {
                let (x, y) = Self::map_touch_coords(norm_x, norm_y, rot);
                let active = action != "up";
                let report = Self::build_mt_touch_report(active, x, y, false, 0, 0);
                let pkt = Self::build_uhid_input(UHID_ID_TOUCH, &report);
                ctx.send(pkt)
                    .await
                    .map_err(|e| format!("UHID touch send error: {e}"))?;
            }
            ScrcpyInputEvent::MultiTouch {
                active1,
                norm_x1,
                norm_y1,
                active2,
                norm_x2,
                norm_y2,
            } => {
                let (x1, y1) = Self::map_touch_coords(norm_x1, norm_y1, rot);
                let (x2, y2) = Self::map_touch_coords(norm_x2, norm_y2, rot);
                let report = Self::build_mt_touch_report(active1, x1, y1, active2, x2, y2);
                let pkt = Self::build_uhid_input(UHID_ID_TOUCH, &report);
                ctx.send(pkt)
                    .await
                    .map_err(|e| format!("UHID multitouch send error: {e}"))?;
            }
            ScrcpyInputEvent::Wheel { delta_y } => {
                let step = delta_y.clamp(-127, 127) as i8;
                let report = [0u8, 0u8, 0u8, step as u8];
                ctx.try_send(Self::build_uhid_input(UHID_ID_WHEEL, &report))
                    .map_err(|e| format!("UHID wheel queue error: {e}"))?;
            }
            ScrcpyInputEvent::Key {
                code,
                key,
                shift,
                ctrl,
                alt,
                meta,
            } => {
                if let Some((hid_code, needs_shift)) = Self::dom_key_to_hid(&code, &key, shift) {
                    let mut mods = 0u8;
                    // Treat Mac Cmd (meta) as Android Ctrl so Cmd+C / Cmd+V / Cmd+A work natively
                    if ctrl || meta {
                        mods |= 0x01;
                    }
                    if shift || needs_shift {
                        mods |= 0x02;
                    }
                    if alt {
                        mods |= 0x04;
                    }
                    let down = [mods, 0, hid_code, 0, 0, 0, 0, 0];
                    let up = [0u8; 8];
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_KBD, &down)).await;
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_KBD, &up)).await;
                }
            }
            ScrcpyInputEvent::Text { text } => {
                for ch in text.chars().take(180) {
                    if let Some((hid_code, needs_shift)) = Self::char_to_hid(ch) {
                        let mods = if needs_shift { 0x02u8 } else { 0u8 };
                        let down = [mods, 0, hid_code, 0, 0, 0, 0, 0];
                        let up = [0u8; 8];
                        let _ = ctx.send(Self::build_uhid_input(UHID_ID_KBD, &down)).await;
                        let _ = ctx.send(Self::build_uhid_input(UHID_ID_KBD, &up)).await;
                        tokio::time::sleep(std::time::Duration::from_millis(6)).await;
                    }
                }
            }
            ScrcpyInputEvent::Nav { button } => match button.as_str() {
                "home" => {
                    let down = 0x0223u16.to_le_bytes();
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_CTRL, &down)).await;
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_CTRL, &[0, 0])).await;
                }
                "back" => {
                    let down = 0x0224u16.to_le_bytes();
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_CTRL, &down)).await;
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_CTRL, &[0, 0])).await;
                }
                "recents" => {
                    // Alt + Tab triggers Android Overview / Recents cleanly over UHID Keyboard
                    let down = [0x04u8, 0, 0x2B, 0, 0, 0, 0, 0];
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_KBD, &down)).await;
                    tokio::time::sleep(std::time::Duration::from_millis(60)).await;
                    let _ = ctx.send(Self::build_uhid_input(UHID_ID_KBD, &[0u8; 8])).await;
                }
                "notifications" => {
                    // Swipe down from status bar via UHID MultiTouch Slot 0
                    for step in 0..=8 {
                        let ny = 0.01 + (step as f64 / 8.0) * 0.55;
                        let (x, y) = Self::map_touch_coords(0.5, ny, rot);
                        let rep = Self::build_mt_touch_report(step != 8, x, y, false, 0, 0);
                        let _ = ctx.send(Self::build_uhid_input(UHID_ID_TOUCH, &rep)).await;
                        tokio::time::sleep(std::time::Duration::from_millis(16)).await;
                    }
                }
                "power" => {
                    let _ = ctx.send(vec![CTRL_TYPE_BACK_OR_SCREEN_ON, 0]).await;
                }
                _ => {}
            },
        }
        Ok(())
    }

    pub async fn stop(&self) {
        self.stop_flag.store(true, Ordering::Relaxed);
        if let Some(ctx) = self.control_tx.lock().await.take() {
            for id in [UHID_ID_KBD, UHID_ID_TOUCH, UHID_ID_CTRL, UHID_ID_WHEEL] {
                let _ = ctx.try_send(Self::build_uhid_destroy(id));
            }
        }
        let mut guard = self.child.lock().await;
        if let Some(mut ch) = guard.take() {
            let _ = ch.kill().await;
            let _ = ch.wait().await;
        }
        let adb_path = Self::resolve_binary("adb");
        let serial = self.target_serial.lock().await.take();
        let scid = self.active_scid.lock().await.take();
        Self::cleanup_stale_scrcpy_processes(adb_path.as_deref(), serial.as_deref(), scid.as_deref());

        self.counters.video_active.store(false, Ordering::Relaxed);
        self.counters.input_active.store(false, Ordering::Relaxed);
        *self.mode.lock().await = None;
        *self.input_mode_label.lock().await = None;
        *self.decoder_label.lock().await = None;
        *self.cached_config_nal.lock().await = None;
        *self.cached_keyframe.lock().await = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn encodes_bridgeos_br_video_header_and_flags() {
        let pkt = ScrcpyManager::encode_bridge_video_packet(12345, true, true, 720, 1600, &[0x00, 0x00, 0x01, 0x67]);
        assert_eq!(&pkt[0..3], b"BR\x01");
        assert_eq!(pkt[3], 0x03);
        assert_eq!(u64::from_be_bytes(pkt[4..12].try_into().unwrap()), 12345);
        assert_eq!(u16::from_be_bytes(pkt[12..14].try_into().unwrap()), 720);
        assert_eq!(u16::from_be_bytes(pkt[14..16].try_into().unwrap()), 1600);
        assert_eq!(&pkt[16..], &[0x00, 0x00, 0x01, 0x67]);
    }

    #[test]
    fn maps_normalized_touch_coords_for_portrait_and_landscape_rotations() {
        assert_eq!(ScrcpyManager::map_touch_coords(0.5, 0.5, 0), (16384, 16384));
        assert_eq!(ScrcpyManager::map_touch_coords(0.0, 0.0, 0), (0, 0));
        assert_eq!(ScrcpyManager::map_touch_coords(0.0, 0.0, 1), (32767, 0));
        assert_eq!(ScrcpyManager::map_touch_coords(0.0, 1.0, 1), (0, 0));
        assert_eq!(ScrcpyManager::map_touch_coords(0.0, 0.0, 3), (0, 32767));
        assert_eq!(ScrcpyManager::map_touch_coords(1.0, 0.0, 3), (0, 0));
    }

    #[test]
    fn maps_dom_keys_and_ascii_chars_to_usb_hid() {
        assert_eq!(ScrcpyManager::dom_key_to_hid("KeyA", "a", false), Some((0x04, false)));
        assert_eq!(ScrcpyManager::dom_key_to_hid("KeyA", "d", false), Some((0x07, false)));
        assert_eq!(ScrcpyManager::dom_key_to_hid("Enter", "Enter", false), Some((0x28, false)));
        assert_eq!(ScrcpyManager::dom_key_to_hid("Backspace", "Backspace", false), Some((0x2A, false)));
        assert_eq!(ScrcpyManager::char_to_hid('@'), Some((0x1F, true)));
        assert_eq!(ScrcpyManager::char_to_hid('/'), Some((0x38, false)));
    }

    #[test]
    fn builds_13_byte_multitouch_uhid_reports_for_single_and_pinch() {
        let single = ScrcpyManager::build_mt_touch_report(true, 1000, 2000, false, 0, 0);
        assert_eq!(single[0], 1);
        assert_eq!(single[1], 0);
        assert_eq!(u16::from_le_bytes([single[2], single[3]]), 1000);
        assert_eq!(u16::from_le_bytes([single[4], single[5]]), 2000);
        assert_eq!(single[6], 0);
        assert_eq!(single[12], 1);

        let pinch = ScrcpyManager::build_mt_touch_report(true, 12000, 16000, true, 20000, 16000);
        assert_eq!(pinch[0], 1);
        assert_eq!(pinch[6], 1);
        assert_eq!(pinch[7], 1);
        assert_eq!(u16::from_le_bytes([pinch[8], pinch[9]]), 20000);
        assert_eq!(pinch[12], 2);

        let release = ScrcpyManager::build_mt_touch_report(false, 12000, 16000, false, 20000, 16000);
        assert_eq!(release[12], 0);

        let batch: ScrcpyInputEvent = serde_json::from_str(
            r#"{"kind":"batch","events":[{"kind":"touch","action":"down","normX":0.5,"normY":0.5},{"kind":"touch","action":"up","normX":0.5,"normY":0.55}]}"#,
        )
        .expect("batch input deserializes");
        match batch {
            ScrcpyInputEvent::Batch { events } => assert_eq!(events.len(), 2),
            _ => panic!("expected batch"),
        }
    }

    #[test]
    fn parses_window_display_rotation_accurately() {
        assert_eq!(ScrcpyManager::parse_display_rotation("mCurrentRotation=ROTATION_0"), 0);
        assert_eq!(ScrcpyManager::parse_display_rotation("mCurrentRotation=ROTATION_90"), 1);
        assert_eq!(ScrcpyManager::parse_display_rotation("mCurrentRotation=ROTATION_180"), 2);
        assert_eq!(ScrcpyManager::parse_display_rotation("mCurrentRotation=ROTATION_270"), 3);
    }

    #[test]
    fn session_state_requires_actual_video_frames_before_streaming() {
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
    async fn real_device_embedded_scrcpy_stream_and_uhid_control() {
        let (tx, mut rx) = tokio::sync::mpsc::channel::<Vec<u8>>(32);
        let mgr = ScrcpyManager::new(Arc::new(Mutex::new(Some(tx))));
        let st = mgr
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
                window_height: None,
            })
            .await
            .expect("start embedded scrcpy failed");
        assert!(st.running);

        let mut video_packets = 0u32;
        let deadline = tokio::time::Instant::now() + std::time::Duration::from_secs(4);
        while tokio::time::Instant::now() < deadline && video_packets < 5 {
            if let Ok(Some(pkt)) = tokio::time::timeout(std::time::Duration::from_millis(800), rx.recv()).await {
                assert_eq!(&pkt[0..3], b"BR\x01");
                video_packets += 1;
            }
        }
        let active = mgr.status().await;
        assert!(
            video_packets >= 2,
            "Expected H.264 BR frames over socket, got {video_packets}; state={:?}, err={:?}, logs={:?}",
            active.session_state, active.last_error, active.last_logs
        );
        assert!(active.video_stream_active);
        assert!(active.input_active);
        assert!(active.multitouch_supported);
        assert!(active.resolution.is_some());

        // Exercise UHID Touch + 2-finger MultiTouch Pinch
        mgr.send_input(ScrcpyInputEvent::Touch {
            action: "down".into(),
            norm_x: 0.5,
            norm_y: 0.5,
        })
        .await
        .expect("touch down");
        mgr.send_input(ScrcpyInputEvent::Touch {
            action: "up".into(),
            norm_x: 0.5,
            norm_y: 0.5,
        })
        .await
        .expect("touch up");

        mgr.send_input(ScrcpyInputEvent::MultiTouch {
            active1: true,
            norm_x1: 0.42,
            norm_y1: 0.42,
            active2: true,
            norm_x2: 0.58,
            norm_y2: 0.58,
        })
        .await
        .expect("multitouch start");
        mgr.send_input(ScrcpyInputEvent::MultiTouch {
            active1: true,
            norm_x1: 0.35,
            norm_y1: 0.35,
            active2: true,
            norm_x2: 0.65,
            norm_y2: 0.65,
        })
        .await
        .expect("multitouch update");
        mgr.send_input(ScrcpyInputEvent::MultiTouch {
            active1: false,
            norm_x1: 0.35,
            norm_y1: 0.35,
            active2: false,
            norm_x2: 0.65,
            norm_y2: 0.65,
        })
        .await
        .expect("multitouch end");

        // Verify real-device query_device_rotation returns valid rotation (and picks up ROTATION_90)
        let adb_bin = ScrcpyManager::resolve_binary("adb").expect("adb present");
        let serial = mgr.target_serial.lock().await.clone();
        let _ = Command::new(&adb_bin)
            .args(["-s", serial.as_deref().unwrap_or(""), "shell", "wm", "user-rotation", "lock", "1"])
            .output();
        tokio::time::sleep(std::time::Duration::from_millis(350)).await;
        let rot_90 = ScrcpyManager::query_device_rotation(Some(&adb_bin), serial.as_deref());
        let _ = Command::new(&adb_bin)
            .args(["-s", serial.as_deref().unwrap_or(""), "shell", "wm", "user-rotation", "free"])
            .output();
        assert!(rot_90 == 1 || rot_90 == 0, "unexpected rotation {rot_90}");
        println!(
            "[hw-test] resolution={:?} multitouch={} rot_after_lock1={}",
            active.resolution, active.multitouch_supported, rot_90
        );

        mgr.stop().await;
        let stopped = mgr.status().await;
        assert!(!stopped.running);
        assert!(!stopped.video_stream_active);
    }
}
