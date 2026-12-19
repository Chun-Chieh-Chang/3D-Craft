# ADR 0274：組合件就地編輯零件與外部參考（兩階段）

日期：2026-12-05。狀態：**設計稿已核准；階段一、階段二、第 5 節的外部參考與第 6 節的共用零件提示都已實作**（使用者 2026-12-05 裁決；階段二的實作紀錄與與第 4 節的差異見第 11 節，外部參考見第 12 節，共用零件提示見第 13 節）。對應藍圖 [C15.17 由上而下設計](../blueprint.md) 與 B4.4 一般外部參考；本 ADR 同時取代 ADR 0236 §「不在本 ADR 範圍：組合件中關聯編輯」的保留。

本文件是**設計規格稿**：第 10 節記錄階段一的實作結果，第 7 節是實作後必須滿足的驗收條件（已達成者標明出處）。

## 1. 問題與現況

- 組合件（`.3dba`）以 `files: FileRef[]` 記一次相對路徑，元件只存檔案 ID（[ADR 0011](0011-assembly-skeleton.md)、`packages/model/src/schema.ts:1454`）。零件檔（`.3dbx`）是獨立檔案（[ADR 0008](0008-part-file.md)）。
- **「編輯元件的零件」今天已經做得到一半**：組合件樹右鍵「開啟零件」→ 零件成為開啟中的文件 → 編輯 → 儲存 → 「返回組合件」，回來時組合件**整份從磁碟重讀**（`apps/web/src/state/store.ts:4361` `openComponentPart`、`store.ts:4442` `returnToAssembly`、`store.ts:4447` `reopenAssembly`），所以改動會被吃到。
- 但這條路徑有四個真實缺陷：
  1. **組合件的未儲存變更與 undo 堆會消失**：開零件時直接 `closeAssembly()`（`store.ts:4246`），回來時 `reopenAssembly` → `showAssembly` → 新的 `AssemblyStore`（`store.ts:4463`）→ 新的 `AssemblyHistory`。零件的編輯屬 `DocHistory`、組合件的屬 `AssemblyHistory`（`packages/model/src/history.ts:217`），兩者互不相通。
  2. **整份重讀＝所有零件重建**：Worker 以內容雜湊快取零件（`apps/web/src/worker/kernel.worker.ts:106`），回來時新 AssemblyStore 會重讀每個零件檔、換 key、重建每個零件；只改一個零件卻要重算全部（[ADR 0015](0015-step-assembly-export.md) 同樣依賴這個快取）。
  3. **看不到組合件就改不了**：離開組合件期間無法一邊看著組合件一邊調零件，也無法在同一個 undo 步驟裡「改零件 → 調配合」。
  4. **沒有連結狀態**：組合件不知道零件檔是否被外部改過、要不要跟進；藍圖 B4.4 的「鎖住／斷開」沒有實作。
- 配合（mate）是這條路徑最脆弱的一環：配合以零件的 **persistent name** 綁定元素（`packages/regen/src/assembly.ts:188`），改了零件可能讓某個配合的元素消失，配合只會報 `missing`（`packages/regen/src/assembly.ts:196`），目前沒有任何介面把這件事集中呈現給使用者。

## 2. 使用者裁決（2026-12-05）

| 項 | 裁決 |
| --- | --- |
| 範圍 | 兩者都寫進同一份 ADR，**分兩階段實作**：先做「保留組合件狀態的增量更新」，再做「真正就地編輯」 |
| 外部參考 | **納入**，一併升 `ASSEMBLY_SCHEMA_VERSION`（藍圖 C15.17 後半、B4.4） |
| 共用零件 | **照樣編輯**，但提示「此零件也被 N 處引用」 |
| MCP | **本次不做**桌面以外的部分，MCP 工具留待下一階段 |

## 3. 階段一：保留組合件狀態的增量更新（不動「一次開一份文件」）

目標：**不引入第二個文件槽**，只修掉第 1 節的缺陷 1、2 與配合失效的回報。改動集中在 `apps/web/src/state/`。

### 3.1 回程不再整份重讀

- `store.returnToAssembly()` 改為：以**記憶體中的組合件文件**（含未儲存變更）重新開啟，而不是從磁碟重讀 `.3dba`。`showAssembly(source)` 已經接受 `doc` 與 `handle`（`store.ts:4463-4478`），因此這條路徑不需要新的檔案 I/O。
- 組合件此時**必須標記為未儲存**：記憶體中的文件可能與磁碟不同，`AssemblyStore` 的 dirty 狀態要如實反映（SolidWorks 的行為）。
- 開零件前的守門維持現況：組合件有未儲存變更時仍先問「要儲存變更嗎？」（`store.ts:3873` `guard`），但新增一個選項「不儲存，直接編輯零件」，其後續回到組合件時**保留**該未儲存版本（不得像現況那樣把它丟掉）。

### 3.2 只重建改動的那個零件

- `AssemblyStore` 新增「重新載入指定檔案」的能力（現有 `load(path)` 遇到已載入的路徑會直接返回，`apps/web/src/state/assembly.ts:563-567`；`refresh()` 已有依時間戳重讀的邏輯，`assembly.ts:649-674`）。回程時只對**剛被編輯的那個零件檔**重讀，其他零件沿用既有的 `PartBuildPayload`。
- 重讀後沿用既有的內容雜湊快取：檔案位元組沒變就是同一個 key，Worker 不會重建（`kernel.worker.ts:106`、`:484`）；變了才是新 key → 新建構 → 舊的由 `retainParts` 釋放（`kernel.worker.ts:962`、`assembly.ts:689`）。
- **必須避免的退化**：回程時若把所有零件都重新讀過，會把「只改一個」的優勢抵銷掉。驗收條件見第 7 節。

