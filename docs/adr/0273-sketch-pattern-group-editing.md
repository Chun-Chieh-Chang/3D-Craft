# ADR 0273：草圖連動陣列事後群組編輯

日期：2026-12-05。狀態：**已採用**。零件格式 v96 → v97（無損升級）。

## 1. 問題

- [ADR 0191](0191-stretch-linked-sketch-patterns.md) 建立了「副本與種子連動」的草圖線性／環狀陣列（每個副本點透過 `patternPoint` 追蹤種子與剛體變換），但建立後沒有群組紀錄。
- 使用者事後無法雙擊／在面板中修改數量、間距、總角度、中心點或開關第二方向，也無法只把其中一個副本移出陣列成為自由幾何、一次解除整組連動或一鍵清除副本，只能逐一手動刪除重建。

## 2. 設計與模型決策（Part Schema v97）

### 2.1 `SketchPatternGroup` 結構（`packages/model/src/schema.ts`）

- `SketchFeature` 新增選用陣列 `patterns?: SketchPatternGroup[]`，每組記錄：
  - `id: Id`（全域唯一 ID，納入 `idsInUse`、`rawIds` 與 `idCounters`）
  - `seeds: Id[]`（原始種子圖元清單）
  - `spec: SketchPatternSpec`（`linear`: `step`, `count`, 可選 `second: { step, count }`；`circular`: `center`, `angle`, `count`）
  - `instances: SketchPatternInstance[]`（每個活躍位置 `slot` 所擁有的實體 ID 與約束 ID；線性固定為 0-based 二維格點 `[i, j]`，1D 使用 `[i, 0]` 以利事後開啟第二方向時保留既有副本 ID；環狀為 `[i]`）
  - `skipped?: SketchPatternSlot[]`（已被使用者移出或手動刪除的槽位，下次編輯群組時不自動復活，除非明確指定 `restoreSkipped: true`）
- 格式升級：`SCHEMA_VERSION` 升至 `97`，`migrations[96]` 無損回傳原文件；未含 `patterns` 的舊檔無須轉換。

### 2.2 結構規則與自動修剪（`packages/model/src/sketch-rules.ts`、`commands.ts`）

- `sketchError` 嚴格檢查群組 ID 唯一性、種子存在且非橢圓／文字、`spec` 規格合法（整數副本數、有限非零間距／角度、非平行第二方向、上限 200）、槽位不越界不重複、副本實體／約束不可跨組重疊、且每個活躍副本至少包含一筆 `patternPoint` 約束。
- `pruneSketchPatterns` 在使用者經由 `removeSketchItems` 或 `editSketch.remove` 手動刪除種子、副本圖元或 `patternPoint` 約束時同步修剪群組：被解除或刪空的槽位自動轉入 `skipped`，種子全滅或無活躍副本時移除群組，確保不違反不變條件。

### 2.3 就地更新保留既有副本 ID 與求解規模預算（`packages/sketch/src/ops.ts`）

- `editSketchPatternGroup`：
  - 前置檢查群組存在、不得將線性／環狀互換、`patternProblem` 通過、活躍副本求解參數預算 `<= 360`（平移點 +2／旋轉點 +6／弧 +3／圓 +1）。
  - **存活槽位（slot）保留既有圖元與約束 ID**：僅透過 `SketchEdit.constraints` 就地更新 `patternPoint` 的 `{ dx, dy, angle, center }`，並計算對應 `place` 與 `targets` 座標；因此依附在既定副本上的尺寸與後續特徵引用不會因編輯間距或增加副本數而斷裂。
  - 新增槽位（或指定 `restoreSkipped: true` 恢復的槽位）沿用既有 `emitCopyInstance` 建立副本；超出新數量範圍的槽位放入 `edit.remove`。
- 另提供 `unlinkSketchPatternInstance`（僅刪該副本約束、標記 `skipped`）、`dissolveSketchPatternGroup`（刪全組約束保留全部自由副本）與 `deleteSketchPatternCopies`（清除所有副本保留種子）。

## 3. 控制器與介面（`SketchController`、`PropertyManager.tsx`）

- `SketchController` 提供 `editPatternGroup`、`unlinkPatternInstance`、`dissolvePatternGroup`、`deletePatternCopies`；`runTransform` 建立 `initial` 初始點時過濾掉已被移除的實體 ID。
- 草圖編輯面板於存在 `f.patterns` 時顯示 `PatternGroupsBox`，可點選整組圖元、依目前選取高亮對應群組並顯示「移出此副本」、展開行內編輯表單（「編輯陣列」），或執行「解除連動」、「刪除副本」；所有按鈕均具圖示＋可見文字，行動端（`<= 768px`）滿足 44 px 觸控高度與 14 px 字體且不水平溢出。

## 4. 驗證

- `tests/phase3/sketch-pattern-edit.test.ts`：涵蓋線性 1D↔2D 增減與保留 ID、環狀複合圓弧種子修改中心與角度、單一副本移出不復活與 `restoreSkipped` 恢復、整組解除與刪除、`removeSketchItems` 手動刪除修剪、`DocHistory` 原子復原、v96→v97 升級與往返序列化、紅隊非法輸入拒絕及 100 組隨機 Fuzz。
- `apps/web/test/sketch-transform.test.ts`：新增 `SketchController` 完整編輯／移出／解除／復原／刪除實測。
- `tests/e2e/manual-linked-sketch-pattern.js`：`__linkedSketchPattern.editGroup` 在真實頁面完成編輯、單筆移出、種子追蹤驗證與整組解除（3/3 全過，0 Console 錯誤）；Chrome Headless CDP `375×812`、`390×844`、`768×1024` 行動視口實測全過。
