import base64
import io
import os
import sqlite3
import hmac
from contextlib import contextmanager

import numpy as np
import soundfile as sf
import torch
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from speechbrain.inference.speaker import EncoderClassifier

SERVICE_TOKEN = os.environ.get("VOICE_SERVICE_TOKEN", "")
if len(SERVICE_TOKEN) < 32:
    raise RuntimeError("VOICE_SERVICE_TOKEN must be set to a random secret of at least 32 characters")
try:
    DB_ENCRYPTION_KEY = base64.b64decode(os.environ["VOICE_DB_ENCRYPTION_KEY"], validate=True)
    if len(DB_ENCRYPTION_KEY) != 32:
        raise ValueError("VOICE_DB_ENCRYPTION_KEY must decode to exactly 32 bytes")
except Exception as exc:
    raise RuntimeError("Set VOICE_DB_ENCRYPTION_KEY to base64 of 32 random bytes") from exc
aesgcm = AESGCM(DB_ENCRYPTION_KEY)
DB_PATH = os.getenv("VOICE_DB_PATH", "/data/voiceprints.sqlite3")
MODEL_ID = "speechbrain/spkrec-ecapa-voxceleb"
app = FastAPI(title="SPELL AI Voice Fingerprint Service", docs_url=None, redoc_url=None)
encoder = EncoderClassifier.from_hparams(source=MODEL_ID, run_opts={"device": "cpu"})

class AudioRequest(BaseModel):
    uid: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    audio_base64: str = Field(min_length=100, max_length=12_000_000)

def authorize(token: str | None):
    if not token or not hmac.compare_digest(token, SERVICE_TOKEN):
        raise HTTPException(status_code=401, detail="Unauthorized")

@contextmanager
def db():
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    con = sqlite3.connect(DB_PATH, timeout=15)
    con.execute("PRAGMA busy_timeout=15000")
    con.execute("PRAGMA journal_mode=WAL")
    try:
        con.execute("""CREATE TABLE IF NOT EXISTS voiceprints (
            uid TEXT PRIMARY KEY, embedding BLOB NOT NULL, dim INTEGER NOT NULL,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP)""")
        con.commit()
        yield con
    finally:
        con.close()

def encrypt_embedding(uid: str, embedding: np.ndarray) -> bytes:
    nonce = os.urandom(12)
    ciphertext = aesgcm.encrypt(nonce, embedding.tobytes(), uid.encode("utf-8"))
    return b"AG1" + nonce + ciphertext

def decrypt_embedding(uid: str, blob: bytes) -> np.ndarray:
    if not blob.startswith(b"AG1"):
        return np.frombuffer(blob, dtype="float32").copy()
    nonce, ciphertext = blob[3:15], blob[15:]
    plaintext = aesgcm.decrypt(nonce, ciphertext, uid.encode("utf-8"))
    return np.frombuffer(plaintext, dtype="float32").copy()

def get_embedding(encoded: str) -> np.ndarray:
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > 8 * 1024 * 1024:
            raise ValueError("audio too large")
        audio, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
        if sr < 8000 or sr > 48000:
            raise ValueError("sample rate must be between 8 kHz and 48 kHz")
        if audio.shape[1] > 2:
            raise ValueError("audio must be mono or stereo")
        if not np.isfinite(audio).all():
            raise ValueError("audio contains invalid samples")
        audio = audio.mean(axis=1)
        duration = len(audio) / float(sr)
        if duration < 3 or duration > 20:
            raise ValueError("audio duration must be 3 to 20 seconds")
        if float(np.max(np.abs(audio))) < 0.005:
            raise ValueError("audio is too quiet; record your voice clearly")
        if sr != 16000:
            import scipy.signal
            n = int(len(audio) * 16000 / sr)
            audio = scipy.signal.resample(audio, n).astype("float32")
        audio = np.ascontiguousarray(audio, dtype=np.float32)
        signal = torch.from_numpy(audio).unsqueeze(0)
        with torch.no_grad():
            emb = encoder.encode_batch(signal).squeeze().cpu().numpy().astype("float32")
        emb /= max(float(np.linalg.norm(emb)), 1e-9)
        return emb
    except Exception as exc:
        raise HTTPException(status_code=400, detail=f"Invalid audio: {str(exc)[:160]}")

@app.get("/health")
def health():
    return {"ok": True, "service": "spell-voice-fingerprint", "model": MODEL_ID}

@app.post("/enroll")
def enroll(req: AudioRequest, x_service_token: str | None = Header(default=None)):
    authorize(x_service_token)
    emb = get_embedding(req.audio_base64)
    with db() as con:
        con.execute("""INSERT INTO voiceprints(uid,embedding,dim,updated_at)
            VALUES(?,?,?,CURRENT_TIMESTAMP)
            ON CONFLICT(uid) DO UPDATE SET embedding=excluded.embedding,
            dim=excluded.dim, updated_at=CURRENT_TIMESTAMP""",
            (req.uid, encrypt_embedding(req.uid, emb), int(emb.size)))
        con.commit()
    return {"ok": True, "enrolled": True}

@app.post("/verify")
def verify(req: AudioRequest, x_service_token: str | None = Header(default=None)):
    authorize(x_service_token)
    probe = get_embedding(req.audio_base64)
    with db() as con:
        row = con.execute("SELECT embedding,dim FROM voiceprints WHERE uid=?", (req.uid,)).fetchone()
    if not row:
        raise HTTPException(status_code=404, detail="Voiceprint not enrolled")
    try:
        stored = decrypt_embedding(req.uid, row[0])
        if not row[0].startswith(b"AG1"):
            with db() as con:
                con.execute("UPDATE voiceprints SET embedding=? WHERE uid=?",
                            (encrypt_embedding(req.uid, stored), req.uid))
                con.commit()
    except Exception:
        raise HTTPException(status_code=500, detail="Voiceprint decryption failed; check database encryption key")
    if int(row[1]) != int(probe.size) or stored.size != probe.size:
        raise HTTPException(status_code=409, detail="Voice model changed; enroll again")
    stored_norm = float(np.linalg.norm(stored))
    probe_norm = float(np.linalg.norm(probe))
    if not np.isfinite(stored).all() or stored_norm < 1e-8 or probe_norm < 1e-8:
        raise HTTPException(status_code=500, detail="Stored voiceprint is invalid")
    distance = float(1.0 - np.dot(stored, probe) / (stored_norm * probe_norm))
    # Conservative initial threshold; must be calibrated on real user/device samples.
    verified = distance <= 0.25
    return {"ok": True, "verified": verified, "distance": round(distance, 4),
            "threshold": 0.25, "liveness": "NOT_CHECKED",
            "security_note": "Speaker match only; replay/deepfake resistance is not provided."}
