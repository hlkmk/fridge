// 우리집냉장고: 구글 로그인 + 가족(우리집) 공유 + Firestore 실시간 저장
// - 보기 링크(?view=우리집ID)를 아는 사람은 로그인 없이 볼 수 있어요 (보기 전용).
// - 넣고 고치고 지우기는 로그인한 우리집 구성원만 할 수 있어요.
import { firebaseConfig } from "./firebase-config.js";

const SDK = "https://www.gstatic.com/firebasejs/13.5.1/";
const ITEM_COLLECTIONS = ["ingredients", "shopping", "wishes"];
const META_KEYS = ["addedBy", "addedByName", "updatedBy", "updatedByName", "updatedAt"];
const CODE_CHARS = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
// 보기 전용일 때도 누를 수 있는 버튼 (화면 이동, 필터, 메뉴 추천, 백업 받기)
const VIEW_ALLOWED = ["goto-tab", "goto-expiry", "goto-shopping", "open-storage", "filter-category", "filter-storage",
  "suggest-menus", "close-sheet", "export-json"];

const app = window.fridgeApp;
const esc = app.esc;
const icon = app.icon;
const rootEl = () => document.getElementById("root");

let fb = null;          // firebase modules
let auth = null;
let fs = null;          // firestore instance
let me = null;          // { uid, name, photo }
let household = null;   // { id, name, members, memberNames, publicView }
let mode = "member";    // "member": 구성원(고치기 가능), "view": 보기 전용
let unsubs = [];
let lists = { ingredients: [], shopping: [], wishes: [] };
let loaded = { ingredients: false, shopping: false, wishes: false };
let remote = { ingredients: new Map(), shopping: new Map(), wishes: new Map() }; // id -> { json, meta }
let gateError = "";
let busy = false;

const params = new URLSearchParams(location.search);
let joinParam = (params.get("join") || "").toUpperCase();
const viewParam = (params.get("view") || "").replace(/[^A-Za-z0-9]/g, "");

/* ---------------- 홈 화면에 추가 (앱처럼 설치) ---------------- */
let installPrompt = window.__fridgeInstallPrompt || null;
window.addEventListener("fridge-install-ready", () => { installPrompt = window.__fridgeInstallPrompt; });
const isStandalone = () =>
  ["standalone", "fullscreen", "minimal-ui"].some((m) => window.matchMedia(`(display-mode: ${m})`).matches) ||
  window.navigator.standalone === true;
