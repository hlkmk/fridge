// 우리집냉장고: 구글 로그인 + 가족(우리집) 공유 + Firestore 실시간 저장
import { firebaseConfig } from "./firebase-config.js";

const SDK = "https://www.gstatic.com/firebasejs/13.5.1/";
const ITEM_COLLECTIONS = ["ingredients", "shopping"];
const META_KEYS = ["addedBy", "addedByName", "updatedBy", "updatedByName", "updatedAt"];
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";

const app = window.fridgeApp;
const esc = app.esc;
const icon = app.icon;
const rootEl = () => document.getElementById("root");

let fb = null;          // firebase modules
let auth = null;
let fs = null;          // firestore instance
let me = null;          // { uid, name, photo }
let household = null;   // { id, name, members, memberNames, inviteCode }
let unsubs = [];
let lists = { ingredients: [], shopping: [] };
let loaded = { ingredients: false, shopping: false };
let remote = { ingredients: new Map(), shopping: new Map() }; // id -> { json, meta }
let gateError = "";
let busy = false;

let joinParam = (new URLSearchParams(location.search).get("join") || "").toUpperCase();

/* ---------------- start ---------------- */
if (!firebaseConfig || !firebaseConfig.apiKey) {
  app.startLocal();
  app.showToast("Firebase 설정 전이라 이 브라우저에만 저장돼요");
} else {
  start().catch((err) => {
    console.error(err);
    showGate(`<div class="card"><h1 class="font-display">앱을 불러오지 못했어요</h1>
      <p class="s">인터넷 연결을 확인하고 새로고침해 주세요.</p></div>`);
  });
}

async function start() {
  const [appMod, authMod, fsMod] = await Promise.all([
    import(SDK + "firebase-app.js"),
    import(SDK + "firebase-auth.js"),
    import(SDK + "firebase-firestore.js")
  ]);
  fb = { ...appMod, ...authMod, ...fsMod };
  const fbApp = fb.initializeApp(firebaseConfig);
  auth = fb.getAuth(fbApp);
  fs = fb.initializeFirestore(fbApp, { ignoreUndefinedProperties: true });

  // 개발용: http://localhost:5000/?emulator=1 로 열면 로컬 에뮬레이터에 연결
  if (["localhost", "127.0.0.1"].includes(location.hostname) && new URLSearchParams(location.search).has("emulator")) {
    fb.connectAuthEmulator(auth, "http://127.0.0.1:9099", { disableWarnings: true });
    fb.connectFirestoreEmulator(fs, "127.0.0.1", 8080);
    // 에뮬레이터 전용: 자동 테스트에서 가짜 구글 계정으로 로그인
    window.__fridgeEmulatorSignIn = (name) => fb.signInWithCredential(auth,
      fb.GoogleAuthProvider.credential(JSON.stringify({ sub: "test-" + name, email: name + "@example.com", name })));
  }

  fb.getRedirectResult(auth).catch((err) => { gateError = loginErrorText(err); });
  fb.onAuthStateChanged(auth, onUser);
}

async function onUser(user) {
  stopListening();
  if (!user) { me = null; showLogin(); return; }
  me = { uid: user.uid, name: user.displayName || (user.email ? user.email.split("@")[0] : "가족"), photo: user.photoURL || "" };
  showGate(`<div class="card"><p class="s" style="text-align:center">우리집 찾는 중…</p></div>`);
  try {
    const userSnap = await fb.getDoc(fb.doc(fs, "users", me.uid));
    const hid = userSnap.exists() ? userSnap.data().householdId : null;
    if (hid && !joinParam) {
      const ok = await canRead(hid);
      if (ok) { enterHousehold(hid); return; }
    }
    showSetup();
  } catch (err) {
    console.error(err);
    gateError = "정보를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.";
    showSetup();
  }
}

async function canRead(hid) {
  try { return (await fb.getDoc(fb.doc(fs, "households", hid))).exists(); }
  catch (e) { return false; }
}

