use serde::Serialize;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Child, Command, Stdio};
use std::sync::{Arc, Mutex};
use tauri::State;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CallAudioBridgeStatus {
    pub state: String,
    pub mode: String,
    pub transport: String,
    pub mic_transmitting: bool,
    pub speaker_receiving: bool,
    pub tx_sent: u64,
    pub rx_frames: u64,
    pub tx_drop: u64,
    pub rx_drop: u64,
    pub seq_gaps: u64,
    pub ping_rtt_ms: Option<u64>,
    pub reason: Option<String>,
    pub experimental_elevated_mode: bool,
}

impl Default for CallAudioBridgeStatus {
    fn default() -> Self {
        Self {
            state: "idle".to_string(),
            mode: "passive".to_string(),
            transport: "none".to_string(),
            mic_transmitting: false,
            speaker_receiving: false,
            tx_sent: 0,
            rx_frames: 0,
            tx_drop: 0,
            rx_drop: 0,
            seq_gaps: 0,
            ping_rtt_ms: None,
            reason: None,
            experimental_elevated_mode: true,
        }
    }
}

pub struct CallAudioState {
    pub status: Arc<Mutex<CallAudioBridgeStatus>>,
    pub helper_child: Arc<Mutex<Option<Child>>>,
    pub mac_child: Arc<Mutex<Option<Child>>>,
    pub serial: Arc<Mutex<Option<String>>>,
}

impl Default for CallAudioState {
    fn default() -> Self {
        Self {
            status: Arc::new(Mutex::new(CallAudioBridgeStatus::default())),
            helper_child: Arc::new(Mutex::new(None)),
            mac_child: Arc::new(Mutex::new(None)),
            serial: Arc::new(Mutex::new(None)),
        }
    }
}

