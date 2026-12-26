# ADR 0308：MCP 組合件檢視／運動研究執行緒隔離與逾時、及環狀陣列步長捷徑

日期：2026-12-25。狀態：已實作並完成本機驗證與突變測試。檔案格式不變（不升 Schema）。

## 1. 背景與問題

承接 [v0.17.0 後續路線圖](../post-v0.17-roadmap-plan.md) 第 3 項（P17-3），解決兩項既有執行期與效能缺口：

1. **MCP 組合件評估仍在主執行緒同步執行（3a）**：[ADR 0306](0306-mcp-rebuild-worker-isolation.md) 已將無頭零件重建隔離至 Node `worker_threads`，但 `AssemblySession.evaluate()`（包含零件重建、配合求解、干涉檢查、運動研究掃描與預覽圖渲染）仍在主執行緒同步執行，一旦遇到高耗時零件或長程掃描即會卡住整個 MCP 伺服器且無法強制中止或即時回收 Worker WASM Heap。
2. **運動研究環狀複本多圈掃描步長受小間隙壓縮（3b）**：[ADR 0301](0301-assembly-motion-study.md) §12.2 記載，直線陣列已有嚴格靠近量上界 `rowDrift`，但環狀陣列（`kind === 'circular'`）繞組合件軸隨種子旋轉時仍退回 `moveBound(a) + moveBound(b)`；150 個間隙 1 mm 的複本轉四分之一圈即需 1,401 格（34.4 s），轉多圈會按比例膨脹並可能超過 10 分鐘上限。

## 2. 決策

### 2.1 3a — MCP 組合件隔離執行緒與硬逾時

- **主執行緒預載與沙盒邊界**：[`AssemblySession.preload()`](../../apps/mcp/src/assemblySession.ts) 在主執行緒完成所有 `.3dbx`／`.3dba`／`derivedBody` 檔案讀取、`session.inside`＋`realpath` 沙盒驗證、次組合件循環與深度上限（16）、`checkSize` 與 `subsetProblem` 檢核，將純記憶體位元組打包成 `PreloadedAssembly` 傳入 Worker；Worker 永遠不直接存取檔案系統，同時相容磁碟無頭模式與 Live Link。
- **純評估共用與獨立 Worker**：抽出 [`apps/mcp/src/assemblyEval.ts`](../../apps/mcp/src/assemblyEval.ts)（`evaluatePreloadedAssembly`）供 Worker 與主執行緒後備共用；新增 [`apps/mcp/src/assemblyWorker.ts`](../../apps/mcp/src/assemblyWorker.ts)（擁有獨立 OCCT `Kernel`＋`PlaneGcsSolver` 與 ADR 0126 `shouldRestartHeap`）及 [`apps/mcp/src/assemblyRunner.ts`](../../apps/mcp/src/assemblyRunner.ts)（收到 `started` 後啟動真實 `setTimeout` 硬逾時，逾時立即呼叫 `worker.terminate()` 強殺並回收 WASM Heap，閒置時 `worker.unref()`）。
- **工具契約與打包相容**：`assembly_open`、`assembly_inspect`、`assembly_apply_commands` 新增可選 `timeout_ms`（嚴格限定有限數值 `100..300000`，預設沿用 `session.timeoutMs` = 45 s）；逾時回傳 `{ valid: false, timedOut: true, timeoutMs, elapsedMs, error }` 且 `isError: true`，主執行緒原子保留原組合件狀態並於下一筆呼叫自動啟動新 Worker。[`apps/mcp/vite.config.ts`](../../apps/mcp/vite.config.ts) 新增 `assemblyWorker` 入口（`dist/assemblyWorker.mjs`，2.29 kB），桌面版 `stage-mcp.mjs` 自動整包複製。

### 2.2 3b — 環狀陣列剛體對易子步長捷徑（`ringDrift`）

