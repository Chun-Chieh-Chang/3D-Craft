# 3D-Craft 開發日誌 (DEV_LOG.md)

## 2026-12-20 — Milestone 1（M1）：`CraftFrame` 二進位協議、`EngineTransport` 方法級路由與子行程監理器（Warm-Standby 熱替換）

### 1. 交付範圍與架構落地
1. **`craft-protocol` crate（Rust `CraftFrame` 編解碼與 RPC 封包）**：
   - [native/crates/craft-protocol/src/frame.rs](native/crates/craft-protocol/src/frame.rs)：實作 `Magic "3DCF" + version u16 + flags u16 + meta_len u32 + blob_count u32 + 24-byte Blob Entry（offset/byte_len/dtype + 7 pad）+ MessagePack Metadata + 8-byte 對齊 Raw Buffers`，`DType` 覆蓋 `U8/I8/U16/I16/U32/I32/F32/F64`，並提供 `blob_ref` / `as_blob_ref`（`{"$blob": index}`）零拷貝 Marker 與完整性驗證（拒絕錯誤魔數、截斷、尾端殘留、未對齊、dtype 長度不匹配）。
   - [native/crates/craft-protocol/src/rpc.rs](native/crates/craft-protocol/src/rpc.rs)：`RpcRequest{id,method,args}`、`RpcResponse{id,result,error}`、`RpcError{name,message}`（`crash()`→`KernelCrash`、`job_stopped()`→`JobStopped`、`invalid_input()`→`TypeError`），強制序列化三欄位以維持 `is_well_formed()` 斷言。
2. **前端 `frame.ts`（TypeScript `CraftFrame` 編解碼）**：
   - [apps/web/src/worker/frame.ts](apps/web/src/worker/frame.ts)：`encodeFrame`／`decodeFrame` 以 `msgpackr` 保留原生 `Map`、回傳零拷貝 `TypedArray` 視圖（`view.buffer === 輸入 buffer`），並與 [apps/web/test/frame.test.ts](apps/web/test/frame.test.ts) 之跨語言 golden vectors 逐位元一致；100,000 三角形 6 組 `MeshData` `TypedArray` 往返延遲測試 `< 8 ms`。
3. **`craft-worker` 與 `craft-host` 子行程監理器**：
   - [native/crates/craft-worker/src/main.rs](native/crates/craft-worker/src/main.rs)：常駐 `KernelWorker` 透過 stdin/stdout `[u32 LE len][CraftFrame]` 執行 `init`、`setLocale`、`setBlobs`、`addBlob`、`echoBlobs`、`memoryProbe`、`allocateProbe`、`retainProbe`、`releaseProbe`。
   - [native/crates/craft-host/src/supervisor.rs](native/crates/craft-host/src/supervisor.rs)：雙引擎監理器 `Supervisor{worker_exe, heap_growth_limit, inner:Mutex<Inner>, _job:JobGuard}`；`invoke_with_blobs` 同步鏡像 `SessionState{locale, blobs}`；`hot_swap()` 於 Win32 `PrivateUsage` 成長超限時替換 `craft-worker.exe` 並回放 session blobs；`spawn_job` / `cancel_job` / `job_call` 以一次性子行程執行可取消 `JobApi`。
   - [native/crates/craft-host/src/job_object.rs](native/crates/craft-host/src/job_object.rs)：以 `JOBOBJECT_EXTENDED_LIMIT_INFORMATION`（class 9）設定 `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`，透過 `OpenProcess` 依 PID 指派子行程，確保 Tauri 主程式退出時 0 孤兒 `craft-worker.exe`。
   - [native/crates/craft-host/src/pipe_shm.rs](native/crates/craft-host/src/pipe_shm.rs)：新增 `call_with_blobs`（`call` 委派 `&[]`），讓請求 blobs 與 RPC 封包沿同一長度前綴管道送達 worker。
