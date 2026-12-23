# 3D-Craft 工作階段交接 (handoff.md)

> 本文件為 `3D-Craft`（自 `3D-Builder` 獨立演進之 Rust + 原生 64-bit C++ OCCT 漸進式後端 CAD 系統）的跨工作階段交接入口。歷史 `3D-Builder` 階段交接請見 [交接歷史](docs/handoff-history.md)，完整演進藍圖請見 [3D-Craft 系統演進與開發計畫](docs/3d-craft-roadmap.md)，每日交付與量測紀錄請見 [DEV_LOG.md](DEV_LOG.md)。

---

## 0. 接手先讀：2026-12-21 上游同步與驗證狀態

> 下方第 1 節以後的「目前進度摘要」寫於 2026-12-20，未反映本節內容；兩者衝突時以本節與 `git log origin/main` 為準。

- **第一次上游同步已完成並推送**（`origin/main`，見 `git log`）：3D-Builder 與 3D-Craft 的分出點是上游 `ea1ec1a7`；帶進 `ea1ec1a7..87e7dfae` 中的 6 個程式提交，略過 5 個（兩個版本號提升、兩個發行紀錄、一則上游寫給 3D-Craft 的備忘）。**下一次同步從上游 `87e7dfae` 之後開始**；上游之後只多一個純文件提交 `332bd9b9`，不需帶進來。細節見 `DEV_LOG.md` 2026-12-21 第一次上游同步一節。
- **Schema 版號跟上游**：Part v98、Assembly v9、Drawing v51；3D-Craft 自己的 ADR 從 `1000` 起（裁決 Q13，細則見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) M4 規模節第 7 項，已新增「同步後的原生對照檢查」：同步動到 kernel／regen／protocol 時須跑原生對照測試；`tests/native-parity/` 目前只有 BinTools 探針，M4a 前須先建成方法級對照）。
- **本輪驗證結果（對象：同步後的程式，提交 `9d8bb06d`）**：
  1. `npm run prepush`（型別檢查與四項 lint）通過，推送時 hook 也通過，未使用 `--no-verify`。
  2. 完整 `npm run verify:ui`：**305／305 通過**。第一輪有 1 項失敗：`tests/e2e/phase3-worker-crash.js`。它在同步**之前**的 `0bf15fa` 也失敗，原因是 M1 把 worker 移到 `store.transport` 之後，腳本仍攔 `store.remote`／`store.worker`；已改成在 `transport.call` 注入故障、以 `store.transport.worker` 判斷 worker 是否被換掉，單獨重跑通過。
  3. GitHub `Repository integrity`：Windows、Ubuntu、macOS 三平台通過、`deploy-pages` 通過。macOS 第一次是 GitHub 沒分配到 runner（job 被取消、一步都沒跑），重跑後通過。`full-suite` 與 `section-offset-cost` 是**跳過**（不是通過），Native CI 也沒有被這次推送觸發。
  4. **完整 `npm test`：未完成判定。** 在同步工作樹對 `9d8bb06d` 啟動後，結果出來前已見 1 項紅燈：`tests/phase8/recognize-shared-blend-rebuild.test.ts` 的 window-rounds fuzz seed 88（「同樣指令、同樣實體、較少重建」，約 29 秒後失敗）。AGENTS.md 2026-11-26 記過這個種子在 CI 上會變動。**尚未判定是否由這次同步引入，也不得標為「既有」**（AGENTS.md §3.6）：接手後先單獨重跑該檔，再在同步前的 `0bf15fa` 乾淨 worktree 重跑同一檔，結果相同才算既有；否則追到引入它的提交並修掉。
