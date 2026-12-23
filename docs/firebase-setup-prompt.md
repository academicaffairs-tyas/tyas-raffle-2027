# 給 Claude in Chrome 的 Firebase 設定指令

使用方式：在 Chrome 開啟 Claude 擴充功能的側邊面板，把下面「指令開始」到「指令結束」之間的全部內容貼上送出。完成後，把它回報的 `firebaseConfig` 與管理員 UID 貼回原本的 Claude Code 對話。

---

指令開始

請在 Firebase 主控台幫我完成一個新專案的設定。請一步一步做，每完成一個步驟簡短回報。遇到下列情況請停下來問我，不要自行決定：要選擇 Google 帳號、要輸入或設定任何密碼、出現付費或升級方案（Blaze）的畫面、出現權限不足或無法建立專案的訊息、畫面與下面描述明顯不同而無法判斷。全程不要啟用任何付費方案，也不要啟用下面沒有提到的服務。

1. 開啟 https://console.firebase.google.com 。如果需要選擇帳號，先問我要用哪一個。
2. 建立新專案，名稱 `tyas-raffle-2027`。Google Analytics 選擇不啟用。如果出現無法建立專案的訊息，停下來把訊息原文告訴我。
3. 進入專案後，到「建構 > Firestore Database」，按「建立資料庫」。版本選 Standard（標準版），位置選 `asia-east1 (Taiwan)`，模式選「正式版模式（production mode）」，完成建立。
4. 到「建構 > Authentication」，按「開始使用」。在「登入方式」啟用「電子郵件/密碼」，只開第一個開關，不要開「電子郵件連結（無密碼登入）」，儲存。
5. 在 Authentication 的「設定 > 使用者動作」，取消勾選「啟用建立（註冊）」並儲存。找不到這個選項就略過並在最後告訴我。
6. 在 Authentication 的「使用者」分頁按「新增使用者」。Email 請先問我要用哪一個；密碼欄請停下來讓我自己輸入，不要替我產生或輸入密碼。建立後，把這位使用者的「使用者 UID」記下來。
7. 回到 Firestore Database 的「資料」分頁，按「啟動集合」。集合 ID 填 `admins`，文件 ID 填上一步的使用者 UID，新增一個欄位：名稱 `email`、類型 string、值為該使用者的 Email，儲存。
8. 到 Firestore Database 的「規則」分頁，把編輯器內原有內容全部刪除，貼上下面「規則開始」到「規則結束」之間的全部內容（不含那兩行標記），按「發布」。發布後確認畫面沒有顯示語法錯誤。
9. 到 Authentication 的「設定 > 已授權網域」，先問我 GitHub 帳號名稱，然後新增網域 `<GitHub 帳號>.github.io`。
10. 到左上角齒輪「專案設定 > 一般」，捲到「您的應用程式」，按網頁圖示（`</>`）新增網頁應用程式，暱稱填 `raffle-web`，不要勾選 Firebase Hosting，按「註冊應用程式」。
11. 註冊後畫面會顯示一段 `const firebaseConfig = { ... }`。請把大括號內的完整內容原樣回報給我（包含 apiKey、authDomain、projectId、storageBucket、messagingSenderId、appId）。
12. 最後整理回報：專案 ID、管理員 UID、firebaseConfig 全文，以及任何略過或與描述不同的步驟。

規則開始
rules_version = '2';
service cloud.firestore {
  match /databases/{database}/documents {

    // 管理員 = 已登入，且 Firebase 主控台的 admins 集合裡有他的 UID。
    function isAdmin() {
      return request.auth != null
        && exists(/databases/$(database)/documents/admins/$(request.auth.uid));
    }
    function publicConfig() {
      return get(/databases/$(database)/documents/config/public).data;
    }
    function secretConfig() {
      return get(/databases/$(database)/documents/config/secret).data;
    }
    function stateConfig() {
      return get(/databases/$(database)/documents/config/state).data;
    }

    // 只能在 Firebase 主控台編輯。登入者只能確認自己是不是管理員。
    match /admins/{uid} {
      allow get: if request.auth != null && request.auth.uid == uid;
      allow list, write: if false;
    }

    // 活動名稱、主題、報到是否開放：所有人可讀。
    match /config/public {
      allow read: if true;
      allow write: if isAdmin();
    }
    // 其餘設定（報到碼、抽獎狀態）：僅管理員。
    match /config/{docId} {
      allow read, write: if isAdmin();
    }

    // 自助報到頁用的公開名單：只有姓名、桌號、同行人數。
    match /guests/{id} {
      allow read: if true;
      allow write: if isAdmin();
    }

    match /people/{id}  { allow read, write: if isAdmin(); }
    match /prizes1/{id} { allow read, write: if isAdmin(); }
    match /prizes2/{id} { allow read, write: if isAdmin(); }

    // 報到紀錄。文件 ID 必須是「報到碼_名單ID」，所以沒有 QR 上的報到碼就無法報到。
    match /checkins/{docId} {
      allow get: if true;
      allow list, update, delete: if isAdmin();
      allow create: if isAdmin() || (
        publicConfig().checkinOpen == true
        && request.resource.data.keys().hasOnly(['pid', 'at', 'by'])
        && request.resource.data.keys().hasAll(['pid', 'at', 'by'])
        && request.resource.data.pid is string
        && request.resource.data.by == 'self'
        && request.resource.data.at == request.time
        && secretConfig().checkinCode is string
        && secretConfig().checkinCode.size() >= 4
        && docId == secretConfig().checkinCode + '_' + request.resource.data.pid
        && exists(/databases/$(database)/documents/guests/$(request.resource.data.pid))
      );
    }

    // 抽獎紀錄：只能新增，不能修改；只有測試模式下才能刪除。
    match /log/{id} {
      allow read, create: if isAdmin();
      allow update: if false;
      allow delete: if isAdmin() && stateConfig().testMode == true;
    }
  }
}
規則結束

指令結束
