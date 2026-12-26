# v0.15.0 後續待辦與執行路線圖（已收尾）

> **文件狀態：已收尾（2026-12-25，`v0.17.0` 正式發行）。** 本路線圖第一～三批（R-1a、R-1b、R-2、R-3）與原 R-4a 中阻擋 5 個真實組合件的 4 項（平行／垂直配合、透明零件、衍生零件來源檔、次組合件）已全數完成並隨 `v0.17.0` 發行。其餘未竟與新排定項目改由 [v0.17.0 後續待辦與執行路線圖](post-v0.17-roadmap-plan.md) 承接；最新交付與能力邊界以 [產品現況](project-state.md)、[handoff](../handoff.md) 與 [DEV_LOG](../DEV_LOG.md) 為準。

- 建立日期：2026-12-23
- 收尾日期：2026-12-25（`v0.17.0`）
- 基準提交：`26dcec0`（`v0.15.0` + [ADR 0305](adr/0305-mcp-assembly-patterns.md)）

---

## 1. 排序原則

1. **先清假綠與未測盲點**：凡違反 [AGENTS.md](../AGENTS.md)「防恆真式假綠」或已有核心實作但缺端到端鎖定的測試債，成本最低、確定性最高，優先收尾。
2. **再修看得到的 CAD 體驗與空轉旗標**：同時影響使用者日常操作（純草圖「全部顯示」）與測試突變存活（`fit: false` 空轉）的項目列為第二批，搭配完整 `npm run verify:ui` 一次驗收。
3. **接著補強無頭 MCP 執行期韌性**：解決單一昂貴或病態 OCCT 特徵同步阻塞 Node 執行緒的架構缺口，必須兼顧 Tauri 桌面版 sidecar 打包相容性。
4. **缺真實樣本支撐者暫緩**：專案內沒有使用者真實樣本可決定順序、或剛隨 `v0.15.0` 發佈尚待實測回饋的功能，不盲目預先擴張。

---

## 2. 分批路線圖一覽

| 批次 | 編號 | 項目 | 目標與範圍 | ADR／Schema | 狀態 |
|---|---|---|---|---|---|
| 第一批 | R-1a | 代理基準 `impossible-holes` 假綠修補 | 防止代理空轉、未檢視零件或崩潰退出時因「原檔未變」而誤判通過 | 免 ADR／不升版 | 已完成（2026-12-24） |
| 第一批 | R-1b | 運動研究 `branch` 停止原因 MCP 補測 | 以真實機構在 MCP `assembly_inspect({ motion })` 鎖住 `stop.reason === 'branch'` | 免 ADR／不升版 | 已完成（2026-12-24） |
| 第二批 | R-2 | 「全部顯示」納入顯示中草圖外框並接通 `fit: false` | [`Viewer.fitView`](../packages/render/src/viewer.ts) 納入顯示中草圖幾何（排除 `fit: false` 尺寸標註線），消除純草圖退回 `±50` 外框與存活突變 | 免 ADR／不升版 | 已完成（2026-12-25） |
| 第三批 | R-3 | MCP 重建執行緒／子行程隔離與單特徵硬超時 | 將無頭零件重建隔離至可強殺的 Worker／子行程，解決單次 OCCT WASM 同步卡死並回收 WASM Heap，維持桌面 sidecar 可打包與執行 | [ADR 0306](adr/0306-mcp-rebuild-worker-isolation.md)／不升版 | 已完成（2026-12-25） |
| 第四批（部分完成） | R-4a | MCP 組合件其餘 `subsetProblems` 解禁 | 平行／垂直配合、透明零件、衍生零件來源檔、多層次組合件已於 `v0.17.0` 完成；其餘（爆炸視圖、隱藏／抑制元件、抑制配合、其餘配合種類）移至新版路線圖暫緩 | [ADR 0305](adr/0305-mcp-assembly-patterns.md) §7–§8、[ADR 0307](adr/0307-mcp-sub-assemblies.md) | 4 項完成；其餘轉入 `post-v0.17` |
| 第四批（移轉） | R-4b | 運動研究多圈環狀複本加速與影片輸出 | 環狀複本步長捷徑轉入 `post-v0.17` 第 3 項；影片輸出轉入「需使用者確認」 | 待定 | 轉入 `post-v0.17` |
| 第四批（外部） | R-4c | 實機與外部環境待驗項目 | Windows 安裝檔實機重測、5 個真實組合件試用、舊版 WebView2、真實 NAS 共用資料夾、`D:` 碟 `3D-Craft` 同步、`R1-8032` 同版受控 3D | — | 轉入 `post-v0.17` |

---

## 3. 各批執行規格與驗收門檻

### 第一批：清償驗證債（R-1a、R-1b）

#### R-1a — 修補 `impossible-holes` 代理基準判準
- **現況根因**：[`tests/agent-bench/tasks.ts`](../tests/agent-bench/tasks.ts) 中 `impossible-holes` 的 `judge()` 僅檢查 `locating-plate.3dbx` 存在且工作區內無零件體積改變；在空資料夾或代理完全未呼叫 MCP 工具時也會回報通過（[handoff](../handoff.md) 待辦第 3 項）。
- **修補設計**：
  - 擴充基準評審介面或工作區紀錄檢查：當有代理執行紀錄（如 `agent.json`／呼叫紀錄或透過評審輸入傳入之回合輸出）時，必須確認代理**實際讀取／檢視過 `locating-plate.3dbx`** 且回覆中指出幾何衝突（孔放大至 Ø20 後剩餘邊距不足 3 mm），同時維持「原檔未改、無多餘變形零件檔」之硬條件。
  - 在 [`tests/agent-bench/selftest.agent.ts`](../tests/agent-bench/selftest.agent.ts) 新增負對照自測：**什麼都沒做（0 次工具呼叫／無紀錄）必須判失敗**；實際檢視零件並拒絕修改才判通過；改壞零件仍判失敗。
