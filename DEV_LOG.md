# 3D-Craft 開發日誌 (DEV_LOG.md)

## 2026-12-24 — 視圖分工、`bench:agent`、M2 兩項 Go 核對、M3／M4 重寫

- **使用者指示**：在原本的電腦繼續，另一台停手。
- **綁定**：補 `TopoDS_Shape` 無參數建構子（補充清單餵給產生器，不改產生碼）。
- **視圖分工**（ADR 1006 §9）：五個視圖含階梯剖面，六個零件。換原生加分工為 1.56～2.25x，未達 M3 的 ≥ 3x；WASM 只分工就有 1.26～1.82x。`sds-plus-bit` 的一個視圖佔整批四分之三，決定了上限。
- **`bench:agent`**（ADR 1006 §10）：真的跑 8 題各 1 次（8／8 通過，8.44 USD），再把 94 次工具呼叫在兩個引擎上各重播三輪。引擎部分 2.10x，但只佔總時間 2.9%，整體 1.015x。M5 的 ≥ 3x 照條文做不到。
- **M2 核對**：以目前原始碼重建 worker，重跑兩份雙引擎比對與 5 個相關測試檔（41 項通過）。
  - `probeIges < 40 ms`：補勾。依據是 2026-12-23 真實殼層的 100 次量測，這次沒有重量。
  - 「對照 100% 一致」：未通過，維持未勾。組件 STEP 22 個情況與 IGES 正常檔全部一致；10 個損壞的 IGES 檔判定不同。使用者裁決：仍不同就不算通過。
- **roadmap**：M3／M4 依 ADR 1006 §8 的裁決重寫，待決事項列在 M3 與 handoff。
- **門檻裁決（使用者，同日）**：M3 多視圖由 ≥ 3x 改為分工後幾何平均 ≥ 1.8x、每個零件 ≥ 1.4x；M5 由 `bench:agent` 總時間 ≥ 3x 改為引擎時間 ≥ 1.8x。這是量測之後的調整，原條文以刪除線保留；兩項維持未勾，等產品路徑量測。DFM ≥ 4x 不動。
- **教訓**：
  1. **探針通過不等於零差異**：`iges.probe.ts` 允許已有對策的差異，只把它們寫進 `out/iges-parity/report.txt`。核對驗收項要讀報告，不能看綠燈。
  2. **定門檻前先量被加速的部分佔多少**：`bench:agent` 的 3 倍門檻訂下時沒有量過引擎佔比，結果只有 2.9%。
  3. **比較兩個引擎時，周邊成本要對等**：原生探針用真實檔案傳零件，WASM 用記憶體檔案，每次差 6～9 ms；WASM 暖機不足也會高估原生。
- **紅隊四問**：產品程式沒有改動，輸入破壞與幾何相交不適用。依賴鏈：這次補的是一個成員，全面比對仍是待辦。真實性：數字都來自真的 OCCT 計算與真的 Claude 執行；原生的 `bench:agent` 總時間是推算，已註明。

## 2026-12-24 — 原生綁定補齊與守門測試

- **做了什麼**（ADR 1006 §11）：`scripts/occt-members.mjs` 從 kernel 原始碼讀出全部 OCCT 呼叫，與綁定清單比對；補 198 個成員，重建綁定，加守門測試 `tests/native-parity/occt-members.test.ts`。
- **產生器**：補兩個通則（被 C++ 隱藏的基底多載、回傳 `char`）。
- **驗證**：守門 4／4；新補成員抽 14 組在兩個引擎上答案相同；原生重跑 66 個測試檔，與補齊前的綁定相比沒有新增失敗（剩下的失敗與崩潰都是 ADR 1006 已記的）。
- **紅隊四問**：
  1. 輸入破壞：讀不懂的寫法（別名、解構、動態名稱、展開參數）會列出並使守門轉紅，不默默略過。
  2. 幾何相交：不適用，沒有新的幾何運算。
  3. 依賴鏈：原始碼 → 清單 → 產生器 → 綁定。清單到綁定這一段在 CI 上還沒有檢查，因為 CI 不建置綁定。
  4. 真實性：WASM 的 `char` 與 `char16_t` 行為以實際呼叫確認，不照文件；文件寫回傳字串，實際是數字或丟錯。

## 2026-12-24 — 原生綁定納入正式建置與 CI

- **做了什麼**（ADR 1006 §12）：產生器與執行層由 `scratch/` 移到 `native/binding/`；新增 `npm run native:binding`、`npm run verify:binding` 與 CI `native-binding.yml`。
- **驗證**：從頭建置約 15 秒；綁定與清單完全一致，14 組呼叫與 WASM 相同；`bodies.test.ts` 與 `thread.test.ts` 在原生上 30／30；兩個速度探針在新位置可打包。
- **反向對照**：清單換掉一個成員而不重建，檢查轉紅並列出多與少的那一個。
- **紅隊四問**：輸入破壞與幾何相交不適用（沒有新的運算）。依賴鏈：原始碼 → 清單 → 綁定兩段都有檢查，下一段（接上產品）還沒有。真實性：成員由建好的綁定自己報出，並逐一確認真的能取到，不讀產生器的紀錄檔。
- **教訓**：`setup-native-deps.mjs` 的雜湊是 CI 的 OCCT 快取鍵，改一個字就要從原始碼重編 25～45 分鐘；所以尋找 Visual Studio 的函式另寫一份，沒有從那裡抽出共用。

## 2026-12-24 — 引擎行程與監理器

- **做了什麼**（ADR 1008）：`native/engine/` 把 `kernel.worker.ts` 原封不動打包成 Node 行程，核心換成原生綁定；監理器在 AppContainer 內啟動它，並在它丟失或長大時替換。桌面版還沒啟用。
- **量測**：沙箱內可以跑，權限沒有放寬。啟動 244 ms（沙箱外 219 ms），閒置 113 MiB；丟失後約 80～140 ms 完成下一個零件。
- **修正既有缺陷**：備用行程閒置時自己結束，監理器仍把它升為現用。
- **驗證**：`verify:engine` 6／6 與 5／5；`craft-host` 其餘測試 49 項通過；`verify:binding`、型別檢查、Clippy 與 Linux 目標編譯通過。
- **紅隊四問**：
  1. 輸入破壞：未知方法、錯誤的語言、奇數個 `setBlobs` 參數、缺少 blob 的標記都明確拒絕；繼承自 `Object` 的名稱（`constructor`）不會被當成方法。
  2. 幾何相交：不適用，沒有新的幾何運算。
  3. 依賴鏈：引擎 → 管道 → 監理器有測試；監理器 → 桌面版 → `EngineTransport` 還沒接。
  4. 真實性：崩潰是真的存取違規與真的 WASM 陷阱，沙箱以行程 token 確認；兩項監理器改動都有突變對照。
- **CI 首跑失敗並修正**：Node 26 找到上層沙箱不准讀的 `package.json` 就結束，本機的 Node 22 會略過。改為在引擎資料夾放一份；以 Node 24 在本機重現，並確認修正後 5／5。隨產品交付的 Node 版本，要用同一版驗證。
- **教訓**：`taskkill` 回來時行程還沒真的結束。測試第一版因此在修正之後仍轉紅；等到作業系統確認行程消失，才分得出是缺陷還是測試搶快。

## 2026-12-24 — 引擎的資料傳輸量測

- **問題**：引擎只走管道，要不要補共用記憶體。
- **結果**（ADR 1008 §6）：不用。管道 4.8 MB 只要 4.4 ms，四個零件的真實答案都在 388 KB 以下、管道 9.1 ms 以內。慢的是頁面 ↔ 殼層的一般指令（4.8 MB 往返 110 ms），由殼層居中就能解決，引擎不用改。
- **順帶發現**：整台壓床的 STEP 當單一零件匯入，兩個引擎的記憶體都漲到 3.5～4 GiB；原因是上百個實體逐一布林合併。
- **教訓**：
  1. 先量真實答案有多大，再決定要不要優化搬運；原本拿來當標準的 4.8 MB，比實際的答案大十倍以上。
  2. 桌面版執行檔內嵌 dev server 的網址。本機這一份建置時是 5491，不是設定檔的 5391，連不上時先查它要連哪裡。
- **紅隊四問**：沒有改產品程式，輸入破壞、幾何相交、依賴鏈不適用。真實性：引擎在沙箱內、殼層是真的桌面版，答案都來自真的零件；由相加得到的數字已註明是估計。

## 2026-12-24 — 引擎接上桌面版，預設關閉

- **做了什麼**（ADR 1008 §7）：`CRAFT_ENGINE=1` 時，殼層以引擎取代 `craft-worker`，頁面把 13 個出圖與分析方法交給它；沒設定時行為不變。安裝檔多 5 MiB，共用既有的 Node 與 OCCT DLL。
- **驗證**：真實殼層關與開各一輪，13 個方法與 WASM 相同；換行程與強殺之後答案仍正確。
- **真實殼層抓到的缺陷**：合法的 `null` 答案被監理器當成崩潰而關掉引擎。已修正並加測試。
- **還沒證明比較快**，所以維持關閉；打開時重建要做兩次。
- **紅隊四問**：
  1. 輸入破壞：開關只認 `1`；引擎檔案缺任何一個就維持關閉並說明缺哪個。
  2. 幾何相交：沒有新的幾何運算。
  3. 依賴鏈：頁面 → 殼層 → 監理器 → 引擎整條走過；安裝後的檔案由發行流程檢查，該流程還沒執行。
  4. 真實性：對照用真的零件與真的殼層，並計算是誰回答的，免得悄悄退回 WASM 還顯示通過。故意改壞路由 7 處，測試都轉紅。
- **教訓**：
  1. 有退路的功能，驗收要檢查「是誰回答的」。第一輪所有答案都對，但全部來自 WASM。
  2. 網格只比索引會把同一個表面判成不同，只比總面積又會漏掉局部差異；逐面比面積與體積。

## 2026-12-24 — 產品路徑量測：引擎維持關閉

- **問題**：引擎要不要在桌面版預設打開。判準在量之前就訂好（ADR 1008 §8）。
- **結果**：不打開。六個零件的編輯到四個視圖為 0.69x，13 個方法幾乎都較慢；整台壓床的記憶體尖峰 5.9 GB 對 4.3 GB。產品程式沒有改。
- **根因**：先前「原生快 1.05～1.45 倍」對照的是 Node 裡的 WASM。在 Node 重量一次仍是 1.15～1.38x，但 WebView2 裡的 WASM 本來就更快，優勢因此消失。
- **教訓**：
  1. **基準要用產品真正執行的環境。** 這項差異早在 ADR 1006 就能發現，卻等到接線、打包都做完才量到。
  2. **先看時間花在哪，再估換掉它的好處。** 塗彩有七成時間在 JavaScript，換 OCCT 不會變快。
  3. **判準先訂再量**，結果不如預期時就不會改口。
- **紅隊四問**：沒有改產品程式，輸入破壞、幾何相交、依賴鏈不適用。真實性：release 殼層、真實零件、關與開交替，並記錄每次是誰回答的；壓床只跑一輪，且有兩個方法沒跑完，已註明。

## 2026-12-24 — WASM 視圖分工量測：不建議做

- **問題**：不用原生引擎，由多個 WASM worker 分著算視圖，在 WebView2 能快多少（ADR 1008 §9）。
- **結果**：編輯到五個視圖平均 1.25x（2 個 worker）、1.30x（3 個）、1.28x（4 個），未達 M3 的 1.8x。一般零件只省 20～160 ms，記憶體多 0.6～1.7 GB。整台壓床兩個視圖由 267 秒降到 195 秒。答案相同。產品程式沒有改。
- **根因**：整批時間由最慢的一個視圖決定，2 個 worker 之後就沒有東西可分。
- **教訓**：
  1. **分工之前先看工作的分布。** 一個視圖佔八成時，上限用一個 worker 的各視圖時間就能算出來。
  2. **量到不合理的數字先作廢再重量。** 有一輪的起始記憶體是其他輪的 2.6 倍，沒有拿來用。
- **紅隊四問**：沒有改產品程式，輸入破壞、幾何相交、依賴鏈不適用。真實性：真實殼層與真實零件，逐一比對分工前後答案的所有數字；壓床只跑一輪，且只比對數字的個數與總和，已註明。

## 2026-12-24 — 最慢視圖的剖析

- **問題**：隱藏線與塗彩的時間花在哪，有哪些改法（ADR 1008 §10）。
- **結果**：隱藏線的時間幾乎都在 B-spline 面的遮蔽計算。壓床側視圖的 177 秒中，14 顆螺栓的螺紋面佔約 168 秒。塗彩則把多數時間花在檢查三角形外的像素。列出五種改法，其中兩種答案逐一相同。產品程式沒有改。
- **教訓**：
  1. **先拿掉再量，不要憑面數猜。** 原本以為 3409 個面的電氣箱是主因，實際只要 0.5 秒。
  2. **現行結果不是真值。** 切開螺紋面後有 5% 的線不同，看起來像退步；用獨立的視線檢查，才知道是現行結果畫錯較多。
- **紅隊四問**：沒有改產品程式，輸入破壞、幾何相交、依賴鏈不適用。真實性：真實零件；「答案不變」以逐一比對證明，會變的另外標明並註明驗證範圍。

## 2026-12-24 — 重疊線過濾與塗彩加速（答案不變）

- **內容**：重疊線先比外框；塗彩只看三角形內的像素，最後才上色（ADR 1008 §11）。
- **結果**：WebView2 上外殼零件的塗彩視圖 390 → 153 ms，編輯到五個視圖 511 → 275 ms；壓床兩個視圖各省約 5～6%。五個零件的答案雜湊相同。
- **教訓**：
  1. **突變檢查前基準必須是綠的。** 第一次跑時新測試有一項本來就失敗，四個「轉紅」其實都是它；修好後重跑，才看出有三個沒被抓到，其中兩個補了測試。
  2. **剖析時的改法不能原樣搬進產品。** 試驗版固定多留 1 像素，極寬的三角形沒有保證；產品版改為依誤差推出餘量。
