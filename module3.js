import { getFirestore, doc, getDoc, updateDoc, setDoc, onSnapshot } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-firestore.js";
import { onAuthStateChanged } from "https://www.gstatic.com/firebasejs/13.4.0/firebase-auth.js";

const auth = window.firebaseAuth;
const fs = getFirestore(auth.app);
const userRef = uid => doc(fs, 'users', uid);
const BLOCKED = 'Your account was blocked because you did not follow the PaliTNHS rules. Please talk to the admin.';

// Login: tell blocked users why, and offer recovery for self-deleted accounts
const oldLogin = window.login;
// paliAuthFlow stops the session listener in module1.js from signing the user out mid-login.
window.login = async function () {
  window.paliAuthFlow = true;
  try { return await paliLogin.apply(this, arguments); }
  finally { window.paliAuthFlow = false; }
};
async function paliLogin() {
  const email = document.getElementById('lu').value.trim().toLowerCase();
  const pass = document.getElementById('lp').value;
  const err = document.getElementById('err');
  if (email && pass) {
    try {
      const cred = await window.firebaseSignIn(auth, email, pass);
      const data = (await getDoc(userRef(cred.user.uid))).data() || {};
      let isAdmin = false;
      try { isAdmin = ((await getDoc(doc(fs, 'admins', cred.user.uid))).data() || {}).role === 'admin'; } catch (x) {}
      if (!isAdmin && (data.status === 'pending' || data.status === 'declined')) {
        await window.firebaseSignOut(auth);
        err.style.color = '';
        err.textContent = data.status === 'pending'
          ? 'Your application is still being reviewed by the admin. You can log in once your account is approved.'
          : 'Your application was not approved by the admin. Please talk to your adviser or the admin.';
        return;
      }
      if (data.status === 'blocked' || (data.status === 'deleted' && data.deletedBy !== 'self')) {
        await window.firebaseSignOut(auth);
        const msg = data.status === 'blocked' ? BLOCKED : 'This account was removed by the admin.';
        err.textContent = msg;
        alert(msg);
        return;
      }
      if (data.status === 'deleted') {
        if (!confirm('You deleted this account. Do you want to recover it?')) {
          await window.firebaseSignOut(auth);
          return;
        }
        await window.firebaseSignIn(auth, email, pass);
        await updateDoc(userRef(cred.user.uid), { status: 'approved' });
        alert('Your account is back. Welcome again!');
      }
    } catch (e) { console.error(e); }
  }
  return oldLogin.apply(this, arguments);
}

// Notify a student who gets blocked while logged in
let stop = null;
onAuthStateChanged(auth, user => {
  if (stop) { stop(); stop = null; }
  if (!user) return;
  let last = null;
  stop = onSnapshot(userRef(user.uid), async snap => {
    const status = snap.data()?.status;
    if (last === 'approved' && status === 'blocked') {
      alert(BLOCKED);
      await window.firebaseSignOut(auth);
      location.reload();
    }
    last = status;
  }, e => console.warn(e));
});

// Student: delete own account (recoverable)
window.paliDeleteMyAccount = async function () {
  if (!confirm('Delete your account? You can recover it by logging in again.')) return;
  try {
    await updateDoc(userRef(auth.currentUser.uid), { status: 'deleted', deletedBy: 'self', deletedAt: Date.now() });
    await window.firebaseSignOut(auth);
    location.reload();
  } catch (e) { console.error(e); alert('Could not delete the account. Check Firestore rules.'); }
};
const oldAcct = window.acct;
window.acct = function () {
  oldAcct.apply(this, arguments);
  const sheet = document.getElementById('sheet');
  if (sheet && window.me && window.me.role !== 'admin') {
    (sheet.firstElementChild || sheet).insertAdjacentHTML('beforeend',
      '<button class="btn bad sm" onclick="paliDeleteMyAccount()">Delete my account</button>');
  }
};

// Admin: delete a blocked account
window.paliAdminDelete = async function (uid) {
  if (!confirm('Delete this blocked account?')) return;
  try {
    await updateDoc(userRef(uid), { status: 'deleted', deletedBy: 'admin', deletedAt: Date.now() });
    window.adminStudentsLoaded = false;
    await window.loadAllAdminStudents();
  } catch (e) { console.error(e); alert('Could not delete the account.'); }
};
const oldVAdmin = window.vAdmin;
window.vAdmin = function () {
  return oldVAdmin.apply(this, arguments).replace(
    /onclick="setAdminStudentStatus\('([^']+)','approved'\)">Unblock<\/button>/g,
    (m, uid) => m + ` <button class="btn bad sm" onclick="paliAdminDelete('${uid}')">Delete account</button>`);
};
const oldLoad = window.loadAllAdminStudents;
window.loadAllAdminStudents = async function () {
  await oldLoad.apply(this, arguments);
  window.adminStudents = (window.adminStudents || []).filter(s => s.status !== 'deleted');
  window.render();
};

// Online / offline status on public profiles
const pubRef = uid => doc(fs, 'publicProfiles', uid);
async function beat(online) {
  const me = window.me;
  if (!me || !me.uid || me.role === 'admin' || !auth.currentUser) return;
  try { await updateDoc(pubRef(me.uid), { isOnline: online, lastActiveAt: Date.now() }); }
  catch (e) { console.warn('Presence:', e.code); }
}
setTimeout(() => beat(true), 4000);
setInterval(() => beat(document.visibilityState === 'visible'), 30000);
document.addEventListener('visibilitychange', () => beat(document.visibilityState === 'visible'));
window.addEventListener('pagehide', () => beat(false));

async function showStatus(uid, selector) {
  try {
    const p = (await getDoc(pubRef(uid))).data() || {};
    const on = p.isOnline && Date.now() - p.lastActiveAt < 90000;
    const target = document.querySelector(selector);
    if (!target || document.querySelector('#sheet .pali-status')) return;
    target.insertAdjacentHTML('afterend', '<div class="pali-status" style="font-weight:600;color:'
      + (on ? '#16a34a">● Online' : '#8a8a8a">● Offline') + '</div>');
  } catch (e) { console.warn('Status:', e.code); }
}
const oldViewProfile = window.viewProfile;
window.viewProfile = async function (uid) {
  await oldViewProfile.apply(this, arguments);
  await showStatus(uid, '#sheet .profile-name');
};
const oldDetail = window.detail;
window.detail = function (id) {
  oldDetail.apply(this, arguments);
  const it = window.item(Number(id));
  if (it && it.sellerUid) showStatus(it.sellerUid, '#sheet .price');
};

// Admin: repair public profiles so approved sellers can be viewed
const loadStudents = window.loadAllAdminStudents;
window.loadAllAdminStudents = async function () {
  await loadStudents.apply(this, arguments);
  for (const s of window.adminStudents || []) {
    try {
      const p = (await getDoc(pubRef(s.uid))).data();
      if (p && p.status === s.status) continue;
      const u = (await getDoc(userRef(s.uid))).data();
      await setDoc(pubRef(s.uid), { name: u.name, username: u.username, status: u.status }, { merge: true });
    } catch (e) { console.warn('Profile repair:', e.code); }
  }
};