// 앱으로 열려 있으면 html에 표시를 달아 바로가기 버튼을 CSS로도 숨겨요.
function markStandalone() { document.documentElement.classList.toggle("is-app", isStandalone()); }
markStandalone();
window.matchMedia("(display-mode: standalone)").addEventListener?.("change", () => { markStandalone(); refreshInstallButtons(); });
// 서비스 워커: 화면 파일을 휴대폰에 저장해 두어 설치가 되고, 다시 열 때 빨라져요.
if ("serviceWorker" in navigator && window.isSecureContext) {
  window.addEventListener("load", () => navigator.serviceWorker.register("./sw.js").catch(() => {}));
}
window.addEventListener("beforeinstallprompt", (event) => {
  event.preventDefault();
  installPrompt = event;
});
window.addEventListener("appinstalled", () => {
  installPrompt = null;
  app.showToast("홈 화면에 우리집 냉장고를 추가했어요");
  refreshInstallButtons();
});
function installButton(extraClass) {
  if (isStandalone()) return "";
  return `<button type="button" class="btn btn-soft btn-sm install-btn ${extraClass || ""}" data-fam-action="install">${icon("download", 14)} 홈 화면에 추가</button>`;
}
function refreshInstallButtons() {
  if (isStandalone()) document.querySelectorAll(".install-btn").forEach((b) => b.remove());
}
async function installApp() {
  installPrompt = installPrompt || window.__fridgeInstallPrompt;
  if (!installPrompt && "serviceWorker" in navigator) {
    // 처음 여는 순간에는 크롬이 설치 준비를 아직 못 끝냈을 수 있어서 잠깐 기다려요.
    app.showToast("설치 준비 중이에요…");
    await new Promise((res) => {
      const t = setTimeout(res, 3000);
      window.addEventListener("fridge-install-ready", () => { clearTimeout(t); res(); }, { once: true });
    });
    installPrompt = installPrompt || window.__fridgeInstallPrompt;
  }
  if (installPrompt) {
    const prompt = installPrompt;
    installPrompt = null;
    window.__fridgeInstallPrompt = null;
    prompt.prompt();
    try { await prompt.userChoice; } catch (e) { /* ignore */ }
    return;
  }
  const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
  app.openSheet("홈 화면에 추가하기", ios
    ? `<ol class="install-steps">
        <li>사파리 아래쪽 <strong>공유 버튼</strong>(네모에 위쪽 화살표)을 눌러요.</li>
        <li><strong>홈 화면에 추가</strong>를 눌러요.</li>
        <li>오른쪽 위 <strong>추가</strong>를 누르면 끝이에요.</li>
      </ol>`
    : `<ol class="install-steps">
        <li>크롬 오른쪽 위 <strong>⋮</strong> 메뉴를 눌러요.</li>
        <li><strong>홈 화면에 추가</strong> 또는 <strong>앱 설치</strong>를 눌러요.</li>
        <li><strong>추가</strong>(또는 <strong>설치</strong>)를 누르면 호랑이 아이콘이 생겨요.</li>
      </ol>
      <p class="install-note">메뉴에 <strong>앱 설치</strong>가 없고 <strong>홈 화면에 추가</strong>만 보이면, 예전에 만든 바로가기가 있거나 크롬이 아직 준비 중이에요. 홈 화면의 예전 아이콘을 지우고, 이 페이지를 한 번 새로고침한 뒤 다시 눌러 주세요.</p>`);
}

/* ---------------- 빠른 시작: 마지막으로 본 화면을 기억해 두었다가 바로 보여줘요 ---------------- */
const CACHE_KEY = "woorijip-fridge-cache-v1";
let previewing = false;
function readCache() {
  try { return JSON.parse(localStorage.getItem(CACHE_KEY) || "null"); } catch (e) { return null; }
}
function writeCache() {
  if (mode !== "member" || !me || !household) return;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify({
      uid: me.uid, name: me.name, household, lists: { ingredients: lists.ingredients, shopping: lists.shopping, wishes: lists.wishes }
    }));
  } catch (e) { /* 저장 공간이 없으면 넘어가요 */ }
}
function clearCache() { try { localStorage.removeItem(CACHE_KEY); } catch (e) { /* ignore */ } }
function showCachedPreview() {
  const cache = readCache();
  if (!cache || !cache.household || viewParam || joinParam) return;
  previewing = true;
  me = { uid: cache.uid, name: cache.name, photo: "" };
  household = cache.household;
  mode = "member";
  lists = { ingredients: cache.lists.ingredients || [], shopping: cache.lists.shopping || [], wishes: cache.lists.wishes || [] };
  window.__fridgeSync = () => {
    app.setData(...ITEM_COLLECTIONS.map((c) => lists[c].map((i) => ({ ...i }))));
    app.showToast("연결하는 중이에요. 잠시 뒤 다시 눌러 주세요");
  };
  window.fridgeFamilyBar = familyBar;
  app.setData(...ITEM_COLLECTIONS.map((c) => lists[c].map((i) => ({ ...i }))));
  rootEl().innerHTML = "";
  app.render();
}