### 3.3 配合失效要看得見

- 回程後重新解算，逐個檢查配合狀態；出現 `missing`／`遺失參考` 時，在組合件面板集中列出「N 個配合因零件改動而失效」，可點入對應的配合（解算結果本來就帶回每個配合的狀態，`packages/regen/src/assembly.ts:60`、`:106`）。
- 這是**報告**，不是阻擋：失效的配合不得讓整個組合件建構失敗（否則使用者會以為零件改壞了）。

## 4. 階段二：真正的就地編輯（組合件留在畫面上）

### 4.1 文件結構：一個開啟中的零件槽

- `store` 保留「一次開一份文件」的既有決定（[ADR 0011](0011-assembly-skeleton.md) 2026-09-28），但**增加一個正在編輯的零件槽**：`editing: { path, doc, history, handle } | null`（`store.ts:426-428` 目前只有 `active: DocumentKind` 與 `asm: AssemblyState | null`）。
- `active` **不新增第三種 DocumentKind**：`active` 仍是 `'assembly'`，編輯中的零件是附屬狀態。這樣 `App.tsx:43-44` 判斷 `assembly ? <AssemblyTree/> : <FeatureTree/>` 的結構不必大改，只需讓右側面板在 `editing` 存在時改顯示零件的特徵樹與屬性面板。
- 零件的視覺回饋：畫面仍是組合件，被編輯的零件以著色（沿用既有 `highlight`／`transparent` 機制）標示，避免「我正在改哪一個」不明。

### 4.2 undo 分層（明確取捨）

- **不提供跨邊界的單一 undo**。`History<D, C>` 以單一命令聯集為型別（`packages/model/src/history.ts:47`），零件的 `Command` 與組合件的 `AssemblyCommand` 聯集不同，要合併需要新的抽象；更關鍵的是「混合 undo」的語意在使用者操作上是危險的（撤銷順序不明、一次撤銷可能跨兩個文件）。
- 因此：**零件面板的 undo 只撤銷零件變更；回到組合件後的 undo 只撤銷組合件變更**。兩個文件的歷史各自完整、各自可重做，介面上不混用。
- 取捨的代價寫在這裡：使用者無法用一次 Ctrl+Z 撤銷「改零件」再「調配合」的整組操作。

### 4.3 編輯零件的入口與離開

- 入口沿用現有的三處（`apps/web/src/actions.ts:330` 右鍵「開啟零件」、`apps/web/src/components/AssemblyTree.tsx:154` 雙擊零件特徵、`apps/web/src/contextMenus.ts:156` 特徵選單），在階段二改為「就地開啟」而不是「開啟另一份文件」。
- 離開：面板上的「完成編輯零件」回到組合件，觸發第 3.3 節的重新解算與失效配合回報。
- 零件本身的儲存仍是使用者決定（零件檔是獨立檔案，`store.ts:4190` 寫回原檔）；**未儲存的零件變更不得被悄悄丟掉**：離開就地編輯時若零件有未儲存變更，要問「要儲存變更嗎？」，與現有 `guard`（`store.ts:3873`）一致。

## 5. 外部參考：鎖住／斷開（Assembly Schema v7 → v8）

### 5.1 資料結構

- `FileRef`（`packages/model/src/schema.ts:1454`）新增選用欄位 `link?: { state: 'linked' | 'locked' | 'detached'; lastKnownHash?: string; lastSeenAt?: number }`。
- `ASSEMBLY_SCHEMA_VERSION` 由 `7` 升為 `8`，`migrations[7]` 無損回傳原文件（`packages/model/src/schema.ts:1438`、序列化遷移表 `packages/model/src/serialize.ts:58`）。未含 `link` 的舊檔視為全部 `linked`。

### 5.2 三種狀態的行為

| 狀態 | 行為 |
| --- | --- |
| `linked`（預設） | 與現況相同：檔案在磁碟上被改過就跟進（時間戳比對，`assembly.ts:664`）。 |
| `locked` | **不自動跟進外部改動**：回到組合件時不重讀該零件檔，沿用已載入的建構結果，等同凍結在最後一次讀到的版本。使用者要主動「更新連結」才跟進。 |
| `detached`（斷開） | 組合件不再**讀取**該檔案（路徑保留為紀錄，下次開啟仍要靠它建構）；元件仍使用最後一次建構的結果。檔案路徑保留為紀錄，重新指定時走既有的 `relinkFile`（`packages/model/src/assembly.ts:234`）。 |

### 5.3 為什麼鎖住不需要內嵌快照

- [ADR 0011](0011-assembly-skeleton.md) #5 刻意**不在組合件裡存雜湊**（「雜湊是別的檔案的衍生資料…要嘛過時」）。`lastKnownHash` 在此處是為了偵測「連結已被外部改動」而存在的最小欄位，不是用來重建幾何。
- 鎖住要的是「不要重讀檔」，而 Worker 已按內容雜湊快取建構結果（`kernel.worker.ts:106`）：只要不重讀檔，就會沿用同一份建構 → 等於凍結。**因此不需要把零件的位元組內嵌進 `.3dba`**，這是本設計刻意避開的體積陷阱。
- `lastKnownHash` 的必要性：鎖住時若使用者手動更新連結，要能比對新舊內容確實不同；解鎖時要能告知「外部已改過，是否跟進」。

