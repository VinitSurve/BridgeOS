mod call_audio;
mod media_proxy;
mod crypto_store;
mod files;
mod scrcpy_mgr;
mod transport;

use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use crypto_store::{AuditLogEntry, DeviceIdentity, IdentityManager, PairedDeviceRecord};
use p256::ecdh::EphemeralSecret;
use p256::pkcs8::EncodePublicKey;
use rand::rngs::OsRng;
use scrcpy_mgr::{ScrcpyInputEvent, ScrcpyManager, ScrcpyStartOptions, ScrcpyStatus};
use serde::Serialize;
use std::sync::Arc;
use tauri::{AppHandle, Manager, State};
use tokio::sync::Mutex;
use transport::{
    AdbDeviceInfo, DiscoveredLanDevice, TransportManager, TransportStatus, VideoStreamEndpoint,
};
use uuid::Uuid;

pub struct AppState {
    pub identity_mgr: Arc<Mutex<IdentityManager>>,
    pub scrcpy_mgr: Arc<ScrcpyManager>,
    pub transport_mgr: Arc<TransportManager>,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LanEndpoint {
    pub host: String,
    pub port: u16,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PairingQrOffer {
    pub v: u32,
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub model: String,
    pub os_version: String,
    pub public_key_spki_b64: String,
    pub ephemeral_pub_key_b64: String,
    pub challenge_nonce: String,
    pub expires_at: i64,
    pub lan_endpoints: Vec<LanEndpoint>,
    pub signaling_url: Option<String>,
    pub signature_b64: String,
}

fn canonical_json_value(val: &serde_json::Value) -> String {
    match val {
        serde_json::Value::Null => "null".to_string(),
        serde_json::Value::Bool(b) => b.to_string(),
        serde_json::Value::Number(n) => n.to_string(),
        serde_json::Value::String(s) => serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string()),
        serde_json::Value::Array(arr) => {
            let items: Vec<String> = arr.iter().map(canonical_json_value).collect();
            format!("[{}]", items.join(","))
        }
        serde_json::Value::Object(map) => {
            let mut keys: Vec<&String> = map.keys().collect();
            keys.sort();
            let parts: Vec<String> = keys
                .into_iter()
                .filter_map(|k| {
                    let v = &map[k];
                    if v.is_null() {
                        None
                    } else {
                        Some(format!(
                            "{}:{}",
                            serde_json::to_string(k).unwrap_or_default(),
                            canonical_json_value(v)
                        ))
                    }
                })
                .collect();
            format!("{{{}}}", parts.join(","))
        }
    }
}

#[tauri::command]
async fn get_desktop_identity(state: State<'_, AppState>) -> Result<DeviceIdentity, String> {
    Ok(state.identity_mgr.lock().await.identity.clone())
}

#[tauri::command]
async fn sign_canonical_payload(
    state: State<'_, AppState>,
    canonical_payload: String,
) -> Result<String, String> {
    let mgr = state.identity_mgr.lock().await;
    Ok(mgr.sign_bytes(canonical_payload.as_bytes()))
}

#[tauri::command]
async fn generate_pairing_qr(
    state: State<'_, AppState>,
    signaling_url: Option<String>,
) -> Result<PairingQrOffer, String> {
    let mut mgr = state.identity_mgr.lock().await;
    let id = mgr.identity.clone();

    let eph = EphemeralSecret::random(&mut OsRng);
    let eph_pub_spki = eph
        .public_key()
        .to_public_key_der()
        .map_err(|e| format!("ephemeral spki error: {e}"))?;
    let ephemeral_pub_key_b64 = B64.encode(eph_pub_spki.as_bytes());
    let challenge_nonce = B64.encode(Uuid::new_v4().as_bytes());
    let expires_at = chrono::Utc::now().timestamp_millis() + 5 * 60 * 1000;

    let mut lan_endpoints = Vec::new();
    if let Ok(ifaces) = local_ip_address::list_afinet_netifas() {
        let mut ipv4s: Vec<std::net::Ipv4Addr> = ifaces
            .into_iter()
            .filter_map(|(_name, ip)| match ip {
                std::net::IpAddr::V4(v4) if !v4.is_loopback() && !v4.is_link_local() => Some(v4),
                _ => None,
            })
            .collect();
        // Prioritize RFC1918 LAN addresses (192.168.*, 10.*, 172.16-31.*)
        ipv4s.sort_by_key(|ip| {
            let oct = ip.octets();
            if oct[0] == 192 && oct[1] == 168 {
                0
            } else if oct[0] == 10 {
                1
            } else if oct[0] == 172 && (16..=31).contains(&oct[1]) {
                2
            } else {
                3
            }
        });
        ipv4s.dedup();
        for v4 in ipv4s.into_iter().take(4) {
            lan_endpoints.push(LanEndpoint {
                host: v4.to_string(),
                port: 28184,
            });
        }
    }
    if lan_endpoints.is_empty() {
        if let Ok(ip) = local_ip_address::local_ip() {
            lan_endpoints.push(LanEndpoint {
                host: ip.to_string(),
                port: 28184,
            });
        }
    }

    let sig_map = serde_json::json!({
        "challengeNonce": challenge_nonce,
        "deviceId": id.device_id,
        "deviceName": id.device_name,
        "ephemeralPubKeyB64": ephemeral_pub_key_b64,
        "expiresAt": expires_at,
        "lanEndpoints": lan_endpoints,
        "platform": id.platform,
        "publicKeySpkiB64": id.public_key_spki_b64,
        "signalingUrl": signaling_url,
        "v": 1,
    });
    let sig_input = canonical_json_value(&sig_map);

    let signature_b64 = mgr.sign_bytes(sig_input.as_bytes());
    mgr.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type: "pairing_started".to_string(),
        device_id: None,
        transport: None,
        outcome: "info".to_string(),
        summary: "Generated signed QR pairing offer".to_string(),
    });

    Ok(PairingQrOffer {
        v: 1,
        device_id: id.device_id,
        device_name: id.device_name,
        platform: id.platform,
        model: id.model,
        os_version: id.os_version,
        public_key_spki_b64: id.public_key_spki_b64,
        ephemeral_pub_key_b64,
        challenge_nonce,
        expires_at,
        lan_endpoints,
        signaling_url,
        signature_b64,
    })
}