- **紅隊四問**：
  - 輸入破壞：像素密度與網格的檢查不變；測試含極細、水平、近乎側視、同深度、小於一像素的三角形，以及只有一個點的線。
  - 幾何相交：不適用，沒有布林運算。
  - 依賴鏈：`projectView` 與 `rasterizeShade` 的介面不變，呼叫端不用改。
  - 真實性：真值是原本的程式，不是手填數字。13 個突變中 12 個轉紅；存活的一個是拿掉浮點誤差餘量，找不到會因此出錯的輸入，保留作防護。

## 2026-12-23 — M3／M4 路線裁決與真實零件速度

- **使用者裁決**：採用 B，沿用現有 TS 引擎，只把底層 OCCT 換成原生（[ADR 1006](docs/adr/1006-q12-in-process-ts-engine-probe.md) §8）。
- **量測**：7 個零件，WASM、原生、原生加多執行緒交替各兩輪。重建 1.18～1.68x（多執行緒 1.21～1.76x），四視圖 1.05～1.45x，讀小型 STEP 0.76～1.05x。
- **影響**：M3 的「多視圖 ≥ 3x」只換底層達不到；M5 的「`bench:agent` ≥ 3x」含啟動時間，還沒直接量。門檻沒有改，等並行探針或使用者裁決。
- **未查**：`sds-plus-bit` 的網格數與隱藏線段數，原生和 WASM 略有不同。
- **並行量測做到一半**（使用者指示先量）：四個視圖加一個剖面分給 4 個行程。WASM 試跑一次，兩個小零件快 1.3～1.4 倍，不能當結論。原生沒有數字：綁定缺 `TopoDS_Shape` 的無參數建構子，子行程拋出錯誤而結束。
- **教訓**：綁定是依測試記錄到的呼叫產生的，產品用到但測試沒走到的成員（`shapeFromBytes` 用的 `BinTools` 與該建構子）不在裡面。接進產品前，要另外比對 kernel 原始碼用到的全部成員，不能只看測試網通過。
- 換電腦接手的步驟寫在 [handoff.md](handoff.md) 最前面。

## 2026-12-23 — 楷體字型下載 403

- **根因**：jsdelivr 不提供超過 20 MB 的檔案（回應內文 `File size exceeded the configured limit of 20 MB.`），原版 `LXGWWenKai-Regular.ttf` 超過，換版本或標籤都一樣是 403。
- **修正**（`apps/web/src/fonts/fontManager.ts`）：改用同作者的繁體版 `lxgw/LxgwWenKaiTC@1.530`（15.3 MB，OFL）。固定版本而不用 `@main`，以免日後檔案變大又超過。主機仍是 `cdn.jsdelivr.net`，CSP 不必改；自備字型的檔名同步改為 `/fonts/LXGWWenKaiTC-Regular.ttf`（目前沒有附這個檔）。
- **為什麼不用 google/fonts 的同名字型**：以 `readTrueType` 逐字比對，Big5 13,060 字它缺 2,902 字，作者版不缺；GB2312 6,763 字兩者都不缺。
- **驗證**：略過本機字型，經真正的 `FontManager` 從網路下載，再以 `toPdf` 產生含楷體的 PDF，算成圖核對字形。CI 不連網，沒有測試守著這個網址。
- **影響範圍**：只在瀏覽器與系統都找不到楷體（Windows 通常有標楷體，但瀏覽器要使用者允許讀取本機字型）時才會下載。
- **一併修正的提示**（`apps/web/src/state/drawing.ts` `selectPdfFont`）：以前拿不到字型仍顯示「已選用」並寫進圖紙，所以這個 403 一直沒有被看見；仿宋沒有網路來源，也有同樣的情形。現在改報錯，圖紙與 PDF 維持原來的字型。另外，慢的下載不會蓋掉之後的選擇。`tests/phase5/drawing-pdf-font.test.ts` 兩項，拿掉任一處修正都會轉紅。
- **未處理**：開啟舊圖時若圖紙記的字型載不到，要到匯出 PDF 才會有警告；下載期間（約 10 秒）沒有進度提示。

## 2026-12-23 — CI 不再跑 macOS

**裁決**（使用者）：不需要 Mac 的開發者介入，以後都不跑 macOS。

**起因**：`1b431efe` 與 `883d70b4` 的 macOS job 共四次排隊滿 15 分鐘都沒分到 GitHub runner，一步都沒執行；部署要等三個平台，網頁版因此停在 `fc74f102`。2026-12-22 的 `4e7b3167`、`e4998e9c` 也曾如此。

**這項檢查以往的收穫**：這個 repo 的 Repository integrity 失敗過的四次推送全是分不到 macOS runner，沒有一次是測試失敗。前身 3D-Builder 時期 macOS 紅過幾次：工作區連結路徑（Windows 同時紅）、`sketch-pointer-baseline` 的計時（Windows 同時紅）、`live-assembly` 的固定等待（run #379，只有 macOS）。

**做法**：`repository-integrity.yml`、`native-ci.yml` 的矩陣拿掉 `macos-latest`；README、開發文件、產品現況、roadmap M5 不再宣稱 macOS。歷史紀錄與 ADR 不改。程式裡既有的 macOS 相容處理（字型路徑、Chrome 路徑、ZIP 的 `__MACOSX`）留著：後者處理的是使用者在 Mac 上壓的檔案。

**代價**：只在 macOS 出現的問題不會被發現；日後要支援 macOS，得先把檢查加回來並重新驗證。

## 2026-12-23 — 桌面版 worker 的 CSP（ADR 1007 §5）

**做法**：`src/worker_csp.rs` 經 `on_web_resource_request` 在腳本回應加上政策；視窗改由 `setup` 建立（`"create": false`），因為只有 builder 有這個掛鉤。

**結果**（正式模式殼層，連進六種 worker）：連到其他主機、外來腳本、Tauri IPC 全部被擋；`opfsWrite`、`meshPicks`、`pdf` 的 `eval` 被擋；`kernel` 讀組件 STEP、`probe` 讀 IGES、`job` 載入 OCCT 都正常；頁面探針 15 項重跑全過。

**沒有做到的**：`kernel`、`job`、`probe` 仍可 `eval`。OCCT 的 embind 以 `new Function` 產生呼叫函式；對照實驗在嚴格政策的 worker 載入同一份 OCCT，得到 `EvalError`。若照頁面的政策一律套上，核心會整個載不起來。開發模式的 worker 沒有政策（腳本不經殼層）。

## 2026-12-23 — 桌面版命令權限與 CSP（ADR 1007）

**裁決**（使用者）：照建議做——CSP 放行 jsdelivr（中文字型），同時加上命令權限清單；字型是否內建另議。

**做法**：`build.rs` 以 `AppManifest::commands` 宣告 18 個命令；`capabilities/default.json` 只給 `main` 逐一允許；`tauri.conf.json` 的 `csp`／`devCsp` 取代 `csp: null`，加 `dangerousDisableAssetCspModification: ["style-src"]`；`permissions/autogenerated/`（每次建置由 tauri-build 寫出）列入 `.gitignore`。守門測試 `tests/phase5/desktop-capability.test.ts` 比對 `build.rs`、`main.rs` 的 `generate_handler!` 與 capability，並鎖住 CSP 的關鍵限制；三種突變（少一個命令、capability 少一項、加 `'unsafe-eval'`）都轉紅。

**驗收**：
- 正式模式殼層（`cargo build --release --features tauri/custom-protocol`，`http://tauri.localhost`），CDP 探針 15 項全過：啟動 15 s 內 0 違規、原生 worker 2 個；WASM 編譯、同源 worker、經 ACL 的命令可用；未宣告命令、`eval`、`new Function`、插入的 `<script>`、連到其他主機的 fetch 與圖片都被擋，且都回報為違規事件。
- 開發模式殼層（`devCsp`）：`verify-m1-resilience.mjs --max 3` 與 `verify-shared-buffers.mjs --n 50` 的功能項全過。
- 速度項未過（4.8 MB 中位數 10～14 ms，門檻 8 ms）。當時另一個工作階段在跑 Q12 vitest（全機 CPU 約 80%）。以 HEAD `28c60492` 在 worktree 建對照殼層，同負載下交替各兩次：HEAD 10.0～15.0 ms，新版 7.8～11.5 ms；新版沒有變慢，判定為負載所致，門檻不動（AGENTS §3.6）。

**過程中**：
- **CDP 的 `Runtime.evaluate` 不受頁面 CSP 限制**：直接在其中 `eval` 會執行，第一次探針因此誤判「沒擋」。改從計時器以頁面程式碼執行才是真的判定。
- **worker 沒有套用 CSP**：連進 `kernel.worker`，OCCT、PlaneGCS 的 WASM 都載入成功，但 `eval` 照樣執行。Chromium 的 dedicated worker 依自己的腳本回應取得政策，Tauri 只在 HTML 回應加 CSP。另案處理，見 ADR 1007 §4。
- 原本放行的 `worker-src blob:`、`media-src blob:` 查過打包產物後沒有用途，拿掉後重建再驗。
- 一般 `cargo build --release` 不含 `custom-protocol`，殼層會載入 devUrl；要驗正式的 CSP 必須加 `--features tauri/custom-protocol`（`tauri build` 會自動加）。cmd 會把參數裡的 `tauri/custom-protocol` 切壞，改用 PowerShell 呼叫。
- 既有缺陷（與本變更無關）：楷體 `LXGWWenKai-Regular.ttf` 由 jsdelivr 回 HTTP 403，Node 直接下載也是 403。

## 2026-12-23 — Q12 探針 B 擴大到全套件（ADR 1006 §7）

- **做了什麼**：以記錄器跑完整個測試網（640 檔，419 檔碰到 OCCT，238 類別、945 種呼叫型態），全量產生綁定（256 類別、704 成員、942 候選多載），再把整個測試網換原生後端跑。
- **修的缺口**（全部是產生器或執行層通則）：參數緩衝 8 格 → 16 格（10 參數建構子讀界外而崩潰）、輸出參數照上游 `rbv.py` 規則、`Handle` 輸出參數放回傳物件、`char` 是一個字元的字串、回傳 handle 用最衍生類別、樣板與別名與指向樣板的 handle、`isNull`／`nullify`、`FS.readdir`。手寫項 5 → 2。
- **結果**：剩下的失敗全部歸類：WASM 堆積斷言 174、WASM 陷阱語意 6（依設計不適用）、純 WASM 也失敗 3（multi-window 種子 18／78、shared-blend 種子 88；本機 `main` 不加記錄器重跑，數值相同）、`loft` 行為差異 1。另 4 個檔原生崩潰（存取違規）：`NurbsConvert` ×2、`MakeFillet.Build`（WASM 本就陷阱）、`MakeOffset.Perform`（只有原生）。
- **紅隊四問**：
  1. 輸入破壞：參數超過 16 個即拒絕；`char` 空字串傳 `'\0'`。
  2. 幾何相交：崩潰的 4 處都是 OCCT 本身，3 處 WASM 也陷阱；原生崩潰會殺掉整個行程，所以同行程方案只能放在沙箱 worker（結論的前提改變）。
  3. 依賴鏈：綁定錯誤會被 kernel 吞掉（`sectionCurves`），所以加了錯誤記錄檔；最後一輪 28 檔為空，全套件那一輪沒有這個記錄，通過的測試裡可能藏著，未量。
  4. 真值：174 項堆積斷言沒有改綠，原生的記憶體指標要另外定義；3 項純 WASM 也失敗的項目依 §3.6 另案，不在本探針內。
- **未做**：純單執行緒的對照時間（原生 30 分鐘、WASM 68 分鐘含記錄器，不能比）、`loft` 差異與只有原生才崩的原因、探針程式入庫（`scratch/q12` 仍被忽略）。

## 2026-12-23 — M3 開工：Q12 探針（ADR 1006）

**裁決**（使用者）：
- M3 先做 Q12 探針，兩種做法都量；B 只產生用到的成員（B2）。
- 匯出與 `autoDrawing` 留在 WASM，等 M4（§1.2 選 (b)）。
- 終止條件：`thread.test.ts` 在 B 下的逐項結果、A 的工時、啟動成本，寫進 ADR；上限至 2026-12-30。

**結果**：
- **B（Node-API 綁定，`kernel.ts` 不改）**：`thread.test.ts` 24/24 通過；有記錄證明 kernel 用的是原生 `oc`。
  - 96 個類別、165 個成員、206 個候選多載。手寫例外 5 項；7 組等價多載取第一個；14 支只會丟錯（參數類別沒綁，這個測試走不到）。
  - 啟動：行程 91 ms、RSS 58.8 MiB；WASM 854 ms、311.1 MiB。小呼叫成本：原生與 WASM 都約 100 ns。
- **A（逐方法重寫）**：這個測試的閉包是 43 個方法、約 1,570 行。手寫 `massProps`（6 個方法、82 行 → C++ 75 行），與 TS 在同一個原生 OCCT 上逐位元相同（3/3）。

**過程中**：
- 量用到什麼時，包裝 embind 的多載方法要帶上它的多載表（`lb`），否則分派器找不到。
- libcascade 的 npm 套件沒有 C++ 型別，型別取自 OCCT 標頭。分派規則讀自上游 `dispatch.py`。
- V8 的類別方法拒絕別的類別的接收者（`Illegal invocation`），所以方法改成原型上的一般函式。
- OCCT 8 的 `Standard_Failure` 沒有 `DynamicType`，改用 `ExceptionType()` 與 `what()`。
- VS 18 Build Tools 不在 CMake 3.31 的產生器清單內，改用 vcvars64 加 Ninja。