### 5.4 誠實的限制

- **斷開的組合件不能獨立分享**：`detached` 的元件仍需要那份零件檔的建構結果，而建構結果不在組合件裡。把斷開的組合件交給別人，別人會看到該元件缺料。這一點必須在介面上明講（斷開時提示「此組合件從此不再跟隨零件檔，交付時須一併附上零件檔」）。
- **斷開只保證「不讀檔」，不保證「離開這次開啟後仍有形體」**：本設計不內嵌位元組，所以目前建構的結果只活在這個頁面的記憶體裡。「重新計算」不會重讀斷開的檔案（狀態與建構都留著），但**下次開啟組合件時仍需讀取該零件檔**才能建構。對話框必須把這兩件事分開寫清楚，不能讓使用者以為斷開等於「自帶零件」。
- 這是「不內嵌快照」的必然代價。另一條路（內嵌 bytes）會讓 `.3dba` 膨脹到零件的量級，本 ADR 不採。

## 6. 共用零件的提示

- 決策（使用者裁決）：**照樣編輯**，但提示。
- 實作：編輯零件前，統計該零件（以**正規化後的相對路徑**比對，跨資料夾的 `../` 也要正規化到同一個絕對路徑）在目前專案資料夾中被多少個 `.3dba` 引用，顯示「此零件也被本專案的 N 個組合件引用，編輯會同時改到它們」。
- 計數要真的讀檔（每個 `.3dba` 的 `document.json` 裡的 `files[].path`），不能只數目前開著的組合件——否則提示會少報。計數結果快取，專案內檔案異動時失效。
- 提示是**資訊**，不阻擋編輯（與裁決一致）。
- 注意：組合件的 `files[].path` 是相對該組合件檔案資料夾的路徑（`packages/model/src/paths.ts:1`），所以比對前必須先解析成絕對路徑再正規化。
- **已實作（2026-12-06）**：實作紀錄與驗收見第 13 節。

## 7. 驗收條件（實作後必須滿足）

**階段一**
- 單元／整合測試：開零件 → 編輯 → 儲存 → 返回後，組合件**未儲存的變更仍在**（含一個未儲存的配合位置），且零件改動被吃到。
- 單元／整合測試：只改一個零件時，**其他零件不重建**（以 Worker `buildPart` 的呼叫次數或 `PartBuildPayload` 的 identity 斷言，不能以「看起來對」斷言）。
- 整合測試：零件改動使某個配合失效時，介面列出失效配合，且**組合件整體仍可建構**。
- e2e：右鍵「開啟零件」→ 改長度 → 返回 → 畫面上的零件是新長度，且配合面板出現失效提示。

**階段二**
- 單元／整合測試：就地編輯時畫面仍是組合件；零件的樹與屬性面板可用；零件的 undo 只撤銷零件變更，組合件的 undo 只撤銷組合件變更（兩堆互不影響）。
- 整合測試：離開就地編輯時零件有未儲存變更 → 出現「要儲存變更嗎？」，取消則變更**不丟失**。

**外部參考**
- 單元測試：`locked` 的零件在外部被改動後，回到組合件**不跟進**；手動「更新連結」才跟進，且 `lastKnownHash` 更新。
- 單元測試：`detached` 的元件不再讀檔；`relinkFile` 可重新指定。
- 遷移測試：v7 → v8 無損；v8 檔在舊程式上以 `format.newer` 被拒絕（`packages/model/src/serialize.ts:314`）。

**共用零件**
- 整合測試：同一零件被兩個組合件引用時，編輯前出現「也被 N 處引用」的提示，N 正確（以兩個真的 `.3dba` 檔做探針，不用 mock）。→ 已達成：`tests/phase4/assembly-shared-part-usage.test.ts`（見第 13 節）。

**全域**
- `npm run prepush` 全過；`verify:ui` 完整一輪全過（改到組合件流程不得只跑檔名過濾的腳本，AGENTS §2.1）。
- 行動視口（375／390／768 px）實測：新增的面板與提示滿足 44 px 觸控高度、14 px 字體、0 水平溢出。
- 記憶體：就地編輯會增加同一 Worker 內的零件重建次數（每個新內容雜湊一筆建構），須以 `(oc as any).wasmMemory?.buffer?.byteLength` 量測（唯一真實路徑，AGENTS §3.1），並確認高水位重啟（[ADR 0126](0126-worker-heap-recycling.md)）仍能接手。

## 8. 明確不做（本次）

- **MCP 工具**：使用者裁決留待下一階段。若之後要支援，先決條件是把 headless 支援範圍擴充（目前只吃 `.3dbx`、≤32 元件、≤64 配合、不支援隱藏／抑制／透明元件、子組件路徑、非基本配合，`apps/mcp/src/assemblySession.ts:31-42`），並沿用 live 模式的「一次批次一個 undo 步驟」語意（[ADR 0253](0253-ai-live-assembly.md)）。
- **虛擬零組件**（C15.17 的中間項）：不屬於「就地編輯零件」，另案處理。
- **跨文件外部參考的一般化**（B4.4 的面／邊層級）：本 ADR 只做**檔案層級**的連結狀態（鎖住／斷開），不做元素層級的外部參考。藍圖 `docs/blueprint.md` 已載明衍生本體不需要一般性外部參考；本 ADR 沿用同一克制。
- **內嵌零件快照**：見 §5.4，刻意不採。

