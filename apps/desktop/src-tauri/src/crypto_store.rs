use base64::{engine::general_purpose::STANDARD as B64, Engine as _};
use p256::ecdsa::signature::Signer;
use p256::ecdsa::{Signature, SigningKey, VerifyingKey};
use p256::pkcs8::{DecodePrivateKey, EncodePrivateKey, EncodePublicKey, LineEnding};
use rand::rngs::OsRng;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::fs;
use std::path::PathBuf;
use uuid::Uuid;

const KEYRING_SERVICE: &str = "dev.bridgeos.desktop";
const KEYRING_ACCOUNT: &str = "identity_pkcs8_b64";

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DeviceIdentity {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub model: String,
    pub os_version: String,
    pub app_version: String,
    pub public_key_spki_b64: String,
    pub fingerprint: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PairedDeviceRecord {
    pub device_id: String,
    pub device_name: String,
    pub platform: String,
    pub model: String,
    pub os_version: String,
    pub public_key_spki_b64: String,
    pub fingerprint: String,
    pub paired_at: i64,
    pub last_seen_at: i64,
    pub revoked: bool,
    pub preferred_transport: Option<String>,
    pub last_known_lan_host: Option<String>,
    pub last_known_lan_port: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AuditLogEntry {
    pub id: String,
    pub timestamp: i64,
    pub event_type: String,
    pub device_id: Option<String>,
    pub transport: Option<String>,
    pub outcome: String,
    pub summary: String,
}

pub struct IdentityManager {
    pub identity: DeviceIdentity,
    signing_key: SigningKey,
    data_dir: PathBuf,
    paired_devices: HashMap<String, PairedDeviceRecord>,
    audit_logs: Vec<AuditLogEntry>,
}

impl IdentityManager {
    pub fn load_or_create(data_dir: PathBuf) -> Result<Self, String> {
        fs::create_dir_all(&data_dir).map_err(|e| format!("create data dir failed: {e}"))?;
        let device_id_path = data_dir.join("device_id.txt");
        let fallback_key_path = data_dir.join("identity_fallback.pkcs8");

        let device_id = if device_id_path.exists() {
            fs::read_to_string(&device_id_path)
                .map_err(|e| format!("read device_id: {e}"))?
                .trim()
                .to_string()
        } else {
            let id = format!("mac-{}", Uuid::new_v4());
            fs::write(&device_id_path, &id).map_err(|e| format!("write device_id: {e}"))?;
            id
        };

        let signing_key = Self::load_or_generate_signing_key(&fallback_key_path)?;
        let verifying_key = VerifyingKey::from(&signing_key);
        let spki_der = verifying_key
            .to_public_key_der()
            .map_err(|e| format!("encode spki: {e}"))?;
        let public_key_spki_b64 = B64.encode(spki_der.as_bytes());
        let fingerprint = compute_fingerprint(spki_der.as_bytes());

        let host_name = hostname();
        let os_version = macos_version();
        let model = mac_model();

        let identity = DeviceIdentity {
            device_id,
            device_name: host_name,
            platform: "macos".to_string(),
            model,
            os_version,
            app_version: env!("CARGO_PKG_VERSION").to_string(),
            public_key_spki_b64,
            fingerprint,
        };

        let paired_path = data_dir.join("paired_devices.json");
        let paired_devices = if paired_path.exists() {
            let raw = fs::read_to_string(&paired_path).unwrap_or_default();
            serde_json::from_str::<Vec<PairedDeviceRecord>>(&raw)
                .unwrap_or_default()
                .into_iter()
                .map(|d| (d.device_id.clone(), d))
                .collect()
        } else {
            HashMap::new()
        };

        let audit_path = data_dir.join("audit_logs.json");
        let audit_logs = if audit_path.exists() {
            let raw = fs::read_to_string(&audit_path).unwrap_or_default();
            serde_json::from_str::<Vec<AuditLogEntry>>(&raw).unwrap_or_default()
        } else {
            Vec::new()
        };

        Ok(Self {
            identity,
            signing_key,
            data_dir,
            paired_devices,
            audit_logs,
        })
    }

    fn load_or_generate_signing_key(fallback_path: &PathBuf) -> Result<SigningKey, String> {
        if fallback_path.exists() {
            if let Ok(raw) = fs::read_to_string(fallback_path) {
                if let Ok(der) = B64.decode(raw.trim()) {
                    if let Ok(sk) = SigningKey::from_pkcs8_der(&der) {
                        return Ok(sk);
                    }
                }
            }
        }

        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
            if let Ok(b64) = entry.get_password() {
                if let Ok(der) = B64.decode(b64.trim()) {
                    if let Ok(sk) = SigningKey::from_pkcs8_der(&der) {
                        return Ok(sk);
                    }
                }
            }
        }

        let sk = SigningKey::random(&mut OsRng);
        let pkcs8_der = sk
            .to_pkcs8_der()
            .map_err(|e| format!("encode pkcs8: {e}"))?;
        let b64 = B64.encode(pkcs8_der.as_bytes());

        let mut stored_in_keychain = false;
        if let Ok(entry) = keyring::Entry::new(KEYRING_SERVICE, KEYRING_ACCOUNT) {
            if entry.set_password(&b64).is_ok() {
                stored_in_keychain = true;
            }
        }
        if !stored_in_keychain {
            fs::write(fallback_path, &b64).map_err(|e| format!("save fallback key: {e}"))?;
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                let _ = fs::set_permissions(fallback_path, fs::Permissions::from_mode(0o600));
            }
        }
        let _ = LineEnding::LF;
        Ok(sk)
    }

    pub fn sign_bytes(&self, data: &[u8]) -> String {
        let sig: Signature = self.signing_key.sign(data);
        // IEEE P1363 raw 64-byte r||s signature matching WebCrypto ECDSA P-256
        B64.encode(sig.to_bytes())
    }

    pub fn list_paired_devices(&self) -> Vec<PairedDeviceRecord> {
        let mut list: Vec<_> = self.paired_devices.values().cloned().collect();
        list.sort_by(|a, b| b.last_seen_at.cmp(&a.last_seen_at));
        list
    }

    pub fn upsert_paired_device(&mut self, record: PairedDeviceRecord) -> Result<(), String> {
        self.paired_devices.insert(record.device_id.clone(), record);
        self.persist_paired_devices()
    }

    pub fn revoke_device(&mut self, device_id: &str) -> Result<bool, String> {
        if let Some(dev) = self.paired_devices.get_mut(device_id) {
            dev.revoked = true;
            self.persist_paired_devices()?;
            self.append_audit(AuditLogEntry {
                id: Uuid::new_v4().to_string(),
                timestamp: chrono::Utc::now().timestamp_millis(),
                event_type: "device_revoked".to_string(),
                device_id: Some(device_id.to_string()),
                transport: None,
                outcome: "allow".to_string(),
                summary: format!("Revoked trust for device {device_id}"),
            });
            return Ok(true);
        }
        Ok(false)
    }

    pub fn is_trusted_device(&self, device_id: &str, pub_key_spki_b64: &str) -> bool {
        match self.paired_devices.get(device_id) {
            Some(dev) => !dev.revoked && dev.public_key_spki_b64 == pub_key_spki_b64,
            None => false,
        }
    }

    pub fn revoked_ids(&self) -> HashSet<String> {
        self.paired_devices
            .values()
            .filter(|d| d.revoked)
            .map(|d| d.device_id.clone())
            .collect()
    }

    pub fn append_audit(&mut self, entry: AuditLogEntry) {
        self.audit_logs.push(entry);
        if self.audit_logs.len() > 500 {
            let drain_count = self.audit_logs.len() - 500;
            self.audit_logs.drain(0..drain_count);
        }
        let _ = fs::write(
            self.data_dir.join("audit_logs.json"),
            serde_json::to_string_pretty(&self.audit_logs).unwrap_or_default(),
        );
    }

    pub fn get_audit_logs(&self) -> Vec<AuditLogEntry> {
        let mut logs = self.audit_logs.clone();
        logs.reverse();
        logs
    }

    fn persist_paired_devices(&self) -> Result<(), String> {
        let list: Vec<_> = self.paired_devices.values().cloned().collect();
        let json = serde_json::to_string_pretty(&list).map_err(|e| format!("serialize paired: {e}"))?;
        fs::write(self.data_dir.join("paired_devices.json"), json)
            .map_err(|e| format!("write paired_devices: {e}"))
    }
}

