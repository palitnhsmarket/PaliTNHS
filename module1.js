import { initializeApp } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-app.js";

import {
  getAuth,
  createUserWithEmailAndPassword,
  signInWithEmailAndPassword,
  signOut,
  onAuthStateChanged
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";

import {
 getFirestore,
 doc,
 getDoc,
 setDoc,
 serverTimestamp,
 getDocs,
 collection,
 query,
 where,
 updateDoc,
 deleteDoc
} from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";


  const firebaseConfig = {
  apiKey: "AIzaSyDRzAvSv6kfQwe9v4vPD5oNuKK8NUBz2_Y",
  authDomain: "palitnhs-d467c.firebaseapp.com",
  projectId: "palitnhs-d467c",
  storageBucket: "palitnhs-d467c.firebasestorage.app",
  messagingSenderId: "118568961225",
  appId: "1:118568961225:web:bd4bac7d1b09a162493918"
};

  const app = initializeApp(firebaseConfig);

window.firebaseAuth = getAuth(app);
window.firebaseCreateUser = createUserWithEmailAndPassword;
window.firebaseSignIn = signInWithEmailAndPassword;
window.firebaseSignOut = signOut;

// Restore Firebase Auth session after a page refresh.
// Admin accounts live in admins/{uid}, not necessarily users/{uid}.
const NAV_KEY = "paliTNHS_nav";
const VIEWS = { admin: ["market", "admin", "support"], user: ["market", "sell", "inbox", "support"] };

// Put the user back on the page and tab they had open before the refresh.
function restoreNav() {
  let nav = null;
  try { nav = JSON.parse(localStorage.getItem(NAV_KEY) || "null"); } catch (e) {}
  const allowed = window.me.role === "admin" ? VIEWS.admin : VIEWS.user;
  if (!nav || nav.uid !== window.me.uid) { window.view = "market"; return; }
  window.view = allowed.includes(nav.view) ? nav.view : "market";
  if (nav.adminTab) window.paliAdminTab = nav.adminTab;
  if (nav.inboxTab) window.paliInboxTab = nav.inboxTab;
}

function endRestoring() {
  if (!window.paliRestoring) return;
  window.paliRestoring = false;
  if (!window.me && typeof window.render === "function") window.render();
}

onAuthStateChanged(window.firebaseAuth, async (firebaseUser) => {
  if (!firebaseUser) {
    // Signed out (or never signed in): forget the saved page and show the home page.
    try { localStorage.removeItem(NAV_KEY); } catch (e) {}
    endRestoring();
    return;
  }

  try {
    const firestore = getFirestore(app);
    const [profileSnap, adminSnap] = await Promise.all([
      getDoc(doc(firestore, "users", firebaseUser.uid)),
      getDoc(doc(firestore, "admins", firebaseUser.uid))
    ]);

    const profile = profileSnap.exists() ? profileSnap.data() : null;
    const adminData = adminSnap.exists() ? adminSnap.data() : null;
    const isAdminAccount = !!adminData && adminData.role === "admin";

    if (isAdminAccount) {
      window.me = {
        u: (profile && profile.username) || adminData.username || "admin",
        name: (profile && profile.name) || adminData.name || "TNHS Admin",
        role: "admin",
        st: "approved",
        gs: (profile && profile.gradeSection) || "",
        email: (profile && profile.email) || adminData.email || firebaseUser.email || "",
        uid: firebaseUser.uid
      };
    } else {
      // Registration and login handle their own sign-out and messages.
      // Signing out here would interrupt them halfway.
      if (!profile || profile.status !== "approved") {
        if (window.paliAuthFlow) return;
        if (!profile) console.warn("Signed-in Firebase user has no PaliTNHS profile.");
        endRestoring();
        await signOut(window.firebaseAuth);
        return;
      }

      window.me = {
        u: profile.username || "",
        name: profile.name || "Student",
        role: profile.role || "user",
        st: profile.status,
        gs: profile.gradeSection || "",
        email: profile.email || firebaseUser.email || "",
        uid: firebaseUser.uid
      };
    }

    restoreNav();
    window.gv = "home";
    window.paliRestoring = false;
    window.render();

    if (typeof window.syncCloudListings === "function") window.syncCloudListings();
    if (typeof window.syncCloudTransactions === "function") window.syncCloudTransactions();
    if (typeof window.syncCloudNotifications === "function") window.syncCloudNotifications();
    if (window.me.role === "admin" && typeof window.loadPendingUsers === "function") {
      window.loadPendingUsers();
    }
  } catch (error) {
    console.error("Could not restore the signed-in session:", error);
    endRestoring();
  }
});

window.firebaseDB = getFirestore(app);
window.firebaseDoc = doc;
window.firebaseSetDoc = setDoc;
window.firebaseGetDoc = getDoc;
window.firebaseServerTimestamp = serverTimestamp;
window.firebaseGetDocs = getDocs;
window.firebaseCollection = collection;
window.firebaseQuery = query;
window.firebaseWhere = where;
window.firebaseUpdateDoc = updateDoc;
window.firebaseDeleteDoc = deleteDoc;

console.log("Firebase initialized!");