/* ---------------- screens ---------------- */
function showGate(inner) {
  window.__fridgeSync = null;
  window.fridgeFamilyBar = null;
  app.clearData();
  app.closeSheet();
  rootEl().innerHTML = `<main class="gate anim-pop">${inner}</main>`;
}

function errorHtml() {
  const html = gateError ? `<p class="err" role="alert">${esc(gateError)}</p>` : "";
  gateError = "";
  return html;
}

function showLogin() {
  showGate(`
    <section class="card">
      <p class="hero-badge">${icon("heart", 13)} 우리집 냉장고</p>
      <h1 class="font-display" style="margin-top:0.7rem">가족이 함께 쓰는<br/>냉장고 노트</h1>
      <p class="s">구글 계정으로 로그인하면 가족과 재료·유통기한·장보기 목록을 실시간으로 함께 볼 수 있어요. 누가 넣었는지도 남아요.</p>
      ${joinParam ? `<p class="s" style="color:var(--accent-deep);font-weight:700">초대 코드 ${esc(joinParam)}로 들어가려면 먼저 로그인해 주세요.</p>` : ""}
      <button type="button" class="btn btn-accent" data-fam-action="login">구글로 로그인</button>
      ${errorHtml()}
    </section>`);
}

function showSetup() {
  const defaultName = `${me.name}네 냉장고`;
  showGate(`
    <section class="card">
      <h1 class="font-display">반가워요, ${esc(me.name)}님</h1>
      <p class="s">가족 중 처음이라면 우리집을 만들고, 초대를 받았다면 코드를 넣어 주세요.</p>
      ${errorHtml()}
    </section>
    <form class="card" data-fam-form="join">
      <h2 class="font-display">초대 코드로 들어가기</h2>
      <input name="code" autocomplete="off" autocapitalize="characters" maxlength="8" placeholder="8자리 코드" value="${esc(joinParam)}" aria-label="초대 코드" required />
      <button type="submit" class="btn btn-accent">들어가기</button>
    </form>
    <form class="card" data-fam-form="create">
      <h2 class="font-display">우리집 새로 만들기</h2>
      <input name="name" maxlength="30" value="${esc(defaultName)}" aria-label="우리집 이름" required />
      <button type="submit" class="btn btn-soft">만들기</button>
    </form>
    <button type="button" class="text-btn" style="justify-self:center" data-fam-action="logout">다른 계정으로 로그인</button>`);
}

function familyBar() {
  if (!household) return "";
  const members = (household.members || []).map((uid) => {
    const name = (household.memberNames || {})[uid] || "가족";
    return `<span class="member${uid === me.uid ? " me" : ""}">${esc(name)}</span>`;
  }).join("");
  return `<div class="fam-bar">
      <span class="home">${icon("fridge", 16)} ${esc(household.name)}</span>
      <span class="members" aria-label="가족 구성원">${members}</span>
      <button type="button" class="btn btn-soft btn-sm" data-fam-action="invite">가족 초대</button>
      <button type="button" class="text-btn" data-fam-action="logout">로그아웃</button>
    </div>`;
}

function inviteLink() {
  return `${location.origin}${location.pathname}?join=${household.inviteCode}`;
}

function openInvite() {
  app.openSheet("가족 초대하기", `
    <p class="form-note">가족에게 이 코드나 링크를 보내 주세요. 구글로 로그인한 뒤 코드를 넣으면 같은 냉장고를 함께 써요.</p>
    <p class="invite-code">${esc(household.inviteCode)}</p>
    <div class="backup-btns">
      <button type="button" class="btn btn-accent" data-fam-action="share-link">링크 보내기</button>
      <button type="button" class="btn btn-soft" data-fam-action="copy-code">코드 복사</button>
    </div>
    <p class="form-note" style="margin-top:0.8rem;word-break:break-all">${esc(inviteLink())}</p>`);
}

/* ---------------- household ---------------- */
function makeCode() {
  const bytes = crypto.getRandomValues(new Uint8Array(8));
  return Array.from(bytes, (b) => CODE_CHARS[b % CODE_CHARS.length]).join("");
}

