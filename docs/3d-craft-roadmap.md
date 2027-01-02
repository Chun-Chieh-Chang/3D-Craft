# 3D-Craft 系統演進與開發計畫（方案二：Rust + 原生 64-bit C++ 漸進式後端）

> **本專案已於 2027-01-02 停止開發。** 後續開發在 [3D-Builder](https://github.com/Chun-Chieh-Chang/3D-Builder) 進行。實測顯示以 Rust 與原生 OCCT 重寫沒有讓桌面版變快；與 Rust 無關的改善已搬回 3D-Builder（[PR](https://github.com/Chun-Chieh-Chang/3D-Builder/pull/93)）。以下計畫保留為歷史紀錄，不再執行。詳見[決策報告](design/rust-rewrite-decision.md)。

> **專案定位**：自 `3D-Builder` 獨立演進之原生桌面與高速無頭（CLI / MCP）參數式 CAD 系統（位於 `D:\Self-developed_Apps\3D-Craft`）。
> **核心路線（方案二）**：完整保留現有成熟的 **React 19 + Three.js** 前端 UI、狀態互動與黃金測試驗證網；在 [apps/web/src/worker/protocol.ts](../apps/web/src/worker/protocol.ts) 的**粗粒度 RPC 邊界**之後，利用既有 Tauri v2 桌面宿主（[apps/desktop/src-tauri](../apps/desktop/src-tauri/Cargo.toml)），以 **Rust + 原生 64-bit C++（OCCT `V8_0_1` + PlaneGCS）** 透過**絞殺者模式（Strangler Fig）**分階段接管後端幾何運算，並以獨立子行程 `craft-worker` 根治 OCCT B-spline 記憶體滯留與不可中斷死迴圈問題。

---

## 1. 架構總覽與粗粒度 RPC 邊界設計

### 1.1 核心架構決策：為何切在 `protocol.ts` 而非 `@3db/kernel`

現有系統的分層由 [scripts/check-deps.mjs](../scripts/check-deps.mjs) 嚴格守門：主執行緒 UI 保持 **0 WASM**，所有幾何核心（`@3db/kernel`）、草圖求解（`@3db/sketch`）、特徵再生（`@3db/regen`）、檔案交換（`@3db/io`）與自動出圖（`@3db/autodraw`）皆運行於 Web Worker 後端，透過 [apps/web/src/worker/protocol.ts](../apps/web/src/worker/protocol.ts) 暴露三大粗粒度介面：
- **`KernelApi`（45 個方法；2026-12-21 依 `protocol.ts` 實數更正，原寫 37）**：負責常駐開啟文件的特徵再生（`rebuild`）、草圖即時求解（`solveSketch`）、組件零件建構與拘束求解（`buildPart`、`solveAssembly`）、工程圖視圖投影（`drawingViews`、`autoDrawing`）、干涉／間隙／拔模／底切／厚度分析與 STEP/IGES/STL/OBJ/GLB 匯出。
- **`JobApi`（3 個方法：`init`、`recognizeFeatures`、`motionSweep`）**：由 [apps/web/src/worker/job.ts](../apps/web/src/worker/job.ts) 與 [apps/web/src/worker/job.worker.ts](../apps/web/src/worker/job.worker.ts) 驅動的**一次性重運算任務**，具備超時與使用者取消（直接終止 Worker）機制。
- **`ProbeApi`（1 個方法：`probeIges`）**：由 [apps/web/src/worker/probe.worker.ts](../apps/web/src/worker/probe.worker.ts) 驅動的**一次性防死迴圈探測任務**，防禦 OCCT `IGESControl_Reader` 遇到殘缺記錄（如 `108,0.;`）時的無限迴圈。

#### 嚴禁「細粒度跨 FFI / IPC」反模式（Anti-Pattern Defense）
若將 `@3db/regen` 留在 JavaScript 端，卻把 [packages/kernel/src/kernel.ts](../packages/kernel/src/kernel.ts) 的細粒度方法（`extrude`、`fillet`、`boolean`、`topology`、`edgePlaneCrossings`）改為跨 Tauri IPC 呼叫 Rust：
1. **通訊延遲爆炸**：單次 `regen.rebuild(doc)` 或 `reconstructImported()` 內部會連續執行數十至數百次 `Kernel.*` 與 `ShapeIndex` 查詢；每次跨 WebView2 ↔ Rust IPC 往返（約 0.2～1.5 ms）乘上呼叫次數，將直接製造 100～500 ms 的純 IPC 額外開銷，抵銷原生 C++ 加速紅利。
2. **跨行程 Handle 垃圾回收災難**：迫使前端／JS Worker 跨 IPC 追蹤數百個暫存 `ShapeId` 的建立與釋放，極易產生跨行程懸空指標與記憶體洩漏。

**正確切法**：嚴格以 `protocol.ts` 為唯一跨界契約。**一次 UI 操作（如一次 `rebuild`、一次 `drawingViews`、一次 `motionSweep`）僅跨越 IPC 一次**；特徵 DAG 遍歷、草圖約束求解、OCCT B-Rep 建構、歷史溯源（`FaceOrigin`）、拓樸命名與三角網格化，全部在原生 64-bit 位址空間內閉環完成。

```mermaid
flowchart TD
    subgraph Frontend["前端主執行緒 (apps/web - React 19 + Three.js, 0 WASM)"]
        Store["AppStore / AssemblyStore / DrawingStore\n(apps/web/src/state/store.ts)"]
        Router["EngineTransport 雙引擎路由層\n(1:1 實作 KernelApi / JobApi / ProbeApi)"]
        Codec["CraftFrame 二進位封包編解碼\n(Zero-Copy TypedArray Views + Map 還原)"]
    end

    subgraph Legacy["過渡期退路 (Web Worker, M1~M4 漸進淘汰)"]
        WasmWorker["kernel.worker.ts / job.worker.ts\nlibcascade WASM + planegcs WASM"]
    end

    subgraph NativeHost["Tauri v2 原生宿主 (apps/desktop/src-tauri + craft-host)"]
        TauriCmd["Tauri Raw Binary IPC Commands\n(tauri::ipc::Response)"]
        Sup["WorkerSupervisor 子行程監理器\n(Job Object 生命週期綁定 + 預熱雙緩衝熱替換)"]
    end

    subgraph WorkerProc["獨立原生子行程群 (craft-worker.exe)"]
        Persistent["常駐 KernelWorker 子行程\n(持有 BuiltPart 快取 + OS PrivateUsage 監控)"]
        Ephemeral["一次性 Ephemeral Job/Probe 子行程\n(motionSweep / recognizeFeatures / probeIges, 可硬殺)"]
        Engine["craft-engine + craft-sketch + craft-naming\n(Rust Rayon 多核排程 / DAG / 拓樸命名)"]
        Kernel["craft-kernel (RAII ShapeHandle)\n↓ cxx 薄批次 Facade (OCCT_GUARD 例外攔截)\ncraft-occt-sys (64-bit OCCT V8_0_1 + TBB) & craft-gcs-sys (PlaneGCS)"]
    end

    Store --> Router
    Router -->|"未遷移方法 / 純 Web 模式"| WasmWorker
    Router -->|"已原生化方法"| Codec
    Codec <-->|"單一 ArrayBuffer (CraftFrame)"| TauriCmd
    TauriCmd --> Sup
    Sup <-->|"長度前綴 stdio 管道（M1 實作；共用記憶體待真實殼層 E2E 量測證明有必要才加）"| Persistent
    Sup <-->|"獨立行程執行 / Cancel 即 Kill"| Ephemeral
    Persistent --> Engine
    Ephemeral --> Engine
    Engine --> Kernel
```

---

### 1.2 `protocol.ts` 全量 API 通訊通道分流與二進位封包設計

#### 關鍵序列化陷阱防禦（對齊現有 Comlink 語意）
檢視 [apps/web/src/worker/protocol.ts](../apps/web/src/worker/protocol.ts) 與 [apps/web/src/worker/kernel.worker.ts](../apps/web/src/worker/kernel.worker.ts) 實作，現有架構依賴兩項 `JSON.stringify` **無法處理**的 JavaScript 原生語意：
1. **多層 `Map<K, V>` 結構**：例如 `RebuildPayload` 中的 `frames`、`axes`、`points`、`systems`、`sketchGeometry: Map<Id, Map<Id, SolvedGeometry>>`；`SketchSolvePayload` 中的 `geometry`、`entityStatus`、`entityFreedom`；`setBlobs(Map<string, Uint8Array>)`；`motionDriverValue` 的 `poses: Map<Id, Pose>`。標準 JSON 序列化會將 `Map` 靜默退化為空物件 `{}`。
2. **`Comlink.transfer` 連續型別陣列（TypedArrays）**：`MeshData` 包含 6 組緊密緩衝區（`positions: Float32Array`、`normals: Float32Array`、`indices: Uint32Array`、`faceRanges: Int32Array`、`edgePoints: Float32Array`、`edgeRanges: Int32Array`），外加 `vertexPoints: Float32Array`、`meshes` / `referenceMeshes` 與 `BinTools` `shape: Uint8Array`。若走 JSON 數字陣列，10 萬三角形網格會膨脹 4～6 倍並阻塞主執行緒超過 80 ms。

#### `CraftFrame` 混合二進位封包協定（MessagePack Metadata + 8-Byte 對齊 Raw Buffers）
所有跨 `EngineTransport ↔ Tauri v2 ↔ craft-worker` 的請求與回應統一封裝為單一連續二進位頁框 `CraftFrame`（前端發送 `Uint8Array` / `ArrayBuffer` 予 Tauri Command，Rust 端以 `tauri::ipc::Response::new(Vec<u8>)` 回傳原始位元組，繞過 WebView2 JSON 字串解析）：

```text
+-------------------+-------------------+-------------------+-------------------+
| Magic "3DCF" (4B) | Version u16 (2B)  | Flags u16 (2B)    | MetaLen u32 (4B)  |
+-------------------+-------------------+-------------------+-------------------+
| BlobCount u32(4B) | BlobTable: N × [Offset u64, ByteLen u64, DType u8, Pad 7B]|
+-------------------+-----------------------------------------------------------+
| MessagePack Metadata (rmp-serde: 保留 Map 鍵值語意，內含各 TypedArray 之      |
| BlobIndex 引用，不含大型數值陣列本體)                        + Padding to 8B  |
+-------------------------------------------------------------------------------+
| Raw Binary Section (8-byte aligned):                                          |
|   [Blob 0: Float32Array positions] [Blob 1: Float32Array normals]             |
|   [Blob 2: Uint32Array indices]    [Blob 3: Int32Array faceRanges] ...        |
+-------------------------------------------------------------------------------+
```

前端收到 `ArrayBuffer` 後，透過 `new Float32Array(buffer, byteOffset, elemCount)` 建立**零拷貝視圖（Zero-Copy TypedArray View）**直入 Three.js `BufferAttribute`。「零拷貝」只表示 JS 端不再複製：行程邊界（`craft-worker → craft-host → WebView2`）至少仍有兩次核心複製，實際成本只能以真實殼層 E2E 量測（見 M1b 第 6 項），不得以純編解碼耗時替代。

#### 型別還原鐵律（2026-12-20 審查新增；依 `msgpackr@1.12.1` 線上位元組實測）
M1 的 golden vectors 只覆蓋 `Map` 與少量數值，未覆蓋 Comlink（結構化複製）所保留、而 MessagePack 會抹除的 JavaScript 語意。實測現行編碼器（`useRecords:false`、未設 `encodeUndefinedAsNil`）：

| JavaScript 值 | 線上位元組 | 後果 |
|---|---|---|
| `undefined` | `d4 00 00`（fixext1，型別 0 為 MessagePack 保留型別） | 選擇性欄位（`?:`）帶 `undefined` 時，Rust `rmpv` 看到的不是 `Nil` |
| `{a:1,b:undefined}` 與 `{a:1}` | 兩者線上相同（皆為 map） | 解碼端 `mapsAsObjects:false` 把**純物件也還原成 `Map`**：純物件與 `Map` 往返後不可區分 |
| `3.0` | 整數 `03` | Rust `Value::as_f64()` 對整數回 `None` |
| `-0` | `00` | 負零遺失 |
| `2^53+1` | f64 | 整數失真 |
| `NaN`／`Infinity`／`Date` | f64／timestamp ext | 可往返，Rust 端需以 `Value::Ext` 處理 `Date` |

強制規則（列為 M1b 阻斷項，M2 之前完成）：
1. **容器可辨識**：真正的 `Map` 以明確標記編碼（例如 `{"$map": {...}}` 或專用 Ext 型別），純物件解碼回純物件；`apps/web/test/frame.test.ts` 新增「純物件回純物件、`Map` 回 `Map`、`undefined` 回 `undefined`」斷言，向量由 Rust `examples/golden.rs` 產生。
2. **`undefined` 明確化**：統一 `encodeUndefinedAsNil: true`，Rust 端以 `Nil`／`Option` 對應；Rust → TS 方向 `None` 一律編為 `Nil`，由方法級還原器轉回 `undefined`（不得把 `null` 洩漏給 `AppStore`）。
3. **數值取值點**：Rust 端一律以「整數或浮點皆接受」的數值輔助函式取值，嚴禁 `as_f64().unwrap()`；`-0` 與 `> 2^53` 整數由型別層排除出介面契約（`Id` 為 `string`）。
4. **值域黃金向量**：`undefined`／`null`／`NaN`／`±Infinity`／`Date`／空 `Map`／空物件／巢狀混合，TS → Rust → TS 三向一致，納入 `frame.test.ts`。

#### `protocol.ts` API 通道對照總表

| 介面與功能分組 | `protocol.ts` 實際方法 | 控制／結構化區段（MessagePack） | 二進位直傳區段（Raw Binary Blobs） | 目標遷移階段 |
|---|---|---|---|---|
| **ProbeApi**（一次性 IGES 探測） | `probeIges(data, locale)` | `locale`, 錯誤診斷訊息 | 輸入：`data: Uint8Array` | **M2** |
| **JobApi**（一次性重運算，支援進度與硬取消） | `init`, `motionSweep(req, progress)`, `recognizeFeatures(doc, featureId, blobs, opts)` | `AssemblyDoc`, `SourceTree`, `MatePart`, `AssemblyMotionChecked`, `PartDoc`, `Command[]`, `ReconstructReport`（進度透過 Tauri Event 串流） | 輸入：`MotionPartData.shape: Uint8Array`（OCCT `BinTools` B-Rep）、`blobs: Map<string, Uint8Array>` | **M2** |
| **KernelApi — 生命週期與附件同步** | `init`, `setLocale`, `setBlobs`, `addBlob`, `retainParts` | `locale`, `{ occtMs, gcsMs }`, `sha256`, `keys: string[]` | 輸入：`blobs` / `data: Uint8Array` | **M1**（雙寫同步）→ **M4** |
| **KernelApi — STEP 組件結構匯入** | `readStepAssembly(bytes)` | `StepAssemblyPlan`（產品樹與警告） | 輸入：原始 STEP `bytes: Uint8Array`；輸出：拆分後各零件 STEP UTF-8 bytes | **M2** |
| **KernelApi — 工程圖投影、剖面與自動出圖** | `outlineContours`, `drawingViews`, `drawingPreviewMesh`, `drawingFeatures`, `drawingAssemblyEdges`, `autoDrawing`, `mainViewChoices`, `drawingElements` | `DrawingViewRequest[]`, HLR 可見／隱藏／切邊折線座標、`ViewFeature[]`, `ViewEdgeSet`, `DrawingDoc`, `ElementFacts[]` | 輸出：`PreviewMesh`（TypedArrays）、塗彩視圖 `ShadeImage` 像素／編碼位元組 | **M3** |
| **KernelApi — CAD 與批次網格匯出** | `exportStep`, `exportIges`, `exportAssemblyStep`, `exportStl`, `exportAssemblyStl`, `exportMesh`, `exportAssemblyMesh` | `PartDoc`, `AssemblyStepRequest`, 匯出選項、`warnings: string[]`, `triangles: number` | 輸出：`StlOutput.files[].data`、`MeshOutput.files[].data`（GLB/OBJ/MTL `Uint8Array`）、大型 STEP/IGES UTF-8 bytes | **M3** |
| **KernelApi — DFM 模具／壁厚與組件干涉分析** | `analyzeDraft`, `analyzeUndercut`, `analyzeThickness`, `interference`, `clearance`, `sweep`, `collisions`, `checkGeometry` | `DraftReport`, `UndercutReport`, `ThicknessReport`, `ClearanceResult`, `SweepOutcome`, `CollisionResult`, `GeometryReport[]` | 輸出：`InterferenceResult.overlaps[].mesh: MeshData`（6 組 TypedArrays） | **M3** |
| **KernelApi — 草圖即時求解與參照轉換** | `solveSketch`, `convertReferences`, `sketchSnapItems`, `entranceTarget` | `SketchSolveRequest`, `SketchSolvePayload`（含 `Map<Id, SolvedGeometry>`）、`ConvertPayload`, `SnapItem[]`, `EntranceTarget` | 無（純結構化小封包，單趟目標 `< 1.5 ms`） | **M4a / M4d** |
| **KernelApi — 零件再生、組件建構與量測／鈑金** | `rebuild`, `buildPart`, `buildMirrorPart`, `solveAssembly`, `motionParts`, `motionDriverValue`, `measure`, `exactMass`, `cavityVolume`, `selectionVolumes`, `cavityGraphics`, `flatPattern` | `PartDoc`, `FeatureResult[]`, `BodyPayload[]`, `faceNames`/`Fingerprints`, `frames`/`axes`/`points`/`systems`/`sketchGeometry` (`Map`), `MassProps`, `AssemblyResult`, `MeasureReport`, `FlatReport`, `heapBytes`/`heapBase` | 輸入：`buildPart` `bytes` 與 `SourceFileData.bytes`；輸出：`MeshData`、`vertexPoints: Float32Array`、參考 STL `meshes`、`CavityGraphic[].mesh`、`motionParts` `BinTools` `Uint8Array` | **M4b ～ M4d** |

#### 過渡期（M2～M3）跨引擎狀態橋接策略
- **M1 雙寫的確切語意（2026-12-20 審查定義）**：`init`、`setLocale`、`setBlobs`、`addBlob` 在桌面模式下**必須同時送達兩個引擎**——WASM worker 仍是 `rebuild` 等未遷移方法的執行者，少了 `init`／`setLocale`／`setBlobs` 就無法運作。回傳值**以 WASM 的答案為準**（例如 `init()` 的 `{occtMs, gcsMs}`），原生側只確認「同步是否成功」；原生失敗（找不到 `craft-worker.exe`、交握失敗、`KernelCrash`）時記錄診斷並**退回純 WASM**。現行 [apps/web/src/worker/transport.ts](../apps/web/src/worker/transport.ts) 是「原生優先、原生成功即不送 WASM」，會讓 WASM worker 永遠沒有 `init()`，與本規則不符，列為 M1b 第 1 項修正。
- **狀態與快取的擁有者**：凡需要在高水位熱替換後仍然存在的資料（`blobs`、`BuiltPartSnapshot`、`retainParts` 集合），一律由 **`craft-host`（父行程）**持有，worker 只持有可重建的工作集。
- **M2 零耦合**：`ProbeApi`、`JobApi` 與 `readStepAssembly` 均為**自包含輸入（Stateless RPC）**。特別是 `JobApi.motionSweep` 已在 ADR 0301 §3.7 設計為接收 `KernelApi.motionParts(keys)` 產出的 `BinTools` 二進位 B-Rep（`Uint8Array`），故 M2 無需同步任何內部 Worker 狀態即可直接切至原生 `craft-worker`。
  - **更正（2026-12-21 第二輪審查）**：「零耦合」只成立於**狀態**，不成立於**程式碼**。`job.worker.ts` 的 `recognizeFeatures` 呼叫 `reconstructImported`，後者在 `packages/regen/src/recognize/reconstruct.ts` 第 665～776 行反覆執行 `regen.rebuild()`，也就是需要完整的特徵再生引擎、持久命名與草圖求解（M4 的範圍）。`motionSweep` 呼叫 `sweepAssemblyCollisions`（`packages/regen/src/motionClearance.ts`），其中姿態求解 `sweepAssemblyMotion` 與 `@3db/assembly` 求解器是純 TS、完全不碰幾何核心；碰撞與間隙部分只用 5 個核心方法（`transformed`、`bounds`、`located`、`distance`、`release`）。若照 M2 原文把整個 job 搬進原生，就必須先移植組件求解器（M4d 範圍）。範圍修訂見 M2「範圍更正」。
- **M3 快取同步橋（`BuiltPartSnapshot`）——不做了（2026-12-24 註：採用 ADR 1006 的做法 B 後，重建與出圖在同一個原生行程；本項與下方補充只留作紀錄）**：在 M3（工程圖與組件干涉／匯出原生化）期間，若 `buildPart` 與 `rebuild` 仍由 WASM Worker 執行，`EngineTransport` 會在 WASM Worker 完成 `buildPart(key)` 或 `rebuild()` 後，按需提取一次 `BinTools` B-Rep 位元組流連同輕量元資料（`Topology`、`ElementNames`、`faceColors`、`HoleFeatures`、`SheetState`）寫入 **`craft-host`（父行程）持有**的 Content-Addressed 快取（以 SHA-256 `key` 索引，並隨 `retainParts` 同步釋放）。快取不得只存在 `craft-worker` 的行程記憶體，否則每次熱替換都會清空，與 §2.3 的替換承諾衝突。至 **M4d** `rebuild` 與 `buildPart` 原生化完成後，即移除此過渡橋接。
  - **補充（2026-12-21 第二輪審查）**：快照只涵蓋「已建好的形狀」。現行 `kernel.worker.ts` 的 `exportStep`／`exportIges`／`exportStl`／`exportMesh` 一進來就自己執行 `regen.rebuild(doc)`，不讀快取；`autoDrawing`／`mainViewChoices` 需要 `AutoDrawer`（`packages/autodraw` 加 `packages/drawing`，約 1.6 萬行，並依賴 `@3db/model`）。因此 M3 把這些方法切到原生之前，必須二擇一並寫進 M3：(a) 匯出改為「以 `doc` 的雜湊比對快照，命中才走原生，否則 WASM 先重建再同步快照」；(b) 這幾個方法留在 WASM，等 M4。`autoDrawing` 若在 M3 原生化，約 1.6 萬行的移植須算進 M3 時程，不能只算 HLR 本體。

---

## 2. Rust + C++ Workspace 與 Crate 依賴拓樸

### 2.1 目錄與 Crate 職責劃分（單向依賴鐵律）

於專案根目錄新增 `native/` Cargo Workspace，與既有 `apps/`、`packages/`、`tests/` 並存。各 Crate 嚴格遵守由下而上的單向無環依賴（以 `cargo-deny` 與 Workspace lint 守門）：

```text
3D-Craft/
├─ apps/
│  ├─ desktop/src-tauri/       # Tauri v2 桌面宿主（依賴 craft-host 與 craft-protocol）
│  ├─ web/                     # React 19 + Three.js 前端（新增 worker/frame.ts 與 worker/transport.ts）
│  └─ mcp/                     # MCP Server（原訂 M5 對接原生 craft-host，2026-12-26 取消）
├─ packages/                   # 既有 TS 套件（維持 @3db/* 命名以保護既有測試與型別穩定）
├─ tests/                      # phase0~phase8 / golden / e2e / acceptance 黃金驗證網
└─ native/                     # ★ 新增：Rust + C++ 原生引擎 Workspace
   ├─ Cargo.toml               # Workspace 根設定與統一依賴版本鎖定
   ├─ deps/                    # OCCT V8_0_1 預編譯下載雜湊鎖 (deps-lock.json) 與精簡 CMake 配方
   ├─ vendor/planegcs/         # 與 @salusoft89/planegcs@1.2.0 同源鎖定之 C++17 PlaneGCS 原始碼
   └─ crates/
      ├─ craft-protocol/       # [Layer 0] 純 Rust：protocol.ts / schema 型別、CraftFrame 二進位編解碼、輸入邊界驗證
      ├─ craft-naming/         # [Layer 1] 純 Rust：移植 @3db/naming（238 行持久命名、#k 幾何消歧、指紋解析）
      ├─ craft-occt-sys/       # [Layer 1] C++17 + cxx + CMake：唯一接觸 OCCT 標頭之薄 Facade、例外攔截與 Slot 表
      ├─ craft-gcs-sys/        # [Layer 1] C++17 + cxx + CMake：PlaneGCS 原生動態庫綁定
      ├─ craft-kernel/         # [Layer 2] 安全 Rust 幾何核心：RAII ShapeHandle、TBB 網格化、HLR、布林、BVH 光線分析、OS 記憶體探針
      ├─ craft-sketch/         # [Layer 2] 草圖約束映射、橢圓/交點播種、連動陣列簡化、零長退化防禦、封閉輪廓搜尋
      ├─ craft-engine/         # [Layer 3] 特徵再生 DAG、組件拘束與 Rayon 運動掃描、特徵辨識、工程圖 AutoDrawer、CAD/Mesh IO
      ├─ craft-worker/         # [Layer 4] 獨立無視窗運算子行程執行檔 (craft-worker.exe)
      ├─ craft-host/           # [Layer 4] 子行程監理器 (Supervisor)、Named Pipe/SHM 通訊、高水位雙緩衝熱替換
      └─ craft-cli/            # [Layer 5] 原生高速無頭 CLI / 批次驗證入口（原訂 M5，2026-12-26 取消）
```

```mermaid
flowchart BT
    Proto["craft-protocol\n(純 Rust / serde / rmp-serde / CraftFrame)"]
    Naming["craft-naming\n(純 Rust 拓樸持久命名)"]
    OcctSys["craft-occt-sys\n(C++17 Facade / cxx / OCCT V8_0_1)"]
    GcsSys["craft-gcs-sys\n(C++17 Facade / cxx / PlaneGCS)"]
    Kernel["craft-kernel\n(RAII ShapeHandle / BVH / OS Memory Probe)"]
    Sketch["craft-sketch\n(草圖映射 / 診斷 / 輪廓搜尋)"]
    Engine["craft-engine\n(Regenerator / Motion / Drawing / IO / Recognize)"]
    Worker["craft-worker (bin)\n(獨立隔離運算行程)"]
    Host["craft-host\n(Supervisor / Warm-Standby / IPC)"]
    Tauri["apps/desktop/src-tauri\n(Tauri v2 桌面端)"]
    Cli["craft-cli & MCP Host\n(無頭批次 / AI Agent)"]

    Naming --> Proto
    Kernel --> Proto
    Kernel --> OcctSys
    Sketch --> Proto
    Sketch --> GcsSys
    Engine --> Proto
    Engine --> Naming
    Engine --> Kernel
    Engine --> Sketch
    Worker --> Engine
    Host --> Proto
    Tauri --> Host
    Cli --> Host
```

---

### 2.2 C++ Facade（`craft-occt-sys` / `craft-gcs-sys`）例外攔截與 Handle 生命週期設計

#### 1. 粗粒度 C++ Facade 原則（拒絕自動綁定 4,500 個 OCCT 符號）
不採用自動綁定全量 OCCT 類別的方式（那會重蹈細粒度 FFI 覆轍並導致 C++ 模板膨脹）。`craft-occt-sys` 以手寫的**領域批次 C++17 Facade**（`occt_facade.h` / `occt_facade.cpp`）搭配 Rust `cxx` crate：
- **內部暫存物件 100% 堆疊配置（Stack RAII）**：諸如 `gp_Pnt`、`gp_Trsf`、`BRepBuilderAPI_MakeWire`、`TopTools_IndexedMapOfShape`、`ShapeFix_Shape`、`GProp_GProps` 全部作為 C++ 函式區域變數配置於原生堆疊，函式返回即自動解構，徹底消除過去 Embind `new oc.gp_Pnt(...)` + `arena.own()` 的手動追蹤負擔。
- **整批緩衝區輸出**：`extract_topology_and_mesh` 在單次 C++ 呼叫中完成 `TopExp::MapShapes` 與三角形／邊折線提取，直接寫入 `cxx::Vec<f32>` / `cxx::Vec<u32>` / `cxx::Vec<i32>` 連續記憶體，跨 FFI 零逐元素迴圈。
- **記憶體串流取代虛擬檔案系統**：在 [packages/kernel/src/kernel.ts](../packages/kernel/src/kernel.ts) 中，WASM 版因 Embind 限制必須透過 `oc.FS.writeFile("/shape-N.bin")` 讀寫虛擬檔案；原生 C++ Facade 一律改用 `BinTools::Write(shape, std::ostream&)` / `BinTools::Read(shape, std::istream&)` 與 `STEPControl_Reader::ReadStream`，完全無磁碟暫存檔 I/O 與檔名競爭。
- **全域靜態設定執行緒安全**：針對 OCCT `Interface_Static::SetCVal`（STEP Schema `AP214IS`/`AP242DIS`、IGES 單位與 BRep 模式）的非執行緒安全特性，於 Facade 層以靜態 `std::mutex g_exchange_mutex` 嚴格保護讀寫臨界區（或採用 OCCT `V8_0_1` 之 `DESTEP_ConfigurationNode` 局部配置節點），並在離開作用域時透過 RAII Guard 強制復原預設值。

#### 2. 例外與硬崩潰三層防禦（Zero UB Across FFI）
C++ 例外一旦穿透 `extern "C"` / `cxx` 邊界進入 Rust stack frame 即屬未定義行為（UB）。本架構實施三層攔截：
1. **關閉 OCCT 全域信號劫持**：子行程啟動時確保 `OSD::SetSignal(false)`，不讓 OCCT 將作業系統存取違規暗中轉成不完整的 C++ 例外而繼續在損毀的記憶體上運行（對齊 ADR 0242 精神）。
2. **`OCCT_GUARD` 統一捕獲巨集**：每一個 `#[cxx::bridge]` 匯出之 C++ 函式本體強制包覆於巨集內：
   - 捕獲 `const Standard_Failure& e`：提取 `e.DynamicType()->Name()` 與 `e.GetMessageString()`，轉為結構化拒絕錯誤（映射為 Rust `Err(KernelError::OcctRefusal { class, message })`）。
   - 捕獲 `const std::bad_alloc&` / `const std::exception&` / `...`：轉為明確錯誤回傳 Rust，**保證任何 C++ throw 100% 止步於 C++ 邊界內**。
3. **致命存取違規（SEH / `SIGSEGV`）由子行程邊界隔離**：當底層 OCCT 發生不可恢復的空指標解參考或堆疊溢位時，`craft-worker.exe` 直接由作業系統終止；父行程 `craft-host` 立即從斷開的 Pipe 與非零 Exit Code 獲知，將該次呼叫包裝為 `error.name = 'KernelCrash'`（100% 相容 [apps/web/src/worker/crash.ts](../apps/web/src/worker/crash.ts) 的 `isWorkerCrash` 與 [apps/web/src/state/store.ts](../apps/web/src/state/store.ts) 的 `crashesInARow >= 2` 死循環阻斷邏輯）。

#### 3. 世代索引表（Generational `ShapeSlot`）與 Rust RAII `Drop`
- C++ Facade 內部維護受保護的 `ShapeRegistry`（`std::vector<Slot>`，每格含 `TopoDS_Shape shape; uint32_t generation; bool alive;` 與 free-list），對外只發放 `uint64_t` 句柄（高 32 位為 `generation`，低 32 位為 `index`）。
- Rust `craft-kernel` 將其封裝為不可 `Copy` 的 `pub struct ShapeHandle { raw: u64, registry: Arc<RegistryHandle> }`：
  - 實作 `Drop for ShapeHandle`，離開 Rust 作用域自動釋放 C++ `TopoDS_Shape` 並遞增該 slot 的 `generation`，從根本上杜絕 ABA 誤用與遺忘釋放（對應 `AGENTS.md` §4 2026-11-03「成功與失敗分支皆須明確歸屬」教訓）。
  - 提供 `registry.live_count() -> usize` 供單元測試斷言每次重建或匯出前後本專案持有的形狀數嚴格歸零或恆定（責任驗證，區別於下方 OS 行程記憶體量測）。

---

### 2.3 `craft-worker` 子行程隔離與高水位無痛重啟協議

#### 為何 64-bit 原生環境仍必須隔離並重啟子行程
依據 [AGENTS.md](../AGENTS.md) §3.5 之大量隔離實驗事實，OCCT 的 `BRepAlgoAPI_Common` / `Cut`（特別是帶 B-spline 面的螺牙每次 +10.0 MiB、螺旋壓花每次 +11.6 MiB、階梯剖面每次 +0.42 MiB、甚至 12,720 次 `BRepExtrema_DistShapeShape` +56.4 MiB）會在 OCCT C++ 內部配置池中產生永久滯留記憶體。在 64-bit 原生環境下雖不會在 4 GiB 立即崩潰，但長時間建模仍會持續侵蝕系統 RAM。**作業系統行程終止是唯一能 100% 強制回收 OCCT 內部滯留堆積的物理手段。**

#### 真實 OS 記憶體指標與高水位雙緩衝熱替換（Warm-Standby Hot-Swap）
1. **真實指標採集（嚴禁代理指標，`AGENTS.md` §3.1）**：
   - `craft-worker` 內建 `mem::read_process_memory()`：
     - **Windows**：呼叫 `Win32 K32GetProcessMemoryInfo` 讀取 `PROCESS_MEMORY_COUNTERS_EX::PrivateUsage`（真實 Commit Charge / Private Bytes，不受 OS Working Set 換頁壓縮干擾而假性變小）與 `WorkingSetSize`。
     - **Linux**：解析 `/proc/self/status` 之 `RssAnon` 與 `VmRSS`。
     - **macOS**：呼叫 `task_info(TASK_BASIC_INFO)` / `TASK_VM_INFO` 讀取 `phys_footprint`。
   - `craft-worker` 完成 OCCT 與 PlaneGCS 初始化後立即記錄 `base_private_bytes`（強制斷言 `> 0`），每次 `rebuild` 回傳真實 `heapBytes = current_private_bytes` 與 `heapBase = base_private_bytes`，無縫銜接既有 [apps/web/src/worker/heap.ts](../apps/web/src/worker/heap.ts) 的 `shouldRestartHeap(current, base, limit)` 決策模型。**決策權唯一**（2026-12-20 審查新增）：過渡期原生子行程的熱替換由 `craft-host` 自治，頁面的 `recycleIfHeapHigh` 只負責 WASM worker，兩者不重複觸發；兩處的門檻常數與判斷函式須來自同一份設定（現行 `craft-host` 內有一份重複的 `craft_kernel_should_restart`）。
2. **雙緩衝熱替換流程**（2026-12-20 審查修訂；原「延遲 < 20 ms」為未實測估計值，改以 M1b 實測為準）：
   - 觸發條件 `current_private_bytes - base_private_bytes > limit`（產品預設 `512 MiB`，測試可注入任意小閾值實質觸發）。**`base` 必須在 session 回放完成後重新量測**（`locale`、`blobs`、`BuiltPartSnapshot` 載入之後），否則大型組件的正常常駐狀態會被誤判為洩漏，形成「替換 → 回放 → 超限 → 再替換」迴圈；並設**替換預算**（同一文件連續替換達上限即停止並回報），對齊 `store.ts` `recycledFor` 單次保護（ADR 0271）。
   - 流程（順序為硬性規範）：
     1. **先回覆、後替換**：當次結果先回給頁面，替換在背景進行，**不得阻塞當次回覆**。現行 [native/crates/craft-host/src/supervisor.rs](../native/crates/craft-host/src/supervisor.rs) 的 `invoke_with_blobs` 在回覆前同步完成 spawn、回放與最多 500 ms 的關閉等待，須改。
     2. **真正的預熱**：待命行程平時就必須存在且已完成 session 回放（現行只在第一次超限時才建立，且是在請求的路徑上）。行程啟動與 DLL 映射的實測成本寫入 `DEV_LOG.md`。
     3. **原子切換與回收**：後續請求改路由至新行程，舊行程送 `Shutdown`（500 ms 未退出則 `kill()`），作業系統回收其滯留記憶體。
   - **記憶體探針不得多佔一趟往返**：`privateBytes` 由 worker 附在每個回應的 metadata。現行實作在每次成功呼叫後額外送一次 `memoryProbe`，使每次呼叫變成兩趟 IPC，與 M4 的 `solveSketch < 2 ms` 目標衝突。
   - **狀態回放完整性**：`setBlobs`（整批設定）與 `retainParts`（釋放）都必須鏡像到 host 的 session（現行只鏡像 `addBlob`，且沒有釋放語意，回放集合只會成長）。host 側的 blob 副本改為 content-addressed 存放區（磁碟或記憶體映射），避免 WASM worker、host、作用中 worker、待命 worker **四份**大型 blob 同時常駐。
   - **崩潰後必須復活**：作用中 worker 崩潰後，`craft-host` 丟棄該 channel 並重新 spawn。現行把已死的 channel 放回 `active`，之後每次呼叫都失敗，直到重開程式。
   - **常駐 worker 的取消路徑**：OCCT 不可中斷，頁面既有「重建停滯即替換 worker」的語意需要對應的原生命令（例如 `craft_worker_cancel`），且此命令**不得需要取得 supervisor 的全域鎖**。
   - **一次性 job 的鎖與取消**：job 執行期間不得持有 supervisor 全域鎖。現行 `job_call` 持鎖直到 job 結束，`cancel_job` 因此拿不到鎖——取消只有在 job 閑置時才成功，等於沒有取消；同時常駐 worker 的所有呼叫都會被執行中的 job 卡住。
   - **資料通道不得是 stdout（2026-12-21 第二輪審查；2026-12-22 已完成，見 [ADR 1001](adr/1001-worker-reply-channel.md)；以下為當時的分析）**：現行 `craft-worker` 以 stdin／stdout 傳 `[u32 長度][CraftFrame]`（`craft-worker/src/main.rs`、`craft-host/src/pipe_shm.rs`）。OCCT 的 `Message::DefaultMessenger()` 建構時預設加入 `Message_PrinterOStream`，輸出到 `std::cout`（已讀 OCCT `b8f597c67781` 原始碼 `Message_Messenger.cxx`、`Message_PrinterOStream.cxx` 確認），而 `IGESControl_Reader.cxx`、`IGESData_IGESReaderTool.cxx`、`XSControl_Reader.cxx` 都會送訊息。M1 測試沒有呼叫讀檔器，所以是綠燈；M2 第一個 `probeIges`／`readStepAssembly` 只要讀到一個會出警告的檔案，訊息文字就會插進資料流：host 讀到的長度欄位變成亂碼，結果是誤報 `KernelCrash`，或依亂碼長度等待永遠不會到的位元組而卡住。修法須兩者都做：(1) 資料改走專用管道（繼承的匿名管道 handle，或具名管道），worker 啟動時、載入 OCCT 之前，把 `STD_OUTPUT_HANDLE` 與 C 執行期的 fd 1 導向 `NUL` 或 stderr 記錄檔；(2) 移除預設的 `Message_PrinterOStream`，改裝一個把訊息轉成結構化診斷（隨回應回傳或寫入記錄）的 printer。驗收：以會產生讀檔警告的 IGES 樣本，經真實 `craft-worker.exe` 連續讀 100 次，資料流不斷；另加一個刻意在 facade 內寫 `std::cout` 與 `printf` 的測試方法，回應仍然正確。
   - **`recycled` 旗標必須有人接手（2026-12-21 第二輪審查）**：host 在熱替換時把回覆標成 `recycled`（`supervisor.rs`），但 `craft.rs`、`transport.ts`、`store.ts` 都沒有讀它。現在原生只有 `init`／blobs，所以無害；從 M3 起原生 worker 會持有「目前零件的重建結果」（WASM 版的 `lastResult`，`measure`、`analyzeDraft`、`outlineContours`、`flatPattern` 都靠它），替換後這份狀態會在頁面不知情的情況下消失，下一個查詢回「沒有本體」。規則：替換後重建結果由誰補上要寫死——建議比照 WASM 路徑（`store.recycleIfHeapHigh` 在 `restartWorker()` 之後 `void this.run()`），由 `craft.rs` 轉送 `recycled`、頁面收到後重新送出 `rebuild`，並沿用 `recycledFor` 的單次保護；測試以「替換後立刻 `measure`」鎖住。
3. **孤兒行程零殘留防禦**：
   - Windows 上 `craft-host` 建立具 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 旗標的 **Win32 Job Object**，所有產生的常駐與一次性 `craft-worker.exe` 一律納入該 Job Object；即使 Tauri 主程式遭遇斷電或強制結束，Windows 核心保證自動清理全部子行程。Linux 對應設定 `prctl(PR_SET_PDEATHSIG, SIGKILL)`。
   - **已知競態窗口**：現行實作在行程建立之後才以 PID 指派到 Job Object，兩者之間 host 若被殺死，該子行程可能成為孤兒。worker 不衍生子行程，窗口極短，可接受，但必須以「殺死 host 後 `craft-worker.exe` 數量為 0」的實測鎖定（M1b 第 8 項已以 `killing_the_host_leaves_no_worker` 實測：helper host 以 `TerminateProcess` 強殺後，worker PID 在 2 秒內消失）。

---

## 3. Windows 優先的 OCCT / PlaneGCS 預編譯與建置策略

### 3.1 上游版本真值釘選（Ground-Truth Version Pinning）

經核對現有 `libcascade@3.0.2` 建置溯源清單（`opencascade_single.provenance.json`）與 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)：
- **現有 WASM OCCT 真實版本**：**Open CASCADE Technology `V8_0_1`**（commit `b8f597c677811d1f9f4d8a97f5ae2825c0353a42`），採用 7.8+ 新版 DataExchange 模組命名（`TKDE`、`TKDESTEP`、`TKDEIGES`、`TKDEGLTF`）與 `BinTools` Version 4 二進位格式。
- **現有 WASM PlaneGCS 真實版本**：`@salusoft89/planegcs@1.2.0`（FreeCAD `PlaneGCS` 2D 約束求解器，LGPL-2.0-or-later，僅依賴 header-only `Eigen3`）。

