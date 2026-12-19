# usd-brep 獨立幾何核心驗收與能力基準計畫

建立日期：2026-12-13。本計畫聚焦於透過 NVIDIA 開源的 `usd-brep`（底層為 Apache 2.0 授權的 SMLib NURBS 核心），實現三項具體工程效益：

1. **補抓 OCCT 看不見的幾何缺陷**：以非 OCCT 血統的 `SmBrep::AssertValid` 與 `is_manifold_solid` 檢查本專案產出的 B-Rep，優先覆蓋圓角、導角（補齊 [ADR 0214](adr/0214-fillet-tolerance-gate.md) 尚未檢查導角的缺口）與自由曲面特徵。
2. **建立自由曲面零件的第二組獨立體積／面積真值**：以 SMLib 獨立積分對照本專案 `Kernel.massProps`，使螺牙、壓花、漸開線齒輪等無解析公式零件具備跨核心真值（對齊 [AGENTS](../AGENTS.md) §2.1 零 Mock 原則）。
3. **保留可量化的跨核心能力評估基準**：對 OCCT 已知限制（如螺旋孔口導角、B-spline 布林記憶體成長）以同一真實幾何實測 SMLib，讓架構取捨與上游問題歸因有實測證據，而非臆測。

> **能力邊界（必須明確）**：`usd-brep` 沒有 STEP／IGES 讀取器，它透過 NVIDIA 自寫的 `.brep` 解析器（`occt_to_usd`，不連結 OCCT）將 OCCT `.brep` 轉為 OpenUSD `BrepArray`。因此本探針驗證的是「本專案準備輸出為 STEP 的同一個 B-Rep 實體」在獨立核心下的有效性與幾何量值，**不能**單獨宣稱 STEP 檔本身已通過非 OCCT 讀取器驗證。

---

## 1. 2026-12-13 可行性測試（Spike）實測結果

已於 WSL Ubuntu 24.04（Python 3.12 + `usd-brep` PyPI wheel + 原始碼 Release 建置 `occt_to_usd`）實測 6 件代表性語料（臨時腳本與報告位於 `out/usd-brep-spike/`，不入庫）：

| 語料 | 角色 | `occt_to_usd` | `AssertValid` (L2) | `is_manifold_solid` | 體積相對差 | 面積相對差 | 備註 |
|---|---|---|---|---|---|---|---|
| `01_positive_box` | 正對照（20×30×10） | 0（175 ms） | OK | `true` | `0.00e+00` | `0.00e+00` | 與公式 6000 mm³ 完全吻合 |
| `02_negative_open_shell` | 負對照（去一面） | 0（36 ms） | OK | **`false`** | — | `0.00e+00` | 確認必須同時檢查 `is_manifold_solid` |
| `03_golden_locating_plate` | Golden（孔＋圓角） | 0（37 ms） | OK | `true` | `3.55e-09` | `3.38e-08` | 24 面完全對齊 |
| `04_golden_sds_plus_bit` | Golden（溝槽＋導角） | 0（57 ms） | OK | `true` | `1.33e-07` | `2.05e-07` | 邊／頂點因接縫合併略異（267/178 vs 263/173） |
| `05_freeform_threaded_tube` | 自由曲面內螺牙 | 0（42 ms） | OK | `true` | `1.69e-08` | `3.64e-07` | 22 面／47 邊／27 頂點完全對齊 |
| `06_public_step_bracket` | 公開 OSF STEP 匯入 | 0 | OK | `true` | `3.29e-09` | — | 經本專案 STEP 匯入後輸出 |

### Spike 關鍵工程發現

1. **雙重閘門缺一不可**：`02_negative_open_shell` 在 `validate_geometry_file` 回報 `OK`（因合法的開放曲面本體在 SMLib 語意中屬有效拓樸），但 `is_manifold_solid()` 立即判為 `false`。正式探針必須同時斷言 `AssertValid == OK` 與 `is_manifold_solid == true`，並永久保留開放殼負對照組。
2. **寬鬆包圍盒差異**：`05_freeform_threaded_tube` 的 OCCT `bounds` 與 SMLib 預設 `bounding_box()` 皆為控制多邊形寬鬆包圍盒（`zMin` 分別為 `-1.85` 與 `-1.15`）。正式探針的包圍盒比對須改用 `bounding_box(tight=True)` 或僅核對解析對照組，避免誤報。
3. **跨核心能力實測（效益 3）**：
   - **螺紋內孔口同時 5 邊導角**：呼叫 `usd_brep.fillets.fillet_edges(b, inner, radius=0.2, xsect_type=0)` 同樣失敗（`SM_ERR (1001)`），以實測證實此為多邊螺旋交線導角的幾何難題而非 OCCT 獨有缺陷，驗證 [ADR 0205](adr/0205-thread-entrance-tool.md) 採專用「螺紋入口錐面」工具的正確性。
   - **布林記憶體初探**：SMLib 連續執行 20 次 `sphere - box` 布林後 `VmRSS` 僅成長 `+0.75 MiB`（66.96 → 67.71 MiB）。正式階段將補上「同規格螺旋 B-spline 掃出體 100 次布林」對照 [AGENTS](../AGENTS.md) §3.5 的 OCCT WASM 洩漏數據。