- **2026-12-22 更新（取代上面第 4 項的待辦）**：seed 88 在 `3bb6c5f` 單檔、`0bf15fa` 單檔、`3bb6c5f` 完整 `npm test` 三次皆通過，**未能重現、根因未查明**，再出現時須保留完整失敗訊息再追。完整 `npm test`：7249 通過、1 失敗、30 跳過；失敗項 `packages/io/test/names.test.ts` 是改名提交 `a0aeaa2` 漏改測試，期望值已修正（單檔 4／4），修正後未重跑完整測試。詳見 `DEV_LOG.md` 2026-12-22。
- **2026-12-22 更新：M1 `< 8 ms` 已通過**（取代第 1、3 節「尚未取得數據／本機阻塞」的敘述）。共享緩衝區已接入產品（[ADR 1000](docs/adr/1000-shared-buffers-page-to-worker.md)），release 真實殼層 4.8 MB 往返中位數 5.3～5.5 ms（接入前 113～147 ms）。驗收指令 `node scripts/verify-shared-buffers.mjs`，需先開 dev server 並建好 release 殼層與 worker。殼層與 worker 已依使用者裁決退出 Windows 省電排程；WebView2 被強制省電時中位數 5.5～7.1 ms（達標），P95 8.1～9.4 ms。**原生路由 2026-12-22 起開啟**（使用者裁決）：只在桌面版生效，目前只有 `init`／`setLocale`／`setBlobs`／`addBlob` 雙寫（回傳 WASM 答案）與 `echoBlobs` 走原生，任何原生失敗即在本次執行退回 WASM 並提示一次。已在真實殼層（debug）確認原生啟用、呼叫成功、失敗會退回、關閉後無殘留 worker；M1 的高水位重啟與頁面端崩潰兩項 Go 仍未在真實殼層勾選。詳見 `DEV_LOG.md` 2026-12-22。
- **2026-12-22 完整回歸**：完整 `npm test`（2026-12-22，未提交時的本次程式碼，4 個 worker）：636 個測試檔全部通過，**7261 項通過、0 失敗、30 跳過**（跳過的不算通過）。以可接續的執行器 `node out/dashboard/run-tests.mjs` 執行（逐檔落盤，未納入版本庫）：前 3 個檔完成後刻意中斷再接續，其餘 633 個檔接續後約 57 分鐘跑完，期間程式碼指紋未變。
- **2026-12-22 本機三項紅燈的判定（未解決根因，不是程式退步）**：在**新建 worktree 並各自 `npm ci`** 的環境單獨重跑，`tests/phase8/recognize-multi-window-fuzz-1.test.ts` seed 18（體積誤差 1.683e-6）與 `recognize-multi-window-fuzz-2.test.ts` seed 78（3.981e-6）都超出 `RECOGNIZE_TOLERANCE = 1e-6`；數字在測試剛加入的 `104ab473`（2026-11-18）、同步前的 `0bf15fa`、同步後的 `9d8bb06d` **逐位相同**，所以沒有「開始失敗的提交」可追，也不是這次同步引入的。`recognize-shared-blend-rebuild` seed 88 在同樣環境於 `9d8bb06d` 失敗（「更少重建」），於 `0bf15fa` 失敗但訊息是「seed 88: no part」（兩邊失敗位置不同，未查）。**對照**：GitHub `full-suite`（Ubuntu，8 分片＋`section-offset-cost`）對 `ff750d10` 全部通過（run 51033705789；該 run 的 macOS 工作因 GitHub 沒分配到 runner 而取消，不是測試失敗）；上游 3D-Builder 的排程 `full-suite` 同樣全過；另一個工作階段在主資料夾的完整 `npm test` 也是 0 失敗（見上一條）。**尚未查明**：為何在新建 worktree 的 `npm ci` 環境失敗、而 CI 與主資料夾環境通過；我沒有比對兩邊 `node_modules`（例如 libcascade／planegcs 的實際版本與雜湊），也沒有把這歸因到 OS 或 CPU。接手若要在本機把完整測試跑到全綠而遇到這三項，先比對 `node_modules` 再追，不要放寬門檻（AGENTS.md §3.3），也不要標為「既有」略過（§3.6）。
- **2026-12-22 完整品牌更名已推送（`c94eea6a`）**：自 3D-Builder 側工作階段移交接手。MCP 啟動器改為 `apps/desktop/scripts/3d-craft-mcp.rs`（產出 `3d-craft-mcp.exe`），CLI 改為 `packages/cli/bin/3d-craft.mjs`（bin 名 `3d-craft`），其餘產品字串一併改名；上游網址與歷史紀錄保留 3D-Builder。依使用者裁決：`AGENTS.md` 只改標題；`windows-release-package.yml` 只改產物名稱（見第 3 節第 2 項）；`docs/archive/*`、`docs/adr/*`、`DEV_LOG.md` 舊條目等歷史紀錄，以及指上游本身的句子一律保留（約 235 處，改了會失真，也增加每週同步的衝突）。`packages/io/test/zip.test.ts` 期望 `hello 3D-Builder` 是正確的：夾具 `python-zipfile.zip` 是 CPython 寫的位元組，不得改寫。**驗證（皆對 `c94eea6a`）**：`prepush` 通過；本機 `apps`＋`packages` 177 檔全過；GitHub `Repository integrity` 三平台通過；手動觸發的 `full-suite` 8 分片＋`section-offset-cost` 全過（run 51047616298）；完整 `verify:ui` **305／305**；手動觸發的 Native CI 三平台通過（run 51067002247，macOS 第一次因 GitHub 沒分配到 runner 被取消，重跑後通過）。唯一未驗證：Windows 封裝 workflow（依 12-20 裁決暫緩，未觸發）。主資料夾另有兩個未追蹤檔 `decision-questionnaire.html`、`docs/next-decisions.html`，不屬本次更名，未提交。
- **接手後建議順序**：
  1. 資料通道與 stdout 已分開（2026-12-22，[ADR 1001](docs/adr/1001-worker-reply-channel.md)；OCCT 訊息改隨 `RpcResponse.messages` 傳回）。讀檔 job 的 AppContainer 降權與 `CraftFrame` fuzz 已完成（2026-12-22，[ADR 1002](docs/adr/1002-file-job-sandbox-and-fuzz.md)）；`native-fuzz.yml` 首跑成功（run 51079298829）。首次推送後 Native CI 在 Windows Server 上三項讀檔 job 測試失敗：容器內開不了 `NUL`，worker 在 init 前結束。已改為 worker 自己的管道加讀出丟棄的執行緒（`3517f7e6`），CI 上四項全過。`3517f7e6` 的 Native CI 三平台、Repository integrity 三平台、Native fuzz 全過；Repository integrity 的 Windows 一度在「Headless CAD protocol…」步驟超過 15 分鐘上限（平常 240～400 秒），重跑即過，該提交只改原生 worker 與文件；macOS 兩度沒分配到 runner，重跑後通過。桌面版原生路由已開啟（`4e7b3167`）。**2026-12-23 補強**：讀檔 job 不能啟動其他程式、有專用資料夾、記憶體超限會回報原因；讀檔方法只在容器內執行（新方法必須列入 `method::reads_files`）；`craft_job_call` 的 job 編號改放 `craft-job` 標頭；每晚另讀 2000 個損壞的 IGES 與 BinTools（`native-fuzz.yml` 的 `file-jobs`，2026-12-23 手動執行通過，run 51215364544）。M2 下一項是正式的 `probeIges`：它要用 `JobKind::ReadsFiles`，而且要先量降權後的啟動成本（中位數約 27～32 ms）是否還能達到 `< 40 ms`。（2026-12-23 查明：本機啟動要 109～132 ms，主因是 SentinelOne 與 ESET 檢查每個新行程。已改為預先啟動備用的讀檔 job：有備用時讀小型 IGES 中位數 9.9～12.0 ms；連續讀檔時補位來不及，仍約 109～122 ms。`probeIges` 接線時要在開啟檔案對話框時呼叫 `Supervisor::prepare_file_job`，目前還沒有呼叫端。）待辦「BinTools 隔離」（更正：常駐 worker 目前不解析 BinTools，只存放）與 Tauri capability／`csp: null` 尚未處理。
     **2026-12-23：`probeIges` 已接線**（桌面版，[ADR 1003](docs/adr/1003-native-iges-probe-on-trial.md)）：原生先試讀，重建失敗就自動撤回匯入。建置桌面版後要自行把新的 `native/target/release/craft-worker.exe` 複製到 `desktop.exe` 旁邊，否則新方法會被當成拒絕、悄悄退回 WASM。M2 接下來是 `readStepAssembly` 與 `motionSweep` 的距離計算。
     **2026-12-23：`readStepAssembly` 已接線**（桌面版，[ADR 1004](docs/adr/1004-native-step-assembly.md)）：原生計畫與 WASM 相同（22 個情況、116.5 MB／1951 個零件皆相同）；原生無法回答時由 WASM 讀。116.5 MB 的檔案 WASM 也讀得完（原生 32.3 s、WASM 39.6 s），roadmap「> 100 MB」那一項的前提沒有被證明，待使用者裁決。另發現兩個引擎共有的既有缺陷：整圈環面或球面上色時，零件檔的面顏色落錯面，同日已修（ADR 1004 第 6 節）。M2 剩 `motionSweep` 的距離計算。
     **2026-12-23：`motionSweep` 不在 M2 做，移到 M4**（[ADR 1005](docs/adr/1005-motion-sweep-native-deferred.md)，使用者裁決）：每一步的步長、退回與接觸停止都要用上一格的距離，不能整批送原生；每格只有一對、WASM 距離 1.9–3.7 ms，跟一次 IPC 往返（約 2 ms）差不多，逐格呼叫原生不會變快；重的樣條組件距離佔 99%，原生重算同一批距離也只快 1.58–1.77 倍，roadmap 的「≥ 4x」（來自 M0 跨影格多核吞吐量）照現行算法不成立；使用者已把 M4 的目標改為重型 60 步掃描 ≥ 1.5x（餘裕小，以多輪中位數判定，輕的零件不在範圍）。M2 的原生化到此為止；剩「> 100 MB」前提（ADR 1004）待使用者裁決。剖析探針 `tests/native-parity/motion-profile.probe.ts`。
  2. 其餘 M2 開工前提見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §7。
