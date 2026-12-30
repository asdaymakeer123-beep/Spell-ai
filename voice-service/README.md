# SPELL AI Voice Fingerprint Service

This service implements speaker matching only using the Apache-2.0 SpeechBrain ECAPA-TDNN VoxCeleb model. It is NOT a complete authentication or anti-spoofing system.

## Required deployment
- Deploy this container on a server with a persistent mounted volume at /data.
- Set a long random `VOICE_SERVICE_TOKEN` secret.
- Set `VOICE_DB_ENCRYPTION_KEY` to base64 of 32 cryptographically random bytes (generate with `openssl rand -base64 32`). The service refuses to start without it.
- Keep the service private; only the Cloudflare Worker should reach it.
- Set `VOICE_DB_PATH=/data/voiceprints.sqlite3`.
- Copy `.env.example` as a local template only; never commit actual secret values.
- Expose container port `8000` only through HTTPS and restrict ingress to the Cloudflare Worker where your host supports private networking.
- Configure the Cloudflare Worker secrets `VOICE_SERVICE_URL` (base HTTPS URL, no `/enroll` suffix) and `VOICE_SERVICE_TOKEN` (must exactly match the service token). Do not put `VOICE_DB_ENCRYPTION_KEY` in the Worker; it belongs only on the voice-service host.
- Use HTTPS and persistent backups. Do not expose /enroll or /verify publicly.
- Voiceprint embeddings are encrypted at rest with AES-256-GCM; keep the encryption key backed up separately. Losing it makes existing voiceprints unreadable.

## API
POST /enroll and POST /verify accept JSON {uid, audio_base64}; both require X-Service-Token.
Audio must be base64-encoded WAV, 16 kHz mono, 3–20 seconds (the service also accepts 8–48 kHz mono/stereo WAV and resamples it). Quiet, malformed, non-finite, oversized, or unsupported audio is rejected.

## Security limitations
The model compares speaker embeddings; it does not detect replay, cloned speech, or deepfake audio. The verify response explicitly returns liveness=NOT_CHECKED. Do not use this as the sole or primary authentication factor until an independently validated presentation-attack-detection (PAD) model, challenge-response transcript validation, rate limiting, account recovery, and device/session protections are deployed and tested. Keep Firebase OTP as the required login factor. A separate app PIN is not implemented yet.
