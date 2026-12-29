# 桌面版版本履歷（desktop.exe／NSIS 安裝檔）

> 用途：記錄每個桌面版版本**包含到哪個提交、何時建置、改了什麼**，供之後升版與重建時參考。
> 桌面版是 Tauri 2 把網頁版包成視窗（[ADR 0052](adr/0052-desktop-shell.md)），所以「桌面版的內容」就是建置當下 `main` 的網頁版。
> 安裝檔與 exe 在 `apps/desktop/src-tauri/target/`，被 git 忽略，**不在版本庫裡**；本檔是它們唯一的履歷。
> 何時升哪一位、用哪個指令升版、畫面上的版本怎麼標示：見[版本規則](versioning.md)（2026-12-03 起）。

> **2026-12-29：3D-Craft 的版本號另起 0.1.0（2026-12-27 裁決 D1）。** 下表到 0.12.0 為止都是分出前的 3D-Builder，表中的 0.1.0 不是 3D-Craft 的 0.1.0。3D-Craft 還沒有發行過任何版本。

## 一覽

| 版本 | 首次建置 | 含到的提交 | 安裝檔大小 | 狀態 |
|---|---|---|---|---|
| 0.12.0 | 2026-12-18 16:26 | `9cee6efc` | 53,511,160 B | GitHub Release `v0.12.0`（Latest，正式公開 2026-12-18T08:29:05Z） |
| 0.11.4 | 2026-12-15 17:20 | `741933fe` | 53,293,845 B | GitHub Release `v0.11.4`（正式公開 2026-12-15T09:20:57Z） |
| 0.11.3 | 2026-12-15 14:23 | `7ddfc5f3` | 53,288,668 B | GitHub Release `v0.11.3`（正式公開 2026-12-15T06:25:37Z） |
| 0.11.2 | 2026-12-14 21:14 | `18f535d8` | 53,258,967 B | GitHub Release `v0.11.2`（正式公開 2026-12-14T13:17:29Z） |
| 0.11.1 | 2026-12-13 20:48 | `55af301b` | 53,254,888 B | GitHub Release `v0.11.1`（正式公開 2026-12-13T12:51:06Z） |
| 0.11.0 | 2026-12-12 20:37 | `33087c53` | 53,239,735 B | GitHub Release `v0.11.0`（正式公開 2026-12-12T12:51:26Z） |
| 0.10.0 | 2026-12-11 15:15 | `bfa0f575` | 53,052,827 B | GitHub Release `v0.10.0`（正式公開 2026-12-11T07:17:08Z） |
| 0.9.7 | 2026-12-10 15:00 | `57f2c8bb` | 53,087,756 B | GitHub Release `v0.9.7`（正式公開 2026-12-10T07:12:54Z） |
| 0.9.6 | 2026-12-10 10:30 | `b3d0dcc4` | 53,057,884 B | GitHub Release `v0.9.6`（正式公開 2026-12-10T02:35:09Z） |
| 0.9.5 | 2026-12-09 22:00 | `be486227` | 52,997,745 B | GitHub Release `v0.9.5`（正式公開 2026-12-09T14:07:17Z） |
| 0.9.4 | 2026-12-09 08:00 | `b06f92fc` | 52,959,637 B | GitHub Release `v0.9.4`（正式公開 2026-12-09T00:03:36Z） |
| 0.9.3 | 2026-12-08 09:00 | `6fcf5fc3` | 53,006,088 B | GitHub Release `v0.9.3`（正式公開 2026-12-08T01:03:22Z） |
| 0.9.2 | 2026-12-08 00:32 | `be084e3a` | 53,025,623 B | GitHub Release `v0.9.2`（正式公開 2026-12-07T23:32:28Z） |
| 0.9.1 | 2026-12-07 14:54 | `246c9303` | 52,981,897 B | GitHub Release `v0.9.1`（正式公開 2026-12-07T07:49:00Z） |
| 0.9.0 | 2026-12-07 12:47 | `23666e4c` | 53,020,780 B | GitHub Release `v0.9.0`（正式公開 2026-12-07T04:56:03Z） |
| 0.8.0 | 2026-11-28 13:12 | `58383a5d` | 49,421,247 B | GitHub Release `v0.8.0`（正式公開 2026-11-28T05:53:44Z） |
| 0.7.1 | 2026-11-23 11:56 | `a68e9f40` | 49,668,006 B | GitHub Release `v0.7.1`（已刪除本機舊安裝檔 2026-11-28） |
| 0.7.0 | 2026-11-22 17:00 | `43e74d6e` | 49,350,112 B | GitHub Release `v0.7.0`（內建 MCP Sidecar；已刪除本機舊安裝檔 2026-11-28） |
| 0.6.0 | 2026-11-15 16:16 | `0cd8b09f` | 13,177,478 B | GitHub Release `v0.6.0` |
| 0.5.0 | 2026-11-14 21:31 | `b3771674`＋升版提交 `da072cd5` | 13,128,755 B | GitHub Release `v0.5.0`；本機舊安裝檔已移至資源回收筒（2026-11-15） |
| 0.4.1 | 2026-11-14 20:10 | `5e4d1ad6`＋升版提交 `b3771674` | 13,129,684 B | 已刪除本機安裝檔（2026-11-14）；從未發佈成 Release（改發 0.5.0） |
| 0.4.0 | 2026-11-14 16:38 | `ff6e2db6`＋升版提交 `8c18cb4e` | 13,042,489 B | GitHub Release `v0.4.0`；已刪除本機安裝檔（2026-11-14） |
| 0.3.0 | 2026-11-08 16:41 | `f775c534` | 12,962,665 B | 已刪除本機安裝檔（2026-11-14）；從未發佈成 Release |
| 0.2.5 | 2026-11-06 07:24 | `a1cec186` | 12,556,912 B | 保留為本機升級基準 |
| 0.2.4 | 2026-11-04 16:42 | `252555fd` | 12,533,978 B | 在另一台電腦建置；本機無安裝檔 |
| 0.2.3 | 2026-11-04 11:30 | `f4eeaf73`（11:30 版）→ `1842f186`（13:08 重建） | 12,527,324 B | 已刪除安裝檔 |
| 0.2.2 | 2026-10-11 12:01 | `a1936c06` → `10249a5d`（10-15 重建）→ 約 `b62485df`（10-20 重建） | 11,871,971 → 12,037,852 B | 已刪除安裝檔 |
| 0.2.1 | 2026-10-11 09:55 | `dc84eeb5` | 11,866,887 B | 已刪除安裝檔 |
| 0.2.0 | 2026-10-09 20:11 | `e2bc94e8`（程式到 `291c0c7`） | 11,857,098 B | 已刪除安裝檔 |
| 0.1.0 | 2026-10-03 | `3bded0f1` | 約 11.02 MiB | 首版，安裝檔未保留 |

「含到的提交」以 `git log -- apps/desktop/src-tauri/tauri.conf.json` 與建置當時的交接紀錄為準；10-20 那次重建沒有留下紀錄，提交是依安裝檔的修改時間（10-20 09:14）推定的最近提交，標為「約」。

---

## 互動拆解匯出的驗收包（2026-11-14，**不是發佈版本**）

- **這不是 0.4.0，也不是任何正式版本。** Codex 從 `656726d6` 加上當時未提交的互動拆解變更建置 Web 與 Windows x64 NSIS 驗收包；安裝包沿用 0.4.0 的版號設定，所以安裝後顯示的版本也是 0.4.0，但內容不同於 Release `v0.4.0`。驗收包另存為 `out/interactive-disassembly/3D-Builder-disassembly-qa_x64-setup.exe`。GitHub 的 `v0.4.0` 未受影響（附件仍為 13,042,489 B、`905c6f11…`）。互動拆解的正式發佈見之後的版本。
- 建置時它也覆寫了 `target/release/bundle/nsis/3D-Builder_0.4.0_x64-setup.exe`（正式檔名）；已於 18:25 從 Release 下載正式檔還原並核對 SHA-256。之後以相同版號建置驗收包時，要先改檔名或另開輸出目錄。
- 輸出方式：開啟有爆炸步驟的組合件，選「檔案 → 輸出互動拆解示意」，再用支援 WebGL 2 的瀏覽器開啟下載的 HTML。
- 本機以正式 Web 建置與實際執行 NSIS 後的桌面程式，各從選單下載金樣夾具 HTML。兩份檔案共用 SHA-256 `0D956A92439C8F593155601E5F2C281DB847A11D73CB769A7C79D6C2E63DCC8E`，各 726,152 B。Chrome 斷網開啟兩份檔案，逐步位姿與 BOM 高亮測試通過，HTTP(S) 請求為 0。
- x64 驗收安裝包為 13,129,167 B，SHA-256 `7588569A0C9A14F36CA3EB64136181F215C7EBF53A78EA532C5010175C70839E`。NSIS 以獨立目錄執行成功，驗收後還原原有安裝登錄並核對原程式雜湊。

## 0.12.0（2026-12-18）