- **在其他電腦重現驗證的注意事項**：
  - `verify:ui` 預設佔用 `5391`、`9333`、`5393` 三個埠，若已有別的 dev server 佔用 `5391`，harness 會誤用它並讓一批腳本瞬間失敗卻仍以 exit 0 結束；用 `VERIFY_UI_ORIGIN`、`VERIFY_UI_DEBUG_PORT`、`VERIFY_UI_SAMPLES_PORT` 改用自己的埠，並確認結果行數是 305。
  - 在 worktree 裡不要搬動已 `npm ci` 的資料夾：`node_modules/@3db/*` 的連結存絕對路徑，搬動後會解析到別的目錄，型別檢查會出現兩份不同的 `Kernel`。需要搬動就重建連結，或重新 `npm ci`。
  - `git push` 前 hook 會檢查**整個工作樹**，不是只檢查要推送的提交；工作樹有別的未提交修改時，用乾淨的 worktree 推送。

---

## 1. 目前進度摘要（2026-12-20）

- **已完成里程碑**：**Milestone 0（M0）**；**Milestone 1（M1）** 實作與 M1b 修正已完成，Native CI 已於 GitHub 實測全綠（run `50586653492`；手動 `run_bench=true` 的 run `50587978221` 之 Windows 測試、三平台 `cargo check` 與 `m0-bench` 皆 success——`m0-bench` 1 passed，測試 698.80s，debug profile，數字見 `DEV_LOG.md`）；**驗收僅餘真實殼層 E2E 量測**（本機 Tauri/tao 事件迴圈阻塞，由使用者在其桌面或另一台實機執行）。**M2 day-1 `BinTools` 跨引擎互通探針已實測通過**（6/6 樣本，體積／表面積差 `0`、質心最大差 `4.72e-18` mm，三角網格與拓樸計數全同），M2 可依 `BinTools` 路徑開工。**Windows release package 依使用者 2026-12-20 指示暫緩，待專案完成後再按需求處理。**
- **Milestone 1（M1）＋ M1b — `CraftFrame` 二進位協議、`EngineTransport` 與子行程監理器**：
  1. **協議 crate**：[native/crates/craft-protocol/src/frame.rs](native/crates/craft-protocol/src/frame.rs) 與 [native/crates/craft-protocol/src/rpc.rs](native/crates/craft-protocol/src/rpc.rs)：`CraftFrame` 編解碼（`3DCF` + Blob Table + MessagePack + 8-byte 對齊）、`$map`／`$undefined` 哨兵還原、`RpcError{name,message,code,params}`、`RpcProgress`；11 項單元測試全綠。
  2. **前端 `frame.ts`／`transport.ts`／`store.ts`**：[apps/web/src/worker/frame.ts](apps/web/src/worker/frame.ts) 型別還原鐵律與跨語言黃金向量（[apps/web/test/frame.test.ts](apps/web/test/frame.test.ts) 8 passed）；[apps/web/src/worker/transport.ts](apps/web/src/worker/transport.ts) 原生路由**預設關閉**、原生失敗即退回 WASM 並只回報一次、`init`/`setLocale`/`setBlobs`/`addBlob` 真正雙寫（回傳以 WASM 為準）、回應 id 比對與結構化錯誤還原（[apps/web/test/transport.test.ts](apps/web/test/transport.test.ts) 12 passed）；[apps/web/src/state/store.ts](apps/web/src/state/store.ts) 已改接。
  3. **子行程監理器**：[native/crates/craft-worker/src/main.rs](native/crates/craft-worker/src/main.rs)、[native/crates/craft-host/src/supervisor.rs](native/crates/craft-host/src/supervisor.rs)、[native/crates/craft-host/src/pipe_shm.rs](native/crates/craft-host/src/pipe_shm.rs)、[native/crates/craft-host/src/job_object.rs](native/crates/craft-host/src/job_object.rs)：常駐 worker 平時即有預熱待命行程、回覆後背景熱替換（真實 B-spline 布林驅動）、session 鏡像與回放、替換預算、崩潰復活、常駐取消命令 `craft_worker_cancel`、job channel 獨立（執行中可取消）、`FLAG_PROGRESS` 進度框多工、大框平行寫入；`craft-worker` 5 項 + `craft-host` 14 項整合測試全綠。
  4. **Tauri v2 Raw Binary IPC**：[apps/desktop/src-tauri/src/craft.rs](apps/desktop/src-tauri/src/craft.rs) 與 [apps/desktop/src-tauri/src/main.rs](apps/desktop/src-tauri/src/main.rs) 註冊 `craft_invoke`、`craft_worker_cancel`、`craft_job_spawn`、`craft_job_cancel`、`craft_job_call`，進度框轉為 `craft://progress` 事件；桌面 crate `cargo check` 通過。
  5. **桌面接線與原生 CI**：新增 [apps/desktop/scripts/stage-native.mjs](apps/desktop/scripts/stage-native.mjs)（dev 與 release staging，worker + 46 個 DLL）、[.github/workflows/native-ci.yml](.github/workflows/native-ci.yml)（Windows fmt/clippy/test、三平台 `cargo check`、排程 `m0-bench`）；release workflow 新增安裝後 worker 啟動檢查。
  6. **量測**：release worker spawn+init 中位數 **23.49 ms**（P95 25.41 ms）、1 MiB `echoBlobs` 管道往返 **1.74 ms**（P95 4.08 ms）（`native/crates/craft-host/examples/spawn_cost.rs`）；真實殼層 E2E 腳本 [scripts/measure-desktop-e2e.mjs](scripts/measure-desktop-e2e.mjs) 就緒，但本機 `desktop.exe` 卡在 Tauri/tao 事件迴圈啟動（`app.run()` 後沒有任何 `RunEvent`、`setup` 從未執行、無 renderer 行程；以最小 Tauri 示範程式重現，與 M1b 程式碼無關），**數據尚未取得，依使用者裁決改由使用者在可啟動桌面殼層的實機執行**（指令見 §3）。
  7. **驗收狀態（必讀）**：
     - 真實 WebView2 往返延遲（`< 8 ms` 門檻）尚未量到，詳見 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M1b 與 §6「M1b 執行結果與裁決紀錄」。
     - Native CI 已於 GitHub 實測綠燈：run `50586653492`（Windows job 1m29s；還原 `occt-deps-*` 快取後 provisioning 1s；`craft-host` 14 + `craft-protocol` 11 + `craft-worker` 5 tests passed；三平台 `cargo check` 通過；`m0-bench` 依事件條件 skipped）；手動 `run_bench=true` 的 run `50587978221`（同 commit `632e088`）之 `windows-format-lint-test` 1m51s success、三平台 `cross-platform-check` success，`m0-bench` 執行結果見 `DEV_LOG.md` 2026-12-20（M2 day-1 探針與 CI 實測）。先前已修正並驗證的三個 CI 根因：Cargo 1.100 測試執行檔位於 `target/<profile>/build/<pkg>/<hash>/out/` 導致 `worker_path()` 找錯位置；`actions/cache@v4` 在 job 失敗時不保存 OCCT source build（已拆成 restore／save，並在 provisioning 後立即保存）；Cargo 1.100 的 build script `OUT_DIR` 多一層導致 `build.rs` 的固定深度把 OCCT DLL 部署到 `target/<profile>/build` 而非 `target/<profile>`（已由 `profile_dir_from_out_dir()` 修正並加佈局測試）。完整紀錄見 `DEV_LOG.md` 2026-12-20（CI 修正）。
     - **Windows release package**：依使用者 2026-12-20 指示暫緩至專案完成後再按需求處理；僅先前提交對齊了快取步驟，完整封裝流程未啟動或驗收，舊 `3D-Builder` 安裝檔／安裝目錄與前版 Release 假設留待屆時一併更新。
     **真實殼層 E2E 數據前不得宣稱 M1 驗收完成；原生路由維持預設關閉（裁決 Q1）。**
  8. **2026-12-20 審查當時的缺口（已於 M1b 修正）**：桌面模式只送原生未雙寫、release CI 不隨附 worker、job 執行中不能取消、常駐 worker 崩潰不重生、`msgpackr` 型別值域流失、`< 8 ms` 僅 Node 編解碼等，完整清單見 roadmap §6。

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