/* ---------------- start ---------------- */
if (!firebaseConfig || !firebaseConfig.apiKey) {
  app.startLocal();
  app.showToast("Firebase 설정 전이라 이 브라우저에만 저장돼요");
} else {
  showCachedPreview();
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
  try {
    fs = fb.initializeFirestore(fbApp, {
      ignoreUndefinedProperties: true,
      localCache: fb.persistentLocalCache({ tabManager: fb.persistentMultipleTabManager() })
    });
  } catch (e) {
    fs = fb.initializeFirestore(fbApp, { ignoreUndefinedProperties: true });
  }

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
  me = user ? { uid: user.uid, name: user.displayName || (user.email ? user.email.split("@")[0] : "가족"), photo: user.photoURL || "" } : null;
  if (viewParam && !joinParam) {
    if (me && (await isMember(viewParam))) enterHousehold(viewParam, "member");
    else enterHousehold(viewParam, "view");
    return;
  }
  if (!me) { previewing = false; clearCache(); showLogin(); return; }
  const cache = readCache();
  if (!joinParam && cache && cache.uid === me.uid && cache.household && cache.household.id) {
    // 지난번 우리집으로 바로 들어가요 (못 들어가면 아래 onLost가 처리)
    enterHousehold(cache.household.id, "member");
    return;
  }
  showGate(`<div class="card"><p class="s" style="text-align:center">우리집 찾는 중…</p></div>`);
  try {
    const userSnap = await fb.getDoc(fb.doc(fs, "users", me.uid));
    const hid = userSnap.exists() ? userSnap.data().householdId : null;
    if (hid && !joinParam && (await isMember(hid))) { enterHousehold(hid, "member"); return; }
    showSetup();
  } catch (err) {
    console.error(err);
    gateError = "정보를 불러오지 못했어요. 잠시 뒤 다시 시도해 주세요.";
    showSetup();
  }
}

async function isMember(hid) {
  if (!me) return false;
  try {
    const snap = await fb.getDoc(fb.doc(fs, "households", hid));
    return snap.exists() && (snap.data().members || []).indexOf(me.uid) !== -1;
  } catch (e) { return false; }
}

/* ---------------- screens ---------------- */
function showGate(inner) {
  window.__fridgeSync = null;
  window.fridgeFamilyBar = null;
  document.body.classList.remove("view-only");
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
    <section class="card" style="overflow:hidden">
      <img class="gate-art" src="img/tiger-fridge.webp" alt="바구니를 든 분홍 호랑이가 냉장고 문을 여는 그림" />
      <p class="hero-badge">${icon("heart", 13)} 우리집 냉장고</p>
      <h1 class="font-display" style="margin-top:0.7rem">가족이 함께 쓰는<br/>냉장고 노트</h1>
      <p class="s">구글 계정으로 로그인하면 가족과 재료·유통기한·장보기 목록을 실시간으로 함께 볼 수 있어요. 누가 넣었는지도 남아요.</p>
      ${joinParam ? `<p class="s" style="color:var(--accent-deep);font-weight:700">초대 코드 ${esc(joinParam)}로 들어가려면 먼저 로그인해 주세요.</p>` : ""}
      <button type="button" class="btn btn-accent" data-fam-action="login">구글로 로그인</button>
      ${installButton()}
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
  if (mode === "view") {
    return `<div class="fam-bar view">
      <span class="home">${icon("fridge", 16)} ${esc(household.name)}</span>
      <span class="members"><span class="member">보기 전용</span></span>
      ${me
        ? `<button type="button" class="btn btn-soft btn-sm" data-fam-action="to-setup">초대 코드 넣고 같이 쓰기</button>`
        : `<button type="button" class="btn btn-accent btn-sm" data-fam-action="login">로그인하고 고치기</button>`}
      ${installButton()}
    </div>`;
  }
  const members = (household.members || []).map((uid) => {
    const name = (household.memberNames || {})[uid] || "가족";
    return `<span class="member${uid === me.uid ? " me" : ""}">${esc(name)}</span>`;
  }).join("");
  return `<div class="fam-bar">
      <span class="home">${icon("fridge", 16)} ${esc(household.name)}</span>
      <span class="members" aria-label="가족 구성원">${members}</span>
      <button type="button" class="btn btn-soft btn-sm" data-fam-action="invite">가족 초대</button>
      ${installButton()}
      <button type="button" class="text-btn" data-fam-action="logout">로그아웃</button>
    </div>`;
}

let inviteCode = "";
const appUrl = () => `${location.origin}${location.pathname}`;
const inviteLink = () => `${appUrl()}?join=${inviteCode}`;
const viewLink = () => `${appUrl()}?view=${household.id}`;

