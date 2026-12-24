# ADR 1002：讀檔 job 的 AppContainer 降權與 CraftFrame fuzz

日期：2026-12-22。狀態：**已實作**。原生路由仍預設關閉（裁決 Q1）；正式的 `probeIges`、`readStepAssembly` 尚未實作。

## 1. 背景

路線圖 §M2「不可信檔案的隔離」是 M2 的硬性前提。WASM 版在瀏覽器沙盒裡解析 STEP／IGES／STL；搬到原生之後，同一段 OCCT 解析程式以使用者的完整權限執行，讀檔器若有記憶體損毀缺陷，影響就從「分頁崩潰」變成「可在使用者帳號下執行程式」（風險 15）。

路線圖原文要求 restricted token 或 AppContainer，「至少 Low integrity」，並要求 worker「讀不到使用者檔案系統」。查證後這兩句互相矛盾：**Low integrity 只擋寫入，不擋讀取**。Windows 的強制完整性預設是 no-write-up，Low 的行程仍讀得到使用者能讀的所有檔案。只有 AppContainer 在沒有授權時讀不到使用者檔案。

## 2. 決定（使用者裁決 2026-12-22）

1. **只有讀檔的一次性 job 降權**。`Supervisor::spawn_job` 改成必須指定 `JobKind`：
   - `ReadsFiles`：在 AppContainer 內啟動，並套用記憶體上限。
   - `Compute`：權限與常駐 worker 相同。
   - Tauri 命令 `craft_job_spawn` 必須帶 `kind`（`"readsFiles"` 或 `"compute"`），其他值一律拒絕、不取預設，所以讀檔 job 不會因漏寫參數而以完整權限執行。
   - 常駐的 KernelWorker 不動，M1 已驗收的延遲不受影響。
2. **AppContainer，不給任何 capability**（`craft-host/src/sandbox.rs`）：
   - 設定檔名稱 `3DCraft.FileReader`，第一次使用時建立，之後沿用。
   - 沒有網路，讀寫不到使用者檔案。
   - worker 只需要讀自己的執行檔與旁邊的 DLL。host 第一次啟動讀檔 job 時，對**這些檔案逐一**加一條只給這個容器 SID 的「讀取與執行」ACE，不繼承，所以同一資料夾的其他檔案不會因此變得可讀。
   - 使用者無權修改 ACL 的檔案（例如安裝在 Program Files）會略過。Program Files 本來就允許所有 AppContainer 讀取；若連這也讀不到，就由載入器回報真正的錯誤。
   - job 要讀的檔案，一律由 host 以位元組經管道傳入。
3. **以暫停狀態建立行程**（2026-12-23 起改為建立時就在兩個 Job Object 內，見 [ADR 1003](1003-native-iges-probe-on-trial.md) 第 3 節；以下為原做法）：先加入 host 的 Job Object，再加入它自己的 Job Object，然後才恢復執行。這同時消除了一般啟動路徑「行程建立後才以 PID 指派」的競態窗口（路線圖 §2.3 第 3 項）。
4. **記憶體上限 4 GiB，CPU 時間不設上限**：
   - 讀檔 job 有自己的 Job Object，`JOB_OBJECT_LIMIT_PROCESS_MEMORY` 4 GiB，巢狀於 host 的 Job Object 之內。host 被殺時它仍會被一起清掉；這個上限也不會套到常駐 worker。
   - 超過上限的配置會失敗。
   - CPU 時間交給 host 既有的取消（強殺）與逾時，避免大型合法 STEP 被 CPU 上限誤殺。
   - 上限是參數（`Supervisor::set_file_job_memory_limit`），讓測試能實際碰到它（AGENTS.md §3.2）；產品維持 `FILE_JOB_MEMORY_LIMIT` = 4 GiB。