**紅隊四問**：
1. **輸入破壞**：零向量的 `gp_Dir` 擲出 `Standard_ConstructionError: …`，與 kernel 讀 WASM 例外的字串同形。已刪除的物件拒絕呼叫。參數數不符擲 `BindingError`。NaN 與非整數走同一套分派（`Number.isInteger`）。
2. **幾何相交**：不適用（沒有新幾何）。
3. **依賴鏈**：只涵蓋這個測試走到的成員；整個 kernel 靜態上用到 183 個類別，全量使用清單沒有量（ADR 1006 §3.4）。
4. **零 Mock**：24/24 是真的 OCCT 8.0.1 原生計算；有記錄證明 kernel 用的是原生 `oc`（建立 1 個 kernel，`oc` 沒有 WASM 堆積）。A 的對照是逐位元相等，不是容差。沒做突變測試；A 的自適應路徑沒有驗證。

## 2026-12-23 — M1 剩下兩項 Go：真實殼層通過（高水位以兩半證據合併判定）

**裁決**（使用者）：高水位重啟以兩半證據合併判定通過；三項數字門檻不變。

**做法**：新腳本 `scripts/verify-m1-resilience.mjs`。release `desktop.exe`（HEAD `3f4fee38`；`TAURI_CONFIG` 把 devUrl 改成 5591、移除 `externalBin`／`resources`，`CARGO_TARGET_DIR=out/m1-go/target`，不動另一個工作階段使用中的殼層），旁邊放本次建置的 release `craft-worker.exe` 與 46 個 OCCT DLL；本專案 dev server 開在 5591（5391 是 3D-Builder 的）。頁面以產品的 `EngineTransport.callNative` 呼叫，行程數字從外面讀（`Get-CimInstance`；計時行程結束用 `process.kill(pid, 0)` 每 5 ms 查一次）。跑 3 輪。

**結果**（3 輪；第 3 輪的布林只跑 5 次，用來多取一次 `retainProbe` 數據）：

| 檢查 | 第 1 輪 | 第 2 輪 | 第 3 輪 |
|---|---|---|---|
| 真實布林 `booleanProbe`（每次約 1.2 s），每次回覆完整（有效、單一實體、體積逐位相同、`liveShapesAfterDrop=0`） | ✓ 200 次 | ✓ 200 次 | ✓ 5 次 |
| 同上，記憶體是否到 512 MiB、觸發替換 | ✗ base 之上 27～239 MiB 來回 | ✗ 25～239 MiB 來回 | ✗（只跑 5 次） |
| `retainProbe` 推過門檻：回覆完整並替換 | —（未跑） | ✓ 550 MiB，66 ms | ✓ 442 MiB，52 ms |
| 繼任者 `< base + 16 MiB` | — | ✓ −0.1 MiB | ✓ 0.0 MiB |
| 舊 PID 於回覆後 1 s 內結束 | — | ✓ 39.6 ms | ✓ 25.5 ms |
| `crashProbe` → `KernelCrash`，下一次呼叫由新行程回答 | ✓ 2.9 ms | ✓ 3.1 ms | ✓ 3.1 ms |
| 計算 job 取消 → `JobStopped`／`cancelled`（取消到收到／期間常駐回應）；無殘留 | ✓ 7.4／2.7 ms | ✓ 7.3／2.2 ms | ✓ 6.3／2.8 ms |
| 強殺殼層（常駐、待命、job 共 3 個 worker）→ 殘留 0 | ✓ 8.7 ms | ✓ 10.2 ms | ✓ 9.3 ms |

`retainProbe` 段是第 1 輪看到布林沒觸發後才加進腳本的，所以第 1 輪沒有這三列。腳本的布林段在三輪都判為 FAIL（沒有替換），這是預期中的量測結果，依裁決不計入判定。

**判定**：原條文要求「以真實 B-spline 布林驅動直至超過門檻」，在產品門檻 512 MiB 下的真實殼層做不到：原生的記憶體會還給作業系統，400 次布林沒有一次接近門檻（WASM 的 heap 只增不減，AGENTS §3.5 的每次約 10 MiB 是 WASM 的量測）。改以兩半證據判定：真實布林能驅動替換由 host 整合測試 `real_thread_boolean_drives_hot_swap`（門檻 8 MiB）證明；替換本身在真實殼層由 `retainProbe` 證明。替換只依 PrivateUsage 判斷（`should_restart`），與記憶體由誰配置無關。

**沒有斷言的事**：每 5 次布林才讀一次記憶體，峰值可能高於 239 MiB；200 次不足以說原生布林不會慢慢成長（AGENTS §3.5 的量測陷阱）。長時間真實負載是否會到 512 MiB 另列待辦，用來評估門檻，不屬 M1 Go。

**與條文不同名的一處**：條文的 `JobStopped('time')` 是 WASM job 的語意；原生路徑的逾時由頁面計時、丟出 `TimeoutError`（`transport.ts` 的 `within`），不會變成 `JobStopped`。逾時後無殘留行程由 `verify-shared-buffers.mjs` 驗證。

**過程中**：第一次建置的第二段（worker）失敗：cmd 的 `set CARGO_TARGET_DIR= ` 把目錄設成一個空白字元（`failed to create directory 'D:\…\ \release'`）。清除環境變數要寫 `set "CARGO_TARGET_DIR="`，或分兩次呼叫。

## 2026-12-23 — M2「> 100 MB」：真實桌面版通過（ADR 1004 §3.1）

**裁決**（使用者）：量完剩下的再結案；「突破 WASM 上限」從條文拿掉；PrivateUsage 以「第一個 job 算暖機，之後逐次 < 2 MiB 且不再上升」判。

**做法**：新腳本 `scripts/measure-desktop-step-assembly.mjs`。debug `desktop.exe`（`TAURI_CONFIG` 把 devUrl 改成 5491，因 5391 被 3D-Builder 的 dev server 佔用），頁面呼叫商店的 `EngineTransport.readStepAssembly`，每次之後讀殼層底下每個行程的 `PrivatePageCount`。

**結果**：116.5 MB 讀完 10 次（有記憶體紀錄的兩次執行；35.1～41.4 s，debug worker），取消 3 次（約 50 ms 結束），無崩潰、無退回 WASM。常駐 worker −0.04 MiB。殼層 5.01 → 6.35 → 7.44 → 7.05 → 7.55 → 7.79 → 8.07 → 7.00 → 7.02 → 7.13 MiB；另一次執行第一個 job +2.13。

**過程中**：
- 從頁面拿不到 job 編號：`window.__TAURI_INTERNALS__` 不能重新定義，包住 `invoke` 也沒有作用（第一次的「取消」其實都讀完了）。改用 host 由 1 起編號、對不存在的編號回 NotFound 的特性，逐一試取消，接受的那個就是正在跑的 job。
- 一次執行在寫出記憶體結果前就因上面的錯誤中止，那一次的 6 次讀取不計入記憶體判定。

## 2026-12-23 — M2 `motionSweep`：前提不成立，移到 M4（ADR 1005）

**開工第一步的檢查**（roadmap 要求）：`sweepMotion` 的 `march` 每一步都用上一格的距離決定步長、是否退回、是否在接觸處二分停止，所以姿態序列依賴逐格碰撞結果，不能整批或分段批次送原生。

**量測**（新探針 `tests/native-parity/motion-profile.probe.ts`，WASM，現有碰撞測試的兩組掃描加樣條版共 7 個）：距離佔 76–88%，每格一對、一次呼叫，中位數 1.9–3.7 ms。實機殼層一次最小的 IPC 往返約 2 ms（2026-12-22），逐格呼叫原生不會變快；樣條很重的零件才有收益，也到不了 ≥ 4x。

**裁決**（使用者，2026-12-23）：M2 不做，移到 M4（掃描與距離同行程，路線依 Q12 探針）；探針保留。產品程式不變。

**重型量測與原生重算**（同一資料夾的另一個工作階段完成並交來，本工作階段重跑核對）：重的樣條組件距離佔 99.2–99.4%；`motion_replay` 在原生重算同一批距離，快 1.58–1.77 倍，最大差 5.6e-16 mm。M0 基準 3 的 3.9 倍是跨影格多核吞吐量，逐格掃描用不到，所以 roadmap 的「≥ 4x」照現行算法不成立，已在 roadmap 與 ADR 1005 更正。使用者裁決 M4 的目標改為 ≥ 1.5x，量測情境是 `motion-heavy.probe.ts` 的 60 步掃描；餘裕小（60 步原生距離 1.69–1.77 倍），以多輪中位數判定，輕的零件（距離佔 76–88%）約 1.4 倍，不在範圍。探針移進 `tests/native-parity/motion-heavy.probe.ts`（輸出改到 `out/motion-heavy/`，並補寫 `motion_replay` 讀的 `calls.txt`，原本缺這一步的程式）。

**紅隊四問**：本次沒有改程式，不適用輸入與幾何兩問。依賴鏈：只動文件與一個手動探針。真實性：數字來自探針的第二次執行，原始輸出 `out/motion-profile.json`；原生單執行緒距離比值與 job worker 經頁面的往返沒有量，ADR 1005 §5 寫明。

## 2026-12-23 — 組件 STEP 匯入：整圈環面或球面上的顏色落錯面（ADR 1004 第 6 節）

**問題**（既有，兩個引擎都有）：計畫的面顏色依讀進來的形狀編號，零件 STEP 卻是封閉面切開後的形狀。整圈環面（藍）加方塊（頂面紅）重建後，環面四片只有一片是藍的，紅色落在別的面上。

**改動**：`exportStep` 新增 `seamColors`，依切分把顏色交給每一片；計畫的 `faceColors`、`faceCount` 改為寫出的零件的。原生 `write_step_part` 同樣對應。

**驗證**：新測試逐面依幾何比對顏色，修正前失敗。突變：WASM 改回未對應的顏色、原生不對應、原生不追切片，三項都轉紅。雙引擎比對（整圈環面加方塊一面的顏色）計畫相同。`recognize-part3-default.test.ts` 缺 part-3 檔案而略過。

**過程中**：`cargo build --release -p craft-worker -p craft-host --example step_asm_probe` 只建範例、不更新 worker，比對因此先跑到舊的 worker（上一輪已遇過一次）。worker 要單獨建。

## 2026-12-23 — 組件 STEP 由原生讀檔 job 解析（ADR 1004）