4. **Tauri v2 Raw Binary IPC**：
   - 新增 [apps/desktop/src-tauri/src/craft.rs](apps/desktop/src-tauri/src/craft.rs)：`CraftState` 掛載 `Supervisor`，提供 `craft_invoke`（`tauri::ipc::Request<'_>` + `InvokeBody::Raw` → `tauri::ipc::Response`）、`craft_job_spawn`、`craft_job_cancel`、`craft_job_call` 四個 raw binary 命令。
   - [apps/desktop/src-tauri/src/main.rs](apps/desktop/src-tauri/src/main.rs) 在 `setup` 註冊 `CraftState`，並於 `generate_handler!` 加入上述四個命令；[apps/desktop/src-tauri/Cargo.toml](apps/desktop/src-tauri/Cargo.toml) 加入 `craft-host`、`craft-protocol`、`rmpv` 路徑依賴。
5. **前端 `EngineTransport` 方法級雙引擎路由與 `store.ts` 接線**：
   - 新增 [apps/web/src/worker/transport.ts](apps/web/src/worker/transport.ts)：`EngineTransport` 依方法名稱與 `__TAURI_INTERNALS__.invoke` 是否存在，將 `init`、`setLocale`、`setBlobs`、`addBlob`、`echoBlobs` 路由至 `craft_invoke`（`encodeNativeArgs` 將 `setBlobs(Map)` 展開為 `[key, $blob(i), ...]`、`addBlob(sha, bytes)` 編為 `[sha, $blob(0)]`），其餘方法維持走 WASM worker；內建 `shadowVerify` 對照鉤子、`KernelCrash` 名稱保留與 `onCrash` 回呼。
   - [apps/web/src/state/store.ts](apps/web/src/state/store.ts)：`startWorker()` 改以 `EngineTransport` 包裝 `kernel.worker.ts`，`api` Proxy 改走 `transport.call`，`restartWorker()` 改呼叫 `transport.restart()`，`shutdown()` 改呼叫 `transport.terminate()`；`watchingForCrash`、`recycleIfHeapHigh`、`HEAP_GROWTH_LIMIT` 語意不變。

### 2. Go / No-Go 驗收結果
| 驗收項目 | 指令 | 結果 |
|---|---|---|
| `craft-protocol` 單元測試 | `cargo test -p craft-protocol` | 7 passed |
| `craft-worker` 單元測試 | `cargo test -p craft-worker` | 2 passed |
| `craft-host` 真行程整合測試 | `cargo test -p craft-host` | 3 passed（`start_and_echo_blobs_roundtrip`、`ephemeral_job_cancel_kills_the_process`、`high_water_hot_swap_replaces_the_process_with_real_memory`） |
| 真實 64 MiB 成長熱替換 | `high_water_hot_swap_replaces_the_process_with_real_memory` | 保留 80 MiB `retainProbe` 超過 64 MiB 門檻 → `recycled=true`、新 PID ≠ 舊 PID、繼任者記憶體回到基準附近、舊 PID < 1 秒內消失、`live_workers()==0` |
| 跨語言 golden vectors | `vitest run apps/web/test/frame.test.ts` | 5 passed（含 100k 三角形 6 `TypedArray` 位元一致往返與 `< 8 ms` 延遲） |
| `EngineTransport` 路由 | `vitest run apps/web/test/transport.test.ts` | 9 passed（fake Tauri raw IPC 回傳真實 `CraftFrame`，驗證 `init`/`setLocale`/`setBlobs`/`addBlob`/`echoBlobs` 參數與 blob 完整、非原生方法回退 WASM、`shadowVerify`、`KernelCrash` 錯誤傳遞） |
| 既有回歸 | `vitest run heap.test.ts tests/phase3/crash-no-swallow.test.ts tests/phase3/crash-real-trap.test.ts` | 3 + 4 + 6 passed |
| 桌面 crate 編譯 | `cargo check`（`apps/desktop/src-tauri`） | `Finished dev profile`，exit 0 |
| 全量守門 | `npm run prepush` | `typecheck` + `lint:rules` + `lint:deps` + `lint:i18n` + `lint:repo` 全綠 |

