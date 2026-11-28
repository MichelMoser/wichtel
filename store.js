// Datenspeicher: Firebase Firestore (echt, geteilt) oder localStorage (Demo, nur dieser Browser).
// Eine Wichtelrunde = ein Dokument in der Collection "wichtel".
// Konten: E-Mail + Passwort (Firebase Auth). Den geheimen Schlüssel jeder Person
// speichern wir unter keys/{uid}/rounds/{gid} – lesbar nur mit dem eigenen Konto.

const FB = 'https://www.gstatic.com/firebasejs/10.14.1';

export async function openStore(firebaseConfig) {
  return firebaseConfig ? firestoreStore(firebaseConfig) : localStore();
}

async function firestoreStore(cfg) {
  const { initializeApp } = await import(`${FB}/firebase-app.js`);
  const fs = await import(`${FB}/firebase-firestore.js`);
  const au = await import(`${FB}/firebase-auth.js`);
  const app = initializeApp(cfg);
  const db = fs.getFirestore(app);
  const auth = au.getAuth(app);
  auth.languageCode = 'de';
  const ref = (gid) => fs.doc(db, 'wichtel', gid);
  const keyRef = (uid, gid) => fs.doc(db, 'keys', uid, 'rounds', gid);
  return {
    demo: false,
    auth: {
      onChange: (cb) => au.onAuthStateChanged(auth, (u) => cb(u && { uid: u.uid, email: u.email.toLowerCase() })),
      signUp: (email, pw) => au.createUserWithEmailAndPassword(auth, email, pw),
      signIn: (email, pw) => au.signInWithEmailAndPassword(auth, email, pw),
      reset: (email) => au.sendPasswordResetEmail(auth, email),
      signOut: () => au.signOut(auth),
    },
    async getKey(uid, gid) {
      const s = await fs.getDoc(keyRef(uid, gid));
      return s.exists() ? s.data() : null;
    },
    setKey: (uid, gid, data) => fs.setDoc(keyRef(uid, gid), data),
    DEL: fs.deleteField(),
    union: (...vals) => fs.arrayUnion(...vals),
    async create(gid, data) {
      await fs.runTransaction(db, async (tx) => {
        if ((await tx.get(ref(gid))).exists()) throw new Error('exists');
        tx.set(ref(gid), data);
      });
    },
    update: (gid, patch) => fs.updateDoc(ref(gid), patch),
    watch(gid, cb) {
      return fs.onSnapshot(ref(gid), (s) => cb(s.exists() ? s.data() : null), (err) => cb(null, err));
    },
  };
}

function localStore() {
  const DEL = Symbol('delete');
  const UNION = Symbol('union');
  const key = (gid) => `wichtel-demo:${gid}`;
  const listeners = new Map();
  const read = (gid) => {
    try { return JSON.parse(localStorage.getItem(key(gid))); } catch { return null; }
  };
  const write = (gid, data) => {
    localStorage.setItem(key(gid), JSON.stringify(data));
    (listeners.get(gid) || []).forEach((cb) => cb(structuredClone(data)));
  };
  window.addEventListener('storage', (e) => {
    const gid = e.key?.startsWith('wichtel-demo:') && e.key.slice(13);
    if (gid && listeners.has(gid)) listeners.get(gid).forEach((cb) => cb(read(gid)));
  });
  const getJSON = (k) => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const authCbs = [];
  const setUser = (u) => {
    localStorage.setItem('wichtel-demo:auth', JSON.stringify(u));
    authCbs.forEach((cb) => cb(u));
  };
  // Demo-Konten: jedes Passwort wird akzeptiert
  const demoUser = (email) => ({ uid: `demo-${email.toLowerCase().replace(/[^a-z0-9]/g, '_')}`, email: email.toLowerCase() });
  return {
    demo: true,
    auth: {
      onChange(cb) { authCbs.push(cb); queueMicrotask(() => cb(getJSON('wichtel-demo:auth'))); },
      signUp: async (email) => setUser(demoUser(email)),
      signIn: async (email) => setUser(demoUser(email)),
      reset: async () => {},
      signOut: async () => setUser(null),
    },
    getKey: async (uid, gid) => getJSON(`wichtel-demo:key:${uid}:${gid}`),
    setKey: async (uid, gid, data) => localStorage.setItem(`wichtel-demo:key:${uid}:${gid}`, JSON.stringify(data)),
    DEL,
    union: (...vals) => ({ [UNION]: vals }),
    async create(gid, data) {
      if (read(gid)) throw new Error('exists');
      write(gid, data);
    },
    async update(gid, patch) {
      const data = read(gid);
      if (!data) throw new Error('not-found');
      for (const [path, val] of Object.entries(patch)) {
        const parts = path.split('.');
        let o = data;
        for (const p of parts.slice(0, -1)) o = o[p] ??= {};
        if (val === DEL) delete o[parts.at(-1)];
        else if (val?.[UNION]) o[parts.at(-1)] = [...(o[parts.at(-1)] || []), ...structuredClone(val[UNION])];
        else o[parts.at(-1)] = structuredClone(val);
      }
      write(gid, data);
    },
    watch(gid, cb) {
      if (!listeners.has(gid)) listeners.set(gid, []);
      listeners.get(gid).push(cb);
      queueMicrotask(() => cb(read(gid)));
      return () => listeners.set(gid, listeners.get(gid).filter((f) => f !== cb));
    },
  };
}
