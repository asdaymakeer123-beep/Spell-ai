# SPELL AI

Hindi-first personal and business assistant for mobile and desktop.

## Current web app
- Phone OTP sign-in through Firebase Authentication
- Income and expense entries
- EMI tracker
- Reminders
- Firestore sync for the signed-in user's own profile
- JSON backup export/import
- Installable PWA manifest, app icon and basic offline shell

## Firebase setup still requiring the project owner's action
1. In Firebase Console, enable **Authentication → Phone**.
2. Add the exact GitHub Pages hostname to **Authentication → Settings → Authorized domains**.
3. Confirm the Firestore database exists.
4. Deploy the included Firestore rules with Firebase CLI: `firebase deploy --only firestore:rules`.
5. Test OTP sign-in and cloud sync on the published website.

Committing `firebase.json` and `firestore.rules` does **not** deploy the rules to Firebase.

## Important limitations
- The current assistant replies use basic local command matching; a live AI model is not connected.
- Customer records, full billing/receipt workflows, scheduled push notifications, and native Android packaging are not yet implemented.
- Offline support currently caches the app shell only. Firebase sign-in, cloud sync and AI require internet.
- Never put an AI provider secret/API key in browser JavaScript or commit it to this repository. A secure server-side function and secret configuration are required.

## Publish
The static web app is intended for GitHub Pages. Check **Repository → Settings → Pages** and confirm the source branch and published URL. Allow Pages a few minutes to publish after each commit.


## Enable full AI chat (one-time owner setup)

The repository now contains `worker.js`, a Cloudflare Worker backend for the OpenAI Responses API. The browser never receives the OpenAI secret. The Worker verifies the Firebase login token before forwarding a request.

1. Open https://dash.cloudflare.com/ and sign in or create a free account.
2. Go to **Workers & Pages → Create → Create Worker**.
3. Name it `spell-ai-chat`, create/deploy it, then open **Edit code**.
4. Replace the sample Worker code with the complete contents of this repository's `worker.js`, then **Deploy**.
5. In the Worker, open **Settings → Variables and Secrets**. Add these as **Secrets** (never as plain text variables):
   - `OPENAI_API_KEY`: your OpenAI API key from https://platform.openai.com/api-keys
   - `FIREBASE_WEB_API_KEY`: the Firebase Web API key from Firebase Project settings → General → Your apps. This is used only to validate Firebase sign-in tokens; it is not the OpenAI secret.
6. Save and deploy the Worker again. Copy its URL, usually `https://spell-ai-chat.<your-subdomain>.workers.dev`.
7. In `index.html`, replace the `AI_ENDPOINT` placeholder with that URL plus `/chat`, e.g. `https://spell-ai-chat.<your-subdomain>.workers.dev/chat`, and commit the change.

OpenAI API usage may incur separate charges. Do not paste the OpenAI key into GitHub, this chat, or browser code. The app sends the current question and selected app records (including finance/customer/bill data) to the AI provider to answer; use only if comfortable with that data sharing. The Worker currently restricts browser requests to the GitHub Pages origin and verifies Firebase sign-in, but production use should add rate limiting and usage limits.

## AI video highlight analysis

The video editor includes an optional AI analysis route at `/video/analyze`.
- Requires a signed-in Firebase phone account and an MP4 video no larger than 60 MB.
- When the user explicitly clicks **AI से वीडियो का विश्लेषण करें**, the selected video is uploaded through the Cloudflare Worker to OpenAI for visual and audio analysis using GPT-6.3 Astra `video_read`.
- The AI returns timestamped highlight segments. The browser adds those segments to the cut list; the user must still press Export to render the edited WebM.
- Manual editing and local export remain on-device. AI analysis sends the selected video to OpenAI and may incur API charges. OpenAI temporary file is deleted after the analysis request completes.
- After updating `worker.js`, redeploy the Cloudflare Worker. The GitHub Pages deployment only publishes the browser UI; it does not deploy the Worker.
