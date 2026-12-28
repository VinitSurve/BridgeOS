use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use serde::Serialize;
use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Instant;
use tauri::{AppHandle, Emitter, State};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::sync::{oneshot, Mutex};
use uuid::Uuid;

const MAX_CHUNK_BYTES: usize = 262_144;

#[derive(Clone)]
pub struct SessionCounters {
    pub bytes_sent: Arc<AtomicU64>,
    pub requests: Arc<AtomicU64>,
    pub ttfb_ms: Arc<AtomicU64>,
    pub started_at: Instant,
}

impl SessionCounters {
    fn new() -> Self {
        Self {
            bytes_sent: Arc::new(AtomicU64::new(0)),
            requests: Arc::new(AtomicU64::new(0)),
            ttfb_ms: Arc::new(AtomicU64::new(0)),
            started_at: Instant::now(),
        }
    }
}

#[derive(Clone)]
pub struct StreamSession {
    pub path: String,
    pub mime_type: String,
    pub total_bytes: u64,
    pub direct_addr: Option<String>,
    pub direct_token: Option<String>,
    pub counters: SessionCounters,
}

pub struct ChunkReply {
    pub ok: bool,
    pub data: Vec<u8>,
    pub total_bytes: u64,
    pub mime_type: String,
    pub error: Option<String>,
}

pub struct MediaProxyInner {
    pub port: Option<u16>,
    pub token: String,
    pub sessions: HashMap<String, StreamSession>,
    pub pending: HashMap<String, oneshot::Sender<ChunkReply>>,
}

#[derive(Clone)]
pub struct MediaProxyState {
    pub inner: Arc<Mutex<MediaProxyInner>>,
}

impl Default for MediaProxyState {
    fn default() -> Self {
        Self {
            inner: Arc::new(Mutex::new(MediaProxyInner {
                port: None,
                token: Uuid::new_v4().to_string(),
                sessions: HashMap::new(),
                pending: HashMap::new(),
            })),
        }
    }
}

#[derive(Serialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct MediaRangeFetchEvent {
    pub req_id: String,
    pub session_id: String,
    pub path: String,
    pub offset: u64,
    pub length: usize,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProxyOpenResult {
    pub session_id: String,
    pub url: String,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MediaProxyStatsResult {
    pub bytes_received: u64,
    pub requests: u64,
    pub ttfb_ms: u64,
    pub rate_bps: u64,
    pub direct: bool,
}

async fn ensure_server_started(app: &AppHandle, state: &MediaProxyState) -> Result<(u16, String), String> {
    let mut guard = state.inner.lock().await;
    if let Some(port) = guard.port {
        return Ok((port, guard.token.clone()));
    }
    let listener = TcpListener::bind("127.0.0.1:0")
        .await
        .map_err(|e| format!("Failed to bind media proxy: {e}"))?;
    let port = listener
        .local_addr()
        .map_err(|e| format!("Failed to read media proxy addr: {e}"))?
        .port();
    guard.port = Some(port);
    let token = guard.token.clone();
    drop(guard);

    let app_clone = app.clone();
    let state_clone = state.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            match listener.accept().await {
                Ok((stream, _)) => {
                    let _ = stream.set_nodelay(true);
                    let app_h = app_clone.clone();
                    let st_h = state_clone.clone();
                    tauri::async_runtime::spawn(async move {
                        let _ = handle_http_conn(stream, app_h, st_h).await;
                    });
                }
                Err(_) => break,
            }
        }
    });

    Ok((port, token))
}