> [!IMPORTANT]
> 若原生端隨意安裝舊版 OCCT（如 7.6 / 7.7），不僅 CMake 目標名稱（舊 `TKSTEP` vs 新 `TKDESTEP`）不相容，且在 M2 雙引擎過渡期由 WASM `Kernel.shapeBytes`（`BinTools.Write`）匯出給原生 `motionSweep`（`BinTools::Read`）的二進位 B-Rep 串流可能發生格式版號拒絕，圓角／縫合歷史（`ShapeUpgrade_UnifySameDomain::History`）亦會有行為偏移。因此**原生 OCCT 必須明確釘選 `V8_0_1`（commit `b8f597c67781`）**。

### 3.2 取得方案比較與選定決策

| 評估維度 | 方案 A：官方 `vcpkg` 現成 Port 現場編譯 | 方案 B：`conda-forge` (`pixi`) 預編譯包 | 方案 C（★ 選定）：專案釘選 `V8_0_1` 精簡預編譯 SDK + 同源動態編譯 `PlaneGCS` |
|---|---|---|---|
| **版本精確度** | 官方 registry 版本隨滾動更新（常滯後於 `V8_0_1`），需自寫 overlay port | 版本由 conda 通道決定，難以精確釘選至 `b8f597c67781` | **100% 釘選 `V8_0_1` (`b8f597c67781`)**，與 WASM 黃金基準完全同源 |
| **首次建置耗時** | Windows 本機從原始碼編譯 OCCT 需 **25～45 分鐘** | 下載快（1～2 分鐘） | `scripts/setup-native-deps.mjs` 下載預編譯包 **< 30 秒**；PlaneGCS 僅 ~15 個 `.cpp` 檔，本機編譯 **< 5 秒** |
| **依賴純淨度與安裝包體積** | 預設易帶入 Tcl/Tk、FreeType、VTK 等非必要 DLL | 綁定 Conda 環境大量底層 DLL，打包進 Tauri NSIS 易發生 DLL 衝突 | 僅編譯無頭 CAD 必備模組（Foundation + Modeling + XCAF/STEP/IGES + TBB），關閉 Draw/Tcl/VTK/FreeType，DLL 乾淨可控 |
| **LGPL 授權合規** | 可選動態或靜態（靜態連結違反 LGPL 可替換義務） | 動態連結 | **全動態連結（`.dll` / `.so` / `.dylib`）**，使用者可自行替換動態庫，符合 OCCT 與 PlaneGCS LGPL 規範 |

