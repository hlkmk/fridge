# 우리집냉장고

가족이 같이 쓰는 냉장고 노트 웹앱이에요. 재료, 유통기한, 장보기 목록을 함께 보고 고칠 수 있어요.

- **보기**: 보기 링크만 있으면 로그인 없이 누구나 볼 수 있어요. 고치는 버튼은 보이지 않아요.
- **넣기·고치기·지우기**: 구글로 로그인한 우리집 구성원만 할 수 있어요.
- 처음 쓰는 사람이 "우리집"을 만들고, 같이 고칠 가족은 8자리 초대 코드나 초대 링크로 들어와요.
- 보기 링크는 "가족과 나누기" 창에서 언제든 끄고 켤 수 있어요. 끄면 구성원만 볼 수 있어요.
- 재료와 장보기 항목마다 누가 넣고 누가 고쳤는지 남아요.
- 가족 중 한 명이 고치면 다른 사람 화면에도 바로 반영돼요.

Firebase 설정 전(`js/firebase-config.js`가 비어 있을 때)에는 로그인 없이 그 브라우저에만 저장하는 방식으로 열려요.

### 보기 링크에 대해

보기 링크에는 20자리 우리집 ID가 들어 있어서 짐작해서 맞히기는 사실상 불가능해요. 하지만 링크가 퍼지면 누구나 냉장고 내용과 구성원 이름을 볼 수 있어요. 그럴 땐 보기 링크를 꺼 주세요. 초대 코드는 구성원만 볼 수 있는 곳에 따로 보관돼서 보기 링크로는 알 수 없어요.

## 파일 구성

| 파일 | 하는 일 |
| --- | --- |
| `index.html` | 앱 화면 전체 (처음 받은 시안 기반) |
| `js/family.js` | 구글 로그인, 우리집 만들기/초대, Firebase 실시간 저장 |
| `js/firebase-config.js` | 내 Firebase 프로젝트 정보 (직접 채워야 함) |
| `firestore.rules` | 데이터 보안 규칙: 보기 링크로 읽기, 구성원만 쓰기 |
| `firebase.json` | Firebase Hosting 배포, 규칙 파일 위치 |

## Firebase 준비하기 (한 번만)

1. [Firebase 콘솔](https://console.firebase.google.com/)에서 **프로젝트 추가**를 눌러 새 프로젝트를 만들어요. 무료 Spark 요금제면 충분해요.
2. **빌드 > Authentication > 시작하기 > 로그인 방법**에서 **Google**을 켜요.
3. **빌드 > Firestore Database > 데이터베이스 만들기**를 누르고, 위치는 `asia-northeast3 (서울)`, **프로덕션 모드**로 만들어요.
4. **프로젝트 설정(톱니바퀴) > 내 앱 > 웹(</>)**으로 앱을 등록하면 `firebaseConfig` 값이 나와요. 그 값을 `js/firebase-config.js`에 붙여 넣어요.
5. Firestore의 **규칙** 탭에 `firestore.rules` 내용을 붙여 넣고 **게시**해요.

## 웹에 올리기 (Firebase Hosting)

```bash
npm install -g firebase-tools
firebase login
firebase use --add        # 위에서 만든 프로젝트 선택
firebase deploy           # 웹사이트와 보안 규칙을 한 번에 올림
```

배포가 끝나면 `https://<프로젝트ID>.web.app` 주소가 나와요. 이 주소는 구글 로그인 허용 목록에 자동으로 들어가 있어요. 다른 주소(예: 내 도메인, GitHub Pages)에서 열려면 **Authentication > 설정 > 승인된 도메인**에 그 주소를 추가해야 해요.

## 내 컴퓨터에서 시험해 보기

`js/firebase-config.js`를 채운 뒤에 할 수 있고, Java 21 이상이 필요해요.

```bash
firebase emulators:start --project demo-fridge --only auth,firestore,hosting
```

브라우저에서 `http://localhost:5000/?emulator=1`을 열면 실제 데이터 대신 가짜 Firebase(에뮬레이터)에 연결돼요.