async fn fetch_chunk(
    app: &AppHandle,
    state: &MediaProxyState,
    session_id: &str,
    path: &str,
    offset: u64,
    length: usize,
) -> Result<ChunkReply, String> {
    let req_id = Uuid::new_v4().to_string();
    let (tx, rx) = oneshot::channel();
    {
        let mut guard = state.inner.lock().await;
        guard.pending.insert(req_id.clone(), tx);
    }
    let ev = MediaRangeFetchEvent {
        req_id: req_id.clone(),
        session_id: session_id.to_string(),
        path: path.to_string(),
        offset,
        length,
    };
    if let Err(e) = app.emit("media_proxy_fetch", ev) {
        let mut guard = state.inner.lock().await;
        guard.pending.remove(&req_id);
        return Err(format!("Emit failed: {e}"));
    }
    match tokio::time::timeout(std::time::Duration::from_secs(12), rx).await {
        Ok(Ok(reply)) => Ok(reply),
        Ok(Err(_)) => Err("Stream request cancelled".to_string()),
        Err(_) => {
            let mut guard = state.inner.lock().await;
            guard.pending.remove(&req_id);
            Err("Timed out waiting for Android stream chunk (12s)".to_string())
        }
    }
}

async fn pipe_direct_http(
    addr: &str,
    token: &str,
    method: &str,
    range_header: Option<&str>,
    client_writer: &mut tokio::net::tcp::OwnedWriteHalf,
    counters: &SessionCounters,
) -> Result<(), String> {
    let req_start = Instant::now();
    let upstream = tokio::time::timeout(
        std::time::Duration::from_secs(5),
        TcpStream::connect(addr),
    )
    .await
    .map_err(|_| format!("Connect timeout to {addr}"))?
    .map_err(|e| format!("Connect failed to {addr}: {e}"))?;
    let _ = upstream.set_nodelay(true);

    let (up_reader, mut up_writer) = upstream.into_split();
    let mut req = format!(
        "{} /stream HTTP/1.1\r\nHost: {}\r\nX-Bridge-Token: {}\r\nConnection: close\r\n",
        method, addr, token
    );
    if let Some(rh) = range_header {
        req.push_str(&format!("Range: {}\r\n", rh));
    }
    req.push_str("\r\n");
    up_writer
        .write_all(req.as_bytes())
        .await
        .map_err(|e| format!("Upstream write failed: {e}"))?;

    let mut reader = BufReader::new(up_reader);
    let mut hdr_buf = Vec::with_capacity(1024);
    loop {
        let mut line = String::new();
        let n = reader.read_line(&mut line).await.map_err(|e| e.to_string())?;
        if n == 0 {
            return Err("Upstream closed before headers".to_string());
        }
        hdr_buf.extend_from_slice(line.as_bytes());
        if line == "\r\n" || line == "\n" {
            break;
        }
    }

    client_writer
        .write_all(&hdr_buf)
        .await
        .map_err(|e| format!("Client write failed: {e}"))?;

    if method == "HEAD" {
        return Ok(());
    }

    let mut buf = vec![0u8; 64 * 1024];
    let mut first = true;
    loop {
        let n = reader.read(&mut buf).await.map_err(|e| e.to_string())?;
        if n == 0 {
            break;
        }
        if first {
            first = false;
            let ttfb = req_start.elapsed().as_millis() as u64;
            let _ = counters.ttfb_ms.compare_exchange(0, ttfb.max(1), Ordering::Relaxed, Ordering::Relaxed);
        }
        counters.bytes_sent.fetch_add(n as u64, Ordering::Relaxed);
        if client_writer.write_all(&buf[..n]).await.is_err() {
            break;
        }
    }
    Ok(())
}