---

## 2. 實作架構與工作項目

ADR 編號與任何測試設定待開工時才取（依 [AGENTS](../AGENTS.md) §4，計畫文件不預先佔號）。

### Phase 1：獨立核心驗收探針（實現效益 1 與效益 2）

| 交付檔案 | 責任與規格 |
|---|---|
| `packages/kernel/src/kernel.ts` | 新增 `exportBrep(id: ShapeId): Uint8Array`（封裝 `oc.BRepTools.Write` 寫入 Emscripten FS 並清理暫存檔，與 `exportStep` 共享 `portableShape` 前置路徑）。 |
| `scripts/usd-brep-report.py` | 仿照 [freecad-step-report.py](../scripts/freecad-step-report.py) 慣例：輸入／輸出由環境變數指定、拒絕相對輸出路徑；執行 `validate_geometry_file(level=2)`（未修復）與 `import_breps(heal=False)`，輸出 `is_manifold_solid`、體積（`relative_accuracy=1e-6`）、面積、`bounding_box(tight=True)` 與拓樸計數。 |
| `scripts/verify-usd-brep.mjs` | 協調腳本（**以 Windows PowerShell 為主入口**）：重建語料並輸出 `.brep` 與本專案真值 → 呼叫 `occt_to_usd` → 呼叫 Python 3.12 `usd-brep` → 比對容差並輸出 `out/usd-brep-acceptance.json`。支援兩種執行後端（見下節「Windows 執行模式」）。 |
| `package.json` | 新增 `verify:usd-brep` 指令（Windows PowerShell 直接執行）。 |
| `.github/workflows/usd-brep-verification.yml` | 獨立 workflow（手動與排程觸發，不阻塞 `prepush`）：以 `windows-latest` 驗證原生 Windows wheel 與雙行程隔離，並保留 `ubuntu-latest` 快取建置對照；固定 `usd-brep` commit SHA。 |
| `docs/adr/待定-usd-brep-independent-verification.md` | 鎖定容差基準、四分類規則與已知限制。 |
| `docs/automated-acceptance.md` | 新增 Windows 本機與 CI 的獨立核心驗收操作說明與能力邊界。 |

#### Windows 目標環境執行模式與限制

`scripts/verify-usd-brep.mjs` 在 Windows 上統一以 `npm run verify:usd-brep` 呼叫，依環境提供兩種後端：

| 模式 | 運作方式 | 本機前置條件 | 優缺點 |
|---|---|---|---|
| **W1. WSL2 無縫橋接（本機立即可用）** | Windows 側 Node 產生 `.brep` 與真值，自動透過 `wsl.exe` 呼叫已建置於 WSL Ubuntu 的 `occt_to_usd` 與 Python 3.12 `usd-brep`，報告寫回 Windows `out/` | 已備妥（本機 WSL Ubuntu 24.04 已於 Spike 建置完成） | 零額外 Windows 編譯器安裝；仍可從 Windows PowerShell 單一指令執行 |
| **W2. 純原生 Windows（不依賴 WSL）** | 以環境變數 `OCCT_TO_USD`（指向 `occt_to_usd.exe`）與 `USD_BREP_PYTHON`（指向 Python 3.12 venv）直接於 Windows 執行 | 1. Python 3.12（64-bit，與現有 3.14/3.15 並存）＋ `pip install usd-brep`<br>2. Visual Studio 2019／2022（含 **MSVC v142 build tools** 與 Windows SDK）建置 `occt_to_usd.exe`（或由 Windows CI 產出）<br>3. Microsoft Visual C++ Redistributable | 完全原生 Windows 驗證；建置鏈較重（本機目前未安裝 Visual Studio） |

**Windows 專屬硬性約束（`usd-brep` KNOWN_ISSUES GitHub #15）**：
- 在 Windows 上，`usd_brep` wheel 內建的 OpenUSD 25.11 與 PyPI `usd-core` 26.8（`usd-brep[validation]`）**不能在同一個 Python 行程中共存**（會觸發 `PlugPlugin::_DeclareType` 錯誤）。
- 因此 `verify-usd-brep.mjs` 強制採**雙行程隔離**：幾何驗證／體積量測（`usd_brep`）與 USD Schema 驗證（`nvidia_usd_validate`，若啟用）分屬不同子行程執行。