#[tauri::command]
async fn list_adb_devices() -> Result<Vec<AdbDeviceInfo>, String> {
    let adb = ScrcpyManager::resolve_binary("adb")
        .ok_or_else(|| "adb binary not found on PATH or Android SDK platform-tools".to_string())?;
    TransportManager::list_adb_devices(&adb)
}

#[tauri::command]
async fn connect_usb_bridge(
    app: AppHandle,
    state: State<'_, AppState>,
    serial: String,
) -> Result<TransportStatus, String> {
    let adb = ScrcpyManager::resolve_binary("adb")
        .ok_or_else(|| "adb binary not found".to_string())?;
    let status = state.transport_mgr.connect_usb(app, &adb, &serial).await?;
    state.identity_mgr.lock().await.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type: "transport_connected".to_string(),
        device_id: Some(serial),
        transport: Some("usb".to_string()),
        outcome: "info".to_string(),
        summary: "Opened local ADB USB forward tunnel (awaiting auth handshake)".to_string(),
    });
    Ok(status)
}

#[tauri::command]
async fn connect_lan_bridge(
    app: AppHandle,
    state: State<'_, AppState>,
    host: String,
    port: u16,
) -> Result<TransportStatus, String> {
    let status = state.transport_mgr.connect_lan(app, &host, port).await?;
    state.identity_mgr.lock().await.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type: "transport_connected".to_string(),
        device_id: None,
        transport: Some("lan".to_string()),
        outcome: "info".to_string(),
        summary: format!("Opened LAN WebSocket {host}:{port} (awaiting auth handshake)"),
    });
    Ok(status)
}

#[tauri::command]
async fn disconnect_bridge(state: State<'_, AppState>) -> Result<TransportStatus, String> {
    state.transport_mgr.disconnect().await;
    Ok(state.transport_mgr.status().await)
}

#[tauri::command]
async fn emergency_disconnect(state: State<'_, AppState>) -> Result<TransportStatus, String> {
    state.scrcpy_mgr.stop().await;
    state.transport_mgr.disconnect().await;
    state.identity_mgr.lock().await.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type: "emergency_disconnect".to_string(),
        device_id: None,
        transport: None,
        outcome: "allow".to_string(),
        summary: "Emergency disconnect triggered: stopped mirroring and closed transport".to_string(),
    });
    Ok(state.transport_mgr.status().await)
}

#[tauri::command]
async fn get_transport_status(state: State<'_, AppState>) -> Result<TransportStatus, String> {
    Ok(state.transport_mgr.status().await)
}

#[tauri::command]
async fn send_transport_message(
    state: State<'_, AppState>,
    message_json: String,
) -> Result<(), String> {
    state.transport_mgr.send_message(message_json).await
}

#[tauri::command]
async fn send_pairing_reply(
    state: State<'_, AppState>,
    message_json: String,
) -> Result<(), String> {
    state.transport_mgr.send_pairing_reply(message_json).await
}

