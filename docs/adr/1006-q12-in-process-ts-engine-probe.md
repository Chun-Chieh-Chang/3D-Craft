# ADR 1006：Q12 探針——同行程 TS 引擎＋原生 OCCT（兩種做法都量）

日期：2026-12-23。狀態：**已決定採用 B（使用者裁決 2026-12-23，§8）**；探針完成並擴大到全套件（§7）；視圖分工（§9）與 `bench:agent`（§10）於 2026-12-24 量完。產品程式不變。探針程式在 `scratch/q12/`（見 §6）。

## 1. 背景

roadmap §4 M4 第 6 條（裁決 Q12）：M4a 之前以 1 週為上限，探「TS 引擎與原生 OCCT 同在一個行程」。`@3db/regen`／`model`／`naming`／`sketch` 的 TS 原封不動，只把 `Kernel` 底下的 OCCT 換成原生。M3 開工時使用者裁決把它提前（roadmap M3 開頭）：成立的話，`BuiltPartSnapshot` 快取橋與逐方法路由都不需要。兩種做法都量：

- **B**：以 Node-API 提供與 libcascade（WASM）相同的 OCCT 類別介面，`kernel.ts` 一行不改，只換 `oc`。
- **A**：逐個 `Kernel` 方法用原生重寫（roadmap 原文的做法）。

驗收對象：`tests/phase3/thread.test.ts`（24 項）。

## 2. 這個測試用到什麼

在 WASM 的 `oc` 上包一層計數（`scratch/q12/instrument.ts`），整檔照常 24/24 通過：

- 經 `Kernel` 的 11 個方法，碰到 **78 個 OCCT 類別、165 個建構子與方法、190 種參數型態**，共約 56.5 萬次呼叫。
- 11 個名稱有同參數數的多載，例如 `new gp_Pnt` 同時收整數與小數、`VolumeProperties` 第三個參數是布林或數字。
- 列舉在 libcascade 3 是字串（`'TopAbs_FACE'`）。檔案經 Emscripten 的 `FS` 讀寫（`writeFile`／`readFile`／`unlink`）。

## 3. B：Node-API 綁定

### 3.1 做法

- **型別取自 OCCT 8.0.1 標頭**：libcascade 的 `api-reference.json` 把數字一律寫成 `number`，分不出 int 與 double。
- **同參數數多載照上游產生器的規則分派**：規則取自 taucad/opencascade.js `src/ocjs_bindgen/codegen/dispatch.py`（`a0b2b3cd`）。
  - 取分得最開的參數位置；先試基本型別（列舉字串、布林、整數、數字、字串），再以 `instanceof` 試類別。
  - 整數與數字只在兩者都出現時才分開（整數用 `Number.isInteger`）。
  - 最後一支不檢查。
- **只為用到的成員產生**：`scratch/q12/gen.mjs` 434 行，讀 `oc-usage.json` 與標頭，輸出 C++。另有手寫執行層 `runtime.h` 142 行、`register.inc` 85 行。輸出的 `gen.cpp` 為 2,379 行。
- **語意比照 embind**：
  - 物件不隨垃圾回收釋放，由 `delete()` 釋放，已刪除的物件拒絕呼叫。
  - 結果以值複製；OCCT 例外變成 `"型別: 訊息"` 的 JS 錯誤，與 kernel 讀 WASM 例外得到的字串同形。
  - 檔案寫在暫存資料夾，以 `/` 開頭的路徑字串對到那裡。
- **建置**：VS 18 Build Tools、專案內的 CMake／Ninja、Node-API 標頭（`node-api-headers` 1.9.0，只裝在 `scratch/q12/deps`）。

### 3.2 結果

- **`thread.test.ts` 24/24 通過**，kernel 確實用原生 `oc`：探針記錄建立 1 個 kernel，`oc` 沒有 WASM 堆積。整檔時間原生約 88 s、WASM 約 103 s，各跑一次。
- **規模**：96 個類別（含祖先與回傳型別）、165 個成員、206 個候選多載。
  - **手寫例外 5 項**：2 個樣板實例名稱對 C++ 型別（`NCollection_IndexedMap<…>`、`NCollection_List<…>`），1 個命名空間（`TopoDS`，libcascade 當類別綁），2 個回傳結構（`Geom_Surface::ResD1`、`Geom_Curve::ResD1`）。
  - **7 組無法分派**：同型別的 const／非 const 或 int／size_t 成對，取第一個，兩者等價。
  - **14 支只會丟錯**：參數是本綁定沒有的類別，例如 `BOPAlgo_PaveFiller`、`DESTEP_Parameters`。這個測試走不到。
