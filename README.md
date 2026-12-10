# stitch-events

爆單柴柴 App 讀取嘅大型活動清單（啟德、會展等冇公開 API 嘅場館）。

- 檔案：`events.json`，App 每次打開會自動讀取，改完唔使更新 App。
- 資料人手整理自各場館官方網站，每個活動附 `source` 連結。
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

範圍：只收大型活動（約二千人以上）——啟德、亞博、西沙 GO PARK、西九等。紅館由 App 直接讀康文署開放數據；會展由每日自動程式讀取。
