# ADR 0307: MCP 無頭組合件支援次組合件

- **狀態**：已接受（2026-12-25）
- **背景**：[ADR 0305](0305-mcp-assembly-patterns.md) §7–§8 陸續放行平行／垂直配合、透明零件與衍生零件來源檔後，使用者 5 個真實組合件已有 4 個可開啟，僅剩最後 1 個因含次組合件（`.3dba` 與 `mate.*.path`）而被 `subsetProblems` 拒絕。底層 `@3db/model`（`SourceTree`、`leavesOf`、`patternLeavesOf`、`buildBom`）、`@3db/regen`（`sourceFromTree`、`solveAssembly`、`mateGeometryIn`、`sweepAssemblyCollisions`）與 `@3db/io`（`stepStructure`、`exportAssemblyStep`）原本即完整支援剛性次組合件。
- **範圍**：`@3db/mcp` 的 `AssemblySession`（開啟、檢視、配合求解、干涉、預覽圖、運動研究、零件表、階層 STEP 輸出與存檔）；不變更檔案 Schema 版本。

---

## 1. 決定

### 1.1 `subsetProblems` 放行 `.3dba` 來源與跨入次組合件的配合
- [`apps/mcp/src/assemblySession.ts`](../../apps/mcp/src/assemblySession.ts) 的 `subsetProblems`：
  - `doc.files` 允許 `.3dbx` 與 `.3dba`（其餘副檔名仍拒絕）。
  - 移除 `mate.a.path?.length || mate.b.path?.length` 阻擋，允許配合指向次組合件內部零件的面、邊、頂點或基準面。
  - 維持拒絕 `motion.driver.kind === 'turn'` 與 `pattern.axis` 帶 `path`（相容 ADR 0301／0305 既有邊界）。
- 每一層載入的次組合件檔案皆套用同一套 `subsetProblem(subDoc)` 與 `checkSize(subDoc)` 檢查，避免次組合件夾帶未支援配合種類、抑制／隱藏零組件或爆炸視圖。

### 1.2 遞迴 `SourceTree` 載入與安全邊界
- `AssemblySession` 以遞迴載入器建立每個元件的 `SourceTree`（零件為 `{ kind: 'part', key, path }`，次組合件為 `{ kind: 'assembly', doc, children, path }`），同時支援無頭磁碟與 Live Link：
  - **路徑沙盒**：每一層 `.3dba` 與 `.3dbx` 皆依其所屬資料夾解析相對路徑，並通過 `session.inside` 與 `realpath` 雙重驗證（杜絕 `..` 與符號連結跳脫工作區）。
  - **循環與深度上限**：追蹤正規化路徑集合 `visiting`（發現循環即刻拋出 `AgentError`）與最大巢狀深度 `MAX_SUBASSEMBLY_DEPTH = 16`。
  - **總放置零件上限**：展開 `leavesOf` 與 `patternLeavesOf` 後檢查 `leaves.length <= MAX_ASSEMBLY_PLACED`（256），防止多層次組合件展開爆量。
  - **去重重建**：不同次組合件共用同一 `.3dbx` 時以正規化路徑快取，單次呼叫只重建一次（並保留衍生零件 `SourceProvider` 支援）。

### 1.3 求解、輸出與 Live Shapes 守恆
- `solve()` 以 `sourceFromTree(trees[id], ...)` 取得各元件之 `MateSource`（次組合件內部先獨立求解，對上層視為剛體），並以 `mateGeometryIn(end.ref, end.path, source)` 檢查跨入次組合件之配合參考（嚴格比對葉節點零件的持久名稱）。
- 將 `solved.inner` 傳入 `leavesOf(doc, trees, poseOf, solved.inner)` 與 `stepStructure(doc, '', trees, poseOf, solved.inner, ...)`，確保干涉、預覽圖、總體積／外框、運動研究、零件表（平展數量乘算次組合件次數）與階層 STEP（含 `structure.subs`）皆正確反映次組合件內部姿態。
- `assembly_save` 允許輸出清單保留 `.3dba` 參考路徑；`assembly_query_elements` 若指定 `.3dba` 次組合件則明確回報須改查底層 `.3dbx` 零件。

---

## 2. 驗收標準

1. **端到端次組合件**：建立 1 層與 2 層巢狀次組合件（含跨目錄相對路徑與 `mate.*.path` 指向次組合件內零件面），驗證 `assembly_open`、`assembly_inspect`（含干涉與總體積／外框對照手算真值）、`assembly_export`（STEP 讀回核對實體與 BOM 數量乘算）、`assembly_save` 與運動研究皆正確，且 `liveShapes` 守恆。
2. **紅隊測試**：次組合件循環參考（`sub-a ↔ sub-b`）、次組合件指向工作區外檔案、次組合件內部夾帶未支援特徵（如 `hidden` 零件或 `tangent` 配合）、`mate.a.path` 指向不存在的內部元件或面名、展開葉片超過 256 上限，皆明確拒絕。
3. **突變驗證**：移除 `solved.inner` 傳遞、移除次組合件循環檢查、移除次組合件 `subsetProblem` 檢查、移除葉片數 256 上限、移除 `mate.*.path` 持久名稱檢查，全部須使測試轉紅。

---

## 3. 驗收紀錄（2026-12-25）

- **測試**：[`apps/mcp/test/assembly-subassemblies.test.ts`](../../apps/mcp/test/assembly-subassemblies.test.ts) 3／3 通過（1 層與 2 層跨目錄次組合件、`mate.*.path` 指向次組合件內銷頂面、`solved.inner` 內部解算外框對照真值 50 mm、平展 BOM 數量 3／2、階層 STEP 輸出、存檔重開、運動研究、`liveShapes` 守恆，以及雙向循環、內含隱藏零件、工作區跳脫、不存在面名與 272 葉片超限紅隊測試）。
- **回歸**：`assembly.test.ts`、`assembly-mates.test.ts`、`assembly-patterns.test.ts`、`assembly-motion.test.ts`、`assembly-transparent-derived.test.ts`、`live-assembly.test.ts`、`e2e.test.ts` 全數通過。
- **突變驗證（5／5 全轉紅）**：移除 `solved.inner`、移除循環檢查、移除次組合件 `subsetProblem`、移除 256 葉片上限、移除葉節點持久名稱檢查。
- **未驗**：尚未以使用者本機最後 1 個真實次組合件檔案（C3C6 檢具）實機重開確認。