5. **只繼承標準輸入與輸出的管道**（2026-12-24 起也一律有 stderr，見 [ADR 1008](1008-engine-process.md) 第 2 節）：
   - `PROC_THREAD_ATTRIBUTE_HANDLE_LIST` 只列這幾條管道端。
   - `std::process::Command` 沒有這個限制，所以兩條啟動路徑共用 `SPAWN_LOCK`，避免同時啟動的常駐 worker 繼承讀檔 job 的管道端，導致 host 永遠等不到 EOF。
6. **非 Windows 平台直接拒絕讀檔 job**（`Unsupported`），不以完整權限照跑。
7. **Fuzz**（使用者選 A）：
   - **`CraftFrame` 解碼**：fuzz 目標是 `native/fuzz/fuzz_targets/craft_frame_decode.rs`，以 cargo-fuzz 在 Linux 執行（`.github/workflows/native-fuzz.yml`）。
     - 每晚 03:30 跑 600 秒；`craft-protocol` 或 fuzz 程式改動時，推送也會跑 60 秒。
     - 語料庫以快取累積，失敗的輸入會上傳為 artifact。
   - **同一個性質也進一般測試**（`craft-protocol/tests/frame_mutation.rs`）：在穩定版工具鏈上，用合法 frame 與它們的突變，每次 `cargo test` 都跑。
   - **BinTools 不交給 libFuzzer**：預編譯的 OCCT 沒有插樁，libFuzzer 拿不到覆蓋率，ASan 也看不到 OCCT 內部的記憶體錯誤，只能抓到真的崩潰，容易被誤讀成「已 fuzz、安全」。它的風險改記為路線圖 §M2 的待辦「BinTools 隔離」。
   - **損壞檔案測試（2026-12-23 補，使用者同意移植）**：`craft-host/tests/file_fuzz.rs` 把隨機弄壞的 IGES 與 `BinTools` 交給真正的讀檔 job。一般測試每種格式 200 個；每晚 2000 個，種子每天不同（`native-fuzz.yml` 的 `file-jobs`）。它只證明**主程式與常駐 worker 不受影響**，不證明 OCCT 沒有記憶體錯誤，不得寫成「已 fuzz、安全」。

8. **CI 首跑後的兩項修正**：
   - 在 CI 的 Windows Server 上，容器內的 worker 開不了 `NUL`，在 init 前以代碼 1 結束（本機 Windows 11 允許，所以本機三項 IGES／上限／取消測試都過）。ADR 1001 的輸出丟棄改為 worker 自己的管道加一個讀出丟棄的執行緒，不再依賴 `NUL`。
   - 為了查出這件事：worker 在 init 前結束時，啟動錯誤會附上它的結束代碼；設定 `CRAFT_WORKER_STDERR` 時（Native CI 有設），讀檔 job 的 stderr 會轉給 host。預設不轉。
   - **本機的隔離驗證比預期弱**：拿掉 `TKernel.dll` 上給容器的讀取權限，本機的讀檔 job 仍然載入得了它，所以本機證明不了「授權確實必要」。原因未查。CI 上的結果才是授權機制的真正驗證。

9. **讀檔方法只在容器內執行（2026-12-23 補）**：worker 自己檢查 token；不在 AppContainer 內就以 `SandboxError`／`sandboxRequired` 拒絕 `method::reads_files` 列出的方法。所以誤把讀檔方法送到常駐 worker 或 `Compute` job 時會被拒絕，而不是以完整權限執行。**新增讀檔方法時必須列入 `reads_files`**。
10. **`craft_job_call` 的 job 編號改放 `craft-job` 標頭（2026-12-23 補）**：Tauri 命令的內容是二進位時不能再帶具名參數，原本的 `job` 參數使頁面無法呼叫這個命令。
11. **讀檔 job 的三項加強（2026-12-23，使用者同意）**：
    - **不能啟動其他程式**：job 自己的 Job Object 限制為一個行程。只有容器時，它仍能再開一個同樣受限的行程（突變實測）。
    - **專用資料夾**（`craft-host/src/job_folder.rs`）：每個 job 有一個隨機 capability SID，資料夾的 DACL 只給使用者與這個 SID，所以別的讀檔 job 打不開。路徑經 `CRAFT_JOB_FOLDER` 傳入；worker 沒收到就拒絕讀檔，不退回共用資料夾。行程結束後由主程式刪除；主程式被強制結束而留下的，下次啟動時清掉。這個 capability 對 Windows 沒有意義，不帶來其他權限。
    - **回報記憶體超限**：超過上限時，`JobStopped` 的 `params` 是 `memoryLimit`，job 隨即結束，即使 worker 還能回覆錯誤。
    - 環境變數改為只傳 `PATH`、`SystemRoot`、`SystemDrive`、`LOCALAPPDATA` 與上述路徑，因為使用者的變數可能含有密鑰。