#### 選定落地方案細節
1. **OCCT `V8_0_1` 精簡預編譯 SDK（`native/deps/`）**：
   - 以 `native/deps/build-occt.cmake` 定義標準無頭配方：`BUILD_LIBRARY_TYPE=Shared`、`USE_TBB=ON`、`USE_FREETYPE=OFF`（草圖文字已由 `@3db/sketch/font` 純向量字庫處理）、`USE_VTK=OFF`、`USE_TCL=OFF`、`BUILD_MODULE_Draw=OFF`、`BUILD_MODULE_Visualization=OFF`。
   - 由獨立建置腳本／GitHub Actions Workflow 一次產出 `occt-8.0.1-x86_64-pc-windows-msvc.zip`（含 `include/`、`lib/*.lib`、`bin/TK*.dll`、`tbb12.dll` 與符號檔），於 `native/deps/deps-lock.json` 鎖定 URL 與 **SHA-256 雜湊**。
   - 開發者執行 `node scripts/setup-native-deps.mjs`（整合至 `npm run doctor`）即自動校驗並解壓至 `native/.deps/occt-8.0.1/`；同時允許透過環境變數 `OCCT_ROOT` 指向自建或企業內部路徑。
2. **PlaneGCS 原生建置（`craft-gcs-sys`）**：
   - 將與 `@salusoft89/planegcs@1.2.0` 完全同源的 `PlaneGCS` C++ 原始碼（不含修改）置於 `native/vendor/planegcs/`，搭配預置 `Eigen3` 標頭，由 `craft-gcs-sys/CMakeLists.txt` 編譯為**獨立動態連結庫 `craft_planegcs.dll`**（保留 LGPL-2.0-or-later 動態替換能力，且無 WASM 版 16/32 MiB 線性記憶體上限，徹底解除大陣列草圖 OOM 限制）。

### 3.3 Windows MSVC ABI 與連結鐵律

在 Windows `x86_64-pc-windows-msvc` 工具鏈下，C++ 與 Rust 混編最致命的陷阱是 **CRT（C Runtime）不一致**。本專案強制執行以下四條硬規則：
1. **統一動態 Release CRT（`/MD`）**：
   - Rust 在 MSVC 目標預設連結動態 `msvcrt.dll`（等同 `/MD`）。**嚴禁**在 `.cargo/config.toml` 開啟 `target-feature=+crt-static`（`/MT`）。
   - **禁止 Debug CRT（`/MDd`）混入**：即使執行 `cargo test`（Rust `dev` profile），`craft-occt-sys/build.rs` 與 `craft-gcs-sys/build.rs` 呼叫 `cmake::Config` 時**必須強制指定 `.profile("RelWithDebInfo")`**（對應 MSVC `/MD /O2 /Zi`），絕不允許 CMake 退回 `Debug`（`/MDd`）。混連 `/MD`（預編譯 OCCT DLL）與 `/MDd`（Facade）會在第一個跨邊界 `std::string` 解構時立即觸發 Heap Corruption 崩潰。
   - 在 `occt_facade.cpp` 加入編譯期靜態斷言：`#if defined(_MSC_VER) && defined(_DEBUG) #error "MSVC Debug CRT (/MDd) is forbidden; link against /MD RelWithDebInfo or Release" #endif`。
2. **浮點數決定性旗標**：MSVC 統一指定 `/fp:precise`（Clang/GCC 指定 `-fno-fast-math -ffp-contract=off`），嚴禁 `/fp:fast`，確保幾何求交與收斂行為跨平台穩定。
3. **跨 DLL 記憶體釋放邊界**：OCCT 物件一律使用 `opencascade::handle<T>` 或值型別並於 Facade 編譯單元內解構；跨 `cxx` 傳遞之緩衝區一律使用 `rust::Vec<T>`（由 Rust 配置器統一管理）。
4. **DLL 自動部署**：`build.rs` 與桌面打包腳本將 `TK*.dll`、`tbb12.dll`、`craft_planegcs.dll` 與 `craft-worker.exe` 自動同步至執行檔同級目錄（Windows DLL Search Order 第一順位），不污染系統 `PATH`，亦不受使用者機器已安裝之 FreeCAD / OpenCASCADE 舊版 DLL 干擾。

### 3.4 CI 快取策略

1. **預編譯依賴快取（0 秒編譯 OCCT）**：GitHub Actions 以 `actions/cache@v4` 快取 `native/.deps`，Cache Key 為 `occt-deps-${{ runner.os }}-${{ hashFiles('native/deps/deps-lock.json') }}`。
2. **Rust 與 C++ Facade 增量快取**：採用 `Swatinem/rust-cache@v2` 快取 `native/target` 與 `apps/desktop/src-tauri/target`，搭配 `mozilla-actions/sccache-action` 快取 `cxx` 生成之 C++ 物件檔，將日常 PR 原生建置與測試時間控制在 **90 秒以內**。

---

## 4. 分階段開發里程碑（M0 ～ M5）

> [!WARNING]
> **全階段通用鐵律（延續 [AGENTS.md](../AGENTS.md)）**：
> 1. **零代理指標**：所有原生記憶體斷言必須讀取真實 OS `PrivateUsage` / `RssAnon`，且必先斷言 `initial_bytes > 0` 與對照組成長 `> 0`，嚴禁以 `live_handles == 0` 冒稱「無記憶體洩漏」。
> 2. **測試門檻零妥協**：遷移期間若發現雙邊幾何差異，必須追查根因（版本、參數傳遞、法向／方位慣例），**嚴禁放寬既有 `tests/` 誤差容差、延長逾時或標記 `skip`**。
> 3. **CI 與既有測試紅燈零容忍**：任何失敗不得未經乾淨基準實證即標為「既有問題」跳過（`AGENTS.md` §3.6）。
> 4. **「完成」的證據等級（2026-12-20 審查新增）**：原生路徑的任何里程碑，只有在**真實桌面殼層**（Tauri + WebView2 + 實機 `craft-worker.exe`）上跑過並留下實測數據，才算完成。單元測試、`cargo check`、Node 內的純編解碼耗時，都是代理指標，不得據以宣告 Go。原生側任何環節失效（找不到 worker、交握失敗、協定版號不符、`KernelCrash`）時，頁面**一律退回 WASM**，桌面版不得因此無法開機。

---

### Milestone 0（M0）：專案基準化、原生工具鏈打通與垂直效能實證（預估 1～2 週）

**階段目標**：在 `3D-Craft` 建立 100% 乾淨的測試與文件守門基準，打通 Windows MSVC 下 `Rust ↔ cxx ↔ OCCT V8_0_1` 單指令編譯鏈，並以真實數據驗證原生 64-bit + TBB 多執行緒的效能與記憶體特性。

#### 具體檔案改動點
- **修改**：
  - [scripts/check-repository.mjs](../scripts/check-repository.mjs)：於 `documentRole` 正式登記 `'docs/3d-craft-roadmap.md': '架構路線圖'`，並支援納入 `native/Cargo.lock` 統計。
  - [docs/repository-inventory.md](../docs/repository-inventory.md)：執行 `npm run docs:sync` 更新衍生盤點。
  - `.gitignore`：加入 `native/target/` 與 `native/.deps/`。
- **新增**：
  - `scripts/setup-native-deps.mjs`、`native/deps/deps-lock.json`、`native/deps/build-occt.cmake`
  - `native/Cargo.toml`
  - `native/crates/craft-occt-sys/{Cargo.toml, build.rs, CMakeLists.txt, include/occt_facade.h, src/occt_facade.cpp, src/lib.rs}`
  - `native/crates/craft-kernel/{Cargo.toml, src/lib.rs, src/mem.rs, tests/m0_vertical_bench.rs}`

#### 核心工作項目
1. 完成儲存庫初始化、`npm ci`、`npm run setup:hooks`，確認 `npm run prepush` 與既有 Vitest 核心測試全綠。
2. 完成 OCCT `V8_0_1`（commit `b8f597c67781`）Windows MSVC `/MD` 預編譯包部署腳本，建立 `craft-occt-sys` 的 `OCCT_GUARD` 例外攔截與世代 `ShapeSlot` 原型。
3. 實作真實 OS 記憶體探針 `craft_kernel::mem::process_memory()`（Win32 `K32GetProcessMemoryInfo`），撰寫真值存在性防呆測試（斷言啟動基準 `> 0`，且配置／釋放已知 32 MiB 原生區塊能被精確觀測）。
4. 執行**三項垂直基準對照實驗**（與現行 Node + `libcascade` WASM 同機實測比較）：
   - **基準 1（B-spline 布林壓力）**：4 線 6 圈真實螺牙特徵連續重建 20 次（對齊 `tests/phase3/thread.test.ts`）。
   - **基準 2（大型 STEP + TBB 平行網格化）**：載入 `tests/fixtures/public-cad/` 公開 STEP 樣本，執行 `repairImport` 與 `BRepMesh_IncrementalMesh(..., InParallel = true)`。
   - **基準 3（高頻位置變換距離探針）**：一對閉合樣條實體以 `TopLoc_Location`（`located`）連續執行 2,000 次與 12,720 次 `BRepExtrema_DistShapeShape`（對照 `AGENTS.md` §3.5 2026-12-17 量測）。

#### Go / No-Go 量化驗收指標
- [x] `npm run prepush`（`typecheck` + `lint:rules` + `lint:deps` + `lint:i18n` + `lint:repo`）0 錯誤通過。
- [x] 全新終端機執行 `node scripts/setup-native-deps.mjs` 後，`cargo test --manifest-path native/Cargo.toml` 一次編譯並通過全部測試，無 `/MDd` ABI 警告。
- [x] **例外安全**：故意傳入半徑 `0`、退化共線邊圓角等非法幾何觸發 C++ `Standard_Failure`，100% 轉為結構化 Rust `Err`，0 次行程崩潰。
- [x] **幾何真值一致**：基準 1～3 的體積、表面積與拓樸計數（面／邊／頂點數）與 WASM 版相對誤差 **≤ `1e-9`**。
- [x] **效能達標**：基準 1 與基準 3 耗時 **≤ WASM 版之 60%**（≥ 1.7x 加速；實測分別為 **40.08% / 2.49x** 與 **25.76% / 3.88x**）；基準 2 平行網格化耗時 **≤ WASM 版之 35%**（≥ 2.8x 加速；實測為 **25.65% / 3.90x**）。
- [x] **真實記憶體曲線建檔**：以 Win32 `PrivateUsage` 記錄基準 1 與基準 3 的真實記憶體成長斜率（MiB／次），寫入 `DEV_LOG.md`。

---

### Milestone 1（M1）：`CraftFrame` 二進位協議、`EngineTransport` 與子行程監理器（預估 1～2 週）

**階段目標**：打通 `React UI ↔ EngineTransport ↔ Tauri v2 Raw IPC ↔ craft-host ↔ craft-worker.exe` 全鏈路二進位通訊與高水位自動熱替換機制，且對現有桌面與網頁功能保持 **0 回歸**。

> **狀態（2026-12-20 M1b 執行後）：修正已落地，原生整合測試全綠，真實殼層 E2E 仍受環境阻塞。** M1b 八項中第 1～5、7、8 項已完成（詳見下方各項標註與 `DEV_LOG.md` 2026-12-20 M1b 節）；第 6 項「真實 WebView2 殼層量測」在本機無法執行——建置出的 `desktop.exe` 卡在 **Tauri/tao 事件迴圈啟動**（`app.run()` 後沒有任何 `RunEvent`、`setup` 鉤子從未執行、WebView2 無 renderer 行程、CDP 頁面 target 永遠空白），以不含 M1b 程式碼的最小 Tauri 示範程式亦能重現，發生在 M1b 任何程式碼之前；量測腳本 `scripts/measure-desktop-e2e.mjs` 已就緒並會快速失敗回報此狀態。**第 6 項與 GitHub Actions 實際跑過之前，不得宣稱 M1 驗收完成。**
> **更新（2026-12-23）**：M1 的 Go／No-Go 四項已全部勾選。`< 8 ms` 於 2026-12-22 在真實殼層通過（ADR 1000）；高水位重啟與崩潰強殺於 2026-12-23 在真實殼層通過（`scripts/verify-m1-resilience.mjs`；高水位以兩半證據合併判定，見該項）。上方「環境阻塞」的敘述已不成立。M1b 第 5 項的 Windows release workflow 依使用者 2026-12-20 指示仍暫緩。

