# 3D-Craft 工作階段交接 (handoff.md)

> 本文件為 `3D-Craft`（自 `3D-Builder` 獨立演進之 Rust + 原生 64-bit C++ OCCT 漸進式後端 CAD 系統）的跨工作階段交接入口。歷史 `3D-Builder` 階段交接請見 [交接歷史](docs/handoff-history.md)，完整演進藍圖請見 [3D-Craft 系統演進與開發計畫](docs/3d-craft-roadmap.md)，每日交付與量測紀錄請見 [DEV_LOG.md](DEV_LOG.md)。

---

## 1. 目前進度摘要（2026-12-20）

- **已完成里程碑**：**Milestone 0（M0）** 與 **Milestone 1（M1）**。
- **Milestone 1（M1）— `CraftFrame` 二進位協議、`EngineTransport` 與子行程監理器（程式碼已落地；驗收未完成，見下方第 7 點）**：
  1. **協議 crate**：[native/crates/craft-protocol/src/frame.rs](native/crates/craft-protocol/src/frame.rs) 與 [native/crates/craft-protocol/src/rpc.rs](native/crates/craft-protocol/src/rpc.rs) 實作 `CraftFrame` 編解碼（`3DCF` + Blob Table + MessagePack + 8-byte 對齊）與 `RpcRequest`／`RpcResponse` 封包，7 項單元測試全綠。
  2. **前端 `frame.ts`**：[apps/web/src/worker/frame.ts](apps/web/src/worker/frame.ts) 保留原生 `Map` 與零拷貝 `TypedArray` 視圖，通過跨語言 golden vectors 與 100k 三角形 6 `TypedArray` 位元一致往返且 `< 8 ms` 延遲測試（[apps/web/test/frame.test.ts](apps/web/test/frame.test.ts) 5 passed）。
  3. **子行程監理器**：[native/crates/craft-worker/src/main.rs](native/crates/craft-worker/src/main.rs)、[native/crates/craft-host/src/supervisor.rs](native/crates/craft-host/src/supervisor.rs)、[native/crates/craft-host/src/job_object.rs](native/crates/craft-host/src/job_object.rs)、[native/crates/craft-host/src/pipe_shm.rs](native/crates/craft-host/src/pipe_shm.rs)：實作 Warm-Standby 熱替換（真實 64 MiB 門檻、80 MiB `retainProbe` 觸發、舊 PID < 1 秒消失）、一次性可取消 worker、Windows Job Object `KILL_ON_JOB_CLOSE` 孤兒防禦（3 項整合測試 passed）。
  4. **Tauri v2 Raw Binary IPC**：[apps/desktop/src-tauri/src/craft.rs](apps/desktop/src-tauri/src/craft.rs) 與 [apps/desktop/src-tauri/src/main.rs](apps/desktop/src-tauri/src/main.rs) 註冊 `craft_invoke`（`InvokeBody::Raw` → `tauri::ipc::Response`）、`craft_job_spawn`、`craft_job_cancel`、`craft_job_call`；桌面 crate `cargo check` 通過。
  5. **前端 `EngineTransport`**：[apps/web/src/worker/transport.ts](apps/web/src/worker/transport.ts) 方法級雙引擎路由（`init`/`setLocale`/`setBlobs`/`addBlob`/`echoBlobs` 走原生，其餘走 WASM；含 `shadowVerify` 對照鉤子），[apps/web/src/state/store.ts](apps/web/src/state/store.ts) 的 `startWorker`／`restartWorker`／`shutdown` 已改接 `EngineTransport` 並保留 `watchingForCrash`／`recycleIfHeapHigh` 語意（[apps/web/test/transport.test.ts](apps/web/test/transport.test.ts) 9 passed）。
  6. **回歸與守門**：`heap.test.ts`、`tests/phase3/crash-no-swallow.test.ts`、`tests/phase3/crash-real-trap.test.ts` 全數通過；`npm run prepush` 全綠。
  7. **2026-12-20 審查結論（必讀）**：**M1 尚未完成。** 上述測試全是單元層或 WASM 路徑的證據；原生路徑從未在真實桌面殼層（Tauri + WebView2 + 實機 `craft-worker.exe`）執行過，也沒有任何實機量測。已在現有程式碼中實際找到的缺口：
     - 桌面模式下 `init`／`setLocale`／`setBlobs`／`addBlob` 只送原生，WASM worker 沒有被初始化；release CI 與 `beforeDevCommand` 都不隨附 `craft-worker.exe`。以此現況出貨，桌面版會在開機時失敗。
     - `craft-host`：job 執行中無法取消（`job_call` 持 supervisor 全域鎖，`cancel_job` 拿不到鎖）、常駐 worker 崩潰後不會重生、`setBlobs` 未鏡像到 session、熱替換會阻塞當次回覆。
     - `msgpackr` 把 `undefined` 編成 `d4 00 00`、把純物件解碼成 `Map`（線上位元組實測）；M1 的 golden vectors 未覆蓋。
     - `< 8 ms` 只量到 Node 內的純編解碼，未經全鏈路（代理指標，AGENTS.md §3.1）。
     - 完整清單與修訂見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §6；收尾工作定義為同檔 **M1b**（八項）。**M1b 完成前，不得宣稱 M1 完成，也不得推送會讓桌面版預設走原生路徑的變更。**