## 3. 下一階段任務：補完 M1 驗收（僅剩真實殼層量測），再進入 Milestone 2（M2）

**第一步（M1 驗收收尾）**：M1b 八項中第 1～5、7、8 項已完成並有測試證據，Native CI 已於 run `50586653492` 與 run `50587978221` 實測綠燈（見 [DEV_LOG.md](DEV_LOG.md) 2026-12-20）。剩下：
1. **真實殼層 E2E 量測（本機阻塞，改由使用者在實機執行）**：在一台桌面殼層能正常啟動的實機上依序執行：
   1. `npm run build -w @3db/web`
   2. `node apps/desktop/scripts/stage-native.mjs --dev`
   3. 建置 debug `desktop.exe`（Tauri dev/debug 流程）
   4. 啟動 Vite dev server（`http://127.0.0.1:5391`）
   5. `npm run measure:desktop-e2e -- --n 200 --warmup 10`（腳本：[scripts/measure-desktop-e2e.mjs](scripts/measure-desktop-e2e.mjs)，輸出 `out/e2e-desktop.json`）

   把中位數與 P95 寫入 `DEV_LOG.md`，和 `< 8 ms` 門檻比較（未達標時依數據決定是否共用記憶體，不以 Node／管道代理數據宣稱達標）。本機目前 `desktop.exe` 卡在 **Tauri/tao 事件迴圈啟動**（`app.run()` 後連 `Ready` 都沒有、`setup` 從未執行、無 renderer 行程；以不含 M1b 程式碼的最小 Tauri 示範程式重現），需在可啟動桌面殼層的實機執行或釐清此環境問題。完整診斷見 `DEV_LOG.md` 2026-12-20 M1b 第 4 節。