- **升版提交**：`9cee6efc`（標籤 `v0.12.0`；前驅 `03bfe362` 運動研究 S5 與 UI 刪除研究按鈕、`f4fb0a19`／`0414f4a7`／`3cd8dc3b` 向量 PDF 輪廓管線升級、`acacf9d5` 運動研究 S4、`228c8778`／`0f808a96`／`1c38e416` 運動研究 S1–S3 ADR 0301、`723e844b` 參數面板貼右側 ADR 0300、`3b4275d2` 工程圖未指定公差表 ADR 0299、`b9e5343b` 斜面位置與 45° 導角 C 值 ADR 0298）。
- **重點變更**：組合件運動研究完整交付（S1–S5：面板、時間軸、預覽拖曳取起訖值、繞軸驅動點選、逐格碰撞／餘隙／接觸掃描、接觸標紅、UI 刪除研究與 MCP 工具）；工程圖「未指定公差」表與自動出圖斜面位置／45° C 值；參數面板預設貼右側（保留浮動）；向量 PDF 輪廓管線升級（散段縫合、多頁選頁、`crop` 視窗與 `minLineWidth` 線寬過濾）；內建 MCP 同步 `0.12.0`。
- **格式相容性**：組合件格式版本 `8 → 9`（新增 `motions`）、工程圖格式版本 `50 → 51`（新增 `generalTolerance`），舊版程式無法開啟新版組合件與工程圖，故升第二碼；零件格式版本 `97` 不變。
- **發佈**：[GitHub Release v0.12.0](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.12.0)（`Latest`，`2026-12-18T08:29:05Z`）；`3D-Builder_0.12.0_x64-setup.exe` 53,511,160 B（未簽章），SHA-256 `1a47c67ac95fedfb764d74773a231560b4fa852bb7a78b73de10034cb1fbdeb9`（下載的 CI 產物、`SHA256SUMS.txt` 與 Release 附件 digest 三方一致）。
- **CI**：[`windows-release-package` run 50255160914](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/50255160914)（外殼 Rust 測試、唯讀目錄拒絕、`0.11.4 → 0.12.0` 靜默原地升級、MCP 端對端驗收、payload 比對與解除安裝驗證全綠）；[`Repository integrity` run 50242139927](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/50242139927)（`03bfe362` 三平台全綠，含 `macos-latest` 完整 17 步驟）與 [`Repository integrity` run 50253569509](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/50253569509)（`9cee6efc` success）。
- **瀏覽器驗收**：`03bfe362`（與升版提交只差版號）完整 `npm run verify:ui` **305／305 通過**（0 失敗、0 項帶已知缺陷、結束碼 0，期間未改原始碼，含 `phase4-motion.js __motion.run`）。
- **未驗**：本版安裝檔未在實機安裝重測；舊版 WebView2、真正的 NAS 共用資料夾。

## 0.11.4（2026-12-15）

- **升版提交**：`741933fe`（標籤 `v0.11.4`；前驅 `7e3e6be0` 視圖名稱開關 ADR 0297、`c10120e0` 軌跡球旋轉 ADR 0296）。
- **重點變更**：工程圖視角旋轉改為軌跡球；一般視圖與投影視圖的名稱可個別開關，預設全部關閉（舊檔也關閉）。
- **格式相容性**：工程圖格式版本 49 → 50（不轉換資料，舊版程式無法開啟版本 50 的工程圖）；零件與組合件不變。
- **發佈**：[GitHub Release v0.11.4](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.11.4)（`Latest`，`2026-12-15T09:20:57Z`）；`3D-Builder_0.11.4_x64-setup.exe` 53,293,845 B（未簽章），SHA-256 `e9506875374df7e27f7cb91908f5b93d38ea01b2ba645ccc6e20628fc87fbfa4`。
- **CI**：[`windows-release-package` run 49504836745](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49504836745)（`0.11.3 → 0.11.4` 靜默原地升級、MCP 驗收通過）；[`Repository integrity` run 49504816041](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49504816041)（success）。
- **瀏覽器驗收**：`7e3e6be0` 完整 `verify:ui` 303／304；唯一的 console 錯誤是 `manual-browser-projects` 的 `beforeunload` 提示在無使用者操作時被擋下，單獨重跑通過（未在乾淨基準重現，不稱為既有問題）。
- **實機重測（2026-12-15）**：以 `/S` 靜默安裝，登錄版本 0.11.4，App 標題顯示 v0.11.4。用「新示範件」存到測試資料夾後建工程圖：標準三視圖與等角視圖的名稱預設都不顯示；勾選上視圖的「顯示視圖名稱」後只有它出現名稱並多出標籤文字欄位；等角視圖旋轉按鈕亮起（讀數 水平 45°／俯仰 35.3°／平面 0°），從左下往右上拖曳時物件跟著拖曳方向轉；Esc 放棄回原視角、再按按鈕採用、Ctrl+Z 一次退回原視角。
- **實機補測（2026-12-16）**：舊檔——用 MCP 對示範零件出圖並把 `schemaVersion` 改為 49（三個視圖、無名稱欄位），在實機 0.11.4「開啟舊檔」開啟：三個視圖都沒有名稱，選取上視圖時「顯示視圖名稱」未勾，勾選後「上視」出現。Shift 平面旋轉——由使用者在實機人工驗過，結果 OK（我的拖曳工具不能帶修飾鍵，沒有自己測）。
- **未驗**：舊版 WebView2、真正的 NAS 共用資料夾。

## 0.11.3（2026-12-15）

- **升版提交**：`7ddfc5f3`（標籤 `v0.11.3`；前驅 `d99c4175` 工程圖等角視圖旋轉按鈕，ADR 0296）。
- **重點變更**：工程圖等角視圖的旋轉視角改為嵌在視圖右上角的切換按鈕；開啟後在視圖內任意拖曳旋轉，再按一次（或 Enter）寫入為一步復原，Esc 放棄；內建 MCP 同步 0.11.3。
- **格式相容性**：零件、組合件與工程圖的格式版本與 0.11.2 相同。
- **發佈**：[GitHub Release v0.11.3](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.11.3)（`Latest`，`2026-12-15T06:25:37Z`）；`3D-Builder_0.11.3_x64-setup.exe` 53,288,668 B（未簽章），SHA-256 `79470717d16af53df340c652f35b1e12edba827097bba2ec2e1094cee75ca50b`（下載的 CI 產物與 `SHA256SUMS.txt` 一致）。
- **CI**：[`windows-release-package` run 49477802524](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49477802524)（`0.11.2 → 0.11.3` 靜默原地升級、MCP 端對端驗收、payload 比對通過）；[`Repository integrity` run 49477761261](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49477761261)（success）。
- **瀏覽器驗收**：`d99c4175` 完整 `verify:ui` 303／303（升版提交只差版號）。
- **未驗**：本版安裝檔未在實機安裝重測；舊版 WebView2、真正的 NAS 共用資料夾。

## 0.11.2（2026-12-14）

- **升版提交**：`18f535d8`（標籤 `v0.11.2`）。
- **重點變更**：內腔偵測不再把外部開口壁當內腔並去重（`0c7b1e42`）；多個相切凸台來源的鏡射／陣列不再靜默漏掉實體、窄側欄懸停不再抖動、MCP 加草圖衛生檢查與建模規範（`2437a580`）；內建 MCP 同步 0.11.2。
- **格式相容性**：零件、組合件與工程圖的格式版本與 0.11.1 相同。
- **發佈**：[GitHub Release v0.11.2](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.11.2)（`Latest`，`2026-12-14T13:17:29Z`）；`3D-Builder_0.11.2_x64-setup.exe` 53,258,967 B（未簽章），SHA-256 `47a4246b1a517d8046874214335505caa67493d7f6ff98ca46cd12b9fb945696`（下載的 CI 產物、`SHA256SUMS.txt` 與 Release 附件一致）；[發佈 CI `49293427389`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49293427389)（外殼 Rust 測試、`0.11.1 → 0.11.2` 原地升級、MCP 驗收、1,986 檔比對通過）與 [Repository integrity `49289812929`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49289812929)（三平台檢查與全量測試通過）。
- **瀏覽器驗收**：`38103cd4`（與升版提交只差版號）完整 `verify:ui` 303／303。
- **未驗**：本版安裝檔未在實機安裝重測；舊版 WebView2、真正的 NAS 共用資料夾。

## 0.11.1（2026-12-13）

- **升版提交**：`55af301b`（標籤 `v0.11.1`；前驅 `c6ee8bd4` UI 說明與文件更新）。
- **重點變更**：「工具 → AI 控制」F1 說明（繁中／英文）改以 ASD-STE100 步驟化引導撰寫，清楚區分一次設定內建 MCP、工作資料夾模式與即時修改模式；桌面版 README 與產品現況同步更新；內建 MCP 同步 0.11.1。
- **格式相容性**：零件 97、組合件 8、工程圖 49 不變。
- **發佈**：[GitHub Release v0.11.1](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.11.1)（`Latest`，`2026-12-13T12:51:06Z`）；`3D-Builder_0.11.1_x64-setup.exe` 53,254,888 B（未簽章），SHA-256 `ca960daae8b29d5adae592b3f49e32df836e77e3a243da85b65ed326f3d92b12`（下載的 CI 產物、`SHA256SUMS.txt` 與 Release 附件的 digest 一致）；[發佈 CI `49110460238`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49110460238)（外殼 Rust 測試、`0.11.0 → 0.11.1` 原地升級、MCP 驗收、1,986 檔比對全數通過）與 [Repository integrity `49110425147`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/49110425147) 三平台檢查通過。
- **未驗**：本版安裝檔未在實機安裝重測；舊版 WebView2、真正的 NAS 共用資料夾。