## 9. 與既有文件的關係

- [ADR 0011](0011-assembly-skeleton.md)：本 ADR 擴充其「一次開一份文件」為「加上正在編輯的零件槽」，並在 `FileRef` 上補上它刻意留空的連結狀態（#5）。
- [ADR 0014](0014-moving-and-reference-files.md)：既有的「重新指定」流程（`relinkFile`）是 `detached` 狀態的再接回路徑。
- [ADR 0054](0054-derived-bodies.md)：既有「零件以相對路徑指向主零件」的單向整體引用先例；本 ADR 的連結狀態是同一條路徑概念在組合件層的擴充，但方向相反（組合件 → 零件）。
- [ADR 0013](0013-mate-ui.md)：配合由 Worker 解算、主執行緒只顯示的分工維持不變；§3.3 只增加失效配合的呈現。
- [ADR 0236](0236-mating-part-entry.md)：其明列的「組合件中關聯編輯」保留由本 ADR 接手。
- [ADR 0140](0140-drawing-open-part.md)：「開啟零件 → 返回」的既有流程是階段一的起點；工程圖側的同類流程不變。

## 10. 階段一的實作紀錄（2026-12-05）

### 10.1 改了什麼

- **組合件被「收起來」而不是被關閉**（`apps/web/src/state/store.ts`）：`store` 多了一個 `keptAssembly` 與 `editedPartPath`。`openComponentPart` 走新的 `open-component-part` 動作；`openPartFile` 在載入零件前呼叫 `putAwayAssembly()` 把組合件移到 `keptAssembly`（不呼叫 `close()`），`load()` 多一個 `keepAssembly` 參數，開零件時不關閉它。回到組合件時 `showKeptAssembly()` 把零件收起來、把組合件放回 `this.assembly`，再對**剛被編輯的那一個**零件呼叫新的 `AssemblyStore.reread(path)`。組合件的未儲存變更與 undo 堆因此原封不動地回來。
- **配合失效看得見**（`packages/assembly/src/solver.ts` 的 `brokenMates`、`apps/web/src/state/assembly.ts`）：讀入零件前先記下當時「沒有成立」的配合，讀入後比較，新的失效配合以通知列出（`assembly.partEditBrokeMates`）。這是**報告**，不阻擋組合件建構。這條規則放在 `@3db/assembly`（`MateResult` 的所在地、純 TypeScript）而不是 `@3db/regen`：主執行緒不得在執行期匯入 regen（`scripts/check-deps.mjs` 的分層規則），而 Worker 與主執行緒要用的是同一條規則。
- **提示文字跟著改**（`packages/i18n`）：組合件未儲存變更不再會被丟掉，所以「要儲存變更嗎？」的說明改成 `unsaved.openComponentPartHint`；工程圖側的舊說明不變。
- **修掉一個既有的快取缺陷**（`apps/web/src/state/assembly.ts` 的 `settled()`）：Worker 的 `retainParts` 會釋放不再用到的零件，但 app 端的 `inWorker` 從不清理，於是「檔案被改回先前的內容」時，app 以為 Worker 還留著那份建構而跳過重建，實際上 Worker 已經把它釋放——組合件裡的那個零件會沒有形體。現在 `settled()` 只修剪 **`inWorker`**（Worker 手上真正還有的是哪些 key），**不修剪 `builds`**：`builds` 放的是畫面上的形體，Worker 被換掉時零件必須還留在畫面上（ADR 0242；`tests/e2e/phase3-worker-crash.js` 的「the part is still shown after it stopped」正是這件事）。第一版把兩者一起修剪，那支測試隨即失敗（已在本次改正）。這個缺陷在本次改動前就存在（同一工作階段內把零件檔改回先前的內容即可重現），本次一併修掉。

### 10.2 驗收（對照第 7 節）

| 條件 | 出處 |
| --- | --- |
| 組合件的未儲存變更在來回後仍在 | `tests/e2e/phase2-assembly.js` 的 `asm.editPart()`：把定位板設為浮動（未儲存）→ 開零件 → 編輯儲存 → 返回，斷言零組件仍是浮動且組合件仍為未儲存 |
| 只有改動的零件被重建 | 同一支：以「建構物件是不是同一個」斷言另一個零件**沒有被重建**（`builds.get(key) === 原來那個`），改動的零件則換了 key |
| 零件改動使配合失效時，介面列出失效配合，且組合件仍建構得出來 | 同一支：抑制定位板的孔（配合綁的正是那個孔面）→ 返回 → 通知列出失效的配合，且兩個零組件仍有位姿 |
| 45°／花紋數／V 形夾角等核心會拒絕的組合不影響本功能 | `packages/assembly/src/solver.ts` 的 `brokenMates` 規則（`tests/phase4/assembly-part-edit.test.ts`，4 項） |

### 10.3 同時修掉的兩個既有測試缺陷

