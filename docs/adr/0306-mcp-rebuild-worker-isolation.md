# ADR 0306: MCP 無頭重建執行緒隔離與單特徵硬超時

- **狀態**：已接受（2026-12-25）
- **背景**：[ADR 0237](0237-ai-agent-mcp-server.md) 建立無頭 MCP 伺服器（`CadSession`）；2026-12-21 新增 `RebuildTimeoutError` 與 `timeout_ms`（100–300000 ms，預設 45 s），但檢查位於特徵與特徵之間（協作式）。當單一特徵在單次 OCCT WASM 呼叫內同步阻塞超過時限（例如高齒數斜紋壓花、複雜螺旋掃出或病態布林），Node 主執行緒事件迴圈會被鎖死，無法觸發逾時、無法回應 `part_summary` 或 Live Bridge，最終導致 MCP 客戶端逾時斷線。
- **範圍**：`@3db/mcp` 無頭 `CadSession.apply()` 重建管線與 Vite／桌面版 sidecar 打包；不變更檔案 Schema 版本。

---

## 1. 決定

### 1.1 以獨立 `worker_threads` 執行 `apply()` 重建並以主執行緒硬計時器強殺
- 新增 [`apps/mcp/src/rebuildWorker.ts`](../../apps/mcp/src/rebuildWorker.ts) 與 [`apps/mcp/src/rebuildRunner.ts`](../../apps/mcp/src/rebuildRunner.ts)。
- `CadSession.apply()` 將候選文件 `next`、相關 `blobs`、`measure`、`timeoutMs` 與 `locale` 送交背景 Node `worker_threads.Worker` 執行 `Regenerator.rebuild()`；Worker 透過 `onFeature` 逐特徵回傳進度訊息（供 MCP 進度通知與逾時前已完成特徵清單）。
- 主執行緒同步啟動真實 `setTimeout(..., timeoutMs)` 硬計時器：
  - **單特徵卡死逾時**：計時器觸發後立即呼叫 `worker.terminate()` 強殺阻塞中的 WASM 執行緒（同時 100% 回收其 Emscripten WASM Heap），拋出 `RebuildTimeoutError`（附截至強殺前已完成之 `featureMs`），並在下次呼叫時懶啟動全新 Worker。
  - **主執行緒狀態零汙染**：重建期間主執行緒的 `this.doc`、`this.result` 與 `this.kernel` 完全未被改動；逾時、乾跑（`dry_run`）或拒絕批次時直接保留原狀態，無需重算 `before`。

### 1.2 以 OCCT BinTools（`shapeBytes`／`shapeFromBytes`）回填主執行緒形狀
- 沿用 [ADR 0301](0301-assembly-motion-study.md) §9.1 已驗證的 `Kernel.shapeBytes`／`Kernel.shapeFromBytes` 傳遞二進位 B-rep（`Uint8Array` 經 `transferList` 零拷貝傳回主執行緒），其餘 `RebuildResult` 欄位（`features`、`topology`、`names`、`frames`、`sketches`、`sheet`、`cosmeticThreads`、`meshes`）原樣結構化複製。
- `CadSession` 維持既有同步公開介面（`kernelForView`、`drawingSource()`、`assemblyGeometry()`、`liveShapes()`、`heapBytes()`），不改動工程圖、組合件、算圖與 2D 檢驗模組。
- 主執行緒以 `workerShapes: ShapeId[]` 追蹤自 Worker 還原的形狀，於每次提交替換、乾跑釋放、切回行程內重建或 `dispose()` 時全數釋放，確保 `liveShapes` 嚴格守恆。
- Worker 閒置時呼叫 `worker.unref()`，避免殘留執行緒阻止 CLI 或測試行程結束；`CadSession.dispose()` 主動終止 Worker。

### 1.3 建置與桌面版 sidecar 相容性
- [`apps/mcp/vite.config.ts`](../../apps/mcp/vite.config.ts) 新增入口 `rebuildWorker: 'src/rebuildWorker.ts'`，產出 `apps/mcp/dist/rebuildWorker.mjs`。
- 由於 Vite 會將共用程式碼拆至 `dist/assets/`，`resolveRebuildWorkerUrl()` 依序查找 `./rebuildWorker.mjs`、`../rebuildWorker.mjs` 與 `../dist/rebuildWorker.mjs`，同時相容獨立建置、桌面版 sidecar 與開發測試環境。
- [`apps/desktop/scripts/stage-mcp.mjs`](../../apps/desktop/scripts/stage-mcp.mjs) 原即完整複製 `apps/mcp/dist/`，無需修改打包腳本或 [`scripts/verify-installed-mcp-payload.mjs`](../../scripts/verify-installed-mcp-payload.mjs)。
- 執行選項 `SessionOptions.isolateRebuild`：未指定時凡找到 `rebuildWorker.mjs` 即自動啟用（生產建置必有）；顯式傳入 `isolateRebuild: true` 時若找不到 Worker 檔直接拋錯，絕不靜默退化（[AGENTS.md](../../AGENTS.md) §3.2）。

---

## 2. 邊界與取捨

- **懶啟動**：`CadSession.create()` 不立即啟動第二份 OCCT WASM，直到首次 `apply()` 才建立 Worker，避免僅讀檔／檢視／組合件的會話平白多佔一份 WASM 記憶體與啟動時間。
- **不改動 `open()`／`undo()`／`recognize()`**：`apply()` 是 AI 代理提交任意新特徵批次的入口，風險最高；`open()` 與 `undo()` 處理既有已驗證文件，維持行程內重建。
- **Worker 內記憶體管理**：Worker 自身比照 ADR 0126 於每次重建前檢查 `shouldRestartHeap` 與 `trapsAbsorbed`，超過上限自動重載，強殺時更會隨執行緒徹底釋放。

---

## 3. 驗收標準

1. **真實單特徵阻塞強殺測試**：以真實高耗時 OCCT 特徵（單特徵耗時數秒）搭配短 `timeout_ms`（如 250 ms），驗證 `apply_commands` 於約時限內立即回傳 `timedOut: true`、原文件原子回退、`part_summary` 立即可用、後續合法 `apply_commands` 自動重啟 Worker 並成功提交，且主執行緒 `liveShapes` 守恆。
2. **突變驗證**：移除 `worker.terminate()`（或停用硬計時器）時，上述單特徵阻塞測試必須逾時／超標轉紅。
3. **建置與既有測試**：`npm -w @3db/mcp run build` 產出 `dist/rebuildWorker.mjs`；`apps/mcp/test`（含 stdio `e2e.test.ts`）與 `npm run prepush` 全數通過。