async function openInvite() {
  if (!inviteCode) {
    const snap = await fb.getDoc(fb.doc(fs, "households", household.id, "private", "invite")).catch(() => null);
    inviteCode = snap && snap.exists() ? snap.data().code : "";
  }
  const on = household.publicView === true;
  app.openSheet("가족과 나누기", `
    <h3 class="font-display">같이 고칠 가족 초대</h3>
    <p class="form-note">구글로 로그인한 뒤 이 코드를 넣으면 재료를 넣고 고칠 수 있어요. 함께 쓸 가족에게만 보내 주세요.</p>
    <p class="invite-code">${esc(inviteCode || "…")}</p>
    <div class="backup-btns">
      <button type="button" class="btn btn-accent" data-fam-action="share-invite">초대 링크 보내기</button>
      <button type="button" class="btn btn-soft" data-fam-action="copy-code">코드 복사</button>
    </div>
    <h3 class="font-display" style="margin-top:1.4rem">보기 링크</h3>
    <p class="form-note">${on
      ? "이 링크가 있으면 로그인 없이 냉장고를 볼 수 있어요. 고치기는 안 돼요."
      : "보기 링크가 꺼져 있어요. 지금은 구성원만 볼 수 있어요."}</p>
    ${on ? `<p class="form-note" style="margin-top:0.5rem;word-break:break-all">${esc(viewLink())}</p>` : ""}
    <div class="backup-btns">
      ${on ? `<button type="button" class="btn btn-accent" data-fam-action="share-view">보기 링크 보내기</button>` : ""}
      <button type="button" class="btn btn-outline" data-fam-action="toggle-view">${on ? "보기 링크 끄기" : "보기 링크 켜기"}</button>
    </div>`);
}

async function shareOrCopy(title, text, link, doneMsg) {
  if (navigator.share) { navigator.share({ title, text, url: link }).catch(() => {}); return; }
  copyText(link, doneMsg);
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
    memberNames: { [me.uid]: me.name }, publicView: true, createdAt: new Date().toISOString()
  });
  await fb.setDoc(fb.doc(fs, "households", ref.id, "private", "invite"), { code });
  await fb.setDoc(fb.doc(fs, "invites", code), { householdId: ref.id, createdBy: me.uid });
  await fb.setDoc(fb.doc(fs, "users", me.uid), { householdId: ref.id });
  return ref.id;
}

async function joinHousehold(rawCode) {
  const code = rawCode.trim().toUpperCase().replace(/[^A-Z0-9]/g, "");
  const inv = await fb.getDoc(fb.doc(fs, "invites", code)).catch(() => null);
  if (!inv || !inv.exists()) throw new Error("초대 코드를 찾을 수 없어요. 다시 확인해 주세요.");
  const hid = inv.data().householdId;
  // 규칙이 users 문서의 joinCode로 초대 코드를 확인해요 (코드는 우리집 문서에 남지 않아요)
  await fb.setDoc(fb.doc(fs, "users", me.uid), { householdId: hid, joinCode: code });
  if (!(await isMember(hid))) {
    await fb.updateDoc(fb.doc(fs, "households", hid), {
      members: fb.arrayUnion(me.uid),
      [`memberNames.${me.uid}`]: me.name
    });
  }
  return hid;
}

function enterHousehold(hid, nextMode) {
  stopListening();
  mode = nextMode || "member";
  inviteCode = "";
  if (mode === "member" && (joinParam || viewParam)) {
    joinParam = "";
    history.replaceState(null, "", location.pathname);
  }
  if (!previewing) {
    household = null;
    lists = { ingredients: [], shopping: [], wishes: [] };
  }
  loaded = { ingredients: false, shopping: false, wishes: false };
  remote = { ingredients: new Map(), shopping: new Map(), wishes: new Map() };
  if (!previewing) showGate(`<div class="card"><p class="s" style="text-align:center">냉장고 문 여는 중…</p></div>`);

  const onLost = (err) => {
    console.error(err);
    stopListening();
    previewing = false;
    clearCache();
    if (mode === "view") { showViewBlocked(); return; }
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
    }, (err) => {
      // 목록 하나를 못 읽어도 앱 전체를 막지 않아요 (예: 보안 규칙을 아직 안 바꿨을 때)
      console.error(col, err);
      loaded[col] = true;
      paint();
    }));
  });
}

