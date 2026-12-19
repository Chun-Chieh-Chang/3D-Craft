# 版本規則

2026-12-03 使用者裁定：**只在發行時升版，以一個指令完成**；畫面顯示的版本要能看出這個建置離發行版多遠。

## 1. 版本號的意義（SemVer `主.次.修`）

| 升哪一位 | 什麼時候 | 例 |
|---|---|---|
| 修（patch） | 修缺陷、小改，檔案格式不變 | 0.8.0 → 0.8.1 |
| 次（minor） | 新增功能群；或零件／組合件／工程圖的格式版本升了（舊版程式會拒絕新檔） | 0.8.1 → 0.9.0 |
| 主（major） | 舊版存的檔案，新版不再能開 | 0.9.0 → 1.0.0 |

- 版本號只在**發行時**改，不隨每次推送改。兩次發行之間的建置，用第 3 節的標示區分。
- 一次發行含多種變更時，取最高的那一位。
- 版本號只有三個整數，例如 `1.2.3`。`1.2`、`01.2.3`、`1.2.3-rc1` 一律拒絕，不會自動修正。

## 2. 升版指令

```powershell
node scripts/version.mjs bump minor
```

- 只接受 `patch`、`minor`、`major`，而且工作樹必須乾淨（沒有未提交的變更）。目標標籤 `v<版本>` 已經存在時拒絕。
- 會把新版本寫到四個地方，再提交 `chore(desktop): bump the desktop app to <版本>`，並打附註標籤 `v<版本>`：
  - `apps/desktop/src-tauri/tauri.conf.json`：**唯一的來源**，建置與畫面都讀這裡；
  - `apps/desktop/src-tauri/Cargo.toml`、`apps/desktop/src-tauri/Cargo.lock`：桌面程式；
  - `apps/mcp/src/main.ts` 的 `VERSION`：MCP 伺服器回報的版本。
- **不會推送**。要發行時，自己推送提交與標籤：`git push origin HEAD v<版本>`。
- 先看結果、不寫任何檔案：`node scripts/version.mjs bump minor --dry-run`。
- 建置、驗收與發行後的紀錄照[桌面版版本履歷](desktop-release-history.md)的「升版與重建 SOP」，並在該檔補一列。

## 3. 畫面上的版本

左上角的版本在建置時由 `apps/web/dev/appVersion.ts` 算出，依據是 `git describe`：

| 建置的內容 | 顯示 |
|---|---|
| 正好是發行標籤 `v0.8.0`，沒有未提交的變更 | `v0.8.0` |
| `v0.8.0` 之後第 34 個提交 `9b80d3b6` | `v0.8.0+34.9b80d3b6` |
| 同上，但有未提交的變更 | `v0.8.0+34.9b80d3b6.dirty` |
| 找不到這個版本的標籤（例如沒有抓標籤的複本） | `v0.8.0+9b80d3b6` |
| 沒有 git | `v0.8.0+unknown` |

- GitHub Pages 每次推送 `main` 都會重新部署，所以它通常顯示 `+N.提交`。只有發行標籤上的建置才顯示純版本號。
- 這個標示是為了不再發生 2026-11-14 的情況：從未提交的變更建置的驗收包顯示「0.4.0」，但內容與正式版 `v0.4.0` 不同（見[版本履歷](desktop-release-history.md)）。現在這種包會顯示 `.dirty`。
- CI 的建置以 `fetch-depth: 0` 取出完整歷史與標籤，否則算不出距離。

## 4. 檢查

- `node scripts/version.mjs check`：四個地方的版本相同，而且每個檔案只出現一次。
- `npm run lint:repo` 也做這項檢查，所以推送前（`npm run prepush`）與三平台 CI 都會擋下不一致。
- 測試：`tests/phase5/versioning.test.ts`（標示的每一種情況；升版寫入四處且其餘內容不變；漏改或重複的地方會被點名；不合法的版本與升版種類會被拒絕）。
