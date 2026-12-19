# 3D-Craft 系統演進與開發計畫（方案二：Rust + 原生 64-bit C++ 漸進式後端）

> **專案定位**：自 `3D-Builder` 獨立演進之原生桌面與高速無頭（CLI / MCP）參數式 CAD 系統（位於 `D:\Self-developed_Apps\3D-Craft`）。
> **核心路線（方案二）**：完整保留現有成熟的 **React 19 + Three.js** 前端 UI、狀態互動與黃金測試驗證網；在 [apps/web/src/worker/protocol.ts](../apps/web/src/worker/protocol.ts) 的**粗粒度 RPC 邊界**之後，利用既有 Tauri v2 桌面宿主（[apps/desktop/src-tauri](../apps/desktop/src-tauri/Cargo.toml)），以 **Rust + 原生 64-bit C++（OCCT `V8_0_1` + PlaneGCS）** 透過**絞殺者模式（Strangler Fig）**分階段接管後端幾何運算，並以獨立子行程 `craft-worker` 根治 OCCT B-spline 記憶體滯留與不可中斷死迴圈問題。

---

## 1. 架構總覽與粗粒度 RPC 邊界設計

### 1.1 核心架構決策：為何切在 `protocol.ts` 而非 `@3db/kernel`

現有系統的分層由 [scripts/check-deps.mjs](../scripts/check-deps.mjs) 嚴格守門：主執行緒 UI 保持 **0 WASM**，所有幾何核心（`@3db/kernel`）、草圖求解（`@3db/sketch`）、特徵再生（`@3db/regen`）、檔案交換（`@3db/io`）與自動出圖（`@3db/autodraw`）皆運行於 Web Worker 後端，透過 [apps/web/src/worker/protocol.ts](../apps/web/src/worker/protocol.ts) 暴露三大粗粒度介面：
- **`KernelApi`（37 個方法）**：負責常駐開啟文件的特徵再生（`rebuild`）、草圖即時求解（`solveSketch`）、組件零件建構與拘束求解（`buildPart`、`solveAssembly`）、工程圖視圖投影（`drawingViews`、`autoDrawing`）、干涉／間隙／拔模／底切／厚度分析與 STEP/IGES/STL/OBJ/GLB 匯出。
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
    Sup <-->|"Named Pipe + Shared Memory (>1 MiB)"| Persistent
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

前端收到 `ArrayBuffer` 後，直接透過 `new Float32Array(buffer, byteOffset, elemCount)` 建立**零拷貝視圖（Zero-Copy TypedArray View）**直入 Three.js `BufferAttribute`，並將 MessagePack Map 解碼還原為原生 JS `Map`，對 `AppStore` 與所有 React 元件保持 **100% 介面透明**。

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
- **M2 零耦合**：`ProbeApi`、`JobApi` 與 `readStepAssembly` 均為**自包含輸入（Stateless RPC）**。特別是 `JobApi.motionSweep` 已在 ADR 0301 §3.7 設計為接收 `KernelApi.motionParts(keys)` 產出的 `BinTools` 二進位 B-Rep（`Uint8Array`），故 M2 無需同步任何內部 Worker 狀態即可直接切至原生 `craft-worker`。
- **M3 快取同步橋（`BuiltPartSnapshot`）**：在 M3（工程圖與組件干涉／匯出原生化）期間，若 `buildPart` 與 `rebuild` 仍由 WASM Worker 執行，`EngineTransport` 會在 WASM Worker 完成 `buildPart(key)` 或 `rebuild()` 後，按需提取一次 `BinTools` B-Rep 位元組流連同輕量元資料（`Topology`、`ElementNames`、`faceColors`、`HoleFeatures`、`SheetState`）寫入原生 `craft-worker` 的 Content-Addressed 快取（以 SHA-256 `key` 索引，並隨 `retainParts` 同步釋放）。至 **M4d** `rebuild` 與 `buildPart` 原生化完成後，即移除此過渡橋接。

---

## 2. Rust + C++ Workspace 與 Crate 依賴拓樸

### 2.1 目錄與 Crate 職責劃分（單向依賴鐵律）