### 3. 自我紅隊對抗（[AGENTS.md](AGENTS.md) §2.1 紅隊四問）
1. **輸入破壞 (Input Corruption)**：`frame.rs` 與 `frame.ts` 對錯誤 `magic`、未知版本／flags、`meta_len`／`blob_count` 超限、截斷、尾端殘留、未對齊 offset、dtype 長度不匹配皆拋出顯式錯誤；`parse_locale` 僅接受 `zh-TW`／`en`，其他值回 `TypeError`。
2. **拓樸與幾何相交破壞 (Geometric Self-Intersection Defense)**：M1 為協議與行程監理層（無新增布林幾何），沿用 M0 `craft-kernel` 前置防禦；`hot_swap` 僅於無進行中請求時替換，避免舊新行程交錯寫入。
3. **依賴鏈完整性 (Dependency Graph Integrity)**：全鏈路 `craft-protocol frame.rs`／`rpc.rs` ↔ `apps/web/src/worker/frame.ts` ↔ `transport.ts` ↔ `apps/desktop/src-tauri/src/craft.rs` ↔ `main.rs` ↔ `craft-host` ↔ `craft-worker` 皆逐層接線並由跨語言 golden vectors 與 fake IPC 測試鎖定。
4. **規格真實性與零 Mock 原則 (Zero-Mock & Ground Truth)**：熱替換以 Win32 `PrivateUsage` 真實保留 80 MiB 觸發（非 mock），並先斷言 `base > 0`（AGENTS.md §3.1）；`EngineTransport` 測試之 native 端回傳真實 `CraftFrame` 編碼結果，並非假物件。

### 4. 同日更正：M1 尚未完成（計畫審查後）
本節標題與上方表格所呈現的「M1 完成」**過度宣告**，更正如下（完整清單見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §6）：
- 上表的測試全部是單元層或 WASM 路徑的證據。原生路徑**從未在真實 Tauri + WebView2 殼層執行**，沒有任何實機量測數據（代理指標，AGENTS.md §3.1）。
- `< 8 ms` 只量到 Node 內的純編解碼，未經 `WebView2 ↔ Tauri ↔ craft-worker`。
- 桌面模式下 `init`／`setLocale`／`setBlobs`／`addBlob` 只送原生，WASM worker 沒有被初始化；release CI 與 `beforeDevCommand` 都不隨附 `craft-worker.exe`。以此現況出貨，桌面版會在開機時失敗。
- `craft-host`：job 執行中無法取消（`job_call` 持 supervisor 全域鎖）、常駐 worker 崩潰後不重生（已死 channel 留在 `active`）、`setBlobs` 未鏡像到 session、熱替換在回覆前同步執行、每次呼叫多一趟 `memoryProbe`。
- `msgpackr@1.12.1` 把 `undefined` 編成 `d4 00 00`、把純物件解碼成 `Map`（線上位元組實測）；M1 的 golden vectors 未覆蓋。Rust 端對應的解碼行為尚未實測。
- 狀態改為「**實作落地、驗收未完成**」；收尾工作定義為 roadmap **M1b**（八項，阻斷 M2）。
- 同日修訂 roadmap：新增 §4 鐵律 4（完成的證據等級與失效安全）、§1.2 型別還原鐵律與雙寫語意、§2.3 熱替換流程修訂、M2 前置探針、M3 決策點、M4 規模事實與凍結協定、§5 風險 6～13、§6 審查修訂紀錄。

---

## 2026-12-19（晚）— Milestone 0（M0）完成：專案基準化、原生 OCCT V8_0_1 + oneTBB 工具鏈與三大垂直基準實證

### 1. 交付範圍與架構落地
1. **儲存庫與品質守門基準化**：
   - 初始化獨立 Git 儲存庫（`main`）、配置 `.git/hooks/pre-push`（`npm run setup:hooks`），擴充 [.gitignore](.gitignore) 忽略 `native/target/` 與 `native/.deps/`。
   - 更新 [scripts/check-repository.mjs](scripts/check-repository.mjs)、[scripts/check-anti-patterns.mjs](scripts/check-anti-patterns.mjs) 與 [tests/phase5/repository-maintenance.test.ts](tests/phase5/repository-maintenance.test.ts)，正式登記 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) 並納入 [native/Cargo.lock](native/Cargo.lock)（33 個鎖定 Rust 套件）衍生盤點。
   - 修正複製排除目錄遺留的兩處失效文件連結（[apps/mcp/README.md](apps/mcp/README.md) 與 [docs/adr/0265-fillet-across-c1-joints.md](docs/adr/0265-fillet-across-c1-joints.md)），通過全量 `npm run prepush`（`typecheck` + `lint:rules` + `lint:deps` + `lint:i18n` + `lint:repo`）。
