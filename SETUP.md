# ChalkLedger Firebase setup

Follow these steps once. The app is a static site: Auth + Firestore only — no Python API.

## 1. Create a Firebase project

1. Open [Firebase Console](https://console.firebase.google.com/).
2. **Add project** → name it e.g. `chalkledger` → continue (Google Analytics optional).
3. When the project is ready, click it.

## 2. Register a Web app

1. Project overview → **Add app** → **Web** (`</>`).
2. App nickname: `ChalkLedger`.
3. Optionally check **Also set up Firebase Hosting**.
4. Register. Copy the `firebaseConfig` object.

## 3. Paste config into the repo

Edit `static/firebase-config.js` and replace every `YOUR_*` value:

```js
export const firebaseConfig = {
  apiKey: "...",
  authDomain: "...",
  projectId: "...",
  storageBucket: "...",
  messagingSenderId: "...",
  appId: "...",
};
```

Also set `.firebaserc` → `projects.default` to your `projectId` if you use the Firebase CLI.

## 4. Enable Google Sign-In

1. Console → **Build** → **Authentication** → **Get started**.
2. **Sign-in method** → **Google** → Enable → set a support email → Save.
3. **Settings** → **Authorized domains** — ensure `localhost` is listed (default).
4. If you deploy to Firebase Hosting, your `*.web.app` / custom domain appears automatically.

## 5. Create Firestore

1. **Build** → **Firestore Database** → **Create database**.
2. Start in **production mode** (we deploy rules next).
3. Choose a region close to you (e.g. `asia-south1`) → Enable.

## 6. Deploy security rules

From the project root (requires [Firebase CLI](https://firebase.google.com/docs/cli)):

```bash
npm install -g firebase-tools   # once
firebase login
firebase use YOUR_PROJECT_ID
firebase deploy --only firestore:rules
```

Or paste `firestore.rules` manually: Firestore → **Rules** → Publish.

Rules allow read/write only when `request.auth.uid` matches `users/{uid}/...`.

## 7. Run locally

Serve the `static/` folder (ES modules need HTTP, not `file://`):

```bash
cd chalkledger/static
python3 -m http.server 8323
```

Open **http://localhost:8323** → **Continue with Google**.

Or from the repo root:

```bash
./serve.sh
```

## 8. (Optional) Deploy Hosting

```bash
firebase deploy --only hosting
```

`firebase.json` already points `public` at `static/`.

## 9. Migrate old SQLite data

If you used the previous Mac SQLite app:

```bash
python3 migrate_sqlite_to_firestore.py \
  --out chalkledger-export.json
```

Default DB path:

`~/Library/Application Support/ChalkLedger/ledger.db`

Then in the web app: **Settings** → **Import JSON…** → choose `chalkledger-export.json`.

Numeric SQLite ids are remapped to new Firestore document ids; relationships are preserved.

## 10. Verify

- Sign in; default accounts/categories appear if the ledger is empty.
- Add income, expense, and transfer; edit and delete each; check dashboard totals and card available credit (`limit − outstanding`).
- Open a second browser window — changes should appear live.
- DevTools → Network → Offline → add a transaction → go online — it should sync.

## Troubleshooting

| Issue | Fix |
|---|---|
| “Firebase is not configured yet” | Fill in `static/firebase-config.js`. |
| `auth/unauthorized-domain` | Add your domain under Authentication → Settings. |
| `permission-denied` | Deploy `firestore.rules`; confirm you are signed in. |
| Blank page / module errors | Must use `http://localhost`, not `file://`. |
| Popup blocked | Allow popups for localhost / your hosting domain. |
