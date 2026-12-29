# MCP 安裝後的端到端驗收

本文件是「安裝後的 MCP 伺服器能不能真的做事」的唯一維護來源。歷史數字有日期才有意義；每次重跑要更新下表的證據與限制。

## 為什麼需要這份

v0.8.0 的桌面版把 MCP 伺服器與 Node.js 執行環境一起安裝（sidecar），AI 端不需要另外裝 Node.js。這種「把執行環境一起送出去」的交付形式，風險不在伺服器能不能啟動，而在**安裝之後**能不能真的讀寫零件：啟動成功不代表能開檔、能出圖、能重開。

原本 CI 對安裝後的 sidecar 只做兩件事（`scripts/verify-windows-release-mcp.mjs`）：啟動 launcher、讀版本號、確認 live 埠生命週期。工具呼叫、零件／組合件／工程圖流程、匯出與重開都不在內，因此那條綠燈不能當成「安裝後可用」的證據。

## 三層驗收

| 層 | 執行位置 | 涵蓋 | 產物 |
|---|---|---|---|
| 手動隔離驗收 | 任何有 Node.js 的機器，指向 sidecar | 五步流程、逐檔簽章 | `out/mcp-acceptance/report.json` |
| 乾淨 Windows 驗收 | GitHub Actions `windows-latest` | 官方安裝檔靜默安裝後的同一套流程 | 同上，另加 `payload.json` |
| payload 位元比對 | 同上 | 已安裝的 `mcp/` 與發布暫存目錄逐檔雜湊 | `out/mcp-acceptance/payload.json` |

手動層與 CI 層跑的是同一支腳本 `scripts/verify-mcp-acceptance.mjs`，差別只在環境變數（`MCP_ACCEPTANCE_MODE`、`MCP_ACCEPTANCE_NOTE`、`MCP_ACCEPTANCE_LIMITATIONS`）與執行位置。

## 執行方式

手動（在版本庫之外的工作資料夾執行，避免驗收產物混進版本庫）：

```
node scripts/verify-mcp-acceptance.mjs <launcher 路徑> <工作資料夾> [報告路徑]
```

launcher 是安裝後的 `3d-craft-mcp.exe`。腳本會在呼叫端指定的工作資料夾下建立一個隨機的臨時目錄，並以空 `PATH` 啟動 sidecar，因此不依賴系統 Node.js，也不依賴使用者的家目錄；中文與空格的路徑條件由呼叫端指定的工作資料夾提供（2026-12-01 的手動層用的是倉庫外、中文＋空格的工作區）。

CI：`workflow_dispatch` 觸發 `.github/workflows/windows-release-package.yml`，在既有的安裝步驟之後接三步——安裝後的端到端驗收、已安裝 payload 與暫存 payload 的位元比對、靜默解除安裝後確認檔案已移除。2026-12-29 起再裝一次到含中文與空格的資料夾，工作資料夾也在中文路徑下，重跑啟動檢查、五步驗收、逐檔比對與解除安裝（`report-cjk.json`、`payload-cjk.json`）。報告隨 `windows-release-package` 產物保存 14 天。

## 驗收項目

腳本把流程分成五步，每一步的結果與耗時寫進 `report.json` 的 `steps`：

1. `initialize-tools-list-read-only-calls` — 連線、取得工具清單（不得重複）、呼叫 `live_status`／`session_status`／`command_reference` 等唯讀工具。
2. `part-build-save-export-reopen` — 建一個 40×30×10 的方塊，量體積，存成 `.3dbx`，匯出 STEP／STL／3MF，重開後體積仍相同。
3. `assembly-preview-mate-save-export-reopen` — 插入兩個零件、以重合配對，先 dry-run 預覽再實際套用，檢查干涉為 clear，存成 `.3dba`，匯出 STEP／CSV，重開後零件與配對狀態一致。
4. `drawing-plan-create-inspect-export-reopen` — 對零件出工程圖，檢查覆蓋率完整、無多餘標註，匯出 PDF／SVG／DXF，重開後尺寸清單一致。
5. `artifact-integrity` — 逐一檢查產物的檔頭簽章（STEP 以 `ISO-10303-21;` 開頭、3MF 是 ZIP、PDF 以 `%PDF-` 開頭、SVG 含 `<svg`、DXF 含 `SECTION`）與 BOM CSV 的 UTF-8 位元組標記。

