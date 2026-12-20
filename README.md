# stitch-events

爆單柴柴 App 讀取嘅大型活動清單（啟德、會展等冇公開 API 嘅場館）。

- `events.json`：啟德主場館、啟德體藝館同亞博嘅活動每日由 `scripts/fetch-venues.mjs` 讀取官方網站自動更新；其他場館（例如西沙 GO PARK）由人手整理。每個活動附 `source` 連結。
- `hkcec.json` 每日由維護者部 Mac 嘅排程（`scripts/mac-daily-update.sh`）讀取會展官方活動日曆，自動更新（會展網站會擋雲端伺服器，所以唔用 GitHub Actions）。內容有改動先會寫入，`updated` 記錄資料上次更新時間。
- App 開啟時會讀取兩份清單，資料更新後毋須另行更新 App。
- 時間一律香港時間；官方未公佈嘅時間／片長寫 `null`，唔好估。

## 加活動
喺 `events` 加一個：
```json
{
  "id": "ktsp-例子-2027",
  "title": "活動名",
  "venue": "啟德主場館",
  "area": "啟德",
  "category": "concert",
  "shows": [{ "date": "2027-01-01", "start": "19:30" }],
  "durationMin": null,
  "source": "https://官方活動頁"
}
```
`category`：concert / sport / show / exhibition。

範圍包括啟德、亞博、西沙 GO PARK、西九等場館嘅大型活動（約二千人以上）。App 直接讀取康文署開放數據，顯示紅館同伊館嘅演出。

## 會展清單

用 Node.js 20 執行 `node --test`，測試會使用已儲存嘅 HTML。每日排程通過測試後執行 `node scripts/fetch-hkcec.mjs`，有改動先 commit + push；失敗會喺 Mac 彈通知。如果結果冇活動，或者少過現有清單活動數量嘅三成，程式會報錯並保留原有檔案。

## 啟德／亞博清單

`node scripts/fetch-venues.mjs` 由同一個每日排程執行（會展之後），直接改 `events.json`：

- **啟德**：由官方 sitemap 搵活動頁，逐頁讀標題、日期、時間、場地；只收主場館同體藝館，聯賽常規賽等細型賽事唔收。`www.` 網址會彈防機械人驗證，所以用冇 `www` 嘅官方網址。一日有幾場就只列最後一場，`note` 會註明。
- **亞博**：由「即將舉行」列表讀活動，再讀每個活動頁嘅官方開場（同結束）時間；只收演唱會、體育、特備節目同展覽，考試、宗教聚會等唔收。官方只寫成段時間（例如 1月7日 07:30 至 1月10日 22:00）就逐日寫 `start: null`，`note` 抄返官方時段。
- 程式加嘅活動有 `importKey`（例如 `awe:25540`、`kaitak:<網址>`）。以前人手加嘅同一活動會自動對返，保留原本 `id` 同標題，其餘資料跟官網。
- 程式對唔到嘅人手活動原封不動保留；已完場（最後一日早過今日）嘅活動會刪走；官網冇咗嘅自動活動（例如取消）會刪走。
- 一個網站讀唔到，該場館嘅活動維持原狀，其他照常更新；讀到嘅活動少過現有清單三成亦當失敗。失敗會喺 Mac 彈通知。

想人手改程式管理嘅活動：刪走佢嘅 `importKey` 冇用（會再對返）；可以喺 `scripts/fetch-venues.mjs` 調整篩選規則。