#### 具體檔案改動點
- **新增**：
  - `native/crates/craft-protocol/{Cargo.toml, src/lib.rs, src/frame.rs, src/rpc.rs}`
  - `native/crates/craft-worker/{Cargo.toml, src/main.rs}`
  - `native/crates/craft-host/{Cargo.toml, src/lib.rs, src/supervisor.rs, src/pipe_shm.rs, src/job_object.rs}`
  - `apps/web/src/worker/frame.ts`（`CraftFrame` 零拷貝 `ArrayBuffer` 解析與 `Map` 雙向編解碼）
  - `apps/web/src/worker/transport.ts`（`EngineTransport` 方法級雙引擎路由器與 `shadowVerify` 對照鉤子）
- **修改**：
  - [apps/desktop/src-tauri/Cargo.toml](../apps/desktop/src-tauri/Cargo.toml) 與 [apps/desktop/src-tauri/src/main.rs](../apps/desktop/src-tauri/src/main.rs)：掛載 `craft_host::Supervisor` 受管狀態與二進位指令 `craft_invoke`、`craft_job_spawn`、`craft_job_cancel`。
  - [apps/web/src/state/store.ts](../apps/web/src/state/store.ts)：將 `startWorker` / `restartWorker` 抽象為透過 `EngineTransport` 呼叫，保留 `watchingForCrash` 與 `recycleIfHeapHigh` 完整語意。
  - [scripts/check-deps.mjs](../scripts/check-deps.mjs)：確認主執行緒 0 WASM 守門規則涵蓋新傳輸模組。

#### 核心工作項目
1. 實作 `CraftFrame` 封包編解碼器（Rust + TypeScript 雙端）與 `Map` / `TypedArray` 零拷貝切片測試。
2. 實作 `craft-host` 的常駐 `KernelWorker` 雙緩衝預熱替換（Warm-Standby Hot-Swap）、一次性 `EphemeralWorker` 強殺取消機制，以及 Windows Job Object（`KILL_ON_JOB_CLOSE`）孤兒行程防禦。
3. 接通第一個端到端原生方法 `init()`、`setLocale()`、`setBlobs()` / `addBlob()`（雙寫同步模式）。

#### Go / No-Go 量化驗收指標
- [x] **二進位傳輸效能**：100,000 三角形之 `MeshData`（6 組 TypedArray，共約 4.8 MiB）跨 `WebView2 ↔ Tauri ↔ craft-worker` 單趟往返總延遲 **< 8 ms**，前端還原之 `Float32Array` / `Uint32Array` / `Int32Array` 與 `Map` 內容逐位元一致。
  — **2026-12-22 真實殼層通過（ADR 1000，共享緩衝區）**：release，經產品的 `transport.ts`，N=200、9 輪，中位數 5.3～5.5 ms、P95 6.1～6.4 ms，每次比對全部內容。以中位數判定（使用者 2026-12-22 裁決），P95 一併記錄。殼層與 worker 之後退出 Windows 省電排程；WebView2 強制省電時中位數 5.5～7.1 ms（P95 8.1～9.4 ms）。下一則是通過前的紀錄。
  — **真實殼層未實測（環境阻塞）**。已完成的替代證據：(a) Node 內純編解碼 `< 8 ms`，且 6 組 TypedArray 逐位元一致（`apps/web/test/frame.test.ts` 8 passed）；(b) host↔worker 管道實測（release worker，N=20）：1 MiB `echoBlobs` 往返中位數 **1.74 ms**（P95 4.08 ms），worker spawn+init 中位數 **23.49 ms**（P95 25.41 ms），待命行程 spawn 中位數 24.36 ms；(c) `scripts/measure-desktop-e2e.mjs` 已寫好（CDP 驅動真實殼層頁面、N=200、量 `memoryProbe` 小呼叫與 4.8 MiB `echoBlobs`），但本機建置的 `desktop.exe` 在 Tauri/tao 事件迴圈啟動即掛起（`app.run()` 後沒有任何 `RunEvent`、`setup` 鉤子從未執行、無 renderer 行程），無法量到 WebView2↔Tauri 段。**4.8 MiB 資料量下 1.74 ms 的管道成本顯示 `< 8 ms` 應可達成，但 WebView2 段仍是未量測的未知數，依 §4 鐵律 4 不得以代理指標宣稱達標。**
- [x] **真實高水位重啟驗證（非 Mock）**：在整合測試中將 `heap_growth_limit` 設為 `64 MiB`，驅動 `craft-worker` 連續執行真實 B-spline 布林直至 `PrivateUsage - base > 64 MiB`，驗證：
  1. 當次結果完整回傳；
  2. 新接班子行程 `PrivateUsage` 降至啟動基準（`< base + 16 MiB`）；
  3. 舊子行程 PID 在 1 秒內完全終止並向 OS 歸還記憶體。
  — **已完成（測試注入較小門檻）**。`real_thread_boolean_drives_hot_swap` 以真實 4 線 6 圈螺牙布林（`booleanProbe`，每次呼叫皆驗 `valid`／`solids=1`／`volume>0`／`liveShapesAfterDrop=0`）搭配 `heap_growth_limit = 8 MiB` 驅動替換：當次結果完整回傳、`recycled=true`、由預熱待命行程接班、舊 PID 於 1 秒內消失、繼任者記憶體 `< 200 MiB`（門檻 8 MiB，非 64 MiB；原 64 MiB 門檻由 `high_water_hot_swap_replaces_the_process_with_real_memory` 以 `retainProbe` 80 MiB 覆蓋）。另 `invoke` 回覆在替換排程前即回傳（`recycled` 旗標、背景執行緒 `finish_swap`）。
  — **2026-12-23 真實殼層，兩半合併判定通過（使用者裁決）**：release 殼層、產品門檻 512 MiB，`scripts/verify-m1-resilience.mjs` 跑 3 輪（第 3 輪布林只跑 5 次）。**原條文「以真實 B-spline 布林驅動直至超過門檻」在真實殼層做不到**：`booleanProbe` 各 200 次（每次約 1.2 s），每次回覆都完整（有效、單一實體、體積逐位相同、無殘留形狀），但 worker 記憶體在 base 之上 25～240 MiB 之間來回，400 次沒有一次到 512 MiB，沒有觸發替換（每 5 次才讀一次記憶體，峰值可能更高；200 次也不足以斷言不會再成長，AGENTS §3.5）。因此改以兩半證據判定，三項數字門檻不變：(a) 真實布林能驅動替換——host 整合測試 `real_thread_boolean_drives_hot_swap`（門檻 8 MiB）；(b) 替換本身在真實殼層——以 `retainProbe` 佔住 550／442 MiB 推過 512 MiB（第 2、3 輪各一次；第 1 輪後才加入此段）：當次回覆完整（66／52 ms）、繼任者記憶體比 base 多 −0.1／0.0 MiB（門檻 `< base + 16 MiB`）、舊 PID 於回覆後 39.6／25.5 ms 結束（門檻 1 s）、新待命行程補上。替換只依 PrivateUsage 判斷（`should_restart`），與記憶體由誰配置無關，所以 (b) 量的就是產品會走的那段程式。待辦（評估門檻用，不屬本項）：長時間真實負載（例如布林 2000 次、逐次讀記憶體）是否會到 512 MiB。
- [x] **崩潰與強殺韌性驗證**：注入子行程致命退出與無限迴圈任務取消，確認前端精確收到 `KernelCrash` / `JobStopped('cancelled' | 'time')`；強制 `kill -9` / `TerminateProcess` 殺死主宿主行程後，系統中殘留之 `craft-worker.exe` 數量 **嚴格等於 0**。
  — **host 端全部完成；頁面端僅以 fake IPC 驗證**。整合測試（13 項全綠）：(a) `crash_injection_resurrects_the_worker`（`crashProbe` → `KernelCrash`、待命接班、下一呼叫成功）；(b) `job_cancel_lands_while_the_job_is_running_and_the_resident_worker_stays_responsive`（10 秒 `spinProbe` 執行中，常駐 `memoryProbe` < 1 秒、取消後收到 `JobStopped` 且 `code=cancelled`）；(c) `killing_the_host_leaves_no_worker`（helper host 以 `TerminateProcess` 強殺，worker 2 秒內消失）；另有 `worker_cancel_stops_a_spinning_worker_and_replaces_it`。頁面端 `KernelCrash`／`JobStopped` 還原由 `transport.test.ts` 的 fake IPC 覆蓋（真實 WebView2 阻塞，同第 6 項）。
  — **2026-12-23 真實殼層通過**（`scripts/verify-m1-resilience.mjs`，release，3 輪皆過）：`crashProbe` → 頁面收到 `KernelCrash`，下一次呼叫由新行程回答（2.9／3.1／3.1 ms）；計算 job 跑 `spinProbe` 時取消 → 頁面收到 `JobStopped`、`code=cancelled`（取消後 7.4／7.3／6.3 ms），期間常駐 worker 2.7／2.2／2.8 ms 回應，之後無殘留行程；常駐、待命與執行中的 job 共 3 個 `craft-worker.exe` 時以 `TerminateProcess` 強殺殼層 → 8.7／10.2／9.3 ms 內全部結束，殘留 0。**與條文的差異**：條文的 `JobStopped('time')` 是 WASM job 的語意；原生路徑的逾時由頁面計時、丟出 `TimeoutError`（`transport.ts` 的 `within`），不會變成 `JobStopped`；逾時後無殘留行程由 `verify-shared-buffers.mjs` 驗證。
- [x] 既有 `apps/web/test/heap.test.ts`、`tests/phase3/crash-*.test.ts` 全數通過（WASM 路徑：3 + 4 + 6 項）。
- [x] 單元層：`craft-protocol` 11 項、`craft-worker` 5 項、`craft-host` 13 項整合測試通過；桌面 crate `cargo check` 通過；`cargo fmt --check`、`cargo clippy --workspace --all-targets -- -D warnings` 通過；`npm run prepush` 全綠。

#### M1b：M1 收尾債務（阻斷 M2）
> 以下每一項都是 2026-12-20 審查在現有程式碼中**實際找到**的缺口，不是預防性建議。依序完成。
>
> **執行狀態（2026-12-20，依使用者十題裁決全部選 A）**：第 1、2、3、4、5、7、8 項已完成並有測試證據；第 6 項（真實殼層 E2E）受本機 Tauri/tao 事件迴圈啟動掛起阻塞，腳本就緒、數據未取得，改由使用者在其桌面或另一台實機執行（見第 6 項）；第 5 項的 Windows release workflow 依使用者指示暫緩、未執行；第 7 項 `native-ci.yml` 已於 GitHub 實際執行：run `50586653492` 與手動 `run_bench=true` 的 run `50587978221` 之 `windows-format-lint-test`、三平台 `cross-platform-check` 皆 success，`m0-bench` 於手動 run 亦 1 passed（698.80s，debug profile，詳 `DEV_LOG.md`）。

1. ✅ **失效安全（最高優先）**：`EngineTransport` 改為「原生不可用即全程 WASM」——找不到 `craft-worker.exe`、交握失敗、協定版號不符、原生呼叫回 `KernelCrash` 時，退回純 WASM 並保留診斷，桌面版不得因原生側問題而無法開機。同時把 `init`／`setLocale`／`setBlobs`／`addBlob` 改為 §1.2 的雙寫語意（兩個引擎都收到、回傳值以 WASM 為準）。
   — 已實作於 [apps/web/src/worker/transport.ts](../apps/web/src/worker/transport.ts)；原生路由原預設關閉（裁決 Q1），**2026-12-22 起開啟**（使用者裁決，條件是真實殼層 `< 8 ms` 已過；高水位重啟與頁面端崩潰兩項 Go 當時仍未在真實殼層勾選，2026-12-23 已通過）：只在有桌面橋接時生效，瀏覽器版不受影響，原生任何失敗即退回 WASM；`transport.test.ts` 13 項覆蓋雙寫、回傳 WASM 答案、崩潰後停用一次並回報、id 不符視為協定失敗。
2. ✅ **型別還原鐵律**（§1.2 新增小節）全部落地，並以跨語言黃金向量鎖定。
   — [apps/web/src/worker/frame.ts](../apps/web/src/worker/frame.ts) 以 `$map`／`$undefined` 哨兵與數值型別還原；`frame.test.ts` 8 項（含 Rust 撰寫向量逐位元重編碼、值域 `undefined`/`null`/`NaN`/`Infinity`/int vs float、Map 與純物件分離、100k 三角形 6 組 TypedArray 位元一致）；Rust 端 `restore_sentinels` 測試（`frame.rs` 6 項）與 `rpc.rs` 5 項。
3. ✅ **`craft-host` 修正**（§2.3）：job 執行中可取消（job channel 獨立持有，`job_call` 不佔全域鎖；`craft_job_call` 必須轉送請求 blobs，現行直接丟棄）；常駐 worker 崩潰後自動重生；`setBlobs`／`retainParts` 鏡像；記憶體探針隨回應附帶；替換改為回覆後背景執行，並由平時就存在的待命行程接班；新增常駐 worker 取消命令。
   — [native/crates/craft-host/src/supervisor.rs](../native/crates/craft-host/src/supervisor.rs) 重寫；整合測試 13 項全綠（含 job 執行中取消、崩潰復活、session 鏡像跨替換回放、替換預算、進度框、`craft_worker_cancel`）。
4. ✅ **協定補強**：`RpcResponse.id` 與請求 id 在 `transport.ts` 與 `craft.rs` 兩端比對（現行兩端都不比對）；`RpcError` 增加結構化 `code` 與 `params`（`JobStopped` 的 `reason: 'cancelled' | 'time' | 'crashed'` 不得塞在 `message` 裡）；`FLAG_PROGRESS` 的多工規則（同一管道上進度框與最終回應交錯、以 id 對應、經 Tauri Event 轉送）寫成規格並實作；大框（> 1 MiB）寫入 stdin 時必須與讀取平行，避免子行程回寫時的管道死鎖。
   — `RpcError{name,message,code,params}`、`RpcProgress`、`FLAG_PROGRESS` 走 `craft://progress` 事件；`call_streaming` 以獨立寫入執行緒送 stdin；測試：`rpc.rs` 5 項、`progress_frames_arrive_before_the_answer`、`job_call_forwards_blobs_and_progress`、`transport.test.ts` 的 id 不符與結構化錯誤還原。
5. ✅ **桌面接線**：`beforeDevCommand`／`prepare-bundle` 建置 `craft-worker.exe`，連同 `TK*.dll`、`tbb12.dll` 置於 Tauri 執行檔同目錄；NSIS `bundle.resources` 納入；`.github/workflows/windows-release-package.yml` 驗證安裝後 `craft-worker.exe` 存在。現行 release CI 不建置 worker，而 `Supervisor::default_worker_path()` 在找不到檔案時仍回傳路徑而不報錯——若就此合併，安裝後的桌面版會在開機時失敗。
   — 新增 `apps/desktop/scripts/stage-native.mjs`（dev → `target/debug/`；release → `src-tauri/resources/native/`，實測 0.5 MiB worker + 46 個 DLL），`apps/desktop/package.json` 與 `tauri.conf.json` 接線，release workflow 新增安裝後 worker 啟動檢查；`CraftState::init` 找不到 worker 時印出明確診斷。本地 staging 已驗證；`native-ci.yml` 已於 GitHub Actions 實測（run `50586653492`／`50587978221`，見第 7 項）；`windows-release-package.yml` 的新增步驟依使用者 2026-12-20 指示暫緩，尚未執行與驗收。
6. ✅ **真實殼層 E2E 量測（2026-12-22 完成，見 `DEV_LOG.md` 與 [ADR 1000](adr/1000-shared-buffers-page-to-worker.md)）**：以 `npm run verify:ui` 的桌面流程或 Tauri 驅動腳本，在實機 WebView2 量測 100k 三角形 `MeshData`（`echoBlobs`）往返延遲（N ≥ 200，取中位數與 P95），寫入 `DEV_LOG.md`。量不到 `< 8 ms` 時，依數據決定是否需要共用記憶體，而不是預先假設。
   — 腳本已交付：`scripts/measure-desktop-e2e.mjs`（`npm run measure:desktop-e2e`；WebView2 remote debugging + CDP，頁面內以 `frame.ts` 建框呼叫 `craft_invoke`，量 `memoryProbe` 與 4.8 MiB `echoBlobs`，輸出 `out/e2e-desktop.json`）。**阻塞原因**：本機建置的 `desktop.exe`（debug，devUrl 指向 Vite）啟動後在 Tauri/tao 事件迴圈即無初始事件（`app.run()` 後連 `Ready` 都沒有、`setup` 鉤子從未執行、WebView2 無 renderer 行程、CDP 頁面 target 永遠空白）；以不含 M1b 程式碼的最小 Tauri 示範程式重現，故與 M1b 無關。已排除：sandbox 內外、全新 profile、最小環境變數、detached 啟動、遠端偵錯開關。詳見 `DEV_LOG.md`。**執行者**：依使用者 2026-12-20 裁決，由使用者在可啟動桌面殼層的實機執行：`npm run build -w @3db/web` → `node apps/desktop/scripts/stage-native.mjs --dev` → 建置 debug `desktop.exe` → 啟動 Vite dev server（`http://127.0.0.1:5391`）→ `npm run measure:desktop-e2e -- --n 200 --warmup 10`，將中位數與 P95 記入 `DEV_LOG.md`；數據未取得前維持「未驗證」。
7. ✅ **原生測試進 CI**：新增 `.github/workflows/native-ci.yml`（自 M5 提前）。Windows 執行 `cargo fmt --check`、`cargo clippy -D warnings`、`cargo test -p craft-protocol -p craft-host -p craft-worker`；三平台 `cargo check` `craft-protocol` 與 `craft-host`（Win32 呼叫以 `cfg` 抽象化，避免到 M5 才發現無法編譯）。`m0_vertical_bench` 改為需明確開啟（`required-features`），預設 `cargo test --workspace` 不執行 6.5 分鐘基準，改由 Nightly 排程執行。
   — workflow 已寫入（Windows fmt/clippy/test + ubuntu/macos/windows cargo check + 排程／手動 `run_bench` 的 m0-bench）；本地以相同指令驗證全綠。**GitHub Actions 實測**：run `50586653492`（commit `632e088`）`windows-format-lint-test` 1m29s success、三平台 `cross-platform-check` success，`m0-bench` 依事件條件 skipped；run `50587978221`（手動 `run_bench=true`，同 commit）`windows-format-lint-test` 1m51s success、三平台 `cross-platform-check` success、`m0-bench` success（1 passed，測試 698.80s，debug profile；輸出數字見 `DEV_LOG.md`）。
8. ✅ **補齊 M1 Go / No-Go 第 2、3 項**：以真實 B-spline 布林驅動熱替換；常駐 worker 崩潰注入；job 執行中取消；殺死 host 後孤兒為 0。
   — 四項皆已以真實 `craft-worker.exe` 整合測試實測（見上方 Go/No-Go 第 2、3 項標註）。

---

### Milestone 2（M2）：第一批高 ROI 原生化 — `ProbeApi`、`JobApi` 與大型 STEP 組件解析（預估 2～4 週）

**階段目標**（2026-12-21 依裁決 Q11 修訂）：原生化真正自足的 `probeIges`、`readStepAssembly`，以及 `motionSweep` 中最耗時的距離計算；`recognizeFeatures` 移到 M4b 之後。原文的「四大無狀態重運算：`probeIges`、`motionSweep`、`readStepAssembly`、`recognizeFeatures`」保留於此作為修訂前紀錄。