async function createHousehold(name) {
  const ref = fb.doc(fb.collection(fs, "households"));
  const code = makeCode();
  await fb.setDoc(ref, {
    name: name.slice(0, 30), ownerUid: me.uid, members: [me.uid],
    memberNames: { [me.uid]: me.name }, inviteCode: code, createdAt: new Date().toISOString()
  });
  await fb.setDoc(fb.doc(fs, "invites", code), { householdId: ref.id, createdBy: me.uid });
  await fb.setDoc(fb.doc(fs, "users", me.uid), { householdId: ref.id });
  return ref.id;
}

async function joinHousehold(rawCode) {
  const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const inv = await fb.getDoc(fb.doc(fs, "invites", code)).catch(() => null);
  if (!inv || !inv.exists()) throw new Error("초대 코드를 찾을 수 없어요. 다시 확인해 주세요.");
  const hid = inv.data().householdId;
  if (!(await canRead(hid))) {
    await fb.updateDoc(fb.doc(fs, "households", hid), {
      members: fb.arrayUnion(me.uid),
      [`memberNames.${me.uid}`]: me.name,
      joinCode: code
    });
  }
  await fb.setDoc(fb.doc(fs, "users", me.uid), { householdId: hid });
  return hid;
}

function enterHousehold(hid) {
  stopListening();
  if (joinParam) { joinParam = ""; history.replaceState(null, "", location.pathname); }
  household = null;
  lists = { ingredients: [], shopping: [] };
  loaded = { ingredients: false, shopping: false };
  remote = { ingredients: new Map(), shopping: new Map() };
  showGate(`<div class="card"><p class="s" style="text-align:center">냉장고 문 여는 중…</p></div>`);

  const onLost = (err) => {
    console.error(err);
    stopListening();
    gateError = "이 우리집에 더 이상 들어갈 수 없어요.";
    showSetup();
  };
  unsubs.push(fb.onSnapshot(fb.doc(fs, "households", hid), (snap) => {
    if (!snap.exists()) { onLost(new Error("household removed")); return; }
    household = { id: hid, ...snap.data() };
    paint();
  }, onLost));
  ITEM_COLLECTIONS.forEach((col) => {
    unsubs.push(fb.onSnapshot(fb.collection(fs, "households", hid, col), (snap) => {
      const items = [];
      const map = new Map();
      snap.forEach((d) => {
        const item = { ...d.data(), id: d.id };
        items.push(item);
        map.set(d.id, { json: normalized(item), meta: { addedBy: item.addedBy, addedByName: item.addedByName } });
      });
      items.sort((a, b) => String(a.createdAt || "").localeCompare(String(b.createdAt || "")));
      lists[col] = items;
      remote[col] = map;
      loaded[col] = true;
      paint();
    }, onLost));
  });
}

function paint() {
  if (!household || !loaded.ingredients || !loaded.shopping) return;
  const first = typeof window.__fridgeSync !== "function";
  window.__fridgeSync = syncToCloud;
  window.fridgeFamilyBar = familyBar;
  app.setData(lists.ingredients, lists.shopping);
  if (first) rootEl().innerHTML = "";
  app.render();
}

function stopListening() {
  unsubs.forEach((u) => u());
  unsubs = [];
}

/* ---------------- sync: compare with the last cloud copy, write only changes ---------------- */
function normalized(item) {
  const clean = {};
  Object.keys(item).sort().forEach((k) => {
    if (META_KEYS.indexOf(k) === -1 && item[k] !== undefined) clean[k] = item[k];
  });
  return JSON.stringify(clean);
}

