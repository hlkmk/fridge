/* 우리집 냉장고 서비스 워커
   - 화면 파일(같은 주소의 html, js, 그림)을 휴대폰에 저장해 두어요.
   - 새 버전이 바로 보이도록 html/js는 먼저 인터넷에서 받고, 안 되면 저장된 것을 써요.
   - 그림·아이콘은 저장된 것을 먼저 써서 빨리 보여줘요.
   - Firebase 등 다른 주소의 요청은 건드리지 않아요. */
const CACHE = "woorijip-fridge-v1";
const CORE = [
  "./",
  "./index.html",
  "./js/family.js",
  "./js/firebase-config.js",
  "./manifest.webmanifest",
  "./img/tiger-fridge.webp",
  "./img/icons/icon-192.png",
  "./img/icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(CORE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  const isAsset = /\.(png|webp|jpg|jpeg|svg|webmanifest)$/i.test(url.pathname);
  if (isAsset) {
    event.respondWith(
      caches.match(req).then((hit) => hit || fetch(req).then((res) => {
        if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
        return res;
      }))
    );
    return;
  }

  // html, js: 인터넷 먼저, 안 되면 저장된 것
  event.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: req.mode === "navigate" })
      .then((hit) => hit || (req.mode === "navigate" ? caches.match("./index.html") : undefined))
      .then((hit) => hit || Response.error()))
  );
});