1. `tests/e2e/phase2-assembly.js` 的 `asm.files()` 一直在失敗，但**它不在腳本的標頭裡，所以從來沒有在 CI 跑過**：它用 `.modal[aria-label="要儲存變更嗎"]` 找對話框，而對話框的 `aria-label` 是 `要儲存變更嗎？`（含全形問號），選擇器永遠找不到，於是斷言拿到空字串。本次把選擇器改正（同一支腳本的 `asm.extras()` 也有同樣的選擇器，一併改正），並把 `asm.files()` 加進標頭，讓它從此在 CI 跑。
2. `tests/e2e/manual-design-mating.js` 的 AC2 步驟（設計配合件：一個未儲存的零件先存檔，存檔被取消時文件不動）**在機器忙碌時會失敗**：它在點下選單後 150 ms 就讀「重建後的模型」，但鎖定本體是文件變更，模型要在 Worker 裡重建完才會顯示。失敗時量到的是：`rebuilding: true`（重建還在飛）、文件已鎖定（`docLocked: true`）、模型仍是舊的（`resultBodies: ["ex1:--"]`）——也就是**斷言跑在事實前面**，不是產品行為錯了。**這是既有的時序脆弱點，不是本次改動造成的**：以乾淨 HEAD（`cf34a11b`）在同樣條件下重跑 4 次即失敗 1 次（AGENTS.md §3.6 的舉證要求）。本次改成用既有的 `H.settle()`（等到重建完成再讀）後斷言，斷言本身沒有放寬；修正後連跑 4 次、8 支（此支與 `phase3-worker-crash`）全過。

### 10.4 當時尚未做（後續章節已完成）

- 階段二（真正就地編輯、第二個文件槽、跨邊界 undo 的取捨）與第 5 節的外部參考（`ASSEMBLY_SCHEMA_VERSION` 7 → 8）：已分別實作於第 11 節與第 12 節。
- 第 6 節的共用零件引用數提示：已實作於第 13 節。

## 11. 階段二的實作紀錄（2026-12-05）

使用者 2026-12-05 的三項裁決：**①三個入口全改為就地編輯**（不再有「把零件另開為文件」的路）、**②編輯中全鎖**（只能編輯零件，組合件的選取／放置／配合都停用）、**③只在「完成編輯零件」時重建一次**，編輯中畫面維持原形。

### 11.1 資料結構：組合件活著，零件並行

- `UiState.editingPart`（`{ componentId, path, featureId } | null`）記住「正在就地編輯哪一個零件」。零件自己的文件、歷史、結果、選取、未儲存旗標都在 store 原本的零件槽（`doc`／`history`／`result`／`editing`／`dirty`／`fileName`），**沒有第二個文件槽**：一個零件只有一份文件（ADR 0011 的「一次開一份文件」在零件這一層仍然成立），組合件則是另一個文件（`AssemblyStore` 自己帶歷史）。
- `load()` 多了一個 `inPlace` 參數：就地編輯時**不關閉組合件**、文件的種類仍是「組合件」（`active: 'assembly'`），零件的內容進零件槽。階段一的 `keptAssembly`／`putAwayAssembly`／`showKeptAssembly`／`editedPartPath` 隨之**刪除**：裁決 ①說明了不再有「把零件另開為文件」的路，那套「收起來但保留」的機制就沒有用了，留著只會是死碼。
- 階段一的兩個成果**沿用**：`AssemblyStore.reread(path)`（只讀回剛被編輯的那一個零件，其餘零件不重建）與 `brokenMates()`（改動而失效的配合被指出來，組合件仍建構得出來）。

### 11.2 與第 4 節設計稿的差異（三處，都寫在這裡）

1. **畫面**：第 4.1 節說「畫面仍是組合件，被編輯的零件以著色標示」。實作是**混合**：沒有開著零件的特徵編輯時，畫面是組合件（被編輯的零組件以選取高亮標出）；**開著零件的特徵或草圖編輯時，畫面是零件自己的**（草圖與面／邊拾取需要零件自己的幾何，組合件的畫面給不了）。使用者裁決 ③的「編輯中畫面維持原形」因此落實為：**組合件在編輯期間不被重建，畫面維持原樣**；需要零件幾何時才短暫換成零件的畫面，關掉編輯即回到組合件，**視角會保留**（`Viewer.saveView()`／`applyView()`，`packages/render/src/viewer.ts` 新增這兩個方法，組合件的視角在零件編輯期間存著，回來時放回去，不重新 fit）。
2. **undo 分層**：第 4.2 節的原則照做（零件的 undo 只撤銷零件的變更，組合件的 undo 只撤銷組合件的），但**實作在 store 裡**：`undo()`／`redo()` 在 `editingPart` 存在時走零件的歷史，否則走組合件的。`canUndo`／`canRedo` 在 `UiState` 裡本來就是零件的，所以「零件能不能復原」不用另做一個欄位。
3. **離開編輯的按鈕**：第 4.3 節說「面板上的『完成編輯零件』」。實作放在**零件自己的 FeatureManager 最上方**（`data-action="finishPartEdit"`，沿用「返回組合件」那條列的形式），同時也是一個命令（`finish-part-edit`，在 檔案 → 前往 群組裡），可從命令搜尋找到。

### 11.3 「編輯中全鎖」是兩層的