12. **預先啟動讀檔 job（2026-12-23，使用者同意）**：
    - 用掉一個讀檔 job 後，主程式在背景再啟動一個備用；下次讀檔直接用它。備用的 job 走同一條啟動路徑（容器、專用資料夾、上限都一樣），而且還沒讀過任何檔案，所以仍是一個 job 只讀一個檔案。
    - 沒讀過檔案時不啟動。`Supervisor::prepare_file_job` 可以在選檔之前先備好第一個；目前沒有呼叫端，**`probeIges` 接線時要在開啟檔案對話框時呼叫**，否則第一個檔案仍要等啟動。
    - 備用的 job 若在等待期間結束，就丟掉並重新啟動。改變記憶體上限或資料夾位置時，也會淘汰備用的。主程式關閉時一併結束，包括還在啟動中的。
    - 備用的還沒備好時，照舊當場啟動一個，不等待。

## 3. 沒有採用的做法

- **Low integrity**：最簡單，但讀得到使用者檔案，不符合要求（見 §1）。
- **限制 SID 的 restricted token**：要逐一列出 DLL 載入所需的存取，容易誤擋，效果也不如 AppContainer 完整。
- **所有 worker 都降權**：常駐 worker 解碼頁面送來的 BinTools，攻擊面相同。但這會改到 M1 已驗收的路徑；先量出降權的開銷再決定（見 §6 與待辦「BinTools 隔離」）。
- **在 Windows 上跑 cargo-fuzz**：MSVC 的 libFuzzer 從 AddressSanitizer 執行期取得覆蓋率區段的符號。本機沒有安裝 Visual Studio 的 ASan 元件，即使 `-s none` 也連結不了（`__start___sancov_cntrs` 無法解析）。`CraftFrame` 解碼是純 Rust，Linux 上的結果同樣適用。

## 4. 驗證（皆在本機 Windows 11，2026-12-22）

- **隔離**（`sandbox.rs` 單元測試）：測試執行檔在容器內執行自己並回報結果。
  - token 顯示確實在 AppContainer 內。
  - 讀取使用者暫存資料夾裡的檔案：`PermissionDenied`。
  - 在同一處寫檔：`PermissionDenied`。
  - 連到本機監聽埠：`TimedOut`。
  - host 自己對同一檔案、同一個埠都能成功，所以這些拒絕來自沙箱，不是路徑或埠不存在。
- **真實 worker**（`tests/sandbox_jobs.rs`）：
  - 讀檔 job 在容器內，常駐 worker 與 `Compute` job 不在。
  - `igesReadProbe` 在容器內讀損壞的 IGES 樣本，得到 5 面，與未降權時相同。
  - 上限調為 256 MiB 時，讀檔 job 配置 512 MiB 失敗，`Compute` job 同樣的配置成功。
  - 取消讀檔 job 後行程消失。
- **突變**：
  - 拿掉 AppContainer 屬性：隔離測試與 IGES 測試轉紅。
  - 拿掉記憶體上限的 Job Object：上限測試轉紅。
  - 在 `decode` 植入條件式 panic：`frame_mutation` 在第 6184 次轉紅並印出輸入。