2. **Windows release package（暫緩）**：依使用者 2026-12-20 指示，待專案完成後再按需求處理；2026-12-22 品牌更名依使用者裁決**只改了產物名稱**（安裝檔 `3D-Craft_<版本>_x64-setup.exe`、啟動器 `3d-craft-mcp.exe`）；安裝目錄 `%LOCALAPPDATA%\3D-Builder` 與前版升級測試（舊安裝檔名 `3D-Builder_…`、「沿用既有安裝路徑」）**未改**，因此第 141 行目前是 `3D-Builder/3d-craft-mcp.exe` 這種新舊混合路徑，且新安裝檔預設裝到 `%LOCALAPPDATA%\3D-Craft`，識別碼也已是 `app.3dcraft.desktop`，升級前提可能已不成立。屆時須一併重新設計安裝目錄與升級路徑、完成發行驗收，並手動觸發一次此 workflow；本階段不執行，也未觸發驗證。

**開工 M2 前先讀（2026-12-21 第二輪計畫審查）**：[docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §7。兩項 M2 硬性前提：worker 的資料通道必須與 stdout 分離（OCCT 預設把訊息寫到 `std::cout`，讀檔器一出警告就會破壞資料框）；讀不可信檔案的 worker 必須降權並加 fuzz。三項已於 2026-12-21 由使用者裁決：**Q11** M2 只原生化 `probeIges`、`readStepAssembly` 與 `motionSweep` 的距離計算（姿態仍由 TS 求解），`recognizeFeatures` 移到 M4b 之後，PlaneGCS 移到 M4a；**Q12** M4a 開工前做 1 週的「同行程 TS 引擎 + N-API 核心」探針，結果出來再由使用者定 M4 路線；**Q13** 3D-Builder 照常開發、3D-Craft 每週同步，M4a 起上游只收修正，Schema 版號跟上游，3D-Craft 自有 ADR 從 `1000` 起。**M2 開工前的順序**：(1) ~~第一次上游同步~~ **2026-12-21 完成**（分出點 `ea1ec1a7`，帶進 6 個程式提交、Schema 升到 98；下次從上游 `87e7dfae` 之後開始，見 `DEV_LOG.md` 同日）；(2) ~~stdout 通道分離~~ **2026-12-22 完成**（ADR 1001）；(3) 讀檔 worker 降權與 fuzz；(4) 確認 `sweepAssemblyMotion` 的姿態不依賴逐格碰撞結果。

**第二步：Milestone 2（M2）— 第一批高 ROI 原生化（`ProbeApi`、`JobApi` 與大型 STEP 組件解析）**，依 roadmap §4 M2 規格。**day-1 `BinTools` 跨引擎互通探針已於 2026-12-20 實測通過**：6 個含三角網格、環面圓角、B-spline 面、布林縫合面與 `seamless` 分割面的樣本做三跳往返，體積／表面積最大差 `0`、質心最大差 `4.72e-18` mm、拓樸與網格計數全同（詳 `DEV_LOG.md` 2026-12-20 M2 探針節）。**Q6 的 STEP 改道不觸發**，`motionSweep` 維持 `BinTools::Read` 記憶體進件。其餘已定裁決：M4 時程待實測重估並於 M4b 結束決策（Q7）；Web 版功能凍結只修 bug（Q8）；原生路由維持預設關閉，待 M1 真實 E2E 通過後再開（Q1）。
**未提交的 M2 day-1 探針程式碼（僅文件已提交，程式等待使用者指示）**：本輪依授權只提交 `docs/3d-craft-roadmap.md`、`DEV_LOG.md`、`handoff.md`。工作樹仍有未提交變更：`native/crates/craft-occt-sys/include/occt_facade.h`、`native/crates/craft-occt-sys/src/occt_facade.cpp`、`native/crates/craft-occt-sys/src/lib.rs`、`native/crates/craft-kernel/src/lib.rs`（`BinTools` FFI、`shape_to_bytes`／`shape_from_bytes`／`triangulation_counts`）、新增 `native/crates/craft-kernel/examples/bintools_probe.rs`、`native/crates/craft-kernel/tests/bintools_roundtrip.rs`、`tests/native-parity/bintools-interop.probe.ts`、`tests/native-parity/vitest.probe.config.ts`，以及未追蹤的 `docs/next-decisions.html`。當地驗證：`cargo test -p craft-kernel --lib` 4 passed、`cargo test -p craft-kernel --test bintools_roundtrip` 1 passed、`cargo clippy -p craft-occt-sys -p craft-kernel --all-targets -- -D warnings` exit 0、`cargo fmt --check` exit 0、探針 `npx vitest run --config tests/native-parity/vitest.probe.config.ts` 1 passed（3.45 秒），探針輸出於 `out/bintools-probe.json`。下一工作階段應先詢問使用者是否提交這些程式碼，勿自行併入其他提交。

1. **`ProbeApi.probeIges`**：於 Ephemeral `craft-worker` 透過記憶體串流執行 `IGESControl_Reader` + `repairImport`，逾時由 `craft-host` 直接 OS kill。
2. ~~**`JobApi.motionSweep`**~~（2026-12-23 移到 M4，ADR 1005）：以 `BinTools::Read` 從 `MotionPartData.shape` 載入各零件，逐格位姿一律使用 `Located(TopLoc_Location)` 共用 `TShape`（AABB 粗篩 + `BRepExtrema_DistShapeShape` 為主，`BRepAlgoAPI_Common` 僅在確有接觸且需干涉體積時觸發），並以 `rayon` 平行化、經 Tauri Event 回報 `progress(value)`。
3. **`KernelApi.readStepAssembly`**：原生 64-bit `STEPCAFControl_Reader` 解析大型組件樹、產品名稱轉碼（Big5／Windows-1252 舊檔相容）、sRGB 色彩與非剛體變換攔截。
4. **`JobApi.recognizeFeatures`**：移植匯入實體特徵辨識與近似重建管線（含 `approximateSplines` 與 `BudgetError` 守門）。
5. **Go / No-Go**：WASM 與 Native 雙跑黃金對照 100% 一致（最小間隙距離誤差 ≤ `1e-6` mm）；`probeIges` 冷啟探測 < 40 ms、60 影格樣條 `motionSweep` 加速 ≥ 4x；> 100 MB STEP 無崩潰解析且每次 Job 結束後 `PrivateUsage` 淨增長 < 2 MiB。

---

## 4. 強制防禦提醒（必讀）

- 嚴格遵守 [AGENTS.md](AGENTS.md) 全量紅隊與零代理指標規範：
  - 原生記憶體守門一律以 `craft_kernel::mem::process_memory()`（`PrivateUsage`）且 `initial > 0` 為準，不得以 `live_shapes() == 0` 宣稱無底層記憶體滯留。
  - 文件內 Markdown 連結僅能指向已納入 Git 版本庫追蹤之檔案（`native/target/`、`native/.deps/`、`out/` 等一律使用行內反引號）。