2. **預編譯無頭 OCCT `V8_0_1` + oneTBB `2022.0.0` Windows MSVC SDK**：
   - 建立 [native/deps/deps-lock.json](native/deps/deps-lock.json)、[native/deps/build-occt.cmake](native/deps/build-occt.cmake) 與 [scripts/setup-native-deps.mjs](scripts/setup-native-deps.mjs)。
   - 嚴格釘選與現行 `libcascade@3.0.2` 同源之 OCCT `V8_0_1`（commit `b8f597c677811d1f9f4d8a97f5ae2825c0353a42`），以 MSVC `/MD`、`/fp:precise`、`/Z7`、`BUILD_RELEASE_DISABLE_EXCEPTIONS=OFF`、`USE_TBB=ON` 編譯無頭 Shared DLL SDK，封裝 SHA-256 驗證預編譯包（`3d29b0af7bd8bd1a255438f7e7c1b6294c9b94d25d91c3ade35abacd9b883dae`）；乾淨目錄解壓佈署實測僅需 **`3.06 秒`**。
3. **`craft-occt-sys` 與 `craft-kernel` 三層防禦實作**：
   - [native/crates/craft-occt-sys/include/occt_facade.h](native/crates/craft-occt-sys/include/occt_facade.h)：編譯期 `#if defined(_MSC_VER) && defined(_DEBUG)` `#error` 硬性阻斷 `/MDd` Debug CRT 混連。
   - [native/crates/craft-occt-sys/src/occt_facade.cpp](native/crates/craft-occt-sys/src/occt_facade.cpp)：啟動時執行 `OSD::SetSignal(false)` 禁止攔截 OS SEH 信號，並開啟全域 `BOPAlgo_Options::SetParallelMode(true)`；所有 FFI 入口皆以 `OCCT_GUARD` 攔截 `Standard_Failure`、`std::bad_alloc` 與輸入驗證例外，轉換為 POD `FfiStatus`；形狀跨呼叫採用 64-bit 世代索引 `ShapeSlot`（`generation << 32 | index`）。
   - [native/crates/craft-kernel/src/lib.rs](native/crates/craft-kernel/src/lib.rs) 與 [native/crates/craft-kernel/src/mem.rs](native/crates/craft-kernel/src/mem.rs)：封裝非 `Copy` RAII `ShapeHandle`（`Drop` 自動歸還並遞增世代號杜絕 ABA 誤用），以及讀取 Win32 `K32GetProcessMemoryInfo` `PROCESS_MEMORY_COUNTERS_EX::PrivateUsage` 的真實 OS 記憶體探針（含 32 MiB `VirtualAlloc`/`VirtualFree` 真值變化驗證）。

---

### 2. 三大垂直基準實測對照（同機 8 邏輯核心：Native `craft-kernel` vs Node `libcascade@3.0.2` WASM）

所有基準皆於同一台 Windows x64 主機（MSVC `14.50.35717` `/O2 /MD /fp:precise` vs Node + `libcascade@3.0.2` 單一獨立新 Heap，遵循 [AGENTS.md](AGENTS.md) §3.5）無競爭執行；測試程式碼見 [native/crates/craft-kernel/tests/m0_vertical_bench.rs](native/crates/craft-kernel/tests/m0_vertical_bench.rs)。

#### 2.1 效能與幾何真值總表