- **已完成里程碑（前段）**：**Milestone 0（M0）— 專案基準化、原生工具鏈打通與垂直效能實證**（6 項 Go / No-Go 指標全數通過，詳見 [DEV_LOG.md](DEV_LOG.md) 與 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M0）。
  1. **儲存庫基準與品質門檻**：`npm ci`、`npm run setup:hooks`、`npm run docs:sync`、`npm run prepush`（`typecheck` + `lint:rules` + `lint:deps` + `lint:i18n` + `lint:repo`）全綠。
  2. **預編譯無頭 OCCT `V8_0_1` + oneTBB `2022.0.0` SDK**：鎖定上游 commit `b8f597c677811d1f9f4d8a97f5ae2825c0353a42`（與 `libcascade@3.0.2` 完全同源），透過 [scripts/setup-native-deps.mjs](scripts/setup-native-deps.mjs) 與 [native/deps/deps-lock.json](native/deps/deps-lock.json) 進行 SHA-256 驗證佈署（預編譯包解壓約 `3.06 秒`，亦支援 `--build-from-source` 自源碼重編）。
  3. **原生核心 Crate 落地**：
     - [native/crates/craft-occt-sys/Cargo.toml](native/crates/craft-occt-sys/Cargo.toml)：`cxx` + CMake `RelWithDebInfo`（強制 `/MD`、`/fp:precise`、`/Z7`，編譯期 `#error` 阻斷 `_DEBUG`/`/MDd`），啟用 `OSD::SetSignal(false)`、`BOPAlgo_Options::SetParallelMode(true)`、`OCCT_GUARD` 三層例外攔截與 64-bit 世代 `ShapeSlot` 註冊表。
     - [native/crates/craft-kernel/Cargo.toml](native/crates/craft-kernel/Cargo.toml)：非 `Copy` RAII `ShapeHandle`、Win32 `PrivateUsage` 真實 OS 記憶體探針（含 32 MiB `VirtualAlloc`/`VirtualFree` 真值測試）、多核 `sweep_located_distances` 與三大垂直基準測試 [native/crates/craft-kernel/tests/m0_vertical_bench.rs](native/crates/craft-kernel/tests/m0_vertical_bench.rs)。
  4. **三大垂直基準實測結果（同機對照 WASM `libcascade@3.0.2`）**：
     - **基準 1（4 線 6 圈螺牙布林 × 20）**：耗時為 WASM 之 **`40.08%`（`2.49x` 加速）**；體積與自適應表面積相對誤差 **`< 1e-13`**；Win32 `PrivateUsage` 成長 **`+164.06 MiB`**（對照 WASM 線性記憶體暴增 **`+3,184.50 MiB`**，相差 **19.4 倍**）。
     - **基準 2（5 份公開 STEP + TBB 平行細網格化 `6.89M` 三角形 × 10 輪）**：耗時為 WASM 之 **`25.65%`（`3.90x` 加速）**；5 份 STEP 體積、表面積與拓樸計數 **9 位小數完全一致**。
     - **基準 3（閉合樣條凸輪對 `Located` + `DistShapeShape` 2,000 / 12,720 格）**：耗時為 WASM 之 **`25.53%`（`3.92x`）** / **`25.76%`（`3.88x` 加速）**；距離總和相對誤差 **`7.65e-15`**；12,720 格 `PrivateUsage` 僅 **`+1.14 MiB`**。

---

## 2. 本機原生環境建置與驗證指令

1. **準備／驗證預編譯 OCCT `V8_0_1` SDK**：
   ```powershell
   node scripts/setup-native-deps.mjs
   ```
2. **執行原生單元測試（快速驗證，`< 10 秒`）**：
   ```powershell
   cmd.exe /d /c '"C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul && cargo test --manifest-path native/Cargo.toml --lib'
   ```
3. **執行完整三大垂直基準測試（Release 組態，約 `6.5 分鐘`）**：
   ```powershell
   cmd.exe /d /c '"C:\Program Files (x86)\Microsoft Visual Studio\18\BuildTools\VC\Auxiliary\Build\vcvars64.bat" >nul && cargo test --manifest-path native/Cargo.toml --release -- --nocapture'
   ```
