import base64
import io
import os
import sqlite3
import tempfile
from contextlib import contextmanager

import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F
from fastapi import FastAPI, Header, HTTPException
from pydantic import BaseModel, Field
from speechbrain.inference.speaker import EncoderClassifier

SERVICE_TOKEN = os.environ["VOICE_SERVICE_TOKEN"]
DB_PATH = os.getenv("VOICE_DB_PATH", "/data/voiceprints.sqlite3")
MODEL_ID = "speechbrain/spkrec-ecapa-voxceleb"
app = FastAPI(title="SPELL AI Voice Fingerprint Service", docs_url=None, redoc_url=None)
encoder = EncoderClassifier.from_hparams(source=MODEL_ID, run_opts={"device": "cpu"})

class AudioRequest(BaseModel):
    uid: str = Field(min_length=1, max_length=128, pattern=r"^[A-Za-z0-9_-]+$")
    audio_base64: str = Field(min_length=100, max_length=12_000_000)

def authorize(token: str | None):
    if not token or token != SERVICE_TOKEN:
        raise HTTPException(status_code=401, detail="Unauthorized")

@contextmanager
def db():
    os.makedirs(os.path.dirname(DB_PATH) or ".", exist_ok=True)
    con = sqlite3.connect(DB_PATH)
    try:
        con.execute("""CREATE TABLE IF NOT EXISTS voiceprints (
            uid TEXT PRIMARY KEY, embedding BLOB NOT NULL, dim INTEGER NOT NULL,
            updated_at TEXT DEFAULT CURRENT_TIMESTAMP)""")
        con.commit()
        yield con
    finally:
        con.close()

def get_embedding(encoded: str) -> np.ndarray:
    try:
        raw = base64.b64decode(encoded, validate=True)
        if len(raw) > 8 * 1024 * 1024:
            raise ValueError("audio too large")
        audio, sr = sf.read(io.BytesIO(raw), dtype="float32", always_2d=True)
        audio = audio.mean(axis=1)
        if sr != 16000:
            import scipy.signal
            n = int(len(audio) * 16000 / sr)
            audio = scipy.signal.resample(audio, n).astype("float32")
        if len(audio) < 16000 * 3 or len(audio) > 16000 * 20:
            raise ValueError("audio duration must be 3 to 20 seconds")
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
            (req.uid, emb.tobytes(), int(emb.size)))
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
    stored = np.frombuffer(row[0], dtype="float32")
    if int(row[1]) != int(probe.size) or stored.size != probe.size:
        raise HTTPException(status_code=409, detail="Voice model changed; enroll again")
    distance = float(1.0 - np.dot(stored, probe) / (np.linalg.norm(stored)*np.linalg.norm(probe) + 1e-9))
    # Conservative initial threshold; must be calibrated on real user/device samples.
    verified = distance <= 0.25
    return {"ok": True, "verified": verified, "distance": round(distance, 4),
            "threshold": 0.25, "liveness": "NOT_CHECKED",
            "security_note": "Speaker match only; replay/deepfake resistance is not provided."}