> **裁決（Q11，2026-12-21）**：使用者同意下方三點建議，本節與「具體檔案改動點」「核心工作項目」「Go／No-Go」已依此改寫。
>
> **範圍更正（2026-12-21 第二輪審查）**：四個方法中只有 `probeIges` 與 `readStepAssembly` 真正自足（只需 OCCT 讀檔與修復）。另外兩個在程式碼上依賴 M4 的引擎（§1.2「更正」）：
> - `recognizeFeatures` 反覆呼叫 `regen.rebuild()`，原生化等於提前完成 M4 大半（特徵再生、命名、草圖求解）。**建議：移出 M2，排在 M4b 之後**（與 M4b 決策點一起評估）。
> - `motionSweep` 的幾何部分只用 5 個核心方法，姿態求解是純 TS。**建議拆兩半**：姿態仍由 WASM job worker 的 TS 求解，只把「整批位姿 × 零件對」的外框粗篩與 `distance` 送原生（即 M0 基準 3 已實證的 `sweep_located_distances`）。**前提要先驗證**：`sweepAssemblyMotion` 的姿態序列不依賴逐格碰撞結果（例如碰撞即停止），否則需改為分段批次。此拆法的加速落在真正耗時的距離計算上，且不必在 M2 移植組件求解器。
> - M2 的 Go／No-Go 第 1 項「特徵辨識全套（含 `recognize-approximate` 21 項）雙跑一致」隨 `recognizeFeatures` 移出而改到 M4b 之後；`motionSweep` 改為驗「距離與接觸影格一致」。

#### 具體檔案改動點
- **新增**：
  - `native/crates/craft-engine/src/{io_iges.rs, io_step_asm.rs, motion_distances.rs}`
  - `tests/native-parity/m2-jobs-parity.test.ts`（WASM vs Native 雙引擎黃金對照測試）
  - （移出 M2，依 Q11：`native/vendor/planegcs/`、`craft-gcs-sys`、`craft-sketch` 與 `recognize.rs` 只為 `recognizeFeatures` 而設，改到 M4a／M4b 之後；M2 不需要 PlaneGCS。）
- **修改**：
  - `apps/web/src/worker/transport.ts`：桌面模式下將 `ProbeApi.probeIges`、`KernelApi.readStepAssembly` 與新的原生距離批次方法預設路由至 Native；`JobApi.recognizeFeatures` 維持 WASM。
  - `motionSweep` 的編排：姿態由 TS 求解，距離批次送原生。Web Worker 內拿不到 Tauri 的 IPC 物件，所以「由頁面轉送」或「worker 直連」要在開工時實測決定，並同步修改 `protocol.ts` 的 `MotionSweepRequest` 流程。
  - [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)：新增原生 OCCT `V8_0_1` 動態庫授權聲明與替換指引（`craft_planegcs.dll` 隨 PlaneGCS 移到 M4a 再加）。

#### M2 前置探針與硬性前提（2026-12-20 審查新增）
- **`BinTools` 跨引擎互通探針（開工第 1 天，No-Go 即改道）**：整個 M2 建立在「WASM（emscripten 建置）`BinTools.Write` 的串流能被原生 MSVC 建置的 `BinTools::Read` 讀回、且幾何等價」這個**未驗證假設**上。先以含三角網格、圓角、縫合面與 `seamless` 分割邊的樣本做雙向往返，比對體積、表面積與拓樸計數（≤ `1e-9`）；失敗則改用記憶體 STEP 交接（`STEPControl_Reader::ReadStream`），並同步修訂 M3 的快照格式。**裁決（Q6，2026-12-20）**：若探針失敗，M2 先只做 3 個自足方法（`probeIges`、`readStepAssembly`、`recognizeFeatures`），`motionSweep` 延後至 M4。
  — **實測結果（2026-12-20，通過）**：以原生 `BinTools::Write`／`Read` 記憶體串流（FFI `bintools_write_bytes`／`bintools_read_bytes` 與 `triangulation_counts`）對 6 個樣本做「WASM 寫 → 原生讀、量測、寫 → WASM 讀、量測、寫 → 原生讀」三跳：方塊、圓角圓盤（環面圓角）、B-spline 稜柱、布林融合雙方塊、`seamless` 分割球面與 `seamless` 分割環面。6/6 通過：體積與表面積 4 跳完全一致（最大差 `0`）、質心最大差 `4.72e-18` mm、實體／面／邊／頂點計數完全相同、三跳三角網格數（12／636／58／28／574／3132 三角形，24／427／69／48／324／1700 節點）皆保留（WASM 端於 `Kernel.mesh` 重新網格化前直接以 `BRep_Tool::Triangulation` 計數驗證）；位元組長度 6/6 相同，位元內容 5/6 相同（圓角圓盤由原生寫出時位元序列不同但幾何等價）。空位元組與亂數位元組在原生端皆回傳結構化錯誤，不崩潰。探針耗時 3.45 秒，原生 `bintools_roundtrip` 測試與 `cargo test -p craft-kernel --lib`（4 項）皆通過。Q6 的 STEP 改道**不觸發**，M2 `motionSweep` 維持 `BinTools::Read` 記憶體進件。探針程式碼與原生 FFI 目前為本機未提交變更（見 `handoff.md` §3）。
- **Node → 原生測試驅動**：`tests/native-parity/*.test.ts` 需要從 Vitest 直接驅動 `craft-worker`（stdio + `CraftFrame`），新增 `tests/native-parity/driver.ts`（或 `packages/kernel` 的 `engine: 'native'` 載入路徑）。M4 的「純 Native 下全量測試網 100% 通過」也依賴同一個驅動，不能等到 M5 的 `craft-cli`。**Windows CI 上找不到 `craft-worker.exe` 時 parity 測試必須失敗，不得 `skip`**（`AGENTS.md` §3.3）。
- **錯誤與訊息契約**：原生端回傳穩定的錯誤 `code` 與 `params`，由前端以既有 `@3db/i18n` 渲染文字；不在 Rust 內複製一份訊息字串表（`lint:i18n` 不掃描 Rust，複製等於失去守門）。
- **平行確定性**：`rayon` 只平行化「影格與影格之間」這類尷尬平行的工作。任何輸出會拿來與 WASM 單執行緒基準逐項比對的 OCCT 運算（`BRepExtrema_DistShapeShape` 的解點與面對、`TopExp` 列舉順序），一律關閉 OCCT 內部平行（`SetRunParallel(false)`／`BOPAlgo_Options::SetParallelMode(false)`），或定義唯一的平手裁決規則（例如以面索引字典序取最小）。M0 已開啟全域 `SetParallelMode(true)`，此處需以作用域守衛覆寫。
- **`probeIges < 40 ms` 的量測定義**：以 N ≥ 100 次取中位數與 P95，量「spawn + DLL 映射 + 解析」，並註明防毒軟體首次掃描的影響。M1b 先量出 spawn 成本，再以證據決定此門檻（可在開工前修正目標，不得在失敗後放寬）。**M1b 實測（2026-12-20，release `craft-worker.exe`，`cargo run -p craft-host --example spawn_cost`，N=20）**：spawn + `init` 中位數 **23.49 ms**（P95 25.41 ms、最大 26.92 ms；首次 warm-up 78.18 ms），待命行程 spawn 中位數 24.36 ms，1 MiB `echoBlobs` 管道往返中位數 **1.74 ms**（P95 4.08 ms）。`40 ms` 門檻意味解析預算約 16 ms，仍待 M2 開工以實測確認或依證據修訂。
- **取消語意**：`JobApi` 的 `cancel()` 與逾時必須在 job 執行中可送達（M1b 第 3 項）；頁面收到 `JobStopped`，`reason` 為 `'cancelled' | 'time' | 'crashed'` 三者之一（`apps/web/src/worker/job.ts` 現行定義）。
- **資料通道與 stdout 分離（2026-12-21 第二輪審查；硬性前提，2026-12-22 已完成，見 [ADR 1001](adr/1001-worker-reply-channel.md)）**：見 §2.3「資料通道不得是 stdout」。M2 的四個方法全都會呼叫 OCCT 讀檔器，這一項沒修，第一個帶警告的 IGES 檔就會讓通道失效。
- **不可信檔案的隔離（2026-12-21 第二輪審查；硬性前提）**：WASM 版解析 STEP／IGES／STL／`BinTools` 是在瀏覽器沙盒裡；搬到原生之後，同樣的 OCCT 解析程式碼以使用者完整權限執行。M2 正是第一批「讀外部檔案」的原生方法，OCCT 讀檔器若有記憶體損毀缺陷，影響範圍就從「分頁崩潰」擴大成「可在使用者帳號下執行程式」。要求：(1) 讀檔用的一次性 worker 以受限權限執行（Windows：restricted token 或 AppContainer，至少 Low integrity；Job Object 加記憶體與 CPU 時間上限），讀不到使用者檔案系統，只吃 host 傳進來的位元組；(2) 對 `CraftFrame` 解碼與 `BinTools` 讀取各建一個 fuzz harness（`cargo fuzz`），列入 Nightly；(3) Tauri 自訂命令（`craft_invoke` 等）以 capability 明確列出允許的視窗來源，現行 `tauri.conf.json` 的 `csp: null` 在原生命令開放後要重新評估。降權後的實測開銷（spawn 時間）一併寫入 `DEV_LOG.md`，再決定是否只對讀檔 job 套用。
  - **2026-12-22 部分完成（[ADR 1002](adr/1002-file-job-sandbox-and-fuzz.md)）**：(1) 讀檔的一次性 job（`JobKind::ReadsFiles`）改在無 capability 的 AppContainer 內啟動，巢狀 Job Object 每行程記憶體上限 4 GiB、不設 CPU 上限，以暫停狀態建立後才入 Job；常駐 worker 與 `Compute` job 不變。**更正上方要求**：Low integrity 只擋寫入、仍讀得到使用者檔案，達不到「讀不到使用者檔案系統」，所以採 AppContainer。實測降權每次啟動多約 13～17 ms（中位數 27～32 ms 對 14 ms）。(2) `CraftFrame` 解碼的 cargo-fuzz 目標進每晚 `native-fuzz.yml`（Linux），同一性質也進一般 `cargo test`；**BinTools 不交給 libFuzzer**（OCCT 未插樁，只能抓崩潰，裁決 2026-12-22）；2026-12-23 補上經真正讀檔 job 執行的損壞檔案測試（IGES 與 BinTools，每晚各 2000 個），並讓讀檔方法只在容器內執行；每個讀檔 job 另有專用資料夾、不能啟動其他程式，記憶體超限會回報 `memoryLimit`。(3) Tauri capability／`csp: null` 仍未處理。
  - **2026-12-23 第 (3) 項完成（[ADR 1007](adr/1007-desktop-command-acl-and-csp.md)）**：`build.rs` 以 app manifest 宣告 18 個自訂命令，`capabilities/default.json` 只給 `main` 視窗逐一允許（無 `remote`）；未宣告的命令由 ACL 拒絕。**更正上方前提**：讀 Tauri 2.12.1 原始碼確認，原本沒有 app manifest 時，遠端來源本來就呼叫不到自訂命令，本機內容的任何視窗則全部可呼叫；只有一個視窗，所以清單今天多擋的是零，價值在日後多一個視窗或內嵌網頁時。真正的防線是 CSP：`csp: null` 改為只允許同源、可編譯 WASM（`'wasm-unsafe-eval'`）、不可 `eval`／內嵌腳本，對外只放行 `cdn.jsdelivr.net`（工程圖中文字型，使用者裁決）；`style-src` 不讓 Tauri 補 nonce（否則 `'unsafe-inline'` 失效，React `style` 屬性被擋）。正式模式殼層實測：啟動 0 違規，`eval`、`new Function`、插入的 `<script>`、連到其他主機的 fetch 與圖片都被擋，未宣告命令被 ACL 拒絕。**worker 同日補上政策**（Tauri 只在 HTML 回應加 CSP，改由 `worker_csp.rs` 加在腳本回應）：所有 worker 只能連同源、不能載入外來腳本；`eval` 除了載入 OCCT 的 `kernel`／`job`／`probe` 三個 worker 之外都禁止（OCCT 的 embind 以 `new Function` 產生呼叫函式，實測禁止就無法載入）。守門測試 `tests/phase5/desktop-capability.test.ts`。
  - **待辦「BinTools 隔離」（2026-12-22 登錄，2026-12-23 更正）**：常駐 worker 目前只存放頁面送來的 BinTools 位元組，不解析；第一個會解析它的常駐方法才會帶來風險。做那個方法之前先量「把 BinTools 解碼移進沙箱」對 M1 延遲的影響；在那之前，不得把讀檔 job 的降權寫成「原生解析已隔離」。
  - **對 `probeIges < 40 ms` 的影響**：降權後光啟動就約 27～32 ms，留給解析的大約只剩 10 ms。開工 `probeIges` 時先量，必要時讓讀檔 job 預熱備用行程。**2026-12-23 已預先啟動**：這台電腦的防護軟體使啟動要 109～132 ms；有備用時讀小型 IGES 中位數 9.9～12.0 ms，連續讀檔仍要等啟動。`probeIges` 接線時要在開啟檔案對話框時呼叫 `prepare_file_job`，並決定「冷啟動」門檻怎麼量（見 ADR 1002 第 2 節第 12 點）。**2026-12-23 開工前修訂（使用者同意）**：改為「已有備用 job 時」量測，N ≥ 100；實測中位數 19.0 ms、P95 24.5 ms（[ADR 1003](adr/1003-native-iges-probe-on-trial.md)）。

#### 核心工作項目
1. **`ProbeApi.probeIges`**（2026-12-23 已接線，[ADR 1003](adr/1003-native-iges-probe-on-trial.md)；經檔案讀取而非記憶體串流）：於 Ephemeral `craft-worker` 透過記憶體串流執行 `IGESControl_Reader` + `repairImport`，省去每次載入 43 MB WASM 的啟動延遲，逾時即由 `craft-host` 直接 OS `kill`。
2. ~~**`JobApi.motionSweep` 的距離計算（ADR 0301 原生多核升級；依 Q11 只做幾何那一半）**~~ **2026-12-23 移到 M4**（[ADR 1005](adr/1005-motion-sweep-native-deferred.md)）：前提不成立，每一步的步長、退回與接觸停止都要用上一格的距離，只能每格呼叫一次原生；輕的零件每格一對、WASM 距離 1.9–3.7 ms，與一次 IPC 往返（約 2 ms）相當；重的樣條組件距離佔 99%，但原生重算同一批距離只快 1.58–1.77 倍。M0 基準 3 的 3.9 倍是跨影格多核的吞吐量，逐格掃描用不到。以下為原規劃，保留作紀錄：
   - **開工第一步**：確認 `sweepAssemblyMotion` 的姿態序列不依賴逐格碰撞結果。若依賴（例如碰撞即停止），改成「分段批次：算一段姿態 → 送原生量距離 → 依結果決定是否繼續」，不得因此把組件求解器搬進原生。
   - 原生方法的輸入為「零件形狀（`BinTools`）＋整批位姿＋要比較的零件對」，輸出為每格每對的距離與接觸旗標；組件求解器與 `sweepAssemblyMotion` 留在 TS。
   - 以 `BinTools::Read` 直接從 `MotionPartData.shape` 記憶體區段載入各零件 `TopoDS_Shape`。
   - 嚴格執行 `AGENTS.md` §3.5（2026-12-17）：逐格位姿變換一律使用 `Located(TopLoc_Location)` 共用 `TShape`，以世界包圍盒 AABB 粗篩 + `BRepExtrema_DistShapeShape` 為主路徑，`BRepAlgoAPI_Common` 僅在確有接觸且需計算干涉體積時觸發。
   - 以 `rayon` 平行化影格距離檢測，並透過 Tauri Event 即時回傳 `progress(value)`。
3. **`KernelApi.readStepAssembly`**：原生 64-bit `STEPCAFControl_Reader` 解析大型組件樹、產品名稱（含 Big5 / Windows-1252 非 UTF-8 舊檔相容轉碼）、sRGB 面／本體色彩與非剛體變換攔截。**2026-12-23 已接線**（[ADR 1004](adr/1004-native-step-assembly.md)）：計畫與 WASM 相同；116.5 MB／1951 個零件原生 32.3 s、WASM 39.6 s，WASM 也讀得完，所以 Go／No-Go 第 3 項「> 100 MB」的前提尚未被證明。
4. ~~**`JobApi.recognizeFeatures`**：移植匯入實體特徵辨識與近似重建管線（含 `approximateSplines` 與 `BudgetError` 守門）。~~ **依 Q11 移到 M4b 之後**：它反覆呼叫 `regen.rebuild()`，需要完整特徵再生；與 M4b 決策點一起評估。

#### Go / No-Go 量化驗收指標
- [x] **黃金對照：正常檔 100% 一致，損壞檔另列已知差異（2026-12-27 修訂條文，Q3）**（依 Q11 修訂）：~~現有組件運動研究測試（每格每對的距離與接觸影格一致，最小間隙距離誤差 **≤ `1e-6` mm**）~~（2026-12-23 隨 `motionSweep` 移到 M4，門檻不變，ADR 1005）、IGES 匯入與殘缺檔拒絕測試、STEP 組件匯入測試，在 Native 與 WASM 雙跑對照下 **100% 通過**。特徵辨識全套（含 `recognize-approximate` 21 項）移到 `recognizeFeatures` 原生化時再驗。
  — **2026-12-24 核對：未通過**（以目前原始碼重建 worker 後重跑兩份雙引擎比對）。組件 STEP 22 個情況全部一致（20 個計畫相同、體積與面積差 0，2 個壞檔兩邊都拒絕）。IGES 正常檔全部一致，體積差 0；但 334 個檔中有 10 個損壞檔的判定不同：1 個原生通過而 WASM 拒絕（`broken-047-v-block-brep`），4 個 WASM 通過而原生拒絕，5 個 WASM 無限迴圈而原生拒絕；另有 1 個兩邊都中斷。先前 920 個損壞檔的比對有 4 個原生通過而 WASM 拒絕（ADR 1003）。產品以「重建失敗就撤回」與「原生拒絕改由 WASM 試讀」處理這兩種差異。
  — **2026-12-27 裁決（Q3）改條文**：原裁決「只要這些損壞檔仍然不同，就不算 100% 一致」由本裁決取代。條文改為只要求正常檔一致；上述 10 個損壞檔的兩引擎差異列為已知差異，不計入本項。依修訂條文勾選。