- **產生器第一次跑起來後還修了 7 個缺口**，每個都是產生器的通則修正，不是逐成員手寫：
  1. 祖先類別要從標頭讀第二個基底（`BOPAlgo_Options`）；
  2. 隱含的預設建構子；
  3. 整數 typedef（`Poly_MeshPurpose`）；
  4. `const char* const`；
  5. `const double&` 回傳；
  6. 樣板內不帶參數的自身名稱；
  7. 排除右值參考、`initializer_list`、`char16_t` 多載。
  - 執行層另修了 2 個：OCCT 8 的 `Standard_Failure` 不是 transient；V8 的類別方法會拒絕別的類別的接收者，所以方法改成掛在原型上的一般函式。
- **呼叫成本與 WASM 相同**：`gp_Pnt.X()` 約 100 ns，`new gp_Pnt(x, y, z)` 加 `delete()` 約 500–570 ns（WASM 560–650 ns），一百萬次，三輪。

### 3.3 啟動成本（`scratch/q12/startup.mjs`，各 5 次取中位數）

| | 行程總時間 | 載入時間 | RSS |
|---|---:|---:|---:|
| 空的 Node 22 | 78 ms | — | 51.9 MiB |
| Node＋原生綁定（96 類別） | 91 ms | 10 ms | 58.8 MiB |
| Node＋WASM（libcascade single） | 854 ms | 735 ms | 311.1 MiB |

第一次冷載入（DLL 不在系統快取）為 271 ms。完整綁定（數千個類別）的載入時間沒有量。

### 3.4 未證明、需要注意

- **分派規則只讀了 `dispatch.py`**：型別分類（`bindings.py` 的 `_classify_js_type`）與多載過濾沒讀。排除右值參考等多載是假設；在這個測試上，結果與 WASM 相同的證據只有 24/24 通過。
- **只涵蓋這個測試走到的成員**：整個 `packages/kernel` 靜態上用到 183 個類別，全套件的實際使用量沒有量。
- 沒有遇到的情況：
  - 陣列型（`NCollection_Array1`）；
  - `Handle` 回傳 null 時 libcascade 的行為（這裡回 `null`）；
  - 屬性存取（這個測試沒有）。
- Web 版仍用 WASM：兩個 `oc` 共用同一份 TS，但 libcascade 與 OCCT 8.0.1 是兩份建置，數值差異要以原生對照測試量。

## 4. A：逐方法重寫

- **範圍**：`thread.test.ts` 只碰 11 個 `Kernel` 方法，但它們在 `kernel.ts` 內的遞移閉包是 **43 個方法、約 1,570 行**，另有 4 個模組的函式（`sameSurface`、`section-loops`、`stepText` 等）。整個 `packages/kernel` 是 14.7k 行。
- **實作**：`massProps` 的閉包（6 個方法、82 行）手寫成 C++（`scratch/q12/addon/approach_a.inc`，75 行），取綁定的形狀物件計算。
  - 對照：圓柱、外螺紋、雙線左旋內螺紋，兩種積分選項，與 TS 方法在同一個原生 OCCT 上**逐位元相同**（3/3）。
  - **沒有驗證的部分**：預設的自適應路徑（`integralFor`、`sweptVolume`），因為 B 這次沒有綁 `VolumePropertiesGK`，也沒有做突變測試。
- **工時**：這兩種做法都是本工作階段的代理人時間，不是人的工時，只能比較相對規模：
  - **A**：照抄 82 行約數分鐘。但每個方法都要把 TS 改寫一次並保持等價，這個測試的閉包就有 1,570 行，而且兩份實作要永久同步（風險 12）。
  - **B**：產生器與執行層從第一版到 24/24 在一小時內完成，共 661 行，其中 434 行是產生器。之後新增成員，只有在產生器遇到新的型別樣式時才有邊際成本。