- 在 [`packages/assembly/src/motion.ts`](../../packages/assembly/src/motion.ts) 新增 `ringDrift(was, is, reachOf)`，並於 [`packages/regen/src/motionClearance.ts`](../../packages/regen/src/motionClearance.ts) 的 `drift()` 與 `rowDrift` 取 `Math.min(row(a, b), ring(a, b))`。
- **嚴格數學推導**：在環狀陣列軸 $L = (o, \hat{u})$ 所在的參照系（`axisBody`，組合件軸時為單位位姿）中，成員 $i$ 的位姿為 $Q_i = \text{Turn}(L, \phi_i) \circ Q_S$，故成員 $b$ 相對成員 $a$ 的位姿為 $Q_S^{-1} \circ \text{Turn}(L, \Delta\phi) \circ Q_S$。將種子在軸系中的步進剛體變換 $\Delta Q = Q_S^{(1)} \circ (Q_S^{(0)})^{-1}$ 透過四元數 swing-twist 分解為繞 $\hat{u}$ 的對易螺旋（旋轉與沿軸平移皆與 $\text{Turn}(L, \Delta\phi)$ 精確對易，貢獻為 0）加上殘餘傾角 $\alpha_\perp$ 與軸原點垂直偏移 $w_\perp = \text{across}(\Delta Q(o) - o, \hat{u})$，得嚴格恆等式與上界：
  $$\|y_1 - y_0\| \le 2\,|\sin(\Delta\phi / 2)|\,\|w_\perp\| + 2\,\alpha_\perp\,R_{\text{axis}}$$
  其中 $R_{\text{axis}} = \|Q_S^{(0)}(\text{pivot}) - o\| + \text{reach}$ 嚴格包住種子所有點至 $o$ 的距離。
- **效果**：當種子繞陣列軸純旋轉或沿軸平移時，$w_\perp = 0$ 且 $\alpha_\perp = 0$，上界精確為 `0`，不再因相鄰複本的 1 mm 間隙把步長壓碎；一旦種子有離軸偏移或傾角，兩項皆給出嚴格上界，不漏掉任何碰撞。

## 3. 紅隊四問

1. **輸入破壞**：`timeout_ms` 對 `0`、負數、`99`、`300001`、`NaN`、`Infinity`、字串於 Zod 層與 `AssemblySession.evaluate()` 雙層立即拒絕且不重啟 Worker；顯式 `isolateRebuild: true` 缺少 `assemblyWorker.mjs` 時立即拋錯不靜默退化；`ringDrift` 對非環狀／不同陣列／不同種子／無效標籤回傳 `Infinity`。
2. **幾何相交與資源**：3a 以真實 8 齒斜紋壓花零件觸發單特徵阻塞並在 `timeout_ms: 150` 下強殺回收 Heap，狀態原子回退；3b 經 105 組隨機運動研究（`motion-copies-fuzz.test.ts`）確認 0 漏撞、0 誤報，且 `liveShapes` 守恆。
3. **依賴鏈完整性**：3a 僅在 `apps/mcp` 內部新增模組並沿用既有 `@3db/*` 依賴；3b 由 `@3db/assembly` 匯出 `ringDrift` 並於 `@3db/regen` 的 `motionClearance.ts` 接線，通過 `lint:deps`。
4. **零 Mock 與真值**：3a 以真實 OCCT 阻塞與牆鐘時間／`workerRestarts`／解析體積 `12,000 mm³` 驗收；3b 以 60 組隨機剛體步進（組合件斜軸與移動零組件軸）、60 複本 3 圈多圈掃描（`< 240` 格、精確角點公式間隙誤差 `< 1e-6`）與 105 組獨立盒距模糊研究驗收。

## 4. 驗收

- **3b 測試**：`packages/assembly/test/motion-copies.test.ts`（30／30）、`tests/phase4/motion-copies.test.ts`（全過，含 60 複本 3 圈 `< 240` 格）、`tests/phase4/motion-copies-fuzz.test.ts`（105／105 隨機研究全過）；突變驗證 **3／3 全轉紅**（移除 `wTerm`、移除 `alpha` 項、停用 `ringDrift`）。
- **3a 測試**：`apps/mcp/test/assembly-worker.test.ts`（2／2）；全套 8 個既有 MCP 組合件測試檔（`assembly`、`assembly-mates`、`assembly-patterns`、`assembly-motion`、`assembly-transparent-derived`、`assembly-subassemblies`、`live-assembly`、`e2e`）**49／49 通過**；突變驗證 **3／3 全轉紅**（停用 `hardTimer`、停用 `this.runner`、略過 `timeoutMs` 驗證）。
- **建置與守門**：`npm -w @3db/mcp run build`（產出 `dist/assemblyWorker.mjs` 2.29 kB）、`npm run docs:sync` 與 `npm run prepush` 全綠。