- [x] **啟動與多核加速**：`probeIges` 冷啟動 + 探測延遲由 WASM 版 ~500 ms 降至 **< 40 ms**；~~60 影格含樣條零件之 `motionSweep` 總耗時較 WASM 版縮短 **≥ 4x**。依 Q11 拆分後，總耗時包含 TS 姿態求解與位姿轉送；未達標時先分解各段耗時再討論，不得在失敗後放寬門檻（§3.3）。~~ 2026-12-23 更正：此倍數由 M0 基準 3 的跨影格吞吐量推得，逐格依序的掃描單次距離原生只快約 1.6 倍，照現行算法不成立（ADR 1005 §3.2）；`motionSweep` 移到 M4，M4 的目標已由使用者改為 ≥ 1.5x（2026-12-23，見 M4 工作項 4）。
  — **2026-12-24 補勾**：`probeIges` 在真實殼層（release）100 次中位數 19.0 ms、P95 24.5 ms（ADR 1003 §4，2026-12-23 量測），WASM 為 507 ms。量法是開工前經使用者同意修訂的「已有備用 job、小型檔案」；沒有備用時中位數 126.7 ms，302 面的檔案 324 ms。
- [x] **~~突破 WASM 記憶體上限與~~ 0 殘留**：載入 > 100 MB 大型組件 STEP 無崩潰完成解析；每次 `JobApi` 任務結束（正常完成或中途按取消）後，Ephemeral 子行程退出，常駐宿主與 `KernelWorker` 的 `PrivateUsage` 淨增長 **< 2 MiB**。
  — **2026-12-23 通過**（[ADR 1004](adr/1004-native-step-assembly.md) §3.1，真實桌面版）：116.5 MB／1951 個零件讀完 10 次、中途取消 3 次，無崩潰；常駐 worker −0.04 MiB；殼層第一個 job 之後每次最多 +1.09 MiB、在 7～8 MiB 持平。依使用者裁決，第一個 job 算一次性暖機（兩次執行分別 +1.34、+2.13），之後逐次判。「突破 WASM 記憶體上限」拿掉：這個檔案 WASM 也讀得完（39.6 s），兩邊都只有 4 GiB 上限。

---

### Milestone 3（M3）：原生引擎行程 — 工程圖、DFM 分析與匯出先上線

> **路線（使用者裁決 2026-12-23，[ADR 1006](adr/1006-q12-in-process-ts-engine-probe.md) §8）**：沿用現有 TS 引擎，`kernel.ts` 不改，只把底層 OCCT 換成原生（Node-API 綁定，做法 B），放在可重開的行程。本節 2026-12-24 依此重寫；原本逐方法改寫成 Rust 的內容見 git 歷史。
>
> **因此不再需要**：`BuiltPartSnapshot` 快取同步橋（重建與出圖在同一行程），以及 `hlr.rs`、`section.rs`、`bvh_rays.rs`、`cad_export.rs` 等逐方法的 Rust 實作。
>
> **沿用的裁決（2026-12-23）**：匯出與 `autoDrawing`／`mainViewChoices` 在 M3 開工時裁定留在 WASM，等 M4。新路線下它們不需另外改寫，但上線時間仍照這項裁決放在 M4。
>
> **狀態：暫停（使用者裁決 2026-12-26）**。第 1、2 項已完成，引擎維持預設關閉；尚未完成的項目以繼續走原生為前提，全部暫停。依據是 Windows 桌面版實測仍比 WASM 慢（[ADR 1008](adr/1008-engine-process.md) §22，數字見 M4 開頭）。下方驗收指標都未勾選，門檻未改。

**階段目標**：桌面版有一個跑 TS 引擎加原生 OCCT 的行程，工程圖視圖與 DFM 分析由它回答；任何原生失敗照現有規則退回 WASM。

#### 已量到的事實（ADR 1006 §7～§9）
- **相容**：全套件除依設計不適用的 WASM 堆積（174 項）與 WASM 陷阱（6 項）、3 項純 WASM 也失敗、1 項 `loft` 差異外都通過；另有 4 個檔會讓原生行程崩潰。
- **啟動**：原生 OCCT 91 ms，WASM 854 ms。
- **速度**：單項操作大多快 1.2～1.5 倍。五個視圖分給多個行程，與目前的 WASM 單行程相比快 **1.56～2.25 倍**；其中 WASM 只做分工就有 1.26～1.82 倍。

#### 核心工作項目（依序）
1. **補齊綁定**：
   - ~~比對 `packages/kernel` 原始碼用到的全部 OCCT 成員與綁定清單，補齊並用守門測試鎖住。~~ **完成（2026-12-24）**：補 198 個成員，kernel 新用一個成員而清單沒有就轉紅（ADR 1006 §11）。
   - ~~綁定產生器移出 `scratch/`，納入正式建置與 CI。~~ **完成（2026-12-24）**：`native/binding/`，`npm run native:binding`；CI 建置並檢查它與清單完全一致（ADR 1006 §12）。
2. **引擎行程**（[ADR 1008](adr/1008-engine-process.md)）：
   - ~~在沙箱內跑 Node、TS 引擎與綁定，接上監理器。~~ **完成（2026-12-24）**：沙箱權限沒有放寬，啟動約 0.24 秒；崩潰、取消、強殺與高水位後都會換行程並保留 session。
   - ~~接上 `EngineTransport` 並打包進桌面版。Node 用桌面版已隨附的 `mcp/node.exe`。~~ **完成（2026-12-24，ADR 1008 §7）**：安裝檔多 5 MiB；預設關閉，`CRAFT_ENGINE=1` 才啟用。
   - ~~大型資料先量管道是否夠快，再決定要不要補共用記憶體。~~ **已量（2026-12-24，ADR 1008 §6）**：引擎不補共用記憶體。改由殼層把頁面的共用緩衝區接到管道，並讓「請求小、答案大」的呼叫也走這條路；這不是切換路由的前提。
3. **崩潰與重開**：原生崩潰會結束整個行程，所以 ADR 0242 的「換模組」改為「換行程」。量重開後恢復文件的時間；查清只有原生才崩的 `BRepOffsetAPI_MakeOffset.Perform`；補原生版的崩潰測試。
4. **記憶體**：定義原生的指標（`PrivateUsage`）與高水位條件，對應 174 項 WASM 堆積斷言的用意，不刪那些斷言。
   - ~~WASM 版的布林、複製與移動會留下記憶體。~~ **完成（2026-12-25，ADR 1008 §18）**：根因是刪除前沒有清空，不是 OCCT 內部的洩漏；建螺紋 30 次 +422.7 MiB → +0，答案不變。距離、隱藏線與樣條拔模的成長同日修正（§19）；共同根因是 libcascade 3.0.2 的 `delete()` 大多是空的，2026-12-26 升級到 3.1.0（§20），並補刪我們漏刪的物件（§21）。高水位重啟保留，門檻要重新量。
5. **差異**：查 `loft` 一項，以及 `sds-plus-bit` 的網格數與隱藏線段數。
6. **切換路由**（路由已寫好；**2026-12-24 量過產品路徑，決定維持關閉**：編輯到視圖更新為 0.69x，多數方法較慢，大型組件的記憶體較多，見 ADR 1008 §8。2026-12-26 使用者裁決停止投入）：`drawingViews`、`drawingPreviewMesh`、`drawingFeatures`、`drawingAssemblyEdges`、`drawingElements`、`outlineContours`、`analyzeDraft`、`analyzeUndercut`、`analyzeThickness`、`interference`、`clearance`、`sweep`、`collisions`。
7. **視圖分工**：把獨立的視圖分給多個引擎行程（驗收項需要，2026-12-24 起不再是選做）。行程數與常駐或臨時，依記憶體成本決定。

8. **熱點個別改寫（使用者裁決 2026-12-24；產品接上原生引擎之後才做）**：不整個重寫引擎，只把在產品路徑上量到的熱點，個別改成 Rust 或 C++。
   - 先量測再動手：熱點要有產品路徑的剖析數據，不憑推測挑選。
   - 改寫後的答案要與改寫前的 TS 版對照，並附前後的時間；沒有變快就不換。
   - 候選（尚未量測）：DFM 厚度與倒扣取樣。

工期不估：第 1、2 項已完成，其餘於 2026-12-26 暫停。

#### 待使用者決策
0. ~~**M3 是否繼續（2026-12-24 新增）**~~ **已裁決（2026-12-26）：停在這裡，引擎維持預設關閉。** 以下是當時的資料與選項，留作紀錄：原生的倍數是對 Node 裡的 WASM 量的；對產品實際使用的 WebView2，引擎大多較慢（ADR 1008 §8）。可以縮短最慢的單一視圖（**建議**；已剖析，見 ADR 1008 §10：主因是 B-spline 面的遮蔽計算；切開螺紋面可讓壓床側視圖約快 4 倍，但驗證後不能無條件採用（§12），只切節點多的面則證據不足（§13）；沿螺紋軸向特別慢的原因是邊投影後重合，視線微偏的線正確但速度沒過判準（§14、§15）；改用多邊形法全部通過，**已於 2026-12-25 寫進產品**（§16、§17）：WebView2 上 SDS 鑽頭沿軸向由 14.2 s 降到 0.12 s；答案不變的兩項已於 2026-12-24 寫進產品，見 §11）、只留隱藏線等個別熱點，或停在這裡。「WASM 視圖分工」已在 WebView2 量過（ADR 1008 §9）：編輯到五個視圖平均 1.25～1.30x，未達門檻，且每多一個 worker 至少多 0.3 GB，不建議做。
1. ~~**「多視圖 ≥ 3x」**~~ **已裁決（2026-12-24）**：改驗分工後的倍數，平均 ≥ 1.8x、最低 ≥ 1.4x（見下方驗收指標）。
2. ~~**DFM「≥ 4x」**~~：**2026-12-27 裁決（Q4）取消**。這個倍數假設以 Rust 多執行緒重寫光線分析，新路線不整個重寫，沒有實測支持；M4 已停止，前提不存在。

#### Go / No-Go 量化驗收指標（多視圖一項 2026-12-24 由使用者裁決修改，其餘門檻未改）
- [ ] 現有 `tests/phase5/`（工程圖全套）與 `tests/phase6/`（DFM 分析）於 Native 模式下 **100% 通過**；HLR 投影包圍盒與折線端點誤差 **≤ `1e-5` mm**，DFM 各分類面數 100% 一致、面積誤差 **≤ `1e-4`**。`tests/phase8/` 的匯出隨匯出方法在 M4 驗。
- [ ] **多視圖工程圖**：五個視圖（前／上／右／等角塗彩＋階梯剖面）由多個原生引擎行程分工計算，與 WASM 單行程相比，六個指定零件的加速倍數幾何平均 **≥ 1.8x**，且每個零件 **≥ 1.4x**。
  - 零件：`locating-plate`、`diamond-pin`、`mounting-bracket`、`upper-sheet-metal-enclosure`、`astm-d695-mold`、`sds-plus-bit`。
  - 在桌面版的產品路徑上量，零件傳送與結果回傳計入，行程啟動不計。兩個引擎交替至少三輪，取中位數；機器閒置，先暖機。
  - 同時列出「WASM 也分工」的倍數，不得把分工的加速算成原生的；並記下多開行程增加的記憶體。
  - 分工與不分工的答案，數值差 ≤ `1e-9` mm。
  - ~~原條文：單次 `drawingViews` 批次計算時間較 WASM 版縮短 ≥ 3x。~~ **使用者裁決修改（2026-12-24）**：這是量測之後調低的門檻，不是達標。最慢的單一視圖決定上限，原門檻以換引擎加分工到不了（ADR 1006 §9）。核心層探針實測幾何平均 1.99x、最低 1.56x，還沒計入桌面版的傳輸與沙箱成本，所以本項維持未勾，等產品路徑量測。
- ~~**DFM 分析**：60,000 取樣點之 `analyzeThickness` / `analyzeUndercut` 耗時縮短 **≥ 4x**~~（原與上一項同條，2026-12-24 拆開，門檻未改）。**2026-12-27 裁決（Q4）取消**：這個倍數假設以 Rust 多執行緒重寫光線分析，新路線不重寫，沒有實測支持；M4 已停止，前提不存在。
- [ ] 含重建與傳輸的端到端時間（編輯 → `drawingViews` 更新）不得慢於 WASM。
- [ ] 連續 1,000 次階梯剖面壓力測試：引擎行程自動完成高水位重啟，主控端無錯誤、最終 `PrivateUsage` 維持於單一水位週期內。

---

### Milestone 4（M4）：其餘方法切到原生引擎，成為桌面版預設

> **路線（使用者裁決 2026-12-23，ADR 1006 §8）**：不把 `naming`／`model`／`sketch`／`regen` 改寫成 Rust。本節 2026-12-24 依此重寫。原本 M4a～M4d 的「5.3 萬行移植」不做，「6～10 週」的估計隨之作廢；工期等 M3 第 1、2 項完成後再估。本文件其他章節提到的 M4a～M4d 是舊的子階段名，只當紀錄；M4a 開工一律讀作 M4 開工。
>
> **狀態：停止（使用者裁決 2026-12-26）**。不把 M4 做完，引擎維持預設關閉；以下工作項目只留作紀錄。當時的資料：引擎本身只快 1.2～1.5 倍。已量到的好處主要是啟動（91 對 854 ms）與記憶體（RSS 59 對 311 MiB）。
>
> **決策前的驗證已完成（2026-12-26，Windows，[ADR 1008](adr/1008-engine-process.md) §22）**：「一次讀完」與「換記憶體配置器」都用上後，桌面版「編輯 → 四個視圖」由 0.65x 提高到 0.81x；只由原生引擎重建（M4 做完後的樣子）為 0.83x，都沒有達到判準（≥ 1）。使用者據此裁決停止。

**階段目標**：`KernelApi` 全部 45 個方法由引擎行程回答；桌面版平時不載入 WASM 核心，只在原生失敗時退回。

#### 核心工作項目
1. **重建與零件**：`rebuild`、`buildPart`、`buildMirrorPart`、`flatPattern`、`checkGeometry`、`measure`、`exactMass`、`cavityVolume`、`selectionVolumes`、`cavityGraphics`。命名由同一份 TS 計算，但仍要逐字串比對，因為原生拓樸的列舉順序可能不同。
2. **草圖**：`solveSketch`、`convertReferences`、`sketchSnapItems`、`entranceTarget`。PlaneGCS 先沿用 WASM 版，在引擎行程內執行；量到往返 `< 2 ms` 做不到時才考慮原生化。
3. **匯出與自動出圖**：`exportStep`、`exportIges`、`exportAssemblyStep`、`exportStl`、`exportAssemblyStl`、`exportMesh`、`exportAssemblyMesh`、`autoDrawing`、`mainViewChoices`。封閉環面／球面的切分與面顏色（`AGENTS.md` §4 2026-10-27）由同一份 TS 處理。
4. **組件與運動**：`solveAssembly`、`motionParts`、`motionDriverValue` 與 `JobApi.motionSweep`（[ADR 1005](adr/1005-motion-sweep-native-deferred.md)）。`sweepMotion` 不動，`kernel.distance` 直接呼叫原生，逐格不經 IPC。驗收：每格每對距離與接觸影格與 WASM 一致（≤ `1e-6` mm）；`tests/native-parity/motion-heavy.probe.ts` 的 60 步掃描總耗時縮短 **≥ 1.5x**（使用者裁決 2026-12-23，多輪中位數）。
5. **特徵辨識**：`recognizeFeatures`（依 Q11 排在重建之後），在可取消的 job 行程執行。

#### 規模事實與協定
1. **範圍**：TS 引擎約 5.3 萬行都沿用；要新寫的是綁定（產生器自動產出）、引擎行程與監理。
2. **測試**：633 個測試檔中 313 個直接建立 `Kernel`／`Regenerator`，可直接換後端重跑（Q12 探針已證明）；43 個直接呼叫 `oc.X`，另 65 個只為讀 WASM 堆積。
3. **Web 版定位（裁決 Q8，2026-12-20）**：Web 版**功能凍結，只修 bug**；新功能只進桌面版。Web 版與桌面版共用同一份 TS 引擎，只有 OCCT 不同，所以缺陷不必修兩次。
4. **引擎不必為移植而凍結**：原本「M4a 起凍結 TS 引擎並雙修」是為 Rust 移植而設，前提已不存在。第 5 項中上游的凍結點（自 M4a 開工起）是 Q13 的裁決，**2026-12-27 裁決（Q5）取消**，上游照常開發。
5. **上游同步協定（2026-12-21 第二輪審查；裁決 Q13，2026-12-21）**：
   **規則**：
   - **分工**：3D-Builder 繼續當發行版、照常開發；3D-Craft 每週一次把上游 `origin/main` 的新提交帶進來（以 cherry-pick 或 merge 皆可，但需在 `DEV_LOG.md` 記下帶進的上游範圍 `<舊雜湊>..<新雜湊>`）。帶進後須在 3D-Craft 通過 `npm run prepush` 與 Native CI；衝突與失敗依 `AGENTS.md` §3.6 處理，不得略過。
   - **凍結點**：自 M4a 開工起，上游只收缺陷修正；新功能停止進上游，避免 M4 的移植對象持續變動。凍結的實際日期在 M4a 開工時寫回本節。**2026-12-27 裁決（Q5）取消凍結**：M4 已停止，此限制不再適用，上游照常開發。
   - **Schema 版號一律跟上游**：3D-Craft 不得自行升 Part／Assembly／Drawing Schema；需要新欄位時先在上游升版，再同步進來，確保兩邊讀寫同一份 `.3dbx`／`.3dba`／`.3dbd`。
   - **ADR 編號**：3D-Craft 自己的 ADR 從 `1000` 起（例如 `docs/adr/1000-<主題>.md`），維持四位數格式，讓 `lint:repo` 的撞號檢查與盤點計數照常生效；`0001`～`0999` 保留給上游同步進來的 ADR。
   - **同步後的原生對照檢查（2026-12-21 補；M4a 開工起強制）**：每次同步若動到 `packages/kernel`、`packages/regen` 或 `apps/web/src/worker/protocol.ts`（即幾何語意或 `KernelApi` 介面），合併後、推送前必須跑原生對照測試，並與同步前的結果逐項比對；介面有增減時，同步更新本文件中的 `KernelApi` 方法數（目前 45）。只動 TypeScript 介面層、未觸及上列路徑者，可在 `DEV_LOG.md` 寫明「未觸及 kernel／regen／protocol」後略過。不得以「上游已通過其自己的測試」代替；上游的測試網只驗 WASM 引擎，驗不到原生側。**現況**：`tests/native-parity/` 目前只有 BinTools 互通探針（`bintools-interop.probe.ts`），尚無 `KernelApi` 方法級的原生對照測試；**M4a 開工前須先建成，否則此檢查無從執行**。M4a 之前原生路由預設關閉，此檢查先以紀錄方式執行，不阻擋同步。
   - **第一次同步（2026-12-21 完成）**：分出點經逐檔比對確定為上游 `ea1ec1a7`（3D-Craft 基準與它在 `packages`／`apps/web`／`apps/mcp`／`tests` 只差 3 個檔、共 5 行，全是改名）。帶進 `ea1ec1a7..87e7dfae` 中的 6 個程式提交（`331e7f53`、`85554008`、`04842ad9`、`424ae73b`、`9f5b05b5`、`1f35fa6d`；含 Schema 97 → 98 與 ADR 0304）；略過 5 個發行與上游自身紀錄的提交（版號 `07974d64`、`fd2a7de3`，發行紀錄 `e587ba9c`、`87e7dfae`，上游對 3D-Craft 的交接備忘 `79ddb23f`）。詳見 `DEV_LOG.md` 2026-12-21。
   - **第二次同步（2026-12-26）**：帶進 `87e7dfae..22165670` 的程式、測試與 ADR 0305～0317（Part Schema 98 → 101、Drawing 51 → 53，Assembly 9 不變）；略過版號提升、發行紀錄與驗收清單、發布 GitHub Release 的流程，以及上游自己的 handoff／DEV_LOG。下次同步從 `22165670` 之後開始。詳見 `DEV_LOG.md` 2026-12-26。
   - **原待辦內容（已完成，留作紀錄）**：第一次同步先確定分出點。3D-Craft 的桌面版本仍是 `0.12.0`，與上游 `ea1ec1a7`（F6）相同，但上游 `07974d64` 已升到 `0.13.0`；而 3D-Craft 是「複製必要原始碼」建立的，不是 git 分支，所以分出點不一定落在單一提交上。建議以 `ea1ec1a7` 為暫定基準，逐檔比對確認後，帶進其後的提交（至少包含 12-20～12-21 的 9 個，其中有 Schema 97 → 98 與 ADR 0304）。版本號類提交（`07974d64`、`fd2a7de3`）是否跟進，屬於發行決策，同步時另行確認。
   **原始審查發現**：3D-Builder 在 3D-Craft 分出後仍持續開發：12-20～12-21 已有 9 個提交（`packages`／`apps`／`tests` 共 48 個檔、+1,862 行），包含 Part Schema 由 97 升到 98、新的 ADR 0304（曲面）、MCP 草圖尺寸守門；3D-Builder 本身也寫了一份「3D-Craft 跨機交接與上游同步狀態」備忘。Q8 凍結的是 3D-Craft 的 Web 版，管不到上游。若不定規則：(a) TS 引擎同時在兩個版本庫演進，M4 的移植對象一直在變；(b) Schema 版號與 ADR 編號兩邊各自遞增、互相撞號（3D-Craft 目前停在 Schema 97、ADR 0303）。需裁決：上游是否繼續開發；若繼續，3D-Craft 以什麼頻率、由誰把上游提交帶進來，以及 3D-Craft 自己的 ADR 是否改用獨立編號區段（須先確認 `lint:repo` 是否接受）。

