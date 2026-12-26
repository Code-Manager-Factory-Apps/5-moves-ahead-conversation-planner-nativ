use base64::{engine::general_purpose::URL_SAFE_NO_PAD, Engine as _};
use chacha20poly1305::{
    aead::{Aead, KeyInit, Payload},
    ChaCha20Poly1305, Key, Nonce,
};
use rand::{rngs::OsRng, RngCore};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};
use std::net::SocketAddr;
use std::sync::Arc;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::net::{TcpListener, TcpStream, UdpSocket};
use tokio::sync::{watch, RwLock};
use tokio::time::{self, Duration};

const MAX_FRAME_BYTES: usize = 16 * 1024 * 1024; // 16 MiB cap to prevent OOM
const DEFAULT_DISCOVERY_PORT: u16 = 45888;
const ROOM_ALPHABET: &[u8] = b"23456789ABCDEFGHJKMNPQRSTUVWXYZ";

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EncryptedEnvelope {
    pub version: u8,
    pub nonce_b64: String,
    pub ciphertext_b64: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncMessage {
    pub sender_device_id: String,
    pub sender_name: String,
    pub room_code: String,
    pub bundle_json: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveryBeacon {
    pub app: String,
    pub version: u8,
    pub room_hash: String,
    pub tcp_port: u16,
    pub device_id: String,
    pub device_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiscoveredPeer {
    pub device_id: String,
    pub device_name: String,
    pub addr: String,
    pub tcp_port: u16,
    pub last_seen_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RoomCredentials {
    pub room_code: String,
    pub room_secret: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StartP2pSessionInput {
    pub room_code: String,
    pub room_secret: String,
    pub device_id: String,
    pub device_name: String,
    pub bundle_json: String,
    #[serde(default)]
    pub bind_addr: Option<String>,
    #[serde(default)]
    pub discovery_port: Option<u16>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P2pSessionInfo {
    pub room_code: String,
    pub tcp_port: u16,
    pub lan_addr: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyncResponse {
    pub remote_bundle_json: String,
    pub peer_device_id: String,
    pub peer_device_name: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReceivedSyncPayload {
    pub sender_device_id: String,
    pub sender_name: String,
    pub room_code: String,
    pub bundle_json: String,
}

struct ActiveSession {
    room_code: String,
    room_key: [u8; 32],
    device_id: String,
    device_name: String,
    local_bundle_json: String,
    shutdown_tx: watch::Sender<bool>,
}

impl Drop for ActiveSession {
    fn drop(&mut self) {
        // Zeroize key material on drop
        self.room_key.fill(0);
    }
}

#[derive(Default)]
struct P2pInner {
    session: Option<ActiveSession>,
    discovered_peers: HashMap<String, DiscoveredPeer>,
    received_bundles: Vec<ReceivedSyncPayload>,
    revoked_rooms: HashSet<String>,
}

#[derive(Clone, Default)]
pub struct P2pManager {
    inner: Arc<RwLock<P2pInner>>,
}

pub fn normalize_room_code(code: &str) -> String {
    code.trim()
        .to_uppercase()
        .chars()
        .filter(|c| !c.is_whitespace() && *c != '-')
        .collect()
}

pub fn generate_ephemeral_secret_b64() -> String {
    let mut secret = [0u8; 32];
    OsRng.fill_bytes(&mut secret);
    URL_SAFE_NO_PAD.encode(secret)
}

pub fn generate_room_code() -> String {
    let mut buf = [0u8; 6];
    OsRng.fill_bytes(&mut buf);
    let raw: String = buf
        .iter()
        .map(|b| ROOM_ALPHABET[(*b as usize) % ROOM_ALPHABET.len()] as char)
        .collect();
    format!("{}-{}", &raw[..3], &raw[3..])
}

/// Derive a 256-bit ChaCha20-Poly1305 key from the room code and shared secret.
pub fn derive_room_key(room_code: &str, room_secret: &str) -> [u8; 32] {
    let norm = normalize_room_code(room_code);
    let mut hasher = Sha256::new();
    hasher.update(b"five-moves-ahead:p2p:v1:");
    hasher.update(norm.as_bytes());
    hasher.update(b":");
    hasher.update(room_secret.as_bytes());
    let digest = hasher.finalize();
    let mut key = [0u8; 32];
    key.copy_from_slice(&digest);
    key
}

/// Privacy-preserving room identifier hash for UDP discovery beacons (never exposes room_secret).
pub fn hash_room_code(room_code: &str) -> String {
    let norm = normalize_room_code(room_code);
    let mut hasher = Sha256::new();
    hasher.update(b"five-moves-ahead:beacon:v1:");
    hasher.update(norm.as_bytes());
    let digest = hasher.finalize();
    URL_SAFE_NO_PAD.encode(&digest[..16])
}

pub fn seal_payload(
    room_key: &[u8; 32],
    aad: &[u8],
    plaintext: &[u8],
) -> Result<EncryptedEnvelope, String> {
    let cipher = ChaCha20Poly1305::new(Key::from_slice(room_key));
    let mut nonce_bytes = [0u8; 12];
    OsRng.fill_bytes(&mut nonce_bytes);
    let nonce = Nonce::from_slice(&nonce_bytes);

    let ciphertext = cipher
        .encrypt(nonce, Payload { msg: plaintext, aad })
        .map_err(|_| "AEAD encryption failed".to_string())?;

    Ok(EncryptedEnvelope {
        version: 1,
        nonce_b64: URL_SAFE_NO_PAD.encode(nonce_bytes),
        ciphertext_b64: URL_SAFE_NO_PAD.encode(ciphertext),
    })
}

pub fn open_payload(
    room_key: &[u8; 32],
    aad: &[u8],
    envelope: &EncryptedEnvelope,
) -> Result<Vec<u8>, String> {
    if envelope.version != 1 {
        return Err(format!("Unsupported envelope version: {}", envelope.version));
    }
    let nonce_bytes = URL_SAFE_NO_PAD
        .decode(&envelope.nonce_b64)
        .map_err(|_| "Invalid nonce encoding".to_string())?;
    if nonce_bytes.len() != 12 {
        return Err("Invalid nonce length".to_string());
    }
    let ciphertext = URL_SAFE_NO_PAD
        .decode(&envelope.ciphertext_b64)
        .map_err(|_| "Invalid ciphertext encoding".to_string())?;

    let cipher = ChaCha20Poly1305::new(Key::from_slice(room_key));
    cipher
        .decrypt(
            Nonce::from_slice(&nonce_bytes),
            Payload {
                msg: &ciphertext,
                aad,
            },
        )
        .map_err(|_| "AEAD authentication failed (wrong key or tampered data)".to_string())
}

async fn write_frame(stream: &mut TcpStream, envelope: &EncryptedEnvelope) -> Result<(), String> {
    let bytes = serde_json::to_vec(envelope).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_FRAME_BYTES {
        return Err("Frame exceeds maximum allowed size".to_string());
    }
    let len = (bytes.len() as u32).to_be_bytes();
    stream.write_all(&len).await.map_err(|e| e.to_string())?;
    stream.write_all(&bytes).await.map_err(|e| e.to_string())?;
    stream.flush().await.map_err(|e| e.to_string())?;
    Ok(())
}

async fn read_frame(stream: &mut TcpStream) -> Result<EncryptedEnvelope, String> {
    let mut len_buf = [0u8; 4];
    stream.read_exact(&mut len_buf).await.map_err(|e| e.to_string())?;
    let len = u32::from_be_bytes(len_buf) as usize;
    if len == 0 || len > MAX_FRAME_BYTES {
        return Err(format!("Invalid frame length: {}", len));
    }
    let mut payload = vec![0u8; len];
    stream
        .read_exact(&mut payload)
        .await
        .map_err(|e| e.to_string())?;
    serde_json::from_slice(&payload).map_err(|e| e.to_string())
}

fn current_epoch_ms() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn detect_local_ip() -> String {
    if let Ok(sock) = std::net::UdpSocket::bind("0.0.0.0:0") {
        if sock.connect("192.0.2.1:80").is_ok() {
            if let Ok(addr) = sock.local_addr() {
                return addr.ip().to_string();
            }
        }
    }
    "127.0.0.1".to_string()
}

impl P2pManager {
    pub fn new() -> Self {
        Self::default()
    }

    pub async fn start_session(&self, input: StartP2pSessionInput) -> Result<P2pSessionInfo, String> {
        let norm_room = normalize_room_code(&input.room_code);
        if norm_room.is_empty() || input.room_secret.is_empty() {
            return Err("Room code and room secret must be non-empty".to_string());
        }

        // Stop any existing session and check revocation
        {
            let mut guard = self.inner.write().await;
            if guard.revoked_rooms.contains(&norm_room) {
                return Err("Room has been revoked and cannot be restarted".to_string());
            }
            if let Some(prev) = guard.session.take() {
                let _ = prev.shutdown_tx.send(true);
            }
            guard.discovered_peers.clear();
        }

        let bind_addr = input.bind_addr.as_deref().unwrap_or("0.0.0.0:0");
        let listener = TcpListener::bind(bind_addr)
            .await
            .map_err(|e| format!("Failed to bind TCP sync listener: {e}"))?;
        let local_port = listener.local_addr().map_err(|e| e.to_string())?.port();

        let room_key = derive_room_key(&norm_room, &input.room_secret);
        let (shutdown_tx, shutdown_rx) = watch::channel(false);

        {
            let mut guard = self.inner.write().await;
            guard.session = Some(ActiveSession {
                room_code: norm_room.clone(),
                room_key,
                device_id: input.device_id.clone(),
                device_name: input.device_name.clone(),
                local_bundle_json: input.bundle_json,
                shutdown_tx,
            });
        }

        // Spawn TCP accept loop
        let manager_tcp = self.clone();
        let mut tcp_shutdown = shutdown_rx.clone();
        tokio::spawn(async move {
            loop {
                tokio::select! {
                    _ = tcp_shutdown.changed() => {
                        if *tcp_shutdown.borrow() {
                            break;
                        }
                    }
                    accept_res = listener.accept() => {
                        match accept_res {
                            Ok((mut stream, _peer_addr)) => {
                                let mgr = manager_tcp.clone();
                                tokio::spawn(async move {
                                    let _ = mgr.handle_incoming_tcp(&mut stream).await;
                                });
                            }
                            Err(_) => break,
                        }
                    }
                }
            }
        });

        // Spawn UDP discovery beacon broadcaster & listener (best-effort)
        let discovery_port = input.discovery_port.unwrap_or(DEFAULT_DISCOVERY_PORT);
        let manager_udp = self.clone();
        let mut udp_shutdown = shutdown_rx;
        let beacon_room_hash = hash_room_code(&norm_room);
        let beacon_device_id = input.device_id;
        let beacon_device_name = input.device_name;
        tokio::spawn(async move {
            let bind_udp = format!("0.0.0.0:{discovery_port}");
            let Ok(sock) = UdpSocket::bind(&bind_udp).await else {
                return;
            };
            let _ = sock.set_broadcast(true);
            let beacon = DiscoveryBeacon {
                app: "five-moves-ahead".to_string(),
                version: 1,
                room_hash: beacon_room_hash.clone(),
                tcp_port: local_port,
                device_id: beacon_device_id.clone(),
                device_name: beacon_device_name,
            };
            let Ok(beacon_bytes) = serde_json::to_vec(&beacon) else {
                return;
            };
            let broadcast_target = format!("255.255.255.255:{discovery_port}");
            let mut interval = time::interval(Duration::from_secs(2));
            let mut recv_buf = [0u8; 2048];

            loop {
                tokio::select! {
                    _ = udp_shutdown.changed() => {
                        if *udp_shutdown.borrow() {
                            break;
                        }
                    }
                    _ = interval.tick() => {
                        let _ = sock.send_to(&beacon_bytes, &broadcast_target).await;
                    }
                    recv_res = sock.recv_from(&mut recv_buf) => {
                        if let Ok((len, src)) = recv_res {
                            if let Ok(parsed) = serde_json::from_slice::<DiscoveryBeacon>(&recv_buf[..len]) {
                                if parsed.app == "five-moves-ahead"
                                    && parsed.version == 1
                                    && parsed.room_hash == beacon_room_hash
                                    && parsed.device_id != beacon_device_id
                                {
                                    let peer_addr = format!("{}:{}", src.ip(), parsed.tcp_port);
                                    let mut guard = manager_udp.inner.write().await;
                                    guard.discovered_peers.insert(
                                        parsed.device_id.clone(),
                                        DiscoveredPeer {
                                            device_id: parsed.device_id,
                                            device_name: parsed.device_name,
                                            addr: peer_addr,
                                            tcp_port: parsed.tcp_port,
                                            last_seen_ms: current_epoch_ms(),
                                        },
                                    );
                                }
                            }
                        }
                    }
                }
            }
        });

        let ip = if bind_addr.starts_with("127.0.0.1") {
            "127.0.0.1".to_string()
        } else {
            detect_local_ip()
        };

        Ok(P2pSessionInfo {
            room_code: norm_room,
            tcp_port: local_port,
            lan_addr: format!("{ip}:{local_port}"),
        })
    }

    async fn handle_incoming_tcp(&self, stream: &mut TcpStream) -> Result<(), String> {
        let envelope = read_frame(stream).await?;

        let (room_code, room_key, reply_msg) = {
            let guard = self.inner.read().await;
            let Some(session) = guard.session.as_ref() else {
                return Err("No active P2P session".to_string());
            };
            if guard.revoked_rooms.contains(&session.room_code) {
                return Err("Room has been revoked".to_string());
            }
            let reply = SyncMessage {
                sender_device_id: session.device_id.clone(),
                sender_name: session.device_name.clone(),
                room_code: session.room_code.clone(),
                bundle_json: session.local_bundle_json.clone(),
            };
            (session.room_code.clone(), session.room_key, reply)
        };

        let plaintext = open_payload(&room_key, room_code.as_bytes(), &envelope)?;
        let incoming: SyncMessage =
            serde_json::from_slice(&plaintext).map_err(|e| format!("Invalid sync message: {e}"))?;
        if normalize_room_code(&incoming.room_code) != room_code {
            return Err("Mismatched room code in sync payload".to_string());
        }

        {
            let mut guard = self.inner.write().await;
            guard.received_bundles.push(ReceivedSyncPayload {
                sender_device_id: incoming.sender_device_id,
                sender_name: incoming.sender_name,
                room_code: incoming.room_code,
                bundle_json: incoming.bundle_json,
            });
        }

        let reply_bytes = serde_json::to_vec(&reply_msg).map_err(|e| e.to_string())?;
        let reply_env = seal_payload(&room_key, room_code.as_bytes(), &reply_bytes)?;
        write_frame(stream, &reply_env).await?;
        Ok(())
    }

    pub async fn stop_session(&self) -> Result<(), String> {
        let mut guard = self.inner.write().await;
        if let Some(session) = guard.session.take() {
            let _ = session.shutdown_tx.send(true);
        }
        guard.discovered_peers.clear();
        Ok(())
    }

    pub async fn update_local_bundle(&self, bundle_json: String) -> Result<(), String> {
        let mut guard = self.inner.write().await;
        let Some(session) = guard.session.as_mut() else {
            return Err("No active P2P session".to_string());
        };
        session.local_bundle_json = bundle_json;
        Ok(())
    }

    pub async fn get_discovered_peers(&self) -> Vec<DiscoveredPeer> {
        let guard = self.inner.read().await;
        guard.discovered_peers.values().cloned().collect()
    }

    pub async fn poll_received_bundles(&self) -> Vec<ReceivedSyncPayload> {
        let mut guard = self.inner.write().await;
        std::mem::take(&mut guard.received_bundles)
    }

    pub async fn revoke_room(&self, room_code: &str) -> Result<(), String> {
        let norm = normalize_room_code(room_code);
        let mut guard = self.inner.write().await;
        guard.revoked_rooms.insert(norm.clone());
        if let Some(active) = guard.session.as_ref() {
            if active.room_code == norm {
                let session = guard.session.take().expect("checked above");
                let _ = session.shutdown_tx.send(true);
            }
        }
        Ok(())
    }

    pub async fn sync_with_peer(
        &self,
        peer_addr: &str,
        room_code: &str,
        room_secret: &str,
        bundle_json: String,
    ) -> Result<SyncResponse, String> {
        let norm_room = normalize_room_code(room_code);
        let (device_id, device_name) = {
            let guard = self.inner.read().await;
            if guard.revoked_rooms.contains(&norm_room) {
                return Err("Room has been revoked".to_string());
            }
            if let Some(s) = guard.session.as_ref() {
                (s.device_id.clone(), s.device_name.clone())
            } else {
                ("local-peer".to_string(), "Local Device".to_string())
            }
        };

        let addr: SocketAddr = peer_addr
            .parse()
            .map_err(|_| format!("Invalid peer address: {peer_addr}"))?;
        let mut stream = TcpStream::connect(addr)
            .await
            .map_err(|e| format!("Failed to connect to peer {peer_addr}: {e}"))?;

        let key = derive_room_key(&norm_room, room_secret);
        let msg = SyncMessage {
            sender_device_id: device_id,
            sender_name: device_name,
            room_code: norm_room.clone(),
            bundle_json,
        };
        let msg_bytes = serde_json::to_vec(&msg).map_err(|e| e.to_string())?;
        let envelope = seal_payload(&key, norm_room.as_bytes(), &msg_bytes)?;
        write_frame(&mut stream, &envelope).await?;

        let reply_env = read_frame(&mut stream).await?;
        let reply_plain = open_payload(&key, norm_room.as_bytes(), &reply_env)?;
        let reply: SyncMessage =
            serde_json::from_slice(&reply_plain).map_err(|e| format!("Invalid reply: {e}"))?;

        Ok(SyncResponse {
            remote_bundle_json: reply.bundle_json,
            peer_device_id: reply.sender_device_id,
            peer_device_name: reply.sender_name,
        })
    }
}

// ---------------------------------------------------------------------------
// Tauri IPC Commands
// ---------------------------------------------------------------------------

#[tauri::command]
pub fn p2p_generate_room_credentials() -> Result<RoomCredentials, String> {
    Ok(RoomCredentials {
        room_code: generate_room_code(),
        room_secret: generate_ephemeral_secret_b64(),
    })
}

#[tauri::command]
pub async fn p2p_start_session(
    state: tauri::State<'_, P2pManager>,
    config: StartP2pSessionInput,
) -> Result<P2pSessionInfo, String> {
    state.start_session(config).await
}

#[tauri::command]
pub async fn p2p_stop_session(state: tauri::State<'_, P2pManager>) -> Result<(), String> {
    state.stop_session().await
}

#[tauri::command]
pub async fn p2p_update_local_bundle(
    state: tauri::State<'_, P2pManager>,
    bundle_json: String,
) -> Result<(), String> {
    state.update_local_bundle(bundle_json).await
}

#[tauri::command]
pub async fn p2p_get_discovered_peers(
    state: tauri::State<'_, P2pManager>,
) -> Result<Vec<DiscoveredPeer>, String> {
    Ok(state.get_discovered_peers().await)
}

#[tauri::command]
pub async fn p2p_poll_received_bundles(
    state: tauri::State<'_, P2pManager>,
) -> Result<Vec<ReceivedSyncPayload>, String> {
    Ok(state.poll_received_bundles().await)
}

#[tauri::command]
pub async fn p2p_sync_with_peer(
    state: tauri::State<'_, P2pManager>,
    peer_addr: String,
    room_code: String,
    room_secret: String,
    bundle_json: String,
) -> Result<SyncResponse, String> {
    state
        .sync_with_peer(&peer_addr, &room_code, &room_secret, bundle_json)
        .await
}

#[tauri::command]
pub async fn p2p_revoke_room(
    state: tauri::State<'_, P2pManager>,
    room_code: String,
) -> Result<(), String> {
    state.revoke_room(&room_code).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn aead_seal_open_roundtrip_and_tamper_rejection() {
        let secret = generate_ephemeral_secret_b64();
        let key = derive_room_key("ABC-234", &secret);
        let aad = b"ABC234";
        let plaintext = br#"{"plan":"Retainer Renewal"}"#;

        let env = seal_payload(&key, aad, plaintext).expect("seal should succeed");
        let decrypted = open_payload(&key, aad, &env).expect("open should succeed");
        assert_eq!(decrypted, plaintext);

        // Wrong key must fail AEAD verification
        let wrong_key = derive_room_key("ABC-234", "wrong-secret");
        assert!(open_payload(&wrong_key, aad, &env).is_err());

        // Wrong AAD (different room) must fail
        assert!(open_payload(&key, b"XYZ999", &env).is_err());

        // Tampered ciphertext must fail
        let mut tampered = env.clone();
        tampered.ciphertext_b64 = format!("A{}", &tampered.ciphertext_b64[1..]);
        assert!(open_payload(&key, aad, &tampered).is_err());
    }

    #[tokio::test]
    async fn two_peers_exchange_aead_encrypted_bundle_over_tcp() {
        let room_code = generate_room_code();
        let room_secret = generate_ephemeral_secret_b64();

        let peer_a = P2pManager::new();
        let peer_b = P2pManager::new();

        let bundle_a = r#"{"schemaVersion":1,"appId":"five-moves-ahead","records":[{"id":"plan-1","updatedAt":"2026-12-26T10:00:00Z","data":{"title":"Salary Reset"}}]}"#.to_string();
        let bundle_b = r#"{"schemaVersion":1,"appId":"five-moves-ahead","records":[{"id":"plan-2","updatedAt":"2026-12-26T10:05:00Z","data":{"title":"Vendor Contract"}}]}"#.to_string();

        let session_a = peer_a
            .start_session(StartP2pSessionInput {
                room_code: room_code.clone(),
                room_secret: room_secret.clone(),
                device_id: "device-a".to_string(),
                device_name: "Alice Phone".to_string(),
                bundle_json: bundle_a.clone(),
                bind_addr: Some("127.0.0.1:0".to_string()),
                discovery_port: Some(0),
            })
            .await
            .expect("peer_a should start");

        // Peer B syncs with Peer A using the room code + secret
        let resp = peer_b
            .sync_with_peer(&session_a.lan_addr, &room_code, &room_secret, bundle_b.clone())
            .await
            .expect("encrypted sync should succeed");

        assert_eq!(resp.peer_device_id, "device-a");
        assert_eq!(resp.remote_bundle_json, bundle_a);

        // Peer A should have received Peer B's bundle
        let received_by_a = peer_a.poll_received_bundles().await;
        assert_eq!(received_by_a.len(), 1);
        assert_eq!(received_by_a[0].bundle_json, bundle_b);

        // An unauthorized peer with a wrong secret must be rejected
        let attacker = P2pManager::new();
        let err = attacker
            .sync_with_peer(&session_a.lan_addr, &room_code, "wrong-secret", "{}".to_string())
            .await;
        assert!(err.is_err());

        peer_a.stop_session().await.unwrap();
    }

    #[tokio::test]
    async fn revoking_room_stops_session_and_blocks_sync() {
        let room_code = generate_room_code();
        let room_secret = generate_ephemeral_secret_b64();

        let peer_a = P2pManager::new();
        let session_a = peer_a
            .start_session(StartP2pSessionInput {
                room_code: room_code.clone(),
                room_secret: room_secret.clone(),
                device_id: "device-a".to_string(),
                device_name: "Alice".to_string(),
                bundle_json: "{}".to_string(),
                bind_addr: Some("127.0.0.1:0".to_string()),
                discovery_port: Some(0),
            })
            .await
            .unwrap();

        peer_a.revoke_room(&room_code).await.unwrap();

        // Attempting to sync after revocation must fail
        let res = peer_a
            .sync_with_peer(&session_a.lan_addr, &room_code, &room_secret, "{}".to_string())
            .await;
        assert!(res.is_err());
    }

    #[test]
    fn discovery_beacon_never_contains_room_secret() {
        let secret = "super-secret-passphrase-123";
        let beacon = DiscoveryBeacon {
            app: "five-moves-ahead".to_string(),
            version: 1,
            room_hash: hash_room_code("ABC-234"),
            tcp_port: 41234,
            device_id: "dev-1".to_string(),
            device_name: "Laptop".to_string(),
        };
        let json = serde_json::to_string(&beacon).unwrap();
        assert!(!json.contains(secret));
        assert!(!json.contains("ABC-234"));
    }
}
