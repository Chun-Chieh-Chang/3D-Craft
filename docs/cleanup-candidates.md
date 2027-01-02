# 清理盤點與保留政策

更新日期：2027-01-02。舊盤點已封存於[2026-10-07至10-20紀錄](archive/cleanup-through-2026-10-20.md)，其中當時的刪除限制、數量和本機路徑不作今天的清理判定。

## 2027-01-02：分級清理測試暫存、編譯產物與舊分支

使用者看過風險分級後，核准刪除低風險與中風險項目。D 槽可用空間由 301.6 GB 增為 322.5 GB；逐項量測合計約 17 GB，差額未查。

| 風險 | 項目 | 大小 | 理由或代價 |
|---|---|---|---|
| 低 | `out/csp`、`out/big-run` | 2.3 GB | 一次性測試產物，沒有引用 |
| 低 | `out/m1-go` | 1.4 GB | M1 驗收的編譯結果，結論在 [DEV_LOG](../DEV_LOG.md)；重跑 `scripts/verify-m1-resilience.mjs` 前要重新編譯 |
| 低 | `out/e2e-webview2-profile`、`…profile2`、`…profile3`、`out/e2e-profile-fresh` | 0.96 GB | 測試用瀏覽器暫存，會自動重建 |
| 低 | `out/ops-ci`、`out/engine` 的兩個 `.exe` | 167 MB | 從 CI 取回的安裝檔與報告、舊執行檔；`out/engine` 的量測紀錄保留 |
| 中 | `apps/desktop/src-tauri/target`、`native/target`、`native/fuzz/target` | 9.1 GB | 編譯快取；下次建置要從頭編譯 |
| 中 | `.claude/worktrees/m4-speed`、`mf-probe`（空殼） | 3.4 GB | M4 已停；量測原始輸出在 `scratch/m4-windows/out`，刪除前比對相同 |

- **刪除的本機分支**（Git 清掉舊物件之前，可用 `git branch <名稱> <編號>` 還原）：
  - 內容已在 `main`：`verify/heap-release`（`ef0599dc`）、`verify/thread-views`（`27aef95b`）、`m4-windows-check`（`9f621af2`）、`backup/before-rebase-2026-12-21`（`05a009a0`，以補丁比對相同）。
  - `verify/recognition-volume`（`2afee4ff`）：程式碼已在 `main`，只有三份文件的舊版不同。
  - `wip/probe-iges-local-2026-12-23`（`671df79e`）：已由 `c80bdb49` 取代，**這個版本沒有其他備份**。
- **封存的文件**：[M1 收尾決定頁](archive/m1b-decisions.html)、[牙孔流程計畫](archive/threaded-hole-workflow-plan.md)（功能已由 [ADR 0235](adr/0235-integrated-tapped-holes.md) 完成）、[Agent 照片建模接入](archive/multi-agent-plan.md)（其中「其餘 Agent 等待實機測試」未查證）。
- **保留**：`native/.deps`、`node_modules`、`apps/mcp/dist`、`out/agent`、`out/agent-bench`（錄製只有這台電腦有）、`out/big-step`、`out/section-clearance`、`out/dashboard`、`scratch/`（部分受追蹤，ADR 1006、1008 引用）。
- **刪 worktree 前先拆連結**：`m4-speed` 的 `native/.deps` 是指向主資料夾正本的 junction。先以 `dir /al /s /b` 列出所有連結，用不加 `/s` 的 `rmdir` 逐一拆除，確認剩 0 個後才刪資料夾；`native/.deps` 前後都是 15433 個檔、400568176 位元組。
- **驗證**：清理後型別檢查與 `lint:repo` 通過；未跑完整測試，也未重新建置桌面版。

## 2026-12-07：分級清理本機暫存、建置快取與歷史文件封存

經使用者依安全等級逐批核准（等級 1 + 2 + 3）執行，共釋放約 **6.89 GB** 本機空間並瘦身受追蹤紀錄：

- **等級 1（本機過期暫存與 Git 清理）**：刪除 `out/` 內 16 個過期測試／發行目錄（含 `dwg-engine`、`mcp-client-qa`、`pages-mcp`、`windows-release-v0.7.1`、`windows-mcp-candidate*` 等）與 83 個根目錄舊檔（`out/` 由 4.59 GB 降至 36.7 MB），刪除 `dev.err`、`dev.log`、`.screenshots/`、`.claude/worktrees/p1-baseline-ci.log`；刪除 4 個已合併本地分支（`codex/open-root`、`codex/socket-set-screw`、`wip/adr-0261-phase2`、`wip/drawing-multipage-20261118`）。外部 worktree `C:/Users/USER/.codex/worktrees/*` 因實體仍存在於磁碟，依安全原則未強制移除。
- **等級 2（可再生建置快取）**：刪除 `apps/desktop/src-tauri/target`（2.26 GB）與 `apps/web/dist`（49.7 MB）。
- **等級 3（暫存紀錄、舊 Stash 與歷史文件封存）**：刪除 `scratch/`（29.5 MB，確認無受追蹤檔）、`.omo/`、`.workbuddy-ai/`，清除 11 筆 11/02–11/04 舊 `git stash`；將 [handoff.md](../handoff.md) 與 [DEV_LOG.md](../DEV_LOG.md) 截至 2026-11-30 的舊章節封存至 [handoff-through-2026-11-30.md](archive/handoff-through-2026-11-30.md) 與 [dev-log-through-2026-11-30.md](archive/dev-log-through-2026-11-30.md)，並將根目錄 `將 3D 模型檔案自動轉為工程圖.txt` 移入 [auto-3d-to-drawing-notes.md](archive/auto-3d-to-drawing-notes.md)。
- **保留**：`apps/mcp/dist`、`out/agent`、`out/dashboard`、`out/section-clearance`、`out/sketch-p0-pointer-baseline.json`、`out/R1-*`、`out/27-0401-Rev09`、`out/approved-20261122`、`packages/kernel/test/zz-hlr-spike.test.ts`、`spikes/`、`sync.ffs_db` 與未合併分支 `codex/drawing-annotations`。