#### Go / No-Go 量化驗收指標
- [ ] **全量測試網 100% 通過**：`tests/phase0`～`tests/phase8`、`tests/golden/`（金樣零件）、`tests/fixtures/old-versions/`、`npm run verify:external-samples` 在純 Native `craft-worker` 下 **100% 通過（0 放寬容差、0 skip）**。
  - **可行性更正（2026-12-21 第二輪審查）**：照原文做不到。633 個測試檔中，313 個直接建立 `Kernel`／`Regenerator`，在 Node 行程內呼叫 TS 引擎；43 個直接呼叫 Embind 類別（`oc.X`）；另有 65 個只透過 `kernel.oc` 讀 WASM 堆積大小。經 `protocol.ts` 的只有 11 個。§4 M2 的 Node → 原生驅動只能驅動 `KernelApi` 這一層，驅動不了這 313 個。M4a 開工前必須：(1) 把測試檔分成「可經 `KernelApi` 表達」「只能在核心層表達」「WASM 專屬（`oc.X`、堆積量測）」三類，數字寫回本節；(2) 原生驗收集合 = 第一類改寫成 parity 測試，加上 `tests/golden/` 金樣經 `KernelApi` 對照；(3) 第二、三類留作 WASM 基準，明確列出，不得計為「原生通過」。~~若 Q12 選擇同行程 TS 引擎，第一、二類可直接換後端重跑，本項隨之改寫。~~ **2026-12-24 更新**：已選同行程 TS 引擎，第一、二類直接換後端重跑（全套件已跑過一次，ADR 1006 §7.3），不必另寫 parity 驅動；WASM 專屬的測試留作 WASM 基準，原生另立對應的記憶體與崩潰測試（M3 第 3、4 項）。
- [ ] **拓樸命名 100% 字串級吻合**：金樣零件與既有特徵測試產出之 `faceNames`、`edgeNames`、`vertexNames` 與 WASM 基準 **陣列長度及每個字串元素完全相等**，且嚴格滿足 `names.edges.length === topology.edges.length` 與 `names.vertices.length === topology.vertices.length`。
- [ ] **紅隊邊界與強制 Fuzzing 壓力測試（`AGENTS.md` §2.1 & §3.4）**：
  - 輸入破壞（NaN、負數、`1.5` 線螺牙／非整數齒數、自相交節距）100% 顯式拋出對應錯誤訊息，無任何靜默 `round` / `abs`。
  - 每個核心參數化特徵通過 **≥ 200 組隨機參數 Fuzzing**（含每個合法模式變體至少成功並通過體積檢查一次之反向突變驗證），**0 次崩潰、執行完畢後 `kernel.liveShapes` 回到基準**。
- [ ] **草圖互動即時性**：一般草圖（≤ 100 圖元）拖曳預覽 `solveSketch` 端到端往返延遲 **< 2 ms**（維持 > 60 FPS 流暢拖曳）。

---

### Milestone 5（M5）：桌面版可安裝、可使用、可發佈

> **狀態：已開工（使用者裁決 2026-12-27，Q1）**。M4 停止後，本節於 2026-12-26 改寫成不依賴原生引擎；原條文見 git 歷史。開工先做工作項 1「安裝檔與發佈流程」，同時解除 2026-12-20 的安裝檔暫緩。

**階段目標**：在一台沒裝過開發工具的 Windows 電腦上，能安裝 3D-Craft、建模、出圖，也能讓 AI 經 MCP 操作它。速度不是本階段的目標。

#### 使用者裁決（2026-12-26）
- **與 3D-Builder 並存**：3D-Craft 是獨立的程式，有自己的安裝資料夾；安裝、升級、解除安裝都不得更動已安裝的 3D-Builder。

#### 已查到的事實（2026-12-26，只讀設定與紀錄，沒有執行）
- `windows-release-package.yml` 在本版本庫沒有執行過，GitHub 上也沒有任何發行版與標籤。
- 它的升級測試要從本版本庫下載 `3D-Builder_0.12.0` 安裝檔，這個檔案不存在。
- 它到 `%LOCALAPPDATA%\3D-Builder` 找程式；新安裝檔的產品名稱是 `3D-Craft`，識別碼是 `app.3dcraft.desktop`。
- 目前版本是 0.12.0，本機已有 `v0.13.0`、`v0.13.1` 標籤，依[版本規則](versioning.md)升次版號會被拒絕。
- 安裝檔沒有設定數位簽章。

#### 工作項目（依序）
1. **安裝檔與發佈流程**（2026-12-27 裁決 Q1：M5 起手；同日已改寫工作流程，尚未觸發）：
   - ~~安裝資料夾統一為 `3D-Craft`，流程中的 `3D-Builder` 路徑一併改掉。~~ 已完成（只留並存檢查所需的 3D-Builder 下載）。
   - ~~**待使用者決定**：決定 3D-Craft 自己的版本號起點。~~ 2026-12-27 裁決（D1）：另起 `v0.1.0`；2026-12-29 已改四處版本欄，標籤等發行時才建立。GitHub 上沒有任何標籤；本機的舊標籤來自 3D-Builder，其中沒有 `v0.1.0`。
   - ~~第一版沒有前一版可升級，升級測試改成 3D-Craft 對 3D-Craft；在有前一版之前，明列為未驗證。~~ 已完成：升級輸入改選填，無前一版時明列升級未驗證。
   - ~~新增並存檢查：先裝 3D-Builder，再安裝與解除安裝 3D-Craft，確認前者的檔案與登錄項目不變。~~ 已寫入工作流程（3D-Builder v0.19.0 的檔案 SHA-256 與解除安裝登錄快照比對）；2026-12-29 首次實跑通過（run 52508214042：3D-Builder 的 1993 個檔案與 1 筆登錄不變）。靜態查清：兩者安裝資料夾、Tauri 識別碼與 MCP 通訊皆不共用；dev server 5391 只供開發，不進安裝檔。
   - **2026-12-29 補上「真的打開桌面程式」**：首跑全過，但流程只讀 `desktop.exe` 的檔案版本，沒有打開它。新增 `scripts/verify-installed-desktop.mjs`；含這一步與 0.1.0 的流程已完整通過（run 52514386466）。
2. **MCP 安裝驗收**：以安裝後的程式跑 [mcp-clean-acceptance.md](mcp-clean-acceptance.md)。2026-12-29 已通過，並加入中文路徑；由真實 AI 客戶端操作仍未驗。
3. **正式版桌面實際操作**：從介面建模、工程圖中文字、匯入 STEP、選用楷體並匯出 PDF。**2026-12-29：自動操作已通過，系統視窗待人工確認**。`scripts/verify-desktop-operations.mjs` 以真實的滑鼠與鍵盤，在 GitHub 安裝後的程式做完六步：草圖加伸長、存零件、工程圖中文註記、楷體 PDF、存工程圖、STEP 匯出再開啟（run 52521638517，體積前後都是 65253.145）。它使用存在程式內的專案，所以沒有經過系統的開檔與存檔視窗；這要由人操作一次，做完才勾選下面的指標。
4. ~~**長時間使用的記憶體**：升級 libcascade 後，重新量多久會到 512 MiB 的自動重啟門檻，再決定門檻要不要改。~~ **2026-12-27 裁決（Q2）已量**：螺牙布林 2000 次、逐次讀 `wasmMemory.buffer.byteLength`，128.0 MiB 起點、每 200 次皆 +0.0 MiB，未觸發 512 MiB 重啟；門檻暫維持（2000 次內看不到成長，不是零洩漏的證明）。
5. **發行前總檢查**。

#### Go / No-Go 驗收指標
- [x] **發佈流程**：`windows-release-package.yml` 在 GitHub 完整通過一次，含安裝、啟動、解除安裝與並存檢查。（2026-12-29，run 52514386466；原地升級要等有前一版才能驗）
- [x] **MCP 乾淨安裝**：五步全過；安裝後的檔案與打包內容逐檔一致。（2026-12-29，run 52518108471：預設路徑與中文加空格的路徑各一次）
- [ ] **桌面實際操作**：第 3 項的每個操作都在安裝後的正式版完成，並留下紀錄。（自動部分 2026-12-29 通過；系統的開檔與存檔視窗待人工確認）
- [ ] **記憶體**：有長時間實測數據，讀 `wasmMemory`，起始值大於 0。
- [ ] **總檢查**：`npm run prepush`、完整 `npm test`、完整 `npm run verify:ui`、`cargo test` 與 `cargo clippy -- -D warnings` 全部 0 失敗；跳過的項目逐項列出，不算通過。

#### 不做的項目
- 桌面版 0 WASM、冷啟動 < 50 ms、記憶體減少 > 150 MiB，以及 MCP 引擎時間 ≥ 1.8x：都以原生引擎為前提。這是範圍取消，不是達標。
- 原生命令列工具 `craft-cli`：沿用現有的 `packages/cli`。
- 數位簽章：先不做，說明中要寫明 Windows 可能顯示不明發行者的警告。

已在使用的原生讀檔（`probeIges`、`readStepAssembly`）保留；預設關閉的引擎（約 5 MiB）先留在安裝檔內。

---

## 5. 風險矩陣與具體緩解對策