4. **推送前儲存庫全量守門**：
   ```powershell
   npm run docs:sync
   npm run prepush
   ```

> **Windows 工具鏈注意事項**：
> - 本機全域 Python `Scripts\cmake.exe` 為失效 shim，`scripts/setup-native-deps.mjs` 與 `craft-occt-sys/build.rs` 已自動偵測並切換至 `native/.deps/tools/` 內建之可攜式 CMake `3.31.6` + Ninja `1.12.1`。
> - MSVC 編譯統一採用 `CMP0141=NEW` 與 `Embedded`（`/Z7`）除錯資訊格式，避免沙盒或平行建置時 `mspdbsrv.exe` RPC 失敗（`C1902`）。

---

## 3. 下一階段任務：先完成 M1b 收尾，再進入 Milestone 2（M2）

**第一步（阻斷）：M1b 收尾債務**，依 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 **M1b** 八項依序完成：
1. **失效安全**：原生不可用即全程退回 WASM；`init`／`setLocale`／`setBlobs`／`addBlob` 改為真正的雙寫（回傳值以 WASM 為準）。
2. **型別還原鐵律**（roadmap §1.2）：`Map` 可辨識、`undefined` 明確化、數值取值、值域黃金向量。
3. **`craft-host` 修正**：job 執行中可取消、常駐 worker 崩潰重生、`setBlobs`／`retainParts` 鏡像、記憶體探針隨回應附帶、回覆後才替換、常駐 worker 取消命令。
4. **協定補強**：回應 id 比對、結構化錯誤 `code`／`params`、`FLAG_PROGRESS` 多工規格、大框管線不得死鎖。
5. **桌面接線**：`craft-worker.exe` 與 DLL 隨 `tauri dev`／`tauri build`／NSIS／release CI 一起部署與驗證。
6. **真實殼層 E2E 量測**：實機 WebView2 往返延遲（N ≥ 200，中位數與 P95）寫入 `DEV_LOG.md`。
7. **原生測試進 CI**：`native-ci.yml`、三平台 `cargo check`、`m0_vertical_bench` 改為明確開啟。
8. **補齊 M1 Go/No-Go**：真實 B-spline 驅動熱替換、崩潰注入、執行中取消、孤兒行程為 0。

**第二步：Milestone 2（M2）— 第一批高 ROI 原生化（`ProbeApi`、`JobApi` 與大型 STEP 組件解析）**，依 roadmap §4 M2 規格，並先完成該節「M2 前置探針與硬性前提」（第 1 天的 `BinTools` 跨引擎互通探針、Node → 原生測試驅動、錯誤 `code` 契約、平行確定性規則）：

1. **`ProbeApi.probeIges`**：於 Ephemeral `craft-worker` 透過記憶體串流執行 `IGESControl_Reader` + `repairImport`，逾時由 `craft-host` 直接 OS kill。
2. **`JobApi.motionSweep`**：以 `BinTools::Read` 從 `MotionPartData.shape` 載入各零件，逐格位姿一律使用 `Located(TopLoc_Location)` 共用 `TShape`（AABB 粗篩 + `BRepExtrema_DistShapeShape` 為主，`BRepAlgoAPI_Common` 僅在確有接觸且需干涉體積時觸發），並以 `rayon` 平行化、經 Tauri Event 回報 `progress(value)`。
3. **`KernelApi.readStepAssembly`**：原生 64-bit `STEPCAFControl_Reader` 解析大型組件樹、產品名稱轉碼（Big5／Windows-1252 舊檔相容）、sRGB 色彩與非剛體變換攔截。
4. **`JobApi.recognizeFeatures`**：移植匯入實體特徵辨識與近似重建管線（含 `approximateSplines` 與 `BudgetError` 守門）。
5. **Go / No-Go**：WASM 與 Native 雙跑黃金對照 100% 一致（最小間隙距離誤差 ≤ `1e-6` mm）；`probeIges` 冷啟探測 < 40 ms、60 影格樣條 `motionSweep` 加速 ≥ 4x；> 100 MB STEP 無崩潰解析且每次 Job 結束後 `PrivateUsage` 淨增長 < 2 MiB。

---

## 4. 強制防禦提醒（必讀）

- 嚴格遵守 [AGENTS.md](AGENTS.md) 全量紅隊與零代理指標規範：
  - 原生記憶體守門一律以 `craft_kernel::mem::process_memory()`（`PrivateUsage`）且 `initial > 0` 為準，不得以 `live_shapes() == 0` 宣稱無底層記憶體滯留。
  - 文件內 Markdown 連結僅能指向已納入 Git 版本庫追蹤之檔案（`native/target/`、`native/.deps/`、`out/` 等一律使用行內反引號）。