## 5. 結論（交由使用者裁決）

- **B 在這個測試上成立**：
  - `kernel.ts` 不改，24/24 通過；
  - 啟動比 WASM 快 9 倍（91 對 854 ms），記憶體少 250 MiB；
  - 呼叫成本相同；
  - 不需要 `BuiltPartSnapshot` 快取橋。
- **最大的未知是規模**：全套件要多少類別、多少手寫例外，產生器規則與 libcascade 的偏差在全套件會不會冒出來。§7 量了：見該節結論。
- **A 只量到單一方法的逐位元等價**：工作量與要同步的程式碼大約是「kernel 閉包的行數」，這個測試就 1,570 行。

## 6. 探針檔案

`scratch/` 整個被忽略；2026-12-23 起依使用者裁決，以 `git add -f` 把這兩個探針的原始碼納入版本庫（新增檔案時同樣要加 `-f`）。建置產物、`gen.cpp`、`gen-meta.json` 與執行紀錄不納入，用 `node scratch/route-speed/setup.mjs` 重建。

- `scratch/q12/instrument.ts`、`vitest.q12.config.ts`：記錄 OCCT 使用量，輸出 `oc-usage.json`。
- `scratch/q12/gen.mjs`：產生器，輸出 `addon/gen.cpp`、`addon/gen-meta.json`。
- `scratch/q12/addon/`：`runtime.h`、`register.inc`、`approach_a.inc`、`CMakeLists.txt`、`build.cmd`、`mk.cmd`。
- `scratch/q12/native-oc.ts`、`swap.ts`、`vitest.native.config.ts`：讓測試檔換原生 `oc`。執行時設 `Q12_FILE` 指定檔案。
- `scratch/q12/approach-a.probe.test.ts`、`startup.mjs`、`callcost.mjs`：A 的對照、啟動與呼叫成本。

## 7. 擴大到全套件（2026-12-23，使用者指示「Scale up B」）

### 7.1 全套件用到什麼

- `instrument.ts` 加在整個測試網上跑（640 個測試檔，與 `npm test` 同範圍，4 個 worker，約 68 分鐘）：**419 個檔碰到 OCCT，共 238 個類別、945 種呼叫型態**。
  - 為了不拖垮重的 fuzz 檔，每個成員只記第一次各參數數的型態（不記次數）。只記錄，不改行為。
  - 這一輪在 WASM 上有 3 項失敗，與原生無關（§7.3 第 3 項）。
- 產生器讀這份清單全量產生：**256 個類別、704 個成員、942 個候選多載**，`gen.cpp` 10,733 行，編譯出的 `occt_napi.node` 0.94 MB。

### 7.2 擴大途中找到並修好的缺口

全部是產生器或執行層的通則，沒有逐成員手寫：

1. **參數緩衝只有 8 格**：`Geom_BSplineSurface` 收 10 個參數，第 9、10 格讀到界外，行程當掉（存取違規）。改為 16 格，超過即拒絕。
2. **輸出參數何時可省略**：照 libcascade 上游 `codegen/rbv.py`（`emit_output_param_binding`）。
   - 結尾連續的基本型別輸出參數（`double&` 等），只在「非 virtual、且沒有同名同靜態性、同參數數的兄弟」時可省略。
   - 有輸出參數的方法不展開 C++ 預設值。
   - 我先猜「省略後與別的多載撞參數數就不可省」，與 libcascade 的型別參考比對只有 492／851 相符，所以改讀上游。