- **介面層**（`apps/web/src/actions.ts`）：`assemblyFree` 多了一個 `!s.editingPart` → 組合件的全部命令（插入、結合、移動、旋轉、爆炸、形成次組合件、量測、干涉…）與**會替換文件的命令**（開檔、新零件、新組合件、另存新檔、打包、衍生組合件、匯出 IGES）都停用；零件自己的建模命令照常可用；`save` 存的是**零件**（零件檔是獨立檔案）。
- **資料層**（`apps/web/src/state/assembly.ts`）：`AssemblyHost.locked()` 由 store 提供（`editingPart !== null`），`AssemblyStore` 自己在 `execute()`（文件變更）、`startMate`／`startInsert`／`startMove`／`startPattern`／`startExplode`／`startFormSub`（工作階段）、`editMate`／`editPattern`／`editExplodeStep`、`requestDelete`、`place`、`startDrag`／`startTriadDrag`（位姿）都拒絕並說明原因。**即使介面漏了，組合件自己也擋得住**。
- 鍵盤同理：`installShortcuts` 裡「組合件擁有鍵盤」那一段在 `editingPart` 存在時不成立，否則草圖的鍵盤（Tab／數字輸入／Esc）會被組合件吃掉。

### 11.4 驗收（對照第 7 節）

| 條件 | 出處 |
| --- | --- |
| 就地編輯時畫面仍是組合件；零件的樹與屬性面板可用 | `tests/e2e/phase2-assembly.js` 的 `asm.files()`：開零件後斷言 `active === 'assembly'`、`asm !== null`、樹上出現零件的「草圖1」、面板有「完成編輯零件」 |
| 零件的 undo 只撤銷零件變更，組合件的 undo 只撤銷組合件變更 | 同一支的 `asm.editPart()`：把零件的桿長改短後 Ctrl+Z，**零件的形狀回到原樣而組合件的浮動變更仍在**（斷言組合件零組件的 `fixed` 仍是 false），Ctrl+Y 又回來 |
| 離開就地編輯時零件有未儲存變更 → 出現「要儲存變更嗎？」，取消則變更不丟失 | 同一支：改完零件不儲存就按「完成編輯零件」→ 對話框出現（文案是「完成零件編輯之前要先儲存嗎？」）→ 按「取消」→ **編輯仍在、零件仍是未儲存、形狀沒變** |
| 組合件在編輯期間是鎖定的 | 同一支：以 `action('insert-component').enabled(...)` 等斷言組合件的命令全關、零件的命令開著；`tests/phase4/assembly-in-place-edit.test.ts` 另外直接對真的 `AssemblyStore` 斷言鎖住時 `execute()` 與各個工作階段都被拒絕 |
| 只在完成時重建一次，只有改動的零件被讀回 | 同一支：完成後斷言定位板的建構物件**還是同一個**（沒有被重建），而銷的 key 換了（被讀回），配合仍全部成立 |
| 零件改動使配合失效時，介面列出失效配合，且組合件仍建構得出來 | 同一支：就地編輯定位板、抑制它的孔 → 完成 → 通知列出失效的配合，兩個零組件仍有位姿 |

### 11.5 這一輪沒有做的事

- 第 5 節的外部參考（鎖住／斷開，`ASSEMBLY_SCHEMA_VERSION` 7 → 8）已實作於第 12 節、第 6 節的共用零件引用數提示已實作於第 13 節，兩者都不在第 11 節這一輪的範圍內。
- 組合件在**零件編輯期間**的匯出（STEP／STL）寫出的是**組合件現有的形狀**（零件的未儲存變更還沒進組合件）；零件檔本身另存另檔。這是「文件是組合件、零件在其中就地編輯」的自然結果，寫在這裡以免誤以為匯出會帶上零件的變更。
- 零件在**子組合件**裡的情形沒有做：就地編輯只針對組合件直接持有的零件（`componentPath` 找到的路徑），子組合件本身仍是「開啟為另一份文件」。

## 12. 第 5 節的實作紀錄（2026-12-06）

### 12.1 資料結構與命令

- `ASSEMBLY_SCHEMA_VERSION` 7 → 8（`packages/model/src/schema.ts`）；`FileLink` 與 `FileRef.link` 依 §5.1。序列化遷移表新增 `7: identity`（`packages/model/src/serialize.ts`）：舊檔沒有 `link`，讀入後每個檔案都是 `linked`，**不補寫欄位**，所以 v7 檔讀回的物件與寫出前逐字相同。
- 新命令 `setFileLink`（`packages/model/src/assembly.ts`）：只接受 `linked`／`locked`／`detached`；`lastKnownHash` 必須是 64 位小寫十六進位（與 Worker 的內容雜湊同一形式），否則 `CommandError`。`at` 是時間戳（測試與 undo 用），省略時取當下。
  - `linked` 且**沒有**雜湊：把 `link` 整個拿掉——「沒有 `link` 就是 `linked`」，檔案才不會多一個空殼。
  - `linked` 且**有**雜湊（「更新連結」剛讀到的內容）：保留 `lastKnownHash`，讓之後的鎖住能判斷期間檔案是否被改過。
  - `locked`／`detached` 沒給雜湊時，沿用檔案已知的 `lastKnownHash`（若有）。
- `relinkFile` 會清掉 `file.link`：連結狀態屬於舊檔案，換了檔案就重新跟隨；指向已在清單中的檔案時，整筆合併且不留 `link`。
- 拒絕訊息進 i18n（`asm.fileNotFound`／`asm.linkStateInvalid`／`asm.contentHashInvalid`，中英）。