## 0.11.0（2026-12-12）

- **升版提交**：`33087c53`（標籤 `v0.11.0`；前驅 `f50237e7` 升級基準改 0.10.0）。
- **重點變更**：App 內「自動產生工程圖」與出圖品質（ADR 0282～0294）、OBJ／GLB 匯出（ADR 0281）、組合件依零件配色、被草圖使用的基準面預設隱藏。
- **格式相容性**：零件 97、組合件 8、工程圖 49 不變。
- **發佈**：[GitHub Release v0.11.0](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.11.0)（`Latest`）；`3D-Builder_0.11.0_x64-setup.exe` 53,239,735 B（未簽章），SHA-256 `d0ef2a0765c3acf22e79e5b9d422244e9efcfcb402b82221cac13f0e959305f5`（下載的 CI 產物、`SHA256SUMS.txt` 與 Release 附件的 digest 一致）；[發佈 CI `48974348727`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48974348727)（`0.10.0 → 0.11.0` 原地升級、MCP 驗收 5/5、1,986 檔比對）。
- **發佈前驗收**：完整 `verify:ui` 303/303（`88aeab08` 的程式碼，之後只改版本字串與 CI 設定）；完整測試套件 [CI `48974351211`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48974351211) 與三平台檢查 success。
- **未驗**：本版安裝檔未在實機安裝重測；OBJ／GLB 未以外部程式開啟；舊版 WebView2、真正的 NAS 共用資料夾。

## 0.10.0（2026-12-11）

- **升版提交**：`bfa0f575`（標籤 `v0.10.0`；前驅 `dd502a6b` ADR 0279、`3c4807a3` ADR 0280、`e35941da` 升級基準改 0.9.7）。
- **重點變更**：工程圖螺栓圓 PCD 尺寸與面板選取（[ADR 0279](adr/0279-bolt-circle-and-swept-path-dimensions.md)）；等角視圖拖曳改視角（ADR 0280）；自動紙張不再把第一頁排兩次；MCP 同步 0.10.0。
- **格式相容性**：工程圖 48 → 49（舊版拒絕新檔，所以升第二碼）；零件 97、組合件 8 不變。
- **發佈**：[GitHub Release v0.10.0](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.10.0)（`Latest`，`2026-12-11T07:17:08Z`）；`3D-Builder_0.10.0_x64-setup.exe` 53,052,827 B（未簽章），SHA-256 `babfd71eb3a95ddb20df1085f6831d4580c54b6e9fdf7414f0921fc434633b27`（CI 產物、`SHA256SUMS.txt` 與 Release 附件的 digest 一致）；[發佈 CI `48733514964`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48733514964)（外殼 Rust 測試 8/8、`0.9.7 → 0.10.0` 原地升級、MCP 驗收 5/5、1,986 檔比對）與 [Repository integrity `48733514988`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48733514988) 通過。
- **發佈前驗收**：`ec4ca091` 完整 `verify:ui` 300/300（exit 0，在獨立 worktree）；到升版提交只改了版本字串、CI 設定、檢查腳本、測試與文件。
- **未驗**：本版安裝檔未在實機安裝重測；舊版 WebView2、真正的 NAS 共用資料夾（使用者 2026-12-11 裁定標為未驗照常發版）。

## 0.9.7（2026-12-10）

- **升版提交**：`57f2c8bb`（前驅 `617e0418` 功能、`d309839d` 文件、`9c38d6cf` 升級基準改 0.9.6）。以合併提交 `e5e163e5` 併回 `main`。
- **重點變更**：桌面版在網路磁碟上由外殼讀取所開檔案的資料夾（[ADR 0278](adr/0278-desktop-network-folder.md)）；MCP 同步 0.9.7。格式版本不變。
- **刻意不含**：發版期間另一工作階段推上 `main` 的 ADR 0279（`dd502a6b`、`30170204`，工程圖格式 v49）。**使用者 2026-12-10 裁定不納入**，留到下一版。
- **發佈**：[GitHub Release v0.9.7](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.7)（`Latest`，`2026-12-10T07:12:54Z`）；`3D-Builder_0.9.7_x64-setup.exe` 53,087,756 B（未簽章），SHA-256 `2aea9cad5a45acfd511c4c81158e58d7963450a2298963ea2c9074d0708a4a92`，從 Release 重新下載核對一致；[發佈 CI `48491357529`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48491357529)（外殼 Rust 測試 8/8、`0.9.6 → 0.9.7` 原地升級、MCP 驗收 5/5、1,986 檔比對）與合併提交的 [Repository integrity `48491346839`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48491346839) 通過。
- **發佈前驗收**：`d309839d` 完整 `verify:ui` 298/298（exit 0，在獨立 worktree；與升版提交只差版本字串與 CI 基準）。第一輪在主資料夾跑，另一工作階段同時改原始碼、熱更新使頁面重載而作廢。
- **安裝後重測（2026-12-10）**：以 Release 下載的安裝檔在本機覆蓋安裝（登錄與執行檔版本 0.9.7）。Z:（`\\localhost\C$`）開組合件、工程圖、零件存檔，UNC 開組合件，本機開組合件全部正常；路徑限制全部拒絕；寫入同意按「否」不寫、按「是」寫入。主控台只有已知的 Tauri `JSON error`。
- **未驗**：真正的 NAS 共用資料夾；舊版 WebView2。

## 0.9.6（2026-12-10）

- **升版提交**：`b3d0dcc4`（前驅 `a238cd22` 功能、`042a21ec` 升級基準改 0.9.5）。
- **重點變更**：工程圖「隱藏線可見」時，看不到的螺紋改畫虛線（ISO 6410-1，[ADR 0276](adr/0276-hidden-threads.md) 的 2026-12-10 補充）；MCP 同步 0.9.6。格式版本不變。
- **發佈**：[GitHub Release v0.9.6](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.6)（`Latest`，`2026-12-10T02:35:09Z`）；`3D-Builder_0.9.6_x64-setup.exe` 53,057,884 B（未簽章），SHA-256 `502dd8a9db5057ccf1e2ba154ec1fbc9da4f7917c9accd833c3d14ad3d5d4faf`，從 Release 重新下載核對一致；[發佈 CI `48456405371`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48456405371)（`0.9.5 → 0.9.6` 原地升級、MCP 驗收 5/5、1,986 檔比對）與 [Repository integrity `48456391276`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48456391276) 通過。
- **發佈前驗收**：`a238cd22` 完整 `verify:ui` 298/298（exit 0；與升版提交的產品程式碼只差版本字串）；`a238cd22` 的 Repository integrity `48445914099` 三平台通過。
- **未驗**：未用使用者原檔在畫面上目視隱藏螺紋的虛線；本機未覆蓋安裝；v0.9.5 列出的未驗項目仍在。

## 0.9.5（2026-12-09）

- **升版提交**：`be486227`（前驅 `bdd21c90` 修正、`9206800f` 升級基準改 0.9.4）。
- **重點變更**：修正伸長把手的拖曳深度——在畫面變動的瞬間按下把手，深度會乘上錯誤比例（DEV_LOG 2026-12-09）；MCP 同步 0.9.5。格式版本不變。
- **發佈**：[GitHub Release v0.9.5](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.5)（`Latest`，`2026-12-09T14:07:17Z`）；`3D-Builder_0.9.5_x64-setup.exe` 52,997,745 B（未簽章），SHA-256 `b8bd9a9c1e464e9051b0e01d124bfaa35eba6b654ab592cc57fffefd78bf40fa`；[發佈 CI `48318438363`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48318438363)（`0.9.4 → 0.9.5` 原地升級、MCP 驗收 5/5、1,986 檔比對）與 [Repository integrity `48318365965`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48318365965) 通過。
- **發佈前驗收**：`bdd21c90` 完整 `verify:ui` 298/298（與升版提交的產品程式碼只差版本字串）。
- **未驗**：那兩次自然發生的 `drag` 逾時當時的時序沒抓到；安裝版的「僅顯示空腔」、網路磁碟、磁碟根目錄、舊版 WebView2、資料夾內新增檔案時按下同意之後。

## 0.9.4（2026-12-09）

- **升版提交**：`b06f92fc`（前驅 `159a76c8` 功能、`ed6d21b8` 升級基準改 0.9.3）。
- **重點變更**：空腔分布新增「僅顯示空腔（隱藏實體）」，僅零件模式；MCP 同步 0.9.4。格式版本不變。
- **發佈**：[GitHub Release v0.9.4](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.4)（`2026-12-09T00:03:36Z`）；`3D-Builder_0.9.4_x64-setup.exe` 52,959,637 B（未簽章），SHA-256 `a77d9d90e65839835ff675ee6a4d03e590f4a5b6f5310a8dce239515f253fc70`；[發佈 CI `48190865434`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48190865434)（`0.9.3 → 0.9.4` 原地升級、MCP 驗收 5/5、1,986 檔比對）與 [Repository integrity `48190865318`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/48190865318) 通過。
- **發佈前驗收**：`0b14a9c7`（與升版提交的產品程式碼只差版本字串）完整 `verify:ui` 297/297。
- **未驗**：安裝版的「僅顯示空腔」、網路磁碟、磁碟根目錄、舊版 WebView2、資料夾內新增檔案時按下同意之後。