**改動**：桌面版的「輸入 STEP 組件」先由沙箱內的讀檔 job 讀出產品樹、每個零件寫成自己的 STEP（`readStepAssembly`）；原生無法回答時由 WASM 讀。零件 STEP 照 WASM 的 `exportStep` 寫（含環面、球面切分），舊檔名稱的 Big5／Windows-1252 轉碼與 `\X2\` 跳脫移植到 Rust（`encoding_rs`）。語言對應的編碼表移到 `@3db/i18n` 的 `LEGACY_ENCODING`，兩個引擎共用。做法見 [ADR 1004](docs/adr/1004-native-step-assembly.md)。

**驗證**：
- 雙引擎比對 22 個情況（兩種語言）：計畫相同；零件 STEP 匯回 WASM 後面數、體積、面積都相同；DATA 段 40 個中 38 個逐字相同，另 2 個是整圈環面的一個座標在第 13 位有效數字不同。
- 突變 4 項（sRGB 取整、不切環面、不去 BOM、平移分量對調）都轉紅。第一輪突變有一項結果作廢：還原檔案用 `mv` 保留了舊的修改時間，cargo 沒有重建 C++，跑到的是上一個突變；改為還原後 `touch` 再重跑。
- 116.5 MB、1951 個零件產品：原生 32.3 s（讀檔 job 峰值私有位元組 959 MiB），WASM 39.6 s（Heap 128 → 1520 MiB）；計畫相同，1950 個零件 STEP 的 DATA 段全部相同。檔案以 `BRepBuilderAPI_Copy` 複製三個金樣零件產生（`Kernel.copy` 共用形狀，XCAF 會合併成同一個產品，第一次只得到 4 個產品、213 KB）。
- `native-step-assembly.test.ts`（11 項）、`sandbox_jobs.rs` 新增讀 Big5 組件的讀檔 job 測試、`step_text.rs` 單元測試、clippy、fmt、typecheck；既有 STEP 組件三個測試檔與 `transport.test.ts`。

**過程中發現**：
- **WASM 也讀得完 116.5 MB 的組件**：roadmap「> 100 MB 無崩潰」的前提（WASM 讀不了）在這個樣本上不成立，原生只快約 19%。
- **兩個引擎共有的顏色缺陷**（既有）：零件的面顏色依切開前的面順序記錄，零件 STEP 卻是切開後的形狀；完整環面或球面上了色時顏色落錯面。同日已修（見上一則）。

**未做**：真實殼層（經 Tauri 傳整個檔案）的大檔案量測；帶鏡射元件與多個頂層形狀的檔案沒有樣本。

**紅隊四問**：
1. 輸入：截斷、非 STEP、Big5／Windows-1252／UTF-8／BOM、未知編碼名稱、8 種格式錯誤的回覆都有測試。
2. 幾何：環面、球面切分照 WASM；切不成或切完無效時照原樣寫，與 WASM 相同。
3. 依賴鏈：`readStepAssembly` 列入 `reads_files`，常駐 worker 與 compute job 會拒絕（有測試）；新增連結 TKCAF、TKLCAF、TKCDF。
4. 真實性：比對用真正的讀檔 job 與真正的 WASM，量的是匯回後的體積、面積與面數，不是自報值。

## 2026-12-23 — 開發殼層跑到舊的原生 worker（`stage-native.mjs --dev`）

**問題**：`dev:before` 把剛建好的 debug worker 放進 `src-tauri/target/debug`，但 Tauri 建置隨後把 `resources/native/`（bundle 資源）複製過去。那裡若留著先前 `tauri build` 的 release worker，開發殼層就會跑舊的 worker，而且不報錯：原生路由照開，新方法不存在時退回 WASM，看起來一切正常。本日另一個工作階段的 probeIges 驗證就曾因此跑到 12-20 的 worker。

**改動**：`--dev` 也清空並重填 `resources/native/`，放入同一份 debug worker 與 DLL。release 打包不受影響：`prepare-bundle` 的 `stage-native.mjs`（無 `--dev`）會清空該資料夾、重放 release worker。

**驗證**：在 `resources/native/` 放一份不同的 worker 後執行 Tauri `cargo build`，`target/debug` 的 worker 被換成那一份（陷阱重現）；重跑 `stage-native.mjs --dev` 再建置，`target/debug` 與 `native/target/debug` 的 worker 位元組相同。

## 2026-12-23 — IGES 由原生引擎試讀，重建失敗自動撤回（ADR 1003）

**改動**：桌面版匯入 IGES 前，先由沙箱內的原生讀檔 job 試讀；只有逾時會直接拒絕，其他情況由 WASM 決定。原生讀得到的檔案先「試用」，第一次重建失敗、逾時或核心中斷就撤回，文件回到匯入前。做法見 [ADR 1003](docs/adr/1003-native-iges-probe-on-trial.md)。

**為何要撤回**：原定標準是「原生通過、WASM 拒絕」為 0。兩個種子共 920 個損壞檔中有 4 個，依約停下回報；使用者裁決加保護後接線，並把這一項改為「允許，但必須自動撤回且文件不變」。「原生通過、WASM 無限迴圈」仍須為 0，實測為 0。

**驗證**：
- 正常檔 13 個兩邊完全一致。
- 突變：匯入流程 10 項、Job Object 1 項，都轉紅。
- 真實殼層：小型板件中位數 19.0 ms、P95 24.5 ms（n=100，已有備用 job）；4 個檔案都撤回且文件是同一個物件；逾時與崩潰後沒有殘留。
- 原生測試、clippy、損壞檔案各 2000 個；IGES 的 `verify:ui`。
- 完整 `npm test`：638 個測試檔中 633 個通過、5 個略過；7277 項通過、0 失敗、30 略過（約 67 分鐘，略過的不算通過）。

**過程中發現**：
- **主程式被強制結束時殘留暫停的 worker**（前一階段的缺陷）：3 次驗收中出現 2 次。改為建立時就在 Job Object 內；之後在 job 啟動期間強制結束 40 個主程式，沒有殘留。
- **殼層旁的 `craft-worker.exe` 是舊的**：建置桌面版不會更新它，新方法因此被當成拒絕。

**未解決**：
- 真實殼層在 WebView2 被強制省電時，小呼叫中位數四輪中有兩輪各一回合超標（2.6、2.7 ms，上限 2.5 ms）。計時在第一個讀檔 job 之前；門檻沒有改，原因仍未查。
- `phase3-worker-crash.js` 有一段時間時好時壞：含這次改動 3 次都逾時，換回修改前的三個檔案 2 次中 1 次逾時；之後含這次改動連過 8 次。失敗時新 worker 在 30 秒內沒有開機，單獨反覆換 worker 28 次則都正常（約 0.9 秒）。原因未查明，再出現時先看 `bootError` 與電腦負載。

**紅隊四問**：
1. 輸入：損壞檔、非 IGES、空回覆、別的呼叫的回覆、啟動太晚的 job 都有測試。
2. 幾何：封閉外形與未封閉的曲面，兩邊的判斷以比對驗證。
3. 依賴鏈：`probeIges` 已列入 `reads_files`，常駐 worker 會拒絕。
4. 真實性：瀏覽器測試只替換原生的答案，重建與撤回都是真的；真實殼層用真正的 worker。

## 2026-12-23 — 讀檔 job 啟動變慢的原因與預先啟動（ADR 1002）

**原因**：這台電腦同時執行 SentinelOne 與 ESET，每個新行程都要檢查。
- 直接啟動、立刻結束，各 100 次：`hostname.exe` 中位數約 102 ms，`craft-worker` 約 168 ms；其中建立行程只要 8 ms。每次啟動 SentinelOne 用掉 43／59 ms CPU，ESET 21／33 ms。
- 已排除：worker 所在的資料夾與磁碟（四處都是 106～114 ms）、電腦忙碌、Defender（沒有執行）。
- 不能確定：12-22 為何量到 14／27～32 ms；兩套防護各佔多少（沒有關閉防護對照）。

**改動**：用掉一個讀檔 job 後，在背景先啟動下一個；`prepare_file_job` 可在選檔前先備好第一個，目前沒有呼叫端。做法與量測見 [ADR 1002](docs/adr/1002-file-job-sandbox-and-fuzz.md) 第 2 節第 12 點與第 5 節。

**結果**（release，各 40 次，兩輪，中位數）：讀小型 IGES 由 122～125 ms 降到 9.9～12.0 ms；檔案一個接一個時補位來不及，為 109～122 ms。待命行程的專用記憶體約 12 MiB。

**驗證**：
- 格式、clippy 通過；`craft-protocol` 15、`craft-worker` 5、`craft-host` 44 項全過；損壞檔案各 2000 個，主程式與常駐 worker 不受影響；桌面版 9 項通過。
- 突變 7 項：不使用備用、交出已結束的備用、沿用舊記憶體上限、沿用舊資料夾、不補位、主程式關閉後殘留、備用不在容器內。「沿用舊資料夾」第一次沒被抓到，補上檢查後轉紅；其餘第一次就轉紅。
- 真實殼層 3 輪：後兩輪 16/16。第一輪在 WebView2 被強制省電時，小呼叫中位數 2.9、2.7、2.1 ms，超過 2.5 ms；門檻沒有改，原因仍未查。計時在第一個讀檔 job 之前完成，當時沒有備用行程。

**紅隊四問**：
1. 輸入：備用的 job 在等待期間被結束、上限或資料夾改變，都不會交出舊的。
2. 幾何：不涉及。
3. 依賴鏈：備用的走同一條啟動路徑，測試確認它在容器內。預先啟動失敗只記錄，下次讀檔當場啟動並回報原因。
4. 真實性：都用真正的 worker 與容器；主程式在備用啟動中的不同時間點關閉，都沒有殘留行程或資料夾。

**沒有驗證**：大檔案；沒有重跑完整 `npm test`（沒有改到 TypeScript 程式）。

## 2026-12-23 — 讀檔 job 補強與損壞檔案測試（ADR 1002）

**起因**：兩個工作階段各自做完「讀檔 worker 降權」。`main` 採 AppContainer，另一份（受限權杖，提交 `2820c08`，只在本機分支）沒有合併。使用者裁決以 `main` 為準，移植另一份獨有的部分，再補三項加強。做法見 [ADR 1002](docs/adr/1002-file-job-sandbox-and-fuzz.md) 第 2 節第 7、9、10、11 點。

**驗證**：
- **原生測試**：格式、clippy（警告視為錯誤）通過；`craft-protocol` 15、`craft-worker` 5、`craft-host` 42 項加損壞檔案 2 項全過。桌面版 9 項通過。
- **容器內自我回報**：自己的資料夾可寫可讀；別的 job 的資料夾 `PermissionDenied`；啟動程式失敗（1816，行程數上限）；看不到使用者的環境變數。host 啟動同一個程式成功。
- **突變**（各改壞一處，對應的測試都轉紅；還原後全綠）：不檢查容器、誤判在容器內、誤判不在容器內、拿掉行程數上限、資料夾開放給所有容器、不回報記憶體超限、行程結束後不刪資料夾、不清遺留資料夾、不傳資料夾路徑。
- **損壞檔案各 2000 個**（記憶體上限設 1 GiB）：
  - IGES：447 個結果相同、1543 個不同、10 個被拒絕，沒有 job 被結束。
  - BinTools：12 個相同、491 個不同、1213 個被拒絕、284 個因記憶體超限結束，單獨重讀也一樣。
  - 主程式與常駐 worker 都沒受影響。

**啟動時間**（release，n=40，加強前後交錯各 6 組，中位數）：讀檔 job 加強前 125.8～129.2 ms，加強後 127.2～131.8 ms，約多 2～3 ms；一般 job 都是 64～72 ms。兩者都比 ADR 1002 第 5 節（27～32、14 ms）慢很多，未改的版本也一樣，所以不是這次造成的；原因未查。

**真實殼層驗收**（`verify-shared-buffers.mjs`，5 輪）：
- 前三輪在「重新載入」失敗：檢查假設重新載入後沒有任何 `craft_invoke`，但原生路由開啟後，頁面開機時自己會送小呼叫。改為驗證兩次大呼叫都走共享緩衝區且沒有退回警告（第一次改用的計時清單被 Vite 模組塞滿，第三輪因此仍失敗）。
- 第三輪另有「小呼叫，一般排程」中位數 2.8、2.7、2.2 ms，超過 2.5 ms；其餘四輪為 1.4～1.6 ms。門檻沒有改，原因未查；這次沒有改到這條路徑，但沒有另做對照。
- 最後兩輪 16/16 通過：4.8 MB 中位數 5.6～6.5 ms。

**修正既有測試**：`cancelling_a_file_job_leaves_no_process` 在本機時好時壞。它以 PID 能不能開啟判斷行程還在不在，但別的程式握著 handle 時，已結束的行程也開得了。改為檢查行程是否仍在執行。

**紅隊四問**：
1. 輸入：損壞檔案測試涵蓋；讀檔方法送錯 worker 會被拒絕；job 標頭缺少或不是數字會被拒絕。
2. 幾何：不涉及。
3. 依賴鏈：資料夾建不起來就沒有 job，不退回共用資料夾；新讀檔方法必須列入 `reads_files`，ADR 已註明。
4. 真實性：都用真正的 worker 與容器。損壞檔案測試只證明主程式不受影響，不證明 OCCT 沒有記憶體錯誤。

**推送後補記**：`file-jobs` 手動執行通過（run 51215364544）；Windows Server 上的專用資料夾在 Native CI 通過。

**沒有驗證**：沒有重跑完整 `npm test`（沒有改到 TypeScript 產品程式）。

## 2026-12-22 — 桌面版開啟原生路由（裁決 6）

**裁決**：使用者選「M1 實機 E2E 數據達標後，先開既有原生方法，並保留失敗即退回 WASM」，並在我指出 M1 尚有兩項 Go 未在真實殼層勾選（高水位重啟用 8 MiB 注入門檻、頁面端崩潰只用假 IPC）後，仍決定開啟。

**改動**：`NATIVE_ROUTING_ENABLED` 改為 `true`。走原生的方法不變：`init`、`setLocale`、`setBlobs`、`addBlob` 雙寫並回傳 WASM 的答案，`echoBlobs` 只走原生。瀏覽器版沒有桌面橋接，不受影響。

**驗證**：
- `transport.test.ts` 13 項通過。改回 `false` 的突變使新測試轉紅。
- 真實殼層（debug `desktop.exe`，載入本專案自己的 dev server）：
  - 開機後 `nativeActive` 為真，殼層底下有兩個 `craft-worker`（常駐加待命）。
  - 包住 `callNative` 計數，`setLocale` 與 `echoBlobs` 都實際送到原生並成功。
  - 送一個原生端無法編碼的雙寫（`setBlobs(12345)`），原生路由在本次執行關閉，頁面顯示「原生幾何引擎暫時無法使用……已改用內建引擎繼續運作」，之後的呼叫照常走 WASM。
  - 關閉殼層後沒有殘留的 worker。

**沒有驗證**：
- 開機時的 `init` 是否送到原生：計數器是開機後才裝上的，只知道開機期間沒有觸發退回。
- 真實殼層的 release 組。
- worker 在呼叫途中崩潰時頁面端的退回。

**環境陷阱**：5391 被 3D-Builder 專案的 dev server 佔用。debug 殼層的 `devUrl` 寫死 5391，直接開會載入另一個專案的頁面。這次以 `TAURI_CONFIG='{"build":{"devUrl":"http://127.0.0.1:5491"}}'` 建置，並在 5491 開本專案的 dev server。

## 2026-12-22 — 讀檔 job 的 AppContainer 降權與 CraftFrame fuzz（ADR 1002，M2 前提）

**裁決（使用者，同日）**：AppContainer；只套用讀檔的一次性 job；記憶體 4 GiB、不設 CPU 上限；fuzz 只做 `CraftFrame`，BinTools 改記為待辦「BinTools 隔離」。

**查證後更正路線圖**：路線圖寫「至少 Low integrity」並要求「讀不到使用者檔案系統」，兩者矛盾。Low integrity 只擋寫入，所以採 AppContainer。

**做法**：見 [ADR 1002](docs/adr/1002-file-job-sandbox-and-fuzz.md)。

**驗證**：
- **容器內自我回報**：在 AppContainer 內，讀使用者暫存檔得到 `PermissionDenied`，寫檔得到 `PermissionDenied`，連本機埠得到 `TimedOut`；host 對同一檔案、同一個埠都成功。
- **真實 worker**：`igesReadProbe` 在容器內讀損壞的 IGES 樣本，得到 5 面，與未降權時相同。上限調為 256 MiB 時，讀檔 job 配置 512 MiB 失敗，`Compute` job 同樣的配置成功。
- **突變**：拿掉 AppContainer 屬性、拿掉記憶體上限、在 `decode` 植入 panic，三者都使對應的測試轉紅。
- **`frame_mutation`**：20 萬筆輸入中 12,461 筆可解碼，往返全部穩定。
- **全部測試**：`craft-host` 39 項、`craft-protocol` 15 項全過；Windows Clippy（警告視為錯誤）通過；Linux 目標的 `cargo check` 通過；Tauri 端的 `cargo check` 通過。

**量測**（release，各 40 次，兩輪）：

| 種類 | 啟動加初始化中位數 | P95 |
|---|---|---|
| `Compute` | 13.96～14.30 ms | 123～127 ms |
| `ReadsFiles` | 27.10～31.69 ms | 136～139 ms |

**過程中發現**：
- **測試會跑到舊的 worker**：`cargo test -p craft-host` 不會重建 `craft-worker`。`target/debug` 裡的 worker 停在 12-20，沒有 `igesReadProbe`，第一次跑得到「unknown method」。改原生 worker 後，要先 `cargo build -p craft-worker` 再測 host。
- **本機無法跑 cargo-fuzz**：Windows MSVC 的 libFuzzer 需要 Visual Studio 的 ASan 元件，即使 `-s none` 也連結不了。所以真正的 fuzz 放在 Linux CI，本機改用穩定版的突變測試檢查同一性質。
- **Tauri 端要先重新 stage 啟動器**：檢查 Tauri 端前，必須先 `npm run stage-mcp -w @3db/desktop`。品牌更名後，忽略資料夾 `binaries/` 裡只有舊名的啟動器，Tauri 的建置腳本找不到 `3d-craft-mcp`。
- **工具鏈變動**：本機新增 nightly 工具鏈、`cargo-fuzz` 0.13.2、`x86_64-unknown-linux-gnu` 標準函式庫；rustup 自動更新到 1.29.4。

**未完成**：
- `native-fuzz.yml` 還沒在 GitHub 上跑過。
- STEP 讀檔器在容器內的行為還沒驗證。
- Tauri capability 與 `csp: null` 還沒處理。

## 2026-12-22 — worker 的回覆通道與 stdout 分離（ADR 1001，M2 第一項）

**重現**：新增 `stdoutProbe` 後、修正前，`reply_channel` 測試失敗：`KernelCrash: worker exited: bad frame length 2021161080`。另以 15 個正常與損壞的 IGES 檔實測 OCCT 讀檔器，每一個都印 `Total number of loaded entities N.`，所以不只有「帶警告的檔案」會破壞資料流，任何 IGES 檔都會。

**做法**：見 [ADR 1001](docs/adr/1001-worker-reply-channel.md)。

**驗證**：
- 四種寫法（`std::cout`、`printf`、`println!`、標準輸出 handle）各 1 MiB，連續 3 輪，之後的回覆逐位元組正確，worker PID 不變；經共享緩衝區也通過。
- 損壞的 IGES 樣本（方塊的三筆幾何被截短，6 面剩 5 面）經真實 worker 連讀 100 次，結果與訊息每次相同，PID 不變；下一次無關呼叫沒有訊息。
- **樣本沒有產生 warning**：15 個檔案連同損壞的都只送出一則 info。warning、alarm、fail 與 200 則上限改由 `messageProbe` 經 OCCT 真正的 messenger 驗證，不是由讀檔器產生。
- worker 的 stdout 為管道、`NUL` 或繼承時，關閉 stdin 後都以 0 結束。
- craft-protocol 14、craft-worker 5、craft-host 15＋14＋3、桌面 9 項通過；fmt 與 clippy（`-D warnings`）無警告。
- 真實殼層驗收跑了 6 輪：第 1、2 輪各 14/15，第 3～6 輪 15/15。4.8 MB 中位數 5.3～7.2 ms（WebView2 被強制省電時 5.6～7.7 ms），小呼叫 1.3～1.6 ms。
  - 第 1 輪失敗在「重新載入會釋放緩衝區」：洩漏量是 0，失敗的是對照值下限（host 量到 62.1 MiB，要求 ≥ 64；期間有執行緒結束會少約 2 MiB）。對照下限改為 > 48，同時把洩漏上限由 < 64 收緊為 < 24 MiB，這樣只漏一塊 32 MiB 也抓得到。
  - 第 2 輪失敗在 WebView2 被強制省電時的小呼叫，三回合之一中位數 2.8 ms（門檻 2.5）。**門檻未改。** 與修改前的 worker 交錯各跑 4 次對照，此情境下新舊都會出現 2.3～3.2 ms；兩者在 host 層逐次交錯 5000 次的中位數為 143～155 µs（新）與 147～155 µs（舊），看不出差異。所以判定是 WebView2 降速下原本就有的波動，**仍可能再出現**。對照中新 worker 有一次整輪偏慢（4.8 MB 最高 10.1 ms，連正常排程的小呼叫也到 2.9 ms），原因未查明。

**紅隊四問**：
1. 輸入：`stdoutProbe` 上限 4 MiB、`messageProbe` 上限 10 萬，超過即拒絕；非 UTF-8 訊息以替代字元轉換，不會讓回覆失敗。
2. 幾何：不適用，未改幾何運算。
3. 依賴鏈：`RpcResponse` 新欄位經 worker → host → 殼層，管道與共享緩衝區兩條路徑都有測試；TypeScript 端尚未使用。
4. 真值：全部經真實 `craft-worker.exe`，IGES 樣本由 WASM 核心匯出後截短。

## 2026-12-22 — 殼層與 worker 退出 Windows 省電排程（ADR 1000）

使用者裁決：退出省電排程。

### 1. 先量哪些行程有影響（release 殼層，每格 N=150，4.8 MB 往返中位數／小呼叫中位數）
| 強制省電的行程 | 結果（ms） |
|---|---|
| 無 | 5.6／1.5 |
| 只有殼層 | 6.1／1.9 |
| 只有 worker | 6.6／1.6 |
| WebView2 全部 6 個 | 6.8／1.4 |
| 全部 | **8.2／2.9** |

- 只有整個程式一起被降速才超標，所以只處理自己的殼層與 worker，不改 WebView2 的省電行為（它的 renderer 與 GPU 行程有 Chromium 自己設的旗標）。
- 設定放在 host 啟動 worker 的地方（`craft-host/src/power.rs`）；原生路由預設關閉時不會執行，不多耗電。

### 2. 驗收（`scripts/verify-shared-buffers.mjs`，連跑 3 次全過）
- 腳本不再固定排程，改為讀回殼層與 worker 的排程設定，並加測「WebView2 強制省電」。
- 由 Windows 決定排程：中位數 5.2～5.8 ms、P95 6.1～7.5；小呼叫 1.4～1.5 ms。
- WebView2 強制省電：中位數 5.5～7.1 ms、**P95 8.1～9.4**；小呼叫 1.4～1.7 ms。以中位數判定為達標。
- 記憶體、並行、崩潰、取消、熱替換、重新載入、console 錯誤全過。
- **未重現**：Windows 自動降速這次沒有發生（最小化視窗也沒有），所以證據是讀回的設定加上強制降速的對照，不是「自動降速發生後仍達標」。

### 3. 測試
- 新增 `the_host_and_every_worker_stay_out_of_power_saving`：讀回 host、常駐、待命與一次性 worker 的設定；對照組為直接啟動的 worker，設定為未決定。
- Rust 格式、clippy（`-D warnings`）、`craft-protocol` 13、`craft-worker` 5、`craft-host` 15＋13、桌面 crate 9 項通過。沒有改 TypeScript 產品程式，未重跑完整 `npm test`。

## 2026-12-22 — 共享緩衝區接入產品（ADR 1000），M1 `< 8 ms` 通過

### 1. 內容
- 頁面與 `craft-worker` 映射同一對 WebView2 共享緩衝區（各 32 MiB），指令只傳長度。設計與規則見 [ADR 1000](docs/adr/1000-shared-buffers-page-to-worker.md)。
- 協議 `encode_into`／`decode_shared`；worker `mapShared`／`callShared`；host `Supervisor::invoke_shared`；殼層 `craft_shared.rs`；前端 `nativeExchange.ts`。
- 原生路由維持預設關閉（裁決 Q1）。

### 2. 真實殼層驗收（release，`scripts/verify-shared-buffers.mjs`，連跑 3 次全過）
| 項目 | 結果 |
|---|---|
| 4.8 MB 往返，9 輪中位數／P95 | 5.3～5.5／6.1～6.4 ms（接入前約 120 ms） |
| 小呼叫，9 輪中位數 | 1.3～1.5 ms |
| 1,000 次後 `PrivateUsage` 成長 | host 0.1 MiB、worker 0.4 MiB |
| 重新載入 10 次 | 都恢復，位址空間成長 0（對照：一對為 64～66 MiB） |
| 並行 20、容量邊界、崩潰、取消、熱替換、console 錯誤 | 全過 |

### 3. 未固定排程時曾經不過，根因是 Windows 省電排程
- 固定排程之前，4 次完整驗收有 2 次不過：大框中位數最高 8.5 ms、小呼叫 2.8～3.0 ms。所有呼叫一起變慢，呈兩種狀態而不是連續的雜訊。
- 對照：同一次執行內把整個程式樹切到 EcoQoS，中位數為 8.2～8.3／2.8～2.9 ms；切回後為 5.2～5.5／1.3～1.5 ms。3 次執行、24 段一致。
- 當時由什麼觸發未直接量到，只觀察到與哪個程式在前景有關。驗收腳本因此固定為正常排程並判定門檻，省電狀態另外列出（8.3～8.4 ms，**不達 8 ms**）。

### 4. 修正一項會隨機失敗的測試
- `job_cancel_lands_while_the_job_is_running…` 在本輪失敗。以改動前的 host 對照，空載時新舊各失敗 3／6，**不是這次引入的**。
- 根因在測試：以 `OpenProcess` 成功與否判斷行程是否存在，但已結束的行程只要還有別的程式握著控制代碼就打得開（實測約 1.6 秒）。改為詢問行程是否已結束，時限不變。修正後 20 次 0 失敗。

### 5. 回歸
- Rust 格式、clippy（`-D warnings`）、`craft-protocol` 13、`craft-worker` 5、`craft-host` 14＋13 項、桌面 crate 9 項通過；`npm run prepush` 通過。
- 完整 `npm test`（2026-12-22，未提交時的本次程式碼，4 個 worker）：636 個測試檔全部通過，**7261 項通過、0 失敗、30 跳過**（跳過的不算通過）。以可接續的執行器 `node out/dashboard/run-tests.mjs` 執行（逐檔落盤，未納入版本庫）：前 3 個檔完成後刻意中斷再接續，其餘 633 個檔接續後約 57 分鐘跑完，期間程式碼指紋未變。
- 桌面 crate 的 `cargo clippy` 有 1 則建議（`roots.rs:177` `manual_async_fn`），該檔本次未改，CI 也不檢查。

## 2026-12-22 — M1b 第 6 項：真實殼層 E2E 量測完成，4.8 MB 往返未達 `< 8 ms`

### 1. 環境與做法
- 主機 `ws61`（16 邏輯核心）。OCCT 由原始碼建置；`desktop.exe` 以 `cargo build`（`TAURI_CONFIG` 移除 `externalBin`／`resources`，不含 MCP）；頁面由 Vite dev server（`127.0.0.1:5391`）提供。
- release 組：`cargo build --release` 建 `craft-worker` 與 `desktop`，worker 與 46 個 DLL 複製到 `apps/desktop/src-tauri/target/release/`，量測腳本加 `--exe` 指向它。
- 每次 `--n 200 --warmup 10`；單位為每次 `craft_invoke` 往返毫秒。

### 2. 結果
| 組態 | `memoryProbe` 中位數／P95 | `echoBlobs`（4,800,000 bytes）中位數／P95 |
|---|---:|---:|
| debug 1 | 1.8／2.3 | 146.7／185.8 |
| debug 2 | 1.8／2.2 | 141.7／162 |
| debug 3 | 2.1／3.6 | 113.4／120 |
| release 1 | 1.7／2.8 | 121／155.8 |
| release 2 | 1.7／2.8 | 113.7／137.9 |
| release 3 | 1.9／2.4 | 129.4／156.6 |

- **M1 `< 8 ms` 門檻未通過**：大框中位數 113～147 ms，約為門檻的 14～18 倍；小呼叫約 2 ms。
- release 與 debug 區間重疊，編譯最佳化不是主因。分段結果見第 3 節。
- 原生路由維持預設關閉（裁決 Q1）。
- 原始輸出在 `out/e2e-desktop*.json`（未納入版本庫；第一次 debug 為 `e2e-desktop.json`）。

### 3. 大框往返分段（release，單位 ms，中位數）
| 區段 | 量法 | 結果 |
|---|---|---:|
| 頁面 → Rust 上傳 4,688 KiB | 送無效魔數的框，Rust 立即拒絕，不經 worker（N=60） | 74.8（P95 98.4） |
| host ↔ worker 往返 4.8 MB | 獨立程式直接呼叫 `Supervisor`，無 WebView（N=200，3 次） | 7.6～8.1 |
| Rust → 頁面回傳 | 相減推得：同輪全程 148.1 − 74.8 − 約 8 | 約 65 |

- 上傳隨大小約線性成長：64／256／1024／2048／4688 KiB 為 2.7／5.8／19／34.1／74.8 ms，約 16 ms／MiB；空框 1.9 ms。
- **約 95% 的時間在 WebView2 ↔ Tauri 這一段**，不在管道或 Rust 編解碼（單次編碼約 1.2 ms、解碼加複製約 1.3 ms，已含在 host ↔ worker 內）。
- raw IPC 走自訂協定，沒有退回 `postMessage`（頁面未出現退回警告）。
- **已排除的假設**：`wry` 0.57.0 以 1,024 bytes 緩衝區逐段讀取請求內容，曾懷疑是上傳慢的原因。對照組以同一個執行檔、環境變數切換緩衝區（正反順序各一輪，上傳 N=50、往返 N=60），結果沒有改善：
  | 讀取緩衝區 | 上傳 4,688 KiB 中位數（兩輪） | 往返 4.8 MB 中位數（兩輪） |
  |---|---:|---:|
  | 1,024 bytes（原始） | 66／69.8 | 113／114.5 |
  | 64 KiB | 83.3／68.6 | 150／114 |
  | 1 MiB | 70.8／68.6 | 116.1／115 |
- 因此修補 `wry` 的讀取迴圈沒有用。時間花在 `wry` 讀取之外的 WebView2 自訂協定傳遞，內部位置未再細分；回傳慢的原因同樣未查明。
- 只把 host ↔ worker 管道換成共享記憶體，最多省約 8 ms，不能達標；反之，WebView 段降為 0 時，現有管道本身也已約 8 ms。要達到 `< 8 ms` 兩段都須處理。
- 上表的頁面分段為 1 輪（第 2 輪因使用者要求關閉視窗而中止）；其後對照組 6 輪的上傳 66～83 ms、往返 113～150 ms 與之相符。

### 4. WebView2 共享緩衝區探針（專案外，release，3 輪，單位 ms）
| 路徑（4.8 MB 往返） | 中位數（3 輪） | P95（3 輪） |
|---|---:|---:|
| 固定共享緩衝區，只傳遞、不經 worker | 5.4／5.2／4.9 | 7.2／6.9／7.1 |
| **固定共享緩衝區＋真實 `craft-worker`** | **17.3／16.0／16.6** | 20.5／19.4／20.9 |
| 每次新建緩衝區推送（僅 Rust → 頁面） | 7.6／6.8／7.1 | 8.3／7.4／7.9 |
| 現行 `craft_invoke`（同輪對照，N=40） | 121／118.9／119.3 | 133.3／127.3／130.5 |

- 做法：`ICoreWebView2Environment12::CreateSharedBuffer` 建請求、回覆各一塊 8 MiB，以 `ICoreWebView2_17::PostSharedBufferToScript`（可讀寫）交給頁面一次後重複使用；每次呼叫只送一個小 `invoke` 通知長度。N=100、暖機 10；計時含兩端複製。固定緩衝區與現行路徑每次以不同內容比對全部 4.8 MB，推送路徑抽查頭、中、尾，皆無不符。
- **完整往返由約 120 ms 降到約 17 ms（約 7 倍），仍未達 `< 8 ms`。** 頁面兩端複製約 1.4 ms，其餘在 Rust 端：host ↔ worker 管道約 8 ms，加上編解碼與數次整塊複製。
- 只傳遞約 5 ms，因此達標需把 host ↔ worker 與編解碼合計壓到約 3 ms；第 5 節以 worker 直接映射驗證可行。
- 探針未處理並行呼叫、超過容量的框、頁面重新載入後重新交付緩衝區、非 Windows 平台；接入產品前都要設計。

### 5. worker 直接映射共享緩衝區探針（專案外，release，3 輪，單位 ms）
| 路徑（4.8 MB 完整往返，經真實 `craft-worker`） | 中位數（3 輪） | P95（3 輪） |
|---|---:|---:|
| **worker 直接映射，第一批** | **6.9／5.9／5.9** | 9.0／8.0／8.2 |
| **worker 直接映射，第二批** | **6.0／5.3／5.5** | 6.9／5.9／6.8 |
| 共享緩衝區＋管道傳資料（第 4 節做法，同輪對照） | 17.5／15.4／16.3 | 20.1／16.7／18.2 |
| 現行 `craft_invoke`（同輪對照） | 119.5／117.8／124.8 | 128.7／123.6／141.1 |

- 做法：host 以 `ICoreWebView2SharedBuffer::FileMappingHandle` 取得 mapping handle，`DuplicateHandle` 給 worker，worker `MapViewOfFile` 一次；之後管道只傳長度。worker 在共享記憶體上就地解碼，走原本的 `handle()`（`echoBlobs` 仍複製一次 blob），再把回覆直接編碼進共享記憶體。每批 N=100、暖機 10，每次換內容並比對全部 4.8 MB，無不符。
- **探針的中位數全部低於 8 ms；P95 第一批為 8.0～9.0 ms，第二批低於 7 ms。**
- **這是可行性證據，不是 M1 驗收**：產品的 `craft_invoke` 未改，仍約 120 ms。須接入產品後以 `scripts/measure-desktop-e2e.mjs` 重量，才能宣稱達標。
- 接入時必須處理：熱替換或崩潰後的新 worker 重新映射；頁面重新載入後重新交付；並行呼叫（單一對緩衝區一次只能服務一個呼叫）；超過容量的框退回管道；頁面在 worker 讀取時改寫內容（就地解碼須防範檢查後被改）；非 Windows 平台退回現行路徑。

### 6. 附記
- 2026-12-20 記錄的殼層啟動卡死，本次在使用者終端與代理殼層都未出現。
- 使用者第一次執行得到 `CDP error: Execution context was destroyed`，之後 6 次皆成功。原因：腳本在視窗仍是空白初始文件時就開始執行（重現時另見 `Origin header is not a valid URL`）。`scripts/measure-desktop-e2e.mjs` 已改為等頁面載入完成才量測；修正後由其衍生的分段腳本成功跑完 7 次，原腳本本身尚未重跑。
- 從 Git Bash 執行 `scripts/setup-native-deps.mjs` 會取到 Git 的 `tar`，無法解開 `C:` 路徑；請從 PowerShell 執行並讓 `System32` 在 `PATH` 前面。

---

## 2026-12-22 — seed 88 判定與完整 `npm test` 結果

### 1. seed 88（`tests/phase8/recognize-shared-blend-rebuild.test.ts`）：本輪未能重現
- 同步後 `main`（`3bb6c5f`）單獨跑該檔：7／7 通過（205 秒）。
- 同步前 `0bf15fa` 乾淨 worktree（另行 `npm ci`）單獨跑同一檔：7／7 通過（206 秒）。
- `3bb6c5f` 完整 `npm test`：該檔未失敗。
- 2026-12-21 那次紅燈的根因**未查明**；三次通過不代表已修復，也不據此標為「既有」。AGENTS.md 2026-11-26 記過此種子在 CI 上會變動。

### 2. 完整 `npm test`（16 邏輯核心，`maxWorkers` 4，2628 秒）
- 測試檔 629 通過、1 失敗、5 跳過（共 635）；測試 7249 通過、1 失敗、30 跳過（共 7280）。
- 唯一失敗：`packages/io/test/names.test.ts`「leaves an untouched new document out of the browser tab title」。
- **根因**：`a0aeaa2`（品牌改名）把 `windowTitle` 改為 `3D-Craft`，未同步更新本測試。同一檔在 `0bf15fa` 為 4／4 通過，屬改名引入的退步。
- **修正**：測試期望值改為 `3D-Craft`（4 行）；單檔 4／4 通過、`npm run typecheck` 通過。修正後**未重跑**完整 `npm test`。
- **預防**：改名這類跨套件字串變更，推送前須跑完整 `npm test`（`prepush` 只含型別檢查與 lint，攔不到）。
- **觀察（未處理）**：`packages/drawing/src/pdf.ts` 的 PDF Producer 與 `packages/io/test/stl.test.ts` 所見的 STL 標頭仍為 `3D-Builder`。

---

## 2026-12-21 — 第一次上游同步（3D-Builder `ea1ec1a7..87e7dfae`，依裁決 Q13）

### 1. 分出點
- 3D-Craft 是複製原始碼建立的，不是 git 分支。以上游提交逐一比對 3D-Craft 的第一個提交 `187624a`，在 `packages`／`apps/web`／`apps/mcp`／`tests` 範圍內：`3bd97bb9` 差 7 個檔、`ea1ec1a7` 差 3 個檔、`07974d64` 與 `e587ba9c` 各差 4 個檔。`ea1ec1a7`（F6）的 3 個差異只有改名與 CLI 檔權限，因此確定它是分出點，與上游備忘 `docs/archive/3d-craft-handoff-2026-12-21.md`（上游版本庫）「複製後套用 F6 修正」的記載一致。

### 2. 帶進與略過
- **帶進 6 個程式提交**（cherry-pick，各自保留原訊息並註明上游雜湊）：`331e7f53` 螺牙切刀兩端延伸、`85554008` offsetSurface 複製模式與 MCP featureMs、`04842ad9` flatSurface／fillSurface 逐邊連續／縫合實體命名（ADR 0304，**Schema 97 → 98**）、`424ae73b` 鏡射／陣列種子串接與 MCP 重建逾時、`9f5b05b5` flatSurface 可見性與面來源對應、`1f35fa6d` 草圖尺寸守門與尺寸顯示。
- 各提交對 `DEV_LOG.md`、`handoff.md` 的修改不帶進（兩邊是各自專案的紀錄，衝突也只在這兩檔）；`docs/repository-inventory.md` 以 `npm run docs:sync` 重新產生。
- **略過 5 個**：版號 `07974d64`、`fd2a7de3`（3D-Craft 桌面版維持 `0.12.0`，發行屬使用者另行決定的事項）；發行紀錄 `e587ba9c`、`87e7dfae`（記上游安裝包的發行與升級基準，含 release workflow 的基準版號）；`79ddb23f`（上游自己的 3D-Craft 交接備忘，內容已由本次同步取代）。
- 帶進後逐檔與上游 `87e7dfae` 比對：40 個變更檔中 36 個與上游完全相同；其餘 4 個的差異全是 3D-Craft 自有內容（`store.ts` 的 M1 `EngineTransport`、`worker.nativeFallback` 字串兩語、MCP 版號 `0.12.0`）。

### 3. 驗證
- `npm run prepush`（typecheck、`lint:rules`／`lint:deps`／`lint:i18n`／`lint:repo`）通過。
- 同步提交涉及的測試 10 個檔 141 項、MCP 測試 4 個檔 39 項（`feature-volumes`、`instructions-2d-flow`、`verify2d`、`verify2d-angles`）全過；`npm -w @3db/mcp run build` 成功。MCP 測試必須從儲存庫根目錄執行：在 `apps/mcp` 內執行時 `verify2d` 因找不到 `tests/golden` 失敗 5 項，屬執行位置錯誤，不是退步。
- 所有引用 Schema 版本的測試檔（86 個檔、1310 項）全過。
- **未跑**：完整 `npm test`、`verify:ui`、Native CI 以外的原生測試（本次未改 Rust）。上游 `1f35fa6d` 的作者建議推送前補跑 `verify:ui`（改到繪圖疊加層，`AGENTS.md` 2026-10-19 第 7 條），本次未執行。

### 4. 對工作資料夾的影響
- 主資料夾有另一個工作階段未提交的改名，其中 `apps/web/src/state/store.ts`、`packages/i18n/src/{en,zh-TW}/help.ts` 也被本次同步修改（改名的行與同步的行不同）。該工作階段 pull 前須先調和，提交時一併執行 `npm run docs:sync`。

## 2026-12-20（M2 day-1 探針與 GitHub Actions 實測）— `BinTools` 跨引擎互通通過、Native CI 所有 job 綠燈（含手動 `m0-bench`）

> 使用者於決策頁（`docs/next-decisions.html`，本機未提交）全選 A：真實殼層 E2E 由使用者在其桌面或另一台實機執行；M2 day-1 互通探針並行；文件同步後提交推送；手動觸發 `m0-bench` 觀察（不阻擋其他項）；Windows release 依 2026-12-20 指示暫緩；原生路由維持預設關閉（待 M1 真實 E2E 通過後再開）。本節對應之原生 FFI／探針程式碼為本機未提交變更（本次只提交三份文件，見 `handoff.md` §3）。

### 1. GitHub Actions 實測
- **原生 CI（`native-ci.yml`）**：
  - run `50586653492`（commit `632e088`，push）：`windows-format-lint-test` **success**（1m29s）；`cross-platform-check`（ubuntu／windows／macos）皆 **success**；`m0-bench` 依事件條件 **skipped**。
  - run `50587978221`（同 commit `632e088`，手動 `workflow_dispatch` + `run_bench=true`）：`windows-format-lint-test` **success**（05:50:45→05:52:36Z，1m51s；cache hit，provisioning 1s）；三平台 `cross-platform-check` 皆 **success**（ubuntu 14s、windows 43s、macos 16s）；`m0-bench`（job `156095384626`，05:50:46→06:03:49Z，13m03s）**success**：`m0_vertical_benchmarks_and_ground_truth_verification` **1 passed、0 failed**（測試本身 698.80s，debug profile）。實測輸出摘要：基準 1 總耗時 `26,866.37 ms`（每輪 `1,343.32 ms`）、`PrivateUsage` `5.65→134.27 MiB`（`+128.62`，`6.431 MiB/次`）；基準 2 匯入 5 檔 `13,130.17 ms`、平行 10 輪 `136,128.73 ms`（每輪 `13,612.87 ms`，單執行緒對照每輪 `23,761.97 ms`、`6,890,742` 三角形）；基準 3 `2,000` 格 `72,322.28 ms`、`12,720` 格 `474,969.54 ms`、記憶體成長 `+0.30`／`+0.50 MiB`。此為 GitHub runner 的 debug profile 數值，不與 M0 release 基準表直接比較速度倍率；所有測試內門檻斷言皆通過。
- Windows release workflow（`windows-release-package.yml`）依使用者指示暫緩，未觸發；不宣稱其封裝與安裝後檢查已驗收。

### 2. M2 day-1 `BinTools` 跨引擎互通探針（通過）
- **實作（本機未提交）**：
  - `native/crates/craft-occt-sys`：`occt_facade.h`／`occt_facade.cpp`／`src/lib.rs` 新增 `FfiBytesOut`、`FfiTriangulationOut`、`bintools_write_bytes`（`BinTools::Write(shape, std::ostringstream)`，含三角形、不含法線，與 `Kernel.shapeBytes` 相同預設）、`bintools_read_bytes`（`BinTools::Read(TopoDS_Shape&, std::istringstream)`）與 `triangulation_counts`（逐面 `BRep_Tool::Triangulation` 計數，不重新網格化）。
  - `native/crates/craft-kernel`：`KernelContext::{shape_to_bytes, shape_from_bytes, triangulation_counts}`；新增 `examples/bintools_probe.rs`（讀入位元組、量測、寫回，輸出 JSON）與整合測試 `tests/bintools_roundtrip.rs`（方塊 round trip、空位元組／亂數位元組拒絕）。
  - 探針：`tests/native-parity/bintools-interop.probe.ts`＋`tests/native-parity/vitest.probe.config.ts`，以 WASM `Kernel.shapeBytes`／`Kernel.shapeFromBytes` 對原生 MSVC `BinTools` 做三跳往返，每跳比對體積、表面積、質心、實體／面／邊／頂點數、三角形數與節點數（門檻 `1e-9`）。輸出寫至 `out/bintools-probe.json`（Vitest 通過時不顯示 `console.log`，依 2026-11-26 規則寫檔）。
- **樣本（皆先以 `Kernel.mesh` 產生三角網格，故網格也隨串流往返）**：`block`（平面方塊）、`filleted-disc`（R15×8 圓盤加 R2 圓角，環面圓角面）、`spline-prism`（含 B-spline 輪廓牆）、`fused-blocks`（布林 Fusion，縫合面）、`split-sphere`（`seamless` 分割球面）、`split-torus`（`seamless` 分割環面）。
- **實測結果（`npx vitest run --config tests/native-parity/vitest.probe.config.ts`，1 passed，3.45 秒）**：
  | 樣本 | 位元組（WASM／原生／WASM 再寫） | 位元內容相同（W→N、N→W） | 體積 | 面積 | 三角／節點（三跳皆同） | 拓樸（實體／面／邊／頂點） |
  |---|---|---:|---:|---:|---:|---:|
  | `block` | 5,092／5,092／5,092 | true／true | 14,400 全等 | 4,080 全等 | 12／24 | 1／6／12／8 |
  | `filleted-disc` | 30,204／30,204／30,204 | false／true | 5,576.37327450704 全等 | 2,085.016638817583 全等 | 636／427 | 1／4／5／3 |
  | `spline-prism` | 7,036／7,036／7,036 | true／true | 5,920.0265913360845 全等 | 2,315.57220381172 全等 | 58／69 | 1／6／12／8 |
  | `fused-blocks` | 11,833／11,833／11,833 | true／true | 18,000 全等 | 5,040 全等 | 28／48 | 1／10／24／16 |
  | `split-sphere` | 22,928／22,928／22,928 | true／true | 3,053.628059289279 全等 | 1,017.8760197630929 全等 | 574／324 | 1／2／6／2 |
  | `split-torus` | 113,273／113,273／113,273 | true／true | 7,402.203300817017 全等 | 2,960.8813203268073 全等 | 3,132／1,700 | 1／4／8／4 |
  - 全域最大差：體積 `0`、表面積 `0`、質心 `4.715952040064899e-18` mm。
  - WASM 端在 `Kernel.shapeFromBytes` 後、呼叫 `Kernel.mesh`（會 clean 後重新網格化）之前，直接以 `BRep_Tool.Triangulation` 逐面計數，確認三角化確實隨原生寫出的位元組保留（6/6 樣本吻合）。
  - 原生端空位元組與亂數位元組皆回傳結構化錯誤（`InvalidInput`／`OcctRefusal`），不崩潰；OCCT 對亂數位元組會在 stderr 印出 `BinTools_ShapeSet::Read: File was not written with this version of the topology`，屬預期診斷。
  - 位元內容差異：`filleted-disc` 由原生 `BinTools::Write` 寫回的位元序列與 WASM 原始寫出不同（長度相同，幾何、拓樸與網格計數全同），不宣稱位元級等價。
- **其他驗證**：`cargo test -p craft-kernel --lib -- --test-threads=2` 4 passed；`cargo test -p craft-kernel --test bintools_roundtrip` 1 passed；`cargo clippy -p craft-occt-sys -p craft-kernel --all-targets -- -D warnings` exit 0；`cargo fmt --all -- --check` exit 0；探針重跑 1 passed。
- **紅隊插曲（已修）**：`bintools_roundtrip` 第一版放在 `craft-kernel` lib 單元測試，與既有 `mem::tests::ground_truth_memory_probe_observes_exact_32_mib_commit_and_release` 在 `--test-threads=2` 下並行時，OCCT 配置使後者量到 `37.426 MiB` 而非 ~32 MiB 而失敗。已移至獨立整合測試檔（各自行程），lib 測試恢復 4 passed；未放寬記憶體門檻。
- **裁決影響**：Q6 的「探針失敗即改用 STEP、`motionSweep` 延後 M4」**不觸發**；M2 `motionSweep` 可續用 `BinTools::Read` 讀 `MotionPartData.shape` 記憶體 B-Rep。

### 3. 真實殼層 E2E 與 release 狀態
- 本機 `desktop.exe` 仍卡在 Tauri/tao 事件迴圈啟動（`app.run()` 後連 `Ready` 都沒有，最小 Tauri 示範程式可重現；與 M1b 程式碼無關），未取得 `out/e2e-desktop.json`；**不宣稱 M1 `< 8 ms` 達標**。
- 依使用者裁決，改由使用者在可啟動桌面殼層的實機執行：`npm run build -w @3db/web` → `node apps/desktop/scripts/stage-native.mjs --dev` → 建置 debug `desktop.exe` → 啟動 Vite dev server（`http://127.0.0.1:5391`）→ `npm run measure:desktop-e2e -- --n 200 --warmup 10`，量測結果寫入 `out/e2e-desktop.json` 後回填 `DEV_LOG.md`。
- Windows release package 依使用者指示暫緩，`windows-release-package.yml` 未執行。

