# 會議錄音轉錄

在瀏覽器內把會議錄音轉成繁體中文逐字稿，並整理成會議紀錄初稿。所有運算都在本機瀏覽器執行，錄音與文字不會上傳到伺服器（只會從 CDN 下載模型與函式庫）。

## 功能

- **語音轉文字**：使用 Whisper Small 辨識中文，輸出附 `[hh:mm:ss]` 時間戳的逐字稿，並轉為台灣繁體。
- **會議紀錄初稿**：用本地小型語言模型把逐字稿整理成「討論摘要／會議決議／待辦事項」三節。
- **原文核對**：如果摘要裡出現逐字稿沒有的阿拉伯數字，或出現表格格式，就判定失敗、不輸出。
- **匯出**：逐字稿與會議紀錄都可以下載成 `.txt`。

## 使用方式

1. 在專案目錄啟動任一靜態檔案伺服器，例如：

   ```bash
   python3 -m http.server 8000
   ```

   然後開啟 <http://localhost:8000>。
   > 不能直接用 `file://` 開啟 `index.html`，因為瀏覽器在 `file://` 下無法載入 module worker。
2. 選取錄音檔（M4A、MP3、WAV 等，長度上限 120 分鐘），按「開始轉錄」。
3. 轉錄完成後，可以先手動修正逐字稿，再按「整理會議紀錄」。
4. 核對決議與待辦事項後，下載檔案。

首次使用需要下載模型，請保持網路連線並讓頁面維持開啟。

## 系統需求

- 支援 ES module Web Worker 與 WebAssembly 的現代瀏覽器（用於轉錄）。
- **整理會議紀錄需要 WebGPU**。目前摘要模型固定使用 WebGPU，不支援的瀏覽器會整理失敗。

## 架構

| 檔案 | 說明 |
| --- | --- |
| [index.html](index.html) | 頁面與樣式 |
| [app.js](app.js) | 主執行緒：解碼音檔、切段、管理 worker、匯出檔案 |
| [transcribe.js](transcribe.js) | 轉錄 worker：Whisper Small（WASM、q8）＋ OpenCC 簡轉繁 |
| [summarize.js](summarize.js) | 摘要 worker：Qwen2.5-0.5B-Instruct（WebGPU、q4），分段摘要後再兩兩合併 |

### 轉錄流程

1. 用 `AudioContext` 把音檔解碼成 16 kHz，多聲道平均成單聲道。
2. 每 25 秒切一段，依序送進轉錄 worker。
3. Whisper 輸出含時間戳的片段，經 OpenCC（`cn → twp`）轉成台灣繁體後，附加到逐字稿。

### 摘要流程

1. 移除時間戳後，逐字稿每 2200 字切一段。
2. 每段依固定指示產生摘要，並檢查數字與格式。
3. 把多段摘要兩兩合併，直到剩下一份。
4. 整個流程超過 240 秒就視為逾時。

## 已知限制

- 音訊與文字都按固定長度切段，邊界上的字詞或句子可能被切斷。
- 原文核對只比對阿拉伯數字，中文數字、人名、日期不在檢查範圍內。
- 0.5B 模型能力有限，長會議的摘要品質不穩定，輸出內容只能當初稿，需要人工核對。
- 摘要失敗時一律顯示「未能通過原文核對」，可能其實是 WebGPU 不支援或模型載入失敗。

## 相依套件

- [Transformers.js](https://huggingface.co/docs/transformers.js) `@huggingface/transformers@3.8.1`
- [onnx-community/whisper-small](https://huggingface.co/onnx-community/whisper-small)
- [onnx-community/Qwen2.5-0.5B-Instruct](https://huggingface.co/onnx-community/Qwen2.5-0.5B-Instruct)
- [opencc-js](https://github.com/nk2028/opencc-js) `1.0.5`
