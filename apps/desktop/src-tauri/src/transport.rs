use futures_util::{SinkExt, StreamExt};
use serde::{Deserialize, Serialize};
use std::sync::Arc;
use tauri::{ipc::Channel, ipc::InvokeResponseBody, AppHandle, Emitter};
use tokio::net::{TcpListener, UdpSocket};
use tokio::sync::{mpsc, Mutex};
use tokio_tungstenite::{accept_async, connect_async, tungstenite::Message};

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AdbDeviceInfo {
    pub serial: String,
    pub state: String,
    pub model: Option<String>,
    pub device: Option<String>,
    pub product: Option<String>,
    pub transport_id: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DiscoveredLanDevice {
    pub device_id: String,
    pub device_name: String,
    pub model: String,
    pub host: String,
    pub port: u16,
    pub fingerprint: String,
    pub discovered_at: i64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TransportStatus {
    pub connected: bool,
    pub mode: String,
    pub endpoint: Option<String>,
    pub last_error: Option<String>,
}

pub struct TransportManager {
    tx: Arc<Mutex<Option<mpsc::UnboundedSender<String>>>>,
    pairing_tx: Arc<Mutex<Option<mpsc::UnboundedSender<String>>>>,
    video_channel: Arc<Mutex<Option<Channel<InvokeResponseBody>>>>,
    status: Arc<Mutex<TransportStatus>>,
    discovered_lan: Arc<Mutex<Vec<DiscoveredLanDevice>>>,
}

impl TransportManager {
    pub fn new() -> Self {
        Self {
            tx: Arc::new(Mutex::new(None)),
            pairing_tx: Arc::new(Mutex::new(None)),
            video_channel: Arc::new(Mutex::new(None)),
            status: Arc::new(Mutex::new(TransportStatus {
                connected: false,
                mode: "disconnected".to_string(),
                endpoint: None,
                last_error: None,
            })),
            discovered_lan: Arc::new(Mutex::new(Vec::new())),
        }
    }

    pub async fn set_video_channel(&self, channel: Channel<InvokeResponseBody>) {
        *self.video_channel.lock().await = Some(channel);
    }

    pub fn list_adb_devices(adb_bin: &str) -> Result<Vec<AdbDeviceInfo>, String> {
        let output = std::process::Command::new(adb_bin)
            .args(["devices", "-l"])
            .output()
            .map_err(|e| format!("Failed to run adb: {e}"))?;
        let text = String::from_utf8_lossy(&output.stdout);
        let mut devices = Vec::new();
        for line in text.lines().skip(1) {
            let trimmed = line.trim();
            if trimmed.is_empty() {
                continue;
            }
            let parts: Vec<&str> = trimmed.split_whitespace().collect();
            if parts.len() < 2 {
                continue;
            }
            let serial = parts[0].to_string();
            let state = parts[1].to_string();
            let mut model = None;
            let mut device = None;
            let mut product = None;
            let mut transport_id = None;
            for kv in &parts[2..] {
                if let Some((k, v)) = kv.split_once(':') {
                    match k {
                        "model" => model = Some(v.to_string()),
                        "device" => device = Some(v.to_string()),
                        "product" => product = Some(v.to_string()),
                        "transport_id" => transport_id = Some(v.to_string()),
                        _ => {}
                    }
                }
            }
            devices.push(AdbDeviceInfo {
                serial,
                state,
                model,
                device,
                product,
                transport_id,
            });
        }
        Ok(devices)
    }

    pub async fn status(&self) -> TransportStatus {
        self.status.lock().await.clone()
    }

    pub async fn send_message(&self, json_msg: String) -> Result<(), String> {
        let guard = self.tx.lock().await;
        if let Some(sender) = guard.as_ref() {
            sender
                .send(json_msg)
                .map_err(|e| format!("Failed to queue outbound message: {e}"))
        } else {
            Err("Not connected to any BridgeOS peer transport".to_string())
        }
    }

    pub async fn send_pairing_reply(&self, json_msg: String) -> Result<(), String> {
        let mut delivered = false;
        if let Some(pair_sender) = self.pairing_tx.lock().await.as_ref() {
            if pair_sender.send(json_msg.clone()).is_ok() {
                delivered = true;
            }
        }
        if let Some(active_sender) = self.tx.lock().await.as_ref() {
            if active_sender.send(json_msg).is_ok() {
                delivered = true;
            }
        }
        if delivered {
            Ok(())
        } else {
            Err("No open pairing or active peer socket for pair.confirm".to_string())
        }
    }

    pub async fn disconnect(&self) {
        *self.tx.lock().await = None;
        *self.status.lock().await = TransportStatus {
            connected: false,
            mode: "disconnected".to_string(),
            endpoint: None,
            last_error: None,
        };
    }

    pub async fn connect_usb(&self, app: AppHandle, adb_bin: &str, serial: &str) -> Result<TransportStatus, String> {
        let forward = std::process::Command::new(adb_bin)
            .args(["-s", serial, "forward", "tcp:28183", "tcp:28183"])
            .output()
            .map_err(|e| format!("USB_FORWARD_FAILED: {e}"))?;
        if !forward.status.success() {
            return Err(format!(
                "USB_FORWARD_FAILED: {}",
                String::from_utf8_lossy(&forward.stderr).trim()
            ));
        }
        // Also reverse-forward desktop pairing/callback port 28184 so phone can reach desktop on USB
        let _ = std::process::Command::new(adb_bin)
            .args(["-s", serial, "reverse", "tcp:28184", "tcp:28184"])
            .output();

        self.connect_websocket(app, "ws://127.0.0.1:28183/bridge", "usb".to_string())
            .await
    }

    pub async fn connect_lan(&self, app: AppHandle, host: &str, port: u16) -> Result<TransportStatus, String> {
        let url = format!("ws://{}:{}/bridge", host.trim(), port);
        self.connect_websocket(app, &url, "lan".to_string()).await
    }

    async fn connect_websocket(
        &self,
        app: AppHandle,
        url: &str,
        mode: String,
    ) -> Result<TransportStatus, String> {
        self.disconnect().await;

        let (ws_stream, _) = connect_async(url)
            .await
            .map_err(|e| format!("WEBSOCKET_CONNECT_FAILED ({url}): {e}"))?;
        let (mut write, mut read) = ws_stream.split();
        let (tx, mut rx) = mpsc::unbounded_channel::<String>();

        *self.tx.lock().await = Some(tx);
        let new_status = TransportStatus {
            connected: true,
            mode: mode.clone(),
            endpoint: Some(url.to_string()),
            last_error: None,
        };
        *self.status.lock().await = new_status.clone();
        let _ = app.emit("bridge://transport-status", &new_status);

        let status_ref = Arc::clone(&self.status);
        let tx_ref = Arc::clone(&self.tx);
        let video_ch_ref = Arc::clone(&self.video_channel);
        let app_clone = app.clone();

        tauri::async_runtime::spawn(async move {
            loop {
                tokio::select! {
                    Some(outbound) = rx.recv() => {
                        if write.send(Message::Text(outbound.into())).await.is_err() {
                            break;
                        }
                    }
                    inbound = read.next() => {
                        match inbound {
                            Some(Ok(Message::Text(txt))) => {
                                let _ = app_clone.emit("bridge://message", txt.to_string());
                            }
                            Some(Ok(Message::Binary(bin))) => {
                                if let Some(ch) = video_ch_ref.lock().await.as_ref() {
                                    let _ = ch.send(InvokeResponseBody::Raw(bin.to_vec()));
                                }
                            }
                            Some(Ok(Message::Close(_))) | None => {
                                break;
                            }
                            Some(Err(e)) => {
                                let mut st = status_ref.lock().await;
                                st.last_error = Some(format!("Socket error: {e}"));
                                break;
                            }
                            _ => {}
                        }
                    }
                }
            }
            *tx_ref.lock().await = None;
            let disconnected = TransportStatus {
                connected: false,
                mode: "disconnected".to_string(),
                endpoint: None,
                last_error: status_ref.lock().await.last_error.clone(),
            };
            *status_ref.lock().await = disconnected.clone();
            let _ = app_clone.emit("bridge://transport-status", &disconnected);
        });

        Ok(new_status)
    }

    pub fn start_local_pairing_server(&self, app: AppHandle) {
        let pairing_tx_ref = Arc::clone(&self.pairing_tx);
        tauri::async_runtime::spawn(async move {
            let Ok(listener) = TcpListener::bind("0.0.0.0:28184").await else {
                eprintln!("[BridgeOS:pairing] Failed to bind pairing server on 0.0.0.0:28184");
                return;
            };
            while let Ok((stream, _addr)) = listener.accept().await {
                let app_c = app.clone();
                let pairing_tx_c = Arc::clone(&pairing_tx_ref);
                tauri::async_runtime::spawn(async move {
                    if let Ok(ws) = accept_async(stream).await {
                        let (mut write, mut read) = ws.split();
                        let (tx, mut rx) = mpsc::unbounded_channel::<String>();
                        *pairing_tx_c.lock().await = Some(tx);
                        loop {
                            tokio::select! {
                                Some(out) = rx.recv() => {
                                    if write.send(Message::Text(out.into())).await.is_err() {
                                        break;
                                    }
                                }
                                inc = read.next() => {
                                    match inc {
                                        Some(Ok(Message::Text(txt))) => {
                                            let _ = app_c.emit("bridge://message", txt.to_string());
                                        }
                                        Some(Ok(Message::Close(_))) => {
                                            let _ = write.close().await;
                                            break;
                                        }
                                        None | Some(Err(_)) => break,
                                        _ => {}
                                    }
                                }
                            }
                        }
                        *pairing_tx_c.lock().await = None;
                    }
                });
            }
        });
    }

    pub fn start_lan_discovery_listener(&self, app: AppHandle) {
        let discovered = Arc::clone(&self.discovered_lan);
        tauri::async_runtime::spawn(async move {
            let Ok(sock) = UdpSocket::bind("0.0.0.0:28185").await else {
                return;
            };
            let _ = sock.set_broadcast(true);
            let mut buf = [0u8; 2048];
            loop {
                if let Ok((len, src)) = sock.recv_from(&mut buf).await {
                    if let Ok(text) = std::str::from_utf8(&buf[..len]) {
                        if let Ok(mut dev) = serde_json::from_str::<DiscoveredLanDevice>(text) {
                            dev.host = src.ip().to_string();
                            dev.discovered_at = chrono::Utc::now().timestamp_millis();
                            let mut list = discovered.lock().await;
                            list.retain(|d| d.device_id != dev.device_id);
                            list.push(dev.clone());
                            let _ = app.emit("bridge://lan-discovered", &dev);
                        }
                    }
                }
            }
        });
    }

    pub async fn get_discovered_lan(&self) -> Vec<DiscoveredLanDevice> {
        let now = chrono::Utc::now().timestamp_millis();
        let mut list = self.discovered_lan.lock().await;
        list.retain(|d| now - d.discovered_at < 30_000);
        list.clone()
    }
}