## 0.9.3（2026-12-08）

- **升版提交**：`6fcf5fc3`（前驅 `2dfb1e12` 合併 PR #16、`d5847059` 升級基準改 0.9.2）。
- **重點變更**：桌面版開啟組合件、工程圖時直接使用檔案所在資料夾，不再要求另選專案資料夾（[ADR 0277](adr/0277-desktop-open-folder.md)）；MCP 同步 0.9.3。格式版本不變。
- **發佈**：[GitHub Release v0.9.3](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.3)（`2026-12-08T01:03:22Z`）；`3D-Builder_0.9.3_x64-setup.exe` 53,006,088 B，SHA-256 `92beb61d43ea54cc2b6773c31ed2bcf688756e23348a1929454eeedffb403293`；[發佈 CI `47957907192`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47957907192)（`0.9.2 → 0.9.3` 原地升級、MCP 驗收 5/5、1,986 檔比對）與 [Repository integrity `47957908000`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47957908000) 通過。
- **發佈前驗收**：合併後的 `2dfb1e12` 完整 `verify:ui` 297/297；本機以 `6fcf5fc3` 建置的 release 執行檔（版本 0.9.3）實開：同資料夾的組合件、工程圖不跳視窗且載入，引用在上層時跳視窗，零件原地存檔。
- **未驗**：以安裝檔安裝後的開檔行為（上列是同一提交的本機建置，不是 CI 的安裝檔）、網路磁碟、磁碟根目錄、舊版 WebView2、資料夾內新增檔案時按下同意之後。

## 0.9.2（2026-12-08）

- **升版提交**：`be084e3a`（前驅 `4654aa50` 修正、`e547d0b0` 升級基準改 0.9.1）。
- **重點變更**：工程圖移除隱藏線後不再畫出看不到的螺紋線（[ADR 0276](adr/0276-hidden-threads.md)）；MCP 同步 0.9.2。格式版本不變。
- **發佈**：[GitHub Release v0.9.2](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.2) 已公開並設為 `Latest`（`2026-12-07T23:32:28Z`）；`3D-Builder_0.9.2_x64-setup.exe` 53,025,623 B，SHA-256 `c70178f46d78fe6640e82005802dd85c08d7500d27fb9019ab0a5e888473fc4d`；[發佈 CI `47867737888`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47867737888)（`0.9.1 → 0.9.2` 原地升級、MCP 驗收 5/5、1,986 檔比對）通過。
- **CI**：升版提交的 [Repository integrity `47867737770`](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47867737770) 中 Windows、Ubuntu 通過；macOS 兩次因 GitHub 分配不到執行器而取消（0 步驟），使用者於 2026-12-08 同意先公開、macOS 稍後補跑。公開後補跑，三平台全部通過（含網頁部署）。

## 0.9.1（2026-12-07）

- **升版提交**：`246c9303`（透過 `node scripts/version.mjs bump patch` 同步四處版號至 `0.9.1`；前驅提交 `6efd3839` 修復匯入體空腔分布缺陷、`557becae` 將 `.github/workflows/windows-release-package.yml` 預設升級基準更新為 `0.9.0`）。
- **重點變更**（相較 `0.9.0` 的 `23666e4c`）：
  - **修復匯入體（STEP）空腔分布外表面洩漏、補面外凸與錨點飄移**（`6efd3839`，ADR 0267）：改以實體 BVH 64 方向半球可見度搭配非口緣外殼泛洪判定 `exteriorFaces`（保護淺盲孔與寬短通孔）；新增 `BRepFill_Filling` 分軸包圍盒過衝檢查、空腔實體包圍盒包容閘門與實體內部錨點驗證（ADR 0180）。於 `3D_R1-10134.STEP` 經實機瀏覽器畫面確認，無體外多餘特徵與飄浮標註，4 個內部空腔合計 `846.54 mm³`（`493.99`／`194.74`／`136.74`／`21.08`）。
  - 內建獨立 MCP 伺服器同步升版至 `0.9.1`。
- **格式相容性**：與 `0.9.0` 完全相容（零件 Schema 97、組合件 Schema 8、工程圖 Schema 48 皆無變動）。
- **單一安裝檔**：`3D-Builder_0.9.1_x64-setup.exe`（由 GitHub Actions `windows-release-package` 建置），**52,981,897 B**（50.53 MiB，未簽章），SHA-256 `1cfe34a84508cbfc279ca8b2c4478a582f2770050caaa1a8df2d38daf60f8e3f`。
- **CI 建置、升級與 MCP Sidecar 驗收**：
  - [Repository integrity（`246c9303`）](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47766449225)：Ubuntu／macOS／Windows 三平台完整性檢查與 GitHub Pages 部署全數通過。
  - [Windows release package（`246c9303`）](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47766510114)：乾淨 `windows-latest` runner 一次全數通過（`7m37s`：建置安裝檔、`0.9.0 → 0.9.1` 靜默原地升級、隔離 MCP 端對端驗收、`1,986` 檔 payload 比對 `ok: true` 與乾淨反安裝）。
- **正式發佈**：[GitHub Release v0.9.1](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.1) 已於 `2026-12-07T07:49:00Z` 公開並設為 `Latest`，遠端附件 `3D-Builder_0.9.1_x64-setup.exe`（`52,981,897 B`，`sha256:1cfe34a84508cbfc279ca8b2c4478a582f2770050caaa1a8df2d38daf60f8e3f`）與 `SHA256SUMS.txt`（`98 B`）雜湊核對一致。

## 0.9.0（2026-12-07）

- **升版提交**：`23666e4c`（透過 `node scripts/version.mjs bump minor` 同步 `tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 之 `desktop` 項與 `apps/mcp/src/main.ts` 至 `0.9.0`，並於前驅提交 `c881b703` 將 `.github/workflows/windows-release-package.yml` 預設升級基準更新為 `0.8.0`）。
- **重點變更**（相較 `0.8.0` 的 `58383a5d`）：
  - **組合件就地編輯零件與外部參考管理**（`b75e3d9c`、`7ee7b7ac`、`ec23795a`、`90276b2c`，ADR 0274，組合件 Schema v8）：支援組合件內就地編輯零件、元件外部參考鎖住／斷開，以及共用零件編輯前引用數提示。
  - **2D 輪廓驗收與 Web 上傳比對**（`ad497df8`、`af26fb64`、`b8b1e6f2`，ADR 0275）：MCP 與 Web 面板支援 PNG、JPEG 與向量 PDF（解析向量路徑，不點陣化）校正與輪廓誤差比對。
  - **草圖連動陣列事後群組編輯**（`890a28c0`，ADR 0273，零件 Schema v97）：支援線性／環狀連動陣列建立後修改參數、單筆移出、整組解除連動與自動修剪。
  - **選單分頁重構、`Ctrl+K` 指令搜尋與介面自訂**（`2769bb6f`、`9fbd9959`，ADR 0270）：工作分頁、檔案選單、快速按鈕釘選（上限 8 個）、分頁排序與還原預設。
  - **3D 建模、量測與匯入體分析**：沿投影曲線掃出（`f7471b20`，ADR 0269）、STL 參考網格量測（`2df81b83`，ADR 0268）、匯入體腔體探索與 BVH 加速（`3d8b46c6`、`273b4424`）、壓花埋入毛坯攔截／安全預設／長壓花不擋操作提示（ADR 0271）。
  - **工程圖標註與行動端適配**（ADR 0272，工程圖 Schema v48）：合併 `2x` 標註覆蓋率檢查、真實字寬重疊偵測、跨頁父子視圖、剖面投影圓直徑／半徑標註、疊字公差 1.8 mm 保底與 `trailingZeros` 選項、行動端面板適配。
  - **版本管理與升級安裝強化**：統一版本來源與畫面建置距離標示（`a5207265`，[版本規則](versioning.md)）；NSIS 安裝前自動清除舊版 MCP payload（`65e71f18`）；內建獨立 MCP 伺服器同步升版至 `0.9.0`。
- **格式相容性**：零件升級至 Schema 97（原 96）、組合件升級至 Schema 8（原 7）、工程圖升級至 Schema 48（原 46）；皆相容並自動升級舊版檔案，儲存含新格式欄位之檔案需以 `0.9.0` 以上版本開啟。
- **單一安裝檔**：`3D-Builder_0.9.0_x64-setup.exe`（由 GitHub Actions `windows-release-package` 建置），**53,020,780 B**（50.56 MiB，未簽章），SHA-256 `8e110ff93a6c5406e5fb53201c479dccc9f859f83e73f650d8c68b3c88aa0239`。
- **CI 建置、升級與 MCP Sidecar 驗收**：
  - [Repository integrity（`23666e4c`）](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47749352676)：Ubuntu／macOS／Windows 三平台完整性檢查與 GitHub Pages 部署全數通過。
  - [Windows release package（`23666e4c`）](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/47749397677)：乾淨 `windows-latest` runner 建置 `3D-Builder_0.9.0_x64-setup.exe`、完成 `0.8.0 → 0.9.0` 靜默原地升級與 `verify-windows-release-mcp.mjs`、隔離 MCP 端對端驗收、`1,986` 檔 payload 比對（`missing: 0`、`extra: 0`、`differing: 0`）與乾淨反安裝全數通過。（註：首次嘗試曾遇 `0.8.0 → 0.9.0` 覆蓋後短暫檔案鎖定導致 `desktop.exe` 版本仍為 `0.8.0`，原狀重跑後全數通過，已記錄於 `DEV_LOG.md`。）
- **正式發佈**：[GitHub Release v0.9.0](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.9.0) 已於 `2026-12-07T04:56:03Z` 公開並設為 `Latest`，遠端附件 `3D-Builder_0.9.0_x64-setup.exe`（`53,020,780 B`，`sha256:8e110ff93a6c5406e5fb53201c479dccc9f859f83e73f650d8c68b3c88aa0239`）與 `SHA256SUMS.txt`（`98 B`）雜湊核對一致。

## 0.8.0（2026-11-28）

- **升版提交**：`58383a5d`（同步 `tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 之 `desktop` 項、`apps/mcp/src/main.ts` 至 `0.8.0`，並更新 `.github/workflows/windows-release-package.yml` 預設升級基準至 `0.7.1`）。
- **重點變更**（相較 `0.7.1` 的 `a68e9f40`）：
  - **旋轉軸 3D 穿透實體醒目顯示**（`8442611b`）：編輯旋轉、螺紋、壓花、移動／複製本體、環狀排列與角度基準面時，在 `overlayScene` 以橘色粗虛線貫穿並延伸出實體兩端，並暫時顯示來源草圖。
  - **DWG 匯入／匯出與可編輯 2D CAD 圖頁**（`66399fab`、`49872f24`、`6a1f26fc`、`176c7405`、`ec0cb5e9`，ADR 0264）：支援單位換算、無圖形區塊標註依 `$DIMSTYLE` 重畫、CAD 內建圖層匯入、黑色輸出為 CAD 色號 7，並以 `AC1021` UTF-8 作為 DXF 預設格式（另提供 FreeCAD 相容模式 `b8b8bfa1`）。
  - **通用雙語製造圖框樣板（工程圖 Schema v46）**（`bf43ed9c`）：可切換 `industrial` 圖頁樣板（180×64 mm 標題欄、第一／第三角向量投影符號、一般公差欄與 4 列修訂履歷表），並修正直徑／半徑模式選取圓周與同心內圓被圓心搶佔問題。
  - **工程圖角度標註導線（ADR 0266）與 STEP 圓角／特徵辨識強化（ADR 0265）**（`5a4971fb`、`ce33a2fe`、`073be7d7`）。
  - **檔案與體驗優化**：專案資料夾選擇器預設開啟所選檔案所在資料夾（`af3fe0c6`）；全域操作提示升級為 Toast 通知；內建獨立 MCP 伺服器同步升版至 `0.8.0`。