function syncToCloud(localDb) {
  if (!household) return;
  const writes = [];
  const now = new Date().toISOString();
  ITEM_COLLECTIONS.forEach((col) => {
    const seen = new Set();
    (localDb[col] || []).forEach((item) => {
      seen.add(item.id);
      const prev = remote[col].get(item.id);
      const json = normalized(item);
      if (prev && prev.json === json) return;
      const payload = JSON.parse(json);
      delete payload.id;
      payload.addedBy = prev && prev.meta.addedBy ? prev.meta.addedBy : me.uid;
      payload.addedByName = prev && prev.meta.addedByName ? prev.meta.addedByName : me.name;
      payload.updatedBy = me.uid;
      payload.updatedByName = me.name;
      payload.updatedAt = now;
      Object.assign(item, { addedBy: payload.addedBy, addedByName: payload.addedByName, updatedBy: me.uid, updatedByName: me.name, updatedAt: now });
      remote[col].set(item.id, { json, meta: { addedBy: payload.addedBy, addedByName: payload.addedByName } });
      writes.push({ type: "set", ref: fb.doc(fs, "households", household.id, col, item.id), data: payload });
    });
    Array.from(remote[col].keys()).forEach((id) => {
      if (seen.has(id)) return;
      remote[col].delete(id);
      writes.push({ type: "delete", ref: fb.doc(fs, "households", household.id, col, id) });
    });
  });
  for (let i = 0; i < writes.length; i += 400) {
    const batch = fb.writeBatch(fs);
    writes.slice(i, i + 400).forEach((w) => (w.type === "set" ? batch.set(w.ref, w.data) : batch.delete(w.ref)));
    batch.commit().catch((err) => {
      console.error(err);
      app.showToast("저장하지 못했어요. 인터넷 연결을 확인해 주세요.");
    });
  }
}

/* ---------------- events ---------------- */
function loginErrorText(err) {
  const code = err && err.code ? err.code : "";
  if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") return "";
  if (code === "auth/unauthorized-domain") return "이 주소는 아직 Firebase 로그인 허용 목록에 없어요. 설정 안내를 확인해 주세요.";
  return "로그인하지 못했어요. 다시 시도해 주세요.";
}

async function login() {
  const provider = new fb.GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  try {
    await fb.signInWithPopup(auth, provider);
  } catch (err) {
    if (err && (err.code === "auth/popup-blocked" || err.code === "auth/operation-not-supported-in-this-environment")) {
      await fb.signInWithRedirect(auth, provider);
      return;
    }
    gateError = loginErrorText(err);
    showLogin();
  }
}

async function copyText(text, done) {
  try { await navigator.clipboard.writeText(text); app.showToast(done); }
  catch (e) { app.showToast("복사하지 못했어요. 길게 눌러 직접 복사해 주세요."); }
}

document.addEventListener("click", (event) => {
  const el = event.target.closest ? event.target.closest("[data-fam-action]") : null;
  if (!el || !fb) return;
  const action = el.getAttribute("data-fam-action");
  if (action === "login") login();
  else if (action === "logout") { stopListening(); household = null; fb.signOut(auth); }
  else if (action === "invite" && household) openInvite();
  else if (action === "copy-code" && household) copyText(household.inviteCode, "초대 코드를 복사했어요");
  else if (action === "share-link" && household) {
    const link = inviteLink();
    if (navigator.share) {
      navigator.share({ title: "우리집 냉장고 초대", text: `${household.name}에 초대해요. 코드: ${household.inviteCode}`, url: link }).catch(() => {});
    } else copyText(link, "초대 링크를 복사했어요");
  }
});

document.addEventListener("submit", async (event) => {
  const form = event.target.closest ? event.target.closest("[data-fam-form]") : null;
  if (!form) return;
  event.preventDefault();
  if (busy) return;
  busy = true;
  const kind = form.getAttribute("data-fam-form");
  form.querySelectorAll("button").forEach((b) => { b.disabled = true; });
  try {
    const hid = kind === "join"
      ? await joinHousehold(form.elements.code.value)
      : await createHousehold(form.elements.name.value.trim() || `${me.name}네 냉장고`);
    enterHousehold(hid);
  } catch (err) {
    console.error(err);
    gateError = err && err.message && /[가-힣]/.test(err.message) ? err.message : "잠시 문제가 생겼어요. 다시 시도해 주세요.";
    showSetup();
  } finally {
    busy = false;
  }
});