#[tauri::command]
async fn get_video_stream_endpoint(state: State<'_, AppState>) -> Result<VideoStreamEndpoint, String> {
    state.transport_mgr.get_video_endpoint().await
}

#[tauri::command]
async fn list_discovered_lan(state: State<'_, AppState>) -> Result<Vec<DiscoveredLanDevice>, String> {
    Ok(state.transport_mgr.get_discovered_lan().await)
}

#[tauri::command]
async fn list_paired_devices(state: State<'_, AppState>) -> Result<Vec<PairedDeviceRecord>, String> {
    Ok(state.identity_mgr.lock().await.list_paired_devices())
}

#[tauri::command]
async fn upsert_paired_device(
    state: State<'_, AppState>,
    device: PairedDeviceRecord,
) -> Result<(), String> {
    let mut mgr = state.identity_mgr.lock().await;
    let id = device.device_id.clone();
    let name = device.device_name.clone();
    mgr.upsert_paired_device(device)?;
    mgr.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type: "pairing_completed".to_string(),
        device_id: Some(id),
        transport: None,
        outcome: "allow".to_string(),
        summary: format!("Paired device {name}"),
    });
    Ok(())
}

#[tauri::command]
async fn revoke_paired_device(
    state: State<'_, AppState>,
    device_id: String,
) -> Result<bool, String> {
    state.identity_mgr.lock().await.revoke_device(&device_id)
}

#[tauri::command]
async fn get_audit_logs(state: State<'_, AppState>) -> Result<Vec<AuditLogEntry>, String> {
    Ok(state.identity_mgr.lock().await.get_audit_logs())
}

#[tauri::command]
async fn append_audit_log(
    state: State<'_, AppState>,
    event_type: String,
    device_id: Option<String>,
    transport: Option<String>,
    outcome: String,
    summary: String,
) -> Result<(), String> {
    state.identity_mgr.lock().await.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type,
        device_id,
        transport,
        outcome,
        summary,
    });
    Ok(())
}

#[tauri::command]
async fn start_scrcpy_mirror(
    state: State<'_, AppState>,
    options: ScrcpyStartOptions,
) -> Result<ScrcpyStatus, String> {
    let res = state.scrcpy_mgr.start(options).await?;
    state.identity_mgr.lock().await.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type: "mirror_started".to_string(),
        device_id: None,
        transport: res.mode.clone(),
        outcome: "allow".to_string(),
        summary: "Started local scrcpy screen mirroring".to_string(),
    });
    Ok(res)
}

#[tauri::command]
async fn stop_scrcpy_mirror(state: State<'_, AppState>) -> Result<ScrcpyStatus, String> {
    state.scrcpy_mgr.stop().await;
    state.identity_mgr.lock().await.append_audit(AuditLogEntry {
        id: Uuid::new_v4().to_string(),
        timestamp: chrono::Utc::now().timestamp_millis(),
        event_type: "mirror_stopped".to_string(),
        device_id: None,
        transport: None,
        outcome: "info".to_string(),
        summary: "Stopped local scrcpy screen mirroring".to_string(),
    });
    Ok(state.scrcpy_mgr.status().await)
}

#[tauri::command]
async fn get_scrcpy_status(state: State<'_, AppState>) -> Result<ScrcpyStatus, String> {
    Ok(state.scrcpy_mgr.status().await)
}

#[tauri::command]
async fn send_scrcpy_input(
    state: State<'_, AppState>,
    event: ScrcpyInputEvent,
) -> Result<(), String> {
    state.scrcpy_mgr.send_input(event).await
}

#[tauri::command]
async fn request_scrcpy_keyframe(state: State<'_, AppState>) -> Result<(), String> {
    state.scrcpy_mgr.replay_latest_keyframe_or_reset().await
}

#[tauri::command]
fn read_local_clipboard() -> Result<String, String> {
    files::read_clipboard_text()
}

#[tauri::command]
fn write_local_clipboard(text: String) -> Result<(), String> {
    files::write_clipboard_text(&text)
}

#[tauri::command]
fn compute_file_sha256(path: String) -> Result<(String, u64), String> {
    files::compute_file_sha256(&path)
}

#[tauri::command]
fn read_file_chunk_b64(path: String, offset: u64, chunk_size: usize) -> Result<String, String> {
    files::read_file_chunk_b64(&path, offset, chunk_size)
}