3. **`Handle` 輸出參數**（`occ::handle<T>&`）：不由 JS 傳入，結果放進回傳物件（`FindAttribute` → `{ returnValue, anAttribute }`）。
4. **`char` 是一個字元的字串**：kernel 傳 `'\0'`。有 `const char*` 與 `char` 兩個多載都能收字串時，先選 `const char*`。這一項修好 47 項 STEP 組件測試。
5. **回傳的 handle 用最衍生的已綁類別包裝**（比照 embind），否則 `S.Bounds` 之類衍生類別的方法不存在。
6. **樣板**：
   - libcascade 的樣板名（`NCollection_List_TopoDS_Shape`）由標頭拆回 C++ 型別；
   - 樣板引數可以是 `handle_X`；
   - 樣板內的成員別名（`value_type`、`typedef … SequenceType`），參數與回傳都換掉；
   - 別名標頭（`using BRepLProp_SLProps = GeomLProp_SLPropsBase<…>`）；
   - 指向樣板實例的 handle（`occ::handle<NCollection_HArray1<gp_Pnt>>`）；
   - 樣板實例是否 transient，由樣板標頭的基底判斷（libcascade 的參考沒有列它們的祖先）。
7. **其他**：
   - 非 const 參考回傳的基本型別（`int& FixWireMode()`）回傳其值；
   - 只出現在參數中的類別也要綁，否則分派樹少一支；
   - 巢狀結構（`ResD1`）的欄位從標頭讀，取代 §3.2 的手寫項。
8. **執行層**：
   - libcascade 對 handle 類別加的 `isNull()`／`nullify()`；
   - Emscripten `FS.readdir`（探針的檔案模擬）。

**手寫項由 5 項降為 2 項**：命名空間 `TopoDS`，以及 `isNull`／`nullify`。剩 13 組等價多載取第一個；19 支只會丟錯，其中 14 支參數型態本綁定沒有：

- 串流 `Standard_OStream&`；
- `DESTEP_Parameters`、`BOPAlgo_PaveFiller`、`OSD_Path`；
- 原始指標建構子；
- 巢狀列舉 `gp_Dir::D`。

最後一輪（重跑仍失敗的 28 個檔）的綁定錯誤記錄為空。全套件那一輪還沒有這個記錄，所以「全套件沒有走到它們」只對失敗的測試成立：kernel 吞掉的綁定錯誤可能藏在通過的測試裡，沒有量。

**查錯工具**（探針用）：

- 綁定錯誤一律寫入 `q12-binding-errors.txt`，因為 kernel 會吞掉部分錯誤，例如 `sectionCurves` 遇非陷阱的錯誤就當作沒有曲線。
- 原生崩潰時，由未處理例外篩選器寫出最後 16 個進入的成員。

### 7.3 全套件在原生後端上的結果

整個測試網，原生後端，4 個 worker，30 分鐘：

| | 檔 | 項 |
|---|---:|---:|
| 第一輪（修 1–8 之前的一部分） | 468 過／163 敗 | 6,848 過／239 敗 |
| 修完後重跑失敗的檔 | — | 剩 184 敗，另有 4 個檔中途崩潰 |

剩下的失敗**全部可以歸類，沒有一項是綁定錯誤**：

1. **讀 WASM 堆積的測試（174 項）**：
   - 這些測試斷言 `wasmMemory.buffer.byteLength > 0`（AGENTS.md §3.1）；原生沒有 WASM 堆積，所以依設計會失敗。
   - 原生的記憶體指標要另外定義（例如行程的 PrivateUsage），不是把這些測試改綠。
2. **WASM 陷阱語意（6 項，`crash-real-trap.test.ts`）**：
   - 測的是「WASM `RuntimeError` 會被認出並換模組」（ADR 0242）。原生沒有 WASM 陷阱，這一套不適用。
3. **與原生無關（3 項）**：
   - `recognize-multi-window-fuzz-1` 種子 18（1.68e-6 > 1e-6）、`-fuzz-2` 種子 78（3.98e-6）、`recognize-shared-blend-rebuild` 種子 88（no part）。（根因與修正：ADR 1009。）
   - 在純 WASM（不加記錄器）上以同樣數值失敗，是目前本機 `main` 的狀態。依 AGENTS.md §3.6 另案處理，不在本探針內。
4. **原生與 WASM 行為不同（1 項）**：
   - `loft.test.ts`「兩個截面在同一處」：WASM 做出無效實體並回報「不是有效的實體」，原生的 `BRepOffsetAPI_ThruSections` 直接回報失敗。
   - libcascade 也是 OCCT 8.0.1，綁定錯誤記錄為空，原因未查明（可能是 WASM 與原生的浮點差異）。