| 風險類別 | 具體失效情境與根因 | 嚴重度 | 工程級緩解對策（可驗證、寫入守門） |
|---|---|---|---|
| **1. FFI / IPC 邊界膨脹**<br>*(Chatty FFI & JSON Bloat)* | 移植特徵或自動出圖時，開發者將細粒度幾何查詢（如逐點求曲線參數、逐面查法向）暴露於 FFI/IPC 並在迴圈內呼叫；或將大型 TypedArray / `Map` 誤走 JSON 造成序列化卡頓與 `{}` 退化。 | **高** | 1. **靜態依賴守門**：擴充 `lint:deps`，強制前端僅能透過 `EngineTransport` 呼叫 `protocol.ts` 粗粒度方法；`craft-occt-sys` 之 `#[cxx::bridge]` 僅允許完整操作或批次拓樸／網格萃取，禁止單點查詢跨界。<br>2. **`CraftFrame` 二進位強制分流**：所有 `MeshData`、`BinTools` bytes、CAD 檔案位元組一律走 8-byte 對齊二進位區段，IPC 延遲以 `< 8 ms` 基準測試鎖死。 |
| **2. 三平台工具鏈與 MSVC ABI 陷阱**<br>*(CRT Mismatch & DLL Hell)* | Windows 下預編譯 OCCT（`/MD`）與 Rust debug build 觸發的 CMake `Debug`（`/MDd`）混連導致跨邊界解構崩潰；或使用者電腦全域 `PATH` 存在舊版 FreeCAD/OCCT DLL 造成符號劫持；或從源碼編譯 OCCT 拖垮 CI。 | **高** | 1. **強制 `/MD` + 編譯期 `#error` 守門**：`build.rs` 固定 CMake `RelWithDebInfo` / `Release`，C++ 內嵌 `#ifdef _DEBUG` 靜態拒絕編譯。<br>2. **釘選 `V8_0_1` 預編譯 SDK + 同目錄動態部署**：`deps-lock.json` SHA-256 鎖定預編譯包 + CI Cache（0 秒編譯）；Windows 將 DLL 置於執行檔同目錄、Linux 設 `$ORIGIN`、macOS 設 `@executable_path/../Frameworks`，徹底隔絕外部 `PATH` 干擾並滿足 LGPL 動態可替換條款。 |
| **3. 雙邊幾何浮點誤差與跨核分歧**<br>*(WASM 32-bit vs Native 64-bit FMA)* | 原生 x86_64/ARM64 編譯器預設收縮 FMA 指令或開啟 fast-math，或 OCCT/PlaneGCS 版本不一致，導致 B-spline 求交、橢圓草圖收斂或樣條質量積分（ADR 0241）與 WASM 基準偏離。 | **中～高** | 1. **同源版本釘選**：OCCT 釘選與 `libcascade@3.0.2` 完全相同的 `V8_0_1`（`b8f597c67781`），PlaneGCS 釘選 `@salusoft89/planegcs@1.2.0` 同源程式碼。<br>2. **IEEE-754 嚴格旗標**：強制 MSVC `/fp:precise`、Clang/GCC `-fno-fast-math -ffp-contract=off`。<br>3. **分層真值與 `shadowVerify` 陰影對照**：開發期支援同一請求同時送往 WASM 與 Native 自動比對體積、質心、慣量與拓樸數；區分求根誤差（`1e-12`）與 B-spline 表示誤差（`1e-7`），嚴禁私自放寬既有斷言門檻。 |
| **4. 拓樸持久命名穩定性回歸**<br>*(Persistent Naming Drift)* | 開啟 TBB 多執行緒運算或 C++ 容器雜湊順序差異，改變 `TopExp::MapShapes` 或 `BRepTools_History::Generated/Modified` 的回傳順序，導致 `#k` 消歧後綴漂移，下游圓角、草圖投影與工程圖尺寸全面斷鏈。 | **極高** | 1. **零順序依賴命名演算法**：`craft-naming` 嚴格對齊 [packages/naming/src/names.ts](../packages/naming/src/names.ts)——多來源 `Origin` 必先依 `PRIORITY` 與最小輸入 `index` 排序；同名元素 `#k` 必依幾何中心 `(x, y, z)` 在 `EPS = 1e-6` 下字典序消歧，絕不依賴 OCCT 列舉順序。<br>2. **長度 1:1 強制斷言**：核心每次回傳前強制檢查 `names.{faces,edges,vertices}.len() == topology.{faces,edges,vertices}.len()`。<br>3. **金樣逐字串鎖定**：M4 驗收強制要求 `tests/golden/` 全部元素名稱陣列與基準逐字完全相等，`resolveRef` 100% 走 `via: 'name'` 精確命中。 |
| **5. OCCT 記憶體滯留、死迴圈與孤兒行程**<br>*(B-Spline Leak & Uninterruptible Hang)* | B-spline 布林累積數 GiB 原生堆積；損壞 IGES 或極端退化圓角讓 OCCT 陷入不可中斷死迴圈；主視窗異常關閉後背景殘留 `craft-worker.exe` 吃滿 CPU/RAM。 | **高** | 1. **真實 OS `PrivateUsage` 監控 + 預熱雙緩衝熱替換**：超過閾值時先回覆、再由平時就存在的待命行程接班並終止舊行程，歸還 OS 記憶體頁（原寫「< 20 ms」為未實測估計；M1b 實測 spawn + `init` 中位數 23.49 ms，替換本身不在請求路徑上）。<br>2. **Ephemeral 子行程硬殺**：`JobApi` / `ProbeApi` 跑在一次性子行程，取消或逾時直接呼叫 OS `kill()` 瞬間終止。<br>3. **OS 核心級生命週期綁定**：Windows 強制綁定 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object（Linux `PR_SET_PDEATHSIG`），保證主行程消失時子行程 0 殘留。 |
| **6. 原生路徑只在單元層驗證、從未在真實殼層執行**<br>*(Untested-in-Situ)* | M1 以純編解碼耗時代替全鏈路 `< 8 ms`、以假橋接代替真實 Tauri IPC、以 `cargo check` 代替桌面實機啟動；`shadowVerify` 是選填鉤子，`store.ts` 從未啟用。原生側一旦失效，桌面版直接無法開機。 | **極高** | 1. **失效安全**：原生不可用即退回 WASM（M1b 第 1 項），列為 `transport.test.ts` 的必要案例。<br>2. **每里程碑的桌面 E2E 門檻**：實機量測數據寫入 `DEV_LOG.md` 才算 Go（§4 鐵律 4）。<br>3. **release CI 驗證**：安裝後的套件必須含 `craft-worker.exe` 與 DLL，並實際啟動。 |
| **7. 宿主鎖、取消與崩潰復活**<br>*(Host Lock & Liveness)* | `job_call` 持 supervisor 全域鎖直到 job 結束：取消送不進去、常駐 worker 的呼叫全部卡住；常駐 worker 崩潰後已死 channel 留在 `active`，之後每次呼叫都失敗直到重開程式。 | **高** | job channel 以 `Arc<Mutex<..>>` 獨立持有；取消命令不取全域鎖；崩潰即丟棄並重生；M1 Go/No-Go 第 3 項以「job 執行中取消」與「常駐 worker 崩潰注入」實測。 |
| **8. 協定型別值域**<br>*(Type-Domain Loss)* | `undefined` 編成保留型別 Ext、純物件與 `Map` 往返後不可區分、`3.0` 成為整數使 `as_f64()` 回 `None`；M2 起的複雜 payload 一上線即全面失效，而 golden vectors 完全測不到。 | **高** | §1.2「型別還原鐵律」四條 + 值域黃金向量（M1b 第 2 項）。 |
| **9. 熱替換與常駐狀態衝突**<br>*(Swap vs. State)* | 替換在回覆前同步執行（最多 500 ms 阻塞）；`setBlobs` 與 `retainParts` 未鏡像，回放集合只增不減；基準未在回放後重設，大型組件會迴圈替換；blob 在四處各存一份。 | **高** | §2.3 修訂：先回覆後替換、回放後重設基準、替換預算、host 持有 content-addressed 快取。 |
| **10. `BinTools` 跨引擎互通**<br>*(Unverified Interop)* | M2 的 `motionSweep` 與 M3 的 `BuiltPartSnapshot` 都假設 WASM 寫出的 B-Rep 串流可被原生讀回；版本旗標、三角網格選項或平台差異都可能讓假設失效。 | **中～高** | M2 開工第 1 天的互通探針；備援為記憶體 STEP 交接。 |
| **11. M4 規模與追趕移動目標**<br>*(Port Scope & Drift)* | 5.3 萬行 TS 核心、302 份 ADR，在 6～10 週內以逐字串等價移植，且 TS 引擎持續演進，Rust 端永遠在追趕。 | **極高** | M2 後以實測速度重估；M4a 起功能凍結與雙修規則；M4b 後的範圍決策點。 |
| **12. 永久雙引擎維護**<br>*(Permanent Dual Engine)* | Web 版留在 WASM、桌面版走原生，M4d 之後每個幾何缺陷都要修兩次，且兩邊行為可能悄悄分歧。 | **高** | M4a 前決定 Web 版定位（凍結功能或雙重維護）；`web-legacy` 建置納入 CI parity 守門。 |
| **13. 原生程式碼沒有 CI 守門**<br>*(Ungated Native Code)* | `npm run prepush` 只跑 typecheck 與 lint；三個 workflow 都不執行 `cargo`。Rust 端的 `clippy`、`fmt`、`cfg` 平台問題與回歸要等到 M5 才會被發現。 | **中** | `native-ci.yml` 自 M1b 起上線；Win32 呼叫以 `cfg` 抽象化並三平台 `cargo check`。 |
| **14. 資料通道被 OCCT 訊息污染**<br>*(stdout Channel Corruption)* | worker 以 stdout 傳資料框，而 OCCT 預設訊息輸出器寫 `std::cout`；M2 讀檔器一出警告，資料流即失效，表現為誤報崩潰或卡住。M1 測試不呼叫讀檔器，所以看不到。 | **已解除（2026-12-22，ADR 1001）** | §2.3「資料通道不得是 stdout」：專用管道 + 載入 OCCT 前把 stdout 導向 `NUL` + 換掉預設 printer；以會出警告的 IGES 樣本經真實 worker 連讀 100 次驗收。 |
| **15. 原生解析不可信檔案**<br>*(Native Parser Attack Surface)* | STEP／IGES／STL／`BinTools` 從瀏覽器沙盒搬到以使用者完整權限執行的原生行程；讀檔器的記憶體損毀缺陷影響範圍從「分頁崩潰」擴大為「帳號下任意執行」。 | **高** | M2 前提「不可信檔案的隔離」：讀檔 worker 降權（restricted token／AppContainer）、Job Object 資源上限、`CraftFrame` 與 `BinTools` fuzz 進 Nightly、Tauri 命令 capability 收斂。 |
| **16. 里程碑相依倒置**<br>*(Hidden Engine Dependency)* | M2 的 `recognizeFeatures` 需要完整特徵再生；`motionSweep` 整包搬需要組件求解器；M3 的匯出自己做 `rebuild`、`autoDrawing` 需要約 1.6 萬行出圖程式碼。照原文排，M2／M3 會在不知不覺中提前做掉 M4，時程與 Go／No-Go 失真。 | **高** | M2「範圍更正」（Q11）；§1.2 M3 補充的二擇一；M3 時程計入 `autodraw`／`drawing` 移植量。 |
| **17. 驗收對象不可執行**<br>*(Unrunnable Acceptance)* | M4 要求 phase0～8 全部在純原生下通過，但 313 個測試檔直接在 Node 內建立 TS 引擎、43 個直接呼叫 Embind 類別，經 `protocol.ts` 的只有 11 個。 | **高** | M4 Go／No-Go「可行性更正」：M4a 前三類分類、原生驗收集合明列、WASM 專屬測試不計入。 |
| **18. 上游分歧**<br>*(Upstream Drift)* | 3D-Builder 分出後兩天內已有 9 個提交、Schema 升到 98、新增 ADR 0304；3D-Craft 停在 97／0303。兩邊各自遞增會撞號，M4 的移植對象持續移動。 | **中～高** | M4 規模節第 5 項「上游同步協定」（Q13 已裁決：每週同步、M4a 起上游只收修正、Schema 跟上游、自有 ADR 從 1000 起）。 |
| **19. 主力開發機無法啟動桌面殼**<br>*(Shell Won't Start Locally)* | 本機 `desktop.exe` 卡在 Tauri/tao 事件迴圈（最小 Tauri 示範程式也重現）。M1 之後每個里程碑的 Go 都要求「真實殼層數據」（§4 鐵律 4），根因不明就等於每次驗收都依賴另一台機器。 | **中～高** | 先做一個低成本判別：已安裝的 3D-Builder 桌面版（同為 Tauri v2 + WebView2）在本機能否啟動。能 → 問題在開發建置或環境變數；不能 → 機器層級的 WebView2／系統問題。依結果決定修本機或固定一台驗收機，寫進 handoff。 |
| **20. 封裝驗證延後到最後**<br>*(Late Packaging Integration)* | 依使用者 12-20 裁決，Windows 安裝包暫緩到專案完成。原生化後安裝包多出未簽章的 `craft-worker.exe` 與 46 個 DLL，防毒或 SmartScreen 攔截子行程、DLL 缺漏等問題會集中在最後才暴露；`tauri.conf.json` 仍是 `3d-builder-mcp`。 | **中** | 不改變裁決，只在每個里程碑結束時手動觸發一次現有 release workflow 的「安裝後 worker 啟動檢查」步驟，只看能否啟動、不做完整發行驗收。 |

---

## 6. 審查修訂紀錄（2026-12-20）

本節記錄一次針對本計畫的漏洞與風險審查。每一項都先在現有程式碼或線上位元組上**實際驗證**，再寫回對應章節；沒有驗證到的部分如實標示。

| # | 發現 | 驗證方式 | 修訂位置 |
|---|---|---|---|
| 1 | 桌面模式下 `init`／`setLocale`／`setBlobs`／`addBlob` 只送原生，WASM worker 永遠沒有 `init()`，其餘方法在未初始化的 worker 上失敗；`init()` 原生回 `true`，與頁面使用的 `{occtMs, gcsMs}` 不符 | 讀 `transport.ts` 的 `call()`、`kernel.worker.ts` 的 `init()`、`store.ts` 的 `boot()` | §1.2 雙寫語意、M1b 第 1 項、風險 6 |
| 2 | release CI 與 `beforeDevCommand` 都不建置或隨附 `craft-worker.exe`；`default_worker_path()` 找不到檔案仍回傳路徑 | 讀 `windows-release-package.yml`、`tauri.conf.json`、`supervisor.rs` | M1b 第 5 項 |
| 3 | job 執行期間 `cancel_job` 拿不到 supervisor 鎖；`craft_job_call` 丟棄請求 blobs | 讀 `supervisor.rs` 的 `job_call`／`cancel_job`、`craft.rs` | §2.3、M1b 第 3 項、風險 7 |
| 4 | 常駐 worker 崩潰後，已死 channel 被放回 `active`，之後每次呼叫都失敗 | 讀 `invoke_with_blobs` 的錯誤路徑；`WorkerChannel` 無重生邏輯 | §2.3、M1b 第 3 項 |
| 5 | 熱替換在回覆前同步執行；待命行程平時不存在；每次呼叫額外一趟 `memoryProbe`；`setBlobs`／`retainParts` 未鏡像 | 讀 `invoke_with_blobs`、`hot_swap`、`replay_session` | §2.3、風險 9 |
| 6 | `undefined` → `d4 00 00`；純物件解碼成 `Map`；`3.0` → 整數；`-0` 遺失 | 以 `msgpackr@1.12.1` 實際編碼並檢視線上位元組（Rust 端解碼**未能完成實測**，探針讀檔失敗後已清除，列為 M1b 第 2 項必測） | §1.2 型別還原鐵律、風險 8 |
| 7 | `RpcError{name,message}` 無法表達 `JobStopped` 的 `reason`；回應 id 兩端都不比對；`FLAG_PROGRESS` 無多工規格 | 讀 `rpc.rs`、`job.ts`、`transport.ts`、`craft.rs` | M1b 第 4 項 |
| 8 | M1 Go/No-Go 四項中，全鏈路 `< 8 ms` 與崩潰韌性未實測；熱替換非以真實 B-spline 驅動；無孤兒行程測試 | 讀 `frame.test.ts`、`supervisor_integration.rs`（3 項測試） | M1 驗收狀態、M1b 第 6、8 項 |
| 9 | M2 依賴 `BinTools` WASM → 原生互通的未驗證假設；parity 測試缺 Node → 原生驅動；原生錯誤訊息會與 `@3db/i18n` 重複 | 讀 `protocol.ts` 的 `JobApi`、`job.ts`；`lint:i18n` 不掃 Rust | M2 前置探針、風險 10 |
| 10 | M3 的 `BuiltPartSnapshot` 存在 worker 記憶體中，與熱替換衝突；驗收只量本體不量同步成本 | 對照 §2.3 與原 §1.2 文字 | §1.2、M3 決策點 |
| 11 | M4「6～10 週」對應約 5.3 萬行逐字串等價移植；TS 引擎持續演進；Web 版永久留在 WASM | 以腳本統計 `packages/*/src` 行數、`docs/adr` 份數 | M4 規模事實、風險 11、12 |
| 12 | 原生程式碼無 CI；`cargo test --workspace` 會連同 6.5 分鐘基準一起跑 | `grep` 三個 workflow 皆無 `cargo`；實務上工作區測試曾超過 7 分鐘未結束 | M1b 第 7 項、風險 13 |

**未能驗證、保留為待測的事項（2026-12-20 審查當時）**：原生端對 `d4 00 00` 與 timestamp Ext 的實際解碼行為；真實 WebView2 往返延遲；行程 spawn 與 DLL 映射的實際耗時；Job Object 在 host 被外力殺死時的實際清理結果。這些都是 M1b 的必測項，在量到之前不得當成已知。

#### M1b 執行結果與裁決紀錄（2026-12-20）

**使用者裁決（十題全選 A／建議）**：Q1 原生路由預設關閉、桌面回歸 100% WASM，M1b 後再開；Q2 八項全做；Q3 原生任何失敗即退回 WASM、只提示一次、本次執行不再重試原生；Q4 `init`/`setLocale`/`setBlobs`/`addBlob` 雙寫、以 WASM 答案為準；Q5 `RpcError` 加結構化 `code` 與 `params`；Q6 `BinTools` 探針失敗則先做 3 個自足 M2 方法、`motionSweep` 延後至 M4；Q7 M2/M3 依計畫、M4 時程待實測重估並於 M4b 結束決策；Q8 Web 版功能凍結只修 bug；Q9 M1 先以「M1 實作、未驗收」提交，M1b 修正另開 commit；Q10 原生 CI 先行（Windows `cargo test`、三平台 `cargo check`）。

**審查時「未能驗證」項目的更新狀態**：

| 當時未驗證項 | 現在狀態 | 證據 |
|---|---|---|
| `undefined` 以 `d4 00 00` 上線、純物件變 `Map`、`3.0` 變整數 | **已以設計消除並鎖定**：TS `prepare`／Rust `restore_sentinels` 以 `$map`／`$undefined` 哨兵與數值型別還原，`undefined` 不再走保留 Ext | `frame.test.ts` 8 項（含 VECTOR3 值域黃金向量逐位元重編碼）、`frame.rs` 6 項 |
| timestamp Ext 的 Rust 解碼 | **仍未以跨語言向量鎖定**（`Date` 仍交給 msgpackr timestamp Ext；M2 前補一組向量） | `frame.ts` 註解與現有測試 |
| 真實 WebView2 往返延遲 | **仍阻塞**：本機 `desktop.exe` 卡在 Tauri/tao 事件迴圈啟動（`app.run()` 後沒有任何 `RunEvent`、`setup` 從未執行、無 renderer）；以最小 Tauri 示範程式重現，與 M1b 程式碼無關；腳本 `scripts/measure-desktop-e2e.mjs` 就緒 | 見 M1b 第 6 項與 `DEV_LOG.md` |
| 行程 spawn 與 DLL 映射耗時 | **已實測**（release worker，N=20）：spawn+init 中位數 23.49 ms、P95 25.41 ms；待命 24.36 ms；1 MiB `echoBlobs` 1.74 ms | `native/crates/craft-host/examples/spawn_cost.rs`、`DEV_LOG.md` |
| Job Object 在 host 被殺死時的清理 | **已實測**：`killing_the_host_leaves_no_worker` 強殺 helper host，worker 2 秒內消失 | `supervisor_integration.rs`（13 項全綠） |
| GitHub Actions（`native-ci.yml`） | **已實測綠燈**：run `50586653492` 與手動 `run_bench=true` 的 run `50587978221` 之 `windows-format-lint-test`（format、clippy、worker build、三個 crate 測試）及三平台 `cross-platform-check` 皆 success | GitHub Actions run 頁面、`DEV_LOG.md` 2026-12-20 |
| GitHub Actions（`windows-release-package.yml`、`m0-bench`） | release workflow 依使用者 2026-12-20 指示**暫緩未執行**；`m0-bench` 於 run `50587978221` 手動觸發 **success**（1 passed，測試 698.80s，debug profile） | GitHub Actions run `50587978221`、`DEV_LOG.md` |

---

## 7. 第二輪審查修訂紀錄（2026-12-21）

以 GitHub `origin/main` `9275740`（與本機相同；最新 Native CI 與 Repository integrity 皆 success）為基準，只記錄第一輪（§6）**未涵蓋**的發現。每一項都在程式碼、OCCT 原始碼或測試清單上實際查證；本輪**未修改任何程式碼**，也未動工作樹中他人未提交的變更。

| # | 發現 | 驗證方式 | 修訂位置 |
|---|---|---|---|
| 1 | worker 以 stdout 傳資料框；OCCT 預設訊息輸出器寫 `std::cout`，IGES／XSControl 讀檔器會送訊息 → M2 第一個帶警告的檔案就會破壞資料流 | 讀 `craft-worker/src/main.rs`、`craft-host/src/pipe_shm.rs`；讀 OCCT `b8f597c67781` 的 `Message_Messenger.cxx`（建構子 `AddPrinter(new Message_PrinterOStream)`）、`Message_PrinterOStream.cxx`（預設 `&std::cout`）；統計讀檔器的送訊息呼叫（`IGESControl_Reader.cxx` 22 處） | §2.3、M2 前提、風險 14 |
| 2 | host 設 `recycled` 但沒有任何一層讀它；M3 起原生持有重建結果時，替換後狀態會在頁面不知情下消失 | `grep recycled`：只出現在 `supervisor.rs`；對照 `store.recycleIfHeapHigh` 的 `restartWorker()` + `run()` | §2.3 |
| 3 | M2 的 `recognizeFeatures` 需要完整特徵再生；`motionSweep` 整包搬需要組件求解器，但其幾何部分只用 5 個核心方法、姿態求解是純 TS | 讀 `job.worker.ts`、`reconstruct.ts` 第 665～776 行、`motionClearance.ts`、`assembly.ts`（`sweepAssemblyMotion` 不含 `kernel`）、`packages/assembly` 不匯入 `@3db/kernel` | §1.2 更正、M2 範圍更正（Q11）、風險 16 |
| 4 | M3 的匯出方法自己執行 `regen.rebuild(doc)`，不讀快照；`autoDrawing` 需要約 1.6 萬行出圖程式碼 | 讀 `kernel.worker.ts` 的 `exportStep`／`exportIges`／`exportStl`／`exportMesh`／`autoDrawing` | §1.2 M3 補充、風險 16 |
| 5 | M4「phase0～8 全部在純原生下通過」不可執行：313 個測試檔直接建立 TS 引擎、43 個呼叫 Embind 類別、只有 11 個經 `protocol.ts` | `git ls-files` 列出 633 個測試檔後 `grep` 分類 | M4 Go／No-Go 可行性更正、風險 17 |
| 6 | 未評估「TS 引擎與原生 OCCT 同在 worker 行程內」的替代方案；移植範圍可從約 5.3 萬行降到 `packages/kernel` 加 PlaneGCS 綁定 | §1.1 只比較兩種切法；`Kernel` 公開方法 107 個；桌面版已隨附 `mcp/node.exe` | M4 規模節第 6 項（Q12） |
| 7 | 原生解析不可信檔案失去瀏覽器沙盒；計畫沒有降權、fuzz 或命令來源限制 | 全文搜尋計畫無相關條目；`tauri.conf.json` `csp: null` | M2 前提、風險 15 |
| 8 | 上游 3D-Builder 分出後仍在開發（9 個提交、Schema 98、ADR 0304），計畫沒有同步規則 | `git -C ../3D-Builder log --since=2026-12-19`；比對兩邊 `SCHEMA_VERSION` 與 `docs/adr` | M4 規模節第 5 項（Q13）、風險 18 |
| 9 | `KernelApi` 實為 45 個方法，計畫寫 37 | 數 `protocol.ts` 的 `KernelApi` 介面 | §1.1、M4 階段目標 |
| 10 | 主力開發機無法啟動桌面殼，之後每個里程碑的 Go 都依賴另一台機器；封裝延後使安裝問題集中在最後 | 讀 handoff 與 M1b 第 6 項；`tauri.conf.json` 仍為 `3d-builder-mcp` | 風險 19、20 |

**使用者裁決（2026-12-21）**：
- **Q11（M2 範圍）— 已裁決，照建議**：M2 只原生化 `probeIges`、`readStepAssembly`，以及 `motionSweep` 的距離計算那一半；`recognizeFeatures` 移到 M4b 之後；PlaneGCS／`craft-sketch` 移到 M4a。M2 各小節已依此改寫。
- **Q12（M4 架構）— 已裁決，照建議**：M4a 開工前做以 1 週為上限的「同行程 TS 引擎 + N-API 核心」探針，與 M2 實測的 Rust 移植速度比較後，由使用者決定 M4 路線。在探針結果出來前，M4 仍以原文（全量 Rust）為暫定路線。 **2026-12-23 結案：探針完成，使用者裁決沿用 TS 引擎、只換底層（ADR 1006 §8）。**
- **Q13（上游同步）— 已裁決**：3D-Builder 照常開發，3D-Craft 每週同步；M4a 起上游只收缺陷修正；Schema 版號跟上游；3D-Craft 自有 ADR 從 `1000` 起。細則見 M4 規模節第 5 項。（第一輪建議只列出待決事項、沒有具體方案，因此本項是以具體選項另行詢問使用者後決定。）

**本輪未能驗證**：stdout 污染是依原始碼推論，尚未以真實 IGES 樣本經 `craft-worker.exe` 實際重現（2026-12-22 已重現並修正，見 ADR 1001）；`sweepAssemblyMotion` 的姿態序列是否依賴逐格碰撞結果尚未確認；同行程 TS 引擎方案的啟動成本與 Embind 型別滲漏程度未量。
