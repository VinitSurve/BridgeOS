use arboard::Clipboard;
use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use sha2::{Digest, Sha256};
use std::fs::{self, OpenOptions};
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::PathBuf;

pub fn read_clipboard_text() -> Result<String, String> {
    let mut cb = Clipboard::new().map_err(|e| format!("Clipboard init failed: {e}"))?;
    cb.get_text().map_err(|e| format!("Clipboard read failed: {e}"))
}

pub fn write_clipboard_text(text: &str) -> Result<(), String> {
    let mut cb = Clipboard::new().map_err(|e| format!("Clipboard init failed: {e}"))?;
    cb.set_text(text.to_string())
        .map_err(|e| format!("Clipboard write failed: {e}"))
}

pub fn compute_file_sha256(path: &str) -> Result<(String, u64), String> {
    let mut file = fs::File::open(path).map_err(|e| format!("Open file failed: {e}"))?;
    let meta = file.metadata().map_err(|e| format!("Metadata failed: {e}"))?;
    let mut hasher = Sha256::new();
    let mut buf = [0u8; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|e| format!("Read failed: {e}"))?;
        if n == 0 {
            break;
        }
        hasher.update(&buf[..n]);
    }
    Ok((hex::encode(hasher.finalize()), meta.len()))
}

pub fn read_file_chunk_b64(path: &str, offset: u64, chunk_size: usize) -> Result<String, String> {
    let clamped = chunk_size.clamp(1024, 262_144);
    let mut file = fs::File::open(path).map_err(|e| format!("Open upload file failed: {e}"))?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("Seek failed: {e}"))?;
    let mut buf = vec![0u8; clamped];
    let n = file.read(&mut buf).map_err(|e| format!("Read chunk failed: {e}"))?;
    Ok(B64.encode(&buf[..n]))
}

pub fn write_download_chunk_b64(
    dest_dir: &str,
    file_name: &str,
    offset: u64,
    data_b64: &str,
    truncate_first: bool,
) -> Result<String, String> {
    let safe_name = PathBuf::from(file_name)
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Invalid destination file name".to_string())?
        .to_string();
    let dir = PathBuf::from(dest_dir);
    fs::create_dir_all(&dir).map_err(|e| format!("Create download dir failed: {e}"))?;
    let full_path = dir.join(&safe_name);
    let bytes = B64
        .decode(data_b64)
        .map_err(|e| format!("Decode chunk base64 failed: {e}"))?;

    let mut file = OpenOptions::new()
        .create(true)
        .write(true)
        .truncate(truncate_first)
        .open(&full_path)
        .map_err(|e| format!("Open download target failed: {e}"))?;
    file.seek(SeekFrom::Start(offset))
        .map_err(|e| format!("Seek download target failed: {e}"))?;
    file.write_all(&bytes)
        .map_err(|e| format!("Write chunk failed: {e}"))?;
    Ok(full_path.to_string_lossy().to_string())
}
