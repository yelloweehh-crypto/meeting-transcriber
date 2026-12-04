import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { createDownloadTracker, formatDownload } from '../download-progress.js';

describe('createDownloadTracker', () => {
  test('sums progress across files', () => {
    const track = createDownloadTracker();
    track({ status: 'progress', file: 'encoder.onnx', loaded: 50e6, total: 100e6 });
    assert.deepEqual(
      track({ status: 'progress', file: 'decoder.onnx', loaded: 25e6, total: 150e6 }),
      { percent: 30, loadedMB: 75, totalMB: 250 },
    );
  });

  test('counts external weight files', () => {
    const track = createDownloadTracker();
    track({ status: 'progress', file: 'onnx/model_q4f16.onnx', loaded: 89e6, total: 89e6 });
    assert.equal(track({ status: 'progress', file: 'onnx/model_q4f16.onnx_data', loaded: 0, total: 1206e6 }).totalMB, 1295);
    assert.equal(track({ status: 'progress', file: 'onnx/model.onnx_data_1', loaded: 0, total: 5e6 }).totalMB, 1300);
  });

  test('updates a file that reports again', () => {
    const track = createDownloadTracker();
    track({ status: 'progress', file: 'model.onnx', loaded: 10e6, total: 100e6 });
    assert.equal(track({ status: 'progress', file: 'model.onnx', loaded: 100e6, total: 100e6 }).percent, 100);
  });

  test('ignores events that are not usable download progress', () => {
    const track = createDownloadTracker();
    assert.equal(track({ status: 'initiate', file: 'model.onnx' }), null);
    assert.equal(track({ status: 'progress', file: 'model.onnx', loaded: 5, total: 0 }), null);
    assert.equal(track({ status: 'progress', loaded: 5, total: 10 }), null);
    assert.equal(track({ status: 'progress', file: 'tokenizer.json', loaded: 10, total: 10 }), null);
    assert.equal(track(undefined), null);
  });

  test('never reports more than 100%', () => {
    const track = createDownloadTracker();
    assert.equal(track({ status: 'progress', file: 'onnx/model.onnx', loaded: 120, total: 100 }).percent, 100);
  });
});

describe('formatDownload', () => {
  test('shows the percentage and megabytes', () => {
    assert.equal(formatDownload({ percent: 30, loadedMB: 75, totalMB: 250 }), '30%（75／250 MB）');
  });
});