- **格式相容性**：工程圖升級至 Schema 46（相容舊版 `.3dbd` 自動升級；含工業圖框或 Schema 46 欄位之圖檔需以 `0.8.0` 以上版本開啟）。
- **單一安裝檔**：`apps/desktop/src-tauri/target/release/bundle/nsis/3D-Builder_0.8.0_x64-setup.exe`，**49,421,247 B**（47.13 MiB，未簽章），SHA-256 `d6cc0e19e3061591484faeda939fb921380e6a74cf173922a54a5eb9ca180c21`；已刪除本機舊版 `0.7.0`／`0.7.1` 安裝檔僅保留 `0.8.0`。
- **本機覆蓋安裝、WebView2 與 MCP Sidecar 驗收**：
  - Tauri 2 建置 exit 0，Rust 0 警告；`desktop.exe` 版本 `0.8.0`。
  - 以 `/S` 覆蓋安裝至既有安裝目錄 `D:\軟體資料夾\3D-Builder`（exit 0），登錄與 `desktop.exe` 版本皆為 `0.8.0`。
  - 以 `tests/e2e/desktop-probe.mjs`（WebView2 CDP）實機啟動 10 秒存活且視窗無崩潰，`url: "http://tauri.localhost/"`、`title: "3D-Builder"`、`bootOverlay: false`、命令列顯示 `3D-Builder v0.8.0`、OPFS／IndexedDB／WASM 正常。
  - 執行 `scripts/verify-windows-release-mcp.mjs` 驗證已安裝之 `3d-builder-mcp.exe`：回報 `version: "0.8.0"`、`upgradedInPlace: true`，連續兩輪 live port `38923` 啟閉完全釋放。
  - 功能基準 `8442611b` 已通過全量 `npm run verify:ui` **282 / 282**（0 失敗）。
- **正式發佈**：[GitHub Release v0.8.0](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.8.0) 已於 `2026-11-28T05:53:44Z` 公開並設為 `Latest`，附件 `3D-Builder_0.8.0_x64-setup.exe`（`49,421,247 B`，`sha256:d6cc0e19e3061591484faeda939fb921380e6a74cf173922a54a5eb9ca180c21`）與 `SHA256SUMS.txt`（97 B）與本機建置完全一致。

## 0.7.1（2026-11-23）

- **升版提交**：`a68e9f40`（三平台 CI 與 Pages 部署 run `45108853270` 通過；Windows 建置與 0.7.0 → 0.7.1 原地升級驗收 run `45108860093` 通過）。
- **重點變更**：
  - 修正 MCP 客戶端關閉 stdio 後確實釋放本機 live listener 埠（`8f40a416`），連續兩輪啟閉與重連配對通過。
  - 網頁端「工具 → AI 控制」新增本機 MCP 部署引導（`bbee3860`），下載入口指向 `releases/latest`。
  - 納入持久交點／虛交點參照、尺寸文字 2D 偏移、水平／垂直尺寸線吸附與直邊倒角連動（`763f8d78`）。
- **正式發佈**：[GitHub Release v0.7.1](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.7.1) 已於 `2026-11-23T04:19:12Z` 公開並設為 `Latest`，`releases/latest` 指向 `3D-Builder_0.7.1_x64-setup.exe`（**49,668,006 B**，SHA-256 `628547d016524443429bcef77d58d7caa647b8200d03b635d065dd3d5512516a`）與 `SHA256SUMS.txt`（98 B）。

## 0.7.0（2026-11-22）