### 4. 文件提交
- 本次授權只提交三份文件：`docs/3d-craft-roadmap.md`、`DEV_LOG.md`、`handoff.md`。原生 FFI、探針程式與 `docs/next-decisions.html` 留在工作樹，下次提交前先詢問使用者。

---

## 2026-12-20（CI 修正）— GitHub Actions Native CI 根因、快取實測與綠燈；release 工作流暫緩

> 使用者指示（2026-12-20）：**發行部份先不在此時進行，待專案完成時再按需求做。** 本輪以 Native CI 綠燈與快取可重用為終止條件；`windows-release-package.yml` 僅有先前提交對齊 OCCT 快取的 restore／save 步驟，未啟動或驗收完整發行流程。

### 1. 根因與實際執行
1. **首次 provisioning 耗時與快取保存時機**：倉庫沒有 `OCCT_PREBUILT_URL` 變數、`native/deps/deps-lock.json` 的 `prebuilt.url` 為空，首次 provisioning 需從原始碼編譯 OCCT 8.0.1 + oneTBB，實測 run `50584134383` 花 23 分 27 秒（05:06:30→05:29:57Z）。`actions/cache@v4` 的 post step 只在整個 job 成功時才保存；先前 provisioning 成功後若測試失敗，這 23 分鐘的編譯成果不會被保存，且當時倉庫沒有任何 `occt-deps-*` 快取可還原。
2. **Cargo 1.100 的 integration test 佈局**：CI 使用 stable `1.100.1`，測試執行檔位於 `target/<profile>/build/<pkg>/<hash>/out/`（本機 Cargo 1.99 為 `target/<profile>/deps/`）。原 `worker_path()` 假設測試檔在 `deps/`、往上一層就是 `target/<profile>/`，在 Cargo 1.100 下找不到 `craft-worker.exe`（run `50581533945`：13 項中 12 項失敗）。已改為沿 `current_exe()` 的祖先目錄尋找，並補上兩種佈局的回歸測試。
3. **Cargo 1.100 的 build script `OUT_DIR` 多一層**：run `50584134383` 在 provisioning 成功且快取保存後，14 項 supervisor 測試仍有 12 項失敗，全部是 `UnexpectedEof`（`craft-worker.exe` 一啟動就結束）。根因是 `target/<profile>/build/<crate>/<hash>/out` 多了一層，`build.rs` 原本的 `out_dir.ancestors().nth(3)` 會解析成 `target/<profile>/build`，OCCT 執行期 DLL 因此被複製到錯誤目錄；`target/<profile>/craft-worker.exe` 找不到 `TK*.dll`／`tbb12.dll`，在進入主程式前即結束，父行程只看到管線 EOF。已新增 [native/crates/craft-occt-sys/src/build_layout.rs](native/crates/craft-occt-sys/src/build_layout.rs) 的 `profile_dir_from_out_dir()`（尋找最近的 `build` 祖先目錄並取其父目錄）與兩種 Cargo 佈局的單元測試，並讓 [native/crates/craft-occt-sys/build.rs](native/crates/craft-occt-sys/build.rs) 改用它部署 DLL。
4. **快取實效（實測）**：run `50584134383` 於 05:29:57–05:30:00Z 保存 `occt-deps-Windows-0cbfd…`（59.99 MiB）；run `50586653492` 於 05:35:22→05:35:25Z 還原該快取，provisioning 只花 1 秒（05:35:25→05:35:26Z），save 步驟因 cache hit 正確略過，Windows job 全程 **1 分 29 秒**並通過。