function showViewBlocked() {
  showGate(`<section class="card">
      <h1 class="font-display">이 링크로는 볼 수 없어요</h1>
      <p class="s">링크가 잘못됐거나, 가족이 보기 링크를 꺼 두었어요. 우리집 구성원이라면 로그인해 주세요.</p>
      ${me ? `<button type="button" class="btn btn-soft" data-fam-action="to-setup">내 우리집으로 가기</button>`
           : `<button type="button" class="btn btn-accent" data-fam-action="login">구글로 로그인</button>`}
    </section>`);
}

function viewOnlySync() {
  // 보기 전용: 바뀐 내용을 되돌리고 안내만 해요
  app.setData(...ITEM_COLLECTIONS.map((c) => lists[c].map((i) => ({ ...i }))));
  app.showToast(me ? "고치려면 초대 코드로 우리집에 들어와 주세요" : "고치려면 로그인해 주세요");
}

function paint() {
  if (!household || ITEM_COLLECTIONS.some((c) => !loaded[c])) return;
  const first = typeof window.__fridgeSync !== "function" || previewing;
  previewing = false;
  window.__fridgeSync = mode === "view" ? viewOnlySync : syncToCloud;
  document.body.classList.toggle("view-only", mode === "view");
  window.fridgeFamilyBar = familyBar;
  const copy = (col) => (mode === "view" ? lists[col].map((i) => ({ ...i })) : lists[col]);
  app.setData(copy("ingredients"), copy("shopping"), copy("wishes"));
  if (first && !document.querySelector("#root .fam-bar")) rootEl().innerHTML = "";
  app.render();
  writeCache();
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
  if (!household || mode !== "member" || !me) return;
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

// 보기 전용이면 고치는 버튼은 앱보다 먼저 가로채요
document.addEventListener("click", (event) => {
  if (mode !== "view" || !household) return;
  const el = event.target.closest ? event.target.closest("[data-action]") : null;
  if (!el || VIEW_ALLOWED.indexOf(el.getAttribute("data-action")) !== -1) return;
  event.stopPropagation();
  event.preventDefault();
  app.showToast(me ? "고치려면 초대 코드로 우리집에 들어와 주세요" : "고치려면 로그인해 주세요");
}, true);
document.addEventListener("submit", (event) => {
  if (mode !== "view" || !household || event.target.closest("[data-fam-form]")) return;
  event.stopPropagation();
  event.preventDefault();
  app.showToast(me ? "고치려면 초대 코드로 우리집에 들어와 주세요" : "고치려면 로그인해 주세요");
}, true);

document.addEventListener("click", (event) => {
  const el = event.target.closest ? event.target.closest("[data-fam-action]") : null;
  if (!el) return;
  const action = el.getAttribute("data-fam-action");
  if (action === "install") { installApp(); return; }
  if (!fb) return;
  if (action === "login") login();
  else if (action === "logout") { stopListening(); household = null; clearCache(); fb.signOut(auth); }
  else if (action === "invite" && household) openInvite();
  else if (action === "to-setup" && me) { stopListening(); household = null; showSetup(); }
  else if (action === "copy-code" && inviteCode) copyText(inviteCode, "초대 코드를 복사했어요");
  else if (action === "share-invite" && inviteCode) {
    shareOrCopy("우리집 냉장고 초대", `${household.name}에 초대해요. 코드: ${inviteCode}`, inviteLink(), "초대 링크를 복사했어요");
  } else if (action === "share-view" && household) {
    shareOrCopy("우리집 냉장고 보기", `${household.name} 냉장고를 볼 수 있는 링크예요.`, viewLink(), "보기 링크를 복사했어요");
  } else if (action === "toggle-view" && household && mode === "member") {
    const next = household.publicView !== true;
    fb.updateDoc(fb.doc(fs, "households", household.id), { publicView: next })
      .then(() => { household.publicView = next; openInvite(); app.showToast(next ? "보기 링크를 켰어요" : "보기 링크를 껐어요"); })
      .catch(() => app.showToast("바꾸지 못했어요. 다시 시도해 주세요."));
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