#[tauri::command]
fn write_download_chunk_b64(
    dest_dir: String,
    file_name: String,
    offset: u64,
    data_b64: String,
    truncate_first: bool,
) -> Result<String, String> {
    files::write_download_chunk_b64(&dest_dir, &file_name, offset, &data_b64, truncate_first)
}

#[tauri::command]
fn get_default_downloads_dir() -> String {
    dirs::download_dir()
        .unwrap_or_else(|| std::path::PathBuf::from("/tmp"))
        .join("BridgeOS")
        .to_string_lossy()
        .to_string()
}

#[cfg(test)]
mod cross_platform_tests {
    use super::*;

    #[test]
    fn rust_canonical_json_matches_cross_platform_vector() {
        let vector_path = std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("../../../packages/crypto/tests/cross_platform_vectors.json");
        let raw = std::fs::read_to_string(vector_path).expect("read cross_platform_vectors.json");
        let vec_json: serde_json::Value = serde_json::from_str(&raw).expect("parse vector");

        let qr = vec_json.get("qrOffer").expect("qrOffer");
        let subset = serde_json::json!({
            "v": qr["v"],
            "deviceId": qr["deviceId"],
            "deviceName": qr["deviceName"],
            "platform": qr["platform"],
            "publicKeySpkiB64": qr["publicKeySpkiB64"],
            "ephemeralPubKeyB64": qr["ephemeralPubKeyB64"],
            "challengeNonce": qr["challengeNonce"],
            "expiresAt": qr["expiresAt"],
            "lanEndpoints": qr["lanEndpoints"],
            "signalingUrl": qr["signalingUrl"],
        });
        let rebuilt = canonical_json_value(&subset);
        assert_eq!(rebuilt, vec_json["offerCanonicalJson"].as_str().unwrap());
        assert!(!rebuilt.contains("\\/"));
    }
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    std::panic::set_hook(Box::new(|info| {
        let msg = format!("[BridgeOS panic] {info}\n");
        eprintln!("{msg}");
        if let Some(dir) = dirs::data_dir() {
            let log_dir = dir.join("dev.bridgeos.desktop");
            let _ = std::fs::create_dir_all(&log_dir);
            let _ = std::fs::write(log_dir.join("last_panic.log"), msg);
        }
    }));

    tauri::Builder::default()
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(|app| {
            let app_data_dir = app
                .path()
                .app_data_dir()
                .unwrap_or_else(|_| std::env::temp_dir().join("bridgeos-desktop"));
            let identity_mgr = IdentityManager::load_or_create(app_data_dir)
                .map_err(|e| std::io::Error::new(std::io::ErrorKind::Other, e))?;
            let transport_mgr = Arc::new(TransportManager::new());
            transport_mgr.start_local_pairing_server(app.handle().clone());
            transport_mgr.start_local_video_server();
            transport_mgr.start_lan_discovery_listener(app.handle().clone());

            let scrcpy_mgr = Arc::new(ScrcpyManager::new(transport_mgr.video_tx_handle()));
            app.manage(AppState {
                identity_mgr: Arc::new(Mutex::new(identity_mgr)),
                scrcpy_mgr,
                transport_mgr,
            });
            app.manage(call_audio::CallAudioState::default());
            app.manage(media_proxy::MediaProxyState::default());
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_desktop_identity,
            sign_canonical_payload,
            generate_pairing_qr,
            list_adb_devices,
            connect_usb_bridge,
            connect_lan_bridge,
            disconnect_bridge,
            emergency_disconnect,
            get_transport_status,
            send_transport_message,
            send_pairing_reply,
            get_video_stream_endpoint,
            list_discovered_lan,
            list_paired_devices,
            upsert_paired_device,
            revoke_paired_device,
            get_audit_logs,
            append_audit_log,
            start_scrcpy_mirror,
            stop_scrcpy_mirror,
            get_scrcpy_status,
            send_scrcpy_input,
            request_scrcpy_keyframe,
            read_local_clipboard,
            write_local_clipboard,
            compute_file_sha256,
            read_file_chunk_b64,
            write_download_chunk_b64,
            get_default_downloads_dir,
            call_audio::call_audio_status,
            call_audio::call_audio_start,
            call_audio::call_audio_stop,
            media_proxy::media_proxy_open,
            media_proxy::media_proxy_stats,
            media_proxy::media_proxy_close,
            media_proxy::media_proxy_fulfill,
        ])
        .build(tauri::generate_context!())
        .expect("error while building BridgeOS desktop application")
        .run(|app_handle, event| {
            if let tauri::RunEvent::Exit = event {
                let state = app_handle.state::<AppState>();
                tauri::async_runtime::block_on(state.scrcpy_mgr.stop());
            }
        });
}