fn find_adb() -> String {
    for candidate in [
        "/opt/homebrew/bin/adb",
        "/usr/local/bin/adb",
    ] {
        if PathBuf::from(candidate).exists() {
            return candidate.to_string();
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let sdk_adb = PathBuf::from(home).join("Library/Android/sdk/platform-tools/adb");
        if sdk_adb.exists() {
            return sdk_adb.to_string_lossy().to_string();
        }
    }
    "adb".to_string()
}

fn find_mac_brca_client() -> Option<PathBuf> {
    let candidates = [
        PathBuf::from("tools/call-audio-probe/build_mac/mac_brca_client"),
        PathBuf::from("../tools/call-audio-probe/build_mac/mac_brca_client"),
        PathBuf::from("../../tools/call-audio-probe/build_mac/mac_brca_client"),
        PathBuf::from("/Users/vinit/Vinit/BridgeOS/tools/call-audio-probe/build_mac/mac_brca_client"),
    ];
    candidates.into_iter().find(|p| p.exists())
}

fn random_hex_token() -> String {
    use rand::RngCore;
    let mut bytes = [0u8; 32];
    rand::thread_rng().fill_bytes(&mut bytes);
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

pub fn stop_internal(state: &CallAudioState, reason: Option<String>) {
    if let Ok(mut guard) = state.mac_child.lock() {
        if let Some(mut c) = guard.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
    if let Ok(mut guard) = state.helper_child.lock() {
        if let Some(mut c) = guard.take() {
            let _ = c.kill();
            let _ = c.wait();
        }
    }
    let adb = find_adb();
    let serial = state.serial.lock().ok().and_then(|g| g.clone());
    let mut fwd_rm = Command::new(&adb);
    if let Some(ref s) = serial {
        fwd_rm.args(["-s", s]);
    }
    let _ = fwd_rm.args(["forward", "--remove", "tcp:28199"]).output();

    let mut pkill = Command::new(&adb);
    if let Some(ref s) = serial {
        pkill.args(["-s", s]);
    }
    let _ = pkill
        .args(["shell", "pkill -f dev.bridgeos.app.comms.BridgeCallAudioHelper || true"])
        .output();

    if let Ok(mut st) = state.status.lock() {
        st.state = "idle".to_string();
        st.transport = "none".to_string();
        st.mic_transmitting = false;
        st.speaker_receiving = false;
        st.reason = reason;
    }
}

#[tauri::command]
pub fn call_audio_status(state: State<'_, CallAudioState>) -> CallAudioBridgeStatus {
    state
        .status
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn call_audio_stop(state: State<'_, CallAudioState>) -> CallAudioBridgeStatus {
    stop_internal(&state, Some("user_stopped".to_string()));
    state
        .status
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default()
}

#[tauri::command]
pub fn call_audio_start(
    mode: String,
    confirm_uplink: bool,
    serial: Option<String>,
    state: State<'_, CallAudioState>,
) -> Result<CallAudioBridgeStatus, String> {
    if mode == "live-duplex" && !confirm_uplink {
        return Err("live-duplex requires explicit confirm_uplink=true".to_string());
    }
    let mac_bin = find_mac_brca_client()
        .ok_or_else(|| "mac_brca_client binary not found".to_string())?;
    stop_internal(&state, None);

    let adb = find_adb();
    let mut apk_cmd = Command::new(&adb);
    if let Some(ref s) = serial {
        apk_cmd.args(["-s", s]);
    }
    let apk_out = apk_cmd
        .args(["shell", "pm", "path", "dev.bridgeos.app"])
        .output()
        .map_err(|e| format!("adb pm path failed: {e}"))?;
    let apk_path = String::from_utf8_lossy(&apk_out.stdout)
        .lines()
        .next()
        .unwrap_or("")
        .trim()
        .trim_start_matches("package:")
        .to_string();
    if apk_path.is_empty() {
        return Err("dev.bridgeos.app is not installed on the connected Android device".to_string());
    }

    let mut fwd_cmd = Command::new(&adb);
    if let Some(ref s) = serial {
        fwd_cmd.args(["-s", s]);
    }
    let fwd_status = fwd_cmd
        .args(["forward", "tcp:28199", "tcp:28199"])
        .status()
        .map_err(|e| format!("adb forward failed: {e}"))?;
    if !fwd_status.success() {
        return Err("adb forward tcp:28199 failed".to_string());
    }

    if let Ok(mut sg) = state.serial.lock() {
        *sg = serial.clone();
    }

    let token = random_hex_token();
    let helper_mode = if mode == "live-duplex" {
        "live-duplex --confirm-uplink"
    } else {
        "passive"
    };
    let shell_cmd = format!(
        "CLASSPATH={apk_path} app_process / dev.bridgeos.app.comms.BridgeCallAudioHelper --port 28199 --mode {helper_mode}"
    );
    let mut helper_cmd = Command::new(&adb);
    if let Some(ref s) = serial {
        helper_cmd.args(["-s", s]);
    }
    let mut helper = helper_cmd
        .args(["shell", &shell_cmd])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("Failed to spawn BridgeCallAudioHelper: {e}"))?;

    if let Some(mut stdin) = helper.stdin.take() {
        let _ = writeln!(stdin, "{token}");
        let _ = stdin.flush();
    }

    let stderr = helper
        .stderr
        .take()
        .ok_or_else(|| "Helper stderr unavailable".to_string())?;
    let mut reader = BufReader::new(stderr);
    let mut ready = false;
    let mut line = String::new();
    for _ in 0..40 {
        line.clear();
        match reader.read_line(&mut line) {
            Ok(0) => break,
            Ok(_) => {
                if line.contains("[BRCA] READY") {
                    ready = true;
                    break;
                }
            }
            Err(_) => break,
        }
    }
    if !ready {
        let _ = helper.kill();
        let _ = helper.wait();
        return Err("Elevated UID 2000 BridgeCallAudioHelper did not reach READY state".to_string());
    }

    if let Ok(mut hg) = state.helper_child.lock() {
        *hg = Some(helper);
    }

    let mac_flag = if mode == "live-duplex" {
        "--live-duplex"
    } else {
        "--phase-c"
    };
    let mut mac_cmd = Command::new(&mac_bin);
    mac_cmd
        .arg(mac_flag)
        .args(["--port", "28199", "--duration", "0"]);
    if mode == "live-duplex" {
        mac_cmd.arg("--confirm-uplink");
    }
    let mut mac_proc = mac_cmd
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|e| format!("Failed to spawn mac_brca_client: {e}"))?;

    if let Some(mut stdin) = mac_proc.stdin.take() {
        let _ = writeln!(stdin, "{token}");
        let _ = stdin.flush();
    }
    if let Ok(mut mg) = state.mac_child.lock() {
        *mg = Some(mac_proc);
    }

    if let Ok(mut st) = state.status.lock() {
        st.state = "active".to_string();
        st.mode = mode.clone();
        st.transport = "adb_brca".to_string();
        st.mic_transmitting = mode == "live-duplex" && confirm_uplink;
        st.speaker_receiving = true;
        st.reason = None;
    }

    Ok(state
        .status
        .lock()
        .map(|g| g.clone())
        .unwrap_or_default())
}