產物檔名刻意使用 ASCII（例如 `part blank.3dbx`），因為驗收要涵蓋中文工作資料夾，檔名再混中文會讓「檔名編碼」與「工作目錄編碼」兩個變因混在一起。

## 已知限制

以下是**尚未**被證明的部分，不得當成已驗收：

1. **CI runner 是短命的**：它證明安裝檔與 sidecar 在一台乾淨的 Windows 機器上可用，不代表一般使用者機器上的 OneDrive 重新導向或防火牆都不影響。中文資料夾已驗，但是以 `/D` 指定的；Windows 帳號本身是中文的情況（`%LOCALAPPDATA%`、`%TEMP%` 也在中文路徑下）未驗。
2. **安裝檔以 `currentUser` 模式安裝**：安在 runner 的 `LOCALAPPDATA`，等於驗的是使用者層安裝，不是機器層安裝；機器層安裝未驗。
3. **Windows 以外未驗**：macOS 與 Linux 的 sidecar 打包方式不同，本文件只涵蓋 Windows。
4. **真實使用者流程未驗**：以 AI 代理（Claude Desktop／Claude Code 等）實際操作零件的完整旅程，仍以 `docs/manual-verification.html` 的人工清單為準。
5. **payload 比對只在 CI 有意義**：本機若沒有安裝過桌面版，比對的就是暫存目錄自己，證明不了安裝結果。

## 已量到的事實

| 日期 | 量測 | 結果 |
|---|---|---|
| 2026-12-01 | 手動隔離驗收（sidecar 來自 v0.8.0 發布暫存流程，非從簽章安裝檔解出） | 5/5 步、18 件產物、0 失敗；server stderr 只有啟動一行 |
| 2026-12-01 | 發布暫存 payload 檔數 | 1585 檔（`apps/desktop/src-tauri/resources/mcp`） |
| 2026-12-01 | **乾淨 Windows CI 驗收**（release run `46656656743`，來源 commit `65e71f18`；官方安裝檔靜默安裝於 ephemeral runner，`PATH` 為空、無系統 Node、`locale=zh-TW`、live 關閉） | 5/5 步、18 件產物、0 失敗；伺服器 0.8.0、39 個工具、堆基準 134217728 B；零件體積 12000、組合件 2 元件 1 配對且干涉 clear、工程圖 3 尺寸 |
| 2026-12-01 | **CI 的 payload 位元比對、升級與解除安裝檢查**（同 run） | payload 1585 檔、missing 0／extra 0／differing 0；0.7.1 → 0.8.0 原地升級、sidecar 重啟 2 輪埠位均釋放；靜默解除安裝後三個關鍵檔案已移除 |
| 2026-12-29 | **3D-Craft 0.1.0 乾淨 Windows CI 驗收**（run `52518108471`，來源 commit `e4d35129`） | 預設路徑與「王小明 的電腦」路徑各 5/5 步、18 件產物、0 失敗；payload 各 1990 檔、missing 0／extra 0／differing 0；兩次解除安裝後關鍵檔案已移除；3D-Builder 0.19.0 不受影響 |

CI 首跑（run `46653686379`，來源 commit `0cbfd8bc`）曾在 payload 位元比對紅燈：原地升級殘留 0.7.1 的舊資產 2 檔（`{"ok":false,"files":1585,"missing":0,"extra":2,"differing":0}`），根因是 NSIS 升級不刪除新包中已不存在的舊檔；`65e71f18` 以 `NSIS_HOOK_PREINSTALL` 清掉 `$INSTDIR\mcp` 後重派即全綠。此處記錄是為了說明**新關卡第一次就抓到了真實產品缺陷**，而非僅記綠燈。

手動層的限制：沒有可用的乾淨 Windows VM（Hyper-V 已啟用但無磁碟與安裝媒體，且需系統管理員權限）；官方安裝檔已下載並以 SHA-256 驗過，但沒有執行，因為它的 `currentUser` 安裝會改動主要使用者設定檔；受測 sidecar 由同一條 v0.8.0 暫存流程產生，不是從簽章安裝檔取出。

## 相關檔案

- 驗收腳本：`scripts/verify-mcp-acceptance.mjs`
- payload 比對：`scripts/verify-installed-mcp-payload.mjs`
- CI 流程：`.github/workflows/windows-release-package.yml`
- 桌面版啟動器：`apps/desktop/src-tauri/src/main.rs`
- 版本履歷：[桌面版版本履歷](desktop-release-history.md)
