// Only weight files count: the small config and tokenizer files would otherwise reach 100% before the model starts.
const WEIGHTS = /\.onnx(_data(_\d+)?)?$/;

// Combine the per-file download events from Transformers.js into one overall figure (no browser APIs).
export function createDownloadTracker() {
  const files = new Map();
  return info => {
    if (info?.status !== 'progress' || !WEIGHTS.test(info.file ?? '') || !(info.total > 0) || !Number.isFinite(info.loaded)) return null;
    files.set(info.file, { loaded: Math.min(info.loaded, info.total), total: info.total });
    let loaded = 0;
    let total = 0;
    for (const file of files.values()) {
      loaded += file.loaded;
      total += file.total;
    }
    return { percent: Math.floor(loaded / total * 100), loadedMB: Math.round(loaded / 1e6), totalMB: Math.round(total / 1e6) };
  };
}

// e.g. "45%（113／250 MB）"; the MB figures keep rising even when a newly found file lowers the percentage.
export function formatDownload({ percent, loadedMB, totalMB }) {
  return percent + '%（' + loadedMB + '／' + totalMB + ' MB）';
}