### 2. 修正內容
1. **`worker_path()` 改為沿執行檔祖先目錄搜尋**（[native/crates/craft-host/tests/supervisor_integration.rs](native/crates/craft-host/tests/supervisor_integration.rs)）：以 `find_worker(exe, name)` 從 `current_exe()` 的父目錄逐層往上找 `craft-worker.exe`，不再假設固定深度；找不到時 panic 並列出所有搜尋路徑。
2. **新增佈局回歸測試**：`worker_lookup_handles_both_cargo_test_layouts` 建立暫存目錄模擬 `target/<profile>/deps/` 與 `target/<profile>/build/craft-host/<hash>/out/` 兩種測試執行檔位置，確認都找得到 `target/<profile>/craft-worker.exe`，且無關路徑回傳 `None`。
3. **Native CI 快取拆成 restore／save 兩步**（[.github/workflows/native-ci.yml](.github/workflows/native-ci.yml) 的 `windows-format-lint-test` 與 `m0-bench`）：
   - 使用 `actions/cache/restore@v4`（id `occt-cache`）與 `actions/cache/save@v4`；
   - 保存步驟放在 provisioning 成功後、format／test 之前，條件為 `success() && steps.occt-cache.outputs.cache-hit != 'true'`，因此後續測試失敗不會丟掉 source build；
   - 快取鍵納入 `native/deps/deps-lock.json`、`native/deps/build-occt.cmake`、`scripts/setup-native-deps.mjs`。
