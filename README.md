# SPELL AI

Hindi-first personal and business assistant for web, installable mobile PWA, and desktop browser use.

## Current repository features
- Futuristic dark AI Command Center interface shared by desktop and mobile layouts.
- Firebase Phone OTP authentication and optional Google account linking. (A separate app PIN feature is not implemented yet.)
- Income, expense, EMI, reminders, customer records, and basic billing records.
- Firestore per-user data sync at `spellUsers/{uid}`.
- Local JSON backup export/import.
- Installable PWA manifest, icon, and service worker app-shell cache.
- Video Studio page with local clip editing/export and optional authenticated AI highlight suggestions.
- Voice Fingerprint enrollment/matching UI and authenticated server proxy. This remains an optional prototype, not a login factor.

## Important deployment status
GitHub Pages publishes the browser files only. It does not deploy Firebase rules, the Cloudflare Worker, or the separate Voice Fingerprint service.

After changing `worker.js`, the owner must manually deploy the new code to the existing Cloudflare Worker. The Worker URL configured in `index.html` is:
`https://spell-ai-chat.asdayma-keer123.workers.dev`

The current Worker code:
- Validates Firebase ID tokens locally against Google's published signing keys.
- Does not require a `FIREBASE_WEB_API_KEY` Worker secret.
- Requires the `OPENAI_API_KEY` secret for AI chat and AI video analysis.
- Uses `gpt-6.3-astra` with low reasoning effort for faster responses.
- Supports optional voice proxy routes only when `VOICE_SERVICE_URL` and `VOICE_SERVICE_TOKEN` are configured.

OpenAI API use may incur charges. The browser never receives the OpenAI secret. The AI chat request sends the question, recent chat history, and selected app data (EMI, income/expense, reminders, customer and bill records) to the configured AI provider. Use only if comfortable with that data sharing.

## Firebase owner checks still required
1. Firebase Authentication → Phone provider must be enabled.
2. The GitHub Pages hostname must be in Firebase Authentication → Authorized domains.
3. Firestore database must exist.
4. Deploy `firestore.rules` using Firebase CLI: `firebase deploy --only firestore:rules`.
5. Test OTP login and cloud sync on the published website.

Committing `firebase.json` and `firestore.rules` does not deploy rules to Firebase.

## AI chat and video analysis deployment
1. Open https://dash.cloudflare.com/ and select the existing `spell-ai-chat` Worker.
2. Open **Edit code**.
3. Replace the Worker source with the latest `worker.js` from this repository.
4. Confirm the Worker has the `OPENAI_API_KEY` secret.
5. Deploy and test `/health`, then test chat from the signed-in SPELL AI site.

AI video analysis requires a signed-in Firebase account and an MP4 video no larger than 60 MB. It sends the selected video through the Worker to OpenAI for analysis. The AI returns timestamped highlights; the user must press Export to render the edited WebM. Manual editing/export remains on-device.

## Voice Fingerprint service (optional)
The separate Python service in `voice-service/` must be hosted independently with:
- Persistent mounted storage at `/data`.
- `VOICE_SERVICE_TOKEN`: a long random secret.
- `VOICE_DB_ENCRYPTION_KEY`: base64 of 32 cryptographically random bytes.
- `VOICE_DB_PATH=/data/voiceprints.sqlite3`.

Then set Cloudflare Worker secrets:
- `VOICE_SERVICE_URL`: the HTTPS base URL of the voice service.
- `VOICE_SERVICE_TOKEN`: exactly the same token configured on the voice-service host.

The service stores encrypted speaker embeddings. It does not detect replayed or cloned voices; its response explicitly reports `liveness=NOT_CHECKED`. Do not use it as a primary authentication factor. Firebase OTP/PIN remain required. A persistent disk and reliable backups are essential; losing the encryption key makes saved voiceprints unreadable.

## Android and desktop packaging
The current app is an installable web app (PWA). A native Android APK/AAB and a signed desktop installer have not yet been built. They require a packaging/build step and device testing; GitHub Pages alone does not create those installers.

## Free-tier and cost notes
GitHub Pages and basic PWA hosting can be used without a hosting subscription within their current limits. OpenAI API usage, some hosting providers, and persistent storage may incur charges. Do not promise AI, video analysis, or always-on voice verification as free unless the selected provider's current plan explicitly covers it.

## Security
- Never commit provider keys, service tokens, encryption keys, or user data.
- Do not remove Firebase OTP in favor of voice matching. A separate app PIN layer still needs implementation and security review.
- Keep voice biometric matching optional until presentation-attack detection, challenge-response, rate limiting, recovery, and real-device testing are independently validated.
- Keep user data access restricted to each authenticated Firebase UID.