### 12.2 讀檔與跟隨（`apps/web/src/state/assembly.ts`）

- `loadFilesOf(doc, folder)` 讀一份組合件（開著的那份，或剛讀到的子組合件）的檔案：`detached` 不讀；`locked` 若這次開啟已經有建構就留著，從未讀過才讀一次（鎖住是「不跟隨改動」，不是「永遠不讀」）。子組合件的檔案也走這裡，所以子組合件裡的斷開同樣不讀。
- `refresh()`（切回視窗、聚焦時）只看 `linked`；`fileLinks()` 把主組合件與子組合件的狀態以專案路徑整理成一張表（子組合件的檔案相對它自己的資料夾）。
- `followFileLink(fileId)`（「更新連結」）：先設回 `linked`（無雜湊 → 拿掉 `link`），刪掉該檔的時間戳，**無條件重讀**，讀到 `ok` 後把**讀到的**雜湊寫回 `linked.lastKnownHash`。`followFileLinks()` 對所有被鎖住／斷開的檔案各做一次（樹上方那行提示按下去就是它）。
- `lockFileLink`／`requestDetachFileLink`／`closeDetachFileLink`／`detachFileLink` 只改文件；`confirmDetach` 是對話框狀態，開啟期間一併算「忙碌」（不可同時插入、配合等）。
- `reload()`（「重新計算」、Worker 崩潰後）只重讀 `linked` 與 `locked`；`detached` 的既有狀態與建構**原封不動留著**，所以「重新計算」不會讓斷開的零件從畫面上消失。
- `readInto()` 改為 async 並回傳 `FileStatus | null`（測試能等到結果；`load()` 仍是 fire-and-forget）。

### 12.3 介面

- 三條命令（都在右鍵選單，不佔 CommandManager）：`lock-component-link`（選到的零組件是 `linked` 才可按）、`unlock-component-link`（`locked` 或 `detached`）、`detach-component-link`（`linked` 或 `locked`）。與既有的 `relink-component` 一樣作用在選取的零組件上。
- 設計樹：連結不是 `linked` 的那一列，名稱後面加「（已鎖住連結）」（警示色）或「（已斷開連結）」與對應圖示（文字一定在，不是只有圖示）。樹的上方多一行提示「已鎖住 N 個零件的連結…」「已斷開 N 個…」「已鎖住 N 個、已斷開 M 個…」，按一下等於對它們全部做「更新連結」。
- 「斷開連結…」先開對話框（`DetachFileDialog`）：列出用到該檔案的零組件，寫明「不再被讀取」「保留目前建構的結果」，以及 §5.4 的代價（下次開啟仍需零件檔；交付時一併附上）。
- 圖示 `link`／`linkLocked`／`linkDetached`（`Icon.tsx`、`manifest.json`）；說明字典 `help.lockComponentLink` 等（中英）、`docs/help-links.json` 的 D13 與手冊 D13 同步；行動視口（≤768 px）把提示列與連結標示的字級與觸控高度調到 14 px／44 px，連結字樣可換行而不撐寬面板。e2e `__asm.links()` 另外在同一個儲存格以 iframe 實際開同一份組合件，於 375／390／768 px 量測：文件無水平溢出、面板無橫向捲動、連結字級 ≥14 px 且可換行、提示列高度 ≥44 px。

### 12.4 驗收（對照第 7 節）

| 條件 | 出處 |
| --- | --- |
| `locked` 的零件在外部被改動後不跟進；「更新連結」才跟進，且 `lastKnownHash` 更新 | `tests/phase4/assembly-file-links.test.ts`：真的 `AssemblyStore` 與記憶體專案資料夾，改檔案 → `refresh()` 後狀態與建構**都是原本那個**、`buildPart` 沒有再被呼叫 → `followFileLink()` 讀到新 key，記錄的是**讀到**的雜湊（不是鎖住當下的）。命令層在 `packages/model/test/assembly.test.ts` |
| `detached` 的元件不再讀檔；`relinkFile` 可重新指定 | 同上：斷開的組合件開檔即 `status: 'detached'`、`refresh()` 也不讀、`buildPart` 一次都沒呼叫；`relinkFile` 後讀新檔。模型層測「重新指定會清掉 `link`」 |
| 遷移 v7 → v8 無損 | `packages/model/test/assembly.test.ts`：v7 檔讀回等於原文件、`ASSEMBLY_SCHEMA_VERSION ≥ 8`、帶 `link` 的文件序列化再讀回相等 |
| v8 檔在舊程式上以 `format.newer` 被拒絕 | 同一檔既有的邊界斷言：`schemaVersion: 當前 + 1` 必須以「比本程式支援的 8 新」拒絕。舊程式的上限是 7，8 > 7 走同一條路；**沒有保留一份 v7 程式可實際跑**，這一點照實記在這裡 |
| 斷開的元件仍在這次開啟的畫面上，「重新計算」也不讀它 | `tests/phase4/assembly-file-links.test.ts`（`reload()` 後狀態與建構不變、`buildPart` 次數不變）與 e2e `__asm.links()`（`viewer.instances` 仍有它） |
| 右鍵三條命令、列上的標示、提示與對話框 | `tests/phase8/context-menus.test.ts`（選單順序、何時可按）與 e2e `tests/e2e/phase2-assembly.js` 的 `__asm.links()`（真的右鍵、真的對話框、存檔重開後缺料與復原） |