5. **原生崩潰（4 個檔，該檔其餘測試沒跑完）**：
   - **3 個在 WASM 本來就陷阱的地方**：
     - `BRepBuilderAPI_NurbsConvert`（`surfaces`、`thicken-cut`；kernel 的 `refusalWords` 本就把它列為兩個「陷阱是正常答案」的地方之一，ADR 0067）；
     - `BRepFilletAPI_MakeFillet.Build`（`exact-round-fuzz-5` 種子 89，測試註明為已知陷阱）。
     - WASM 陷阱後 kernel 換模組繼續；原生則是整個行程死掉。
   - **1 個只有原生會崩潰**：`BRepOffsetAPI_MakeOffset.Perform`（`extrude-draft-spline-fuzz`），WASM 在同一處沒有陷阱。
     - 推測是空指標：WASM 的位址 0 可以讀，原生會存取違規。未證實。

時間：原生全套件 30 分鐘。WASM 的 68 分鐘有記錄器的負擔，不能直接比；兩邊沒有在同一台機器、同樣條件下各跑一次。

### 7.4 結論（交由使用者裁決）

- **B 在全套件成立**：
  - 除了上面 5 類，`kernel.ts` 一行不改，原生後端跑通整個測試網；
  - 綁定本身的缺口全部收斂為產生器通則，手寫 2 項。
- **但「同行程」的前提要改**：
  - OCCT 在 WASM 會陷阱的地方（至少 3 處，加 1 處只有原生才崩），原生是整個行程崩潰。
  - TS 引擎加原生 OCCT 只能放在可以被殺掉重開的行程裡，也就是 M1 的沙箱 worker（`craft-worker`），不能放在 host。
  - 這也表示 ADR 0242 的「換模組」要改成「換行程」，以及它的成本（重載文件、重算）要量。
- **還需要另外定義的**：
  - 原生的記憶體指標與高水位重啟條件（取代 174 項 WASM 堆積斷言的意義，不是刪掉它們）；
  - 原生版的陷阱測試；
  - `loft` 的行為差異；
  - 1 處只有原生才崩的原因。
- **探針程式仍在 `scratch/q12/`**：已納入版本庫（§6）。

## 8. 裁決與速度量測（2026-12-23）

### 8.1 裁決

使用者裁決：**採用 B，沿用現有 TS 引擎，只把底層 OCCT 換成原生**。M3／M4 不再逐方法改寫成 Rust。引擎要放在可以重開的 `craft-worker` 行程（§7.4）。

### 8.2 速度：原生大多只快 1.2～1.5 倍

做法：同一台 4 核電腦（i3-12100），WASM、原生、原生加多執行緒交替各跑兩輪；每個操作先暖機一次再取中位數，倍數以兩輪平均計算。「加多執行緒」是打開 `BOPAlgo_Options::SetParallelMode` 與網格化的平行參數，探針原本沒開。零件為 4 個金樣零件與 3 個公開 STEP。

| 操作 | 原生 | 原生＋多執行緒 |
|---|---:|---:|
| 重建（4 個金樣零件） | 1.18～1.68x | 1.21～1.76x |
| 其中最重的 `sds-plus-bit`（WASM 約 4.9 s） | 1.20x | 1.52x |
| 網格化 | 1.08～1.90x | 1.21～1.78x |
| 四個工程圖視圖（6 個零件） | 1.05～1.45x | 0.86～1.41x |
| 剖面 | 1.17～1.57x | 0.97～1.57x |
| 質量性質 | 1.28～1.41x | 1.30～1.41x |
| 讀 STEP（3 個小檔） | 0.76～1.05x | 0.80～1.04x |

- `sds-plus-bit` 的四個視圖只在較早的一輪各量過一次：WASM 23.0 s、原生 18.1 s（1.27x）。
- 多執行緒時個別數字跳動大（例如 `astm-d695-mold` 四視圖 257／154 ms），所以低於 1 的倍數不能當成「多執行緒比較慢」的證據。
- 結果對照：面數與大多數計數相同，體積差在最後幾位。`sds-plus-bit` 的網格數不同（20838 對 20997），四視圖的隱藏線段數也差 2 與 1，原因未查。

### 8.3 對計畫的影響