- **升版提交**：同步 `tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 至 `0.7.0`（`apps/web/vite.config.ts` 同步讀入 `__APP_VERSION__ = "0.7.0"`，命令列顯示 `v0.7.0`）。相較 `0.6.0`，新增：
  - **內建獨立 MCP 伺服器（路線 A，免 clone 專案、免裝 Node.js）**：安裝檔內含 `3d-builder-mcp.exe` 啟動器與完整獨立執行環境（`mcp/node.exe`、`mcp/dist/server.mjs` 與精簡單執行緒 OCCT/PlaneGCS WASM），桌面版「工具 → AI 控制」對話框自動顯示本機啟動器路徑與一鍵複製 MCP 設定（支援 Claude Desktop／Claude Code／Codex／Antigravity／OpenCode 執行 2D↔3D 與照片建模）。
  - 命令列版本顯示、工程圖自動出圖四期改善（ADR 0260–0263）、版次履歷表（Schema v40）、版次三角形變更標記（Schema v41）、表面粗糙度三角形大小與著色、圖頁格式標題欄列高與各欄位字體比例調整、孔標註與註記自動換行寬度、工程圖窄視口側欄抽屜、可選 `AC1021` UTF-8 DXF 匯出、2D 投影反比對驗算與網格完整性閘門，以及交叉孔特徵辨識強化。
- **格式相容性**：工程圖升級至 Schema 41（相容舊版 `.3dbd` 自動升級）；存成 v41（含版次履歷／版次三角形）的工程圖須以支援 v41 的版本開啟。
- **安裝檔**：`apps/desktop/src-tauri/target/release/bundle/nsis/3D-Builder_0.7.0_x64-setup.exe`，**49,350,112 B**（47.06 MiB，未簽章；安裝後約 165.59 MiB），SHA-256 `509d5851986624a43dd70eaaf597da5847f4b6e93d3e0b11e75a089977da443d`。
- **本機試裝、WebView2 與隔離 MCP 實機驗收**：
  - Tauri 2 建置 exit 0，Rust 0 警告；以 `/S` 覆蓋安裝至 `%LOCALAPPDATA%\3D-Builder\`，確認 `desktop.exe`、`3d-builder-mcp.exe`、`mcp/node.exe`、`mcp/dist/server.mjs` 與 `opencascade_single.wasm` 皆完整就位，登錄與執行檔版本皆為 `0.7.0`。
  - **桌面 GUI 驗收（WebView2 CDP）**：命令列正確顯示 `v0.7.0`、0 console error；「工具 → AI 控制」正確顯示內建 `3d-builder-mcp.exe` 設定區塊；成功開啟 `R1-16148-rev-triangle-acceptance.3dbd`（含來源 `.3dbx`）並渲染版次履歷表與 `03` 版次三角形；點擊「檔案 → 輸出 PDF」實際輸出有效 PDF（`189,851 B`，`%PDF-1.4`）。
  - **完全隔離 MCP 驗收（無專案目錄、`PATH=""` 無系統 Node.js）**：於暫存目錄執行 `%LOCALAPPDATA%\3D-Builder\3d-builder-mcp.exe --workspace <temp>`，通過 JSON-RPC `initialize`（`0.7.0`）、`tools/list`（39 工具）、`part_open`、`part_verify_against_2d`（`pass: true`、`meshIntegrity: true`）、`drawing_create`、`drawing_export` PDF（`303,352 B`，`%PDF-1.4`）與 `AC1021` UTF-8 DXF（含原生中文 `圖名`）。
- **發布驗證**：[GitHub Release v0.7.0](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.7.0) 已於 `2026-11-22T09:24:15Z` 正式發佈（`isDraft: false`、`isPrerelease: false`），標籤 `v0.7.0` 指向 `43e74d6e`。遠端附件 `3D-Builder_0.7.0_x64-setup.exe` 大小（`49,350,112 B`）與 SHA-256（`509d5851986624a43dd70eaaf597da5847f4b6e93d3e0b11e75a089977da443d`）與本機建置完全一致。[Repository integrity CI（`43e74d6e`）](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/45007011143) 與後續清理提交 [CI（`bb77de56`）](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/45008004279) 皆已通過。

## 0.6.0（2026-11-15）

- **升版提交**為 `0cd8b09f`，同步 Tauri 設定、Cargo 套件與鎖檔。相較 0.5.0，新增特徵名稱唯一、曲線與實體分列、參數節點、估計值標記及篩選（ADR 0254），並支援組合件 AI 即時連線（ADR 0253）。本機 MCP 須一併換成協定 v2。
- **格式相容性**。0.6.0 支援 Schema 96 和舊格式零件。存成 v96 的零件須用支援 v96 的版本開啟。
- **安裝檔**為 `3D-Builder_0.6.0_x64-setup.exe`，13,177,478 B，未簽章。從 GitHub Release 重新下載，大小與 SHA-256 `06646cab80753e2d0635240900809fd9e691de6428722d8eafedcc22becdac40` 與建置檔一致。[GitHub Release v0.6.0](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.6.0)
- **本機驗證**。Tauri 建置通過，Rust 無警告，Vite 仍有相依套件警告。從 0.5.0 直接覆蓋安裝，安裝程式回傳 0，登錄、`desktop.exe` 及解除安裝程式版本均為 0.6.0。安裝後在桌面 WebView2 實測開啟 v96 零件並顯示估計值徽章，也成功開啟舊格式鑽頭樣本。
- **發布驗證**。完整 `verify:ui` 279/279，Linux、Windows、macOS CI 與 Pages 部署通過。標籤 `v0.6.0` 指向 `0cd8b09f`。[CI 結果](https://github.com/Chun-Chieh-Chang/3D-Builder/actions/runs/43693763338)

## 0.5.0（2026-11-14）

- **為什麼升版**：把 Codex 中斷前的兩項首版整合進 `main` 後發佈（使用者選「先整合兩個首版」「整合後發 0.4.1」，2026-11-14）。先以 0.4.1 建置、驗證並提交（`b3771674`，見下節），發 Release 前 Claude 提出版號未對照下方 SOP（「新增功能群……升第二碼」），使用者改選 0.5.0。
- **升版提交**：`tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 的 `desktop` 項由 0.4.1 改為 0.5.0，同樣的三處。建置來源 `b3771674`（工作樹只有這三處變更；`b3771674` 相對 `5e4d1ad6` 只改版號與本檔）。零件格式仍為 Schema 95，與 0.4.x 互開。
- **安裝包**：`apps/desktop/src-tauri/target/release/bundle/nsis/3D-Builder_0.5.0_x64-setup.exe`，13,128,755 B，SHA-256 `7d0b5d661eff008b817879bdc06cd739fab70955bbec22eea7bb0ad67abb4975`。與 0.4.0 一樣未簽章。
- **下載**：GitHub Release [`v0.5.0`](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.5.0)（2026-11-14 發佈，標記為 Latest；標籤指向升版提交 `da072cd5`，其 CI run 43600371414 三平台 integrity 綠、Pages 已部署），附件 `3D-Builder_0.5.0_x64-setup.exe` 從 Release 重新下載核對，大小與 SHA-256 與本機建置一致。另一台電腦以 `gh release download v0.5.0` 取得。
- **驗證**：
  - Tauri 建置 exit 0（日誌 `scratch/ci/desktop-0.5.0-build.log`），0 錯誤；唯一的警告與 0.4.0 相同，出自相依套件 `@salusoft89/planegcs` 的 `new URL("./", import.meta.url)`，不是本專案程式。`desktop.exe` 與安裝檔的檔案／產品版本皆為 0.5.0，啟動 10 秒仍運行、有回應，視窗標題 `3D-Builder`。
  - 完整 `verify:ui` **278／278**：在 `5e4d1ad6`（加上 0.4.1 的三個版本檔變更）執行，20:11–21:19。版號不影響網頁版，之後只改版號，未重跑。其間系統記憶體不足，Claude Code 終止了背景的包裝殼與進度監看，但測試行程未被終止並跑完，結果有效；結束後 5393／9333 埠已釋放。
  - CI：`b3771674` 的 Repository integrity（run 43599955084）通過；`5e4d1ad6`（run 43592886532）三平台綠、Pages 已部署；全量單元測試最近一次為 `25378d69`（run 43591347743）8 片全綠，之後的提交只改 MCP 的工作區路徑檢查與其測試、版號與文件。
- **修訂說明**（相對 0.4.0 的 `8c18cb4e`）：
  - **輸出互動拆解示意**（`498049f5`）：組合件的爆炸視圖可從「檔案 → 輸出互動拆解示意」輸出成單一 HTML，離線以瀏覽器開啟，可逐步播放拆解並與 BOM 雙向高亮。
  - **不在安裝包內**：無視窗組合件 MCP 工具（`25378d69`，`assembly_*` 六個）與其工作區路徑檢查修正（`bc642eb1`、`5e4d1ad6`，同時補掉自 MCP 首版就存在、經連結把檔案寫到工作區外的漏洞）屬 `apps/mcp`，不隨桌面版發佈；其餘為 CI 與文件提交。
- **覆蓋安裝（2026-11-14 21:32，本機）**：本機原為 0.4.1（再之前 0.4.0，見下節）。不解除安裝，直接以 `/S` 執行 0.5.0 安裝檔，exit 0。之後登錄（`HKCU\…\Uninstall\3D-Builder`）只有一筆、版本 0.5.0；`desktop.exe`、`uninstall.exe` 都是 0.5.0；開始功能表與桌面捷徑指向 `%LOCALAPPDATA%\3D-Builder\desktop.exe`；啟動 10 秒仍運行，標題 `3D-Builder`。
  - 安裝後的 `desktop.exe` 與 `target/release/desktop.exe` 雜湊不同：兩者大小相同、只差 3 個位元組，是 Tauri 打包時把 `__TAURI_BUNDLE_TYPE_VAR_UNK` 改寫成 `…_NSS`（標記安裝包類型），程式本身相同（0.4.1 時逐位元組比對確認）。核對安裝結果時以此為準，不要把雜湊不同當成裝錯版本。
- **未驗**：在安裝好的 0.5.0 從畫面實際輸出互動拆解 HTML（瀏覽器版與 Codex 的驗收包已驗過，本次安裝包未重做）；0.4.0 → 0.5.0 直接覆蓋（本機路徑是 0.4.0 → 0.4.1 → 0.5.0，兩次都通過）。

## 0.4.1（2026-11-14，**建置並提交，但從未發佈**）

- 內容與 0.5.0 相同（建置來源 `5e4d1ad6`），只有版號不同。升版提交 `b3771674` 已推送到 `main`；發 Release 前使用者依 SOP 改為 0.5.0，所以沒有 `v0.4.1` Release 或標籤。
- 版號 0.4.1 是 Claude 建議、使用者選定，當時未對照 SOP（新增功能群應升第二碼）。**教訓**：建議版號前先讀本檔的升版 SOP。
- 安裝包 `3D-Builder_0.4.1_x64-setup.exe`，13,129,684 B，SHA-256 `beff7b0249194079354f56d912e01811fb2db3adb7c13a02cf8d0fb21c727712`，建置 exit 0、版本 0.4.1、啟動正常。本機曾以 `/S` 從 0.4.0 覆蓋安裝成功（21:25，登錄一筆、版本 0.4.1、捷徑正確、可啟動），之後再覆蓋成 0.5.0。

## 0.4.0（2026-11-14）