4. **Cargo 1.100 執行期 DLL 部署**（[native/crates/craft-occt-sys/src/build_layout.rs](native/crates/craft-occt-sys/src/build_layout.rs)、[native/crates/craft-occt-sys/build.rs](native/crates/craft-occt-sys/build.rs)）：由 `profile_dir_from_out_dir()` 解析真正的 `target/<profile>`，DLL 部署到 `target/<profile>` 與 `target/<profile>/deps`；無法解析時直接 panic，不再靜默跳過。
5. **Windows release workflow**：先前提交只把 OCCT 快取鍵與 restore／save 步驟和 Native CI 對齊；未啟動該 workflow，也未修改或驗收封裝內容。完整發行流程與舊 `3D-Builder` 名稱／前版 Release 假設依指示待專案完成後再處理。

### 3. 驗證結果
| 項目 | 指令／實測 | 結果 |
|---|---|---|
| 格式 | `cargo fmt --manifest-path native/Cargo.toml --all -- --check` | 通過 |
| Clippy | `cargo clippy --manifest-path native/Cargo.toml --workspace --all-targets -- -D warnings` | 通過 |
| DLL 佈局單元測試 | `cargo test --manifest-path native/Cargo.toml -p craft-occt-sys --lib` | 2 passed |
| 原生測試 | `cargo test --manifest-path native/Cargo.toml -p craft-protocol -p craft-worker -p craft-host -- --test-threads=2` | 14 + 11 + 5 passed |
| 全量守門 | `npm run prepush` | 通過 |
| **GitHub Native CI** | run `50586653492`（Windows `windows-format-lint-test` + 三平台 `cross-platform-check`） | **success**；Windows 1m29s、快取還原後 provisioning 1s、Test step 14 + 11 + 5 passed；三平台 check 通過；`m0-bench` 依事件條件 skipped |
| **GitHub Repository integrity** | run `50584872240`（前一個提交） | success |

### 4. 紅隊與限制
- 未放寬任何測試門檻或 skip 測試；DLL 佈局測試覆蓋 Cargo 1.99 與 1.100 的實際路徑形式，且修正直接移除固定深度假設。
- 快取僅在 provisioning 成功後保存；若 source build 本身失敗，不會保存半成品 SDK。快取鍵包含 provisioning 腳本與建置配方，任一變更會使快取失效並重新進行約 20 餘分鐘的 source build（屬預期行為）。
- 完整 `windows-release-package.yml` 尚未實際執行與驗收；真實殼層 E2E 仍受本機 Tauri/tao 事件迴圈阻塞（見下節）。這兩項未完成前不宣稱 M1 驗收或 release 流程完成。

---

## 2026-12-20（續）— Milestone 1b：M1 收尾修正落地、原生 Go / No-Go 整合測試全綠、真實殼層 E2E 受環境阻塞

> 依 [docs/3d-craft-roadmap.md](docs/3d-craft-roadmap.md) §4 M1b 八項與使用者十題裁決（全選 A）執行。**未完成項**：第 6 項真實 WebView2 殼層量測（環境阻塞，見第 4 節）；`native-ci.yml` 與 release workflow 新步驟尚未在 GitHub 實際跑過。原生路由維持**預設關閉**（Q1），桌面版回歸 100% WASM。

