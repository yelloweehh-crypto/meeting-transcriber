# 會議錄音轉錄

在瀏覽器內把會議錄音轉成繁體中文逐字稿，並整理成會議紀錄初稿。所有運算都在本機瀏覽器執行，錄音與文字不會上傳到伺服器（只會從 CDN 下載模型與函式庫）。

## 功能

- **語音轉文字**：使用 Whisper Small 辨識中文，輸出附 `[hh:mm:ss]` 時間戳的逐字稿，並轉為台灣繁體。相鄰段落會重疊處理並去除重複，也會過濾 Whisper 在靜音時常見的幻覺字句。
- **會議紀錄初稿**：用本地小型語言模型把逐字稿整理成「討論摘要／會議決議／待辦事項」三節。
- **原文核對**：如果摘要裡出現逐字稿沒有的阿拉伯數字，或出現表格格式，就判定失敗、不輸出。
- **自動暫存**：逐字稿與會議紀錄會存在瀏覽器的 `localStorage`，重新整理也不會消失；可以按「清除暫存內容」刪除。
- **匯出**：逐字稿與會議紀錄都可以下載成 `.txt`。

## 使用方式

線上版：<https://yelloweehh-crypto.github.io/meeting-transcriber/>（GitHub Pages，從 `main` 分支部署）。

在本機執行：

1. 在專案目錄啟動任一靜態檔案伺服器，例如：

   ```bash
   python3 -m http.server 8000
   ```

   然後開啟 <http://localhost:8000>。
   > 不能直接用 `file://` 開啟 `index.html`，因為瀏覽器在 `file://` 下無法載入 module worker。
2. 選取錄音檔（M4A、MP3、WAV 等，長度上限 120 分鐘），按「開始轉錄」。
3. 轉錄完成後，可以先手動修正逐字稿，再按「整理會議紀錄」。
4. 核對決議與待辦事項後，下載檔案。使用共用電腦時，離開前請按「清除暫存內容」。

首次使用需要下載模型，請保持網路連線並讓頁面維持開啟。

## 系統需求

- 支援 ES module Web Worker 與 WebAssembly 的現代瀏覽器（用於轉錄）。
- 整理會議紀錄時優先使用 WebGPU；瀏覽器不支援或 WebGPU 載入失敗時，會自動改用 CPU（WASM），速度會明顯變慢。

## 架構

| 檔案 | 說明 |
| --- | --- |
| [index.html](index.html) | 頁面與樣式 |
| [app.js](app.js) | 主執行緒：解碼音檔、切段、管理 worker、自動暫存、匯出檔案 |
| [transcribe.js](transcribe.js) | 轉錄 worker：Whisper Small（WASM、q8）＋ OpenCC 簡轉繁 |
| [summarize.js](summarize.js) | 摘要 worker：Qwen2.5-0.5B-Instruct（WebGPU 用 q4，CPU 用 q8），分段摘要後再兩兩合併 |
| [text-utils.js](text-utils.js) | 共用的純文字處理：幻覺過濾、重複壓縮、重疊去重、分段 |
| [tests/](tests/) | `text-utils.js` 的單元測試（Node.js 內建 `node:test`） |

### 轉錄流程

1. 先讀取音檔標頭的長度，超過 120 分鐘就直接拒絕，不做解碼。
2. 用 `AudioContext` 把音檔解碼成 16 kHz，多聲道直接平均到第一個聲道，只保留單聲道資料。
3. 每段負責 24 秒，前後各多送 3 秒（合計 30 秒，剛好是 Whisper 的輸入長度），依序送進轉錄 worker。
4. Whisper 輸出含時間戳的片段，經 OpenCC（`cn → twp`）轉成台灣繁體，再過濾幻覺字句、壓縮連續重複。
5. 只保留中點落在本段負責範圍內的片段，並去掉與前文重複的開頭（比對時忽略標點），然後附加到逐字稿。

### 摘要流程

1. 移除時間戳後按句子或行拆開，再累加成不超過 2200 字的段落；只有單一句子超過 2200 字時才會從中切開。
2. 偵測 WebGPU，可用就以 WebGPU 載入模型，否則改用 CPU。
3. 每段依固定指示產生摘要，並檢查數字與格式。
4. 把多段摘要兩兩合併，直到剩下一份。
5. 連續 240 秒沒有任何進度更新才視為逾時，所以較慢的 CPU 模式只要持續有進度就不會中斷。
6. 失敗時依原因分別提示：模型載入失敗、模型沒有產生內容、摘要未通過原文核對、其他錯誤。

## 測試

需要 Node.js（已在 v24 驗證），不需要安裝任何套件：

```bash
npm test
```

目前只涵蓋 [text-utils.js](text-utils.js) 的純函式。`app.js`、`transcribe.js`、`summarize.js` 依賴瀏覽器 API 與 CDN 上的模型，沒有自動化測試，修改後需要在瀏覽器實測。

## 已知限制

- 音訊段落的重疊去重是啟發式做法：兩段對同一句話辨識結果不同時，仍可能留下少量重複；重疊少於 3 個字時不會去除。
- 幻覺過濾使用固定的字句清單，清單以外的幻覺不會被過濾。
- 解碼音檔時瀏覽器仍需一次載入整段音訊，長錄音在記憶體較小的裝置上可能讓分頁當掉，這種情況頁面無法攔截。
- 原文核對只比對阿拉伯數字，中文數字、人名、日期不在檢查範圍內。
- 0.5B 模型能力有限，長會議的摘要品質不穩定，輸出內容只能當初稿，需要人工核對。
- 暫存內容以明文存在瀏覽器中，同一台電腦的其他使用者可能看得到。

## 相依套件

- [Transformers.js](https://huggingface.co/docs/transformers.js) `@huggingface/transformers@3.8.1`
- [onnx-community/whisper-small](https://huggingface.co/onnx-community/whisper-small)
- [onnx-community/Qwen2.5-0.5B-Instruct](https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct)
- [opencc-js](https://github.com/nk2028/opencc-js) `1.0.5`