| 垂直基準項目 | WASM (`libcascade` V8_0_1) | Native (`craft-kernel` V8_0_1 + TBB) | Native / WASM 耗時比（加速倍率） | M0 門檻 | 雙端幾何真值相對誤差 |
|---|---:|---:|---:|---:|---:|
| **基準 1**：4 線 6 圈真實螺牙布林重建 × 20 次（單次公平 `Build()`） | `41,076.99 ms`（`2,053.85 ms/次`） | **`16,464.79 ms`**（**`823.24 ms/次`**） | **`40.08%`（`2.49x`）** | ≤ 60%（≥ 1.7x） | 體積 `< 1e-13`（`10,915.536252529` 完全相同；與封閉解析解 `10,915.536287223` 相差 `3.18e-9`）、自適應表面積 `< 1e-13`（`4,167.652804994` 完全相同）、拓樸 `120/294/176` 完全相同 |
| **基準 2**：5 份公開 STEP（含 220 實體 `sheet-press-assembly.step`）細網格化 `6,890,742` 三角形 × 10 輪 | `38,850.98 ms/輪`（純核心 `17,178.06 ms` + Embind 萃取 `21,672.92 ms`） | **`9,963.74 ms/輪`**（含完整緩衝區萃取；原生單執行緒對照 `18,029.36 ms/輪`） | **`25.65%`（`3.90x`）** | ≤ 35%（≥ 2.8x） | 5 份 STEP 體積、表面積與拓樸（總計 `224` 實體、`9,439` 面、`23,528` 邊、`14,678` 頂點）全部 **9 位小數逐位一致（`0` 誤差）** |
| **基準 3**：閉合週期 C2 樣條凸輪對 `Located(TopLoc_Location)` + `DistShapeShape`（2,000 / 12,720 格） | 2,000 格：`132,295.83 ms`；12,720 格：`835,183.86 ms`（`65.66 ms/格`） | 2,000 格：**`33,773.58 ms`**；12,720 格：**`215,158.40 ms`**（**`16.91 ms/格`**） | **`25.53%`（`3.92x`）** / **`25.76%`（`3.88x`）** | ≤ 60%（≥ 1.7x） | 樣條凸輪體積 `7,845.830558139`、自適應表面積 `2,425.425665593`、`d0`、`d999`、`d12719`、`sum2000` 皆 **12 位小數逐位一致**；`sum12720` 相對誤差 `7.65e-15` |

> **根因診斷附記**：初版基準 1 在兩端皆沿用 2 參數 `BRepAlgoAPI_Fuse(a, b)` 後又呼叫 `.Build()`，導致每次布林重複執行兩遍（與 `packages/kernel/src/kernel.ts:2238` 註解記載之陷阱一致），且 OCCT 預設 `BOPAlgo_Options::GetParallelMode() == false`。改用空建構子 + `SetRunParallel(true)` + 單次 `Build()`，並在 WASM 對照組同步移除重複 `Build()` 後，原生版以公平基準仍達 **`2.49x`** 加速。

#### 2.2 真實記憶體成長曲線（遵循 [AGENTS.md](AGENTS.md) §3.1 & §3.5，零代理指標）

- **基準 1（4 線 6 圈螺牙 B-spline 布林 × 20 次，`live_shapes() == 0`）**：
  - **WASM（`wasmMemory.buffer.byteLength`，全新實例）**：啟動 `128.00 MiB` → 第 5 次 `943.63 MiB` → 第 10 次 `1,648.00 MiB` → 第 20 次 **`3,312.50 MiB`**（淨成長 **`+3,184.50 MiB`**，斜率 **`+159.225 MiB/次`**，逼近 `wasm32` 4 GiB 位址上限）。
  - **Native（Win32 `PrivateUsage`）**：
    - TBB 8 執行緒平行布林：啟動 `5.68 MiB` → 第 10 次 `157.64 MiB` → 第 20 次 **`169.73 MiB`**（淨成長 **`+164.06 MiB`**，平均 **`+8.203 MiB/次`**，且第 10～20 次僅增加 `+12.09 MiB`，顯示各 TBB 執行緒之 OCCT `NCollection_IncAllocator` 池進入穩態重用）。
    - 單執行緒布林對照：啟動 `5.68 MiB` → 第 10 次 `102.20 MiB` → 第 20 次 **`97.43 MiB`**（淨成長 **`+91.75 MiB`**，`+4.587 MiB/次`）。
  - **架構結論**：原生 64-bit CRT 會回收大部分暫存頁，但 OCCT B-spline 布林內部分配器仍保留約 `92~164 MiB` 工作池（證實**絕不可宣稱 0 洩漏**，且 M1 的 `craft-worker` Warm-Standby 子行程熱替換設計完全必要，可在替換瞬間 100% 歸還 OS）。