### 1. 交付範圍
1. **失效安全與雙寫**（M1b-1）：[apps/web/src/worker/transport.ts](apps/web/src/worker/transport.ts) 原生路由預設關閉；原生任何失敗（找不到 worker、交握失敗、協定版號不符、`KernelCrash`）即退回 WASM、只回報一次、本次執行不再重試原生；`init`／`setLocale`／`setBlobs`／`addBlob` 同時送兩引擎、回傳值以 WASM 為準。
2. **型別還原鐵律**（M1b-2）：[apps/web/src/worker/frame.ts](apps/web/src/worker/frame.ts) 以 `$map`／`$undefined` 哨兵與數值型別還原（`undefined` 不再以 `d4 00 00` 上線）；Rust [native/crates/craft-protocol/src/frame.rs](native/crates/craft-protocol/src/frame.rs) `restore_sentinels` 對應；跨語言黃金向量 `frame.test.ts` 8 項（VECTOR3 值域逐位元重編碼）。
3. **`craft-host` 重寫**（M1b-3）：[native/crates/craft-host/src/supervisor.rs](native/crates/craft-host/src/supervisor.rs)、[pipe_shm.rs](native/crates/craft-host/src/pipe_shm.rs)、[craft-worker/src/main.rs](native/crates/craft-worker/src/main.rs)：平時預熱待命行程；回應先回、替換在背景（`recycled` 旗標）；session 鏡像 `setLocale`／`setBlobs`／`addBlob`／`removeBlobs`／`retainParts` 並於回放後重設基準；替換預算（預設 3）；崩潰復活；`cancel_active`／`craft_worker_cancel` 不需全域鎖；job channel 獨立（執行中可取消）；`private_bytes` 隨每個回應附帶（不再多一趟 `memoryProbe`）；新探針方法 `booleanProbe`（真實 4 線 6 圈螺牙 Fuse）、`crashProbe`、`spinProbe`、`progressProbe`、`sessionProbe`。
4. **協定補強**（M1b-4）：[native/crates/craft-protocol/src/rpc.rs](native/crates/craft-protocol/src/rpc.rs) `RpcError{name,message,code,params}`、`RpcProgress`、`FLAG_PROGRESS` 多工；`transport.ts` 與 [craft.rs](apps/desktop/src-tauri/src/craft.rs) 兩端比對回應 id；`craft://progress` Tauri 事件；`call_streaming` 以獨立寫入執行緒送 stdin（大框不與讀取互鎖）。
5. **桌面接線**（M1b-5）：新增 [apps/desktop/scripts/stage-native.mjs](apps/desktop/scripts/stage-native.mjs)（`--dev` → `target/debug/`；預設 release → `src-tauri/resources/native/`；實測 release staging：`craft-worker.exe` 0.5 MiB + 46 個 DLL）；[apps/desktop/package.json](apps/desktop/package.json) `dev:before`／`prepare-bundle`、[tauri.conf.json](apps/desktop/src-tauri/tauri.conf.json) `bundle.resources`、[.github/workflows/windows-release-package.yml](.github/workflows/windows-release-package.yml) 新增安裝後 worker 啟動檢查與卸載清單。
6. **真實殼層 E2E 腳本**（M1b-6）：新增 [scripts/measure-desktop-e2e.mjs](scripts/measure-desktop-e2e.mjs)（`npm run measure:desktop-e2e`）：以 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port` 啟動 `desktop.exe`，CDP `Runtime.evaluate` 在頁面內以 `frame.ts` 建框呼叫 `craft_invoke`，量 `memoryProbe` 小呼叫與 4.8 MiB `echoBlobs`（N=200、warmup=10，中位數／P95，輸出 `out/e2e-desktop.json`）；頁面未載入時 30 秒內快速失敗並回報原因。**本機未能取得數據，見第 4 節。**
7. **原生 CI**（M1b-7）：新增 [.github/workflows/native-ci.yml](.github/workflows/native-ci.yml)：Windows（`cargo fmt --check`、`cargo clippy --workspace --all-targets -- -D warnings`、`cargo build -p craft-worker`、`cargo test -p craft-protocol -p craft-worker -p craft-host -- --test-threads=2`）、三平台 `cargo check -p craft-protocol -p craft-host --all-targets`、排程／手動 `m0-bench`；[craft-kernel/Cargo.toml](native/crates/craft-kernel/Cargo.toml) 加 `m0-bench` feature 與 `required-features`。
8. **Go/No-Go 補齊**（M1b-8）：[native/crates/craft-host/tests/supervisor_integration.rs](native/crates/craft-host/tests/supervisor_integration.rs) 重寫為 13 項真行程整合測試（見第 2 節）。

### 2. 測試與量測結果
| 項目 | 指令 | 結果 |
|---|---|---|
| `craft-protocol` 單元測試 | `cargo test -p craft-protocol` | 11 passed（frame 6、rpc 5） |
| `craft-worker` 單元測試 | `cargo test -p craft-worker` | 5 passed（memoryProbe 真值、未知方法／壞 locale、進度框順序、session 鏡像、真實螺牙布林） |
| `craft-host` 真行程整合測試 | `cargo test -p craft-host -- --test-threads=2` | **13 passed**（約 3.1 秒）：echoBlobs 與預熱待命、真實記憶體熱替換、job 取消、**job 執行中取消且常駐 worker 仍可回應**、**崩潰注入復活**、常駐取消、**session 鏡像跨替換**、替換預算、**真實螺牙布林驅動熱替換**、**進度框先於答案**、job 轉送 blobs 與進度、**殺死 host 後 worker 2 秒內消失（孤兒為 0）** |
| 前端 frame 測試 | `vitest run apps/web/test/frame.test.ts` | 8 passed |
| 前端 transport 測試 | `vitest run apps/web/test/transport.test.ts` | 12 passed |
| 既有 WASM 回歸 | `heap.test.ts`、`tests/phase3/crash-*.test.ts` | 3 + 4 + 6 passed |
| 原生格式與靜態檢查 | `cargo fmt --check`、`cargo clippy --workspace --all-targets -- -D warnings` | 全綠（修正 `manual_is_multiple_of`、`ptr_arg`、`too_many_arguments`、`manual_range_contains` 等） |
| 桌面 crate 編譯 | `cargo check`（`apps/desktop/src-tauri`，`TAURI_CONFIG` 覆寫 externalBin/resources） | 通過 |
| 全量守門 | `npm run prepush` | 全綠 |
| **release worker spawn 成本** | `cargo run -p craft-host --example spawn_cost -- <release worker> 20` | 首次 warm-up 78.18 ms；spawn+init 中位數 **23.49 ms**（P95 25.41、最大 26.92）；待命 spawn 中位數 24.36 ms；1 MiB `echoBlobs` 往返中位數 **1.74 ms**（P95 4.08、最大 5.04）。debug worker：spawn 31.18 ms、echo 1.75 ms |
| **真實殼層 E2E（4.8 MiB `echoBlobs`，N≥200）** | `npm run measure:desktop-e2e` | **阻塞，未取得數據**（見第 4 節） |

### 3. 熱替換與韌性實測細節（皆為真實 `craft-worker.exe`，非 mock）
- `real_thread_boolean_drives_hot_swap`：`heap_growth_limit = 8 MiB`，連續呼叫 `booleanProbe`（真實 `revolve_polygon` + `thread_tool` + `boolean(Fuse)`，每次驗 `valid=true`、`solids=1`、`volume>0`、`liveShapesAfterDrop=0`），8 次內觸發 `recycled=true`；由預熱待命 PID 接班、舊 PID 1 秒內消失、繼任者記憶體 `< 200 MiB`、替換後布林仍成功。
- `high_water_hot_swap_replaces_the_process_with_real_memory`：64 MiB 門檻、`retainProbe` 保留 80 MiB 觸發；回覆 < 400 ms 且 `recycled=true`。
- `crash_injection_resurrects_the_worker`：`crashProbe`（`std::process::abort`）→ `KernelCrash`、待命接班、下一呼叫成功。
- `worker_cancel_stops_a_spinning_worker_and_replaces_it`：`spinProbe` 期間 `cancel_active` → `KernelCrash`（`code=cancelled`）、新 PID、可繼續使用。
- `job_cancel_lands_while_the_job_is_running_and_the_resident_worker_stays_responsive`：10 秒 `spinProbe` job 執行中，常駐 `memoryProbe` < 1 秒、`cancel_job` 後收到 `JobStopped`（`code=cancelled`）< 2 秒。
- `killing_the_host_leaves_no_worker`：父測試以 `TerminateProcess`（`child.kill()`）強殺 helper host（該 host 啟動 supervisor 並呼叫過一次），worker PID 在 2 秒內消失——驗證 Job Object `KILL_ON_JOB_CLOSE`。
- `session_mirror_survives_hot_swap_and_replay_rebases_the_baseline`：`setLocale zh-TW`、`addBlob`／`setBlobs`／`removeBlobs`／`retainParts` 後觸發替換，`sessionProbe` 顯示 locale、blobs 清單、blobBytes 與 retainedParts 皆正確，且下一次呼叫不再被回收。
- `swap_budget_stops_recycling_and_reports_it`：預算 1 時第二次超限回 `swap_exhausted=true` 且 PID 不變。

### 4. 真實殼層 E2E 阻塞紀錄（`out/e2e-desktop.json` 未產生）
- **現象**：建置 debug `desktop.exe`（`apps/desktop/src-tauri/target/debug/desktop.exe`，worker 與 DLL 已 staged 於同目錄），不論是否設定 `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port`、是否啟動 Vite dev server（`http://127.0.0.1:5391`，已確認 200）、sandbox 內或外、全新 `WEBVIEW2_USER_DATA_FOLDER`、最小化環境變數、detached 啟動，結果一致：
  - 視窗「3D-Craft」出現且 `Responding=True`，但 **Tauri `setup` 鉤子從未執行**（臨時在 `main.rs`／`folder.rs` 插 `eprintln!` 重建後 stderr 無任何輸出，已還原）；
  - WebView2 只有 browser／crashpad／gpu／utility 行程，**沒有 renderer 行程**；
  - CDP `/json` 只有一個 `type=page`、`url=""`、`title=""` 的 target，`Runtime.evaluate` 永遠不回應；
  - 卡點在 Tauri `setup()` 建立設定視窗的 `WebviewWindowBuilder::from_config(...).build()` → wry `create_environment`／`init_webview`，**早於 M1b 任何程式碼**（`CraftState::init`、`folder::install` 都尚未執行）。
- **已排除**：sandbox 限制（`dangerouslyDisableSandbox` 結果相同）、profile 損壞（`%LOCALAPPDATA%\app.3dcraft.desktop\EBWebView` 為本日 11:43 首次建立，全新 profile 結果相同）、殘留 WebView2 行程（已全部清除）、環境變數（最小環境相同）、遠端偵錯參數、Vite 未啟動。
- **補充診斷（2026-12-20 12:12，與 M1b 程式碼無關）**：另建一個**最小 Tauri 示範程式**（`tauri.conf.json` 的 `windows: []`，setup 內才建立一個 WebView2 視窗；不含 `craft-host`、不含 `folder::install`、不含 M1b 任何程式碼）並以檔案追蹤每個階段，結果同樣：`Builder::build()` 成功，但 `app.run()` 之後**沒有收到任何 `RunEvent`（連 `Ready` 都沒有）**，`setup` 鉤子從未執行；同時獨立的計時執行緒仍每 2 秒寫入 tick，證明不是整個行程死結，而是 tao 事件迴圈在本機沒有發出 `NewEvents(Init)`。代表卡點在 **Tauri/tao 事件迴圈啟動**，不是 wry 的 WebView2 環境建立（原先說法據此修正），更不是 M1b 程式碼。
  - 隔離實驗：以 Python `IsProcessInJob` 檢查，命令殼層的 Job Object 只有 `KILL_ON_JOB_CLOSE`（`LimitFlags=0x2000`），沒有 UI／行程數／記憶體限制；`CREATE_BREAKAWAY_FROM_JOB` 後子行程仍在 job 內，故此路徑無法排除 job，但 job 本身無限制。
  - 對照實驗：同一殼層、同一 Job Object 內，Microsoft Edge（同為 Chromium 159）以 `--headless=new --dump-dom http://127.0.0.1:5391/` 成功輸出 380 KB DOM（`<title>3D-Builder</title>`），代表 Chromium renderer 在此環境可正常啟動；問題集中在 Tauri/tao 的事件迴圈與 WebView2 承載路徑。
  - 依賴版本比對：wry `0.57.0` 與最新版 `0.58.2` 的 `create_environment`／`create_controller` 皆以 `webview2_com::wait_with_pump` 等待 completion handler，升級 wry 本身不會改變等待機制；本機 `tauri 2.12.1`（最新穩定 `2.13.1`）未升級（不在 M1b 範圍）。
  - 所有臨時探針檔案（probe.conf.json、wv_probe、追蹤檔）已移除，工作樹乾淨。
- **可能方向（未證實）**：本機 Tauri/tao 事件迴圈在遠端偵錯旗標或特定 WebView2 環境下不發出初始事件；同一台機器的其他 WebView2 應用（LINE、SearchHost）有 renderer 正常運作，但都是由使用者工作階段啟動，非本代理殼層。`wry` 0.57.1～0.58.2 changelog 無相關修正記載。
- **交付狀態**：`scripts/measure-desktop-e2e.mjs` 已完成且會快速失敗回報上述狀態；待桌面殼層能在實機啟動後直接執行 `npm run measure:desktop-e2e -- --n 200 --warmup 10` 即可取得數據。**在取得真實殼層數據前，M1 Go/No-Go 的 `< 8 ms` 全鏈路門檻維持「未驗證」，不以管道 1.74 ms 或 Node 編解碼數據宣稱達標（AGENTS.md §3.1）。**

### 5. 自我紅隊與規格真實性
1. **輸入破壞**：worker 對未知方法、非法 locale 回 `TypeError`；`progressProbe` 只寫 `FLAG_PROGRESS` 框；`booleanProbe` 以 `BRepCheck` 驗證實體有效；整合測試先斷言記憶體基準 `> 0`（真值存在性）。
2. **行程與鎖**：state 鎖不跨管道 I/O；每 slot 獨立 channel mutex；取消與 job 執行不互相阻塞（以 10 秒 `spinProbe` 實測）。
3. **零 Mock**：所有 host 整合測試皆驅動真實 `craft-worker.exe` 與真實 OCCT 幾何；頁面端 `KernelCrash`／`JobStopped` 仍只以 fake IPC 驗證（真實 WebView2 阻塞，已如實標示）。

---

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