- **M3「多視圖 ≥ 3x」只換底層達不到**。（2026-12-24 已量，見 §9、§10）M5「`bench:agent` ≥ 3x」沒有直接量：單項操作只快 1.2～1.5 倍，但它含啟動時間，而啟動快約 9 倍，能否達標未知。門檻沒有改；要達到，得靠把獨立的工作分給多個行程或執行緒（例如四個視圖各算各的），這還沒量，或由使用者重新裁決。
- **M0 的 2.5～3.9 倍不能推到一般操作**：基準 2、3 主要來自多核並行（ADR 1005 已對基準 3 作同樣更正）。
- **已量到的好處是啟動與記憶體**：啟動 91 對 854 ms、RSS 59 對 311 MiB（§3.3）。
- 沒有量：JS 與原生之間呼叫的成本佔多少、逐方法改寫（A）能否更快、桌面殼層內的端到端時間、大型零件。

量測程式與兩輪原始數字在 `scratch/route-speed/`，以 `node scratch/route-speed/tab.mjs` 列表。

## 9. 視圖分給多個行程（2026-12-24）

### 9.1 做法

- **工作**：roadmap M3 驗收項的五個視圖，即前、上、右、等角塗彩（隱藏線加網格）與階梯剖面。每個視圖是一份工作，由 4 或 5 個已啟動的行程領取，先發剖面與等角兩份較重的。
- **計入的成本**：零件以 `Kernel.shapeBytes`／`shapeFromBytes` 傳送，寫、傳、讀與答案回傳都算在內；行程啟動不算。
- **對照**：同一台 4 核電腦（i3-12100），WASM 與原生交替。五個較輕的零件各三輪、每輪 7 次，先暖機 12 次；`sds-plus-bit` 各兩輪、每輪 1 次，沒有另外暖機。取中位數。
- **沒有量**：頁面的塗彩光柵化、桌面殼層的 IPC、重建後把零件送到各行程以外的同步。

### 9.2 結果

「目前」指 WASM 單行程，也就是產品現在的做法。分工取 4、5 個行程中較快的一個。

| 零件 | WASM 單行程 | WASM 分工 | 原生單行程 | 原生分工 | 只分工（WASM） | 只換引擎 | 兩者都做 |
|---|---:|---:|---:|---:|---:|---:|---:|
| `locating-plate` | 88.1 ms | 52.5 | 73.5 | 39.2 | 1.68x | 1.20x | **2.25x** |
| `diamond-pin` | 74.2 ms | 49.5 | 57.5 | 35.5 | 1.50x | 1.29x | **2.09x** |
| `mounting-bracket` | 60.5 ms | 42.2 | 44.6 | 32.5 | 1.43x | 1.36x | **1.86x** |
| `upper-sheet-metal-enclosure` | 96.6 ms | 63.6 | 80.3 | 46.8 | 1.52x | 1.20x | **2.06x** |
| `astm-d695-mold` | 348.6 ms | 191.7 | 302.4 | 160.1 | 1.82x | 1.15x | **2.18x** |
| `sds-plus-bit` | 28.5 s | 22.6 | 23.6 | 18.3 | 1.26x | 1.21x | **1.56x** |

- **「≥ 3x」沒有一個零件達到**：兩者都做是 1.56～2.25 倍。
- **上限由最慢的那個視圖決定**：`sds-plus-bit` 沿 −y 看的一個視圖就佔原生 23.6 s 中的 17.9 s，行程再多也只能到約 1.6 倍。輕的零件則受限於剖面，以及多行程同時跑時每份工作變慢。
- **分工的好處不屬於原生**：WASM 分工就有 1.26～1.82 倍，不換引擎也拿得到，代價是記憶體。單一子行程的 RSS，WASM 289～671 MiB，原生 87～184 MiB。
- **答案**：同一引擎內，分工與單行程的數值最大差 1.4e-14。不逐位元相同的原因是位元組往返，不是分工：同一行程內把零件寫出再讀回，得到的答案與子行程相同（`sds-plus-bit` 沒有做這項對照）。跨引擎只比線數，五個輕零件相同，`sds-plus-bit` 仍差在隱藏線段（§8.2 已記，未查）。