#### 語料清單（第一批 16–20 件）

- **控制組（必備）**：解析方塊（正對照）、去一面開放殼（負對照，若未攔截則整份報告判無效）。
- **既有 Golden 與 Kit 零件**：`tests/golden/` 全部零件（定位板、削邊銷、V 型塊、SDS-plus 鑽頭）與 `tests/fixtures/parts/`。
- **高風險特徵（優先涵蓋效益 1 與 2）**：
  - 圓角與**導角**（含邊導角、選面導角、接近壁厚極限導角，補齊 ADR 0214 的導角盲區）
  - 內／外螺牙（單線與多線 B-spline 螺旋面）
  - 直紋與螺旋壓花
  - 漸開線直齒輪／齒條
  - 薄殼、疊層拉伸、掃出、鈑金折彎與展開
  - 偏移曲面（驗證 `portableShape` 轉 NURBS 後仍有效）
- **公開外部 STEP**：`tests/fixtures/public-cad/osf-sheet-press/` 經本專案匯入後的形狀。

#### 硬性斷言與四分類規則（對齊 AGENTS §3）

1. **真值存在性防呆（§3.1）**：所有正例必先斷言 `ourVolume > 0`、`smlibVolume > 0`、`brepCount >= 1`，禁止 `?? 0` 退化。
2. **不修復原則**：全程 `heal=False`；`AssertValid` 在未修復狀態下執行。
3. **分層容差（依 Spike 實測訂定，入 ADR 後依 §3.3 不得放寬）**：
   - 解析對照組：體積與面積相對差 `≤ 1e-6`。
   - 自由曲面／B-spline／一般零件：體積與面積相對差 `≤ 1e-5`（Spike 實測最差 `3.64e-07`）。
   - 拓樸計數（面／邊／頂點）：記錄但不作失敗條件（因週期面接縫合併規則不同）。
4. **不一致四分類（不得自動判綠）**：
   - `ours`：本專案幾何缺陷（OCCT `BRepCheck` 也報錯或偏離解析／FreeCAD 值）→ 必判失敗。
   - `translator`：`occt_to_usd` 轉換器限制（如已知的圓／橢圓拉伸面與旋轉面拒絕）→ 記錄對應已知問題編號。
   - `smlib`：參照核心自身缺陷（本專案、OCCT 與解析值一致）。
   - `inconclusive`：證據不足 → 獨立計數，**不得併入通過數**。

### Phase 2：跨核心能力基準腳本（實現效益 3）

在 `scripts/bench-usd-brep-capabilities.py` 建立可重複執行的對照基準（不阻塞 CI，按需觸發）：

1. **B-spline 布林記憶體對照**：以同一螺旋 B-spline 掃出體在 SMLib 執行 100 次布林切除，量測 `VmRSS` 成長曲線，直接對照 [AGENTS](../AGENTS.md) §3.5 的 OCCT WASM 數據（`~8.3 MiB/次`）。
2. **高風險特徵對照池**：收集本專案已記錄的 OCCT 幾何限制案例（如螺紋孔口多邊導角、極限薄殼、自由曲面邊導角），一鍵跑 SMLib 對照並輸出結構化記錄，作為後續決定「演算法繞道／專用工具（如 ADR 0205）」或「評估桌面原生 sidecar」的量化依據。

### Phase 3：OpenUSD 輸出（條件觸發，暫緩執行）

依 YAGNI 原則，待有明確下游使用端（如 Omniverse、Isaac Sim、Blender）時再啟動：
- **L1（優先）**：`packages/io/src/usd.ts` 純 TypeScript 輸出 `.usda` 網格與組合件階層，零外部依賴，Web／桌面共用，並以 `usd_brep.usd.import_meshes` + `PolyBrep` 作為獨立讀取驗收。
- **L2（選配）**：純 TypeScript `BrepArray` 寫出器，直接沿用 Phase 1 探針驗收；**不採**桌面版打包 `occt_to_usd` 二進位檔（避免破壞 Web-first 與增加大型 runtime 散佈負擔）。

---

## 3. 驗證與合規檢核

- 開發與 CI 端使用 `usd-brep`（Apache 2.0），**不隨產品散佈**，不增加現有產品的第三方授權散佈義務。
- 正式探針上線前須補跑 `npm run typecheck`、`npm run lint:repo` 與 `npm run verify:usd-brep`，並於 [產品現況](project-state.md) 如實更新「已有非 OCCT 核心之 B-Rep 有效性與體積比對（不含 STEP 檔本身）」。