- **為什麼升版**：使用者從 GitHub 拿到的仍是 0.2.5：Release 最新一直是 `v0.2.5`，0.3.0 只在本機建置、從未發佈，而且只含到 `f775c534`，之後 `main` 又有 36 個提交（16 個改產品程式）。使用者選擇從 `main` 升 0.4.0 並發佈（2026-11-14）。
- **升版提交**：`tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 的 `desktop` 項改為 0.4.0，與 0.3.0 相同的三處。建置來源 `ff6e2db6`（工作樹只有這三處變更）。零件格式為 Schema 95。
- **安裝包**：`apps/desktop/src-tauri/target/release/bundle/nsis/3D-Builder_0.4.0_x64-setup.exe`，13,042,489 B，SHA-256 `905c6f1103e8515700d39dbcaf7ea5ba36638522ef264182f748d65a9627a4b1`。
- **下載**：GitHub Release [`v0.4.0`](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.4.0)（2026-11-14 發佈，標記為 Latest；標籤指向升版提交 `8c18cb4e`），附件 `3D-Builder_0.4.0_x64-setup.exe` 從 Release 重新下載核對，大小與 SHA-256 與本機建置一致。另一台電腦以 `gh release download v0.4.0` 取得，安裝檔不進 git。第一次建立時 `--target` 給了不完整的 SHA，GitHub 以 422 拒絕，未留下 Release 或標籤，改用完整 SHA 重建。
- **驗證**：
  - Tauri 建置 exit 0。日誌有一則 Vite 警告 `new URL("./", import.meta.url) doesn't exist at build time`，出自相依套件 `@salusoft89/planegcs` 自帶的 `planegcs.js`，不是本專案程式。另有數則 Node 模組「為瀏覽器外部化」的提示，其中 `packages/sketch/src/planegcs.ts` 的 `node:module`／`node:fs/promises` 只在沒有 `wasmUrl` 時（Node）載入；頁面的兩個 Worker（`job.worker.ts`、`kernel.worker.ts`）都傳 `wasmUrl`，走 `fetch`。
  - `desktop.exe` 檔案與產品版本皆為 0.4.0，啟動 10 秒仍運行，視窗標題為 `3D-Builder`。
  - 同一個 `ff6e2db6` 完整 `verify:ui` **278／278**（16:40–17:48，執行期間工作樹無其他變更）。`2074f4b4` 改了求解器在瀏覽器的載入（wasm 記憶體改為 32 MiB 再交給 emscripten），之前只在 Node 驗過，這一輪是它在真實瀏覽器的驗證。
  - CI：`ff6e2db6` 的 Repository integrity（run 43575495682）三平台與 8 片全量單元測試全綠。
- **修訂說明**（相對 0.3.0 的 `f775c534`）：
  - **STEP 特徵辨識**：嚴格重建與無端蓋導角角落（`3d95d2e7`、`bea6f98a`）；精確 NURBS 草圖輪廓與精確滾球圓角（`3b1ba1f6`，C1、C2.7–C2.14）；自由曲面上的圓角、改以曲面偏差比對重建（ADR 0248）；每個面依原檔精度容許（ADR 0249）；樣條面讀成其實是的簡單曲面（ADR 0250）；多段圓弧近似的草圖求解器記憶體不足與變慢（`2074f4b4`、`db5a4af0`）。
  - **樣條輪廓的拔模伸長**（ADR 0251）。
  - **移動面**：位移過大先回報 `moveTooFar`（`78264823`）。
  - 零件格式 Schema 94 → 95（`FilletFeature.exact`，辨識重建用）。
  - **不在安裝包內**：MCP 的 AI CAD 工具與無 GUI CLI（ADR 0252、`f673f11a`）屬 `apps/mcp`／`packages/cli`，不隨桌面版發佈。
- **覆蓋安裝（2026-11-14 18:11，本機）**：本機原本沒有安裝任何版本。以 `/S` 靜默安裝 0.2.5（`scratch/feature-recognition/installer-baselines/`，SHA-256 與 Release 一致）到 `%LOCALAPPDATA%\3D-Builder`，啟動正常；不解除安裝，直接以 `/S` 執行 0.4.0 安裝檔，exit 0。之後登錄（`HKCU\…\Uninstall\3D-Builder`）只有一筆、版本 0.4.0；`desktop.exe`、`uninstall.exe` 都是 0.4.0；開始功能表與桌面捷徑指向 `%LOCALAPPDATA%\3D-Builder\desktop.exe`；啟動 10 秒仍運行，標題 `3D-Builder`。本機留著 0.4.0。
- **未驗**：以安裝好的 0.4.0 開啟舊版存的零件檔（要在畫面操作；舊格式升級只有單元測試）；0.3.0 → 0.4.0（0.3.0 從未發佈）。

## 0.3.0（2026-11-08）

- **升版提交**：`f775c534`，同步 Tauri、Cargo 套件與鎖檔。截面間隙、同層多拔模角辨識、孔精靈鑽尖角、草圖分割與自動標尺寸一併納入。零件格式為 Schema 94。
- **安裝包**：`apps/desktop/src-tauri/target/release/bundle/nsis/3D-Builder_0.3.0_x64-setup.exe`，12,962,665 B，SHA-256 `474940dbd4ab41fd498236eb76209359d2e3168f33a15108200aafe740da1b57`。
- **驗證**：Tauri 建置 exit 0，日誌無警告或錯誤。打包的 `desktop.exe` 檔案與產品版本皆為 0.3.0，啟動 10 秒仍運行，視窗標題為 `3D-Builder`。此版的功能基準 `6fd1a6f4` 已通過完整瀏覽器 278/278，Vitest 4,738 通過、26 略過、0 失敗。
- **本機升級待驗**：`0.2.5` 基準保留在 `scratch/feature-recognition/installer-baselines/`，雜湊與既有 Release 一致。打包驗證已完成，實際覆蓋安裝及使用者檔案重開待驗。

## 0.2.5（2026-11-06）

- **升版提交**：`a1cec186` chore(desktop): bump the desktop app to 0.2.5（`tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 的 `desktop` 項）。
- **建置紀錄**：
  | 建置 | 來源提交 | desktop.exe | 安裝檔 | 備註 |
  |---|---|---|---|---|
  | 11-06 07:22–07:24 | `a1cec186` | 14,471,680 B | 12,556,912 B | 第二次建置；第一次（07:19）失敗，見下 |
- **下載**：GitHub Release [`v0.2.5`](https://github.com/Chun-Chieh-Chang/3D-Builder/releases/tag/v0.2.5)（標籤指向 `a1cec186`），附件 `3D-Builder_0.2.5_x64-setup.exe` 與本機建置一致：12,556,912 B，SHA-256 `b6ff82a6712f0c59b117f4b01aeb3e2ef80fc27d2dfb3f8ab7f62fa06696facb`。另一台電腦從這裡下載（`gh release download v0.2.5`），安裝檔不進 git。
- **修訂說明**（相對 0.2.4 的 `252555fd`）：
  - **設計配合件：鎖定時保留既有加工歷史**（`4f39618`，零件 Schema 91）：鎖定前已做的除料、圓角不再被略過。另外工具選單也有「設計配合件…」入口。
  - **AI 控制**（ADR 0237、0238）：工具選單「AI 控制」可讓本機的 MCP 伺服器（例如 Claude Code）連到開著的視窗，批次建模並一步復原。只操作零件；組合件與工程圖會拒絕。
  - **組合件線性排列的方向提示**（`4191511`）：方向選了組合件的 X／Y／Z 軸、而種子零件轉了超過 0.5° 時，方向欄下方會提示角度。只是提示，不會阻擋。
  - 開了這版存的、含新鎖定的零件檔是 Schema 91，**0.2.4 以前的版本打不開**。
- **驗證**：
  - 建置記錄 0 錯誤 0 警告；exe 檔案／產品版本 0.2.5（`VS_FIXEDFILEINFO` 0.2.5.0）。
  - 來源提交已過完整 `verify:ui` **270／270**（11-05 21:21–22:27，約 66 分鐘），CI 三平台 integrity 皆 success。
  - **尚未做**：「啟動 10 秒存活、視窗標題 `3D-Builder`」這項沒有執行，因為這個工作階段只能在 Windows 上點擊，不能代為啟動程式。安裝檔本身也未實際安裝。兩項都留給使用者的安裝實測（T1）。
- **第一次建置失敗（07:19）**：網頁建置正常，Rust 的 `tauri` 建置腳本讀不到 `F:\Self-developed_Apps\…\target\release\build\tauri-…\out\permissions\…`。`target\` 是從另一台電腦（專案在 F: 槽）同步過來的，4 個建置腳本輸出（`tauri`、`desktop`、`webview2-com-sys`、`vswhom-sys`）記著那台的絕對路徑。把這 4 個輸出與對應的 `.fingerprint` 移開後重建就通過了；之後經使用者同意，刪除了移開的快取，以及 0.2.0–0.2.2 的舊安裝檔。**教訓**：`apps/desktop/src-tauri/target/` 不應跨電腦同步；同步了就要先清掉建置腳本輸出再建。

## 0.2.4（2026-11-04）

- **升版提交**：`chore(desktop): bump the desktop app to 0.2.4`（`tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 的 `desktop` 項）。
- **建置紀錄**：
  | 建置 | 來源提交 | desktop.exe | 安裝檔 |
  |---|---|---|---|
  | 11-04 16:42 | `252555fd` | 14,468,608 B | 12,533,978 B |
