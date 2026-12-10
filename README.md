# stitch-events

爆單柴柴 App 讀取嘅大型活動清單（啟德、會展等冇公開 API 嘅場館）。

- `events.json` 由人手按各場館官方網站整理，每個活動附 `source` 連結。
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