### 9.3 過程中修正的量測問題

- 缺的 `TopoDS_Shape` 無參數建構子由補充清單補給產生器（2026-12-24 起併入 `tests/native-parity/occt-members.json`，見 §11）；產生碼沒有手改。
- 原生探針原本以真實檔案傳零件，寫與讀各要 6～9 ms，WASM 用的是記憶體檔案。改為記憶體後約 1 ms；不改會低估原生的分工。
- WASM 前幾次呼叫明顯較慢（139 降到約 90 ms），暖機不足會高估原生的倍數。

## 10. `bench:agent`：引擎只佔總時間約 3%（2026-12-24）

### 10.1 做法

`npm run bench:agent` 每次都是真的 Claude 執行，同一題每次走的步驟不同，直接各跑一次來比會被模型的差異蓋過。所以分兩步：

1. **真的跑一次**：8 題各 1 次（預設是各 3 次），WASM 引擎，模型為帳號預設 `claude-opus-5-5`，8／8 通過，成本 8.44 USD（Claude Code 回報的官方定價）。四組同時跑，每組兩題。
2. **重播**：取逐字稿裡全部 94 次 MCP 工具呼叫，在同樣的起始工作區，以同一份伺服器程式在兩個引擎上交替重播三輪，量每次呼叫與伺服器啟動（到列出工具為止）。

### 10.2 結果（8 題合計，每題取三輪中位數）

| | WASM | 原生 | 倍數 |
|---|---:|---:|---:|
| 伺服器啟動 | 9.54 s | 3.50 s | 2.72x |
| 工具呼叫 | 8.51 s | 5.11 s | 1.66x |
| 兩者合計 | 18.06 s | 8.62 s | **2.10x** |
| 錄到的總時間（含模型思考） | 624.1 s | 614.7 s（推算） | **1.015x** |

- **M5「`bench:agent` 總耗時縮短 ≥ 3x」照條文做不到**：引擎只佔總時間 2.9%，就算引擎完全不花時間，也只有 1.03 倍。其餘是模型的時間。
- **引擎部分是 2.10 倍**，其中啟動貢獻最多；只看工具呼叫，各題 1.45～2.71 倍。
- **答案**：94 次呼叫的成功與失敗都與錄製時相同。忽略耗時欄位後，92 次回答逐字相同；2 次不同：`query_elements` 差在數值的最後一位，`assembly_query_elements` 的數值全部相等，只是寫法不同（例如 `0` 與 `-0`）。
- **限制**：每題只錄 1 次，總時間會隨模型表現變動，但引擎要佔到總時間的三分之二以上，3 倍才有可能。原生的總時間是用重播差值推算，沒有以原生引擎真的跑 Claude。題目的零件都很小。

**裁決（使用者，2026-12-24）**：M3 改驗分工後的倍數（六個零件幾何平均 ≥ 1.8x、每個 ≥ 1.4x），M5 改驗引擎時間（≥ 1.8x）。條文在 roadmap M3、M5；兩項都要在產品路徑上重量，探針的數字不算達標。

量測程式：`scratch/route-speed/build-server.mjs`、`replay.mjs`、`replay-tab.mjs`。

## 11. 綁定補齊：讀原始碼，不只靠測試記錄（2026-12-24）

### 11.1 做法

- `scripts/occt-members.mjs` 剖析 `packages/kernel/src`，用 TypeScript 語言伺服器問出每個成員呼叫宣告在哪個類別，再和清單 `tests/native-parity/occt-members.json` 比對。`--write` 把缺的寫進清單。
- 清單由原本的測試記錄加上原始碼讀到的組成，取代 `oc-usage-extra.json`；`setup.mjs` 直接讀它。
- **無型別的呼叫**（205 處，物件是 `any`）：凡是綁定裡有同名、同參數數的類別都要求涵蓋。寧可多綁，不猜。
- **讀不懂的寫法會列出來**，不默默略過：把類別存成別名、把方法當值傳、解構、動態名稱、展開參數。目前只有 3 處，逐一看過都已涵蓋。

### 11.2 結果