- **修訂說明**（相對 0.2.3）：
  - **設計配合件…**（ADR 0236，零件 Schema 90）：在本體或實體面上按右鍵，把它鎖定成參考件；旁邊的填料長成「配合件1」，除料、組合、修改特徵都不會改到鎖定件；3D 視窗的提示列有「產生組合件」按鈕。設計樹本體右鍵可「解除鎖定」。
  - 開了這版存的、含鎖定本體的零件檔是 Schema 90，**0.2.3 以前的版本打不開**（舊版拒絕較新的檔案）。
- **驗證**：建置記錄 0 錯誤 0 警告；exe 檔案／產品版本 0.2.4；打包的網頁含新功能（`mating-bar`）；啟動 18 秒內視窗標題皆為 `3D-Builder`；來源提交已過 `npm run check`（4421 項）與完整 `verify:ui` 270／270。安裝檔本身**未在本機實際安裝**。

## 0.2.3（2026-11-04）

- **升版提交**：`f4eeaf73` chore(desktop): bump the desktop app to 0.2.3（`tauri.conf.json`、`Cargo.toml`、`Cargo.lock` 的 `desktop` 項）。
- **建置紀錄**：
  | 建置 | 來源提交 | desktop.exe | 安裝檔 | 備註 |
  |---|---|---|---|---|
  | 11-04 11:30 | `f4eeaf73` | 14,460,928 B | 12,525,180 B | 已被 13:08 的建置覆蓋 |
  | 11-04 13:08 | `1842f186` | 14,462,976 B | 12,527,324 B | **目前檔案** |
- **修訂說明**（相對 0.2.2，共約 415 個提交；以下為重點，細節見 `DEV_LOG.md` 10-12 至 11-04 各節）：
  - **當日修正**
    - 檢視工具列在較窄的視窗被擠壓：固定自然寬度、不換行，過窄時橫向捲動（13:08 版才有）。
    - 「轉換實體引用」點含圓弧的面被判過多定義：引用圓弧三點固定、以三點決定半徑與角度（`eb1646cd`）。
    - 新建且未動過的文件，分頁標題只顯示「3D-Builder」（`c391724d`）。
    - 異型孔與螺紋標註整合、直接定位孔（`01852567`，ADR 0235；13:08 版才有）。
  - **檔案與交換**：DXF 匯入草圖（ADR 0219）、IGES 輸出與輸入（ADR 0220）、STL 輸出與輸入（ADR 0221）、瀏覽器內專案（Firefox／Safari 可用組合件與工程圖，ADR 0233）、單一打包檔 `.3dbp`（Pack and Go，ADR 0234）。
  - **草圖**：樣條、橢圓、文字；草圖內建軸、頂點／基準／較前草圖的參照、任意曲線貫穿點；移動／複製／旋轉／縮放與草圖陣列；拘束擴充、固定整個圖元、圓弧最近／最遠距離；草圖附著；繪製時輸入尺寸、操作預覽、拖曳修剪等互動改善（P0–P4）。
  - **特徵**：螺旋曲線與沿螺旋掃出（彈簧）、變化半徑圓角、沿曲線複製排列、分割／移動複製／刪除保留本體、齒輪與齒條、鈑金凸折與斷開角落、螺紋入口錐面、伸長除料「保留輪廓內」（ADR 0231／0232）。
  - **組合件**：以座標軸移動、看得見的干涉檢查、設計樹展開零件基準做結合、「正視於」與選擇濾器。
  - **工程圖**：多圖頁、局部剖視、任意角度／階梯／對正剖面、剖面線樣式、尺寸類型與互動修訂、孔與螺紋標註、公差疊字、第三角法預設。
  - **畫面**：透明塗彩、預設網格、右鍵選單、SolidCraft 圖示與選單設計。
- **驗證**：建置記錄 0 錯誤 0 警告；exe 檔案版本與產品版本皆 0.2.3；啟動 10 秒存活、視窗標題 `3D-Builder`；完整 `npm run verify:ui` 268／268 通過（工具列修正那輪）。安裝檔本身**未在本機實際安裝**。
- **教訓**：11:30 與 13:08 兩次建置內容不同卻同為 0.2.3，11:30 版已被覆蓋。之後**內容變了就升版**（見下方「升版規則」）。

## 0.2.2（2026-10-11）

- **升版提交**：`a1936c06` chore(desktop): bump version to 0.2.2 and rebuild installer with thread features。
- **升版原因**：上午 09:55 的 0.2.1 安裝檔早於 11:47 交付的螺牙第二階段，經使用者確認後升版。
- **建置紀錄**：
  | 建置 | 來源提交 | desktop.exe | 安裝檔 |
  |---|---|---|---|
  | 10-11 12:01 | `a1936c06` | 13,794,304 B | 11,871,971 B |
  | 10-15 晚 | `10249a5d`（含 F: 電腦的全部提交） | 13,885,952 B | 11,965,187 B |
  | 10-20 09:14 | 約 `b62485df`（推定） | 13,960,192 B | 12,037,852 B |
- **修訂說明**：
  - 螺牙特徵第二階段：42 種 ISO Metric／UNC 標準規格庫、60° 牙型解析推導、兩端漸縮收尾（消除 90° 刃口）、PropertyManager 面板整合（零件 Schema 53）。
  - 10-15、10-20 兩次重建只更新內容，版本號未變（同上教訓）。

## 0.2.1（2026-10-11 上午）

- **升版提交**：`dc84eeb5`（落實 2026-10-11 決策）。
- **修訂說明**：
  - 質量特性自適應高精度積分（`massProps` 預設啟用）。
  - `moveFace` 記憶體守恆重構。
  - `check:perf` 計時隔離。
  - 說明視窗內容更新、10 大主題繁中對照（0.2.0 時說明還是舊內容）。

## 0.2.0（2026-10-09）

- **升版提交**：`e2bc94e8` Desktop 0.2.0（`tauri.conf.json`、`Cargo.toml`、`Cargo.lock`）。
- **內容**：含到 `291c0c7` 的程式；與 0.1.0 相差約 164 個提交（Phase 3b 之後的功能，詳見該期間的 `DEV_LOG.md`）。
- **修訂說明**：
  - 平板型式 DXF 的折彎註記不再上下顛倒（`flatDxf.ts`）。
  - 已知：說明視窗仍是舊內容（0.2.1 更新）。
- **驗證**：只看了建置輸出，沒有安裝或啟動；另一台電腦的安裝測試（ADR 0052 驗收第 3、7 項）留待使用者回報。

## 0.1.0（2026-10-03）

- **提交**：`3bded0f1` 3b-6: desktop shell（Tauri 2 包網頁版、NSIS 安裝檔、探針腳本）。
- **修訂說明**：首版桌面殼，決定見 [ADR 0052](adr/0052-desktop-shell.md)：
  - 殼只是一個視窗，載入 `apps/web/dist`；Rust 只有 `main.rs`，網頁版與桌面版同一份程式。
  - 檔案存取沿用瀏覽器 API（WebView2 內 `showOpenFilePicker` 等可用），不需外掛。
  - 離線：WASM 與資產都在安裝檔內；NSIS、`currentUser` 安裝，不需系統管理員。

---

## 升版與重建 SOP（之後增修時照做）

1. **何時升版**：建置來源提交與上一次建置不同（內容有變）就升版；只有重新打包同一個提交才可沿用版號。
   - 修補（修缺陷、小改）升第三碼，例如 0.2.3 → 0.2.4；新增功能群或檔案格式（Schema）不相容時升第二碼。
2. **改版號**：在乾淨的工作樹執行 `node scripts/version.mjs bump <patch|minor|major>`（2026-12-03 起，見[版本規則](versioning.md)）。它一次改四處並提交、打標籤，不推送：
   - `apps/desktop/src-tauri/tauri.conf.json` 的 `"version"`（唯一來源）
   - `apps/desktop/src-tauri/Cargo.toml` 的 `version`
   - `apps/desktop/src-tauri/Cargo.lock` 中 `name = "desktop"` 那一項的 `version`（同檔其他 `0.2.x` 是無關的套件，例如 `num-conv`，不會被改）
   - `apps/mcp/src/main.ts` 的 `VERSION`（舊 SOP 只列前三處；0.8.0 時已一併同步）
   - 四處不一致時，`npm run lint:repo`（推送前與 CI）會擋下。
3. **建置**：`npm run build -w @3db/desktop`（會先 `npm run build -w @3db/web`）。
   Rust 編譯約 1–2 分鐘；在背景或獨立行程執行，避免指令逾時中斷。
4. **驗收**：
   - 建置記錄 0 錯誤 0 警告。
   - `desktop.exe` 的檔案版本／產品版本等於新版號。
   - 啟動 10 秒仍存活、視窗標題 `3D-Builder`，然後關閉。
   - 交付前的 `main` 已通過完整 `npm run verify:ui`。
5. **舊版安裝檔**：`target/release/bundle/nsis/` 只保留目前版本；刪除舊版前先取得使用者同意（全域規則 §8）。
6. **更新本檔**：在「一覽」與對應版本段落補上建置時間、來源提交、檔案大小與修訂說明；版號變更的提交訊息 `chore(desktop): bump the desktop app to X.Y.Z` 由升版指令寫入。