pub fn compute_fingerprint(spki_der: &[u8]) -> String {
    let mut hasher = Sha256::new();
    hasher.update(spki_der);
    let digest = hasher.finalize();
    digest[..16]
        .iter()
        .map(|b| format!("{b:02X}"))
        .collect::<Vec<_>>()
        .join(":")
}

fn hostname() -> String {
    std::process::Command::new("scutil")
        .args(["--get", "ComputerName"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Mac".to_string())
}

fn macos_version() -> String {
    std::process::Command::new("sw_vers")
        .arg("-productVersion")
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| format!("macOS {}", s.trim()))
        .unwrap_or_else(|| "macOS".to_string())
}

fn mac_model() -> String {
    std::process::Command::new("sysctl")
        .args(["-n", "hw.model"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| "Apple Silicon Mac".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    use p256::ecdsa::signature::Verifier;

    #[test]
    fn generates_and_verifies_ecdsa_p256_identity() {
        let tmp = std::env::temp_dir().join(format!("bridgeos-test-{}", Uuid::new_v4()));
        let mut mgr = IdentityManager::load_or_create(tmp.clone()).expect("load identity");
        assert!(mgr.identity.fingerprint.contains(':'));
        let sig_b64 = mgr.sign_bytes(b"BridgeOS test message");
        let sig_bytes = B64.decode(sig_b64).expect("decode sig");
        let sig = Signature::from_slice(&sig_bytes).expect("parse sig");
        let vk = VerifyingKey::from(&mgr.signing_key);
        assert!(vk.verify(b"BridgeOS test message", &sig).is_ok());

        let dev = PairedDeviceRecord {
            device_id: "android-1".to_string(),
            device_name: "Redmi 10 Prime".to_string(),
            platform: "android".to_string(),
            model: "22011119TI".to_string(),
            os_version: "Android 13".to_string(),
            public_key_spki_b64: "pub123".to_string(),
            fingerprint: "AA:BB".to_string(),
            paired_at: 1,
            last_seen_at: 2,
            revoked: false,
            preferred_transport: Some("usb".to_string()),
            last_known_lan_host: None,
            last_known_lan_port: None,
        };
        mgr.upsert_paired_device(dev).expect("upsert");
        assert!(mgr.is_trusted_device("android-1", "pub123"));
        assert!(mgr.revoke_device("android-1").expect("revoke"));
        assert!(!mgr.is_trusted_device("android-1", "pub123"));
        let _ = fs::remove_dir_all(tmp);
    }
}