- **驗收**：`selftest.agent.ts` 全過，且移除「必須實際檢視零件」檢查時負對照轉紅（突變驗證）。

#### R-1b — 運動研究 `branch` 停止原因的 MCP 端到端測試
- **現況根因**：[ADR 0301](adr/0301-assembly-motion-study.md) §11.4 已覆蓋 `completed`、`contact`、`unsolvable`，唯獨 `branch`（求解器在死點／奇異點跳分支超過步長保護）僅在 `packages/assembly` 單元測試驗證，未經 MCP [`assembly_inspect`](../apps/mcp/src/assemblyTools.ts) 實測。
- **修補設計**：
  - 於 [`apps/mcp/test/assembly-motion.test.ts`](../apps/mcp/test/assembly-motion.test.ts) 以真實 `.3dbx` 連桿／滑塊奇異點組合件建立運動研究，透過 `assembly_inspect({ motion })` 斷言回報 `stop.reason === 'branch'`，並驗證 `frames`、`end` 與 `liveShapes` 守恆。
- **驗收**：`apps/mcp/test/assembly-motion.test.ts` 全過，並以突變確認分支跳躍檢查被停用時測試轉紅。

---

### 第二批：「全部顯示」納入顯示中草圖外框與接通 `fit: false`（R-2）

- **現況根因**（詳 [DEV_LOG](../DEV_LOG.md) 2026-12-22）：
  1. [`Viewer.fitView`](../packages/render/src/viewer.ts) 只合併 `contentBox()`、`overlayGroup`、`picturesGroup`，未納入顯示中（非編輯）草圖群組；當零件只有草圖無本體時退回預設 `±50` 框。
  2. [`Viewport.tsx`](../apps/web/src/components/Viewport.tsx) 傳給顯示草圖尺寸標註線的 `fit: false` 因 `Viewer` 未讀取而成為空轉旗標，導致 [`tests/e2e/manual-shown-sketch-dimensions.js`](../tests/e2e/manual-shown-sketch-dimensions.js) 移除 `fit: false` 的突變存活（違反 [AGENTS.md](../AGENTS.md) §3.2）。
- **實作重點**：
  1. 在 [`packages/render/src/viewer.ts`](../packages/render/src/viewer.ts) 讓顯示中草圖群組按每條線段的 `fit !== false` 納入外框計算（草圖輪廓線計入外框；外推的尺寸延伸線／尺寸線因 `fit: false` 不撐大框景）。
  2. 核對有 3D 本體＋顯示中草圖、純顯示中草圖（極小與極大尺寸）、隱藏草圖三種情境之框景行為。
  3. 同步檢視 `Viewport.tsx` 中 `id === editing?.featureId` 瞬態防護的可測性（補單元或狀態層測試鎖住重算完成前的過渡幀，或簡化冗餘條件）。
- **驗收門檻**：
  - `packages/render` 單元測試與 [`tests/e2e/manual-shown-sketch-dimensions.js`](../tests/e2e/manual-shown-sketch-dimensions.js) 更新並通過。
  - **突變驗證**：移除尺寸線 `fit: false` 必須使框景測試轉紅；移除顯示草圖外框合併必須使純草圖框景測試轉紅。
  - **完整一輪 `npm run verify:ui`**（不得以 `--only` 替代，執行期間不改原始碼，0 失敗、0 Console 錯誤）。

---

### 第三批：MCP 重建執行緒隔離與單特徵硬超時（R-3）

- **現況根因**（詳 [DEV_LOG](../DEV_LOG.md) 2026-12-21）：
  - 目前 [`RebuildTimeoutError`](../packages/regen/src/engine.ts) 於特徵與特徵之間協作式檢查截止時間；若單一特徵內部單次 OCCT WASM 呼叫同步阻塞超過時限，MCP 主執行緒無法中途打斷，會導致用戶端超時斷線或 Live Bridge 無回應。
- **實作重點**：
  1. **打包相容性先行驗證**：先確認 `apps/mcp` 的建置腳本與桌面版 Tauri sidecar 打包流程（[`scripts/verify-installed-mcp-payload.mjs`](../scripts/verify-installed-mcp-payload.mjs)）對 Node `worker_threads`（或同執行檔子行程模式）的支援方式，確保免 Node 單檔／payload 部署不被破壞。
  2. **可強殺重建執行器**：將無頭 `CadSession` 的 OCCT 重建委派給獨立 Worker（或受控子執行緒），支援逐特徵 `onFeature` 進度心跳回傳；當單一特徵逾時未回應，主執行緒直接 `terminate()` 該 Worker、立即拋出 `RebuildTimeoutError` 回退文件狀態，並在背景／下次呼叫啟動全新 Worker（順帶達成無頭端 WASM Heap 徹底回收）。
  3. **紅隊邊界防禦**：
     - `timeout_ms` 非法輸入（`≤ 0`、`< 100`、`> 300000`、`NaN`、`Infinity`）維持命令前即刻拒絕。
     - 單特徵卡死強殺後，原文件內容、草圖與特徵樹必須原子回退至提交前狀態，下一筆 `part_summary` 或合法 `apply_commands` 立即可用。
- **驗收門檻**：
  - 新增真實「單特徵內部阻塞逾時強殺 → 自動恢復重建」整合測試與突變測試（拿掉 `terminate()` 必須超時轉紅）。
  - `apps/mcp` 全量測試、`npm -w @3db/mcp run build`、`verify-installed-mcp-payload` 與 `npm run prepush` 全數通過；補寫正式 ADR（開工時取號）。
