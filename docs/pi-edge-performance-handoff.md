# PI handoff: Windows headless Edge CPU and process cleanup

## Immediate action

Pause repeated `npm run verify`, screenshot batches, and WebGL stress tests. Keep the PI session and any normal browser or development server open. Use Node-only tests while fixing the launcher. Do not change system settings or terminate all Edge processes.

## Evidence

- The active PI session ran `verify-preview.mjs`, `verify-queue.mjs --count 10`, and `npm run verify` while new headless Edge instances appeared.
- Live Edge used `--headless=new`, SwiftShader software rendering, port 9341, and a fresh `impostor-*` temp profile. These match `scripts/harness.mjs`. The short-lived immediate parent was gone before it could be inspected; do not treat the full OS parent chain as captured.
- One targeted cleanup reduced Edge from 30 to 14 processes. Subsequent samples showed 0, 0, 0, 14, 0 Impostor Edge processes. System CPU was 38.6%, 33.3%, 30.7%, 54.9%, and 60%; Edge is not established as the sole CPU contributor. Normal Edge, ChatGPT, and WebView2 were left alone.

## Project-side fix

1. Route browser launchers in `scripts/harness.mjs`, `scripts/screenshot.mjs`, `scripts/verify-golden.mjs`, and `scripts/verify-iou.mjs` through one lifecycle helper. Use a cross-process single-instance lock so overlapping verification commands cannot launch two browsers. Keep full verification opt-in.
2. Put setup and execution under `try/finally`; bound startup, CDP calls, and total runtime. Close CDP, request normal browser shutdown, then verify zero remaining processes for the exact per-run `--user-data-dir`. Expose cleanup errors instead of silently swallowing them. Match only `msedge.exe` with the exact project-owned temp profile argument. Never kill by image name, port alone, or a broad substring.
3. Do not rely on Node `exit` handlers after forced termination. Use an independent, bounded supervisor or a verified Windows Job Object design to reclaim owned processes when the worker times out or is terminated. Keep software rendering opt-in for heavy cases and use a small single-browser smoke test for quick checks.

## Acceptance

Start with one low-load smoke run. Verify success, setup failure, timeout, and interruption leave zero project-owned Edge processes and release the test ports. Attempt a concurrent launch and verify it is rejected or queued. Sample CPU and process counts during the run and for 60 seconds after it. Confirm normal Edge, ChatGPT, and WebView2 are untouched. Do not resume the full suite until these checks pass.