- **`frame_mutation`**：20 萬筆輸入中有 12,461 筆可解碼，且全部通過往返檢查。
- **編譯與檢查**：`craft-host` 全部 39 項測試與 `craft-protocol` 15 項測試通過；Windows Clippy（警告視為錯誤）無警告；以 Linux 目標 `cargo check` 通過；Tauri 端 `cargo check` 通過。

## 5. 量測：啟動加初始化（release，各 40 次，兩輪）

| 種類 | 中位數 | P95 | 最小 |
|---|---|---|---|
| `Compute` | 13.96～14.30 ms | 123～127 ms | 12.4 ms |
| `ReadsFiles`（AppContainer＋巢狀 Job） | 27.10～31.69 ms | 136～139 ms | 23.7 ms |

降權每次多約 13～17 ms。兩種的 P95 都在 120 ms 以上，這條長尾在降權前就存在，原因未查。
**2026-12-23 重測與原因**：同一台電腦上，讀檔 job 為 109～132 ms，`Compute` 為 64～76 ms，未改的版本也一樣。主因是這台電腦同時執行 SentinelOne 與 ESET，每個新行程都要檢查：Windows 內建的 `hostname.exe` 從啟動到結束也要約 102 ms，其間兩套防護共用掉約 64 ms CPU。12-22 為何較快沒有證據能確定；沒有關閉防護對照，分不出各佔多少。

**預先啟動後，讀一個小型 IGES（取得 job、讀檔、結束；release，各 40 次，兩輪）**：

| 情況 | 中位數 | P95 |
|---|---|---|
| 沒有備用 | 122～125 ms | 132～144 ms |
| 有備用，每個檔案間隔 300 ms | 9.9～12.0 ms | 24～25 ms |
| 有備用，檔案一個接一個 | 109～122 ms | 135～140 ms |

代價是第一次讀檔後多一個待命行程：專用記憶體約 12 MiB，工作集約 42 MiB（多數是與其他 worker 共用的 DLL）。

## 6. 限制與待辦

- **待辦「BinTools 隔離」**（2026-12-23 更正）：常駐 worker 目前只**存放**頁面送來的位元組（`setBlobs`／`addBlob`），不解析。風險從 M2 的 `motionSweep`、M3 起第一個會解析 `BinTools` 的方法才開始；那時要決定它在沙箱內執行，或先量移進沙箱對延遲的影響。
- **容器共用的暫存資料夾仍在**：所有讀檔 job 共用一個容器設定檔，Windows 也把 `TEMP` 指到那個共用資料夾。本專案的程式只寫專用資料夾，但第三方程式庫若自行使用 `TEMP`，檔案仍會落在共用處。
- **`probeIges < 40 ms` 的空間變小**：這個目標包含啟動。降權後光啟動就用掉約 27～32 ms，留給解析的大約只剩 10 ms。開工 `probeIges` 時要先量，必要時讓讀檔 job 預熱（像常駐 worker 一樣先啟動備用的）。**2026-12-23 已預先啟動**（第 2 節第 12 點）；連續讀檔時補位來不及，仍要等啟動。只量過小型樣本，大檔案的解析時間還沒量。
- **只驗證了 IGES 讀取**：STEP 讀檔器在容器內是否需要額外的資源檔還沒驗證，`readStepAssembly` 開工時要測。
- **繼承競態只防到 `craft-host` 自己**：Tauri 行程裡其他會啟動子行程的程式碼不受 `SPAWN_LOCK` 約束。
- **macOS／Linux 沒有沙箱**：讀檔 job 會被拒絕。產品目前只有 Windows。
- **`native-fuzz.yml` 已在 GitHub 上跑過**：推送時的 60 秒，以及 2026-12-23 手動執行的完整一輪（run 51215364544：`CraftFrame` 10 分鐘約 3588 萬次；IGES 與 BinTools 各 2000 個損壞檔）都通過。
- **Tauri capability 與 `csp: null`**（路線圖要求第 3 項）：這次沒有處理，仍待重新評估。