於專案根目錄新增 `native/` Cargo Workspace，與既有 `apps/`、`packages/`、`tests/` 並存。各 Crate 嚴格遵守由下而上的單向無環依賴（以 `cargo-deny` 與 Workspace lint 守門）：

```text
3D-Craft/
├─ apps/
│  ├─ desktop/src-tauri/       # Tauri v2 桌面宿主（依賴 craft-host 與 craft-protocol）
│  ├─ web/                     # React 19 + Three.js 前端（新增 worker/frame.ts 與 worker/transport.ts）
│  └─ mcp/                     # MCP Server（M5 對接原生 craft-host）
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
      └─ craft-cli/            # [Layer 5] 原生高速無頭 CLI / 批次驗證入口（M5）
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
   - `craft-worker` 完成 OCCT 與 PlaneGCS 初始化後立即記錄 `base_private_bytes`（強制斷言 `> 0`），每次 `rebuild` 回傳真實 `heapBytes = current_private_bytes` 與 `heapBase = base_private_bytes`，無縫銜接既有 [apps/web/src/worker/heap.ts](../apps/web/src/worker/heap.ts) 的 `shouldRestartHeap(current, base, limit)` 決策模型。
2. **雙緩衝熱替換流程（延遲 < 20 ms，消除 WASM 43 MB 重載卡頓）**：
   - 當 `current_private_bytes - base_private_bytes > limit`（產品預設 `512 MiB`～`1024 MiB`，測試可注入任意小閾值實質觸發）：
     1. **先交付當次結果**：當次 `RebuildPayload` 照常送達前端渲染，且保留 `store.ts` `recycledFor === this.history.doc` 單次保護（避免單一巨型壓花預覽無限循環重啟，對齊 ADR 0271）。
     2. **背景預熱接班**：`craft-host` 啟動新子行程 `craft-worker #N+1`（因 OS 已將 OCCT DLL 快取於系統記憶體頁，原生行程啟動 + DLL 映射僅需 **10～20 ms**），自動同步當前 `locale`、`blobs` 與磁碟／共享快取中的組件零件 `BinTools` 索引。
     3. **原子切換與回收**：`craft-host` 將後續請求路由切向 `#N+1`，向 `#N` 發送 `Shutdown` 指令（500 ms 未退出則強制 `kill()`），作業系統瞬間回收數百 MiB 滯留記憶體，UI 完全不閃爍。
