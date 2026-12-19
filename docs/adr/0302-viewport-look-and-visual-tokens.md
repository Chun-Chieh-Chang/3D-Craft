# ADR 0302：3D 視窗質感、設計 Token 刻度與圖示層次

日期：2026-12-18。狀態：**Phase 1–3 已全數實作並完成全量驗收（2026-12-19）**。

## 1. 背景與動機

對比同類型工程 CAD 軟體，本專案以單色相 OKLCH（`--hue: 172`）建立的調色盤與元件結構已經一致，但整體視覺高級感不足主要來自三處：

1. **3D 視窗缺乏層次**：背景與側欄同為均勻單色（`0xf3f5f8`）、光照僅依賴高環境光（`AmbientLight(1.1)`）加單一頭燈（`1.8`）且無環境貼圖使 PBR 曲面缺乏立體對比、幾何邊線受 WebGL 原生限制固定為 1 px。
2. **樣式表僅約束色彩**：`apps/web/src/app.css` 散落十餘種未收斂的字級、圓角、陰影與局部 `rgba()`/`#hex` 字面量，且缺少靜態守門檢查。
3. **圖示與分類識別偏弱**：工具列已具備 SolidCraft 多色圖示，但特徵樹仍全部繪製單色 16 px 線框，且鈑金與參考幾何尚未套用對應語意副色。

## 2. 決策（三階段實施）

### Phase 1 — 3D 視窗質感

1. **頂／底漸層背景**：
   - 於 `packages/render/src/viewer.ts` 新增獨立 `backgroundScene`＋`backgroundCamera`（`OrthographicCamera(-1, 1, 1, -1, 0, 1)`、`position.z = 0.5`）繪製帶頂點色（`dithering: true`、`depthTest: false`、`depthWrite: false`）的全屏四邊形，於 `render()` 清屏後立即繪製並 `clearDepth()`。
   - 不採用 CSS 背景搭配透明 WebGL 畫布，以確保 `snapshot()`（`toBlob`）與像素對照測試包含完整漸層。
   - CSS token：`--view-bg-top: oklch(98.8% 0.004 var(--hue))`、`--view-bg-bottom: oklch(89.5% 0.018 var(--hue))`；`--view-bg` 調至中點 `oklch(94% 0.011 var(--hue))` 供不可選邊線淡化混合；`--view-grid: oklch(70% 0.02 var(--hue))` 確保工作平面格線在全螢幕各象限相對於漸層及 `RoomEnvironment` 照明模型表面皆具足夠對比度（滿足 `manual-grid-depth` 與 `manual-grid-zoom` `GRID_MID_OPACITY` 覆蓋率要求）。
2. **輕量工作室多光源與材質調整**：
   - 原本評估 `RoomEnvironment`＋`PMREMGenerator`，但實測在無頭 Chrome SwiftShader 下會讓 `Viewer` 建構與 IBL 取樣使 `verify:ui` 耗時暴增 2.5 倍（35 分鐘 → 92 分鐘），並導致 `phase2-assembly` `__asm.links` 375 px 響應式時序失敗，且水平頂面易過曝。
   - 改採零 PMREM 開銷的工作室多光源組：`AmbientLight(0xffffff, 0.3)`＋`HemisphereLight(0xf6f9fc, 0x9aa8b4, 0.65)`（天地反射），加上掛於相機的三點方向光：主頭燈 `(0.35, 0.5, 1)` 強度 `1.35`、冷色側補光 `(-0.8, -0.3, 0.5)` `0xdce8f5` 強度 `0.5`、輪廓背光 `(0.6, 0.75, -0.6)` `0xfff6eb` 強度 `0.35`；`bodyMaterial`：`metalness 0.15 → 0.1`、`roughness 0.55 → 0.45`。
   - **顯式固定 `renderer.toneMapping = THREE.NoToneMapping`**：避免 tone mapping 波及 `MeshBasicMaterial`、邊線、草圖圖元與工程圖標註而偏離 CSS token 色彩。
3. **「畫粗撿細（Draw Fat, Pick Thin）」寬邊線（`EDGE_WIDTH_PX = 1.5`）**：
   - 零件邊線（`this.edgeLines`）、剖面線（`this.sectionEdges`）、動態輪廓線（`this.silhouetteEdges`）與組合件實例邊線（`inst.edges`）改採 `LineSegments2`／`LineSegmentsGeometry`／`LineMaterial`（`worldUnits: false`、`linewidth: 1.5`），並由 `edgeMaterials` 集合集中管理，於建立與 `resize()` 時同步更新 `resolution`。
   - 零件 `this.edges` 與組合件 `inst.edgePick` 保留為 `visible = false` 的 `THREE.LineSegments` 隱藏拾取代理（Raycaster 忽略 `visible` 旗標，維持既有框選、捕捉、隱藏線複製與 e2e 邊色狀態檢驗）。
   - `paintEdges()` 直接就地寫入 `instanceColorStart` 交錯緩衝區（`.data.array`）並設 `.data.needsUpdate = true`，hover 不重建幾何。
   - 隱藏線虛線（`this.hiddenEdges`）維持細線；三軸 Triad 保留原語意色。
4. **寫死色彩 token 化**：
   - 網格線 `0xc4d3ce` 改為 `COLORS.grid`（`--view-grid`）；量測端點 `0x111111` 改為 `COLORS.edge`（`--view-edge`）。

### Phase 2 — 設計 Token 刻度與靜態守門（已實施並驗收）

- 於 `apps/web/src/app.css` `:root` 建立 `--fs-xs/sm/md/lg/xl`（`11/12/13/14/16px`）、`--r-xs/sm/md/lg/pill`（`2/4/6/8/999px`）與 `--shadow-1/2/3/drawer`（以 `color-mix(in oklab, var(--text) N%, transparent)` 定義）。
- 收斂 `:root` 外之字級、圓角、陰影、原生色票字面量（`rgba()`／`#0003`）與 6 份 `.tsx` 內聯 UI 樣式（保留 SVG 圖紙幾何座標字級），並於 `scripts/check-anti-patterns.mjs` 新增 `checkCssTokens()` 守門（經注入 `font-size: 15px` 突變驗證可攔截）。

### Phase 3 — 圖示層次與分類副色（已實施並驗收，2026-12-19）

- 於 `apps/web/src/components/Icon.tsx` 建立 `FEATURE_ART` 映射 `solidcraft/manifest.json` 既有動作圖素（16 px 多色圖示，UI 控制圖示保留單色 SVG），`apps/web/src/components/FeatureTree.tsx` 依 `op === 'cut'`（含陣列模式與 `sheetUnfold` 狀態）傳入 `action` 覆寫以顯示除料紅減號徽章。
- 於 `apps/web/src/icons/actionIcons.ts` 新增鈑金（`form`）與參考幾何（`construction`）分類副色。
- 已完成 `tests/phase8/action-icons.test.ts`（含突變測試與主題對照）、12/12 截圖採集與視覺檢視及全量 `verify:ui`（305/305 通過）。

## 3. 明確不做（Non-goals）

- **間距／padding 全面 4 px 格線化**：牽動既有緊湊密度配置與大量 E2E 座標點擊，視覺邊際收益低，暫緩。
- **全域 WebGL `toneMapping`**：會連帶扭曲線段、草圖與文字色準，刻意不啟用。
