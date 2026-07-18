/**
 * Firebase project configuration for ChalkLedger.
 * Project: chalkledger (Web app: ChalkLedger)
 */

export const firebaseConfig = {
  apiKey: "AIzaSyDbvnAziOstAi-epE25R2X50XRcyrI9QPM",
  authDomain: "chalkledger.firebaseapp.com",
  projectId: "chalkledger",
  storageBucket: "chalkledger.firebasestorage.app",
  messagingSenderId: "257572291711",
  appId: "1:257572291711:web:97528e412b61d870186b4a",
  measurementId: "G-E6BNXQ81SV",
};

/** True when placeholders are still present (app will show a setup hint). */
export function isConfigPlaceholder() {
  return (
    !firebaseConfig.apiKey ||
    firebaseConfig.apiKey.startsWith("YOUR_") ||
    firebaseConfig.projectId.startsWith("YOUR_")
  );
}