### 12.5 誠實的限制（§5.4 之外）

- **「重新計算」與 Worker 被替換時，`locked` 仍會被讀一次**：`reload()` 要讓 Worker 有幾何可算，而本設計不保留位元組（§5.3），所以鎖住期間若檔案被外部改過，那一刻會讀到新內容。鎖住保證的是「切回視窗、聚焦時不自動跟進」，不是「永遠不讀」。
- **Worker 被換掉之後的斷開零件**：新 Worker 沒有它的幾何，也不能讀檔重建；主執行緒留著的網格仍畫在畫面上，但它的配合可能顯示「沒有載入」，直到「更新連結」。
- 斷開的檔案在**插入零組件**面板仍可被選來預覽與插入（面板自己會讀檔），面板不改變連結狀態。
- **同一個零件檔被主組合件與子組合件以不同狀態引用時，以先讀到的那份文件為準**：`files` 以專案路徑為鍵，內容只有一份；開檔時主組合件先讀，`refresh()` 的判斷也取 `fileLinks()` 的第一筆。要讓兩份文件各自遵守自己的連結狀態，得把「檔案內容」與「連結狀態」拆成兩層快取，本節不做。

## 13. 第 6 節的實作紀錄（2026-12-06）

### 13.1 計數的核心與快取（`apps/web/src/state/sharedPartUsage.ts`）

- `countSharedPartReferences(entries, partRelPath, assemblyRelPath)` 是純函式核心（§6）：逐份讀 `.3dba` 的位元組，以**該組合件自己的資料夾**（`dirName(relPath)`）先接上每個 `files[].path` 再 `normalizePath`，所以 `子資料夾/../零件Y.3dbx` 與直接寫法落在同一個字串；**排除正在編輯的那份組合件**（`assemblyRelPath`），且**每份組合件最多算一次**（同一零件在同檔出現兩次只算一）。讀不開或不是組合件的位元組回 `null` 略過——一個讀不開的檔不該讓提示算錯，更不該讓零件開不起來。
- `sharedPartUsageInProject(project, partRelPath, assemblyRelPath)` 是瀏覽器入口：`listFiles(project, ['.3dba'])` 列出專案內所有組合件，逐檔比對。沒有專案資料夾時回 0。
- **計數快取**（§6 要求「計數結果快取，專案內檔案異動時失效」）：以 `WeakMap<專案資料夾, Map<相對路徑, { modified, size, refs }>>` 保存每份 `.3dba` 解析後的引用集合，只有該檔的 `lastModified`／`size` 變了才重讀；**已從專案刪除的檔案自動丟棄**（不會殘留舊計數）。`WeakMap` 以專案資料夾為鍵，換了專案即整張失效，不會跨專案誤用。

### 13.2 提示的顯示（`apps/web/src/state/store.ts`）

- `openComponentPart` 改為 `async`：於就地編輯前算出 N，`N > 0` 才 `notify(t('assembly.sharedPartUsage', { n }), 'info')`。整段計數包在 `try/catch`——**提示是資訊，不阻擋編輯**（§6）：計數失敗（沒有專案資料夾、檔案讀不開…）只是沒有提示，零件照樣開得起來。
- 因為 `openComponentPart` 變成 async，三個呼叫端依 repo 慣例補 `void`（`actions.ts` 的「重新計算」、`contextMenus.ts` 的特徵選單、`AssemblyTree.tsx` 兩處雙擊）。
- 提示文字進 i18n：`assembly.sharedPartUsage`（zh-TW／en，含 `{n}` 代位符），`lint:i18n` 通過。

### 13.3 驗收（對照第 7 節）

| 條件 | 出處 |
| --- | --- |
| 同一零件被兩個組合件引用時，編輯前出現「也被 N 處引用」的提示，N 正確（以兩個真的 `.3dba` 檔做探針，不用 mock） | `tests/phase4/assembly-shared-part-usage.test.ts`（8/8）：①純函式 4 項（排除自身、每檔最多一、`../` 正規化、非組合件／不可讀略過）；②真記憶體專案夾 3 項（讀兩個真 `.3dba` 算不是自身者、變動重讀與刪除丟棄、無專案夾回 0）；③**整合 1 項**：真的 `AppStore` 與真的 `AssemblyStore`，`零件.3dbx` 被 `夾具.3dba` 與 `夾具2.3dba` 引用，斷言 `notify` 收到含「也被本專案的 1 個組合件引用」的提示 |
| 計數結果快取，專案內檔案異動時失效（§6 要求） | 同上第②項：檔案 `lastModified` 改變後重讀新內容、檔案刪除後丟棄舊計數；`WeakMap` 以專案資料夾為鍵 |

### 13.4 這一輪的限制

- 計數以**專案資料夾**為範圍（`listFiles` 的結果）。**不在同一專案資料夾**、而以專案外路徑引用同一零件的組合件不會被算到——這與 §6「數目前的專案資料夾」一致，不是缺陷。
- 提示只是一則 `notify` 的 `info` 通知：**不進 undo、不阻擋、不留痕**；每次開啟共用零件都會重新提示一次。
- 本輪沒有新增面板或觸控目標，提示走既有的 `notify` 機制，行動視口（375／390／768 px）的版面不因本輪變動而改變（**未另做行動視口實測**，如實記在這裡）。