## 2026-11-22：封存接手文件與清理本機工作副本

- S3 使用者端實測已結案，part-3 精確自動辨識仍擱置。兩份接手指令移到封存區，保留原始步驟與歷史引用。現行清單見 [handoff](../handoff.md)。
- PR #15 已合併至 `main`。本機副本 `out/codex-drawing-pr` 無待提交變更或 stash，補丁的 patch ID 與 `dcd67d38` 一致，PR 說明也與 GitHub 相同。拆除隔離副本內由 npm 產生的 junction 後，將副本、補丁和 PR 說明移入資源回收筒。
- 清理 `out/chrome-verify/Default` 的五個可再生快取目錄，保留瀏覽器設定和工作階段資料。本機移出的檔案合計約 365 MiB。
- 保留實機模型、工程圖審閱稿、測試證據、在途修改與歷史備份。

## 本輪可證明的處置

- TypeScript證明未使用的匯入綁定、私有`pickPlane`包裝方法與死的區域接收變數已移除；`noUnusedLocals`阻擋新增同類問題。
- 保留有可能執行驗證／原生運算／初始化的呼叫；例如`sectionCut`、原生投影與探針仍執行，不因回傳值沒讀就刪掉。
- 未使用參數不等於可任意更改呼叫契約；本輪未啟用`noUnusedParameters`或以改參數數量來清警告。
- 此次追蹤資源逐位元掃描未發現相同內容的重複群組。動態圖示、桌面各平台圖示／來源、WASM依賴、金樣、第三方授權與歷史研究證據仍有責任，因此保留。
- 不清除忽略的`out/`／`scratch/`、使用者模型與私有樣本；證據不是垃圾。沒有本地wiki，也沒有假稱遠端wiki已盤點。

## 2026-11-19：本機忽略檔清理（使用者逐項勾選後刪除）

上一節「不清除忽略的`out/`／`scratch/`」是預設；本次由使用者逐項勾選同意後例外刪除，全部是未追蹤、無 junction、無程序佔用的本機檔，約 3.57 GB：

| 項目 | 大小 | 理由 |
|---|---|---|
| `apps/desktop/src-tauri/target` | 3.5 GB | Rust 建置快取，可再生；下次桌面版建置需完整重新編譯 |
| `apps/web/dist` | 47 MB | 11-04 的建置產物，舊於原始碼；建置會重產 |
| `.claude/worktrees/frosty-swartz-ff451c` | 1.5 MB | git 已未登記的 worktree 殘留（11-18 進度頁）；其分支已不存在、ADR 0258 已在 main |
| `scratch/` 10-11～10-20 的 `archived-worktrees`、`codex-worktree-sheet-metal-break-corner-2026-10-14`、`sidebar-parity-worktree-2026-10-18`、`diagnostics`、`drawing-parts`，以及 `decisions-2026-10-11.html`、`drawing-feasibility-2026-10-11.md`、`fix-fillet4.test.ts`、`real-part1.json`、`review-2026-10-11-antigravity-audit.md`、`test-full-real-part1.test.ts`、`vitest-full-2026-10-14-late2.txt` | 約 3 MB | 一個多月前的探針與備份 |
| `out/dimtfac`、`out/section-clearance`、`out/shots-sidebar`、`out/verify-dxf-20261029.json`、`out/verify-integrated-20261029.json` | 1.9 MB | 舊輸出；`section-clearance` 由測試重產 |
| `scratch/ff/worktree-copies` | 1.1 MB | 已不存在分支的日誌複本，無任何引用 |
| `scratch/ff` 的 14 個 `*.wip-0252／0255`、`*.before-*` | — | ADR 0252／0255 突變測試前的備份，對應版本已提交 |
| `scratch/review-drawing-20261119` | 258 KB | 工程圖審查的重現測試與進度頁；結論已寫入 DEV_LOG、handoff、ADR 0256 |

**影響**：DEV_LOG、ADR 與 `docs/archive/` 中引用上表 `scratch/`、`out/` 路徑的紀錄，其證據檔已不在本機（文字紀錄仍在）。**保留**：`apps/mcp/dist`（`.mcp.json` 的 MCP 伺服器）、`out/agent`（MCP 工作區）、`out/sketch-p0-pointer-baseline.json`（測試讀取，刪除後測試 2/2 通過確認）、`scratch/` 中受追蹤的 `ff`／`claude-takeover`、`.omo`、`.workbuddy-ai`、Tauri 的 `gen`／`icons`、`zz-hlr-spike.test.ts`（多份 ADR 引用）。

## 保留不是死碼的項目

讀回DXF／PDF／STL的驗證工具、翻譯註冊／測試機制、只供測試驗證的標準公式，以及尚未接UI但有測試／公開套件契約的函式，不只憑「產品沒引用」刪除。`replicad-opencascadejs`仍供`spikes/occt-gaps/`重現早期選型證據；SolidCraft原稿由manifest與授權檔管理，不能只搜尋SVG字面引用就刪。

全面掃描是候選證據，TypeScript／字面搜尋不是動態載入與外部契約的完整證明。每次移除仍須讀實際呼叫與副作用。可重跑事實與文件分類見[盤點](repository-inventory.md)，本批驗證與清理中的失敗萃取見[DEV_LOG](../DEV_LOG.md)。