- **基準 3（閉合樣條對 `Located` + `DistShapeShape` 12,720 格，`live_shapes() == 0`）**：
  - **Native（Win32 `PrivateUsage`）**：起點 `25.52 MiB` → 2,000 格 **`+0.66 MiB`** → 12,720 格 **`+1.14 MiB`**（平均 **`+0.000090 MiB/格`**；單執行緒順序對照於 12,720 格為 `+0.39 MiB`）。
  - **WASM（全新 128 MiB Heap）**：於 128 MiB 初始餘裕內吸收為 `+0.00 MiB`。

---

### 3. 自我紅隊對抗檢驗（[AGENTS.md](AGENTS.md) §2.1 紅隊四問）

1. **輸入破壞 (Input Corruption)**：
   - 已於 `occt_facade.cpp` 與單元測試 `exception_guard_traps_occt_standard_failure_and_bad_inputs_without_crash` 實測驗證：`dx = 0` 方塊、負半徑圓柱、半徑 `0` 與超大半徑（10 mm 方塊導 R50 圓角）觸發之 `Standard_ConstructionError` / `StdFail_NotDone`，以及 `located` / `sweep_located_distances` 傳入反射矩陣（`det < 0`）、非正交矩陣、`NaN`/`Inf` 皆立即顯式回傳 `Err(KernelError::InvalidInput | KernelError::OcctRefusal)`，**0 靜默篡改、0 行程崩潰**。
2. **拓樸與幾何相交破壞 (Geometric Self-Intersection Defense)**：
   - `make_thread_tool` 於呼叫任何 OCCT 掃出與布林前，強制檢查牙型軸向寬度 `z_max - z_min >= pitch - 1e-9 * scale`、徑向越軸 `r_min <= 1e-6 * scale` 與錐度掃出越軸，並於單元測試傳入 `width = 2.2 >= pitch = 2.0` 驗證前置攔截成功；同時修正基準牙型參數（`wb = 1.35, h = 0.75, flank = 30°`，牙頂寬 `0.484 mm > 0`）避免梯形自交領結化。
3. **依賴鏈完整性 (Dependency Graph Integrity)**：
   - M0 新增之原生依賴與路線圖文件皆已串接至 [scripts/setup-native-deps.mjs](scripts/setup-native-deps.mjs) → [native/deps/deps-lock.json](native/deps/deps-lock.json) → [native/crates/craft-occt-sys/build.rs](native/crates/craft-occt-sys/build.rs) → [scripts/check-repository.mjs](scripts/check-repository.mjs) → [docs/repository-inventory.md](docs/repository-inventory.md)，並驗證 Cargo `dev` 與 `release` 雙組態皆自動部署執行期 DLL 且無 `/MDd` ABI 衝突。
4. **規格真實性與零 Mock 原則 (Zero-Mock & Ground Truth)**：
   - 記憶體測試先以 `VirtualAlloc(MEM_COMMIT | MEM_RESERVE, 32 MiB)` 實證 `PrivateUsage` 精確觀測 `+32 MiB` 與 `VirtualFree` 歸還；螺牙體積同時比對螺旋掃掠封閉解析積分公式與同版 WASM 真值；`mass_props` 對體積與表面積同步啟用 `eps` 自適應高斯積分（修正閉合樣條非自適應表面積 5.86% 偏差）。

---

## 2026-12-19 — 專案初始化
- 自 `3D-Builder` 複製必要原始碼、測試套件、腳本與防禦規則至 `D:\Self-developed_Apps\3D-Craft`（已排除 `node_modules`、`out`、`logs`、`.screenshots`、`scratch`、`spikes` 等暫存與舊實驗檔）。
- 更新根專案名稱與 Tauri 桌面殼識別為 `3D-Craft`（[package.json](package.json)、[apps/desktop/src-tauri/tauri.conf.json](apps/desktop/src-tauri/tauri.conf.json)、[apps/desktop/src-tauri/Cargo.toml](apps/desktop/src-tauri/Cargo.toml)）。
- 確立**方案二（Rust + 原生 64-bit C++ OCCT 漸進式後端）**開發藍圖，詳見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md)。
