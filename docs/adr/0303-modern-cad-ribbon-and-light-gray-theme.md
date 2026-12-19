# ADR 0303：現代淺灰 CAD 視覺語言、常駐可收合 SolidCraft Ribbon 與面板層次改造

日期：2026-12-19。狀態：**已實作並完成驗收（2026-12-19）**。不變更模型／組合件／工程圖 Schema，不新增或移除任何 CAD 指令（222 個指令不變條件維持不變）。

## 1. 背景與使用者決策

完成 [ADR 0302](0302-viewport-look-and-visual-tokens.md) 後，使用者檢視實際畫面指出：單靠 3D 視窗微調、CSS token 收斂與特徵樹 16 px 圖示，整體第一眼觀感仍與舊版接近。根因在於三個高能見度瓶頸：

1. 頂部選單仍採 [ADR 0270](0270-menu-layout-and-command-search.md) 時期的「點頁籤展開超大白底下拉板」，遮蔽 3D 畫布；
2. 整體配色以 `--hue: 172` 高彩度薄荷綠側欄為主，視覺對比偏平、干擾 3D 幾何與多色圖示；
3. 檔案選單在空零件狀態下呈現十餘個灰色停用項目，且左側面板／狀態列層次不夠俐落。

經與使用者確認四項設計決策：
- **工具列形式**：改採 SolidCraft 風格之**常駐緊湊可收合 Ribbon**（`apps/web/src/menu/layout.ts` 資料層直接沿用），檔案保留精簡下拉；
- **配色風格**：**現代淺灰 CAD 風**（Onshape / Fusion 淺色階層，無深色頂欄，中性冷灰階＋鋼藍強調色）；
- **資訊密度**：摺疊檔案選單與分組彈窗之不可用指令，並重整左側 FeatureManager／PropertyManager 與底部狀態列視覺；
- **推進節奏**：一次到位整合交付。

## 2. 實作內容

### 2.1 現代淺灰 CAD 視覺階層（`apps/web/src/app.css`）
- 將 `:root` 之 `--hue` 由 `172`（薄荷綠）改為 `248`（工程鋼藍），並將所有背景、側欄（`--chrome`）、卡片（`--card`）、格線（`--view-grid`）與 3D 工作室漸層背景之彩度收斂至極低中性冷灰（`chroma 0.003–0.008`），建立清晰表面階層：
  - 頂列應用列：`--card`（純白）＋ 底線 `--line`；
  - 常駐 Ribbon：`--bg`（極淺冷灰）＋ 底線 `--chrome-line`；
  - 左側 FeatureManager／PropertyManager：`--chrome`（中性冷灰）＋ 內嵌純白卡片；
  - 底部狀態列：`--surface` ＋ 頂線 `--chrome-line` ＋ `tabular-nums`。
- 重整 `.sw-tabs`、`.feature-tree`、`.tree-row`（左側強調指示條與圓角 hover）與 `.status-bar`。全數非 `:root` 規則維持通過 `checkCssTokens()` 靜態守門。

### 2.2 常駐緊湊可收合 Ribbon（`apps/web/src/components/CommandBar.tsx`）
- 頂部 `<header className="command-bar">` 拆為兩列：
  - **第一列（`.command-bar-top`）**：品牌、精簡 `檔案` 下拉選單、文件頁籤（窄視窗自動收合至 `更多 ▾`）、搜尋指令（`Ctrl+K`）、快速按鈕與釘選項目、說明、檔名、以及右側 Ribbon 收合／展開切換鈕（`[data-ribbon-toggle]`，記憶於 `localStorage['3db.ribbonCollapsed']`）。
  - **第二列（`.ribbon-bar`，展開態）**：固定高度 `66px`（各頁籤高度一致，避免切換頁籤時造成 3D 畫布垂直跳動），依 `RIBBON_PRIMARY` 顯示各分組常用指令（圖示＋單行標籤），其餘指令透過組名按鈕（`[data-group-trigger]`）開啟 `position: fixed` 錨定彈窗（不因 Ribbon 水平捲動遭裁切，亦不遮蔽全畫布）。
- 補齊 `aria-expanded`（展開態啟用頁籤為 `true`）與 `Esc` 分層（依序收合分割選單 → 分組彈窗 → 下拉選單 → 退出工具列焦點，不誤關進行中的量測或 CAD 操作；搜尋與自訂對話框開啟時不攔截其 `Esc`）。

### 2.3 不可用指令摺疊與多語系（`packages/i18n/src/{zh-TW,en}/app.ts`）
- 檔案下拉選單僅於上方單排呈現目前可用的分組與指令，將不可用指令統一摺疊至底部 `目前無法使用（N）▾`（`[data-disabled-toggle]`）；Ribbon 分組彈窗於同時含可用與 ≥ 2 項不可用指令時亦套用相同摺疊規則。所有停用按鈕仍保留於 DOM 與完整提示文字。
- 新增 4 組繁中／英文 i18n 鍵：`menu.ribbonCollapse`、`menu.ribbonExpand`、`menu.disabledGroup`、`menu.moreInGroup`。

## 3. 驗證紀錄

- **單元與靜態守門**：`tests/phase8/menu-layout.test.ts`（12/12）、`menu-custom.test.ts`（6/6）、`action-icons.test.ts`（5/5）全綠；`npm run prepush`（`typecheck`、`lint:rules`、`lint:deps`、`lint:i18n`、`lint:repo`）全數通過。
- **E2E 與視覺驗收**：
  - `tests/e2e/manual-menu-layout.js` 更新並擴充驗證 Ribbon 分組彈窗、檔案選單停用項摺疊與收合／展開狀態記憶；`manual-menu-layout`＋`manual-action-icons` 8/8 通過並完成實圖視覺檢查（`out/ui-polish/adr0303`、`out/ui-polish/adr0303-check`）。
  - 全量 `npm run verify:ui` 歷經兩輪收斂：首輪 298/305 發現並根治「切換頁籤 Ribbon 高度跳動」「展開態 ARIA」「CommandBar 焦點 Esc 分層」三項實質缺陷；次輪 304/305 發現並修正 60 px 高度裁切底部組名與畫布高度微差；調整為固定 `66px` 後，`manual-move-face-target`、`manual-dof-canvas`、`manual-sketch-entry`、`manual-grid-visibility`（6/6）全數通過。