3. **孤兒行程零殘留防禦**：
   - Windows 上 `craft-host` 建立具 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` 旗標的 **Win32 Job Object**，所有產生的常駐與一次性 `craft-worker.exe` 一律納入該 Job Object；即使 Tauri 主程式遭遇斷電或強制結束，Windows 核心保證自動清理全部子行程。Linux 對應設定 `prctl(PR_SET_PDEATHSIG, SIGKILL)`。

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
- [ ] **二進位傳輸效能**：100,000 三角形之 `MeshData`（6 組 TypedArray，共約 4.8 MiB）跨 `WebView2 ↔ Tauri ↔ craft-worker` 單趟往返總延遲 **< 8 ms**，前端還原之 `Float32Array` / `Uint32Array` / `Int32Array` 與 `Map` 內容逐位元一致。
- [ ] **真實高水位重啟驗證（非 Mock）**：在整合測試中將 `heap_growth_limit` 設為 `64 MiB`，驅動 `craft-worker` 連續執行真實 B-spline 布林直至 `PrivateUsage - base > 64 MiB`，驗證：
  1. 當次結果完整回傳；
  2. 新接班子行程 `PrivateUsage` 降至啟動基準（`< base + 16 MiB`）；
  3. 舊子行程 PID 在 1 秒內完全終止並向 OS 歸還記憶體。
- [ ] **崩潰與強殺韌性驗證**：注入子行程致命退出與無限迴圈任務取消，確認前端精確收到 `KernelCrash` / `JobStopped('cancelled' | 'time')`；強制 `kill -9` / `TerminateProcess` 殺死主宿主行程後，系統中殘留之 `craft-worker.exe` 數量 **嚴格等於 0**。
- [ ] 既有 `apps/web/test/heap.test.ts`、`tests/phase3/crash-*.test.ts` 全數通過。

---

### Milestone 2（M2）：第一批高 ROI 原生化 — `ProbeApi`、`JobApi` 與大型 STEP 組件解析（預估 2～4 週）

**階段目標**：優先接管 `protocol.ts` 中最耗時、最易觸發 WASM OOM 或死迴圈、且與常駐編輯狀態完全解耦的四大無狀態重運算：`probeIges`、`motionSweep`、`readStepAssembly`、`recognizeFeatures`。

#### 具體檔案改動點
- **新增**：
  - `native/vendor/planegcs/` 與 `native/crates/craft-gcs-sys/{Cargo.toml, build.rs, CMakeLists.txt, src/gcs_facade.cpp, src/lib.rs}`
  - `native/crates/craft-sketch/`（先行完成核心求解映射供 `recognizeFeatures` 使用）
  - `native/crates/craft-engine/src/{io_iges.rs, io_step_asm.rs, motion_sweep.rs, recognize.rs}`
  - `tests/native-parity/m2-jobs-parity.test.ts`（WASM vs Native 雙引擎黃金對照測試）
- **修改**：
  - `apps/web/src/worker/transport.ts`：桌面模式下將 `ProbeApi.probeIges`、`JobApi.motionSweep`、`JobApi.recognizeFeatures`、`KernelApi.readStepAssembly` 預設路由至 Native。
  - [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)：新增原生 OCCT `V8_0_1` 與 `craft_planegcs.dll` 動態庫授權聲明與替換指引。

#### 核心工作項目
1. **`ProbeApi.probeIges`**：於 Ephemeral `craft-worker` 透過記憶體串流執行 `IGESControl_Reader` + `repairImport`，省去每次載入 43 MB WASM 的啟動延遲，逾時即由 `craft-host` 直接 OS `kill`。
2. **`JobApi.motionSweep`（ADR 0301 原生多核升級）**：
   - 以 `BinTools::Read` 直接從 `MotionPartData.shape` 記憶體區段載入各零件 `TopoDS_Shape`。
   - 嚴格執行 `AGENTS.md` §3.5（2026-12-17）：逐格位姿變換一律使用 `Located(TopLoc_Location)` 共用 `TShape`，以世界包圍盒 AABB 粗篩 + `BRepExtrema_DistShapeShape` 為主路徑，`BRepAlgoAPI_Common` 僅在確有接觸且需計算干涉體積時觸發。
   - 以 `rayon` 平行化影格距離檢測，並透過 Tauri Event 即時回傳 `progress(value)`。
3. **`KernelApi.readStepAssembly`**：原生 64-bit `STEPCAFControl_Reader` 解析大型組件樹、產品名稱（含 Big5 / Windows-1252 非 UTF-8 舊檔相容轉碼）、sRGB 面／本體色彩與非剛體變換攔截。
4. **`JobApi.recognizeFeatures`**：移植匯入實體特徵辨識與近似重建管線（含 `approximateSplines` 與 `BudgetError` 守門）。

#### Go / No-Go 量化驗收指標
- [ ] **黃金對照 100% 一致**：現有組件運動研究測試、IGES 匯入與殘缺檔拒絕測試、STEP 組件匯入測試、以及特徵辨識全套測試（含 `recognize-approximate` 全部 21 項案例）在 Native 與 WASM 雙跑對照下 **100% 通過**（接觸影格、最小間隙距離誤差 **≤ `1e-6` mm**）。
- [ ] **啟動與多核加速**：`probeIges` 冷啟動 + 探測延遲由 WASM 版 ~500 ms 降至 **< 40 ms**；60 影格含樣條零件之 `motionSweep` 總耗時較 WASM 版縮短 **≥ 4x**。
- [ ] **突破 WASM 記憶體上限與 0 殘留**：載入 > 100 MB 大型組件 STEP 無崩潰完成解析；每次 `JobApi` 任務結束（正常完成或中途按取消）後，Ephemeral 子行程退出，常駐宿主與 `KernelWorker` 的 `PrivateUsage` 淨增長 **< 2 MiB**。

---

### Milestone 3（M3）：第二批原生化 — 工程圖投影／剖面、DFM 光線分析與批次匯出（預估 3～5 週）

**階段目標**：將工程圖多視圖 HLR 隱藏線投影、直線／階梯／對正剖面、模具拔模／底切／壁厚光線投射分析、組件干涉檢查與 STEP/IGES/STL/OBJ/GLB 匯出全面轉為原生多核執行。

#### 具體檔案改動點
- **新增**：
  - `native/crates/craft-kernel/src/{hlr.rs, section.rs, mesh_export.rs, bvh_rays.rs, cad_export.rs}`
  - `native/crates/craft-engine/src/{drawing_views.rs, autodraw.rs, interference.rs}`
  - `tests/native-parity/m3-drawing-export-parity.test.ts`
- **修改**：
  - `apps/web/src/worker/transport.ts`：實作過渡期 `BuiltPartSnapshot` 快取同步橋，並將 `drawingViews`、`drawingPreviewMesh`、`drawingFeatures`、`drawingAssemblyEdges`、`drawingElements`、`outlineContours`、`mainViewChoices`、`autoDrawing`、`analyzeDraft`、`analyzeUndercut`、`analyzeThickness`、`interference`、`clearance`、`sweep`、`collisions`、`exportStep`、`exportIges`、`exportAssemblyStep`、`exportStl`、`exportAssemblyStl`、`exportMesh`、`exportAssemblyMesh` 切向 Native。

#### 核心工作項目
1. **平行 HLR 與剖面引擎**：原生 `HLRBRep_Algo`（可見線、隱藏線、相切邊 `tangent` / `tangentHidden`、外輪廓 `outline`）搭配 `rayon` 多視圖平行計算；實作直線、階梯與對正剖面（`sectionViewPath`）及塗彩視圖光柵化（`ShadeImage`）。
2. **SAH BVH 多核光線分析**：以 Rust `rayon` 平行化 60,000 取樣點之拔模角（`analyzeDraft`）、雙向可見度底切（`analyzeUndercut`）與面積加權中位數壁厚（`analyzeThickness`，含 60° 對向面過濾，對齊 ADR 0074 / 0077）。
3. **工業相容匯出**：原生 `STEPCAFControl_Writer` / `IGESCAFControl_Writer` 完整保留 `seamless` 雙向封閉環面／球面分割邏輯（確保 SolidWorks / eDrawings 2026 圓角顯示正確，對齊 `AGENTS.md` §4 2026-10-27）與 sRGB 面色彩映射；原生高速產生 Binary/ASCII STL、OBJ+MTL 與 GLB。

#### Go / No-Go 量化驗收指標
- [ ] 現有 `tests/phase5/`（工程圖全套）、`tests/phase6/`（DFM 分析）與 `tests/phase8/`（STEP/IGES/STL/OBJ/GLB 匯出）於 Native 模式下 **100% 通過**；HLR 投影包圍盒與折線端點誤差 **≤ `1e-5` mm**，DFM 各分類面數 100% 一致、面積誤差 **≤ `1e-4`**。
- [ ] 多視圖工程圖（前／上／右／等角塗彩 + 階梯剖面）單次 `drawingViews` 批次計算時間較 WASM 版縮短 **≥ 3x**；60,000 取樣點之 `analyzeThickness` / `analyzeUndercut` 耗時縮短 **≥ 4x**。
- [ ] 連續 1,000 次階梯剖面壓力測試：`craft-worker` 自動完成高水位無痛重啟，主控端無錯誤、最終 `PrivateUsage` 維持於單一水位週期內。

---

### Milestone 4（M4）：核心參數化建模引擎全量下沉 — `naming`、`model`、`sketch`、`regen`（預估 6～10 週）

**階段目標**：按耦合度由低至高分四個子階段（M4a～M4d）將整個參數化建模核心移入 Rust，讓 `KernelApi` 全部 37 個方法在原生端獨立閉環執行，移除 M3 過渡橋接。

#### 子階段拆解與檔案改動點
1. **M4a — 拓樸持久命名、嚴格 Schema 模型與草圖即時求解（第 1～2 週）**：
   - 新增：`native/crates/craft-naming/{src/names.rs, src/resolve.rs}`、`native/crates/craft-model/`（支援 Part Schema v97、Assembly v9、Drawing v51 與歷史版本升級）、補齊 `native/crates/craft-sketch/` 全量約束（連動陣列 `patternPoint` 半角旋轉與弧規則精簡 ADR 0191、橢圓長軸種子播種 ADR 0195、插值／Bézier／NURBS 曲線端點 G1 導數、退化零長線段攔截 ADR 0211）。
   - 路由切換：`solveSketch`。
2. **M4b — 基準幾何與基礎實體特徵（第 3～5 週）**：
   - 新增：`native/crates/craft-engine/src/features/{datum.rs, extrude.rs, revolve.rs, sweep.rs, loft.rs, hole.rs, fillet.rs, chamfer.rs, shell.rs, draft.rs, pattern.rs, mirror.rs, combine.rs}`。
   - 嚴格實作：除料預設朝材料內、「保留輪廓內」有界範圍交集（ADR 0232）、面圓角／完整圓角與多本體布林管理。
3. **M4c — 機械標準件、曲面、塑膠與鈑金特徵（第 6～8 週）**：
   - 新增：`native/crates/craft-engine/src/features/{thread.rs, knurl.rs, gear_rack.rs, cosmetic_thread.rs, helix.rs, projected_curve.rs, split_line.rs, surface.rs, lip_groove.rs, rib.rs, section_clearance.rs, sheet_metal.rs, derived_body.rs}`。
   - 嚴格實作：螺牙／齒輪前置自相交與整數邊界攔截（`AGENTS.md` §2.1）、線本體 `curve: true` 隔離（ADR 0168）、樣條面自適應高精度質量積分（體積 + 質心 + 慣量三量獨立驗證，ADR 0241）、鈑金展開與製造性檢查（`flatPattern`）。
4. **M4d — 組件拘束求解與互動查詢全面收斂（第 9～10 週）**：
   - 新增：`native/crates/craft-engine/src/{assembly_solver.rs, snap_convert.rs, measure.rs, cavity.rs}`。
   - 路由切換：`rebuild`、`buildPart`、`buildMirrorPart`、`solveAssembly`、`motionParts`、`motionDriverValue`、`convertReferences`、`sketchSnapItems`、`entranceTarget`、`measure`、`exactMass`、`cavityVolume`、`selectionVolumes`、`cavityGraphics`、`flatPattern`、`checkGeometry`；移除 M3 過渡期 `BuiltPartSnapshot` 橋接碼。

#### Go / No-Go 量化驗收指標
- [ ] **全量測試網 100% 通過**：`tests/phase0`～`tests/phase8`、`tests/golden/`（金樣零件）、`tests/fixtures/old-versions/`、`npm run verify:external-samples` 在純 Native `craft-worker` 下 **100% 通過（0 放寬容差、0 skip）**。
- [ ] **拓樸命名 100% 字串級吻合**：金樣零件與既有特徵測試產出之 `faceNames`、`edgeNames`、`vertexNames` 與 WASM 基準 **陣列長度及每個字串元素完全相等**，且嚴格滿足 `names.edges.length === topology.edges.length` 與 `names.vertices.length === topology.vertices.length`。
- [ ] **紅隊邊界與強制 Fuzzing 壓力測試（`AGENTS.md` §2.1 & §3.4）**：
  - 輸入破壞（NaN、負數、`1.5` 線螺牙／非整數齒數、自相交節距）100% 顯式拋出對應錯誤訊息，無任何靜默 `round` / `abs`。
  - 每個核心參數化特徵通過 **≥ 200 組隨機參數 Fuzzing**（含每個合法模式變體至少成功並通過體積檢查一次之反向突變驗證），**0 次崩潰、執行完畢後 `ShapeRegistry::live_count() == 0`**。
- [ ] **草圖互動即時性**：一般草圖（≤ 100 圖元）拖曳預覽 `solveSketch` 端到端往返延遲 **< 2 ms**（維持 > 60 FPS 流暢拖曳）。

---

### Milestone 5（M5）：純原生桌面收尾、無頭 CLI / MCP 統一與跨平台 CI 發佈（預估 3～4 週）

**階段目標**：完成 `3D-Craft` 純原生桌面端打包瘦身，將 MCP Server 與 CLI 全面接上原生 `craft-host`，並建立自動化跨平台建置與發佈管線。

#### 具體檔案改動點
- **新增**：
  - `native/crates/craft-cli/`（原生高速無頭 CAD CLI）
  - `.github/workflows/native-ci.yml`（Windows 主力阻斷門檻 + Linux / macOS 原生建置與快取矩陣）
- **修改**：
  - [apps/mcp/package.json](../apps/mcp/package.json) 與 `packages/cli`：改為直接驅動原生 `craft-host` / `craft-worker`（或提供純 Rust `3d-craft-mcp.exe` 執行檔），卸除無頭模式下載入 43 MB `libcascade` WASM 的啟動瓶頸。
  - [apps/desktop/src-tauri/tauri.conf.json](../apps/desktop/src-tauri/tauri.conf.json) 與 [apps/desktop/src-tauri/src/main.rs](../apps/desktop/src-tauri/src/main.rs)：桌面版建置預設排除前端 `.wasm` 資產（Web Worker 保留於獨立 `web-legacy` build target 作為永久交叉驗證 Oracle），收斂工作區與啟動器命名至 `3D-Craft`（向下相容讀取既有 `.3dbx` / `.3dba` / `.3dbd` / `.3dbp` 副檔名與舊資料夾）。
  - [docs/project-state.md](../docs/project-state.md)、[THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md)、[docs/repository-inventory.md](../docs/repository-inventory.md)（`npm run docs:sync`）。

#### Go / No-Go 量化驗收指標
- [ ] **桌面端 0 WASM 與極速冷啟動**：Tauri 桌面版前端 Bundle 不含 `.wasm`，幾何引擎冷啟動 `init()`（`occtMs + gcsMs`）**< 50 ms**，WebView2 渲染行程常駐記憶體較 WASM 版降低 **> 150 MiB**。
- [ ] **無頭 AI Agent / MCP 加速**：`npm run bench:agent` 端到端建模基準總耗時縮短 **≥ 3x**，並通過 [docs/mcp-clean-acceptance.md](../docs/mcp-clean-acceptance.md) 乾淨安裝驗收。
- [ ] **全量 E2E UI 驗收**：執行完整 `npm run verify:ui`（全部可執行瀏覽器／桌面互動腳本，執行期間嚴禁改碼），**100% 通過**。
- [ ] **發佈前全綠門檻**：`npm run prepush`、`cargo test --manifest-path native/Cargo.toml --workspace`、`cargo clippy --manifest-path native/Cargo.toml --workspace -- -D warnings` 與 NSIS 安裝包乾淨環境實機啟動驗證全數通過。

---

## 5. 風險矩陣與具體緩解對策

| 風險類別 | 具體失效情境與根因 | 嚴重度 | 工程級緩解對策（可驗證、寫入守門） |
|---|---|---|---|
| **1. FFI / IPC 邊界膨脹**<br>*(Chatty FFI & JSON Bloat)* | 移植特徵或自動出圖時，開發者將細粒度幾何查詢（如逐點求曲線參數、逐面查法向）暴露於 FFI/IPC 並在迴圈內呼叫；或將大型 TypedArray / `Map` 誤走 JSON 造成序列化卡頓與 `{}` 退化。 | **高** | 1. **靜態依賴守門**：擴充 `lint:deps`，強制前端僅能透過 `EngineTransport` 呼叫 `protocol.ts` 粗粒度方法；`craft-occt-sys` 之 `#[cxx::bridge]` 僅允許完整操作或批次拓樸／網格萃取，禁止單點查詢跨界。<br>2. **`CraftFrame` 二進位強制分流**：所有 `MeshData`、`BinTools` bytes、CAD 檔案位元組一律走 8-byte 對齊二進位區段，IPC 延遲以 `< 8 ms` 基準測試鎖死。 |
| **2. 三平台工具鏈與 MSVC ABI 陷阱**<br>*(CRT Mismatch & DLL Hell)* | Windows 下預編譯 OCCT（`/MD`）與 Rust debug build 觸發的 CMake `Debug`（`/MDd`）混連導致跨邊界解構崩潰；或使用者電腦全域 `PATH` 存在舊版 FreeCAD/OCCT DLL 造成符號劫持；或從源碼編譯 OCCT 拖垮 CI。 | **高** | 1. **強制 `/MD` + 編譯期 `#error` 守門**：`build.rs` 固定 CMake `RelWithDebInfo` / `Release`，C++ 內嵌 `#ifdef _DEBUG` 靜態拒絕編譯。<br>2. **釘選 `V8_0_1` 預編譯 SDK + 同目錄動態部署**：`deps-lock.json` SHA-256 鎖定預編譯包 + CI Cache（0 秒編譯）；Windows 將 DLL 置於執行檔同目錄、Linux 設 `$ORIGIN`、macOS 設 `@executable_path/../Frameworks`，徹底隔絕外部 `PATH` 干擾並滿足 LGPL 動態可替換條款。 |
| **3. 雙邊幾何浮點誤差與跨核分歧**<br>*(WASM 32-bit vs Native 64-bit FMA)* | 原生 x86_64/ARM64 編譯器預設收縮 FMA 指令或開啟 fast-math，或 OCCT/PlaneGCS 版本不一致，導致 B-spline 求交、橢圓草圖收斂或樣條質量積分（ADR 0241）與 WASM 基準偏離。 | **中～高** | 1. **同源版本釘選**：OCCT 釘選與 `libcascade@3.0.2` 完全相同的 `V8_0_1`（`b8f597c67781`），PlaneGCS 釘選 `@salusoft89/planegcs@1.2.0` 同源程式碼。<br>2. **IEEE-754 嚴格旗標**：強制 MSVC `/fp:precise`、Clang/GCC `-fno-fast-math -ffp-contract=off`。<br>3. **分層真值與 `shadowVerify` 陰影對照**：開發期支援同一請求同時送往 WASM 與 Native 自動比對體積、質心、慣量與拓樸數；區分求根誤差（`1e-12`）與 B-spline 表示誤差（`1e-7`），嚴禁私自放寬既有斷言門檻。 |
| **4. 拓樸持久命名穩定性回歸**<br>*(Persistent Naming Drift)* | 開啟 TBB 多執行緒運算或 C++ 容器雜湊順序差異，改變 `TopExp::MapShapes` 或 `BRepTools_History::Generated/Modified` 的回傳順序，導致 `#k` 消歧後綴漂移，下游圓角、草圖投影與工程圖尺寸全面斷鏈。 | **極高** | 1. **零順序依賴命名演算法**：`craft-naming` 嚴格對齊 [packages/naming/src/names.ts](../packages/naming/src/names.ts)——多來源 `Origin` 必先依 `PRIORITY` 與最小輸入 `index` 排序；同名元素 `#k` 必依幾何中心 `(x, y, z)` 在 `EPS = 1e-6` 下字典序消歧，絕不依賴 OCCT 列舉順序。<br>2. **長度 1:1 強制斷言**：核心每次回傳前強制檢查 `names.{faces,edges,vertices}.len() == topology.{faces,edges,vertices}.len()`。<br>3. **金樣逐字串鎖定**：M4 驗收強制要求 `tests/golden/` 全部元素名稱陣列與基準逐字完全相等，`resolveRef` 100% 走 `via: 'name'` 精確命中。 |
| **5. OCCT 記憶體滯留、死迴圈與孤兒行程**<br>*(B-Spline Leak & Uninterruptible Hang)* | B-spline 布林累積數 GiB 原生堆積；損壞 IGES 或極端退化圓角讓 OCCT 陷入不可中斷死迴圈；主視窗異常關閉後背景殘留 `craft-worker.exe` 吃滿 CPU/RAM。 | **高** | 1. **真實 OS `PrivateUsage` 監控 + 預熱雙緩衝熱替換**：超過閾值於 < 20 ms 內無縫切換新子行程並終止舊行程，100% 歸還 OS 記憶體頁。<br>2. **Ephemeral 子行程硬殺**：`JobApi` / `ProbeApi` 跑在一次性子行程，取消或逾時直接呼叫 OS `kill()` 瞬間終止。<br>3. **OS 核心級生命週期綁定**：Windows 強制綁定 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE` Job Object（Linux `PR_SET_PDEATHSIG`），保證主行程消失時子行程 0 殘留。 |