- 原始碼有 3,282 次 OCCT 呼叫，清單缺 **198** 個成員。其中 15 個是原始碼直接以該類別呼叫的（例如 `BRepFilletAPI_MakeFillet.SetParams`、`BRepLib::BuildPCurveForEdgeOnPlane`、`BRepBuilderAPI_Sewing.ModifiedSubShape`），其餘是衍生類別與無型別呼叫的保守涵蓋，不代表每一個都真的會走到。
- 補齊後為 260 個類別、899 個成員、1,153 個候選多載，`occt_napi.node` 1.13 MB。
- 產生器修了兩個通則：基底類別同名但參數數不同的多載（C++ 會隱藏，libcascade 有提供）改以限定名稱呼叫；回傳 `char` 給字元碼，與 WASM 實測相同。
- 例外一個：`TCollection_ExtendedString.Value`，libcascade 自己呼叫也會丟「unbound types」，不列入。

### 11.3 驗證

- **守門測試** `tests/native-parity/occt-members.test.ts`（約 5 秒，隨一般測試在 CI 跑，不需要原生建置）：原始碼多用一個清單沒有的成員就轉紅。測試內附反例，證明各種寫法都抓得到。
- **兩個引擎對照**（現為 `tests/native-parity/binding.probe.ts`）：建好的綁定具備清單的每一個成員；抽 14 組新補的呼叫實際執行，答案完全相同。其餘新成員只確認存在，沒有逐一比對答案。
- **原生重跑 66 個測試檔**（kernel 全部，加上圓角、倒角、螺牙、疊層拉伸、拔模、空腔）：556 通過、23 失敗、10 略過，13 項因行程崩潰沒跑完。失敗中 22 項是量 WASM 堆積（原生沒有），1 項是 §7 已記的 `loft` 差異；崩潰是 §7 已記的 `exact-round-fuzz-5`。用補齊前的綁定重跑這 18 個檔，失敗與崩潰完全相同，所以沒有新增退步。

### 11.4 限制

- 守門比的是清單，不是建好的 `.node`；清單更新後要重跑建置。建好的綁定由 §12 的檢查負責。
- 只看成員與參數數，不看參數型別；同參數數的多載由產生器全部納入。有 20 個多載因參數類別沒有綁定，走到時會明確丟錯（見 `gen-meta.json` 的 `unbindable`）。
- ~~產生器仍在 `scratch/`，移入正式建置是 M3 的後續工作。~~ 已完成，見 §12。

## 12. 綁定納入正式建置與 CI（2026-12-24）

- **位置**：`native/binding/` 收產生器 `generate.mjs`、執行層 `runtime.h` 與 `register.inc`、`CMakeLists.txt`、建置指令 `build.mjs`，以及換上原生 `oc` 的 `native-oc.ts`。產物在 `native/target/binding/`，不入庫。
- **指令**：`npm run native:binding` 產生並編譯（本機從頭約 15 秒），`npm run verify:binding` 檢查。Visual Studio 用 vswhere 找，不再寫死版本與路徑。
- **檢查什麼**：綁定自己報出它綁了哪些成員與參數數，必須和清單完全相同，多一個或少一個都轉紅；再抽 14 組呼叫與 WASM 對照。實際把清單換掉一個成員而不重建，檢查會轉紅並指出是哪一個。
- **CI**：`.github/workflows/native-binding.yml`（Windows），在綁定、清單、kernel 原始碼或相依版本變更時執行，沿用 Native CI 的 OCCT 快取。
- **沒帶過來的**：A 方案的 `massPropsA`、自我測試、每次都寫的 `q12-crash.txt` 與 `q12-binding-errors.txt`（改為設 `OCCT_BINDING_LOG=<檔案>` 才寫）。`node-addon-api` 沒有用到，已移除；`node-api-headers` 1.9.0 固定版本，只用於建置。
- **§2～§6 的探針**：B 的測試設定仍可執行，改用正式的綁定。A 的對照（`approach-a.probe.test.ts`）要取出提交 `35f6f530` 才能重跑。
- **還沒做**：綁定沒有接上產品，也沒有打包進安裝檔；只在 Windows 建置，Linux 屬 M5。CI 不在原生綁定上跑 kernel 的完整測試。
