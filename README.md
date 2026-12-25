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