async fn handle_http_conn(
    stream: TcpStream,
    app: AppHandle,
    state: MediaProxyState,
) -> Result<(), String> {
    let (reader, mut writer) = stream.into_split();
    let mut buf_reader = BufReader::new(reader);
    let mut req_line = String::new();
    if buf_reader.read_line(&mut req_line).await.map_err(|e| e.to_string())? == 0 {
        return Ok(());
    }
    let parts: Vec<&str> = req_line.split_whitespace().collect();
    if parts.len() < 2 {
        return Ok(());
    }
    let method = parts[0];
    let target = parts[1];

    let mut range_header: Option<String> = None;
    loop {
        let mut line = String::new();
        let n = buf_reader.read_line(&mut line).await.map_err(|e| e.to_string())?;
        if n == 0 || line == "\r\n" || line == "\n" {
            break;
        }
        let lower = line.to_ascii_lowercase();
        if let Some(rest) = lower.strip_prefix("range:") {
            range_header = Some(rest.trim().to_string());
        }
    }

    let (path_part, query_part) = target.split_once('?').unwrap_or((target, ""));
    let sid = path_part.strip_prefix("/stream/").unwrap_or("");
    let req_token = query_part
        .split('&')
        .find_map(|kv| kv.strip_prefix("token="))
        .unwrap_or("");

    let session = {
        let guard = state.inner.lock().await;
        if req_token != guard.token {
            let _ = writer
                .write_all(b"HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
            return Ok(());
        }
        guard.sessions.get(sid).cloned()
    };

    let Some(sess) = session else {
        let _ = writer
            .write_all(b"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    };

    sess.counters.requests.fetch_add(1, Ordering::Relaxed);

    // Direct zero-Base64 binary HTTP Range passthrough for Wi-Fi LAN & USB
    if let (Some(addr), Some(d_token)) = (&sess.direct_addr, &sess.direct_token) {
        if let Err(err) = pipe_direct_http(
            addr,
            d_token,
            method,
            range_header.as_deref(),
            &mut writer,
            &sess.counters,
        )
        .await
        {
            eprintln!("[MEDIA_PROXY] direct passthrough error addr={} err={}", addr, err);
            let _ = writer
                .write_all(b"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
                .await;
        }
        return Ok(());
    }

    let total = sess.total_bytes;
    if method == "HEAD" {
        let hdr = format!(
            "HTTP/1.1 200 OK\r\nAccept-Ranges: bytes\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            sess.mime_type, total
        );
        let _ = writer.write_all(hdr.as_bytes()).await;
        return Ok(());
    }

    if total == 0 {
        let _ = writer
            .write_all(b"HTTP/1.1 200 OK\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
            .await;
        return Ok(());
    }

    let (start, req_end) = if let Some(rh) = range_header {
        if let Some(spec) = rh.strip_prefix("bytes=") {
            let (s_str, e_str) = spec.split_once('-').unwrap_or((spec, ""));
            let start = s_str.trim().parse::<u64>().unwrap_or(0).min(total - 1);
            let end = if e_str.trim().is_empty() {
                (start + MAX_CHUNK_BYTES as u64 - 1).min(total - 1)
            } else {
                e_str
                    .trim()
                    .parse::<u64>()
                    .unwrap_or(total - 1)
                    .min(start + MAX_CHUNK_BYTES as u64 - 1)
                    .min(total - 1)
            };
            (start, Some(end))
        } else {
            (0, None)
        }
    } else {
        (0, None)
    };

    if let Some(end) = req_end {
        let len = (end - start + 1) as usize;
        match fetch_chunk(&app, &state, sid, &sess.path, start, len).await {
            Ok(reply) if reply.ok => {
                let actual_total = if reply.total_bytes > 0 { reply.total_bytes } else { total };
                let actual_len = reply.data.len();
                let actual_end = start + (actual_len as u64).saturating_sub(1);
                let mime = if reply.mime_type.is_empty() {
                    &sess.mime_type
                } else {
                    &reply.mime_type
                };
                sess.counters.bytes_sent.fetch_add(actual_len as u64, Ordering::Relaxed);
                let hdr = format!(
                    "HTTP/1.1 206 Partial Content\r\nAccept-Ranges: bytes\r\nContent-Range: bytes {}-{}/{}\r\nContent-Length: {}\r\nContent-Type: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
                    start, actual_end, actual_total, actual_len, mime
                );
                let _ = writer.write_all(hdr.as_bytes()).await;
                let _ = writer.write_all(&reply.data).await;
            }
            Ok(reply) => {
                let msg = reply.error.unwrap_or_else(|| "Stream error".to_string());
                let hdr = format!(
                    "HTTP/1.1 502 Bad Gateway\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    msg.len(),
                    msg
                );
                let _ = writer.write_all(hdr.as_bytes()).await;
            }
            Err(e) => {
                let hdr = format!(
                    "HTTP/1.1 504 Gateway Timeout\r\nContent-Length: {}\r\nConnection: close\r\n\r\n{}",
                    e.len(),
                    e
                );
                let _ = writer.write_all(hdr.as_bytes()).await;
            }
        }
    } else {
        let hdr = format!(
            "HTTP/1.1 200 OK\r\nAccept-Ranges: bytes\r\nContent-Type: {}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",
            sess.mime_type, total
        );
        if writer.write_all(hdr.as_bytes()).await.is_err() {
            return Ok(());
        }
        let mut offset = 0u64;
        while offset < total {
            {
                let guard = state.inner.lock().await;
                if !guard.sessions.contains_key(sid) {
                    break;
                }
            }
            let len = MAX_CHUNK_BYTES.min((total - offset) as usize);
            match fetch_chunk(&app, &state, sid, &sess.path, offset, len).await {
                Ok(reply) if reply.ok && !reply.data.is_empty() => {
                    offset += reply.data.len() as u64;
                    sess.counters.bytes_sent.fetch_add(reply.data.len() as u64, Ordering::Relaxed);
                    if writer.write_all(&reply.data).await.is_err() {
                        break;
                    }
                }
                _ => break,
            }
        }
    }
    Ok(())
}

#[tauri::command]
pub async fn media_proxy_open(
    app: AppHandle,
    state: State<'_, MediaProxyState>,
    path: String,
    mime_type: String,
    total_bytes: u64,
    direct_addr: Option<String>,
    direct_token: Option<String>,
) -> Result<MediaProxyOpenResult, String> {
    let (port, token) = ensure_server_started(&app, &state).await?;
    let session_id = Uuid::new_v4().to_string();
    {
        let mut guard = state.inner.lock().await;
        guard.sessions.insert(
            session_id.clone(),
            StreamSession {
                path,
                mime_type,
                total_bytes,
                direct_addr,
                direct_token,
                counters: SessionCounters::new(),
            },
        );
    }
    let url = format!("http://127.0.0.1:{}/stream/{}?token={}", port, session_id, token);
    Ok(MediaProxyOpenResult { session_id, url })
}

#[tauri::command]
pub async fn media_proxy_stats(
    state: State<'_, MediaProxyState>,
    session_id: String,
) -> Result<MediaProxyStatsResult, String> {
    let guard = state.inner.lock().await;
    let sess = guard
        .sessions
        .get(&session_id)
        .ok_or_else(|| "Session not found".to_string())?;
    let bytes = sess.counters.bytes_sent.load(Ordering::Relaxed);
    let requests = sess.counters.requests.load(Ordering::Relaxed);
    let ttfb_ms = sess.counters.ttfb_ms.load(Ordering::Relaxed);
    let elapsed_ms = sess.counters.started_at.elapsed().as_millis().max(100) as u64;
    let rate_bps = (bytes * 1000) / elapsed_ms;
    Ok(MediaProxyStatsResult {
        bytes_received: bytes,
        requests,
        ttfb_ms,
        rate_bps,
        direct: sess.direct_addr.is_some(),
    })
}

#[tauri::command]
pub async fn media_proxy_close(
    state: State<'_, MediaProxyState>,
    session_id: String,
) -> Result<(), String> {
    let mut guard = state.inner.lock().await;
    guard.sessions.remove(&session_id);
    Ok(())
}

#[tauri::command]
pub async fn media_proxy_fulfill(
    state: State<'_, MediaProxyState>,
    req_id: String,
    data_b64: String,
    total_bytes: u64,
    mime_type: String,
    ok: bool,
    error: Option<String>,
) -> Result<(), String> {
    let tx = {
        let mut guard = state.inner.lock().await;
        guard.pending.remove(&req_id)
    };
    if let Some(sender) = tx {
        let data = if ok && !data_b64.is_empty() {
            B64.decode(data_b64.as_bytes()).unwrap_or_default()
        } else {
            Vec::new()
        };
        let _ = sender.send(ChunkReply {
            ok,
            data,
            total_bytes,
            mime_type,
            error,
        });
    }
    Ok(())
}
