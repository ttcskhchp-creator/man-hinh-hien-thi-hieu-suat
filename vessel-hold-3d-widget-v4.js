/**
 * ============================================================================
 * vessel-hold-3d-widget-v4.js — WIDGET MÔ PHỎNG 3D HẦM TÀU 60FPS & API TRUY XUẤT DỮ LIỆU
 * Nhúng trực tiếp vào mọi dự án Web (Portal CHP / vesselcalldaily / React / Vue / iframe)
 * ============================================================================
 * Nâng cấp bản v4.1 (đồng bộ 100% với trang Điều độ v2.63.5, tương thích ngược v3/v4):
 * - Danh sách tàu hiển thị đủ Tên tàu (Chuyến · DD/MM) - Cầu · Bot %, tự đồng bộ lịch
 *   vesselcalldaily, không gộp ẩn các chuyến khác ngày và không bị kẹt bởi _deleted_vessels cũ.
 * - Tải thêm yard_positions.json (Ô 6 đảo chuyển) & dự phòng reserved.json.
 * - Tích hợp công tắc "+ Chưa Job (N)" (includeNoJob) & bộ lọc trần Tier liên tục chống lỗi niêm chì.
 * Nâng cấp nền tảng bản v4.0 (tương thích ngược 100% với bản v3):
 * 1. ĐỒ HỌA 60 FPS SIÊU MƯỢT:
 *    - Cache trước 4 góc phần tư topoSortTier (O(1)/frame thay vì O(N²)/frame).
 *    - Tách lớp Offscreen Base Canvas + lớp Hover/Tooltip: rê chuột chỉ tốn <0.5ms.
 *    - Lọc va chạm AABB màn hình + bỏ qua tạo hitPolys khi đang xoay/kéo.
 *    - Vòng lặp rAF theo yêu cầu (0% CPU khi đứng yên), quán tính xoay mượt,
 *      chuyển góc Camera easing mượt, hỗ trợ Pinch-to-Zoom & kéo 2 ngón trên cảm ứng,
 *      và ResizeObserver tự khớp khung khi nhúng trong tab/sidebar/modal.
 * 2. DỮ LIỆU CHỐNG XUNG ĐỘT & CHẾ ĐỘ NHÚNG LINH HOẠT:
 *    - AbortController + sequence guard chống chồng dữ liệu khi đổi tàu nhanh + cache 45s.
 *    - Hỗ trợ 2 nguồn dữ liệu: Tự tải Supabase Cloud HOẶC bơm trực tiếp qua setData() / initialData / dataFetcher.
 *    - Chế độ nhúng: compact, hideHeader, hideCards, transparentBg, initialVessel, initialHolds.
 * 3. BỘ API TRUY XUẤT & TƯƠNG TÁC DỮ LIỆU HIỂN THỊ + IFRAME POSTMESSAGE:
 *    - getVessels(), getState(), getSummary(), getHoldsProgress(), getVisibleContainers(filter),
 *      findContainer(cntr, { focus: true }), setData(), setFilter(), setCamera(),
 *      exportSnapshot(), getExportPayload(), on()/off(), postMessage (VH3D_CMD / VH3D_RES / VH3D_EVENT).
 * ============================================================================
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VesselHold3DWidget = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const WIDGET_VERSION = '4.2.0';

  const DEFAULT_CFG = {
    supabaseUrl: 'https://tncacmmosygygbplwobr.supabase.co',
    supabaseKey: 'sb_publishable_sIaJPsZCE_1GNMZJF7DfLQ_7Vbg3gsL',
    bucket: 'tos-vessel-plans',
    berthsApiUrl: 'https://vesselcalldaily.vercel.app/api/berths',
    syncLiveSchedule: true,       // Tự lấy cầu bến / số chuyến / ngày ETB mới nhất từ vesselcalldaily
    autoLoadCloud: true,          // false nếu dự án cha tự cấp dữ liệu qua initialData hoặc setData()
    initialData: null,            // { vessel: {...}, files: { jobs, sbp, asc, final, tentative } }
    dataFetcher: null,            // Tùy chọn: async ({ action: 'list'|'vessel', sessionId }) => ...
    initialVessel: null,          // session_id hoặc tên tàu mở sẵn khi khởi tạo
    initialHolds: null,           // Mảng số hiệu Hầm mở sẵn, VD: [1, 2]
    cacheTtlMs: 45000,            // Bộ đệm RAM 45s giúp chuyển qua lại giữa các tàu tức thì
    fetchTimeoutMs: 18000,        // Timeout chống treo request
    autoSwitchMinutes: 15,        // Tự đổi tàu sau 15 phút không thao tác (0 = tắt)
    dataRefreshSec: 60,           // Làm mới dữ liệu định kỳ 60 giây (0 = tắt)
    defaultAutoRotate: false,     // Có tự xoay nhẹ mặc định không
    defaultAutoRotateSpeedIdx: 0, // 0 = Chậm (0.085 rad/s), 1 = 0.5x, 2 = 1x
    forceAutoRotate: false,       // Cho phép tự xoay cả trên iframe hẹp <= 980px
    defaultCargoMode: 'MIXED',    // 'MIXED' | 'IMPORT_ONLY' | 'EXPORT_ONLY'
    defaultColorMode: 'POD',      // 'POD' | 'WEIGHT'
    defaultLayout: 'ALONG_SHIP',  // 'ALONG_SHIP' | 'SIDE_BY_SIDE'
    defaultShowAsc: true,
    defaultShowDischargedImp: false,
    defaultIncludeNoJob: false,   // Mặc định trừ cont chưa có Job OM; true = cộng thêm để cân đối hãng tàu
    defaultShowRob: false,
    defaultExtendedRob: false,
    defaultHideFloatingLabels: false,
    defaultHideCards: false,      // Ẩn mặc định các thẻ/thanh xung quanh khung 3D
    compact: false,               // Chế độ nhúng gọn (tự ẩn compareStrip + thu gọn padding)
    hideHeader: false,            // Ẩn thanh tiêu đề trên cùng (chỉ hiển thị khung 3D thuần)
    transparentBg: false,         // Nền trong suốt hòa vào trang cha
    showCompareStrip: true,       // Hiển thị dải thẻ tiến độ từng hầm bên dưới
    showSearchBox: true,          // Ô tìm kiếm nhanh số container ngay trên thanh công cụ
    enableDamping: true,          // Quán tính xoay & chuyển góc camera mượt
    enablePostMessage: true,      // Bật cầu nối iframe postMessage (VH3D_CMD / VH3D_EVENT)
    height: 460,                  // Chiều cao khung 3D (px hoặc '100%')
    theme: 'light',               // 'light' | 'dark'
    onVesselChange: null,         // Callback(vesselObj) khi đổi tàu
    onDataReady: null,            // Callback(summaryObj) sau khi dựng xong mô hình 3D
    onSelectBlock: null,          // Callback(blockObj | null) khi bấm chọn container
    onSelectHold: null,           // Callback(holdProgressObj | null) khi bấm chọn hầm
    onHoverChange: null,          // Callback({ block, hold }) khi rê chuột đổi đối tượng
    onFilterChange: null,         // Callback(stateObj) khi đổi bộ lọc
    onError: null                 // Callback(errObj) khi lỗi mạng/dữ liệu
  };

  const POD_PALETTE = [
    '#0284c7', '#059669', '#ea580c', '#db2777', '#0d9488', '#ca8a04',
    '#dc2626', '#2563eb', '#65a30d', '#e11d48', '#0891b2', '#b45309'
  ];

  const WEIGHT_BAND_META = [
    { id: 'W_0_10',  short: '0-10T',  label: '0 – 10T',     color: '#16a34a', text: '#ffffff', match: w => w > 0 && w < 10 },
    { id: 'W_10_15', short: '10-15T', label: '10 – 15.99T', color: '#0d9488', text: '#ffffff', match: w => w >= 10 && w < 16 },
    { id: 'W_16_20', short: '16-20T', label: '16 – 20.99T', color: '#0284c7', text: '#ffffff', match: w => w >= 16 && w < 21 },
    { id: 'W_21_25', short: '21-25T', label: '21 – 25.99T', color: '#eab308', text: '#0f172a', match: w => w >= 21 && w < 26 },
    { id: 'W_26_30', short: '26-30T', label: '26 – 30T',    color: '#ea580c', text: '#ffffff', match: w => w >= 26 && w <= 30 },
    { id: 'W_GT_30', short: '>30T',   label: 'Trên 30T',    color: '#dc2626', text: '#ffffff', match: w => w > 30 }
  ];

  const IMPORT_COLOR = '#7c3aed';
  const ROB_COLOR = '#334155';

  const AUTO_ROTATE_SPEEDS = [
    { label: 'Chậm', rad: 0.085 },
    { label: '0.5x', rad: 0.16 },
    { label: '1x',   rad: 0.30 },
    { label: '1.6x', rad: 0.52 }
  ];

  function injectStyleOnce() {
    if (typeof document === 'undefined' || document.getElementById('vh3d-v3-style')) return;
    const style = document.createElement('style');
    style.id = 'vh3d-v3-style';
    style.textContent = `
      .vh3d-root {
        --vh-bg: #f8fafc; --vh-card: #ffffff; --vh-ink: #0f172a;
        --vh-muted: #64748b; --vh-line: #cbd5e1; --vh-navy: #0b3a78;
        --vh-cyan: #0284c7; --vh-green: #059669; --vh-amber: #d97706;
        --vh-red: #dc2626; --vh-purple: #7c3aed;
        font-family: Inter, "Segoe UI", system-ui, -apple-system, sans-serif;
        background: var(--vh-card); color: var(--vh-ink);
        border: 1.5px solid var(--vh-line); border-top: 3.5px solid var(--vh-cyan);
        border-radius: 12px; overflow: hidden;
        box-shadow: 0 4px 18px rgba(11,58,120,0.08);
        font-size: 12px; line-height: 1.4;
      }
      .vh3d-root * { box-sizing: border-box; }
      .vh3d-root.vh3d-dark {
        --vh-bg: #0a1626; --vh-card: #0f2238; --vh-ink: #e2e8f0;
        --vh-muted: #94a3b8; --vh-line: #233c5a; --vh-navy: #12335a;
        --vh-cyan: #38bdf8; --vh-green: #10b981; --vh-amber: #f59e0b;
        --vh-red: #ef4444; --vh-purple: #a78bfa;
      }
      .vh3d-root.vh3d-fs {
        position: fixed !important; inset: 10px !important; z-index: 99999 !important;
        display: flex; flex-direction: column; max-height: calc(100vh - 20px);
        overflow-y: auto; box-shadow: 0 20px 60px rgba(0,0,0,0.5);
      }
      .vh3d-root.vh3d-cards-hidden .vh3d-picker-bar,
      .vh3d-root.vh3d-cards-hidden .vh3d-toolbar,
      .vh3d-root.vh3d-cards-hidden .vh3d-legend-bar,
      .vh3d-root.vh3d-cards-hidden .vh3d-inspector,
      .vh3d-root.vh3d-cards-hidden .vh3d-compare-wrap {
        display: none !important;
      }
      .vh3d-root.vh3d-no-header .vh3d-head {
        display: none !important;
      }
      .vh3d-root.vh3d-transparent,
      .vh3d-root.vh3d-transparent .vh3d-stage {
        background: transparent !important;
        box-shadow: none !important;
      }
      .vh3d-root.vh3d-compact .vh3d-head { padding: 6px 9px; }
      .vh3d-root.vh3d-compact .vh3d-title { font-size: 12.5px; }
      .vh3d-root.vh3d-compact .vh3d-toolbar,
      .vh3d-root.vh3d-compact .vh3d-picker-bar { padding: 5px 8px; }
      .vh3d-search-inp {
        font: 700 11px/1.2 Inter, "Segoe UI", sans-serif;
        min-height: 28px; width: 132px; padding: 3px 8px; border-radius: 8px;
        border: 1px solid var(--vh-line); background: var(--vh-card); color: var(--vh-ink);
        outline: none;
      }
      .vh3d-search-inp:focus { border-color: var(--vh-cyan); box-shadow: 0 0 0 2px rgba(2,132,199,0.16); }
      .vh3d-head {
        display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between;
        gap: 8px; padding: 9px 12px;
        background: linear-gradient(90deg, rgba(2,132,199,0.08), transparent);
        border-bottom: 1px solid var(--vh-line);
      }
      .vh3d-title-wrap { display: flex; align-items: center; gap: 7px; flex-wrap: wrap; }
      .vh3d-title { font-weight: 900; font-size: 13.5px; color: var(--vh-navy); }
      .vh3d-dark .vh3d-title { color: #e2e8f0; }
      .vh3d-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 5px; }
      .vh3d-sel, .vh3d-btn {
        font: 750 11.5px/1.2 Inter, "Segoe UI", sans-serif;
        min-height: 29px; padding: 4px 9px; border-radius: 8px;
        border: 1px solid var(--vh-line); background: var(--vh-card); color: var(--vh-ink);
        cursor: pointer; display: inline-flex; align-items: center; justify-content: center; gap: 4px;
        transition: border-color 0.12s, background 0.12s;
      }
      .vh3d-sel { min-width: 230px; max-width: 390px; }
      .vh3d-sel.compact { min-width: 120px; max-width: 195px; }
      .vh3d-btn:hover { border-color: var(--vh-cyan); }
      .vh3d-btn.active, .vh3d-btn.primary {
        background: var(--vh-cyan); color: #fff; border-color: var(--vh-cyan);
      }
      .vh3d-btn.danger { background: var(--vh-red); color: #fff; border-color: var(--vh-red); }
      .vh3d-btn.sm { min-height: 25px; padding: 2px 8px; font-size: 11px; }
      .vh3d-badge {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 2px 8px; border-radius: 999px; font-size: 10.5px; font-weight: 850;
        background: rgba(2,132,199,0.13); color: var(--vh-cyan); white-space: nowrap;
      }
      .vh3d-badge.ok { background: rgba(5,150,105,0.15); color: var(--vh-green); }
      .vh3d-badge.warn { background: rgba(217,119,6,0.15); color: var(--vh-amber); }
      .vh3d-badge.err { background: rgba(220,38,38,0.15); color: var(--vh-red); }
      .vh3d-badge.purple { background: rgba(124,58,237,0.15); color: var(--vh-purple); }

      /* Hold picker bar (matching index.html hold3d-picker-bar) */
      .vh3d-picker-bar {
        display: flex; flex-wrap: wrap; gap: 5px; align-items: center;
        padding: 7px 10px; background: var(--vh-card); border-bottom: 1px solid var(--vh-line);
      }
      .vh3d-picker-title { font-size: 11px; font-weight: 850; color: var(--vh-muted); margin-right: 2px; white-space: nowrap; }
      .vh3d-chip-check {
        display: inline-flex; align-items: center; gap: 4px;
        padding: 3px 8px; border-radius: 999px; border: 1.5px solid var(--vh-line);
        background: var(--vh-bg); font-size: 11px; font-weight: 750;
        cursor: pointer; user-select: none; transition: all 0.12s ease; color: var(--vh-ink);
      }
      .vh3d-chip-check:hover { border-color: var(--vh-cyan); }
      .vh3d-chip-check.checked { background: rgba(2,132,199,0.13); border-color: var(--vh-cyan); color: var(--vh-cyan); }
      .vh3d-chip-check.lagging { border-color: var(--vh-red); }
      .vh3d-chip-check.lagging.checked { background: rgba(220,38,38,0.12); color: var(--vh-red); }
      .vh3d-chip-check input { width: 13px; height: 13px; margin: 0; accent-color: var(--vh-cyan); cursor: pointer; }
      .vh3d-chip-pct {
        font-size: 9.5px; padding: 1px 5px; border-radius: 999px;
        background: rgba(100,116,139,0.16); color: var(--vh-ink); font-weight: 800;
      }
      .vh3d-chip-check.checked .vh3d-chip-pct { background: var(--vh-cyan); color: #fff; }
      .vh3d-chip-check.lagging.checked .vh3d-chip-pct { background: var(--vh-red); color: #fff; }
      .vh3d-picker-actions { margin-left: auto; display: inline-flex; gap: 4px; flex-wrap: wrap; }

      /* Toolbar (matching index.html hold3d-toolbar) */
      .vh3d-toolbar {
        display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
        padding: 7px 10px; background: var(--vh-bg); border-bottom: 1px solid var(--vh-line);
      }
      .vh3d-seg {
        display: inline-flex; border: 1px solid var(--vh-line); border-radius: 8px;
        overflow: hidden; background: var(--vh-card);
      }
      .vh3d-seg button {
        border: 0; border-radius: 0; min-height: 28px; padding: 3px 9px;
        font: 750 11px/1.2 Inter, "Segoe UI", sans-serif;
        background: transparent; color: var(--vh-muted); cursor: pointer;
      }
      .vh3d-seg button.active { background: var(--vh-cyan); color: #fff; }
      .vh3d-check {
        display: inline-flex; align-items: center; gap: 4px;
        font-size: 11px; font-weight: 750; cursor: pointer;
        padding: 3px 8px; border-radius: 7px; background: var(--vh-card);
        border: 1px solid var(--vh-line); user-select: none; color: var(--vh-ink);
      }
      .vh3d-check input { width: 13px; height: 13px; margin: 0; accent-color: var(--vh-cyan); cursor: pointer; }

      /* 3D Stage */
      .vh3d-stage {
        position: relative; width: 100%; overflow: hidden; user-select: none; touch-action: none;
        background: radial-gradient(circle at 50% 25%, #f8fafc 0%, #e2e8f0 100%);
      }
      .vh3d-dark .vh3d-stage {
        background: radial-gradient(circle at 50% 25%, #132840 0%, #07121e 100%);
      }
      .vh3d-canvas { width: 100%; height: 100%; display: block; cursor: grab; }
      .vh3d-canvas:active { cursor: grabbing; }
      .vh3d-canvas.mode-pan { cursor: move; }
      .vh3d-hud-top {
        position: absolute; top: 8px; left: 8px; right: 8px;
        display: flex; justify-content: space-between; align-items: flex-start;
        gap: 6px; flex-wrap: wrap; pointer-events: none;
      }
      .vh3d-pill {
        background: rgba(15,23,42,0.82); color: #f8fafc;
        padding: 4px 10px; border-radius: 999px; font-size: 10.5px; font-weight: 800;
        border: 1px solid rgba(255,255,255,0.16); backdrop-filter: blur(4px);
      }
      .vh3d-cam-bar {
        position: absolute; bottom: 8px; right: 8px; z-index: 5;
        display: flex; gap: 4px; flex-wrap: wrap; align-items: center;
      }
      .vh3d-cam-bar button {
        min-height: 26px; padding: 2px 8px; font-size: 10.5px; font-weight: 800;
        border-radius: 7px; cursor: pointer;
        background: rgba(15,23,42,0.84); color: #f8fafc;
        border: 1px solid rgba(255,255,255,0.22); backdrop-filter: blur(4px);
      }
      .vh3d-cam-bar button:hover { background: var(--vh-cyan); border-color: var(--vh-cyan); }
      @media (max-width: 980px) {
        /* Chống vỡ hình & mất chữ thành ô xám trên Chrome Mobile: tách HUD trên, Canvas giữa, thanh nút dưới thành 3 tầng không đè lên nhau + tắt hoàn toàn backdrop-filter */
        .vh3d-stage {
          display: flex !important;
          flex-direction: column !important;
          height: auto !important;
          min-height: 0 !important;
          overflow: hidden !important;
          background: var(--vh-bg) !important;
        }
        .vh3d-hud-top {
          position: static !important;
          order: 1 !important;
          padding: 6px 8px 4px !important;
          gap: 4px !important;
          pointer-events: auto !important;
        }
        .vh3d-canvas {
          order: 2 !important;
          width: 100% !important;
          height: 330px !important;
          min-height: 290px !important;
          flex: 0 0 auto !important;
        }
        .vh3d-cam-bar {
          position: static !important;
          order: 3 !important;
          padding: 6px 8px 8px !important;
          justify-content: flex-start !important;
          background: var(--vh-card) !important;
          border-top: 1px solid var(--vh-line) !important;
          gap: 5px !important;
        }
        .vh3d-hint {
          display: none !important;
        }
        .vh3d-pill, .vh3d-overlay-pill, .vh3d-cam-bar button {
          backdrop-filter: none !important;
          -webkit-backdrop-filter: none !important;
          background: #1e293b !important;
          color: #f8fafc !important;
          border: 1px solid #334155 !important;
        }
        .vh3d-cam-bar button.cam-active {
          background: #0284c7 !important;
          border-color: #38bdf8 !important;
          color: #ffffff !important;
        }
      }
      .vh3d-cam-bar button.cam-active {
        background: var(--vh-cyan); border-color: #fff; color: #fff;
        box-shadow: 0 0 0 1.5px rgba(56,189,248,0.45);
      }
      .vh3d-cam-sep { width: 1px; height: 18px; background: rgba(255,255,255,0.28); margin: 0 2px; }
      .vh3d-hint {
        position: absolute; bottom: 8px; left: 8px; pointer-events: none;
        background: rgba(15,23,42,0.74); color: #e2e8f0;
        padding: 3px 9px; border-radius: 6px; font-size: 10px; font-weight: 700;
      }

      /* Legend bar */
      .vh3d-legend-bar {
        display: flex; flex-wrap: wrap; gap: 6px; align-items: center;
        padding: 7px 10px; background: var(--vh-bg); border-top: 1px solid var(--vh-line);
        font-size: 11px;
      }
      .vh3d-swatch {
        display: inline-flex; align-items: center; gap: 5px;
        padding: 2px 7px; border-radius: 6px; background: var(--vh-card);
        border: 1px solid var(--vh-line); font-weight: 750; font-size: 10.5px;
      }
      .vh3d-swatch-box { width: 12px; height: 12px; border-radius: 3px; display: inline-block; flex-shrink: 0; }

      /* Inspector bar */
      .vh3d-inspector {
        padding: 8px 11px; background: var(--vh-card);
        border-top: 1.5px solid var(--vh-cyan); font-size: 11.5px;
        display: flex; justify-content: space-between; align-items: center; gap: 8px; flex-wrap: wrap;
      }

      /* Compare strip */
      .vh3d-compare-wrap {
        padding: 8px 10px; background: var(--vh-bg); border-top: 1px solid var(--vh-line);
      }
      .vh3d-compare-head {
        display: flex; justify-content: space-between; align-items: center;
        gap: 8px; flex-wrap: wrap; margin-bottom: 7px; font-size: 11.5px;
      }
      .vh3d-compare-grid {
        display: grid; grid-template-columns: repeat(auto-fit, minmax(215px, 1fr)); gap: 7px;
      }
      .vh3d-cmp-card {
        border: 1px solid var(--vh-line); border-left: 4px solid var(--vh-cyan);
        border-radius: 8px; padding: 7px 9px; background: var(--vh-card);
        font-size: 11px; cursor: pointer; transition: border-color 0.14s, transform 0.12s;
      }
      .vh3d-cmp-card:hover { border-color: var(--vh-cyan); transform: translateY(-1px); }
      .vh3d-cmp-card.lagging { border-left-color: var(--vh-red); background: rgba(220,38,38,0.04); }
      .vh3d-cmp-card.leading { border-left-color: var(--vh-green); }
      .vh3d-cmp-row { display: flex; justify-content: space-between; align-items: center; gap: 4px; }
      .vh3d-prog-track { height: 5px; background: var(--vh-line); border-radius: 99px; overflow: hidden; margin: 3px 0; }
      .vh3d-prog-fill { height: 100%; border-radius: 99px; transition: width 0.25s; }
      @media (max-width: 768px) {
        .vh3d-hint { display: none; }
      }
      /* ===== v13.40: ĐỒNG BỘ BỘ LỌC CẢNG / DẢI TẤN + CHẾ ĐỘ FULL NGANG SẠCH & GỌN MOBILE ===== */
      .vh3d-ms-wrap { position: relative; display: inline-flex; align-items: center; }
      .vh3d-ms-btn {
        font: 750 11px/1.2 Inter, "Segoe UI", sans-serif;
        min-height: 28px; padding: 3px 9px; border-radius: 8px;
        border: 1px solid var(--vh-line); background: var(--vh-card); color: var(--vh-ink);
        cursor: pointer; display: inline-flex; align-items: center; gap: 4px; white-space: nowrap;
      }
      .vh3d-ms-btn.active {
        background: rgba(2, 132, 199, 0.16); border-color: #0284c7; color: #0369a1; font-weight: 850;
      }
      .vh3d-dark .vh3d-ms-btn.active { background: rgba(56, 189, 248, 0.22); color: #7dd3fc; border-color: #38bdf8; }
      .vh3d-ms-pop {
        position: absolute; top: calc(100% + 4px); left: 0; z-index: 420;
        min-width: 205px; max-width: 290px; max-height: 270px; overflow-y: auto;
        padding: 7px; border-radius: 10px; background: var(--vh-card); color: var(--vh-ink);
        border: 1.5px solid #0284c7; box-shadow: 0 12px 32px rgba(0, 0, 0, 0.38);
        display: none; flex-direction: column; gap: 4px;
      }
      .vh3d-ms-pop.open { display: flex; }
      .vh3d-ms-item {
        display: flex; align-items: center; gap: 6px; padding: 4px 6px; border-radius: 6px;
        cursor: pointer; font-size: 11px; font-weight: 700;
      }
      .vh3d-ms-item:hover { background: rgba(2, 132, 199, 0.12); }
      .vh3d-ms-sw { width: 10px; height: 10px; border-radius: 2px; flex-shrink: 0; border: 1px solid rgba(0,0,0,0.2); }

      .vh3d-root.vh3d-clean-fs {
        position: fixed !important; inset: 0 !important; z-index: 99999 !important;
        width: 100vw !important; height: 100dvh !important; max-height: 100dvh !important;
        border-radius: 0 !important; margin: 0 !important; padding: 0 !important;
        display: flex !important; flex-direction: column !important; background: #071324 !important;
      }
      .vh3d-root.vh3d-clean-fs .vh3d-head,
      .vh3d-root.vh3d-clean-fs .vh3d-picker-bar,
      .vh3d-root.vh3d-clean-fs .vh3d-toolbar,
      .vh3d-root.vh3d-clean-fs .vh3d-legend-bar,
      .vh3d-root.vh3d-clean-fs .vh3d-inspector,
      .vh3d-root.vh3d-clean-fs .vh3d-compare-wrap {
        display: none !important;
      }
      .vh3d-root.vh3d-clean-fs .vh3d-stage {
        flex: 1 1 auto !important; height: 100dvh !important; border-radius: 0 !important;
      }
      .vh3d-fs-float {
        position: absolute; top: max(8px, env(safe-area-inset-top)); left: 50%; transform: translateX(-50%);
        z-index: 80; display: none; flex-wrap: wrap; align-items: center; gap: 5px;
        max-width: calc(100vw - 16px); padding: 5px 8px; border-radius: 12px;
        background: rgba(8, 20, 42, 0.88); border: 1.5px solid #38bdf8;
        box-shadow: 0 10px 28px rgba(0, 0, 0, 0.55); backdrop-filter: blur(8px);
        color: #f8fafc; transition: opacity 0.25s ease;
      }
      .vh3d-root.vh3d-clean-fs .vh3d-fs-float { display: flex; }
      .vh3d-root.vh3d-clean-fs .vh3d-fs-float.is-dim { opacity: 0.28; }
      .vh3d-root.vh3d-clean-fs .vh3d-fs-float:hover { opacity: 1 !important; }
      .vh3d-fs-chip {
        padding: 3px 7px; border-radius: 7px; border: 1px solid rgba(148,163,184,0.45);
        background: rgba(15,32,60,0.9); color: #e2e8f0; font: 800 10.5px/1.2 Inter, sans-serif;
        cursor: pointer; white-space: nowrap;
      }
      .vh3d-fs-chip.on { background: #0284c7; border-color: #7dd3fc; color: #fff; }
      .vh3d-fs-chip.exit { background: #dc2626; border-color: #fca5a5; color: #fff; }
      @media (max-width: 768px) {
        .vh3d-picker-bar .vh3d-chip-check .vh3d-chip-crane,
        .vh3d-picker-bar .vh3d-chip-check .vh3d-chip-pct { display: none; }
        .vh3d-picker-bar .vh3d-chip-check { padding: 3px 7px; min-width: 46px; justify-content: center; }
      }

    `;
    document.head.appendChild(style);
  }

  // ==================== TIỆN ÍCH XỬ LÝ VỊ TRÍ & DỮ LIỆU ====================
  function normCore(s) {
    return String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  }

  function shadeHex(hex, factor) {
    const c = String(hex || '#334155').replace('#', '');
    if (c.length !== 6) return hex;
    const r = Math.max(0, Math.min(255, Math.round(parseInt(c.slice(0, 2), 16) * factor)));
    const g = Math.max(0, Math.min(255, Math.round(parseInt(c.slice(2, 4), 16) * factor)));
    const b = Math.max(0, Math.min(255, Math.round(parseInt(c.slice(4, 6), 16) * factor)));
    return `rgb(${r},${g},${b})`;
  }

  function getWeightBandInfo(weight) {
    const w = Number(weight) || 0;
    if (w <= 0) return { id: 'W_NONE', short: 'Chưa TL', label: 'Chưa rõ tấn', color: '#0ea5e9', text: '#ffffff' };
    const found = WEIGHT_BAND_META.find(b => b.match(w));
    return found || WEIGHT_BAND_META[WEIGHT_BAND_META.length - 1];
  }

  function isExplicitRob(obj) {
    const hay = `${obj.inst || ''} ${obj.note || ''} ${obj.yardStatus || ''} ${obj.yard_status || ''} ${obj.jobStatus || ''} ${obj.status || ''}`.toUpperCase();
    return /\bROB\b|TRANSIT|RESTOW|\bSTAY\b|ĐỂ LẠI|DE LAI/.test(hay);
  }

  function parsePos6(posStr, deckTierMin) {
    const str = String(posStr ?? '').trim();
    if (!str || /[A-Za-z]/.test(str)) return null;
    const clean = str.replace(/\.\d+$/, '').replace(/\D/g, '');
    if (!clean || /^0+$/.test(clean) || clean.length < 5 || clean.length > 7) return null;
    const raw = clean.length === 7 ? clean.slice(1) : clean.padStart(6, '0').slice(-6);
    if (raw === '000000') return null;
    const bay = raw.slice(0, 2);
    const row = raw.slice(2, 4);
    const tier = raw.slice(4, 6);
    const bayNum = parseInt(bay, 10);
    const rowNum = parseInt(row, 10);
    const tierNum = parseInt(tier, 10);
    if (bayNum < 1 || bayNum > 70 || rowNum < 0 || rowNum > 20) return null;
    if (tierNum % 2 !== 0) return null;
    const dMin = deckTierMin || 80;
    const isDeck = tierNum >= dMin;
    if (!isDeck && (tierNum < 2 || tierNum > 20)) return null;
    if (isDeck && tierNum > 98) return null;
    return { raw, bay, row, tier, bayNum, rowNum, tierNum, isDeck };
  }

  function getMaxPlausibleRow(beamM) {
    const b = Number(beamM) || 27.6;
    return Math.max(10, Math.min(18, Math.ceil(b / 2.4) + 2));
  }

  function isValidVesselPos(p, maxHoldTier, deckTierMin, maxRowAllowed) {
    if (!p) return false;
    if (p.rowNum > (maxRowAllowed || 16)) return false;
    if (p.tierNum < deckTierMin) {
      return p.tierNum >= 2 && p.tierNum <= Math.max(16, maxHoldTier || 16);
    }
    return p.tierNum >= deckTierMin && p.tierNum <= 98;
  }

  function getBayRole(bayStr, holdBays) {
    const n = parseInt(bayStr, 10);
    const pad2 = x => String(x).padStart(2, '0');
    const hbSet = Array.isArray(holdBays) && holdBays.length ? new Set(holdBays.map(b => parseInt(b, 10))) : null;
    if (n % 2 === 0) {
      return { kind: '40', blkKey: `E_${n}`, n, foreBay: pad2(n - 1), aftBay: pad2(n + 1) };
    }
    if (hbSet) {
      if (hbSet.has(n + 1)) return { kind: '20F', blkKey: `E_${n + 1}`, n, evenBay: pad2(n + 1), pairBay: pad2(n + 2) };
      if (hbSet.has(n - 1)) return { kind: '20A', blkKey: `E_${n - 1}`, n, evenBay: pad2(n - 1), pairBay: pad2(n - 2) };
      if (hbSet.has(n + 2) && !hbSet.has(n - 2)) return { kind: '20F', blkKey: `E_${n + 1}`, n, evenBay: pad2(n + 1), pairBay: pad2(n + 2) };
      if (hbSet.has(n - 2)) return { kind: '20A', blkKey: `E_${n - 1}`, n, evenBay: pad2(n - 1), pairBay: pad2(n - 2) };
      return { kind: '20F', blkKey: `S_${n}`, n, evenBay: pad2(n + 1), pairBay: pad2(n + 2) };
    }
    const rem = (n - 1) % 4;
    if (rem === 0) return { kind: '20F', blkKey: `E_${n + 1}`, n, evenBay: pad2(n + 1), pairBay: pad2(n + 2) };
    return { kind: '20A', blkKey: `E_${n - 1}`, n, evenBay: pad2(n - 1), pairBay: pad2(n - 2) };
  }

  function autoBuildHoldsFromBays(bayNums) {
    const uniq = Array.from(new Set(bayNums.filter(n => n > 0))).sort((a, b) => a - b);
    if (!uniq.length) return [];
    const groups = new Map();
    uniq.forEach(n => {
      const idx = Math.floor((n - 1) / 4);
      if (!groups.has(idx)) groups.set(idx, []);
      groups.get(idx).push(String(n).padStart(2, '0'));
    });
    return Array.from(groups.keys()).sort((a, b) => a - b).map((gIdx, i) => {
      const bays = groups.get(gIdx);
      const num = i + 1;
      return { hold: num, label: `HOLD ${String(num).padStart(2, '0')}`, bays };
    });
  }

  function parseDoneAtMs(rawVal) {
    if (!rawVal) return 0;
    const s = String(rawVal).trim();
    const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM|SA|CH))?/i);
    if (m) {
      let dd = parseInt(m[1], 10), mo = parseInt(m[2], 10), yy = parseInt(m[3], 10);
      if (yy < 100) yy += 2000;
      if (mo > 12 && dd <= 12) { const t = dd; dd = mo; mo = t; }
      let hh = parseInt(m[4], 10), mi = parseInt(m[5], 10), ss = m[6] ? parseInt(m[6], 10) : 0;
      const ap = (m[7] || '').toUpperCase();
      if ((ap === 'PM' || ap === 'CH') && hh < 12) hh += 12;
      if ((ap === 'AM' || ap === 'SA') && hh === 12) hh = 0;
      const pad = n => String(n).padStart(2, '0');
      const dt = new Date(`${yy}-${pad(mo)}-${pad(dd)}T${pad(hh)}:${pad(mi)}:${pad(ss)}+07:00`);
      return isNaN(dt.getTime()) ? 0 : dt.getTime();
    }
    const t = Date.parse(s);
    return isNaN(t) ? 0 : t;
  }

  function computeQuickVesselProd(jobsRows) {
    const ts = [];
    (jobsRows || []).forEach(r => {
      if (String(r.status || '').toUpperCase() === 'C') {
        const ms = parseDoneAtMs(r.done_at);
        if (ms > 0) ts.push(ms);
      }
    });
    if (!ts.length) return { grossMph: 0, netMph: 0, done: 0 };
    ts.sort((a, b) => a - b);
    let dtMs = 0;
    for (let i = 1; i < ts.length; i++) {
      const g = ts[i] - ts[i - 1];
      if (g > 30 * 60000) dtMs += g;
    }
    const spanMs = Math.max(9 * 60000, ts[ts.length - 1] - ts[0]);
    const elG = spanMs / 3600000;
    const elN = Math.max(0.15, (spanMs - dtMs) / 3600000);
    return {
      grossMph: Number((ts.length / elG).toFixed(1)),
      netMph: Number((ts.length / elN).toFixed(1)),
      done: ts.length
    };
  }

  function topoSortTier(tierBlocks, vx, vz) {
    const n = tierBlocks.length;
    if (n <= 1) return tierBlocks;
    const adj = Array.from({ length: n }, () => []);
    const indeg = new Int32Array(n);
    const eps = 1e-4;
    for (let i = 0; i < n; i++) {
      const a = tierBlocks[i];
      for (let j = i + 1; j < n; j++) {
        const b = tierBlocks[j];
        let aBefore = false, bBefore = false;
        if (vx >= 0) {
          if (a.x1 <= b.x0 + eps) aBefore = true;
          else if (b.x1 <= a.x0 + eps) bBefore = true;
        } else {
          if (a.x0 >= b.x1 - eps) aBefore = true;
          else if (b.x0 >= a.x1 - eps) bBefore = true;
        }
        if (vz >= 0) {
          if (a.z1 <= b.z0 + eps) aBefore = true;
          else if (b.z1 <= a.z0 + eps) bBefore = true;
        } else {
          if (a.z0 >= b.z1 - eps) aBefore = true;
          else if (b.z0 >= a.z1 - eps) bBefore = true;
        }
        if (aBefore && !bBefore) { adj[i].push(j); indeg[j]++; }
        else if (bBefore && !aBefore) { adj[j].push(i); indeg[i]++; }
      }
    }
    const q = [];
    for (let i = 0; i < n; i++) if (indeg[i] === 0) q.push(i);
    const out = [];
    while (q.length) {
      const u = q.shift();
      out.push(tierBlocks[u]);
      for (const v of adj[u]) {
        indeg[v]--;
        if (indeg[v] === 0) q.push(v);
      }
    }
    if (out.length < n) {
      const seen = new Set(out);
      tierBlocks.forEach(b => { if (!seen.has(b)) out.push(b); });
    }
    return out;
  }

  function pointInPoly(px, py, pts) {
    let inside = false;
    for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
      const xi = pts[i].x, yi = pts[i].y, xj = pts[j].x, yj = pts[j].y;
      const intersect = ((yi > py) !== (yj > py)) && (px < (xj - xi) * (py - yi) / ((yj - yi) || 1e-9) + xi);
      if (intersect) inside = !inside;
    }
    return inside;
  }

  function drawFaceText(ctx, pTL, pTR, pBL, line1, line2, textColor, isWhiteBg) {
    const faceW = Math.hypot(pTR.x - pTL.x, pTR.y - pTL.y);
    const faceH = Math.hypot(pBL.x - pTL.x, pBL.y - pTL.y);
    if (faceW < 15 || faceH < 10) return;

    const W = 100, H = 64;
    const ux = (pTR.x - pTL.x) / W, uy = (pTR.y - pTL.y) / W;
    const vx = (pBL.x - pTL.x) / H, vy = (pBL.y - pTL.y) / H;
    const det = Math.abs(ux * vy - uy * vx);
    if (det < 0.01) return;

    ctx.save();
    ctx.transform(ux, uy, vx, vy, pTL.x, pTL.y);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = textColor;

    const s1 = String(line1 || '').slice(0, 7);
    const s2 = String(line2 || '').slice(0, 8);
    if (s1 && s2) {
      ctx.font = `900 ${s1.length > 5 ? 20 : 23}px Inter, "Segoe UI", sans-serif`;
      ctx.fillText(s1, W / 2, H * 0.34, W - 10);
      ctx.font = `800 ${s2.length > 6 ? 16 : 18}px Inter, "Segoe UI", sans-serif`;
      ctx.globalAlpha = isWhiteBg ? 0.92 : 0.95;
      ctx.fillText(s2, W / 2, H * 0.72, W - 10);
    } else if (s1) {
      ctx.font = '900 22px Inter, "Segoe UI", sans-serif';
      ctx.fillText(s1, W / 2, H * 0.52, W - 10);
    }
    ctx.restore();
  }

  function escHtml(s) {
    return String(s || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  function normalizeBerthCode(raw) {
    const s = String(raw || '').trim().toUpperCase();
    if (!s) return '';
    const m = s.match(/(?:CT|TV|B|CAU|CẦU)?\s*0*([1-9])\b/);
    if (m) return 'B' + m[1];
    return s.slice(0, 12);
  }

  function parseVesselNameFromSessionId(sid) {
    const clean = String(sid || '').trim().toUpperCase();
    if (!clean) return { name: '', voyage: '' };
    const parts = clean.split('_').filter(Boolean);
    if (parts.length >= 2 && /[0-9]/.test(parts[parts.length - 1])) {
      return { name: parts.slice(0, -1).join(' '), voyage: parts[parts.length - 1] };
    }
    return { name: clean.replace(/_/g, ' '), voyage: '' };
  }

  function resolveDisplayVesselName(sessionId, dbVesselName) {
    const fromSid = parseVesselNameFromSessionId(sessionId).name;
    const dbName = String(dbVesselName || '').trim().toUpperCase();
    if (!dbName) return fromSid || String(sessionId || '').trim().toUpperCase();
    const nSid = normCore(fromSid);
    const nDb = normCore(dbName);
    if (nSid && nDb && !nSid.includes(nDb.slice(0, 4)) && !nDb.includes(nSid.slice(0, 4))) {
      return fromSid;
    }
    return dbName;
  }

  function normalizeDropdownVoyage(raw) {
    const s = String(raw || '').trim().toUpperCase().replace(/\s+/g, '');
    if (!s || /^(AUTO|AUTO_LATEST|ALL|NONE|NULL|N\/A|---|-)$/.test(s)) return '';
    return s.slice(0, 20);
  }

  function parseVnDateTime(val) {
    if (!val) return null;
    if (val instanceof Date) return isNaN(val.getTime()) ? null : val;
    const s = String(val).trim();
    if (!s) return null;
    const m = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})(?:\s+(\d{1,2}):(\d{2})(?::(\d{2}))?)?/);
    if (m) {
      let dd = parseInt(m[1], 10), mo = parseInt(m[2], 10), yy = parseInt(m[3], 10);
      if (yy < 100) yy += 2000;
      const hh = m[4] !== undefined ? parseInt(m[4], 10) : 0;
      const mi = m[5] !== undefined ? parseInt(m[5], 10) : 0;
      const ss = m[6] !== undefined ? parseInt(m[6], 10) : 0;
      const pad = n => String(n).padStart(2, '0');
      const d = new Date(`${yy}-${pad(mo)}-${pad(dd)}T${pad(hh)}:${pad(mi)}:${pad(ss)}+07:00`);
      return isNaN(d.getTime()) ? null : d;
    }
    const m2 = s.match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?\s+(\d{1,2})[\/\-](\d{1,2})(?:[\/\-](\d{2,4}))?/);
    if (m2) {
      const hh = parseInt(m2[1], 10), mi = parseInt(m2[2], 10), ss = m2[3] !== undefined ? parseInt(m2[3], 10) : 0;
      const dd = parseInt(m2[4], 10), mo = parseInt(m2[5], 10);
      let yy = m2[6] ? parseInt(m2[6], 10) : new Date().getFullYear();
      if (yy < 100) yy += 2000;
      const pad = n => String(n).padStart(2, '0');
      const d2 = new Date(`${yy}-${pad(mo)}-${pad(dd)}T${pad(hh)}:${pad(mi)}:${pad(ss)}+07:00`);
      if (!isNaN(d2.getTime())) return d2;
    }
    if (/^\d{4}-\d{2}-\d{2}[T\s]\d{2}:\d{2}/.test(s) && !/[Zz]|[+-]\d{2}:?\d{2}$/.test(s)) {
      const d3 = new Date(s.replace(' ', 'T') + '+07:00');
      if (!isNaN(d3.getTime())) return d3;
    }
    const d4 = new Date(s);
    return isNaN(d4.getTime()) ? null : d4;
  }

  function formatShortVnDate(rawVal) {
    const dt = parseVnDateTime(rawVal);
    if (!dt) return '';
    const vnParts = dt.toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).split('-');
    if (vnParts.length !== 3) return '';
    const [yy, mm, dd] = vnParts;
    const curYear = new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Ho_Chi_Minh' }).slice(0, 4);
    return yy === curYear ? `${dd}/${mm}` : `${dd}/${mm}/${yy.slice(2)}`;
  }

  function formatVesselDropdownLabel(v) {
    if (!v) return '';
    const name = String(v.vessel_name || v.session_id || 'VESSEL').trim().toUpperCase();
    const voy = normalizeDropdownVoyage(v.voyage || '');
    const commVoy = normalizeDropdownVoyage(v.commercial_voyage || '');
    const shortDate = v.short_date || formatShortVnDate(v.date_ref || v.scheduled_etb || v.etd_at || v.last_sync_at || v.updated_at || '');
    const metaParts = [];
    if (voy) metaParts.push(voy);
    if (commVoy && commVoy !== voy) metaParts.push(commVoy);
    if (shortDate) metaParts.push(shortDate);
    const metaTag = metaParts.length ? ` (${metaParts.join(' · ')})` : '';
    const berth = normalizeBerthCode(v.berth || '');
    const berthTag = berth ? ` - ${berth}` : '';
    const pctTag = (v.pct !== null && v.pct !== undefined && !Number.isNaN(Number(v.pct))) ? ` · Bot ${v.pct}%` : '';
    return `${name}${metaTag}${berthTag}${pctTag}`;
  }

  function extractLiveScheduleRows(apiData) {
    const out = [];
    if (!apiData || typeof apiData !== 'object') return out;
    const pushRow = (raw, berthHint) => {
      if (!raw || typeof raw !== 'object') return;
      const name = String(raw.vessel || raw.vessel_name || raw.ship_name || raw.name || '').trim().toUpperCase();
      if (!name) return;
      const vIn = String(raw.voyage_in || raw.in_voy || raw.imp_voy || '').trim().toUpperCase();
      const vOut = String(raw.voyage_out || raw.out_voy || raw.exp_voy || '').trim().toUpperCase();
      const voy = normalizeDropdownVoyage(
        raw.voyage || raw.voy || raw.chuyen || raw.voy_no || raw.voyage_no || raw.trip ||
        (vIn && vOut && vIn !== vOut ? `${vIn}/${vOut}` : (vOut || vIn)) || ''
      );
      out.push({
        vessel: name,
        voyage: voy,
        berth: normalizeBerthCode(raw.berth || raw.berth_code || raw.berth_no || raw.ct_berth || berthHint || ''),
        etb: raw.etb || raw.atb || raw.eta || raw.arrival || '',
        etd: raw.etd || raw.atd || raw.departure || ''
      });
    };
    const byBerth = apiData.tan_vu_by_berth || apiData.by_berth || apiData.berths_map;
    if (byBerth && typeof byBerth === 'object' && !Array.isArray(byBerth)) {
      Object.entries(byBerth).forEach(([bk, arr]) => {
        if (Array.isArray(arr)) arr.forEach(item => pushRow(item, bk));
      });
    }
    ['vessels', 'calls', 'items', 'berths', 'data'].forEach(k => {
      if (Array.isArray(apiData[k])) apiData[k].forEach(item => pushRow(item, ''));
    });
    if (Array.isArray(apiData)) apiData.forEach(item => pushRow(item, ''));
    return out;
  }

  // ==================== MOUNT WIDGET ====================
  function mount(containerOrSelector, userOpts) {
    injectStyleOnce();
    const cfg = { ...DEFAULT_CFG, ...(userOpts || {}) };
    const host = typeof containerOrSelector === 'string'
      ? document.querySelector(containerOrSelector)
      : containerOrSelector;
    if (!host) throw new Error('VesselHold3DWidget: Không tìm thấy phần tử container để nhúng.');

    const autoSwitchMinutesNum = Number(cfg.autoSwitchMinutes);
    const autoSwitchMs = (autoSwitchMinutesNum > 0 ? autoSwitchMinutesNum : 15) * 60000;
    const isCssHeight = typeof cfg.height === 'string' && !/^\d+$/.test(cfg.height.trim());

    const listeners = new Map();
    function emit(evName, payload) {
      const cbMap = {
        vesselChange: cfg.onVesselChange,
        dataReady: cfg.onDataReady,
        selectBlock: cfg.onSelectBlock,
        selectHold: cfg.onSelectHold,
        hoverChange: cfg.onHoverChange,
        filterChange: cfg.onFilterChange,
        error: cfg.onError
      };
      if (typeof cbMap[evName] === 'function') {
        try { cbMap[evName](payload); } catch (_) {}
      }
      const set = listeners.get(evName);
      if (set && set.size) {
        set.forEach(fn => { try { fn(payload); } catch (_) {} });
      }
      if (cfg.enablePostMessage && typeof window !== 'undefined' && window.parent && window.parent !== window) {
        try {
          window.parent.postMessage({ type: 'VH3D_EVENT', event: evName, payload }, '*');
        } catch (_) {}
      }
    }

    const st = {
      vessels: [],
      currentIdx: -1,
      currentVessel: null,
      rawFiles: null,
      vesselCache: new Map(),     // sessionId -> { ts, files }
      loadSeq: 0,
      activeAbort: null,
      lastProd: { grossMph: 0, netMph: 0, done: 0 },
      lastVesselTotalJobs: 0,
      lastVesselDoneJobs: 0,

      allHolds: [],
      holdSummaryList: [],
      selectedHolds: Array.isArray(cfg.initialHolds) ? cfg.initialHolds.map(n => parseInt(n, 10)).filter(n => !isNaN(n)) : [],
      bayFilter: 'ALL',
      zoneFilter: 'ALL',          // 'ALL' | 'HOLD' | 'DECK'
      podFilter: new Set(),       // Multi-select POD codes (empty = ALL)
      weightFilter: new Set(),    // Multi-select WEIGHT_BAND_META ids (empty = ALL)
      cleanFs: false,
      fsDimTimer: 0,
      cargoMode: cfg.defaultCargoMode || 'MIXED',
      colorMode: cfg.defaultColorMode || 'POD',
      multiLayout: cfg.defaultLayout || 'ALONG_SHIP',
      showAscPlanned: cfg.defaultShowAsc !== false,
      separateBays: false,
      showRob: Boolean(cfg.defaultShowRob),
      extendedRob: Boolean(cfg.defaultExtendedRob),
      showDischargedImp: Boolean(cfg.defaultShowDischargedImp),
      includeNoJob: Boolean(cfg.defaultIncludeNoJob),
      noJobCount: 0,
      invalidPosCount: 0,
      liveScheduleRows: [],
      hideFloatingLabels: Boolean(cfg.defaultHideFloatingLabels),
      hideCards: Boolean(cfg.defaultHideCards),
      compareCollapsed: Boolean(cfg.compact),
      fullscreen: false,

      autoSwitchEnabled: autoSwitchMinutesNum > 0 && cfg.autoLoadCloud !== false,
      lastInteractionAt: Date.now(),

      autoRotate: Boolean(cfg.defaultAutoRotate) && (Boolean(cfg.forceAutoRotate) || !(typeof window !== 'undefined' && window.innerWidth <= 980)),
      autoRotateSpeedIdx: (Number.isInteger(Number(cfg.defaultAutoRotateSpeedIdx)) && AUTO_ROTATE_SPEEDS[Number(cfg.defaultAutoRotateSpeedIdx)]) ? Number(cfg.defaultAutoRotateSpeedIdx) : 0,
      dragTool: 'ROTATE',         // 'ROTATE' | 'PAN'
      yaw: -0.52,
      pitch: 0.34,
      zoom: 1.0,
      panX: 0,
      panY: 0,
      // Smooth camera animation & inertia
      camAnim: null,              // { startTs, dur, from:{...}, to:{...} }
      velYaw: 0,
      velPitch: 0,
      velPanX: 0,
      velPanY: 0,
      dragging: false,
      panMode: false,
      movedDist: 0,
      lastX: 0,
      lastY: 0,
      activePointers: new Map(),  // Multi-touch pinch/pan
      pinchStartDist: 0,
      pinchStartZoom: 1,
      pinchPrevMidX: 0,
      pinchPrevMidY: 0,

      // Render pipeline & offscreen cache
      model: null,
      blockMap: new Map(),
      holdUnitMap: new Map(),
      hitPolys: [],
      holdHitPolys: [],
      hitPolysValid: false,
      sceneDirty: true,
      overlayDirty: true,
      lastProjFn: null,
      lastProjMeta: null,
      baseCanvas: document.createElement('canvas'),
      lastFrameFast: false,

      hoveredBlockId: null,
      selectedBlockId: null,
      hoveredHoldNo: null,
      selectedHoldNo: null,
      destroyed: false
    };

    const rootClasses = ['vh3d-root'];
    if (cfg.theme === 'dark') rootClasses.push('vh3d-dark');
    if (st.hideCards) rootClasses.push('vh3d-cards-hidden');
    if (cfg.hideHeader) rootClasses.push('vh3d-no-header');
    if (cfg.compact) rootClasses.push('vh3d-compact');
    if (cfg.transparentBg) rootClasses.push('vh3d-transparent');

    // Tạo khung DOM đồng bộ hoàn toàn với trang index.html + tinh gọn cho nhúng
    const rootEl = document.createElement('div');
    rootEl.className = rootClasses.join(' ');
    rootEl.innerHTML = `
      <div class="vh3d-head">
        <div class="vh3d-title-wrap">
          <span class="vh3d-title">🧊 Mô phỏng 3D Hầm Tàu Trực quan</span>
          <span class="vh3d-badge ok" data-role="progressBadge">Đang kết nối Cloud...</span>
          <span class="vh3d-badge" data-role="statsBadge">0 khối 3D</span>
          <span class="vh3d-badge warn" data-role="autoBadge" title="Tự động chuyển sang tàu tiếp theo nếu không có thao tác">⏱ Đổi tàu sau ${cfg.autoSwitchMinutes}:00</span>
        </div>
        <div class="vh3d-controls">
          <button type="button" class="vh3d-btn sm" data-act="prevVessel" title="Tàu trước">◀</button>
          <select class="vh3d-sel" data-role="vesselSelect"><option value="">-- Đang tải danh sách tàu --</option></select>
          <button type="button" class="vh3d-btn sm" data-act="nextVessel" title="Tàu tiếp theo">▶</button>
          <button type="button" class="vh3d-btn sm" data-act="refreshNow" title="Tải lại dữ liệu mới nhất">🔄</button>
          <button type="button" class="vh3d-btn sm active" data-act="toggleAutoSwitch" title="Bật / Tắt tự đổi tàu sau ${cfg.autoSwitchMinutes} phút">🔁 Auto ${cfg.autoSwitchMinutes}p: BẬT</button>
          <button type="button" class="vh3d-btn sm" data-act="toggleCards" title="Ẩn / Hiện toàn bộ các thẻ công cụ, chú giải và tiến độ xung quanh khung 3D">🙈 Ẩn các thẻ</button>
          <button type="button" class="vh3d-btn sm" data-act="toggleCleanFs" title="Mở chế độ Full ngang sạch cho điện thoại &amp; màn hình lớn (tự mờ thanh điều khiển)">📱 Full ngang</button>
          <button type="button" class="vh3d-btn sm" data-act="toggleFullscreen" title="Phóng to toàn màn hình">⛶ Toàn màn hình</button>
        </div>
      </div>

      <div class="vh3d-picker-bar" data-role="holdPicker"></div>

      <div class="vh3d-toolbar">
        <div class="vh3d-seg" title="Chế độ hàng: Hỗn hợp (dỡ nhập tới đâu hiện xuất tới đó), Chỉ Nhập, hoặc Chỉ Xuất">
          <button type="button" data-cargo="MIXED">🔄 Hỗn hợp</button>
          <button type="button" data-cargo="IMPORT_ONLY">📥 Chỉ Nhập</button>
          <button type="button" data-cargo="EXPORT_ONLY">📤 Chỉ Xuất</button>
        </div>
        <select class="vh3d-sel compact" data-role="baySelect"><option value="ALL">Tất cả Bay</option></select>
        <div class="vh3d-seg" data-role="layoutSeg" style="display:none;" title="Cách bố trí nhiều hầm trong không gian 3D">
          <button type="button" data-layout="SIDE_BY_SIDE">↔️ Ngang hàng</button>
          <button type="button" data-layout="ALONG_SHIP">🚢 Dọc thân tàu</button>
        </div>
        <div class="vh3d-seg" title="Chọn tô màu container Xuất theo Cảng (POD) hoặc theo 6 Dải tấn">
          <button type="button" data-color="POD">🎨 Màu theo Cảng</button>
          <button type="button" data-color="WEIGHT">⚖️ Màu theo Dải tấn</button>
        </div>
        <select class="vh3d-sel compact" data-role="zoneSelect" style="min-width:130px;">
          <option value="ALL">Cả Boong & Dưới hầm</option>
          <option value="HOLD">Chỉ Dưới hầm</option>
          <option value="DECK">Chỉ Trên boong</option>
        </select>
        <div class="vh3d-ms-wrap" data-role="podFilterWrap">
          <button type="button" class="vh3d-ms-btn" data-act="togglePodMenu" title="Lọc nhiều Cảng dỡ (POD) đồng bộ với App 2">⚓ <span data-role="podBtnTxt">Mọi Cảng</span> ▾</button>
          <div class="vh3d-ms-pop" data-role="podMenu"></div>
        </div>
        <div class="vh3d-ms-wrap" data-role="wtFilterWrap">
          <button type="button" class="vh3d-ms-btn" data-act="toggleWtMenu" title="Lọc nhiều Dải tấn đồng bộ với App 2">⚖️ <span data-role="wtBtnTxt">Mọi Dải tấn</span> ▾</button>
          <div class="vh3d-ms-pop" data-role="wtMenu"></div>
        </div>
        <label class="vh3d-check" data-role="wrapAsc" title="Bật/Tắt các container trắng dự kiến xếp theo .ASC">
          <input type="checkbox" data-role="cbAsc"> 📋 Vị trí ASC
        </label>
        <label class="vh3d-check" title="Tách riêng các Bay 20'/40' dọc trục (có chiếu bóng 40'/20')">
          <input type="checkbox" data-role="cbSepBay"> Tách Bay
        </label>
        <label class="vh3d-check" title="Suy đoán container để lại (ROB) đỡ chân tầng dưới">
          <input type="checkbox" data-role="cbShowRob"> Suy đoán ROB
        </label>
        <label class="vh3d-check" data-role="wrapExtRob" title="Suy đoán ROB đối xứng Trái/Phải (không cản trở dỡ & mở nắp hầm)">
          <input type="checkbox" data-role="cbExtRob"> ROB đối xứng
        </label>
        <label class="vh3d-check" title="Hiển thị thêm container Hàng Nhập đã dỡ (C) dạng tím mờ NHẬP✓">
          <input type="checkbox" data-role="cbShowImpDone"> 📥 Nhập đã dỡ
        </label>
        <label class="vh3d-check" data-role="wrapIncludeNoJob" title="Mặc định ẩn cont chưa bắn Job OM. Tích chọn để cộng thêm cont chưa Job nhằm cân đối tư vấn hãng tàu.">
          <input type="checkbox" data-role="cbIncludeNoJob"> <span data-role="txtIncludeNoJob">+ Chưa Job (0)</span>
        </label>
        ${cfg.showSearchBox !== false ? `<input type="search" class="vh3d-search-inp" data-role="searchCntr" placeholder="🔎 Tìm số cont..." title="Nhập số container rồi Enter để xoay camera tới vị trí cont">` : ''}
        <button type="button" class="vh3d-btn sm" data-act="snapshotPng" title="Tải ảnh PNG mô hình 3D hiện tại">📷</button>
      </div>

      <div class="vh3d-stage" data-role="stage" style="height:${isCssHeight ? cfg.height : (Math.max(260, Number(cfg.height) || 460) + 'px')};">
        <canvas class="vh3d-canvas" data-role="canvas"></canvas>
        <div class="vh3d-fs-float" data-role="fsFloatBar"></div>
        <div class="vh3d-hud-top" data-role="hudTop">
          <span class="vh3d-pill" data-role="hudLeft">Đang tải mô hình 3D...</span>
          <span class="vh3d-pill" data-role="hudRight">—</span>
          <span class="vh3d-pill" data-role="hudWarn" style="display:none;background:rgba(217,119,6,0.92);color:#fff;"></span>
        </div>
        <div class="vh3d-hint">🖱️ Trỏ vào từng Hầm xem tiến độ · Trỏ vào Cont xem chi tiết · Nhấp đúp Hầm để soi riêng · Kéo xoay 360°</div>
        <div class="vh3d-cam-bar">
          <button type="button" data-camtool="ROTATE" class="cam-active" title="Kéo chuột để xoay 360°">🔄 Xoay</button>
          <button type="button" data-camtool="PAN" title="Kéo chuột để dịch chuyển ngang/dọc">✋ Kéo</button>
          <button type="button" data-act="toggleRotate" title="Bật/Tắt tự xoay trình chiếu 360°">🎬 Tự xoay</button>
          <button type="button" data-act="cycleSpeed" style="display:none;" title="Đổi tốc độ xoay">⏩ 1x</button>
          <button type="button" data-act="toggleLabels" title="Ẩn/Hiện thẻ đen tên Hầm & HUD nổi trên khung 3D">🏷️ Ẩn nhãn 3D</button>
          <span class="vh3d-cam-sep"></span>
          <button type="button" data-preset="ISO">🧊 3D</button>
          <button type="button" data-preset="FRONT">📐 Mặt cắt</button>
          <button type="button" data-preset="TOP">👁️ Trên</button>
          <button type="button" data-preset="SIDE">↔️ Mạn</button>
          <button type="button" data-act="zoomIn" title="Phóng to">➕</button>
          <button type="button" data-act="zoomOut" title="Thu nhỏ">➖</button>
          <button type="button" data-preset="ISO" title="Đặt lại góc nhìn">↺</button>
        </div>
      </div>

      <div class="vh3d-legend-bar" data-role="legendBar"></div>
      <div class="vh3d-inspector" data-role="inspector">
        <span style="color:var(--vh-muted);">💡 Rê chuột vào từng Hầm để xem nhanh tiến độ, bấm vào Hầm hoặc Container 3D để ghim chi tiết.</span>
      </div>
      <div class="vh3d-compare-wrap" data-role="compareWrap" style="${cfg.showCompareStrip === false ? 'display:none;' : ''}"></div>
    `;
    host.innerHTML = '';
    host.appendChild(rootEl);

    // Shortcuts DOM
    const $ = (sel) => rootEl.querySelector(sel);
    const elVesselSel = $('[data-role="vesselSelect"]');
    const elProgressBadge = $('[data-role="progressBadge"]');
    const elStatsBadge = $('[data-role="statsBadge"]');
    const elAutoBadge = $('[data-role="autoBadge"]');
    const elBtnAutoSwitch = $('[data-act="toggleAutoSwitch"]');
    const elBtnCards = $('[data-act="toggleCards"]');
    const elBtnFs = $('[data-act="toggleFullscreen"]');
    const elHoldPicker = $('[data-role="holdPicker"]');
    const elBaySel = $('[data-role="baySelect"]');
    const elLayoutSeg = $('[data-role="layoutSeg"]');
    const elZoneSel = $('[data-role="zoneSelect"]');
    const elPodMenu = $('[data-role="podMenu"]');
    const elPodBtnTxt = $('[data-role="podBtnTxt"]');
    const elPodBtn = $('[data-act="togglePodMenu"]');
    const elWtMenu = $('[data-role="wtMenu"]');
    const elWtBtnTxt = $('[data-role="wtBtnTxt"]');
    const elWtBtn = $('[data-act="toggleWtMenu"]');
    const elFsFloat = $('[data-role="fsFloatBar"]');
    const elCbAsc = $('[data-role="cbAsc"]');
    const elWrapAsc = $('[data-role="wrapAsc"]');
    const elCbSepBay = $('[data-role="cbSepBay"]');
    const elCbShowRob = $('[data-role="cbShowRob"]');
    const elCbExtRob = $('[data-role="cbExtRob"]');
    const elWrapExtRob = $('[data-role="wrapExtRob"]');
    const elCbShowImpDone = $('[data-role="cbShowImpDone"]');
    const elCbIncludeNoJob = $('[data-role="cbIncludeNoJob"]');
    const elWrapIncludeNoJob = $('[data-role="wrapIncludeNoJob"]');
    const elTxtIncludeNoJob = $('[data-role="txtIncludeNoJob"]');
    const elStage = $('[data-role="stage"]');
    const elCanvas = $('[data-role="canvas"]');
    const elHudTop = $('[data-role="hudTop"]');
    const elHudLeft = $('[data-role="hudLeft"]');
    const elHudRight = $('[data-role="hudRight"]');
    const elHudWarn = $('[data-role="hudWarn"]');
    const elBtnRotate = $('[data-act="toggleRotate"]');
    const elBtnSpeed = $('[data-act="cycleSpeed"]');
    const elBtnLabels = $('[data-act="toggleLabels"]');
    const elLegendBar = $('[data-role="legendBar"]');
    const elInspector = $('[data-role="inspector"]');
    const elCompareWrap = $('[data-role="compareWrap"]');
    const elSearchCntr = $('[data-role="searchCntr"]');

    // ==================== FETCH SUPABASE ====================
    function sbHeaders() {
      return {
        apikey: cfg.supabaseKey,
        Authorization: `Bearer ${cfg.supabaseKey}`,
        'Cache-Control': 'no-cache'
      };
    }

    async function fetchJson(url, signal) {
      const ctrl = new AbortController();
      const onOuterAbort = () => ctrl.abort();
      if (signal) {
        if (signal.aborted) return null;
        signal.addEventListener('abort', onOuterAbort, { once: true });
      }
      const tid = setTimeout(() => ctrl.abort(), Math.max(4000, Number(cfg.fetchTimeoutMs) || 18000));
      try {
        const res = await fetch(url, { cache: 'no-store', headers: sbHeaders(), signal: ctrl.signal });
        if (!res.ok) return null;
        return await res.json();
      } catch (_) {
        return null;
      } finally {
        clearTimeout(tid);
        if (signal) signal.removeEventListener('abort', onOuterAbort);
      }
    }

    const _w3dFolderCache = new Map();
    const _w3dMissingFileCache = new Map(); // path -> ts (TTL 10 min fallback if list API unavailable)
    const _w3dListInFlight = new Map();

    async function listFolderFiles(folderPrefix, signal) {
      const prefix = String(folderPrefix || '').replace(/^\/+|\/+$/g, '');
      const hit = _w3dFolderCache.get(prefix);
      if (hit && (Date.now() - hit.ts) < 60000) return hit.set;
      if (_w3dListInFlight.has(prefix)) return await _w3dListInFlight.get(prefix);

      const reqP = (async () => {
        try {
          const baseHdrs = sbHeaders();
          const listHdrs = Object.assign({}, baseHdrs, { 'Content-Type': 'application/json' });
          // Trên Supabase mới (sb_publishable_), gửi kèm Authorization Bearer opaque đôi khi bị Storage trả 400 -> bỏ Authorization khi list nếu là sb_publishable_
          if (/^sb_publishable_/i.test(String(cfg.supabaseKey || ''))) {
            delete listHdrs.Authorization;
          }
          const bodyStr = JSON.stringify({ prefix, limit: 100, offset: 0, sortBy: { column: 'name', order: 'asc' } });
          let res = await fetch(`${cfg.supabaseUrl}/storage/v1/object/list/${cfg.bucket}`, {
            method: 'POST', cache: 'no-store', headers: listHdrs, body: bodyStr, signal
          });
          if (!res.ok && !listHdrs.Authorization) {
            res = await fetch(`${cfg.supabaseUrl}/storage/v1/object/list/${cfg.bucket}`, {
              method: 'POST', cache: 'no-store',
              headers: Object.assign({}, baseHdrs, { 'Content-Type': 'application/json' }),
              body: bodyStr, signal
            });
          }
          if (!res.ok) return null;
          const arr = await res.json();
          const set = new Set();
          if (Array.isArray(arr)) {
            for (let i = 0; i < arr.length; i++) {
              if (arr[i] && arr[i].name) set.add(String(arr[i].name));
            }
          }
          _w3dFolderCache.set(prefix, { ts: Date.now(), set });
          return set;
        } catch (_) {
          return null;
        } finally {
          _w3dListInFlight.delete(prefix);
        }
      })();
      _w3dListInFlight.set(prefix, reqP);
      return await reqP;
    }

    function storageUrl(objectPath) {
      return `${cfg.supabaseUrl}/storage/v1/object/${cfg.bucket}/${encodeURI(objectPath)}?v=${Math.floor(Date.now() / 60000)}`;
    }

    function markUserActivity() {
      st.lastInteractionAt = Date.now();
      updateAutoCountdownBadge();
    }

    function updateAutoCountdownBadge() {
      if (!st.autoSwitchEnabled || st.vessels.length <= 1) {
        elAutoBadge.textContent = st.vessels.length <= 1 ? '📌 1 tàu' : '⏸ Auto đổi: TẮT';
        return;
      }
      const remSec = Math.max(0, Math.ceil((autoSwitchMs - (Date.now() - st.lastInteractionAt)) / 1000));
      const mm = String(Math.floor(remSec / 60)).padStart(2, '0');
      const ss = String(remSec % 60).padStart(2, '0');
      elAutoBadge.textContent = `⏱ Đổi tàu sau ${mm}:${ss}`;
    }

    async function fetchPublicJson(url, timeoutMs = 5500) {
      const ctrl = new AbortController();
      const tid = setTimeout(() => ctrl.abort(), Math.max(2000, timeoutMs));
      try {
        const res = await fetch(url, { cache: 'no-store', signal: ctrl.signal });
        if (!res.ok) return null;
        return await res.json();
      } catch (_) {
        return null;
      } finally {
        clearTimeout(tid);
      }
    }

    function isDeletedSessionActive(sid, sessUpdatedAt, delSet, delRecordsMap) {
      const u = String(sid || '').trim().toUpperCase();
      const normU = normCore(u);
      if (!u) return true;
      if (!delSet.has(u) && !delSet.has(normU)) return false;
      const dRec = delRecordsMap[u] || delRecordsMap[normU] || null;
      const delMs = dRec?.deleted_at ? Date.parse(dRec.deleted_at) : 0;
      const sMs = sessUpdatedAt ? Date.parse(sessUpdatedAt) : 0;
      // Nếu bản ghi vessel_sessions mới được tạo lại sau thời điểm xóa (hoặc là bản xóa cũ không có timestamp) -> HIỂN THỊ bình thường!
      if (sMs && (!delMs || sMs > delMs + 5000)) return false;
      return true;
    }

    function matchLiveScheduleRow(dispName, sid, refIso) {
      const rows = st.liveScheduleRows || [];
      if (!rows.length) return null;
      const nDisp = normCore(dispName);
      const nSid = normCore(sid);
      const hit = rows.find(v => {
        const nc = normCore(v.vessel);
        if (!nc || !nDisp) return false;
        if (nc === nDisp) return true;
        if (nc.length >= 5 && nDisp.length >= 5 && (nc.includes(nDisp) || nDisp.includes(nc))) return true;
        if (nc.length >= 5 && nSid.length >= 5 && nSid.includes(nc)) return true;
        return false;
      }) || null;
      if (!hit) return null;
      const etbDt = hit.etb ? parseVnDateTime(hit.etb) : null;
      const refDt = refIso ? parseVnDateTime(refIso) : null;
      const isNear = (!etbDt || !refDt) ? true : (Math.abs(refDt.getTime() - etbDt.getTime()) <= 72 * 3600000);
      return { ...hit, isNear };
    }

    function buildVesselRecord(raw, cmd, liveMatch) {
      const sid = String(raw.session_id || raw.id || '').trim();
      const parsedSid = parseVesselNameFromSessionId(sid);
      const dispName = resolveDisplayVesselName(sid, raw.vessel_name || raw.name);
      const stats = raw.stats_summary || {};
      const dbBerth = normalizeBerthCode(raw.berth || '');
      const isManualBerth = Boolean(stats.berthManualOverride && dbBerth);
      const liveBerth = (liveMatch && liveMatch.berth) ? normalizeBerthCode(liveMatch.berth) : '';
      const effBerth = isManualBerth ? dbBerth : (liveBerth || dbBerth);

      const voyage = normalizeDropdownVoyage(
        raw.voyage
        || stats.scheduleVoyage
        || stats.omVoyageSeq
        || parsedSid.voyage
        || cmd?.vessel_seq
        || (liveMatch?.isNear ? liveMatch.voyage : '')
        || ''
      );

      const scheduledEtb = stats.scheduledEtb || raw.scheduled_etb || (liveMatch?.isNear ? liveMatch.etb : '') || '';
      const etdAt = stats.etdAt || raw.etd_at || (liveMatch?.isNear ? liveMatch.etd : '') || '';
      const dateRef = raw.date_ref || scheduledEtb || stats.autoCreatedAt || etdAt || cmd?.last_sync_at || raw.updated_at || cmd?.updated_at || liveMatch?.etb || '';
      const shortDate = raw.short_date || formatShortVnDate(dateRef);

      const pct = (typeof raw.pct === 'number')
        ? raw.pct
        : ((cmd?.last_stats && typeof cmd.last_stats.pct === 'number') ? cmd.last_stats.pct : null);
      const holdConfig = Array.isArray(raw.holdConfig || raw.hold_config) && (raw.holdConfig || raw.hold_config).length
        ? (raw.holdConfig || raw.hold_config)
        : (Array.isArray(stats.holdConfig) ? stats.holdConfig : []);
      const cranes = Array.isArray(raw.cranes || raw.crane_config) && (raw.cranes || raw.crane_config).length
        ? (raw.cranes || raw.crane_config)
        : (Array.isArray(stats.cranes) ? stats.cranes : []);

      const commVoy = normalizeDropdownVoyage(raw.commercial_voyage || stats.scheduleVoyage || '');
      const vObj = {
        session_id: sid,
        vessel_name: dispName,
        voyage,
        commercial_voyage: (commVoy && commVoy !== voyage) ? commVoy : '',
        short_date: shortDate,
        date_ref: dateRef,
        scheduled_etb: scheduledEtb,
        etd_at: etdAt,
        berth: effBerth,
        beam_m: Number(raw.beam_m) || 27.6,
        length_m: Number(raw.length_m) || 172,
        deck_tier_min: Math.max(60, parseInt(raw.deck_tier_min, 10) || 80),
        hold_max_tier: Math.max(10, parseInt(raw.hold_max_tier || stats.hold_max_tier, 10) || 12),
        holdConfig,
        cranes,
        pct,
        bot_status: raw.bot_status || cmd?.status || 'IDLE',
        last_sync_at: cmd?.last_sync_at || '',
        updated_at: raw.updated_at || ''
      };
      vObj.display_label = formatVesselDropdownLabel(vObj);
      return vObj;
    }

    async function fetchVesselList() {
      if (typeof cfg.dataFetcher === 'function') {
        try {
          const customList = await cfg.dataFetcher({ action: 'list' });
          if (Array.isArray(customList)) {
            st.vessels = customList.map(s => buildVesselRecord(s, null, null)).filter(x => x.session_id);
            renderVesselDropdown();
            return st.vessels;
          }
        } catch (err) {
          emit('error', { scope: 'fetchVesselList', error: err });
          return st.vessels;
        }
      }

      const livePromise = (cfg.syncLiveSchedule !== false && cfg.berthsApiUrl)
        ? fetchPublicJson(`${cfg.berthsApiUrl}?terminal=TAN%20VU&v=${Math.floor(Date.now() / 30000)}`, 5000)
        : Promise.resolve(null);

      const [sessList, cmdList, delDoc, liveApiData] = await Promise.all([
        fetchJson(`${cfg.supabaseUrl}/rest/v1/vessel_sessions?select=session_id,vessel_name,voyage,berth,beam_m,length_m,deck_tier_min,crane_config,hold_config,stats_summary,updated_at&order=updated_at.desc&limit=50`),
        fetchJson(`${cfg.supabaseUrl}/rest/v1/bot_commands?select=session_id,status,vessel_seq,vessel_year,last_stats,last_sync_at,updated_at&order=updated_at.desc&limit=80`),
        fetchJson(storageUrl('_deleted_vessels.json')),
        livePromise
      ]);

      if (liveApiData) {
        const extracted = extractLiveScheduleRows(liveApiData);
        if (extracted.length) st.liveScheduleRows = extracted;
      }

      const delSet = new Set();
      const delRecordsMap = {};
      if (Array.isArray(delDoc)) {
        delDoc.forEach(x => { const u = String(x || '').trim().toUpperCase(); if (u) { delSet.add(u); delSet.add(normCore(u)); } });
      } else if (delDoc && typeof delDoc === 'object') {
        (Array.isArray(delDoc.deleted) ? delDoc.deleted : []).forEach(x => {
          const u = String(x || '').trim().toUpperCase();
          if (u) { delSet.add(u); delSet.add(normCore(u)); }
        });
        const recs = delDoc.records || delDoc.map || {};
        Object.entries(recs).forEach(([k, val]) => {
          const u = String(k || '').trim().toUpperCase();
          if (!u) return;
          delSet.add(u); delSet.add(normCore(u));
          delRecordsMap[u] = val;
          delRecordsMap[normCore(u)] = val;
        });
      }

      const cmdMap = new Map();
      (Array.isArray(cmdList) ? cmdList : []).forEach(c => {
        if (c && c.session_id && !cmdMap.has(c.session_id)) cmdMap.set(c.session_id, c);
      });

      const out = [];
      const seenIds = new Set();
      const seenCallKeys = new Set();

      (Array.isArray(sessList) ? sessList : []).forEach(s => {
        const sid = String(s.session_id || '').trim();
        if (!sid || seenIds.has(sid) || isDeletedSessionActive(sid, s.updated_at, delSet, delRecordsMap)) return;
        const cmd = cmdMap.get(sid) || null;
        const dispName = resolveDisplayVesselName(sid, s.vessel_name);
        const refIso = s.stats_summary?.scheduledEtb || s.updated_at || cmd?.last_sync_at || cmd?.updated_at || '';
        const liveMatch = matchLiveScheduleRow(dispName, sid, refIso);
        const rec = buildVesselRecord(s, cmd, liveMatch);
        const coreName = normCore(rec.vessel_name);
        const callKey = coreName ? `${coreName}|${rec.voyage || ''}|${rec.short_date || ''}` : sid;
        if (seenCallKeys.has(callKey)) return;

        seenIds.add(sid);
        seenCallKeys.add(callKey);
        out.push(rec);
      });

      out.sort((a, b) => {
        const ra = a.bot_status === 'RUNNING' ? 0 : 1;
        const rb = b.bot_status === 'RUNNING' ? 0 : 1;
        if (ra !== rb) return ra - rb;
        const ta = Date.parse(a.updated_at || '') || 0;
        const tb = Date.parse(b.updated_at || '') || 0;
        if (tb !== ta) return tb - ta;
        return String(a.berth || 'ZZZ').localeCompare(String(b.berth || 'ZZZ'));
      });

      st.vessels = out;
      renderVesselDropdown();
      return out;
    }

    function renderVesselDropdown() {
      const prevSid = st.currentVessel?.session_id || '';
      if (!st.vessels.length) {
        elVesselSel.innerHTML = '<option value="">-- Chưa có tàu trên Cloud --</option>';
        return;
      }
      elVesselSel.innerHTML = st.vessels.map(v => {
        const lbl = formatVesselDropdownLabel(v);
        v.display_label = lbl;
        return `<option value="${escHtml(v.session_id)}">${escHtml(lbl)}</option>`;
      }).join('');
      if (prevSid && st.vessels.some(v => v.session_id === prevSid)) {
        elVesselSel.value = prevSid;
      }
    }

    function syncCurrentVesselOptionText() {
      const v = st.currentVessel;
      if (!v || !elVesselSel) return;
      const opt = Array.from(elVesselSel.options).find(o => o.value === v.session_id);
      const lbl = formatVesselDropdownLabel(v);
      v.display_label = lbl;
      if (opt) opt.textContent = lbl;
    }

    function normalizeRawFiles(input) {
      const f = input || {};
      const pickArr = (x) => Array.isArray(x) ? x : (Array.isArray(x?.rows) ? x.rows : []);
      const ascSrc = Array.isArray(f.asc)
        ? f.asc
        : (Array.isArray(f.preStowage)
            ? f.preStowage
            : (Array.isArray(f.preStowagePlan) ? f.preStowagePlan : pickArr(f.edi)));
      const rawTent = pickArr(f.tentative);
      const rawRes = pickArr(f.reserved);
      const tentArr = (rawTent.length ? rawTent : rawRes).filter(r => r && !r.cancel);
      return {
        jobs: pickArr(f.jobs),
        sbp: pickArr(f.sbp),
        asc: ascSrc,
        final: pickArr(f.final),
        tentative: tentArr,
        yardPositions: pickArr(f.yardPositions || f.yard_positions)
      };
    }

    async function loadVesselByIndex(idx, keepCamera, forceBypassCache) {
      if (!st.vessels.length) return;
      const safeIdx = ((idx % st.vessels.length) + st.vessels.length) % st.vessels.length;
      const v = st.vessels[safeIdx];
      const seq = ++st.loadSeq;

      if (st.activeAbort) {
        try { st.activeAbort.abort(); } catch (_) {}
      }
      const abortCtrl = new AbortController();
      st.activeAbort = abortCtrl;

      st.currentIdx = safeIdx;
      st.currentVessel = v;
      st.podFilter.clear();
      elVesselSel.value = v.session_id;

      const cacheHit = !forceBypassCache ? st.vesselCache.get(v.session_id) : null;
      const ttl = Math.max(0, Number(cfg.cacheTtlMs) || 45000);
      let loadedFiles = null;

      if (cacheHit && (Date.now() - cacheHit.ts) <= ttl) {
        loadedFiles = cacheHit.files;
      } else {
        elProgressBadge.textContent = '⏳ Đang tải 3D...';
        try {
          if (typeof cfg.dataFetcher === 'function') {
            const customRes = await cfg.dataFetcher({ action: 'vessel', sessionId: v.session_id, vessel: v, signal: abortCtrl.signal });
            loadedFiles = normalizeRawFiles(customRes);
          } else {
            const sig = abortCtrl.signal;
            const fSet = await listFolderFiles(v.session_id, sig);
            const maybeFetch = async (fname) => {
              const objPath = `${v.session_id}/${fname}`;
              if (fSet) {
                if (!fSet.has(fname)) return null;
              } else {
                const missTs = _w3dMissingFileCache.get(objPath);
                if (missTs && (Date.now() - missTs) < 600000) return null;
              }
              const data = await fetchJson(storageUrl(objPath), sig);
              if (data === null && !fSet) _w3dMissingFileCache.set(objPath, Date.now());
              return data;
            };
            const [jobsDoc, sbpDoc, ediDoc, finalDoc, tentDoc, resDoc, ypDoc] = await Promise.all([
              maybeFetch('jobs.json'),
              maybeFetch('sbp.json'),
              maybeFetch('edi_stowage.json'),
              maybeFetch('final.json'),
              maybeFetch('tentative.json'),
              maybeFetch('reserved.json'),
              maybeFetch('yard_positions.json')
            ]);
            const tentRows = Array.isArray(tentDoc?.rows) && tentDoc.rows.length
              ? tentDoc.rows
              : (Array.isArray(resDoc?.rows) ? resDoc.rows : []);
            loadedFiles = {
              jobs: Array.isArray(jobsDoc?.rows) ? jobsDoc.rows : [],
              sbp: Array.isArray(sbpDoc?.rows) ? sbpDoc.rows : [],
              asc: Array.isArray(ediDoc?.preStowage)
                ? ediDoc.preStowage
                : (Array.isArray(ediDoc?.preStowagePlan) ? ediDoc.preStowagePlan : (Array.isArray(ediDoc?.rows) ? ediDoc.rows : [])),
              final: Array.isArray(finalDoc?.rows) ? finalDoc.rows : [],
              tentative: tentRows.filter(r => r && !r.cancel),
              yardPositions: Array.isArray(ypDoc?.rows) ? ypDoc.rows : (Array.isArray(ypDoc) ? ypDoc : [])
            };
          }
        } catch (err) {
          if (seq !== st.loadSeq || st.destroyed) return;
          elProgressBadge.textContent = '⚠️ Lỗi tải dữ liệu';
          emit('error', { scope: 'loadVessel', sessionId: v.session_id, error: err });
          return;
        }
        if (seq !== st.loadSeq || st.destroyed) return;
        st.vesselCache.set(v.session_id, { ts: Date.now(), files: loadedFiles });
      }

      if (seq !== st.loadSeq || st.destroyed) return;
      st.rawFiles = loadedFiles;

      if (!keepCamera) {
        st.selectedHolds = [];
        st.bayFilter = 'ALL';
        st.selectedBlockId = null;
        st.hoveredBlockId = null;
        st.selectedHoldNo = null;
        st.hoveredHoldNo = null;
        st.camAnim = null;
        st.velYaw = 0; st.velPitch = 0; st.velPanX = 0; st.velPanY = 0;
        st.panX = 0;
        st.panY = 0;
        st.zoom = 1.0;
      }
      buildModelAndRender();
      emit('vesselChange', v);
    }

    // ==================== DỰNG MÔ HÌNH 3D ĐỒNG BỘ 100% INDEX.HTML ====================
    function buildModelAndRender() {
      const v = st.currentVessel;
      if (!v || !st.rawFiles) return;

      const effDeckMin = Math.max(60, Number(v.deck_tier_min) || 80);
      const cfgHoldMaxRaw = Math.max(10, Number(v.hold_max_tier) || 12);
      const maxRowAllowed = getMaxPlausibleRow(v.beam_m);
      const { jobs, sbp, asc, final, tentative, yardPositions = [] } = st.rawFiles;

      // 1. Xây dựng bản đồ metadata (POD, trọng lượng, kích cỡ, vị trí bãi, cảng chuyển) + ghi đè vị trí bãi đảo chuyển (Ô 6)
      const metaMap = new Map();
      const cancelledSet = new Set();
      final.forEach(f => {
        const k = normCore(f.cntr);
        if (!k) return;
        if (f.cancel) cancelledSet.add(k);
        metaMap.set(k, {
          pod: String(f.pod || '').trim().toUpperCase(),
          weight: Number(f.weight) || 0,
          size: f.size || '',
          iso: f.iso || '',
          yardPos: f.yard_pos || '---',
          transferPort: String(f.transfer_port || 'TV').trim().toUpperCase(),
          isOffDock: Boolean(f.is_off_dock),
          ship_pos: f.ship_pos || '',
          inst: f.note || '',
          yardStatus: f.yard_status || ''
        });
      });
      tentative.forEach(t => {
        const k = normCore(t.cntr);
        if (!k) return;
        const prev = metaMap.get(k) || {};
        metaMap.set(k, {
          pod: prev.pod || String(t.pod || '').trim().toUpperCase(),
          weight: prev.weight || Number(t.weight) || 0,
          size: prev.size || t.size || '',
          iso: prev.iso || t.iso || '',
          yardPos: (prev.yardPos && prev.yardPos !== '---') ? prev.yardPos : (t.yard_pos || '---'),
          transferPort: prev.transferPort || String(t.transfer_port || 'TV').trim().toUpperCase(),
          isOffDock: prev.isOffDock || Boolean(t.is_off_dock),
          ship_pos: prev.ship_pos || t.ship_pos || t.designated_pos || '',
          inst: prev.inst || t.stowage_inst || t.note || '',
          yardStatus: prev.yardStatus || t.yard_status || ''
        });
      });
      asc.forEach(a => {
        const k = normCore(a.cntr);
        if (!k) return;
        const prev = metaMap.get(k) || {};
        metaMap.set(k, {
          pod: prev.pod || String(a.pod || '').trim().toUpperCase(),
          weight: prev.weight || Number(a.weight) || 0,
          size: prev.size || (String(a.iso || '').startsWith('2') ? '20DC' : '40HC'),
          iso: prev.iso || a.iso || '',
          yardPos: prev.yardPos || '---',
          transferPort: prev.transferPort || 'TV',
          isOffDock: Boolean(prev.isOffDock),
          ship_pos: a.pos || prev.ship_pos || '',
          inst: prev.inst || a.inst || a.note || '',
          yardStatus: prev.yardStatus || ''
        });
      });

      // Ghi đè vị trí bãi thực tế mới nhất từ yard_positions.json (Ô 6)
      (yardPositions || []).forEach(yp => {
        const k = normCore(yp?.cntr || yp?.container_no || yp?.id);
        const posVal = String(yp?.yard_pos || yp?.pos || yp?.yardPos || '').trim().toUpperCase();
        if (!k || !posVal) return;
        const prev = metaMap.get(k) || {};
        metaMap.set(k, { ...prev, yardPos: posVal });
      });

      // 2. Thu thập Job Nhập & Xuất + phát hiện tất cả Bay
      const allBayNums = [];
      const impJobsAll = [];
      const expJobsByCntr = new Map();
      let vesselTotalJobs = 0, vesselDoneJobs = 0;

      jobs.forEach(j => {
        const k = normCore(j.cntr);
        if (!k) return;
        const isExp = /exp|xuất/i.test(j.io || '') || /xếp\s*tàu/i.test(j.job_type || '');
        const status = String(j.status || 'B').trim().toUpperCase();
        vesselTotalJobs++;
        if (status === 'C') vesselDoneJobs++;
        const p = parsePos6(j.pos, effDeckMin);
        if (p) allBayNums.push(p.bayNum);
        if (isExp) {
          expJobsByCntr.set(k, { ...j, norm: k, status, p });
        } else {
          impJobsAll.push({ ...j, norm: k, status, p });
        }
      });
      sbp.forEach(s => { const p = parsePos6(s.pos, effDeckMin); if (p) allBayNums.push(p.bayNum); });
      asc.forEach(a => { const p = parsePos6(a.pos, effDeckMin); if (p) allBayNums.push(p.bayNum); });

      // 3. Xây danh sách Export Pool hợp nhất (Job Xuất + quản lý cont NO_JOB giống index.html v2.63.5)
      const exportPool = [];
      const seenExp = new Set();
      expJobsByCntr.forEach((j, k) => {
        seenExp.add(k);
        const m = metaMap.get(k) || {};
        exportPool.push({
          cntr: j.cntr, norm: k,
          actualPos: j.status === 'C' ? (j.pos || m.ship_pos || '') : '',
          plannedPos: m.ship_pos || j.pos || '',
          jobStatus: j.status,
          pod: String(j.pod || m.pod || '---').trim().toUpperCase(),
          weight: m.weight || 0,
          size: j.size || m.size || '40HC',
          iso: j.iso || m.iso || '',
          crane: j.crane || '',
          yardPos: m.yardPos || '---',
          transferPort: m.transferPort || 'TV',
          isOffDock: Boolean(m.isOffDock),
          inst: m.inst || '',
          yardStatus: m.yardStatus || ''
        });
      });

      // Thu thập các container Xuất có trong Tentative / Final / ASC nhưng chưa bắn Job OM (NO_JOB)
      const noJobList = [];
      const seenNoJob = new Set();
      const pushNoJob = (rawCntr, srcMeta) => {
        const k = normCore(rawCntr);
        if (!k || seenExp.has(k) || cancelledSet.has(k) || seenNoJob.has(k)) return;
        seenNoJob.add(k);
        const m = metaMap.get(k) || {};
        noJobList.push({
          cntr: String(rawCntr || '').trim().toUpperCase(),
          norm: k,
          actualPos: '',
          plannedPos: m.ship_pos || srcMeta?.pos || srcMeta?.ship_pos || '',
          jobStatus: 'NO_JOB',
          pod: String(m.pod || srcMeta?.pod || '---').trim().toUpperCase(),
          weight: Number(m.weight || srcMeta?.weight) || 0,
          size: m.size || srcMeta?.size || (String(m.iso || srcMeta?.iso || '').startsWith('2') ? '20DC' : '40HC'),
          iso: m.iso || srcMeta?.iso || '',
          crane: '',
          yardPos: m.yardPos || srcMeta?.yard_pos || '---',
          transferPort: m.transferPort || srcMeta?.transfer_port || 'TV',
          isOffDock: Boolean(m.isOffDock || srcMeta?.is_off_dock),
          inst: m.inst || srcMeta?.inst || srcMeta?.note || '',
          yardStatus: m.yardStatus || ''
        });
      };
      tentative.forEach(t => pushNoJob(t.cntr, t));
      final.forEach(f => { if (!f.cancel) pushNoJob(f.cntr, f); });
      asc.forEach(a => { if (a.cntr && !isExplicitRob(a)) pushNoJob(a.cntr, a); });
      st.noJobCount = noJobList.length;

      if (st.includeNoJob && noJobList.length) {
        noJobList.forEach(nj => {
          exportPool.push(nj);
          const p = parsePos6(nj.plannedPos, effDeckMin);
          if (p) allBayNums.push(p.bayNum);
        });
      }

      // Quy tắc liên tục Tier Hầm & Boong (chặn 100% số niêm chì T18/T20/T22)
      const holdTierCounts = {};
      const deckTierCounts = {};
      const probeTierPt = (posStr) => {
        const p = parsePos6(posStr, effDeckMin);
        if (!p || !isValidVesselPos(p, 18, effDeckMin, maxRowAllowed)) return;
        if (p.tierNum < effDeckMin) holdTierCounts[p.tierNum] = (holdTierCounts[p.tierNum] || 0) + 1;
        else deckTierCounts[p.tierNum] = (deckTierCounts[p.tierNum] || 0) + 1;
      };
      exportPool.forEach(c => probeTierPt(c.actualPos || c.plannedPos));
      asc.forEach(a => probeTierPt(a.pos));
      sbp.forEach(s => probeTierPt(s.pos));
      impJobsAll.forEach(j => probeTierPt(j.pos));

      let validHoldCeil = Math.max(10, cfgHoldMaxRaw);
      for (let t = validHoldCeil + 2; t <= 18; t += 2) {
        if ((holdTierCounts[t] || 0) > 0 && (holdTierCounts[t - 2] || 0) > 0) validHoldCeil = t;
        else break;
      }
      const maxHoldTierAllowed = validHoldCeil % 2 === 0 ? validHoldCeil : validHoldCeil + 1;
      const presentDeckTiers = Object.keys(deckTierCounts).map(Number).sort((a, b) => a - b);
      let maxDeckTierAllowed = 98;
      if (presentDeckTiers.length) {
        let topValidDeck = presentDeckTiers[0];
        for (let i = 1; i < presentDeckTiers.length; i++) {
          if (presentDeckTiers[i] - topValidDeck <= 4) topValidDeck = presentDeckTiers[i];
          else break;
        }
        maxDeckTierAllowed = Math.max(effDeckMin + 8, topValidDeck);
      }

      // 4. Xác định cấu trúc Hầm (từ vessel_sessions.hold_config hoặc tự chia 2 lẻ + 1 chẵn)
      let allHolds = (v.holdConfig && v.holdConfig.length)
        ? v.holdConfig.map((h, i) => ({
            hold: Number(h.hold) || (i + 1),
            label: h.label || `HOLD ${String(Number(h.hold) || (i + 1)).padStart(2, '0')}`,
            bays: (h.bays || []).map(b => String(b).padStart(2, '0'))
          }))
        : autoBuildHoldsFromBays(allBayNums);
      st.allHolds = allHolds;

      if (!st.selectedHolds.length || !st.selectedHolds.some(hn => allHolds.some(h => h.hold === hn))) {
        st.selectedHolds = allHolds.map(h => h.hold);
      } else {
        st.selectedHolds = st.selectedHolds.filter(hn => allHolds.some(h => h.hold === hn));
      }

      // Danh sách cẩu phụ trách từng Hầm (từ vessel_sessions.crane_config hoặc suy từ jobs.crane)
      const activeCranes = (v.cranes || []).filter(c => c && c.active);
      const inferredCranesByHold = new Map();
      allHolds.forEach(h => {
        const owners = activeCranes.filter(c => (c.holds || []).includes(h.hold)).map(c => c.id);
        if (owners.length) {
          inferredCranesByHold.set(h.hold, owners);
        } else {
          const bSet = new Set(h.bays || []);
          const cFreq = {};
          jobs.forEach(j => {
            if (!j.crane) return;
            const p = parsePos6(j.pos, effDeckMin);
            if (p && bSet.has(p.bay)) cFreq[j.crane] = (cFreq[j.crane] || 0) + 1;
          });
          const top = Object.entries(cFreq).sort((a, b) => b[1] - a[1]).slice(0, 2).map(x => x[0]);
          inferredCranesByHold.set(h.hold, top);
        }
      });

      // 5. Tính nhanh tiến độ tất cả các Hầm cho thanh checkbox chọn Hầm
      const impMergedAll = new Map();
      const isLocalDisch = val => /^(VNTVP|VNHPH|HPH|TV)$/i.test(val || '');
      sbp.forEach(s => {
        const k = normCore(s.cntr);
        const p = parsePos6(s.pos, effDeckMin);
        if (!k || !p || !isValidVesselPos(p, maxHoldTierAllowed, effDeckMin, maxRowAllowed)) return;
        impMergedAll.set(k, {
          cntr: s.cntr, p, status: 'B', pol: '', pod: isLocalDisch(s.pod) ? s.pod : 'VNTVP',
          weight: Number(s.weight) || 0,
          size: s.size || (String(s.iso || '').startsWith('2') || (p.bayNum % 2 === 1) ? '20DC' : '40HC'),
          iso: s.iso || '', crane: ''
        });
      });
      impJobsAll.forEach(j => {
        const p = j.p;
        if (!p || !isValidVesselPos(p, maxHoldTierAllowed, effDeckMin, maxRowAllowed)) return;
        const prev = impMergedAll.get(j.norm);
        const isoVal = j.iso || (prev ? prev.iso : '');
        const szVal = j.size || (prev ? prev.size : (String(isoVal).startsWith('2') || (p.bayNum % 2 === 1) ? '20DC' : '40HC'));
        let polVal = j.pol || (prev ? prev.pol : '');
        let podVal = j.pod || (prev ? prev.pod : 'VNTVP');
        if (!isLocalDisch(podVal)) {
          if (!polVal && podVal) polVal = podVal;
          podVal = isLocalDisch(j.fpod) ? j.fpod : 'VNTVP';
        }
        impMergedAll.set(j.norm, {
          cntr: j.cntr, p, status: j.status || (prev ? prev.status : 'B'),
          pol: polVal, pod: podVal, weight: prev ? prev.weight : 0,
          size: szVal, iso: isoVal, crane: j.crane || ''
        });
      });
      const impAllList = Array.from(impMergedAll.values());

      st.holdSummaryList = allHolds.map(h => {
        const baySet = new Set(h.bays || []);
        const expInH = exportPool.filter(c => {
          const p = parsePos6(c.actualPos || c.plannedPos, effDeckMin);
          return p && baySet.has(p.bay) && isValidVesselPos(p, maxHoldTierAllowed, effDeckMin, maxRowAllowed);
        });
        const expDone = expInH.filter(c => c.jobStatus === 'C').length;
        const expPct = expInH.length ? Math.round((expDone / expInH.length) * 100) : 0;

        const impInH = impAllList.filter(j => baySet.has(j.p.bay));
        const impDone = impInH.filter(j => j.status === 'C').length;
        const impRem = impInH.length - impDone;
        const impPct = impInH.length ? Math.round((impDone / impInH.length) * 100) : 0;
        const owners = inferredCranesByHold.get(h.hold) || [];

        return {
          hold: h.hold, label: h.label, bays: h.bays || [], owners,
          expTotal: expInH.length, expDone, expRem: expInH.length - expDone, expPct,
          impTotal: impInH.length, impDone, impRem, impPct,
          totalAll: impInH.length + expInH.length,
          doneAll: impDone + expDone,
          remAll: impRem + (expInH.length - expDone)
        };
      });

      // 6. Dựng dữ liệu chi tiết từng Hầm đang chọn (đồng bộ thuật toán Hold3DEngine.buildMultiHoldModel)
      const chosenHolds = st.selectedHolds
        .map(hn => allHolds.find(h => h.hold === hn))
        .filter(Boolean)
        .sort((a, b) => a.hold - b.hold);

      const cargoMode = st.cargoMode || 'MIXED';
      const bayFilter = st.bayFilter || 'ALL';
      const zoneFilter = st.zoneFilter || 'ALL';
      const showAscPlanned = st.showAscPlanned !== false;
      const separateBays = Boolean(st.separateBays);
      const showRob = Boolean(st.showRob);
      const extendedRob = Boolean(st.extendedRob);
      const showDischargedImp = Boolean(st.showDischargedImp);
      const multiLayout = chosenHolds.length > 1 ? (st.multiLayout || 'ALONG_SHIP') : 'SINGLE';

      const invalidPosBlocks = [];
      const perHoldRaw = chosenHolds.map(h => {
        const holdBays = [...(h.bays || [])].sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
        const baySet = new Set(holdBays);
        const rawSlotRecords = new Map();

        const acceptPos = (p, cntr) => {
          if (!p || !baySet.has(p.bay)) return false;
          const okBase = isValidVesselPos(p, maxHoldTierAllowed, effDeckMin, maxRowAllowed);
          const okDeckTop = p.tierNum < effDeckMin || p.tierNum <= maxDeckTierAllowed;
          if (!okBase || !okDeckTop) {
            invalidPosBlocks.push({ cntr: cntr || '---', pos: p.raw, holdNo: h.hold });
            return false;
          }
          return true;
        };

        const loadedExportMap = new Map();
        exportPool.filter(c => c.jobStatus === 'C').forEach(c => {
          const p = parsePos6(c.actualPos || c.plannedPos, effDeckMin);
          if (!acceptPos(p)) return;
          const key = `${p.bay}_${p.row}_${p.tier}`;
          loadedExportMap.set(key, {
            p, key,
            rec: {
              id: `H${h.hold}_EXP_C_${c.cntr}_${key}`,
              holdNo: h.hold, holdLabel: h.label,
              kind: 'LOADED_EXPORT',
              bay: p.bay, row: p.row, tier: p.tier, tierNum: p.tierNum, pos: p.raw,
              cntr: c.cntr, pod: c.pod || '---', weight: Number(c.weight) || 0,
              size: c.size || '40HC', iso: c.iso || '', crane: c.crane || '',
              yardPos: c.yardPos || '---', transferPort: c.transferPort || 'TV', isOffDock: Boolean(c.isOffDock),
              jobStatus: 'C', inst: c.inst || ''
            }
          });
        });

        const plannedExportMap = new Map();
        exportPool.filter(c => c.jobStatus !== 'C' && c.plannedPos).forEach(c => {
          const p = parsePos6(c.plannedPos, effDeckMin);
          if (!acceptPos(p)) return;
          const key = `${p.bay}_${p.row}_${p.tier}`;
          if (loadedExportMap.has(key) || plannedExportMap.has(key)) return;
          const expRob = isExplicitRob(c);
          plannedExportMap.set(key, {
            p, key,
            rec: {
              id: `H${h.hold}_${expRob ? 'ROB_EXP' : 'ASC'}_${c.cntr}_${key}`,
              holdNo: h.hold, holdLabel: h.label,
              kind: expRob ? 'ROB_INFERRED' : 'PLANNED_ASC',
              isExplicitRob: expRob,
              bay: p.bay, row: p.row, tier: p.tier, tierNum: p.tierNum, pos: p.raw,
              cntr: c.cntr, pod: c.pod || '---', weight: Number(c.weight) || 0,
              size: c.size || '40HC', iso: c.iso || '', crane: c.crane || '',
              yardPos: c.yardPos || '---', transferPort: c.transferPort || 'TV', isOffDock: Boolean(c.isOffDock),
              jobStatus: c.jobStatus || 'B', inst: c.inst || ''
            }
          });
        });

        // Bổ sung vị trí dự kiến thuần từ file .ASC (chặn vẽ lại bóng ASC của cont NO_JOB đang được trừ ra)
        asc.forEach(ps => {
          const psNorm = normCore(ps.cntr);
          if (psNorm && (seenExp.has(psNorm) || cancelledSet.has(psNorm) || (!st.includeNoJob && seenNoJob.has(psNorm)))) return;
          const p = parsePos6(ps.pos, effDeckMin);
          if (!acceptPos(p)) return;
          const key = `${p.bay}_${p.row}_${p.tier}`;
          if (loadedExportMap.has(key) || plannedExportMap.has(key)) return;
          const expRob = isExplicitRob(ps);
          const m = psNorm ? (metaMap.get(psNorm) || {}) : {};
          plannedExportMap.set(key, {
            p, key,
            rec: {
              id: `H${h.hold}_${expRob ? 'ROB_ASC' : 'ASC_RAW'}_${ps.cntr || key}_${key}`,
              holdNo: h.hold, holdLabel: h.label,
              kind: expRob ? 'ROB_INFERRED' : 'PLANNED_ASC',
              isExplicitRob: expRob,
              bay: p.bay, row: p.row, tier: p.tier, tierNum: p.tierNum, pos: p.raw,
              cntr: ps.cntr || '', pod: String(m.pod || ps.pod || '---').toUpperCase(),
              weight: Number(m.weight || ps.weight) || 0,
              size: m.size || (String(ps.iso || '').startsWith('2') ? '20DC' : '40HC'), iso: ps.iso || '',
              crane: '', yardPos: m.yardPos || '---', transferPort: m.transferPort || 'TV', isOffDock: Boolean(m.isOffDock),
              jobStatus: 'ASC', inst: ps.inst || ''
            }
          });
        });

        const impByCntr = new Map();
        impAllList.forEach(imp => {
          if (baySet.has(imp.p.bay)) impByCntr.set(imp.cntr, imp);
        });

        const makeImportRec = (imp, key) => ({
          id: `H${h.hold}_IMP_${imp.cntr}_${key}`,
          holdNo: h.hold, holdLabel: h.label,
          kind: 'IMPORT',
          discharged: imp.status === 'C',
          bay: imp.p.bay, row: imp.p.row, tier: imp.p.tier, tierNum: imp.p.tierNum, pos: imp.p.raw,
          cntr: imp.cntr, pol: imp.pol || '', pod: imp.pod || 'VNTVP', weight: imp.weight || 0,
          size: imp.size || '40HC', iso: imp.iso || '', crane: imp.crane || '',
          yardPos: imp.status === 'C' ? 'Đã dỡ (C)' : 'Trên tàu (Nhập)',
          transferPort: 'IMPORT', isOffDock: false,
          jobStatus: imp.status, inst: '', waitingExports: []
        });

        const getBlockingRecords = (bay, row, tier) => {
          const hits = [];
          const kExact = `${bay}_${row}_${tier}`;
          if (rawSlotRecords.has(kExact)) hits.push(rawSlotRecords.get(kExact));
          const role = getBayRole(bay, holdBays);
          if (role.kind === '40') {
            if (rawSlotRecords.has(`${role.foreBay}_${row}_${tier}`)) hits.push(rawSlotRecords.get(`${role.foreBay}_${row}_${tier}`));
            if (rawSlotRecords.has(`${role.aftBay}_${row}_${tier}`)) hits.push(rawSlotRecords.get(`${role.aftBay}_${row}_${tier}`));
          } else {
            if (rawSlotRecords.has(`${role.evenBay}_${row}_${tier}`)) hits.push(rawSlotRecords.get(`${role.evenBay}_${row}_${tier}`));
          }
          return hits;
        };

        const dischargedImpBySlot = new Map();
        impByCntr.forEach(imp => {
          if (imp.status === 'C') dischargedImpBySlot.set(`${imp.p.bay}_${imp.p.row}_${imp.p.tier}`, imp);
        });

        let waitingExpCount = 0;

        if (cargoMode === 'IMPORT_ONLY') {
          impByCntr.forEach(imp => {
            if (imp.status === 'C' && !showDischargedImp) return;
            const key = `${imp.p.bay}_${imp.p.row}_${imp.p.tier}`;
            if (!rawSlotRecords.has(key)) rawSlotRecords.set(key, makeImportRec(imp, key));
          });
        } else if (cargoMode === 'EXPORT_ONLY') {
          loadedExportMap.forEach(({ key, rec }) => { rawSlotRecords.set(key, rec); });
          plannedExportMap.forEach(({ key, rec }) => { if (!rawSlotRecords.has(key)) rawSlotRecords.set(key, rec); });
        } else {
          loadedExportMap.forEach(({ key, rec }) => { rawSlotRecords.set(key, rec); });
          impByCntr.forEach(imp => {
            if (imp.status === 'C') return;
            const key = `${imp.p.bay}_${imp.p.row}_${imp.p.tier}`;
            if (!rawSlotRecords.has(key)) rawSlotRecords.set(key, makeImportRec(imp, key));
          });
          plannedExportMap.forEach(({ p, key, rec }) => {
            const blockers = getBlockingRecords(p.bay, p.row, p.tier);
            if (blockers.length === 0) {
              const prevImp = dischargedImpBySlot.get(key);
              rawSlotRecords.set(key, prevImp ? { ...rec, replacedImport: prevImp.cntr } : rec);
            } else {
              const impBlockers = blockers.filter(b => b.kind === 'IMPORT' && !b.discharged);
              if (impBlockers.length > 0) {
                waitingExpCount++;
                impBlockers.forEach(ib => {
                  ib.waitingExports.push({ cntr: rec.cntr, pod: rec.pod, weight: rec.weight, pos: rec.pos });
                });
              }
            }
          });
          if (showDischargedImp) {
            impByCntr.forEach(imp => {
              if (imp.status !== 'C') return;
              const blockers = getBlockingRecords(imp.p.bay, imp.p.row, imp.p.tier);
              if (blockers.length === 0) {
                const key = `${imp.p.bay}_${imp.p.row}_${imp.p.tier}`;
                rawSlotRecords.set(key, makeImportRec(imp, key));
              }
            });
          }
        }

        // Thu thập đáy hầm chữ V & tầng boong nhỏ nhất
        const hullPairMinTier = {};
        let holdDeckMinTier = Infinity;
        const recordHullPt = (pt) => {
          if (!pt) return;
          if (pt.tierNum >= effDeckMin) {
            if (pt.tierNum < holdDeckMinTier) holdDeckMinTier = pt.tierNum;
            return;
          }
          const rn = parseInt(pt.row, 10);
          const pIdx = rn === 0 ? 0 : Math.ceil(rn / 2);
          if (hullPairMinTier[pIdx] === undefined || pt.tierNum < hullPairMinTier[pIdx]) hullPairMinTier[pIdx] = pt.tierNum;
        };
        loadedExportMap.forEach(({ p }) => recordHullPt(p));
        plannedExportMap.forEach(({ p }) => recordHullPt(p));
        impByCntr.forEach(imp => recordHullPt(imp.p));
        const hasActualDeckTier = isFinite(holdDeckMinTier);
        if (!hasActualDeckTier) holdDeckMinTier = effDeckMin;

        // Suy đoán ROB (đỡ chân tầng dưới + đối xứng Trái/Phải không cản trở dỡ/mở nắp hầm)
        if (showRob) {
          const arrivalImpSlotSet = new Set();
          const arrivalImpByColZone = new Map();
          const plannedExpByColZone = new Map();
          const underDeckWorkPanels = new Set();
          const maxHoldRowInHold = Math.max(0, ...Object.keys(hullPairMinTier).map(pIdx => Number(pIdx) * 2));
          const getHatchPanel = (rowStr) => {
            if (maxHoldRowInHold < 8) return 'ALL';
            const rn = parseInt(rowStr, 10);
            if (rn === 0 || rn === 1 || rn === 2) return 'CENTER';
            return (rn % 2 === 0) ? 'PORT' : 'STBD';
          };
          const recordColMin = (mapObj, bayStr, rowStr, tierNum) => {
            const blkKey = getBayRole(bayStr, holdBays).blkKey;
            const ck = `${blkKey}_${rowStr}_${tierNum >= effDeckMin ? 'D' : 'H'}`;
            const prev = mapObj.get(ck);
            if (prev === undefined || tierNum < prev) mapObj.set(ck, tierNum);
          };
          impByCntr.forEach(imp => {
            if (!imp.p) return;
            arrivalImpSlotSet.add(`${imp.p.bay}_${imp.p.row}_${imp.p.tier}`);
            recordColMin(arrivalImpByColZone, imp.p.bay, imp.p.row, imp.p.tierNum);
            if (imp.p.tierNum < effDeckMin) underDeckWorkPanels.add(`${getBayRole(imp.p.bay, holdBays).blkKey}_${getHatchPanel(imp.p.row)}`);
          });
          loadedExportMap.forEach(({ p }) => {
            if (p && p.tierNum < effDeckMin) underDeckWorkPanels.add(`${getBayRole(p.bay, holdBays).blkKey}_${getHatchPanel(p.row)}`);
          });
          plannedExportMap.forEach(({ p }) => {
            if (!p) return;
            recordColMin(plannedExpByColZone, p.bay, p.row, p.tierNum);
            if (p.tierNum < effDeckMin) underDeckWorkPanels.add(`${getBayRole(p.bay, holdBays).blkKey}_${getHatchPanel(p.row)}`);
          });

          const hasAnyPhys = (bayStr, rowStr, tierNum) => {
            const k = `${bayStr}_${rowStr}_${String(tierNum).padStart(2, '0')}`;
            return rawSlotRecords.has(k) || arrivalImpSlotSet.has(k) || dischargedImpBySlot.has(k) || plannedExportMap.has(k) || loadedExportMap.has(k);
          };
          const isOccupied = (bayStr, rowStr, tierNum) => {
            if (hasAnyPhys(bayStr, rowStr, tierNum)) return true;
            const rRole = getBayRole(bayStr, holdBays);
            if (rRole.kind === '40') return hasAnyPhys(rRole.foreBay, rowStr, tierNum) || hasAnyPhys(rRole.aftBay, rowStr, tierNum);
            return hasAnyPhys(rRole.evenBay, rowStr, tierNum);
          };
          const wouldObstruct = (bayStr, rowStr, tierNum) => {
            const rRole = getBayRole(bayStr, holdBays);
            const isDeck = tierNum >= effDeckMin;
            const ck = `${rRole.blkKey}_${rowStr}_${isDeck ? 'D' : 'H'}`;
            const minImpT = arrivalImpByColZone.get(ck);
            if (minImpT !== undefined && tierNum >= minImpT) return true;
            const minExpT = plannedExpByColZone.get(ck);
            if (minExpT !== undefined && tierNum >= minExpT) return true;
            if (isDeck && underDeckWorkPanels.has(`${rRole.blkKey}_${getHatchPanel(rowStr)}`)) return true;
            return false;
          };
          const hasSupport = (bayStr, rowStr, tierNum) => {
            const rRole = getBayRole(bayStr, holdBays);
            if (rRole.kind === '40') return hasAnyPhys(bayStr, rowStr, tierNum) || (hasAnyPhys(rRole.foreBay, rowStr, tierNum) && hasAnyPhys(rRole.aftBay, rowStr, tierNum));
            return hasAnyPhys(bayStr, rowStr, tierNum) || hasAnyPhys(rRole.evenBay, rowStr, tierNum);
          };
          const canPlaceRob = (bayStr, rowStr, tierNum) => baySet.has(bayStr) && !isOccupied(bayStr, rowStr, tierNum) && !wouldObstruct(bayStr, rowStr, tierNum);
          const placeRob = (bayStr, rowStr, tierNum, idPrefix, sizeLbl, instTxt) => {
            const tStr = String(tierNum).padStart(2, '0');
            const k = `${bayStr}_${rowStr}_${tStr}`;
            rawSlotRecords.set(k, {
              id: `H${h.hold}_${idPrefix}_${k}`, holdNo: h.hold, holdLabel: h.label,
              kind: 'ROB_INFERRED', isExplicitRob: false,
              bay: bayStr, row: rowStr, tier: tStr, tierNum, pos: `${bayStr}${rowStr}${tStr}`,
              cntr: '', pod: 'ROB', weight: 0, size: sizeLbl, iso: '', crane: '',
              yardPos: 'Để lại trên tàu', transferPort: 'ROB', isOffDock: false, jobStatus: 'ROB', inst: instTxt
            });
          };

          const anchorList = [];
          const anchorSeen = new Set();
          const addAnchor = (b, r, tn) => {
            const k = `${b}_${r}_${String(tn).padStart(2, '0')}`;
            if (!anchorSeen.has(k)) { anchorSeen.add(k); anchorList.push({ bay: b, row: r, tierNum: tn }); }
          };
          impByCntr.forEach(imp => { if (imp.p) addAnchor(imp.p.bay, imp.p.row, imp.p.tierNum); });
          loadedExportMap.forEach(({ p }) => { if (p) addAnchor(p.bay, p.row, p.tierNum); });
          plannedExportMap.forEach(({ p }) => { if (p) addAnchor(p.bay, p.row, p.tierNum); });

          anchorList.forEach(rec => {
            const isDeck = rec.tierNum >= effDeckMin;
            const rn = parseInt(rec.row, 10);
            const pIdx = rn === 0 ? 0 : Math.ceil(rn / 2);
            const baseT = isDeck ? holdDeckMinTier : (hullPairMinTier[pIdx] !== undefined ? hullPairMinTier[pIdx] : rec.tierNum);
            const role = getBayRole(rec.bay, holdBays);
            for (let t = baseT; t <= rec.tierNum - 2; t += 2) {
              if (hasSupport(rec.bay, rec.row, t)) continue;
              if (role.kind === '40') {
                const hasF = hasAnyPhys(role.foreBay, rec.row, t);
                const hasA = hasAnyPhys(role.aftBay, rec.row, t);
                if (hasF && !hasA && canPlaceRob(role.aftBay, rec.row, t)) placeRob(role.aftBay, rec.row, t, 'ROB_INF', '20ft (Suy đoán)', 'Đỡ chân tầng trên');
                else if (!hasF && hasA && canPlaceRob(role.foreBay, rec.row, t)) placeRob(role.foreBay, rec.row, t, 'ROB_INF', '20ft (Suy đoán)', 'Đỡ chân tầng trên');
                else if (!hasF && !hasA && canPlaceRob(rec.bay, rec.row, t)) placeRob(rec.bay, rec.row, t, 'ROB_INF', '40ft (Suy đoán)', 'Đỡ chân tầng trên');
              } else if (canPlaceRob(rec.bay, rec.row, t)) {
                placeRob(rec.bay, rec.row, t, 'ROB_INF', '20ft (Suy đoán)', 'Đỡ chân tầng trên');
              }
            }
          });

          if (extendedRob) {
            const blkSide = {};
            const addSide = (b, r, tn) => {
              const rn = parseInt(r, 10);
              if (!rn) return;
              const bk = `${getBayRole(b, holdBays).blkKey}_${tn >= effDeckMin ? 'D' : 'H'}`;
              if (!blkSide[bk]) blkSide[bk] = { port: 0, stbd: 0 };
              if (rn % 2 === 0) blkSide[bk].port++; else blkSide[bk].stbd++;
            };
            anchorList.forEach(a => addSide(a.bay, a.row, a.tierNum));
            rawSlotRecords.forEach(r => { if (r.kind === 'ROB_INFERRED') addSide(r.bay, r.row, r.tierNum); });

            const colMax = new Map();
            const allRefs = [...anchorList];
            rawSlotRecords.forEach(r => { if (r.kind === 'ROB_INFERRED') allRefs.push({ bay: r.bay, row: r.row, tierNum: r.tierNum }); });
            allRefs.forEach(rec => {
              const rn = parseInt(rec.row, 10);
              if (rn === 0) return;
              const isDeck = rec.tierNum >= effDeckMin;
              const ck = `${rec.bay}_${rec.row}_${isDeck ? 'D' : 'H'}`;
              const prev = colMax.get(ck);
              if (!prev || rec.tierNum > prev.tierNum) colMax.set(ck, { bay: rec.bay, row: rec.row, rn, isDeck, tierNum: rec.tierNum });
            });
            colMax.forEach(col => {
              const pIdx = Math.ceil(col.rn / 2);
              const symRow = String(col.rn % 2 === 1 ? col.rn + 1 : col.rn - 1).padStart(2, '0');
              const role = getBayRole(col.bay, holdBays);
              const sideStat = blkSide[`${role.blkKey}_${col.isDeck ? 'D' : 'H'}`] || { port: 0, stbd: 0 };
              const isPort = col.rn % 2 === 0;
              const srcCnt = isPort ? sideStat.port : sideStat.stbd;
              const oppCnt = isPort ? sideStat.stbd : sideStat.port;
              if (srcCnt - oppCnt <= 1) return;
              const baseT = col.isDeck ? holdDeckMinTier : (hullPairMinTier[pIdx] !== undefined ? hullPairMinTier[pIdx] : 2);
              const maxSymT = (srcCnt - oppCnt <= 3 && col.tierNum - 2 >= baseT) ? (col.tierNum - 2) : col.tierNum;
              for (let t = baseT; t <= maxSymT; t += 2) {
                if (hasSupport(col.bay, symRow, t)) continue;
                if (!canPlaceRob(col.bay, symRow, t)) break;
                placeRob(col.bay, symRow, t, 'ROB_SYM', role.kind === '40' ? '40ft (ĐX)' : '20ft (ĐX)', 'ROB suy đoán đối xứng');
                if (isPort) sideStat.stbd++; else sideStat.port++;
                if (srcCnt - (isPort ? sideStat.stbd : sideStat.port) <= 1) break;
              }
            });
          }
        }

        // Lọc Bay/Vùng & chiếu bóng 40'/20' khi Tách Bay hoặc soi 1 Bay
        const displayedRecords = [];
        const hasPodFlt = st.podFilter && st.podFilter.size > 0;
        const hasWtFlt  = st.weightFilter && st.weightFilter.size > 0;
        const addDisp = (rec) => {
          if (!showAscPlanned && rec.kind === 'PLANNED_ASC') return;
          if (!showRob && rec.kind === 'ROB_INFERRED' && !rec.isExplicitRob) return;
          const isDeck = rec.tierNum >= effDeckMin;
          if (zoneFilter === 'HOLD' && isDeck) return;
          if (zoneFilter === 'DECK' && !isDeck) return;
          if (hasPodFlt && rec.kind !== 'ROB_INFERRED' && !rec.isExplicitRob) {
            const pKey = String(rec.pod || '').trim().toUpperCase() || 'N/A';
            if (!st.podFilter.has(pKey)) return;
          }
          if (hasWtFlt && rec.kind !== 'ROB_INFERRED' && !rec.isExplicitRob) {
            const wb = getWeightBandInfo(rec.weight);
            if (!st.weightFilter.has(wb.id)) return;
          }
          displayedRecords.push(rec);
        };
        const filteredBays = bayFilter === 'ALL' ? holdBays : holdBays.filter(b => b === bayFilter);
        const filteredBaySet = new Set(filteredBays);
        rawSlotRecords.forEach(rec => { if (filteredBaySet.has(rec.bay)) addDisp(rec); });

        if (separateBays || bayFilter !== 'ALL') {
          const existKey = new Set(displayedRecords.map(r => `${r.bay}_${r.row}_${r.tier}`));
          rawSlotRecords.forEach(rec => {
            if (!showAscPlanned && rec.kind === 'PLANNED_ASC') return;
            if (!showRob && rec.kind === 'ROB_INFERRED' && !rec.isExplicitRob) return;
            const isDeck = rec.tierNum >= effDeckMin;
            if (zoneFilter === 'HOLD' && isDeck) return;
            if (zoneFilter === 'DECK' && !isDeck) return;
            const role = getBayRole(rec.bay, holdBays);
            if (role.kind === '40') {
              [role.foreBay, role.aftBay].forEach(oddB => {
                if (!oddB || !filteredBaySet.has(oddB)) return;
                const kOdd = `${oddB}_${rec.row}_${rec.tier}`;
                if (existKey.has(kOdd) || rawSlotRecords.has(kOdd)) return;
                existKey.add(kOdd);
                displayedRecords.push({
                  ...rec, id: `H${h.hold}_SH40_${rec.bay}_ON_${oddB}_${rec.row}_${rec.tier}`,
                  kind: 'SHADOW_40', shadowFromBay: rec.bay, bay: oddB,
                  inst: `Bóng Cont 40ft từ Bay ${rec.bay}`
                });
              });
            } else if (bayFilter !== 'ALL' && filteredBaySet.has(role.evenBay)) {
              const kEven = `${role.evenBay}_${rec.row}_${rec.tier}_${role.kind}`;
              if (existKey.has(`${role.evenBay}_${rec.row}_${rec.tier}`) || existKey.has(kEven)) return;
              existKey.add(kEven);
              displayedRecords.push({
                ...rec, id: `H${h.hold}_SH20_${rec.bay}_ON_${role.evenBay}_${rec.row}_${rec.tier}`,
                kind: 'SHADOW_20', shadowFromBay: rec.bay, shadowHalf: role.kind, bay: role.evenBay,
                inst: `Bóng Cont 20ft từ Bay ${rec.bay}`
              });
            }
          });
        }

        // Thống kê tiến độ chi tiết của riêng Hầm này
        const expInH = exportPool.filter(c => {
          const p = parsePos6(c.actualPos || c.plannedPos, effDeckMin);
          return p && baySet.has(p.bay) && isValidVesselPos(p, maxHoldTierAllowed, effDeckMin, maxRowAllowed);
        });
        const expDone = expInH.filter(c => c.jobStatus === 'C').length;
        const expReadyB = expInH.filter(c => c.jobStatus === 'B').length;
        const expHoldA = expInH.filter(c => c.jobStatus === 'A').length;
        const expRemain = expInH.length - expDone;
        const expPct = expInH.length ? Math.round((expDone / expInH.length) * 100) : 0;
        let expUnderDeckRemain = 0, expOnDeckRemain = 0;
        expInH.forEach(c => {
          if (c.jobStatus === 'C') return;
          const p = parsePos6(c.actualPos || c.plannedPos, effDeckMin);
          if (p && p.tierNum >= effDeckMin) expOnDeckRemain++; else expUnderDeckRemain++;
        });

        const impListH = Array.from(impByCntr.values());
        const impDone = impListH.filter(j => j.status === 'C').length;
        const impRemain = impListH.length - impDone;
        const impPct = impListH.length ? Math.round((impDone / impListH.length) * 100) : 0;
        let impUnderDeckRemain = 0, impOnDeckRemain = 0;
        impListH.forEach(j => {
          if (j.status === 'C') return;
          if (j.p && j.p.tierNum >= effDeckMin) impOnDeckRemain++; else impUnderDeckRemain++;
        });

        const ownerCranes = inferredCranesByHold.get(h.hold) || [];
        const totalAll = impListH.length + expInH.length;
        const doneAll = impDone + expDone;
        const overallPct = totalAll > 0 ? Math.round((doneAll / totalAll) * 100) : 100;

        return {
          hold: h, holdBays, filteredBays, displayedRecords,
          holdDeckMinTier, hasActualDeckTier,
          progress: {
            holdNo: h.hold, label: h.label, bays: holdBays, ownerCranes,
            totalAll, doneAll, remAll: impRemain + expRemain, overallPct,
            expTotal: expInH.length, expDone, expReadyB, expHoldA, expRemain, expPct,
            expUnderDeckRemain, expOnDeckRemain,
            impTotal: impListH.length, impDone, impRemain, impPct,
            impUnderDeckRemain, impOnDeckRemain,
            underDeckRemain: impUnderDeckRemain + expUnderDeckRemain,
            onDeckRemain: impOnDeckRemain + expOnDeckRemain,
            counts: { loaded: 0, asc: 0, imp: 0, impDone: 0, waitingExp: waitingExpCount, rob: 0, shadow40: 0 }
          }
        };
      });

      // 7. Tính trục Row & Tier theo chuẩn tàu container (Chẵn bên Trái -> 00 -> Lẻ bên Phải)
      let maxHoldRowNum = 0, maxDeckRowNum = 0;
      let hasHoldRow00 = false, hasDeckRow00 = false;
      let actualMinHoldTier = Infinity, actualMaxHoldTier = 0;
      let actualMinDeckTier = Infinity, actualMaxDeckTier = 0;

      perHoldRaw.forEach(item => {
        item.displayedRecords.forEach(rec => {
          const rn = parseInt(rec.row, 10);
          const sym = rn === 0 ? 0 : (rn % 2 === 1 ? rn + 1 : rn - 1);
          const rMax = Math.max(rn, sym);
          if (rec.tierNum >= effDeckMin) {
            if (rn === 0) hasDeckRow00 = true;
            if (rMax > maxDeckRowNum) maxDeckRowNum = rMax;
            if (rec.tierNum < actualMinDeckTier) actualMinDeckTier = rec.tierNum;
            if (rec.tierNum > actualMaxDeckTier) actualMaxDeckTier = rec.tierNum;
          } else {
            if (rn === 0) hasHoldRow00 = true;
            if (rMax > maxHoldRowNum) maxHoldRowNum = rMax;
            if (rec.tierNum < actualMinHoldTier) actualMinHoldTier = rec.tierNum;
            if (rec.tierNum > actualMaxHoldTier) actualMaxHoldTier = rec.tierNum;
          }
        });
      });

      const buildAxis = (maxRn, include00) => {
        const safeMax = maxRn > 0 ? maxRn : 6;
        const evenMax = Math.min(maxRowAllowed, safeMax % 2 === 0 ? safeMax : safeMax + 1);
        const arr = [];
        for (let r = evenMax; r >= 2; r -= 2) arr.push(String(r).padStart(2, '0'));
        if (include00) arr.push('00');
        for (let r = 1; r <= evenMax - 1; r += 2) arr.push(String(r).padStart(2, '0'));
        return arr;
      };
      const holdRows = buildAxis(maxHoldRowNum || maxDeckRowNum, hasHoldRow00);
      const deckRows = buildAxis(Math.max(maxDeckRowNum, maxHoldRowNum), hasDeckRow00);
      const rows = deckRows.length >= holdRows.length ? deckRows : holdRows;

      const holdRowIdxMap = {}, deckRowIdxMap = {};
      holdRows.forEach((r, i) => { holdRowIdxMap[r] = i; });
      deckRows.forEach((r, i) => { deckRowIdxMap[r] = i; });
      const holdRowCenterOffset = (holdRows.length - 1) / 2;
      const deckRowCenterOffset = (deckRows.length - 1) / 2;
      const rowCenterOffset = Math.max(holdRowCenterOffset, deckRowCenterOffset);

      const holdTiers = [];
      if (actualMaxHoldTier >= actualMinHoldTier) {
        for (let t = actualMinHoldTier; t <= actualMaxHoldTier; t += 2) holdTiers.push(t);
      } else {
        holdTiers.push(2, 4, 6, 8);
      }
      const deckTiers = [];
      if (actualMaxDeckTier >= actualMinDeckTier) {
        for (let t = actualMinDeckTier; t <= actualMaxDeckTier; t += 2) deckTiers.push(t);
      } else {
        deckTiers.push(effDeckMin, effDeckMin + 2);
      }
      const holdTierIdxMap = {}, deckTierIdxMap = {};
      holdTiers.forEach((t, i) => { holdTierIdxMap[t] = i; });
      deckTiers.forEach((t, i) => { deckTierIdxMap[t] = i; });

      const baseDeckTier = deckTiers[0] || effDeckMin;
      const deckMinFreq = {};
      perHoldRaw.forEach(it => { if (it.hasActualDeckTier) deckMinFreq[it.holdDeckMinTier] = (deckMinFreq[it.holdDeckMinTier] || 0) + 1; });
      let dominantDeckMinTier = baseDeckTier, bestFreq = 0;
      Object.entries(deckMinFreq).forEach(([tStr, cnt]) => {
        const tn = parseInt(tStr, 10);
        if (cnt > bestFreq || (cnt === bestFreq && tn < dominantDeckMinTier)) { bestFreq = cnt; dominantDeckMinTier = tn; }
      });

      perHoldRaw.forEach(it => {
        const effUnitDeckMin = it.hasActualDeckTier ? it.holdDeckMinTier : dominantDeckMinTier;
        const rawStep = effUnitDeckMin > baseDeckTier ? Math.round((effUnitDeckMin - baseDeckTier) / 2) : 0;
        it.deckStepTiers = (rawStep > 0 && rawStep <= 2) ? rawStep : 0;
        it.unitDeckMinTier = baseDeckTier + it.deckStepTiers * 2;
        let uMaxHoldT = null;
        it.displayedRecords.forEach(rec => {
          if (rec.tierNum < effDeckMin && (uMaxHoldT === null || rec.tierNum > uMaxHoldT)) uMaxHoldT = rec.tierNum;
        });
        it.uMaxHoldTopY = (uMaxHoldT !== null && holdTierIdxMap[uMaxHoldT] !== undefined) ? (holdTierIdxMap[uMaxHoldT] * 0.96 + 0.88) : 0;
      });

      const minRulerDeckBaseY = holdTiers.length > 0 ? ((holdTiers.length - 1) * 0.96 + 0.80) : 1.25;
      const perHoldReqBaseY = perHoldRaw.map(it => it.uMaxHoldTopY > 0 ? (it.uMaxHoldTopY + 0.88 - it.deckStepTiers * 0.96) : 1.25);
      const deckBaseY = Math.max(1.25, minRulerDeckBaseY, ...perHoldReqBaseY);

      // 8. Dựng tọa độ 3D từng Hầm (giống hệt index.html)
      const holdUnits = perHoldRaw.map(item => {
        const { hold, holdBays, filteredBays, displayedRecords, progress, deckStepTiers, unitDeckMinTier } = item;
        const unitDeckBaseY = deckBaseY + deckStepTiers * 0.96;
        const uniqueBlks = Array.from(new Set(holdBays.map(b => getBayRole(b, holdBays).blkKey)));
        const blkIdxMap = {}; uniqueBlks.forEach((bk, i) => { blkIdxMap[bk] = i; });
        const sepIndexMap = {}; filteredBays.forEach((b, i) => { sepIndexMap[b] = i; });

        const localBlocks = [];
        const footprint40Set = new Set();

        displayedRecords.forEach(rec => {
          const isDeck = rec.tierNum >= effDeckMin;
          const rIdx = isDeck ? deckRowIdxMap[rec.row] : holdRowIdxMap[rec.row];
          if (rIdx === undefined) return;
          const tIdx = isDeck ? deckTierIdxMap[rec.tierNum] : holdTierIdxMap[rec.tierNum];
          if (tIdx === undefined) return;

          const xCenter = rIdx - (isDeck ? deckRowCenterOffset : holdRowCenterOffset);
          const x0 = xCenter - 0.45, x1 = xCenter + 0.45;
          const y0 = isDeck ? (deckBaseY + tIdx * 0.96) : (tIdx * 0.96);
          const y1 = y0 + 0.88;

          const role = getBayRole(rec.bay, holdBays);
          let z0 = -0.95, z1 = 0.95;
          let is40Foot = role.kind === '40';

          if (rec.kind === 'SHADOW_20') {
            is40Foot = false;
            const sCenter = separateBays
              ? ((sepIndexMap[rec.bay] || 0) - Math.max(0, filteredBays.length - 1) / 2) * 2.45
              : ((blkIdxMap[role.blkKey] || 0) - Math.max(0, uniqueBlks.length - 1) / 2) * 2.65;
            if (rec.shadowHalf === '20F') { z0 = sCenter - 0.96; z1 = sCenter - 0.04; }
            else { z0 = sCenter + 0.04; z1 = sCenter + 0.96; }
          } else if (separateBays) {
            const sCenter = ((sepIndexMap[rec.bay] || 0) - Math.max(0, filteredBays.length - 1) / 2) * 2.45;
            const halfL = role.kind === '40' ? 0.95 : 0.48;
            z0 = sCenter - halfL; z1 = sCenter + halfL;
          } else {
            const blkCenter = ((blkIdxMap[role.blkKey] || 0) - Math.max(0, uniqueBlks.length - 1) / 2) * 2.65;
            if (role.kind === '20F') { z0 = blkCenter - 0.98; z1 = blkCenter - 0.04; }
            else if (role.kind === '20A') { z0 = blkCenter + 0.04; z1 = blkCenter + 0.98; }
            else { z0 = blkCenter - 0.98; z1 = blkCenter + 0.98; }
          }

          if (is40Foot && !separateBays) {
            footprint40Set.add(`${isDeck ? 'D' : 'H'}_${x0.toFixed(2)}_${x1.toFixed(2)}_${z0.toFixed(2)}_${z1.toFixed(2)}`);
          }

          if (rec.kind === 'LOADED_EXPORT') progress.counts.loaded++;
          else if (rec.kind === 'PLANNED_ASC') progress.counts.asc++;
          else if (rec.kind === 'IMPORT') {
            if (rec.discharged) progress.counts.impDone++;
            else progress.counts.imp++;
          } else if (rec.kind === 'SHADOW_40' || rec.kind === 'SHADOW_20') {
            progress.counts.shadow40++;
          } else {
            progress.counts.rob++;
          }

          localBlocks.push({
            ...rec, isDeck, is40Foot, x0, x1, y0, y1, z0, z1,
            tierKey: (isDeck ? 1000 : 0) + rec.tierNum,
            weightBand: getWeightBandInfo(rec.weight)
          });
        });

        const localZMin = localBlocks.length ? Math.min(-1.02, ...localBlocks.map(b => b.z0)) : -1.02;
        const localZMax = localBlocks.length ? Math.max(1.02, ...localBlocks.map(b => b.z1)) : 1.02;
        const depthZ = Math.max(2.1, localZMax - localZMin);
        const footprints40 = Array.from(footprint40Set).map(s => {
          const [z, fx0, fx1, fz0, fz1] = s.split('_');
          return { isDeck: z === 'D', x0: parseFloat(fx0), x1: parseFloat(fx1), z0: parseFloat(fz0), z1: parseFloat(fz1) };
        });

        return {
          hold, bays: holdBays, deckStepTiers, unitDeckMinTier, unitDeckBaseY, progress,
          localBlocks, footprints40, localZMin, localZMax, depthZ, offsetX: 0, offsetZ: 0
        };
      });

      const holdWidthX = rows.length + 2.4;
      if (multiLayout === 'SIDE_BY_SIDE') {
        const k = holdUnits.length;
        holdUnits.forEach((u, i) => { u.offsetX = (i - (k - 1) / 2) * holdWidthX; u.offsetZ = 0; });
      } else if (multiLayout === 'ALONG_SHIP') {
        const bulkheadGap = 1.15;
        let cursorZ = 0;
        holdUnits.forEach(u => {
          u.offsetX = 0;
          u.offsetZ = cursorZ - u.localZMin;
          cursorZ += u.depthZ + bulkheadGap;
        });
        const totalSpanZ = Math.max(2, cursorZ - bulkheadGap);
        const shiftZ = -totalSpanZ / 2;
        holdUnits.forEach(u => { u.offsetZ += shiftZ; });
      }

      const allBlocks = [];
      const totalCounts = { loaded: 0, asc: 0, imp: 0, impDone: 0, waitingExp: 0, rob: 0, shadow40: 0 };
      const allBays = [];

      holdUnits.forEach(u => {
        allBays.push(...u.bays);
        u.xMinFrame = u.offsetX - rowCenterOffset - 0.65;
        u.xMaxFrame = u.offsetX + rowCenterOffset + 0.65;
        u.zMinFrame = u.offsetZ + u.localZMin - 0.22;
        u.zMaxFrame = u.offsetZ + u.localZMax + 0.22;
        u.centerX = u.offsetX;
        u.centerZ = (u.zMinFrame + u.zMaxFrame) / 2;
        u.blocks = u.localBlocks.map(b => {
          const wb = { ...b, x0: b.x0 + u.offsetX, x1: b.x1 + u.offsetX, z0: b.z0 + u.offsetZ, z1: b.z1 + u.offsetZ };
          allBlocks.push(wb);
          return wb;
        });
        u.worldFootprints40 = u.footprints40.map(fp => ({
          ...fp, x0: fp.x0 + u.offsetX, x1: fp.x1 + u.offsetX, z0: fp.z0 + u.offsetZ, z1: fp.z1 + u.offsetZ
        }));
        totalCounts.loaded += u.progress.counts.loaded;
        totalCounts.asc += u.progress.counts.asc;
        totalCounts.imp += u.progress.counts.imp;
        totalCounts.impDone += u.progress.counts.impDone;
        totalCounts.waitingExp += u.progress.counts.waitingExp;
        totalCounts.rob += u.progress.counts.rob;
        totalCounts.shadow40 += u.progress.counts.shadow40;
      });

      // Tính tốc độ nhanh/chậm giữa các hầm (tô màu viền đỏ/xanh lá cho sàn hầm)
      const withWork = holdUnits.filter(u => u.progress.totalAll > 0);
      let minPct = 100, maxPct = 0;
      withWork.forEach(u => {
        const pVal = (cargoMode === 'IMPORT_ONLY' && u.progress.impTotal > 0) ? u.progress.impPct
          : (cargoMode === 'EXPORT_ONLY' && u.progress.expTotal > 0) ? u.progress.expPct : u.progress.overallPct;
        if (pVal < minPct) minPct = pVal;
        if (pVal > maxPct) maxPct = pVal;
      });
      const deltaPct = withWork.length >= 2 ? (maxPct - minPct) : 0;
      holdUnits.forEach(u => {
        u.progress.paceTag = 'NORMAL';
        if (withWork.length >= 2 && deltaPct >= 10 && u.progress.totalAll > 0) {
          const pVal = (cargoMode === 'IMPORT_ONLY' && u.progress.impTotal > 0) ? u.progress.impPct
            : (cargoMode === 'EXPORT_ONLY' && u.progress.expTotal > 0) ? u.progress.expPct : u.progress.overallPct;
          if (pVal === minPct && u.progress.remAll > 0) u.progress.paceTag = 'LAGGING';
          else if (pVal === maxPct) u.progress.paceTag = 'LEADING';
        }
      });

      // Bản đồ màu POD cho tất cả container Xuất (đã xếp & ASC)
      const podList = Array.from(new Set(
        allBlocks.filter(b => b.kind === 'LOADED_EXPORT' || b.kind === 'PLANNED_ASC')
          .map(b => String(b.pod || 'KHÁC').trim().toUpperCase())
          .filter(Boolean)
      )).sort();
      const podColorMap = {};
      podList.forEach((pod, idx) => { podColorMap[pod] = POD_PALETTE[idx % POD_PALETTE.length]; });

      const xMinAll = holdUnits.length ? Math.min(...holdUnits.map(u => u.xMinFrame)) : -4;
      const xMaxAll = holdUnits.length ? Math.max(...holdUnits.map(u => u.xMaxFrame)) : 4;
      const zMinAll = holdUnits.length ? Math.min(...holdUnits.map(u => u.zMinFrame)) : -2;
      const zMaxAll = holdUnits.length ? Math.max(...holdUnits.map(u => u.zMaxFrame)) : 2;
      const steppedDeckTiers = Array.from(new Set(holdUnits.map(u => u.unitDeckMinTier))).sort((a, b) => a - b);

      // Tiền gom Tier & chuẩn bị bộ đệm 4 góc phần tư topoSort (O(1)/frame thay vì O(N²)/frame!)
      st.blockMap = new Map();
      st.holdUnitMap = new Map();
      allBlocks.forEach(b => st.blockMap.set(b.id, b));
      holdUnits.forEach(u => {
        st.holdUnitMap.set(u.hold.hold, u);
        const buildZoneCache = (list) => {
          const byTier = new Map();
          for (let i = 0; i < list.length; i++) {
            const b = list[i];
            let arr = byTier.get(b.tierKey);
            if (!arr) { arr = []; byTier.set(b.tierKey, arr); }
            arr.push(b);
          }
          const tierKeysAsc = Array.from(byTier.keys()).sort((a, b) => a - b);
          const tierKeysDesc = [...tierKeysAsc].reverse();
          return { byTier, tierKeysAsc, tierKeysDesc, octantCache: [null, null, null, null] };
        };
        u._underCache = buildZoneCache(u.blocks.filter(b => !b.isDeck));
        u._deckCache = buildZoneCache(u.blocks.filter(b => b.isDeck));
      });

      st.model = {
        holdUnits, multiLayout, cargoMode, deltaPct,
        bays: allBays, rows, holdRows, deckRows,
        hasHoldRow00, hasDeckRow00, holdRowCenterOffset, deckRowCenterOffset,
        holdTiers, deckTiers, effDeckMin: deckTiers[0] || effDeckMin, steppedDeckTiers,
        deckBaseY, rowCenterOffset, xMinAll, xMaxAll, zMinAll, zMaxAll,
        blocks: allBlocks, podColorMap, counts: totalCounts
      };

      // Tiền tính màu & nhãn chữ cho toàn bộ khối container 1 lần duy nhất (không gọi shadeHex trong vòng vẽ!)
      refreshBlockVisualStyles();

      // Cập nhật ngày move đầu tiên & % thực tế của tàu đang mở lên dropdown + header
      st.invalidPosCount = invalidPosBlocks.length;
      if (!v.scheduled_etb && jobs.length) {
        let minJobMs = 0;
        for (let i = 0; i < jobs.length; i++) {
          const ms = parseDoneAtMs(jobs[i]?.done_at);
          if (ms > 0 && (!minJobMs || ms < minJobMs)) minJobMs = ms;
        }
        if (minJobMs > 0) {
          v.date_ref = new Date(minJobMs).toISOString();
          v.short_date = formatShortVnDate(v.date_ref);
        }
      }
      const pctAll = vesselTotalJobs > 0 ? Math.round((vesselDoneJobs / vesselTotalJobs) * 100) : 0;
      if (vesselTotalJobs > 0) v.pct = pctAll;
      syncCurrentVesselOptionText();

      const vProd = computeQuickVesselProd(jobs);
      st.lastProd = vProd;
      st.lastVesselTotalJobs = vesselTotalJobs;
      st.lastVesselDoneJobs = vesselDoneJobs;
      const nsTag = vProd.grossMph > 0 ? ` · NS ${vProd.grossMph} mv/h` : '';
      const vMetaShort = [v.voyage, v.short_date].filter(Boolean).join(' · ');
      elProgressBadge.textContent = `${vMetaShort ? vMetaShort + ' · ' : ''}${v.berth ? v.berth + ' · ' : ''}${vesselDoneJobs}/${vesselTotalJobs} (${pctAll}%)${nsTag}`;

      syncControlsDOM();
      renderHoldPicker();
      renderLegend();
      renderCompareStrip();
      renderInspector();
      invalidateScene(true);
      emit('dataReady', getSummarySnapshot());
    }

    function refreshBlockVisualStyles() {
      const m = st.model;
      if (!m || !m.blocks) return;
      const isDark = rootEl.classList.contains('vh3d-dark');
      const isWeight = st.colorMode === 'WEIGHT';
      const podMap = m.podColorMap || {};
      for (let i = 0; i < m.blocks.length; i++) {
        const b = m.blocks[i];
        let baseCol = '#ffffff', topCol = '#f8fafc', sideCol = '#e2e8f0', strokeCol = '#334155', textCol = '#0f172a';
        let line1 = '', line2 = '', isWhiteBg = false, alpha = 1.0, isShadow = false;

        if (b.kind === 'PLANNED_ASC') {
          baseCol = '#ffffff'; topCol = '#f8fafc'; sideCol = '#e2e8f0';
          strokeCol = b.jobStatus === 'A' ? '#d97706' : '#1e293b';
          textCol = '#0f172a';
          line1 = b.pod || '---'; line2 = b.weightBand.short; isWhiteBg = true;
        } else if (b.kind === 'LOADED_EXPORT') {
          if (isWeight) {
            baseCol = b.weightBand.color; textCol = b.weightBand.text;
          } else {
            baseCol = podMap[String(b.pod || 'KHÁC').trim().toUpperCase()] || '#0284c7';
            textCol = '#ffffff';
          }
          topCol = shadeHex(baseCol, 1.16);
          sideCol = shadeHex(baseCol, 0.78);
          strokeCol = shadeHex(baseCol, 0.55);
          line1 = b.cntr ? b.cntr.slice(-4) : '----';
          line2 = isWeight ? b.weightBand.short : (b.pod || '---');
        } else if (b.kind === 'IMPORT') {
          baseCol = IMPORT_COLOR; topCol = '#8b5cf6'; sideCol = '#5b21b6'; strokeCol = '#4c1d95'; textCol = '#ffffff';
          line1 = b.discharged ? 'NHẬP✓' : 'NHẬP';
          line2 = b.cntr ? b.cntr.slice(-4) : '';
          if (b.discharged) alpha = 0.52;
        } else if (b.kind === 'SHADOW_40' || b.kind === 'SHADOW_20') {
          isShadow = true;
          baseCol = isDark ? 'rgba(56,189,248,0.22)' : 'rgba(14,116,144,0.16)';
          topCol = isDark ? 'rgba(56,189,248,0.30)' : 'rgba(14,116,144,0.24)';
          sideCol = isDark ? 'rgba(30,64,175,0.22)' : 'rgba(14,116,144,0.12)';
          strokeCol = isDark ? '#38bdf8' : '#0284c7'; textCol = isDark ? '#e0f2fe' : '#0369a1';
          line1 = b.kind === 'SHADOW_40' ? `40'B${b.shadowFromBay}` : `20'B${b.shadowFromBay}`;
          line2 = b.cntr ? b.cntr.slice(-4) : 'BÓNG'; alpha = 0.85;
        } else {
          baseCol = '#334155'; topCol = '#475569'; sideCol = '#1e293b'; strokeCol = '#0f172a'; textCol = '#cbd5e1';
          line1 = b.cntr ? b.cntr.slice(-4) : 'ROB'; line2 = b.isExplicitRob ? 'ĐỂ LẠI' : 'ROB';
        }
        b._vis = { baseCol, topCol, sideCol, strokeCol, textCol, line1, line2, isWhiteBg, alpha, isShadow };
      }
    }

    function getSummarySnapshot() {
      const v = st.currentVessel;
      const m = st.model;
      const holdUnits = m?.holdUnits || [];
      const podCounts = {};
      const weightCounts = {};
      (m?.blocks || []).forEach(b => {
        if (b.kind === 'LOADED_EXPORT' || b.kind === 'PLANNED_ASC') {
          const pk = b.pod || 'KHÁC';
          podCounts[pk] = (podCounts[pk] || 0) + 1;
          const wk = b.weightBand?.id || 'W_NONE';
          weightCounts[wk] = (weightCounts[wk] || 0) + 1;
        }
      });
      return {
        version: WIDGET_VERSION,
        vessel: v ? {
          session_id: v.session_id,
          vessel_name: v.vessel_name,
          voyage: v.voyage || '',
          short_date: v.short_date || '',
          scheduled_etb: v.scheduled_etb || '',
          display_label: v.display_label || formatVesselDropdownLabel(v),
          berth: v.berth,
          beam_m: v.beam_m,
          length_m: v.length_m,
          deck_tier_min: v.deck_tier_min,
          bot_status: v.bot_status,
          updated_at: v.updated_at
        } : null,
        jobs: {
          total: st.lastVesselTotalJobs,
          done: st.lastVesselDoneJobs,
          remain: Math.max(0, st.lastVesselTotalJobs - st.lastVesselDoneJobs),
          pct: st.lastVesselTotalJobs > 0 ? Math.round((st.lastVesselDoneJobs / st.lastVesselTotalJobs) * 100) : 0
        },
        productivity: { ...st.lastProd },
        visible: {
          holdsCount: holdUnits.length,
          selectedHolds: [...st.selectedHolds],
          blocksCount: m?.blocks?.length || 0,
          counts: m?.counts ? { ...m.counts } : { loaded: 0, asc: 0, imp: 0, impDone: 0, waitingExp: 0, rob: 0, shadow40: 0 },
          byPod: podCounts,
          byWeightBand: weightCounts
        },
        holds: holdUnits.map(u => ({ ...u.progress, bays: [...u.progress.bays], ownerCranes: [...u.progress.ownerCranes] })),
        generatedAt: new Date().toISOString()
      };
    }

    // ==================== ĐỒNG BỘ GIAO DIỆN CONTROLS / LEGEND / COMPARE / INSPECTOR ====================
    function updateStageHeight() {
      if (st.fullscreen) {
        elStage.style.height = (st.hideCards || cfg.hideHeader) ? 'calc(100vh - 76px)' : 'calc(100vh - 270px)';
        return;
      }
      if (isCssHeight) {
        elStage.style.height = cfg.height;
        return;
      }
      const baseH = Math.max(260, Number(cfg.height) || 460);
      elStage.style.height = `${st.hideCards ? Math.max(baseH, baseH + 90) : baseH}px`;
    }

    function syncControlsDOM() {
      const m = st.model;
      const isMulti = Boolean(m && m.holdUnits.length > 1);
      rootEl.querySelectorAll('[data-cargo]').forEach(b => b.classList.toggle('active', b.getAttribute('data-cargo') === st.cargoMode));
      rootEl.querySelectorAll('[data-color]').forEach(b => b.classList.toggle('active', b.getAttribute('data-color') === st.colorMode));
      rootEl.querySelectorAll('[data-layout]').forEach(b => b.classList.toggle('active', b.getAttribute('data-layout') === st.multiLayout));
      elLayoutSeg.style.display = isMulti ? 'inline-flex' : 'none';
      elZoneSel.value = st.zoneFilter;
      if (elPodMenu && elPodBtnTxt && elPodBtn) {
        const podMap = new Map();
        const allRaw = [];
        if (st.rawFiles) {
          ['jobs', 'sbp', 'asc', 'final', 'tentative'].forEach(k => {
            if (Array.isArray(st.rawFiles[k])) st.rawFiles[k].forEach(r => { if (r) allRaw.push(r); });
          });
        }
        allRaw.forEach(r => {
          const p = String(r.pod || r.POD || r.fpod || '').trim().toUpperCase();
          if (p) podMap.set(p, (podMap.get(p) || 0) + 1);
        });
        const pods = Array.from(podMap.entries()).sort((a, b) => b[1] - a[1]);
        const podCol = (m && m.podColorMap) ? m.podColorMap : {};
        elPodBtnTxt.textContent = st.podFilter.size > 0 ? `Cảng (${st.podFilter.size}/${pods.length})` : `Mọi Cảng (${pods.length})`;
        elPodBtn.classList.toggle('active', st.podFilter.size > 0);
        elPodMenu.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:4px;border-bottom:1px solid var(--vh-line);margin-bottom:2px;">
            <b style="font-size:11px;">⚓ Lọc Cảng dỡ (POD)</b>
            <button type="button" class="vh3d-btn sm" data-pod-clear="1" style="min-height:22px;padding:1px 6px;font-size:10px;">Tất cả</button>
          </div>
          ${pods.map(([p, cnt]) => {
            const on = st.podFilter.has(p);
            const col = podCol[p] || '#0284c7';
            return `<label class="vh3d-ms-item"><input type="checkbox" data-pod-opt="${escHtml(p)}" ${on ? 'checked' : ''}><span class="vh3d-ms-sw" style="background:${col};"></span><span style="flex:1;">${escHtml(p)}</span><span style="opacity:.7;font-size:10px;">${cnt}</span></label>`;
          }).join('') || '<div style="font-size:11px;opacity:.7;padding:4px;">Chưa có mã cảng</div>'}
        `;
      }
      if (elWtMenu && elWtBtnTxt && elWtBtn) {
        const allBands = WEIGHT_BAND_META.concat([{ id: 'W_NONE', label: 'Chưa rõ tấn', color: '#0ea5e9' }]);
        elWtBtnTxt.textContent = st.weightFilter.size > 0 ? `Dải tấn (${st.weightFilter.size})` : 'Mọi Dải tấn';
        elWtBtn.classList.toggle('active', st.weightFilter.size > 0);
        elWtMenu.innerHTML = `
          <div style="display:flex;justify-content:space-between;align-items:center;padding-bottom:4px;border-bottom:1px solid var(--vh-line);margin-bottom:2px;">
            <b style="font-size:11px;">⚖️ Lọc 6 Dải tấn</b>
            <button type="button" class="vh3d-btn sm" data-wt-clear="1" style="min-height:22px;padding:1px 6px;font-size:10px;">Tất cả</button>
          </div>
          ${allBands.map(b => {
            const on = st.weightFilter.has(b.id);
            return `<label class="vh3d-ms-item"><input type="checkbox" data-wt-opt="${b.id}" ${on ? 'checked' : ''}><span class="vh3d-ms-sw" style="background:${b.color};"></span><span>${escHtml(b.label)}</span></label>`;
          }).join('')}
        `;
      }
      if (elFsFloat && st.cleanFs) {
        const hList = st.holdSummaryList || [];
        const selSet = new Set(st.selectedHolds);
        elFsFloat.innerHTML = `
          ${hList.map(h => `<button type="button" class="vh3d-fs-chip ${selSet.has(h.hold) ? 'on' : ''}" data-fs-hold="${h.hold}">H${h.hold}</button>`).join('')}
          <button type="button" class="vh3d-fs-chip ${st.selectedHolds.length === hList.length ? 'on' : ''}" data-hold-preset="ALL">Cả tàu</button>
          <button type="button" class="vh3d-fs-chip ${st.colorMode === 'POD' ? 'on' : ''}" data-color="POD">🎨 Cảng</button>
          <button type="button" class="vh3d-fs-chip ${st.colorMode === 'WEIGHT' ? 'on' : ''}" data-color="WEIGHT">⚖️ Tấn</button>
          <button type="button" class="vh3d-fs-chip ${st.multiLayout === 'SIDE_BY_SIDE' ? 'on' : ''}" data-layout="SIDE_BY_SIDE">↔ Ngang</button>
          <button type="button" class="vh3d-fs-chip ${st.multiLayout === 'ALONG_SHIP' ? 'on' : ''}" data-layout="ALONG_SHIP">🚢 Dọc</button>
          <button type="button" class="vh3d-fs-chip ${st.autoRotate ? 'on' : ''}" data-act="toggleRotate">🎬</button>
          <button type="button" class="vh3d-fs-chip exit" data-act="toggleCleanFs">✕ Thoát</button>
        `;
      }

      if (m) {
        const allLbl = isMulti ? `Tất cả Bay (${m.holdUnits.length} hầm)` : `Cả Hầm (${m.bays.join('-')})`;
        const opts = m.holdUnits.flatMap(u =>
          u.bays.map(b => `<option value="${b}">${isMulti ? `H${String(u.hold.hold).padStart(2, '0')} · ` : ''}Chỉ Bay ${b}</option>`)
        ).join('');
        elBaySel.innerHTML = `<option value="ALL">${allLbl}</option>${opts}`;
        elBaySel.value = (st.bayFilter === 'ALL' || m.bays.includes(st.bayFilter)) ? st.bayFilter : 'ALL';
      }

      elCbAsc.checked = st.showAscPlanned;
      elWrapAsc.style.borderColor = st.showAscPlanned ? '' : 'var(--vh-green)';
      elCbSepBay.checked = st.separateBays;
      elCbShowRob.checked = st.showRob;
      elCbExtRob.checked = st.showRob && st.extendedRob;
      elWrapExtRob.style.opacity = st.showRob ? '1' : '0.5';
      elCbShowImpDone.checked = st.showDischargedImp;
      if (elCbIncludeNoJob) elCbIncludeNoJob.checked = st.includeNoJob;
      if (elTxtIncludeNoJob) elTxtIncludeNoJob.textContent = `+ Chưa Job (${st.noJobCount || 0})`;
      if (elWrapIncludeNoJob) {
        elWrapIncludeNoJob.style.borderColor = st.includeNoJob ? 'var(--vh-purple)' : '';
        elWrapIncludeNoJob.style.background = st.includeNoJob ? 'rgba(124,58,237,0.12)' : '';
      }

      elHudTop.style.display = st.hideFloatingLabels ? 'none' : 'flex';
      elBtnLabels.textContent = st.hideFloatingLabels ? '🏷️ Hiện nhãn 3D' : '🏷️ Ẩn nhãn 3D';
      elBtnLabels.classList.toggle('cam-active', st.hideFloatingLabels);

      rootEl.classList.toggle('vh3d-cards-hidden', st.hideCards);
      if (elBtnCards) {
        elBtnCards.textContent = st.hideCards ? '👁️ Hiện các thẻ' : '🙈 Ẩn các thẻ';
        elBtnCards.classList.toggle('active', st.hideCards);
      }
      updateStageHeight();

      elBtnRotate.classList.toggle('cam-active', st.autoRotate);
      elBtnRotate.textContent = st.autoRotate ? '⏸️ Dừng xoay' : '🎬 Tự xoay';
      elBtnSpeed.style.display = st.autoRotate ? 'inline-flex' : 'none';
      elBtnSpeed.textContent = `⏩ ${AUTO_ROTATE_SPEEDS[st.autoRotateSpeedIdx].label}`;

      rootEl.querySelectorAll('[data-camtool]').forEach(b => b.classList.toggle('cam-active', b.getAttribute('data-camtool') === st.dragTool));
      elCanvas.classList.toggle('mode-pan', st.dragTool === 'PAN');

      if (m && m.holdUnits.length) {
        const c = m.counts;
        const holdsTxt = isMulti
          ? `${m.holdUnits.length} Hầm (${m.holdUnits.map(u => 'H' + String(u.hold.hold).padStart(2, '0')).join(', ')})`
          : `${m.holdUnits[0].hold.label} (Bay ${m.bays.join(', ')})`;
        elStatsBadge.textContent = `${m.holdUnits.length} Hầm · ${m.blocks.length} khối 3D`;
        const cLbl = st.cargoMode === 'IMPORT_ONLY' ? '📥 Chỉ Nhập' : (st.cargoMode === 'EXPORT_ONLY' ? '📤 Chỉ Xuất' : '🔄 Hỗn hợp');
        const hudMeta = [st.currentVessel.voyage, st.currentVessel.commercial_voyage, st.currentVessel.short_date].filter(Boolean).join(' · ');
        elHudLeft.textContent = `${st.currentVessel.vessel_name}${hudMeta ? ` (${hudMeta})` : ''}${st.currentVessel.berth ? ' · ' + st.currentVessel.berth : ''} · ${holdsTxt} · ${cLbl}`;
        if (elHudWarn) {
          if (st.invalidPosCount > 0) {
            elHudWarn.style.display = 'inline-block';
            elHudWarn.textContent = `⚠️ Đã ẩn ${st.invalidPosCount} vị trí sai chuẩn`;
          } else {
            elHudWarn.style.display = 'none';
          }
        }
        const shTxt = c.shadow40 ? ` · Bóng: ${c.shadow40}` : '';
        const robTxt = c.rob ? ` · ROB: ${c.rob}` : '';
        if (st.cargoMode === 'IMPORT_ONLY') {
          elHudRight.textContent = `Nhập tồn: ${c.imp}${c.impDone ? ` · Đã dỡ C: ${c.impDone}` : ''}${shTxt}${robTxt}`;
        } else if (st.cargoMode === 'EXPORT_ONLY') {
          elHudRight.textContent = `Xuất C: ${c.loaded}${st.showAscPlanned ? ` · Dự kiến ASC: ${c.asc}` : ''}${shTxt}${robTxt}`;
        } else {
          elHudRight.textContent = `Nhập tồn: ${c.imp}${c.impDone ? ` · Đã dỡ: ${c.impDone}` : ''} · Xuất C: ${c.loaded}${st.showAscPlanned ? ` · ASC: ${c.asc}` : ''}${shTxt}${robTxt}`;
        }
      }
    }

    function renderHoldPicker() {
      const list = st.holdSummaryList || [];
      if (!list.length) {
        elHoldPicker.innerHTML = '<span class="vh3d-picker-title">Chưa có cấu trúc Hầm</span>';
        return;
      }
      const selSet = new Set(st.selectedHolds);
      const unitMap = new Map((st.model?.holdUnits || []).map(u => [u.hold.hold, u]));
      const chips = list.map(h => {
        const checked = selSet.has(h.hold);
        const u = unitMap.get(h.hold);
        const isLag = u && u.progress.paceTag === 'LAGGING';
        const craneTxt = h.owners.length ? ` <span class="vh3d-chip-crane" style="opacity:0.8;font-weight:700;">${escHtml(h.owners[0])}</span>` : '';
        const pctTxt = st.cargoMode === 'IMPORT_ONLY'
          ? (h.impTotal > 0 ? `N:${h.impPct}%` : 'N:0')
          : (st.cargoMode === 'EXPORT_ONLY'
              ? (h.expTotal > 0 ? `X:${h.expPct}%` : 'X:0')
              : (h.impTotal > 0 && h.expTotal > 0
                  ? `N:${h.impPct}%·X:${h.expPct}%`
                  : (h.expTotal > 0 ? `X:${h.expPct}%` : (h.impTotal > 0 ? `N:${h.impPct}%` : '0%'))));
        const tip = `${h.label} (Bay ${h.bays.join(',')}) · Nhập: ${h.impDone}/${h.impTotal} (${h.impPct}%) · Xuất: ${h.expDone}/${h.expTotal} (${h.expPct}%)`;
        return `
          <label class="vh3d-chip-check ${checked ? 'checked' : ''} ${isLag ? 'lagging' : ''}" title="${escHtml(tip)}">
            <input type="checkbox" data-hold-cb="${h.hold}" ${checked ? 'checked' : ''}>
            <span>H${String(h.hold).padStart(2, '0')}${craneTxt}</span>
            <span class="vh3d-chip-pct">${pctTxt}</span>
          </label>`;
      }).join('');

      elHoldPicker.innerHTML = `
        <span class="vh3d-picker-title">☑️ Tích Hầm (${selSet.size}/${list.length}):</span>
        ${chips}
        <span class="vh3d-picker-actions">
          <button type="button" class="vh3d-btn sm primary" data-hold-preset="ACTIVE" title="Chọn các hầm còn hàng đang làm">⚡ Đang làm</button>
          <button type="button" class="vh3d-btn sm" data-hold-preset="ALL" title="Hiển thị toàn bộ các hầm dọc thân tàu">🚢 Cả tàu</button>
          <button type="button" class="vh3d-btn sm" data-hold-preset="SINGLE" title="Soi riêng 1 hầm đầu tiên">1 Hầm</button>
        </span>`;
    }

    function renderLegend() {
      const m = st.model;
      if (!m) { elLegendBar.innerHTML = ''; return; }
      const modeBadge = st.cargoMode === 'MIXED'
        ? '<span class="vh3d-badge">🔄 Hỗn hợp: Dỡ nhập tới đâu → Hiện xuất tới đó</span>'
        : (st.cargoMode === 'IMPORT_ONLY'
            ? '<span class="vh3d-badge purple">📥 Chỉ xem Hàng Nhập</span>'
            : '<span class="vh3d-badge ok">📤 Chỉ xem Hàng Xuất</span>');

      const impSwatches = st.cargoMode !== 'EXPORT_ONLY' ? `
        <span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:${IMPORT_COLOR};"></i><span>Nhập còn trên tàu</span></span>
        ${st.showDischargedImp ? `<span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:${IMPORT_COLOR};opacity:0.45;border:1px dashed #4c1d95;"></i><span>Nhập đã dỡ (C)</span></span>` : ''}
      ` : '';

      const ascSwatches = st.cargoMode !== 'IMPORT_ONLY'
        ? (st.showAscPlanned
            ? `<span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:#fff;border:2px solid #1e293b;"></i><span>Dự kiến ASC (B)</span></span>
               <span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:#fff;border:2px solid #d97706;"></i><span>Giữ lại (A)</span></span>`
            : `<span class="vh3d-swatch" style="color:var(--vh-green);border-color:var(--vh-green);"><span>✓ Đã ẩn ASC (Chỉ tiến độ thực tế)</span></span>`)
        : '';

      const robSwatch = st.showRob
        ? `<span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:${ROB_COLOR};"></i><span>ROB suy đoán</span></span>`
        : '';

      let expSwatches = '';
      if (st.cargoMode !== 'IMPORT_ONLY') {
        if (st.colorMode === 'WEIGHT') {
          expSwatches = `<span style="font-weight:850;color:var(--vh-muted);margin-left:4px;">Đã xếp C (Dải tấn):</span>` +
            WEIGHT_BAND_META.map(wb => `<span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:${wb.color};"></i><span>${wb.short}</span></span>`).join('');
        } else {
          const entries = Object.entries(m.podColorMap || {});
          expSwatches = `<span style="font-weight:850;color:var(--vh-muted);margin-left:4px;">Đã xếp C (Cảng POD):</span>` +
            (entries.length
              ? entries.map(([pod, col]) => `<span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:${col};"></i><span>${escHtml(pod)}</span></span>`).join('')
              : `<span class="vh3d-swatch"><i class="vh3d-swatch-box" style="background:#0284c7;"></i><span>Theo Cảng (POD)</span></span>`);
        }
      }

      elLegendBar.innerHTML = `${modeBadge}${impSwatches}${ascSwatches}${robSwatch}${expSwatches}`;
    }

    function renderInspector() {
      const m = st.model;
      const selBlk = (st.selectedBlockId && m) ? m.blocks.find(b => b.id === st.selectedBlockId) : null;
      if (selBlk) {
        const b = selBlk;
        const kindBadge = b.kind === 'LOADED_EXPORT'
          ? '<span class="vh3d-badge ok">✅ Xuất đã xếp (C)</span>'
          : (b.kind === 'PLANNED_ASC'
              ? `<span class="vh3d-badge" style="background:#fff;color:#0f172a;border:1px solid #334155;">📋 Dự kiến ASC (${escHtml(b.jobStatus)})</span>`
              : (b.kind === 'IMPORT'
                  ? `<span class="vh3d-badge purple">📥 ${b.discharged ? 'Nhập đã dỡ (C)' : `Hàng Nhập (${escHtml(b.jobStatus)})`}</span>`
                  : (b.kind === 'SHADOW_40' || b.kind === 'SHADOW_20'
                      ? `<span class="vh3d-badge">🔲 Bóng từ Bay ${escHtml(b.shadowFromBay)}</span>`
                      : '<span class="vh3d-badge" style="background:#334155;color:#fff;">🧱 ROB</span>')));
        const portTxt = (b.kind === 'IMPORT' && b.pol) ? `Xếp: <b>${escHtml(b.pol)}</b> → Dỡ: <b>${escHtml(b.pod)}</b>` : `POD: <b>${escHtml(b.pod)}</b>`;
        elInspector.innerHTML = `
          <div style="display:flex;align-items:center;gap:7px;flex-wrap:wrap;">
            ${kindBadge}
            <span class="vh3d-badge">${escHtml(b.holdLabel)}</span>
            <b>${escHtml(b.cntr || 'ROB suy đoán')}</b>
            <span>· Vị trí: <b style="color:var(--vh-cyan);">${escHtml(b.pos)}</b> (B${b.bay}·R${b.row}·T${b.tier} · ${b.isDeck ? 'Boong' : 'Hầm'})</span>
            <span>· ${portTxt}</span>
            <span>· TL: <b>${b.weight > 0 ? b.weight.toFixed(1) + 'T' : '—'}</b> (${b.weightBand?.label || '—'})</span>
            <span>· ${escHtml(b.size)}</span>
            ${b.crane ? `<span>· Cẩu: <b>${escHtml(b.crane)}</b></span>` : ''}
            ${b.kind !== 'IMPORT' && b.kind !== 'ROB_INFERRED' ? `<span>· Bãi: <b>${escHtml(b.isOffDock ? b.transferPort : b.yardPos)}</b></span>` : ''}
          </div>
          <button type="button" class="vh3d-btn sm" data-focus-hold="${b.holdNo}">🔍 Soi riêng H${String(b.holdNo).padStart(2, '0')}</button>`;
        return;
      }

      const selHoldUnit = (st.selectedHoldNo && m) ? m.holdUnits.find(u => u.hold.hold === st.selectedHoldNo) : null;
      if (selHoldUnit) {
        const p = selHoldUnit.progress;
        const isOnlyThis = st.selectedHolds.length === 1 && st.selectedHolds[0] === p.holdNo;
        elInspector.innerHTML = `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span class="vh3d-badge">🚢 ${escHtml(p.label)} (Bay ${p.bays.join(', ')})</span>
            ${p.ownerCranes.length ? `<span class="vh3d-badge purple">🏗️ ${escHtml(p.ownerCranes.join(' / '))}</span>` : ''}
            <span>📥 Nhập: <b style="color:var(--vh-cyan);">${p.impDone}/${p.impTotal} (${p.impPct}%)</b> · Còn <b>${p.impRemain}</b> (Hầm ${p.impUnderDeckRemain} · Boong ${p.impOnDeckRemain})</span>
            <span>📤 Xuất: <b style="color:var(--vh-green);">${p.expDone}/${p.expTotal} (${p.expPct}%)</b> · Còn <b>${p.expRemain}</b> (Hầm ${p.expUnderDeckRemain} · Boong ${p.expOnDeckRemain})</span>
            <span class="vh3d-badge ok">Tổng tiến độ: ${p.overallPct}%</span>
          </div>
          <div style="display:flex;gap:5px;">
            ${isOnlyThis
              ? `<button type="button" class="vh3d-btn sm primary" data-hold-preset="ALL">🚢 Quay lại Cả tàu</button>`
              : `<button type="button" class="vh3d-btn sm primary" data-focus-hold="${p.holdNo}">🔍 Soi riêng ${escHtml(p.label)}</button>`}
          </div>`;
        return;
      }

      elInspector.innerHTML = `<span style="color:var(--vh-muted);">💡 Rê chuột vào bất kỳ <b>Hầm</b> nào trên 3D để xem tiến độ Nhập/Xuất ngay lập tức · Nhấp đúp Hầm để soi riêng · Bấm vào khối <b>Container</b> để xem chi tiết.</span>`;
    }

    function renderCompareStrip() {
      if (cfg.showCompareStrip === false) return;
      const m = st.model;
      if (!m || !m.holdUnits || !m.holdUnits.length) {
        elCompareWrap.style.display = 'none';
        return;
      }
      elCompareWrap.style.display = 'block';
      const units = m.holdUnits;
      const isMulti = units.length > 1;
      const totImpRem = units.reduce((s, u) => s + u.progress.impRemain, 0);
      const totImpUnder = units.reduce((s, u) => s + u.progress.impUnderDeckRemain, 0);
      const totImpDeck = units.reduce((s, u) => s + u.progress.impOnDeckRemain, 0);
      const totExpRem = units.reduce((s, u) => s + u.progress.expRemain, 0);
      const totExpUnder = units.reduce((s, u) => s + u.progress.expUnderDeckRemain, 0);
      const totExpDeck = units.reduce((s, u) => s + u.progress.expOnDeckRemain, 0);

      const cardsHtml = st.compareCollapsed ? '' : `<div class="vh3d-compare-grid">${units.map(u => {
        const p = u.progress;
        const cls = isMulti ? (p.paceTag === 'LAGGING' ? 'lagging' : (p.paceTag === 'LEADING' ? 'leading' : '')) : '';
        return `
          <div class="vh3d-cmp-card ${cls}" data-focus-hold="${p.holdNo}" title="Bấm để soi riêng ${escHtml(p.label)}">
            <div class="vh3d-cmp-row">
              <strong style="color:var(--vh-cyan);">${escHtml(p.label)} ${p.ownerCranes.length ? `(${escHtml(p.ownerCranes.join('/'))})` : ''}</strong>
              <span class="vh3d-badge ${p.paceTag === 'LAGGING' ? 'err' : (p.paceTag === 'LEADING' ? 'ok' : '')}">${p.overallPct}%</span>
            </div>
            <div style="margin-top:4px;font-size:10.5px;color:var(--vh-muted);">
              <div class="vh3d-cmp-row">
                <span>Nhập: <b style="color:var(--vh-cyan);">${p.impDone}/${p.impTotal}</b> (${p.impPct}%)</span>
                <span>${p.impRemain === 0 ? '<b style="color:var(--vh-green);">✓ Sạch nhập</b>' : `Còn <b>${p.impRemain}</b> (H:${p.impUnderDeckRemain}·B:${p.impOnDeckRemain})`}</span>
              </div>
              <div class="vh3d-prog-track"><div class="vh3d-prog-fill" style="width:${p.impPct}%;background:var(--vh-cyan);"></div></div>
              <div class="vh3d-cmp-row" style="margin-top:3px;">
                <span>Xuất: <b style="color:var(--vh-green);">${p.expDone}/${p.expTotal}</b> (${p.expPct}%)</span>
                <span>${p.expRemain === 0 ? (p.expTotal > 0 ? '<b style="color:var(--vh-green);">✓ Xong</b>' : '0') : `Còn <b>${p.expRemain}</b> (H:${p.expUnderDeckRemain}·B:${p.expOnDeckRemain})`}</span>
              </div>
              <div class="vh3d-prog-track"><div class="vh3d-prog-fill" style="width:${p.expPct}%;background:${p.paceTag === 'LAGGING' ? 'var(--vh-red)' : 'var(--vh-green)'};"></div></div>
            </div>
          </div>`;
      }).join('')}</div>`;

      elCompareWrap.innerHTML = `
        <div class="vh3d-compare-head">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <strong>📊 Tiến độ ${isMulti ? `${units.length} Hầm đang xem` : units[0].progress.label}</strong>
            <span style="font-size:11px;color:var(--vh-muted);">
              📥 <b style="color:var(--vh-cyan);">Nhập còn ${totImpRem}</b> (Hầm: ${totImpUnder} · Boong: ${totImpDeck}) &nbsp;|&nbsp;
              📤 <b style="color:var(--vh-green);">Xuất còn ${totExpRem}</b> (Hầm: ${totExpUnder} · Boong: ${totExpDeck})
            </span>
          </div>
          <button type="button" class="vh3d-btn sm" data-act="toggleCompare">${st.compareCollapsed ? '▼ Mở bảng tiến độ' : '▲ Thu gọn'}</button>
        </div>
        ${cardsHtml}`;
    }

    // ==================== RENDER 3D CANVAS v4 (OFFSCREEN CACHE · O(1) SORT · AABB · 60 FPS) ====================
    function polyBBox(pts) {
      let minX = pts[0].x, maxX = pts[0].x, minY = pts[0].y, maxY = pts[0].y;
      for (let i = 1; i < pts.length; i++) {
        const px = pts[i].x, py = pts[i].y;
        if (px < minX) minX = px;
        if (px > maxX) maxX = px;
        if (py < minY) minY = py;
        if (py > maxY) maxY = py;
      }
      return [minX, minY, maxX, maxY];
    }

    function getSortedZoneList(zoneCache, octantIdx, vx, vz, vy) {
      let cached = zoneCache.octantCache[octantIdx];
      if (!cached) {
        cached = new Map();
        const keys = zoneCache.tierKeysAsc;
        for (let i = 0; i < keys.length; i++) {
          const tk = keys[i];
          cached.set(tk, topoSortTier(zoneCache.byTier.get(tk), vx, vz));
        }
        zoneCache.octantCache[octantIdx] = cached;
      }
      return { map: cached, keys: vy >= 0 ? zoneCache.tierKeysAsc : zoneCache.tierKeysDesc };
    }

    function drawQuadPath(ctx, pts, fill, stroke, lineW) {
      ctx.beginPath();
      ctx.moveTo(pts[0].x, pts[0].y);
      for (let i = 1; i < pts.length; i++) ctx.lineTo(pts[i].x, pts[i].y);
      ctx.closePath();
      if (fill) { ctx.fillStyle = fill; ctx.fill(); }
      if (stroke) { ctx.strokeStyle = stroke; ctx.lineWidth = lineW || 1; ctx.stroke(); }
    }

    const isMobileViewport = () => typeof window !== 'undefined' && (window.innerWidth <= 980 || (window.matchMedia && window.matchMedia('(pointer: coarse)').matches));
    const ctxOpts2d = () => (isMobileViewport() ? { willReadFrequently: true } : undefined);

    function renderBaseScene(fastInteractive) {
      const cRect = elCanvas.getBoundingClientRect();
      const sRect = elStage.getBoundingClientRect();
      const isMob = isMobileViewport();
      const cssW = Math.max(240, Math.floor(cRect.width || sRect.width || 320));
      const cssH = Math.max(200, Math.floor(cRect.height || (isMob ? 330 : sRect.height) || 320));
      const dpr = Math.min(isMob ? 1.25 : 2, window.devicePixelRatio || 1);
      const pixW = Math.floor(cssW * dpr);
      const pixH = Math.floor(cssH * dpr);

      if (elCanvas.width !== pixW || elCanvas.height !== pixH) {
        elCanvas.width = pixW;
        elCanvas.height = pixH;
      }
      if (st.baseCanvas.width !== pixW || st.baseCanvas.height !== pixH) {
        st.baseCanvas.width = pixW;
        st.baseCanvas.height = pixH;
      }

      const ctx = st.baseCanvas.getContext('2d', ctxOpts2d());
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);

      const needHitPolys = !fastInteractive;
      if (needHitPolys) {
        st.hitPolys = [];
        st.holdHitPolys = [];
        st.hitPolysValid = true;
      } else {
        st.hitPolysValid = false;
      }

      const m = st.model;
      const isDark = rootEl.classList.contains('vh3d-dark');

      if (!m || !m.holdUnits || !m.holdUnits.length) {
        st.lastProjFn = null;
        st.lastProjMeta = { cssW, cssH, dpr };
        ctx.fillStyle = isDark ? '#94a3b8' : '#64748b';
        ctx.font = '700 13px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Chưa có dữ liệu vị trí 3D cho tàu này.', cssW / 2, cssH / 2);
        st.sceneDirty = false;
        st.lastFrameFast = fastInteractive;
        return;
      }

      const isMulti = m.holdUnits.length > 1;
      const totalH = (st.zoneFilter === 'HOLD')
        ? Math.max(2.5, m.holdTiers.length * 0.96)
        : (m.deckBaseY + Math.max(1.5, m.deckTiers.length * 0.96));
      const centerX = (m.xMinAll + m.xMaxAll) / 2;
      const centerY = (st.zoneFilter === 'DECK')
        ? (m.deckBaseY + m.deckTiers.length * 0.45)
        : (totalH * 0.46);
      const centerZ = (m.zMinAll + m.zMaxAll) / 2;

      const spanX = Math.max(6, (m.xMaxAll - m.xMinAll) + 1.8);
      const spanY = Math.max(5, totalH + 2.6);
      const spanZ = Math.max(2.6, (m.zMaxAll - m.zMinAll) + 1.8);

      const cy = Math.cos(st.yaw), sy = Math.sin(st.yaw);
      const cp = Math.cos(st.pitch), sp = Math.sin(st.pitch);
      const vx = sy * cp, vy = sp, vz = cy * cp;
      const octantIdx = (vx >= 0 ? 1 : 0) | (vz >= 0 ? 2 : 0);

      const horizSpan = (m.multiLayout === 'ALONG_SHIP' && isMulti)
        ? Math.max(spanX * 1.15, spanZ * 1.08)
        : (spanX * 1.08 + spanZ * 0.34);
      const vertSpan = spanY * 1.18 + spanZ * 0.20;
      const baseScale = Math.min(cssW / horizSpan, cssH / vertSpan) * st.zoom;

      const camDist = Math.max(42, Math.max(spanX, spanY, spanZ) * 3.1);
      const eyeX = centerX + camDist * vx;
      const eyeZ = centerZ + camDist * vz;
      const originX = cssW / 2 + st.panX;
      const originY = cssH / 2 + 4 + st.panY;

      const proj = (x, y, z) => {
        const rx = x - centerX, ry = y - centerY, rz = z - centerZ;
        const x1 = rx * cy - rz * sy;
        const z1 = rx * sy + rz * cy;
        const y2 = ry * cp - z1 * sp;
        const z2 = ry * sp + z1 * cp;
        const persp = camDist / Math.max(8, camDist - z2);
        return { x: originX + x1 * baseScale * persp, y: originY - y2 * baseScale * persp, z: z2 };
      };

      st.lastProjFn = proj;
      st.lastProjMeta = { cssW, cssH, dpr, vx, vy, vz, baseScale, originX, originY, centerX, centerY, centerZ };

      // Adaptive LOD: khi xoay nhanh trên tàu lớn (>450 khối), tạm ẩn chữ nhỏ để giữ mượt 60fps
      const skipTinyText = fastInteractive && m.blocks.length > 450;

      // Đường tham chiếu Mặt Boong khi Xếp ngang so sánh
      if (isMulti && m.multiLayout === 'SIDE_BY_SIDE' && st.zoneFilter !== 'HOLD') {
        const refY = m.deckBaseY - 0.12;
        const refZ = vz >= 0 ? m.zMaxAll + 0.1 : m.zMinAll - 0.1;
        const pL = proj(m.xMinAll - 0.6, refY, refZ);
        const pR = proj(m.xMaxAll + 0.6, refY, refZ);
        ctx.save();
        ctx.setLineDash([6, 4]);
        ctx.strokeStyle = isDark ? 'rgba(56,189,248,0.45)' : 'rgba(2,132,199,0.45)';
        ctx.lineWidth = 1.4;
        ctx.beginPath(); ctx.moveTo(pL.x, pL.y); ctx.lineTo(pR.x, pR.y); ctx.stroke();
        ctx.restore();
      }

      const drawContainerBlock = (b) => {
        const vis = b._vis;
        if (!vis) return;
        const c000 = proj(b.x0, b.y0, b.z0), c100 = proj(b.x1, b.y0, b.z0);
        const c110 = proj(b.x1, b.y1, b.z0), c010 = proj(b.x0, b.y1, b.z0);
        const c001 = proj(b.x0, b.y0, b.z1), c101 = proj(b.x1, b.y0, b.z1);
        const c111 = proj(b.x1, b.y1, b.z1), c011 = proj(b.x0, b.y1, b.z1);

        // Frustum culling nhanh ngoài viewport
        const minX = Math.min(c000.x, c100.x, c110.x, c010.x, c001.x, c101.x, c111.x, c011.x);
        const maxX = Math.max(c000.x, c100.x, c110.x, c010.x, c001.x, c101.x, c111.x, c011.x);
        const minY = Math.min(c000.y, c100.y, c110.y, c010.y, c001.y, c101.y, c111.y, c011.y);
        const maxY = Math.max(c000.y, c100.y, c110.y, c010.y, c001.y, c101.y, c111.y, c011.y);
        if (maxX < -12 || minX > cssW + 12 || maxY < -12 || minY > cssH + 12) return;

        const needSave = vis.alpha < 1 || vis.isShadow;
        if (needSave) {
          ctx.save();
          if (vis.alpha < 1) ctx.globalAlpha = vis.alpha;
          if (vis.isShadow) ctx.setLineDash([4, 3]);
        }

        const borderW = vis.isShadow ? 1.4 : (vis.isWhiteBg ? 1.35 : 0.95);
        const sidePoly = vx >= 0 ? [c111, c110, c100, c101] : [c010, c011, c001, c000];
        const frontPoly = vz >= 0 ? [c011, c111, c101, c001] : [c110, c010, c000, c100];
        const topPoly = vy >= 0 ? [c010, c110, c111, c011] : [c001, c101, c100, c000];

        drawQuadPath(ctx, sidePoly, vis.sideCol, vis.strokeCol, borderW);
        drawQuadPath(ctx, frontPoly, vis.baseCol, vis.strokeCol, borderW);
        drawQuadPath(ctx, topPoly, vis.topCol, vis.strokeCol, borderW);

        if (!skipTinyText && (maxX - minX) >= 16 && (maxY - minY) >= 11) {
          if (vy > 0.88) {
            drawFaceText(ctx, c010, c110, c011, vis.line1, vis.line2, vis.textCol, vis.isWhiteBg);
          } else if (Math.abs(vx) > Math.abs(vz) * 1.25) {
            const sideTL = vx >= 0 ? c111 : c010, sideTR = vx >= 0 ? c110 : c011, sideBL = vx >= 0 ? c101 : c000;
            drawFaceText(ctx, sideTL, sideTR, sideBL, vis.line1, vis.line2, vis.textCol, vis.isWhiteBg);
          } else {
            const frontTL = vz >= 0 ? c011 : c110, frontTR = vz >= 0 ? c111 : c010, frontBL = vz >= 0 ? c001 : c100;
            drawFaceText(ctx, frontTL, frontTR, frontBL, vis.line1, vis.line2, vis.textCol, vis.isWhiteBg);
          }
        }

        if (needSave) ctx.restore();
        if (needHitPolys) {
          st.hitPolys.push({
            block: b,
            bbox: [minX, minY, maxX, maxY],
            polys: [frontPoly, topPoly, sidePoly]
          });
        }
      };

      const orderedUnits = [...m.holdUnits].sort((a, b) => {
        if (m.multiLayout === 'SIDE_BY_SIDE') return Math.abs(b.centerX - eyeX) - Math.abs(a.centerX - eyeX);
        if (m.multiLayout === 'ALONG_SHIP') return Math.abs(b.centerZ - eyeZ) - Math.abs(a.centerZ - eyeZ);
        return 0;
      });

      const floatingHeaders = [];

      for (let ui = 0; ui < orderedUnits.length; ui++) {
        const u = orderedUnits[ui];
        const { xMinFrame, xMaxFrame, zMinFrame, zMaxFrame, centerZ: uCz, progress } = u;

        // 1. Đáy hầm & lưới Row
        if (st.zoneFilter !== 'DECK') {
          const floorPts = [
            proj(xMinFrame, 0, zMinFrame), proj(xMaxFrame, 0, zMinFrame),
            proj(xMaxFrame, 0, zMaxFrame), proj(xMinFrame, 0, zMaxFrame)
          ];
          const isLag = progress.paceTag === 'LAGGING';
          const isLead = progress.paceTag === 'LEADING';
          const floorFill = isLag ? (isDark ? 'rgba(220,38,38,0.22)' : 'rgba(220,38,38,0.10)')
            : (isLead ? (isDark ? 'rgba(16,185,129,0.18)' : 'rgba(5,150,105,0.10)')
              : (isDark ? 'rgba(30,41,59,0.55)' : 'rgba(148,163,184,0.22)'));
          const floorStroke = isLag ? '#ef4444' : (isLead ? '#10b981' : (isDark ? '#334155' : '#94a3b8'));
          drawQuadPath(ctx, floorPts, floorFill, floorStroke, (isLag || isLead) ? 1.8 : 1.1);
          if (needHitPolys) st.holdHitPolys.push({ holdUnit: u, bbox: polyBBox(floorPts), poly: floorPts });

          ctx.lineWidth = 0.7;
          ctx.strokeStyle = isDark ? 'rgba(148,163,184,0.16)' : 'rgba(100,116,139,0.22)';
          const showEveryRow = m.holdUnits.length <= 3;
          const fRows = m.holdRows || m.rows;
          const fCenter = m.holdRowCenterOffset;
          const showRowLabels = (m.multiLayout !== 'ALONG_SHIP' || u === m.holdUnits[m.holdUnits.length - 1]);
          for (let idx = 0; idx < fRows.length; idx++) {
            const cx = u.offsetX + idx - fCenter;
            const p1 = proj(cx - 0.5, 0, zMinFrame), p2 = proj(cx - 0.5, 0, zMaxFrame);
            ctx.beginPath(); ctx.moveTo(p1.x, p1.y); ctx.lineTo(p2.x, p2.y); ctx.stroke();
            if ((showEveryRow || idx % 2 === 0) && showRowLabels) {
              const lblZ = vz >= 0 ? zMaxFrame + 0.30 : zMinFrame - 0.30;
              const lp = proj(cx, 0, lblZ);
              ctx.fillStyle = isDark ? '#94a3b8' : '#334155';
              ctx.font = `800 ${isMulti ? 9 : 10}px Inter, sans-serif`;
              ctx.textAlign = 'center';
              ctx.fillText(fRows[idx], lp.x, lp.y + 4);
            }
          }

          const underFps = u.worldFootprints40 || [];
          for (let fi = 0; fi < underFps.length; fi++) {
            const fp = underFps[fi];
            if (fp.isDeck) continue;
            const padPts = [proj(fp.x0, 0.02, fp.z0), proj(fp.x1, 0.02, fp.z0), proj(fp.x1, 0.02, fp.z1), proj(fp.x0, 0.02, fp.z1)];
            ctx.save(); ctx.setLineDash([3, 2]);
            drawQuadPath(ctx, padPts, isDark ? 'rgba(56,189,248,0.14)' : 'rgba(2,132,199,0.12)', isDark ? 'rgba(56,189,248,0.45)' : 'rgba(2,132,199,0.45)', 0.9);
            ctx.restore();
          }
        }

        // 2. Nắp hầm 3D tách riêng từng hầm (có nâng bậc T82/T84)
        const drawHatchCoverSlab = () => {
          if (st.zoneFilter === 'HOLD') return;
          const uDeckY = u.unitDeckBaseY !== undefined ? u.unitDeckBaseY : m.deckBaseY;
          const isStepped = (u.deckStepTiers || 0) > 0;
          const yBot = uDeckY - 0.36, yTop = uDeckY - 0.08;
          const xL = xMinFrame - 0.22, xR = xMaxFrame + 0.22;

          if (isStepped) {
            const baseBot = m.deckBaseY - 0.36;
            ctx.save(); ctx.setLineDash([3, 3]);
            ctx.strokeStyle = isDark ? 'rgba(56,189,248,0.55)' : 'rgba(2,132,199,0.58)';
            ctx.lineWidth = 1.25;
            const corners = [[xL, zMinFrame], [xR, zMinFrame], [xR, zMaxFrame], [xL, zMaxFrame]];
            for (let ci = 0; ci < 4; ci++) {
              const pTop = proj(corners[ci][0], yBot, corners[ci][1]);
              const pLow = proj(corners[ci][0], baseBot, corners[ci][1]);
              ctx.beginPath(); ctx.moveTo(pTop.x, pTop.y); ctx.lineTo(pLow.x, pLow.y); ctx.stroke();
            }
            ctx.restore();
          }

          const deckTop = [proj(xL, yTop, zMinFrame), proj(xR, yTop, zMinFrame), proj(xR, yTop, zMaxFrame), proj(xL, yTop, zMaxFrame)];
          const deckFront = vz >= 0
            ? [proj(xL, yTop, zMaxFrame), proj(xR, yTop, zMaxFrame), proj(xR, yBot, zMaxFrame), proj(xL, yBot, zMaxFrame)]
            : [proj(xR, yTop, zMinFrame), proj(xL, yTop, zMinFrame), proj(xL, yBot, zMinFrame), proj(xR, yBot, zMinFrame)];
          const sideX = vx >= 0 ? xR : xL;
          const deckSide = vx >= 0
            ? [proj(sideX, yTop, zMaxFrame), proj(sideX, yTop, zMinFrame), proj(sideX, yBot, zMinFrame), proj(sideX, yBot, zMaxFrame)]
            : [proj(sideX, yTop, zMinFrame), proj(sideX, yTop, zMaxFrame), proj(sideX, yBot, zMaxFrame), proj(sideX, yBot, zMinFrame)];

          const frontFill = isStepped ? (isDark ? 'rgba(30,64,115,0.92)' : 'rgba(15,58,108,0.86)') : (isDark ? 'rgba(71,85,105,0.85)' : 'rgba(51,65,85,0.78)');
          const sideFill = isStepped ? (isDark ? 'rgba(23,51,94,0.94)' : 'rgba(12,45,86,0.88)') : (isDark ? 'rgba(51,65,85,0.88)' : 'rgba(30,41,59,0.82)');
          const topFill = isStepped ? (isDark ? 'rgba(56,189,248,0.26)' : 'rgba(2,132,199,0.18)') : (isDark ? 'rgba(100,116,139,0.32)' : 'rgba(56,189,248,0.18)');
          const sStroke = isStepped ? (isDark ? '#38bdf8' : '#0284c7') : '#0f172a';
          const topStroke = isStepped ? (isDark ? '#38bdf8' : '#0284c7') : (isDark ? '#64748b' : '#0284c7');

          if (vy >= 0) {
            drawQuadPath(ctx, deckSide, sideFill, sStroke, 1);
            drawQuadPath(ctx, deckFront, frontFill, sStroke, 1);
            drawQuadPath(ctx, deckTop, topFill, topStroke, 1.15);
          } else {
            drawQuadPath(ctx, deckTop, topFill, topStroke, 1.15);
            drawQuadPath(ctx, deckSide, sideFill, sStroke, 1);
            drawQuadPath(ctx, deckFront, frontFill, sStroke, 1);
          }
          if (needHitPolys) {
            st.holdHitPolys.push({ holdUnit: u, bbox: polyBBox(deckTop), poly: deckTop });
            st.holdHitPolys.push({ holdUnit: u, bbox: polyBBox(deckFront), poly: deckFront });
          }

          const isSideView = Math.abs(vx) > Math.abs(vz) * 1.15;
          const badgePt = isSideView
            ? proj(sideX, (yTop + yBot) / 2, (zMinFrame + zMaxFrame) / 2)
            : proj((xL + xR) / 2, (yTop + yBot) / 2, vz >= 0 ? zMaxFrame : zMinFrame);
          ctx.font = '850 8.5px Inter, sans-serif';
          ctx.textAlign = 'center';
          ctx.fillStyle = '#e0f2fe';
          ctx.fillText(`T${String(u.unitDeckMinTier).padStart(2, '0')}`, badgePt.x, badgePt.y + 3);

          const deckFps = u.worldFootprints40 || [];
          for (let fi = 0; fi < deckFps.length; fi++) {
            const fp = deckFps[fi];
            if (!fp.isDeck) continue;
            const padPts = [proj(fp.x0, yTop + 0.02, fp.z0), proj(fp.x1, yTop + 0.02, fp.z0), proj(fp.x1, yTop + 0.02, fp.z1), proj(fp.x0, yTop + 0.02, fp.z1)];
            ctx.save(); ctx.setLineDash([3, 2]);
            drawQuadPath(ctx, padPts, isDark ? 'rgba(56,189,248,0.18)' : 'rgba(2,132,199,0.15)', isDark ? 'rgba(56,189,248,0.55)' : 'rgba(2,132,199,0.50)', 0.9);
            ctx.restore();
          }
        };

        const drawZoneCached = (zoneCache) => {
          const { map, keys } = getSortedZoneList(zoneCache, octantIdx, vx, vz, vy);
          for (let ki = 0; ki < keys.length; ki++) {
            const arr = map.get(keys[ki]);
            if (!arr) continue;
            for (let bi = 0; bi < arr.length; bi++) drawContainerBlock(arr[bi]);
          }
        };

        if (vy >= 0) {
          drawZoneCached(u._underCache);
          drawHatchCoverSlab();
          drawZoneCached(u._deckCache);
        } else {
          drawZoneCached(u._deckCache);
          drawHatchCoverSlab();
          drawZoneCached(u._underCache);
        }

        const topY = (st.zoneFilter === 'HOLD')
          ? (Math.max(1, m.holdTiers.length) * 0.96 + 0.55)
          : (m.deckBaseY + Math.max(1, m.deckTiers.length) * 0.96 + 0.55);
        floatingHeaders.push({ u, pt: proj(u.centerX, topY, uCz) });
      }

      // 3. Thước Tier mép trái & nhãn NẮP HẦM / PORT / STBD / BOW / STERN
      ctx.font = '800 9.5px Inter, sans-serif';
      ctx.fillStyle = isDark ? '#94a3b8' : '#475569';
      ctx.textAlign = 'right';
      const rulerX = m.xMinAll - 0.22;
      const rulerZ = vz >= 0 ? m.zMaxAll : m.zMinAll;
      if (st.zoneFilter !== 'DECK') {
        m.holdTiers.forEach((t, i) => {
          const p = proj(rulerX, i * 0.96 + 0.44, rulerZ);
          ctx.fillText(`T${String(t).padStart(2, '0')}`, p.x, p.y + 3);
        });
      }
      if (st.zoneFilter !== 'HOLD') {
        m.deckTiers.forEach((t, i) => {
          const p = proj(rulerX, m.deckBaseY + i * 0.96 + 0.44, rulerZ);
          ctx.fillText(`T${String(t).padStart(2, '0')}`, p.x, p.y + 3);
        });
        const dLbl = proj(m.xMaxAll + 0.45, m.deckBaseY - 0.08, centerZ);
        ctx.fillStyle = isDark ? '#38bdf8' : '#0c2340';
        ctx.font = '850 9.5px Inter, sans-serif';
        ctx.textAlign = 'left';
        const hatchTxt = m.steppedDeckTiers.length > 1
          ? `NẮP HẦM (${m.steppedDeckTiers.map(t => 'T' + String(t).padStart(2, '0')).join(' / ')})`
          : `NẮP HẦM (≥T${String(m.effDeckMin).padStart(2, '0')})`;
        ctx.fillText(hatchTxt, dLbl.x, dLbl.y);
      }

      if (!isMulti || m.multiLayout === 'ALONG_SHIP') {
        const portLbl = proj(m.xMinAll - 0.55, 0, centerZ);
        const stbdLbl = proj(m.xMaxAll + 0.55, 0, centerZ);
        ctx.font = '900 10px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#0284c7'; ctx.fillText('PORT (TRÁI)', portLbl.x, portLbl.y);
        ctx.fillStyle = '#059669'; ctx.fillText('STBD (PHẢI)', stbdLbl.x, stbdLbl.y);
      }
      if (isMulti && m.multiLayout === 'ALONG_SHIP') {
        const bowP = proj(centerX, 0, m.zMinAll - 0.65);
        const sternP = proj(centerX, 0, m.zMaxAll + 0.65);
        ctx.font = '900 10.5px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = '#0284c7'; ctx.fillText('▲ MŨI TÀU (BOW)', bowP.x, bowP.y);
        ctx.fillStyle = '#f59e0b'; ctx.fillText('▼ LÁI TÀU (STERN)', sternP.x, sternP.y);
      }

      // 4. Vẽ nhãn nổi từng Hầm (đăng ký vùng hit)
      if (!st.hideFloatingLabels) {
        floatingHeaders.forEach(({ u, pt }) => {
          const pr = u.progress;
          const isLag = pr.paceTag === 'LAGGING';
          const isLead = pr.paceTag === 'LEADING';
          const craneTxt = pr.ownerCranes.length ? ` · ${pr.ownerCranes.join('/')}` : '';
          const impPart = pr.impTotal > 0 ? `N:${pr.impPct}%(${pr.impRemain})` : 'N:0';
          const expPart = pr.expTotal > 0 ? `X:${pr.expPct}%(${pr.expRemain})` : 'X:—';
          const line1 = `H${String(pr.holdNo).padStart(2, '0')}${craneTxt} · ${impPart} · ${expPart}`;

          ctx.save();
          ctx.font = '850 10px Inter, sans-serif';
          const tw = ctx.measureText(line1).width + 14;
          const th = 20;
          const bx = Math.max(6, Math.min(cssW - tw - 6, pt.x - tw / 2));
          const by = Math.max(34, pt.y - th / 2);

          ctx.fillStyle = isLag ? 'rgba(220,38,38,0.92)' : (isLead ? 'rgba(5,150,105,0.90)' : 'rgba(15,23,42,0.82)');
          ctx.beginPath();
          if (ctx.roundRect) ctx.roundRect(bx, by, tw, th, 7); else ctx.rect(bx, by, tw, th);
          ctx.fill();
          ctx.strokeStyle = 'rgba(255,255,255,0.28)';
          ctx.lineWidth = 1;
          ctx.stroke();

          ctx.fillStyle = '#ffffff';
          ctx.textAlign = 'center';
          ctx.textBaseline = 'middle';
          ctx.fillText(line1, bx + tw / 2, by + th / 2 + 0.5);
          ctx.restore();

          if (needHitPolys) {
            st.holdHitPolys.push({
              holdUnit: u,
              bbox: [bx, by, bx + tw, by + th],
              poly: [{ x: bx, y: by }, { x: bx + tw, y: by }, { x: bx + tw, y: by + th }, { x: bx, y: by + th }]
            });
          }
        });
      }

      if (m.blocks.length === 0) {
        ctx.fillStyle = isDark ? '#94a3b8' : '#64748b';
        ctx.font = '700 12.5px Inter, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('Chưa có container trong các Hầm đang chọn (theo bộ lọc hiện tại).', cssW / 2, cssH / 2);
      }

      st.sceneDirty = false;
      st.lastFrameFast = fastInteractive;
    }

    // Lớp phủ nhẹ (<0.5ms): dán Base Canvas + viền sáng Hầm/Container + thẻ Callout
    function compositeOverlay() {
      const meta = st.lastProjMeta;
      if (!meta) return;
      const { cssW, cssH, dpr, vx, vy, vz } = meta;
      const ctx = elCanvas.getContext('2d', ctxOpts2d());
      ctx.setTransform(1, 0, 0, 1, 0, 0);
      ctx.clearRect(0, 0, elCanvas.width, elCanvas.height);
      ctx.drawImage(st.baseCanvas, 0, 0);

      const m = st.model;
      const proj = st.lastProjFn;
      if (!m || !proj) {
        st.overlayDirty = false;
        return;
      }

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      const isDark = rootEl.classList.contains('vh3d-dark');

      // Highlight Hầm đang hover / ghim
      const activeHoldNo = (!st.hoveredBlockId && !st.selectedBlockId)
        ? (st.hoveredHoldNo || st.selectedHoldNo)
        : null;
      const activeHoldUnit = activeHoldNo ? st.holdUnitMap.get(activeHoldNo) : null;
      if (activeHoldUnit) {
        const u = activeHoldUnit;
        if (st.zoneFilter !== 'DECK') {
          const floorPts = [
            proj(u.xMinFrame, 0, u.zMinFrame), proj(u.xMaxFrame, 0, u.zMinFrame),
            proj(u.xMaxFrame, 0, u.zMaxFrame), proj(u.xMinFrame, 0, u.zMaxFrame)
          ];
          drawQuadPath(ctx, floorPts, isDark ? 'rgba(56,189,248,0.16)' : 'rgba(2,132,199,0.14)', '#38bdf8', 2.4);
        }
        if (st.zoneFilter !== 'HOLD') {
          const uDeckY = u.unitDeckBaseY !== undefined ? u.unitDeckBaseY : m.deckBaseY;
          const yTop = uDeckY - 0.08;
          const xL = u.xMinFrame - 0.22, xR = u.xMaxFrame + 0.22;
          const deckTop = [proj(xL, yTop, u.zMinFrame), proj(xR, yTop, u.zMinFrame), proj(xR, yTop, u.zMaxFrame), proj(xL, yTop, u.zMaxFrame)];
          drawQuadPath(ctx, deckTop, isDark ? 'rgba(56,189,248,0.20)' : 'rgba(2,132,199,0.16)', '#38bdf8', 2.2);
        }
      }

      // Highlight Container đang chọn / hover
      const hlIds = [];
      if (st.selectedBlockId) hlIds.push(st.selectedBlockId);
      if (st.hoveredBlockId && st.hoveredBlockId !== st.selectedBlockId) hlIds.push(st.hoveredBlockId);
      for (let i = 0; i < hlIds.length; i++) {
        const b = st.blockMap.get(hlIds[i]);
        if (!b) continue;
        const c000 = proj(b.x0, b.y0, b.z0), c100 = proj(b.x1, b.y0, b.z0);
        const c110 = proj(b.x1, b.y1, b.z0), c010 = proj(b.x0, b.y1, b.z0);
        const c001 = proj(b.x0, b.y0, b.z1), c101 = proj(b.x1, b.y0, b.z1);
        const c111 = proj(b.x1, b.y1, b.z1), c011 = proj(b.x0, b.y1, b.z1);
        const sidePoly = vx >= 0 ? [c111, c110, c100, c101] : [c010, c011, c001, c000];
        const frontPoly = vz >= 0 ? [c011, c111, c101, c001] : [c110, c010, c000, c100];
        const topPoly = vy >= 0 ? [c010, c110, c111, c011] : [c001, c101, c100, c000];
        const strokeCol = (b.id === st.selectedBlockId) ? '#facc15' : '#38bdf8';
        drawQuadPath(ctx, sidePoly, 'rgba(56,189,248,0.18)', strokeCol, 2.2);
        drawQuadPath(ctx, frontPoly, 'rgba(56,189,248,0.22)', strokeCol, 2.4);
        drawQuadPath(ctx, topPoly, 'rgba(56,189,248,0.24)', strokeCol, 2.2);
      }

      // Thẻ Callout chi tiết Container hoặc Tiến độ Hầm
      const activeBlockId = st.hoveredBlockId || st.selectedBlockId;
      const activeBlock = activeBlockId ? st.blockMap.get(activeBlockId) : null;
      if (activeBlock) {
        const b = activeBlock;
        const anchor = proj((b.x0 + b.x1) / 2, b.y1, (b.z0 + b.z1) / 2);
        const kindMeta = b.kind === 'IMPORT'
          ? { ico: '📥', txt: b.discharged ? 'Nhập đã dỡ (C)' : `Hàng Nhập (${b.jobStatus})`, col: '#a78bfa' }
          : (b.kind === 'LOADED_EXPORT'
              ? { ico: '✅', txt: 'Xuất đã xếp (C)', col: '#34d399' }
              : (b.kind === 'PLANNED_ASC'
                  ? { ico: '📋', txt: `Dự kiến ASC (${b.jobStatus})`, col: '#38bdf8' }
                  : (b.kind === 'SHADOW_40' || b.kind === 'SHADOW_20'
                      ? { ico: '🔲', txt: `Bóng từ Bay ${b.shadowFromBay}`, col: '#38bdf8' }
                      : { ico: '🧱', txt: b.isExplicitRob ? 'ROB để lại' : 'ROB suy đoán', col: '#94a3b8' })));

        const cLine1 = `${kindMeta.ico} ${b.cntr || 'ROB suy đoán'} · ${kindMeta.txt} · ${b.holdLabel}`;
        const portTxt = (b.kind === 'IMPORT' && b.pol) ? `Xếp: ${b.pol} → Dỡ: ${b.pod}` : `POD: ${b.pod}`;
        const cLine2 = `Vị trí: ${b.pos} (B${b.bay}·R${b.row}·T${b.tier} · ${b.isDeck ? 'Boong' : 'Dưới hầm'}) · ${portTxt}`;
        const extra = [
          `${b.size}${b.iso ? '/' + b.iso : ''}`,
          `TL: ${b.weight > 0 ? b.weight.toFixed(1) + 'T' : '—'} (${b.weightBand?.short || '—'})`
        ];
        if (b.crane) extra.push(`Cẩu: ${b.crane}`);
        if (b.kind !== 'IMPORT' && b.kind !== 'ROB_INFERRED') extra.push(`Bãi: ${b.isOffDock ? b.transferPort : b.yardPos}`);
        if (b.kind === 'IMPORT' && !b.discharged && b.waitingExports?.length) {
          extra.push(`⏳ Dỡ xong → Xuất: ${b.waitingExports[0].cntr || 'ASC'} (${b.waitingExports[0].pod})`);
        } else if (b.replacedImport) {
          extra.push(`🔄 Sau dỡ nhập: ${b.replacedImport}`);
        }
        drawFloatingCallout(ctx, cssW, cssH, anchor, kindMeta.col, cLine1, cLine2, extra.join(' · '));
      } else if (st.hoveredHoldNo) {
        const hovUnit = st.holdUnitMap.get(st.hoveredHoldNo);
        if (hovUnit) {
          const p = hovUnit.progress;
          const uDeckY = (st.zoneFilter === 'HOLD') ? 0.5 : (hovUnit.unitDeckBaseY || m.deckBaseY);
          const anchor = proj(hovUnit.centerX, uDeckY, hovUnit.centerZ);
          const accent = p.paceTag === 'LAGGING' ? '#ef4444' : (p.paceTag === 'LEADING' ? '#10b981' : '#38bdf8');
          const cTxt = p.ownerCranes.length ? ` · Cẩu ${p.ownerCranes.join('/')}` : '';
          const hLine1 = `🚢 ${p.label} (Bay ${p.bays.join(', ')})${cTxt} · Tổng: ${p.doneAll}/${p.totalAll} (${p.overallPct}%)`;
          const hLine2 = `📥 Nhập: ${p.impDone}/${p.impTotal} (${p.impPct}%) · Còn ${p.impRemain} (Hầm: ${p.impUnderDeckRemain} · Boong: ${p.impOnDeckRemain})`;
          const hLine3 = `📤 Xuất: ${p.expDone}/${p.expTotal} (${p.expPct}%) · Còn ${p.expRemain} (Hầm: ${p.expUnderDeckRemain} · Boong: ${p.expOnDeckRemain}) · B:${p.expReadyB}/A:${p.expHoldA} · Đúp-click soi Hầm`;
          drawFloatingCallout(ctx, cssW, cssH, anchor, accent, hLine1, hLine2, hLine3);
        }
      }

      st.overlayDirty = false;
    }

    function drawFloatingCallout(ctx, cssW, cssH, anchor, accentCol, line1, line2, line3) {
      ctx.save();
      ctx.font = '850 11px Inter, sans-serif';
      const w1 = ctx.measureText(line1).width;
      ctx.font = '700 10px Inter, sans-serif';
      const w2 = ctx.measureText(line2).width;
      ctx.font = '600 9.8px Inter, sans-serif';
      const w3 = ctx.measureText(line3).width;

      const cardW = Math.min(cssW - 16, Math.max(w1, w2, w3) + 22);
      const cardH = 54;
      const gap = 26;
      let cardX = Math.max(8, Math.min(cssW - cardW - 8, anchor.x - cardW / 2));
      let cardY = anchor.y - cardH - gap;
      let attachY = cardY + cardH;
      if (cardY < 34) {
        cardY = Math.min(cssH - cardH - 44, anchor.y + 20);
        attachY = cardY;
      }
      const attachX = Math.max(cardX + 12, Math.min(cardX + cardW - 12, anchor.x));

      ctx.strokeStyle = accentCol;
      ctx.lineWidth = 1.3;
      ctx.beginPath(); ctx.moveTo(attachX, attachY); ctx.lineTo(anchor.x, anchor.y); ctx.stroke();

      ctx.fillStyle = accentCol;
      ctx.beginPath(); ctx.arc(anchor.x, anchor.y, 3.4, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = '#ffffff'; ctx.lineWidth = 1.1; ctx.stroke();

      ctx.shadowColor = 'rgba(0,0,0,0.35)';
      ctx.shadowBlur = 10; ctx.shadowOffsetY = 3;
      ctx.fillStyle = 'rgba(15,23,42,0.95)';
      ctx.beginPath();
      if (ctx.roundRect) ctx.roundRect(cardX, cardY, cardW, cardH, 8); else ctx.rect(cardX, cardY, cardW, cardH);
      ctx.fill();
      ctx.shadowColor = 'transparent';
      ctx.strokeStyle = accentCol; ctx.lineWidth = 1.4; ctx.stroke();

      ctx.textAlign = 'left'; ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff'; ctx.font = '850 11px Inter, sans-serif';
      ctx.fillText(line1, cardX + 10, cardY + 13, cardW - 18);
      ctx.fillStyle = '#7dd3fc'; ctx.font = '700 10px Inter, sans-serif';
      ctx.fillText(line2, cardX + 10, cardY + 28, cardW - 18);
      ctx.fillStyle = '#cbd5e1'; ctx.font = '600 9.8px Inter, sans-serif';
      ctx.fillText(line3, cardX + 10, cardY + 42, cardW - 18);
      ctx.restore();
    }

    // Vòng lặp rAF theo yêu cầu (0% CPU khi đứng yên, 60fps mượt khi xoay/easing/quán tính)
    let rafId = null;
    let lastRafTs = 0;

    function scheduleRender() {
      if (st.destroyed || rafId !== null) return;
      lastRafTs = performance.now();
      rafId = requestAnimationFrame(renderFrame);
    }

    function invalidateScene(immediateFull) {
      st.sceneDirty = true;
      st.overlayDirty = true;
      if (immediateFull) st.lastFrameFast = false;
      scheduleRender();
    }

    function invalidateOverlay() {
      st.overlayDirty = true;
      scheduleRender();
    }

    function drawScene() {
      invalidateScene(true);
    }

    const onHostMenuToggle = (ev) => {
      if (st.destroyed) return;
      const isOpen = Boolean(ev && ev.detail && ev.detail.open);
      if (!isOpen && !document.hidden && !window.__CHP_FRAME_HIDDEN__) {
        invalidateScene(true);
      }
    };
    window.addEventListener('chp-menu-toggle', onHostMenuToggle);

    function isHostMenuOverlayOpen() {
      if (window.__CHP_MENU_OPEN__) return true;
      const b = document.body;
      return Boolean(b && (b.classList.contains('nav-open') || b.classList.contains('hp-side-peek')));
    }

    let lastMobDrawTs = 0;
    function renderFrame(now) {
      rafId = null;
      if (st.destroyed || document.hidden || window.__CHP_FRAME_HIDDEN__ || isHostMenuOverlayOpen()) return;
      if (isMobileViewport() && st.autoRotate && !st.dragging && st.activePointers.size === 0 && !st.camAnim) {
        if ((now - lastMobDrawTs) < 48) {
          rafId = requestAnimationFrame(renderFrame);
          return;
        }
        lastMobDrawTs = now;
      }
      const dt = Math.min(0.06, Math.max(0.001, (now - lastRafTs) / 1000));
      lastRafTs = now;

      let moving = false;

      // 1. Camera Easing animation (cubic ease-out)
      if (st.camAnim) {
        const t = Math.min(1, (now - st.camAnim.startTs) / st.camAnim.dur);
        const ease = 1 - Math.pow(1 - t, 3);
        const { from, to } = st.camAnim;
        st.yaw = from.yaw + (to.yaw - from.yaw) * ease;
        st.pitch = from.pitch + (to.pitch - from.pitch) * ease;
        st.zoom = from.zoom + (to.zoom - from.zoom) * ease;
        st.panX = from.panX + (to.panX - from.panX) * ease;
        st.panY = from.panY + (to.panY - from.panY) * ease;
        clampPan();
        st.sceneDirty = true;
        st.overlayDirty = true;
        if (t >= 1) st.camAnim = null;
        else moving = true;
      } else if (!st.dragging && st.activePointers.size === 0) {
        // 2. Quán tính xoay / kéo mượt (Inertia damping)
        const hasVel = cfg.enableDamping && (Math.abs(st.velYaw) > 0.0002 || Math.abs(st.velPitch) > 0.0002 || Math.abs(st.velPanX) > 0.08 || Math.abs(st.velPanY) > 0.08);
        if (hasVel) {
          const decay = Math.pow(0.08, dt);
          st.yaw += st.velYaw * (dt * 60);
          st.pitch = Math.max(-0.25, Math.min(1.28, st.pitch + st.velPitch * (dt * 60)));
          st.panX += st.velPanX * (dt * 60);
          st.panY += st.velPanY * (dt * 60);
          clampPan();
          st.velYaw *= decay;
          st.velPitch *= decay;
          st.velPanX *= decay;
          st.velPanY *= decay;
          st.sceneDirty = true;
          st.overlayDirty = true;
          moving = true;
        } else {
          st.velYaw = 0; st.velPitch = 0; st.velPanX = 0; st.velPanY = 0;
        }

        // 3. Tự xoay trình chiếu 360°
        if (st.autoRotate && !document.hidden && st.model?.holdUnits?.length) {
          const spd = AUTO_ROTATE_SPEEDS[st.autoRotateSpeedIdx] || AUTO_ROTATE_SPEEDS[1];
          st.yaw = (st.yaw + spd.rad * dt) % (Math.PI * 2);
          st.sceneDirty = true;
          st.overlayDirty = true;
          moving = true;
        }
      }

      const fastNow = Boolean(st.dragging || st.activePointers.size >= 2 || moving);

      if (st.sceneDirty) {
        renderBaseScene(fastNow);
        compositeOverlay();
      } else if (st.overlayDirty) {
        compositeOverlay();
      } else if (st.lastFrameFast && !fastNow) {
        // Vừa dừng xoay/kéo -> vẽ lại 1 frame nét cao đầy đủ chữ + hitPolys
        renderBaseScene(false);
        compositeOverlay();
      }

      if (moving || st.sceneDirty || st.overlayDirty || (st.lastFrameFast && !fastNow)) {
        rafId = requestAnimationFrame(renderFrame);
      }
    }

    function ensureHitPolysReady() {
      if (!st.hitPolysValid && st.model?.holdUnits?.length) {
        renderBaseScene(false);
        compositeOverlay();
      }
    }

    function hitTestBlock(mx, my) {
      ensureHitPolysReady();
      const arr = st.hitPolys;
      for (let i = arr.length - 1; i >= 0; i--) {
        const item = arr[i];
        const bb = item.bbox;
        if (mx < bb[0] || mx > bb[2] || my < bb[1] || my > bb[3]) continue;
        const ps = item.polys;
        if (pointInPoly(mx, my, ps[0]) || pointInPoly(mx, my, ps[1]) || pointInPoly(mx, my, ps[2])) {
          return item.block;
        }
      }
      return null;
    }

    function hitTestHold(mx, my) {
      ensureHitPolysReady();
      const arr = st.holdHitPolys;
      for (let i = arr.length - 1; i >= 0; i--) {
        const item = arr[i];
        const bb = item.bbox;
        if (mx < bb[0] || mx > bb[2] || my < bb[1] || my > bb[3]) continue;
        if (pointInPoly(mx, my, item.poly)) return item.holdUnit;
      }
      return null;
    }

    function clampPan() {
      const rect = elStage.getBoundingClientRect();
      const holdCnt = st.model?.holdUnits?.length || 1;
      const spanBoost = Math.max(1, Math.min(3.5, holdCnt * 0.65));
      const maxX = Math.max(260, rect.width * st.zoom * 0.95 * spanBoost);
      const maxY = Math.max(220, rect.height * st.zoom * 0.95 * spanBoost);
      st.panX = Math.max(-maxX, Math.min(maxX, st.panX));
      st.panY = Math.max(-maxY, Math.min(maxY, st.panY));
    }

    function animateCameraTo(target, durationMs = 280) {
      if (!cfg.enableDamping || durationMs <= 0) {
        st.camAnim = null;
        if (target.yaw !== undefined) st.yaw = target.yaw;
        if (target.pitch !== undefined) st.pitch = Math.max(-0.25, Math.min(1.28, target.pitch));
        if (target.zoom !== undefined) st.zoom = Math.max(0.4, Math.min(5.2, target.zoom));
        if (target.panX !== undefined) st.panX = target.panX;
        if (target.panY !== undefined) st.panY = target.panY;
        clampPan();
        invalidateScene(true);
        return;
      }
      st.velYaw = 0; st.velPitch = 0; st.velPanX = 0; st.velPanY = 0;
      const toYaw = target.yaw !== undefined ? target.yaw : st.yaw;
      // Chuẩn hóa đường xoay ngắn nhất trên vòng tròn 2π
      let deltaYaw = ((toYaw - st.yaw + Math.PI * 3) % (Math.PI * 2)) - Math.PI;
      st.camAnim = {
        startTs: performance.now(),
        dur: durationMs,
        from: { yaw: st.yaw, pitch: st.pitch, zoom: st.zoom, panX: st.panX, panY: st.panY },
        to: {
          yaw: st.yaw + deltaYaw,
          pitch: target.pitch !== undefined ? Math.max(-0.25, Math.min(1.28, target.pitch)) : st.pitch,
          zoom: target.zoom !== undefined ? Math.max(0.4, Math.min(5.2, target.zoom)) : st.zoom,
          panX: target.panX !== undefined ? target.panX : st.panX,
          panY: target.panY !== undefined ? target.panY : st.panY
        }
      };
      scheduleRender();
    }

    function zoomAt(factor, pivotClientX, pivotClientY, smooth = false) {
      const prev = st.zoom;
      const next = Math.max(0.4, Math.min(5.2, prev * factor));
      const ratio = next / prev;
      let nextPanX = st.panX * ratio;
      let nextPanY = st.panY * ratio;
      if (pivotClientX != null && pivotClientY != null) {
        const rect = elStage.getBoundingClientRect();
        const px = pivotClientX - rect.left;
        const py = pivotClientY - rect.top;
        const cx = rect.width / 2, cy = rect.height / 2 + 4;
        nextPanX = px - cx - (px - (cx + st.panX)) * ratio;
        nextPanY = py - cy - (py - (cy + st.panY)) * ratio;
      }
      if (smooth) {
        animateCameraTo({ zoom: next, panX: nextPanX, panY: nextPanY }, 190);
      } else {
        st.camAnim = null;
        st.zoom = next;
        st.panX = nextPanX;
        st.panY = nextPanY;
        clampPan();
        invalidateScene(false);
      }
    }

    function applyCameraPreset(preset, animate = true) {
      let yaw = -0.52, pitch = 0.34;
      if (preset === 'FRONT') { yaw = 0.0; pitch = 0.08; }
      else if (preset === 'TOP') { yaw = -0.18; pitch = 1.15; }
      else if (preset === 'SIDE') { yaw = -1.35; pitch = 0.22; }
      animateCameraTo({ yaw, pitch, zoom: 1.0, panX: 0, panY: 0 }, animate ? 300 : 0);
    }

    function focusSingleHold(holdNo) {
      const hn = parseInt(holdNo, 10);
      if (!st.allHolds.some(h => h.hold === hn)) return;
      st.selectedHolds = [hn];
      st.bayFilter = 'ALL';
      st.selectedHoldNo = hn;
      st.selectedBlockId = null;
      st.camAnim = null;
      st.panX = 0; st.panY = 0; st.zoom = 1.0;
      buildModelAndRender();
      emit('filterChange', getPublicState());
    }

    function applyHoldPreset(preset) {
      if (!st.allHolds.length) return;
      if (preset === 'ALL') {
        st.selectedHolds = st.allHolds.map(h => h.hold);
        st.multiLayout = 'ALONG_SHIP';
      } else if (preset === 'SINGLE') {
        st.selectedHolds = [st.allHolds[0].hold];
      } else if (preset === 'ACTIVE') {
        const act = st.holdSummaryList.filter(h => h.remAll > 0 || h.owners.length > 0).map(h => h.hold);
        st.selectedHolds = act.length ? act : [st.allHolds[0].hold];
      }
      st.bayFilter = 'ALL';
      st.selectedHoldNo = null;
      st.selectedBlockId = null;
      st.camAnim = null;
      st.panX = 0; st.panY = 0; st.zoom = 1.0;
      buildModelAndRender();
      emit('filterChange', getPublicState());
    }

    function findAndFocusContainer(cntrQuery, opts = {}) {
      const q = normCore(cntrQuery);
      if (!q) return null;
      // 1. Tìm trong mô hình đang hiển thị
      let found = (st.model?.blocks || []).find(b => b.cntr && normCore(b.cntr).includes(q));
      // 2. Nếu chưa thấy và đang lọc bớt hầm/vùng -> tự mở toàn tàu rồi tìm lại
      if (!found && opts.expandIfHidden !== false && st.allHolds.length) {
        const hadRestrict = st.selectedHolds.length < st.allHolds.length || st.bayFilter !== 'ALL' || st.zoneFilter !== 'ALL';
        if (hadRestrict) {
          st.selectedHolds = st.allHolds.map(h => h.hold);
          st.bayFilter = 'ALL';
          st.zoneFilter = 'ALL';
          buildModelAndRender();
          found = (st.model?.blocks || []).find(b => b.cntr && normCore(b.cntr).includes(q));
        }
      }
      if (!found) return null;
      st.selectedBlockId = found.id;
      st.hoveredBlockId = found.id;
      st.selectedHoldNo = found.holdNo;
      renderInspector();

      if (opts.focus !== false && st.lastProjFn && st.lastProjMeta) {
        const pt = st.lastProjFn((found.x0 + found.x1) / 2, (found.y0 + found.y1) / 2, (found.z0 + found.z1) / 2);
        const cx = st.lastProjMeta.cssW / 2;
        const cy = st.lastProjMeta.cssH / 2 + 4;
        const targetZoom = Math.max(st.zoom, opts.zoom || 1.65);
        const ratio = targetZoom / st.zoom;
        const targetPanX = (st.panX + (cx - pt.x)) * ratio;
        const targetPanY = (st.panY + (cy - pt.y)) * ratio;
        animateCameraTo({ zoom: targetZoom, panX: targetPanX, panY: targetPanY }, 320);
      } else {
        invalidateOverlay();
      }
      emit('selectBlock', formatContainerRecord(found));
      return formatContainerRecord(found);
    }

    function formatContainerRecord(b) {
      if (!b) return null;
      return {
        id: b.id,
        cntr: b.cntr || '',
        holdNo: b.holdNo,
        holdLabel: b.holdLabel,
        kind: b.kind,
        pos: b.pos,
        bay: b.bay,
        row: b.row,
        tier: b.tier,
        tierNum: b.tierNum,
        isDeck: Boolean(b.isDeck),
        is40Foot: Boolean(b.is40Foot),
        pod: b.pod || '',
        pol: b.pol || '',
        weight: Number(b.weight) || 0,
        weightBand: b.weightBand ? { id: b.weightBand.id, short: b.weightBand.short, label: b.weightBand.label } : null,
        size: b.size || '',
        iso: b.iso || '',
        crane: b.crane || '',
        yardPos: b.yardPos || '',
        transferPort: b.transferPort || '',
        isOffDock: Boolean(b.isOffDock),
        jobStatus: b.jobStatus || '',
        discharged: Boolean(b.discharged),
        inst: b.inst || ''
      };
    }

    function getPublicState() {
      return {
        version: WIDGET_VERSION,
        sessionId: st.currentVessel?.session_id || null,
        vesselName: st.currentVessel?.vessel_name || null,
        voyage: st.currentVessel?.voyage || '',
        shortDate: st.currentVessel?.short_date || '',
        displayLabel: st.currentVessel?.display_label || '',
        berth: st.currentVessel?.berth || '',
        selectedHolds: [...st.selectedHolds],
        bayFilter: st.bayFilter,
        zoneFilter: st.zoneFilter,
        cargoMode: st.cargoMode,
        colorMode: st.colorMode,
        multiLayout: st.multiLayout,
        showAscPlanned: st.showAscPlanned,
        separateBays: st.separateBays,
        showRob: st.showRob,
        extendedRob: st.extendedRob,
        showDischargedImp: st.showDischargedImp,
        includeNoJob: st.includeNoJob,
        noJobCount: st.noJobCount,
        hideFloatingLabels: st.hideFloatingLabels,
        hideCards: st.hideCards,
        autoRotate: st.autoRotate,
        autoSwitchEnabled: st.autoSwitchEnabled,
        theme: rootEl.classList.contains('vh3d-dark') ? 'dark' : 'light',
        camera: {
          yaw: Number(st.yaw.toFixed(4)),
          pitch: Number(st.pitch.toFixed(4)),
          zoom: Number(st.zoom.toFixed(3)),
          panX: Math.round(st.panX),
          panY: Math.round(st.panY)
        },
        selectedBlockId: st.selectedBlockId,
        selectedHoldNo: st.selectedHoldNo
      };
    }

    function exportSnapshotDataUrl(mimeType = 'image/png', quality = 0.94) {
      renderBaseScene(false);
      compositeOverlay();
      try { return elCanvas.toDataURL(mimeType, quality); } catch (_) { return null; }
    }

    // ==================== GẮN SỰ KIỆN TƯƠNG TÁC ====================
    elVesselSel.addEventListener('change', () => {
      markUserActivity();
      const idx = st.vessels.findIndex(v => v.session_id === elVesselSel.value);
      if (idx >= 0) loadVesselByIndex(idx, false);
    });
    elBaySel.addEventListener('change', () => { markUserActivity(); st.bayFilter = elBaySel.value; buildModelAndRender(); emit('filterChange', getPublicState()); });
    elZoneSel.addEventListener('change', () => { markUserActivity(); st.zoneFilter = elZoneSel.value; buildModelAndRender(); emit('filterChange', getPublicState()); });
    if (elPodMenu) {
      elPodMenu.addEventListener('change', ev => {
        const cb = ev.target.closest('[data-pod-opt]');
        if (!cb) return;
        markUserActivity();
        const k = cb.getAttribute('data-pod-opt');
        if (cb.checked) st.podFilter.add(k); else st.podFilter.delete(k);
        buildModelAndRender();
      });
      elPodMenu.addEventListener('click', ev => {
        if (ev.target.closest('[data-pod-clear]')) {
          markUserActivity();
          st.podFilter.clear();
          buildModelAndRender();
        }
      });
    }
    if (elWtMenu) {
      elWtMenu.addEventListener('change', ev => {
        const cb = ev.target.closest('[data-wt-opt]');
        if (!cb) return;
        markUserActivity();
        const k = cb.getAttribute('data-wt-opt');
        if (cb.checked) st.weightFilter.add(k); else st.weightFilter.delete(k);
        buildModelAndRender();
      });
      elWtMenu.addEventListener('click', ev => {
        if (ev.target.closest('[data-wt-clear]')) {
          markUserActivity();
          st.weightFilter.clear();
          buildModelAndRender();
        }
      });
    }
    if (elFsFloat) {
      elFsFloat.addEventListener('click', ev => {
        const hb = ev.target.closest('[data-fs-hold]');
        if (hb) {
          markUserActivity();
          const hn = parseInt(hb.getAttribute('data-fs-hold'), 10);
          if (st.selectedHolds.includes(hn)) {
            if (st.selectedHolds.length > 1) st.selectedHolds = st.selectedHolds.filter(x => x !== hn);
          } else {
            st.selectedHolds = st.selectedHolds.concat([hn]).sort((a, b) => a - b);
          }
          buildModelAndRender();
        }
        elFsFloat.classList.remove('is-dim');
        clearTimeout(st.fsDimTimer);
        st.fsDimTimer = setTimeout(() => { if (elFsFloat && st.cleanFs) elFsFloat.classList.add('is-dim'); }, 4500);
      });
    }
    document.addEventListener('click', ev => {
      if (elPodMenu && elPodMenu.classList.contains('open') && !ev.target.closest('[data-role="podFilterWrap"]')) elPodMenu.classList.remove('open');
      if (elWtMenu && elWtMenu.classList.contains('open') && !ev.target.closest('[data-role="wtFilterWrap"]')) elWtMenu.classList.remove('open');
    });
    elCbAsc.addEventListener('change', () => { markUserActivity(); st.showAscPlanned = elCbAsc.checked; buildModelAndRender(); emit('filterChange', getPublicState()); });
    elCbSepBay.addEventListener('change', () => { markUserActivity(); st.separateBays = elCbSepBay.checked; buildModelAndRender(); emit('filterChange', getPublicState()); });
    elCbShowRob.addEventListener('change', () => {
      markUserActivity();
      st.showRob = elCbShowRob.checked;
      if (!st.showRob) st.extendedRob = false;
      buildModelAndRender();
      emit('filterChange', getPublicState());
    });
    elCbExtRob.addEventListener('change', () => {
      markUserActivity();
      if (elCbExtRob.checked) st.showRob = true;
      st.extendedRob = elCbExtRob.checked;
      buildModelAndRender();
      emit('filterChange', getPublicState());
    });
    elCbShowImpDone.addEventListener('change', () => { markUserActivity(); st.showDischargedImp = elCbShowImpDone.checked; buildModelAndRender(); emit('filterChange', getPublicState()); });
    if (elCbIncludeNoJob) {
      elCbIncludeNoJob.addEventListener('change', () => {
        markUserActivity();
        st.includeNoJob = elCbIncludeNoJob.checked;
        buildModelAndRender();
        emit('filterChange', getPublicState());
      });
    }

    if (elSearchCntr) {
      elSearchCntr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          markUserActivity();
          const hit = findAndFocusContainer(elSearchCntr.value, { focus: true, expandIfHidden: true });
          elSearchCntr.style.borderColor = hit ? 'var(--vh-green)' : (elSearchCntr.value.trim() ? 'var(--vh-red)' : '');
        }
      });
      elSearchCntr.addEventListener('input', () => {
        if (!elSearchCntr.value.trim()) elSearchCntr.style.borderColor = '';
      });
    }

    elHoldPicker.addEventListener('change', (e) => {
      const cb = e.target.closest('[data-hold-cb]');
      if (!cb) return;
      markUserActivity();
      const hn = parseInt(cb.getAttribute('data-hold-cb'), 10);
      const set = new Set(st.selectedHolds);
      if (cb.checked) set.add(hn);
      else if (set.size > 1) set.delete(hn);
      else { cb.checked = true; return; }
      st.selectedHolds = Array.from(set).sort((a, b) => a - b);
      st.bayFilter = 'ALL';
      buildModelAndRender();
      emit('filterChange', getPublicState());
    });

    rootEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-act], [data-cargo], [data-color], [data-layout], [data-preset], [data-camtool], [data-hold-preset], [data-focus-hold]');
      if (!btn) return;
      markUserActivity();

      const act = btn.getAttribute('data-act');
      const cargo = btn.getAttribute('data-cargo');
      const color = btn.getAttribute('data-color');
      const layout = btn.getAttribute('data-layout');
      const preset = btn.getAttribute('data-preset');
      const camtool = btn.getAttribute('data-camtool');
      const holdPreset = btn.getAttribute('data-hold-preset');
      const focusHold = btn.getAttribute('data-focus-hold');

      if (act === 'prevVessel') loadVesselByIndex(st.currentIdx - 1, false);
      else if (act === 'nextVessel') loadVesselByIndex(st.currentIdx + 1, false);
      else if (act === 'refreshNow') fetchVesselList().then(() => loadVesselByIndex(Math.max(0, st.currentIdx), true, true));
      else if (act === 'toggleAutoSwitch') {
        st.autoSwitchEnabled = !st.autoSwitchEnabled;
        elBtnAutoSwitch.classList.toggle('active', st.autoSwitchEnabled);
        elBtnAutoSwitch.textContent = `🔁 Auto ${cfg.autoSwitchMinutes}p: ${st.autoSwitchEnabled ? 'BẬT' : 'TẮT'}`;
        updateAutoCountdownBadge();
      } else if (act === 'toggleCards') {
        st.hideCards = !st.hideCards;
        syncControlsDOM();
        invalidateScene(true);
      } else if (act === 'togglePodMenu') {
        if (elWtMenu) elWtMenu.classList.remove('open');
        if (elPodMenu) elPodMenu.classList.toggle('open');
      } else if (act === 'toggleWtMenu') {
        if (elPodMenu) elPodMenu.classList.remove('open');
        if (elWtMenu) elWtMenu.classList.toggle('open');
      } else if (act === 'toggleCleanFs') {
        st.cleanFs = !st.cleanFs;
        if (st.cleanFs) { st.fullscreen = false; rootEl.classList.remove('vh3d-fs'); }
        rootEl.classList.toggle('vh3d-clean-fs', st.cleanFs);
        if (st.cleanFs) {
          try { if (rootEl.requestFullscreen && !document.fullscreenElement) rootEl.requestFullscreen().catch(() => {}); } catch (_) {}
          try { if (screen.orientation && screen.orientation.lock) screen.orientation.lock('landscape').catch(() => {}); } catch (_) {}
          if (elFsFloat) {
            elFsFloat.classList.remove('is-dim');
            clearTimeout(st.fsDimTimer);
            st.fsDimTimer = setTimeout(() => { if (elFsFloat && st.cleanFs) elFsFloat.classList.add('is-dim'); }, 4500);
          }
        } else {
          try { if (document.fullscreenElement) document.exitFullscreen().catch(() => {}); } catch (_) {}
          try { if (screen.orientation && screen.orientation.unlock) screen.orientation.unlock(); } catch (_) {}
        }
        syncControlsDOM();
        updateStageHeight();
        invalidateScene(true);
      } else if (act === 'toggleFullscreen') {
        st.fullscreen = !st.fullscreen;
        if (st.fullscreen) { st.cleanFs = false; rootEl.classList.remove('vh3d-clean-fs'); }
        rootEl.classList.toggle('vh3d-fs', st.fullscreen);
        elBtnFs.textContent = st.fullscreen ? '✕ Thu nhỏ' : '⛶ Toàn màn hình';
        updateStageHeight();
        invalidateScene(true);
      } else if (act === 'toggleRotate') {
        st.autoRotate = !st.autoRotate;
        syncControlsDOM();
        if (st.autoRotate) scheduleRender();
      } else if (act === 'cycleSpeed') {
        st.autoRotateSpeedIdx = (st.autoRotateSpeedIdx + 1) % AUTO_ROTATE_SPEEDS.length;
        syncControlsDOM();
      } else if (act === 'toggleLabels') {
        st.hideFloatingLabels = !st.hideFloatingLabels;
        syncControlsDOM();
        invalidateScene(true);
      } else if (act === 'zoomIn') zoomAt(1.24, null, null, true);
      else if (act === 'zoomOut') zoomAt(0.81, null, null, true);
      else if (act === 'snapshotPng') {
        const dataUrl = exportSnapshotDataUrl('image/png');
        if (dataUrl) {
          const a = document.createElement('a');
          a.href = dataUrl;
          a.download = `3D_${(st.currentVessel?.session_id || 'vessel')}.png`;
          a.click();
        }
      } else if (act === 'toggleCompare') {
        st.compareCollapsed = !st.compareCollapsed;
        renderCompareStrip();
      } else if (cargo) {
        st.cargoMode = cargo;
        buildModelAndRender();
        emit('filterChange', getPublicState());
      } else if (color) {
        st.colorMode = color;
        refreshBlockVisualStyles();
        syncControlsDOM();
        renderLegend();
        invalidateScene(true);
        emit('filterChange', getPublicState());
      } else if (layout) {
        st.multiLayout = layout;
        buildModelAndRender();
        emit('filterChange', getPublicState());
      } else if (preset) applyCameraPreset(preset, true);
      else if (camtool) { st.dragTool = camtool; syncControlsDOM(); }
      else if (holdPreset) applyHoldPreset(holdPreset);
      else if (focusHold) focusSingleHold(focusHold);
    });

    // Tương tác chuột & cảm ứng đa điểm (Pinch-to-Zoom, kéo 2 ngón, xoay quán tính, hover siêu mượt)
    elCanvas.addEventListener('pointerdown', (e) => {
      markUserActivity();
      st.camAnim = null;
      st.velYaw = 0; st.velPitch = 0; st.velPanX = 0; st.velPanY = 0;
      st.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      try { elCanvas.setPointerCapture(e.pointerId); } catch (_) {}

      if (st.activePointers.size === 2) {
        const pts = Array.from(st.activePointers.values());
        st.pinchStartDist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        st.pinchStartZoom = st.zoom;
        st.pinchPrevMidX = (pts[0].x + pts[1].x) / 2;
        st.pinchPrevMidY = (pts[0].y + pts[1].y) / 2;
        st.dragging = false;
        return;
      }

      st.dragging = true;
      st.panMode = (e.button === 2 || e.button === 1 || e.shiftKey || st.dragTool === 'PAN');
      st.movedDist = 0;
      st.lastX = e.clientX;
      st.lastY = e.clientY;
    });

    elCanvas.addEventListener('pointermove', (e) => {
      if (st.activePointers.has(e.pointerId)) {
        st.activePointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      }

      // Pinch-to-zoom + 2-finger pan trên màn hình cảm ứng
      if (st.activePointers.size === 2) {
        const pts = Array.from(st.activePointers.values());
        const dist = Math.max(10, Math.hypot(pts[1].x - pts[0].x, pts[1].y - pts[0].y));
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const targetZoom = Math.max(0.4, Math.min(5.2, st.pinchStartZoom * (dist / st.pinchStartDist)));
        const factor = targetZoom / st.zoom;
        st.panX += (midX - st.pinchPrevMidX);
        st.panY += (midY - st.pinchPrevMidY);
        st.pinchPrevMidX = midX;
        st.pinchPrevMidY = midY;
        zoomAt(factor, midX, midY, false);
        markUserActivity();
        return;
      }

      if (st.dragging) {
        const dx = e.clientX - st.lastX;
        const dy = e.clientY - st.lastY;
        st.lastX = e.clientX;
        st.lastY = e.clientY;
        st.movedDist += Math.hypot(dx, dy);
        if (st.panMode) {
          st.panX += dx;
          st.panY += dy;
          st.velPanX = dx * 0.45;
          st.velPanY = dy * 0.45;
          clampPan();
        } else {
          const dYaw = dx * 0.0085;
          const dPitch = dy * 0.0075;
          st.yaw += dYaw;
          st.pitch = Math.max(-0.25, Math.min(1.28, st.pitch + dPitch));
          st.velYaw = dYaw * 0.42;
          st.velPitch = dPitch * 0.42;
        }
        markUserActivity();
        invalidateScene(false);
        return;
      }

      // Hover chỉ vẽ lại lớp phủ (0.3ms) — không vẽ lại 3D!
      if (!st.hitPolysValid) return;
      const rect = elCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const blk = hitTestBlock(mx, my);
      const nextBlkId = blk ? blk.id : null;
      const hUnit = blk ? null : hitTestHold(mx, my);
      const nextHoldNo = hUnit ? hUnit.hold.hold : null;

      elCanvas.style.cursor = (blk || hUnit) ? 'pointer' : (st.dragTool === 'PAN' ? 'move' : 'grab');
      if (nextBlkId !== st.hoveredBlockId || nextHoldNo !== st.hoveredHoldNo) {
        st.hoveredBlockId = nextBlkId;
        st.hoveredHoldNo = nextHoldNo;
        invalidateOverlay();
        emit('hoverChange', {
          block: blk ? formatContainerRecord(blk) : null,
          hold: hUnit ? { ...hUnit.progress } : null
        });
      }
    });

    elCanvas.addEventListener('pointerleave', () => {
      if (st.hoveredBlockId || st.hoveredHoldNo) {
        st.hoveredBlockId = null;
        st.hoveredHoldNo = null;
        invalidateOverlay();
        emit('hoverChange', { block: null, hold: null });
      }
    });

    function finishPointer(e, isCancel) {
      st.activePointers.delete(e.pointerId);
      if (st.activePointers.size < 2) st.pinchStartDist = 0;
      if (!st.dragging) {
        if (st.activePointers.size === 0 && st.lastFrameFast) scheduleRender();
        return;
      }
      st.dragging = false;
      if (!isCancel && st.movedDist < 7) {
        st.velYaw = 0; st.velPitch = 0; st.velPanX = 0; st.velPanY = 0;
        const rect = elCanvas.getBoundingClientRect();
        const mx = e.clientX - rect.left;
        const my = e.clientY - rect.top;
        const blk = hitTestBlock(mx, my);
        if (blk) {
          st.selectedBlockId = blk.id;
          st.hoveredBlockId = blk.id;
          st.selectedHoldNo = blk.holdNo;
          emit('selectBlock', formatContainerRecord(blk));
        } else {
          const hUnit = hitTestHold(mx, my);
          st.selectedBlockId = null;
          st.hoveredBlockId = null;
          st.selectedHoldNo = hUnit ? hUnit.hold.hold : null;
          st.hoveredHoldNo = hUnit ? hUnit.hold.hold : null;
          emit('selectBlock', null);
          emit('selectHold', hUnit ? { ...hUnit.progress } : null);
        }
        renderInspector();
        invalidateOverlay();
      } else {
        scheduleRender();
      }
    }

    elCanvas.addEventListener('pointerup', (e) => finishPointer(e, false));
    elCanvas.addEventListener('pointercancel', (e) => finishPointer(e, true));

    elCanvas.addEventListener('dblclick', (e) => {
      const rect = elCanvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;
      const blk = hitTestBlock(mx, my);
      const hUnit = blk ? null : hitTestHold(mx, my);
      const targetHold = blk ? blk.holdNo : (hUnit ? hUnit.hold.hold : null);
      if (targetHold) {
        markUserActivity();
        if (st.selectedHolds.length === 1 && st.selectedHolds[0] === targetHold) {
          applyHoldPreset('ALL');
        } else {
          focusSingleHold(targetHold);
        }
      }
    });

    elCanvas.addEventListener('contextmenu', (e) => e.preventDefault());
    elCanvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      markUserActivity();
      const step = Math.min(0.24, Math.max(0.06, Math.abs(e.deltaY) * 0.0012));
      zoomAt(e.deltaY < 0 ? (1 + step) : (1 / (1 + step)), e.clientX, e.clientY, false);
    }, { passive: false });

    // ==================== AUTO ĐỔI TÀU, LÀM MỚI CLOUD & RESIZEOBSERVER ====================
    const idleTimer = setInterval(() => {
      if (st.destroyed) return;
      updateAutoCountdownBadge();
      if (st.autoSwitchEnabled && st.vessels.length > 1 && (Date.now() - st.lastInteractionAt) >= autoSwitchMs) {
        st.lastInteractionAt = Date.now();
        loadVesselByIndex(st.currentIdx + 1, false);
      }
    }, 1000);

    const refreshSec = Number(cfg.dataRefreshSec);
    const refreshTimer = (cfg.autoLoadCloud !== false && refreshSec > 0) ? setInterval(() => {
      if (st.destroyed || document.hidden) return;
      // Không tự quét nền mỗi 60s khi widget đang nằm trong tab/iframe bị ẩn (VD: đang xem App 3 #app-yard trong Hub)
      if (!rootEl || (!rootEl.offsetParent && rootEl.clientWidth === 0)) return;
      fetchVesselList().then(() => {
        if (st.currentIdx >= 0) loadVesselByIndex(st.currentIdx, true, true);
      });
    }, Math.max(90000, refreshSec * 1000)) : null;

    let resizeRaf = null;
    const onResize = () => {
      if (st.destroyed || resizeRaf !== null) return;
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = null;
        invalidateScene(true);
      });
    };
    window.addEventListener('resize', onResize);

    let resizeObserver = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => onResize());
      resizeObserver.observe(elStage);
    }

    const onVisibility = () => {
      if (!document.hidden && st.autoRotate) scheduleRender();
    };
    document.addEventListener('visibilitychange', onVisibility);

    // ==================== API CÔNG KHAI (TƯƠNG THÍCH v3 + MỞ RỘNG NHÚNG & TRUY XUẤT DỮ LIỆU) ====================
    const api = {
      version: WIDGET_VERSION,

      // 1. Chọn tàu / Bơm dữ liệu trực tiếp từ dự án ngoài (không cần Supabase)
      selectVessel(sessionId) {
        markUserActivity();
        const idx = st.vessels.findIndex(v => v.session_id === sessionId);
        if (idx >= 0) return loadVesselByIndex(idx, false);
        return Promise.resolve();
      },
      selectVesselByName(vesselName) {
        markUserActivity();
        const target = normCore(vesselName);
        if (!target) return false;
        const idx = st.vessels.findIndex(v => {
          const n1 = normCore(v.vessel_name), n2 = normCore(v.session_id);
          return n1 === target || n2 === target || (target.length >= 4 && (n1.includes(target) || target.includes(n1)));
        });
        if (idx >= 0) { loadVesselByIndex(idx, false); return true; }
        return false;
      },
      setData(vesselMeta, rawFiles, opts = {}) {
        const vObj = buildVesselRecord({
          session_id: vesselMeta?.session_id || vesselMeta?.id || 'CUSTOM_VESSEL',
          vessel_name: vesselMeta?.vessel_name || vesselMeta?.name || vesselMeta?.session_id || 'CUSTOM VESSEL',
          voyage: vesselMeta?.voyage || '',
          scheduled_etb: vesselMeta?.scheduled_etb || vesselMeta?.etb || '',
          etd_at: vesselMeta?.etd_at || vesselMeta?.etd || '',
          berth: vesselMeta?.berth || '',
          beam_m: vesselMeta?.beam_m,
          length_m: vesselMeta?.length_m,
          deck_tier_min: vesselMeta?.deck_tier_min,
          hold_max_tier: vesselMeta?.hold_max_tier,
          holdConfig: vesselMeta?.holdConfig || vesselMeta?.hold_config,
          cranes: vesselMeta?.cranes || vesselMeta?.crane_config,
          pct: vesselMeta?.pct,
          bot_status: vesselMeta?.bot_status || 'CUSTOM',
          updated_at: vesselMeta?.updated_at || new Date().toISOString()
        }, null, null);
        const existingIdx = st.vessels.findIndex(x => x.session_id === vObj.session_id);
        if (existingIdx >= 0) { st.vessels[existingIdx] = vObj; st.currentIdx = existingIdx; }
        else { st.vessels.unshift(vObj); st.currentIdx = 0; }
        st.currentVessel = vObj;
        st.rawFiles = normalizeRawFiles(rawFiles);
        st.vesselCache.set(vObj.session_id, { ts: Date.now(), files: st.rawFiles });
        renderVesselDropdown();
        elVesselSel.value = vObj.session_id;
        if (!opts.keepCamera) {
          st.selectedHolds = Array.isArray(opts.holds) ? opts.holds.map(n => parseInt(n, 10)).filter(n => !isNaN(n)) : [];
          st.bayFilter = 'ALL';
          st.selectedBlockId = null; st.hoveredBlockId = null;
          st.selectedHoldNo = null; st.hoveredHoldNo = null;
          st.panX = 0; st.panY = 0; st.zoom = 1.0;
        }
        buildModelAndRender();
        emit('vesselChange', vObj);
        return getSummarySnapshot();
      },

      // 2. Điều khiển bộ lọc, hiển thị, camera & tìm container
      selectHolds(holdNos) {
        markUserActivity();
        if (!Array.isArray(holdNos) || !holdNos.length) return applyHoldPreset('ALL');
        st.selectedHolds = holdNos.map(n => parseInt(n, 10)).filter(n => st.allHolds.some(h => h.hold === n));
        if (!st.selectedHolds.length) st.selectedHolds = st.allHolds.map(h => h.hold);
        buildModelAndRender();
        emit('filterChange', getPublicState());
      },
      setFilter(partial = {}) {
        markUserActivity();
        let rebuild = false;
        let restyle = false;
        if (partial.cargoMode && ['MIXED', 'IMPORT_ONLY', 'EXPORT_ONLY'].includes(partial.cargoMode)) { st.cargoMode = partial.cargoMode; rebuild = true; }
        if (partial.colorMode && ['POD', 'WEIGHT'].includes(partial.colorMode)) { st.colorMode = partial.colorMode; restyle = true; }
        if (partial.zoneFilter && ['ALL', 'HOLD', 'DECK'].includes(partial.zoneFilter)) { st.zoneFilter = partial.zoneFilter; rebuild = true; }
        if (partial.bayFilter !== undefined) { st.bayFilter = String(partial.bayFilter || 'ALL'); rebuild = true; }
        if (partial.multiLayout && ['ALONG_SHIP', 'SIDE_BY_SIDE'].includes(partial.multiLayout)) { st.multiLayout = partial.multiLayout; rebuild = true; }
        if (partial.showAscPlanned !== undefined) { st.showAscPlanned = Boolean(partial.showAscPlanned); rebuild = true; }
        if (partial.separateBays !== undefined) { st.separateBays = Boolean(partial.separateBays); rebuild = true; }
        if (partial.showRob !== undefined) { st.showRob = Boolean(partial.showRob); if (!st.showRob) st.extendedRob = false; rebuild = true; }
        if (partial.extendedRob !== undefined) { st.extendedRob = Boolean(partial.extendedRob); if (st.extendedRob) st.showRob = true; rebuild = true; }
        if (partial.showDischargedImp !== undefined) { st.showDischargedImp = Boolean(partial.showDischargedImp); rebuild = true; }
        if (partial.includeNoJob !== undefined) { st.includeNoJob = Boolean(partial.includeNoJob); rebuild = true; }
        if (rebuild) buildModelAndRender();
        else if (restyle) { refreshBlockVisualStyles(); syncControlsDOM(); renderLegend(); invalidateScene(true); }
        emit('filterChange', getPublicState());
        return getPublicState();
      },
      setCamera(camOpts = {}) {
        markUserActivity();
        if (camOpts.preset) {
          applyCameraPreset(camOpts.preset, camOpts.animate !== false);
          return getPublicState().camera;
        }
        animateCameraTo({
          yaw: camOpts.yaw,
          pitch: camOpts.pitch,
          zoom: camOpts.zoom,
          panX: camOpts.panX,
          panY: camOpts.panY
        }, camOpts.animate === false ? 0 : (Number(camOpts.durationMs) || 260));
        return getPublicState().camera;
      },
      findContainer(cntrQuery, opts = {}) {
        markUserActivity();
        return findAndFocusContainer(cntrQuery, opts);
      },
      setAutoRotate(enabled, speedIdx) {
        st.autoRotate = Boolean(enabled);
        if (speedIdx !== undefined && AUTO_ROTATE_SPEEDS[speedIdx]) st.autoRotateSpeedIdx = speedIdx;
        syncControlsDOM();
        if (st.autoRotate) scheduleRender();
      },
      setAutoSwitch(enabled) {
        st.autoSwitchEnabled = Boolean(enabled);
        elBtnAutoSwitch.classList.toggle('active', st.autoSwitchEnabled);
        elBtnAutoSwitch.textContent = `🔁 Auto ${cfg.autoSwitchMinutes}p: ${st.autoSwitchEnabled ? 'BẬT' : 'TẮT'}`;
        markUserActivity();
      },
      setCardsHidden(hidden) {
        st.hideCards = Boolean(hidden);
        syncControlsDOM();
        invalidateScene(true);
      },
      setHeaderHidden(hidden) {
        rootEl.classList.toggle('vh3d-no-header', Boolean(hidden));
        updateStageHeight();
        invalidateScene(true);
      },
      setLabelsHidden(hidden) {
        st.hideFloatingLabels = Boolean(hidden);
        syncControlsDOM();
        invalidateScene(true);
      },
      setTheme(theme) {
        rootEl.classList.toggle('vh3d-dark', theme === 'dark');
        refreshBlockVisualStyles();
        invalidateScene(true);
      },

      // 3. Bộ API Truy xuất Dữ liệu Hiển thị (Data Retrieval & Export)
      getVessels() {
        return st.vessels.map(v => ({ ...v }));
      },
      getState() {
        return getPublicState();
      },
      getSummary() {
        return getSummarySnapshot();
      },
      getHoldsProgress() {
        return (st.model?.holdUnits || []).map(u => ({
          ...u.progress,
          bays: [...u.progress.bays],
          ownerCranes: [...u.progress.ownerCranes]
        }));
      },
      getVisibleContainers(filter = {}) {
        const blocks = st.model?.blocks || [];
        const q = filter?.search ? normCore(filter.search) : '';
        const podQ = filter?.pod ? String(filter.pod).trim().toUpperCase() : '';
        const kindQ = filter?.kind ? String(filter.kind).trim().toUpperCase() : '';
        const bayQ = filter?.bay ? String(filter.bay).padStart(2, '0') : '';
        const statusQ = filter?.jobStatus ? String(filter.jobStatus).trim().toUpperCase() : '';
        const wbQ = filter?.weightBand ? String(filter.weightBand).trim().toUpperCase() : '';
        const out = [];
        for (let i = 0; i < blocks.length; i++) {
          const b = blocks[i];
          if (filter?.holdNo != null && b.holdNo !== Number(filter.holdNo)) continue;
          if (bayQ && b.bay !== bayQ) continue;
          if (kindQ && b.kind !== kindQ) continue;
          if (podQ && String(b.pod || '').toUpperCase() !== podQ) continue;
          if (statusQ && String(b.jobStatus || '').toUpperCase() !== statusQ) continue;
          if (wbQ && b.weightBand?.id !== wbQ) continue;
          if (filter?.isDeck !== undefined && Boolean(b.isDeck) !== Boolean(filter.isDeck)) continue;
          if (q && !normCore(b.cntr).includes(q) && !String(b.pos || '').includes(q)) continue;
          out.push(formatContainerRecord(b));
        }
        return out;
      },
      exportSnapshot(mimeType = 'image/png', quality = 0.94) {
        return exportSnapshotDataUrl(mimeType, quality);
      },
      getExportPayload() {
        return {
          ...getSummarySnapshot(),
          state: getPublicState(),
          visibleContainers: api.getVisibleContainers()
        };
      },

      // 4. Event Emitter
      on(evName, fn) {
        if (typeof fn !== 'function') return () => {};
        if (!listeners.has(evName)) listeners.set(evName, new Set());
        listeners.get(evName).add(fn);
        return () => api.off(evName, fn);
      },
      off(evName, fn) {
        const set = listeners.get(evName);
        if (set) set.delete(fn);
      },

      resize() {
        invalidateScene(true);
      },
      refresh() {
        if (cfg.autoLoadCloud === false && typeof cfg.dataFetcher !== 'function') {
          buildModelAndRender();
          return Promise.resolve(getSummarySnapshot());
        }
        return fetchVesselList().then(() => loadVesselByIndex(Math.max(0, st.currentIdx), true, true));
      },
      destroy() {
        st.destroyed = true;
        if (st.activeAbort) { try { st.activeAbort.abort(); } catch (_) {} }
        if (rafId !== null) cancelAnimationFrame(rafId);
        if (resizeRaf !== null) cancelAnimationFrame(resizeRaf);
        clearInterval(idleTimer);
        if (refreshTimer) clearInterval(refreshTimer);
        window.removeEventListener('resize', onResize);
        document.removeEventListener('visibilitychange', onVisibility);
        if (onPostMessage) window.removeEventListener('message', onPostMessage);
        if (resizeObserver) resizeObserver.disconnect();
        listeners.clear();
        host.innerHTML = '';
      }
    };

    // Cầu nối iframe postMessage 2 chiều cho các dự án nhúng qua <iframe>
    const onPostMessage = cfg.enablePostMessage ? (ev) => {
      const msg = ev?.data;
      if (!msg || msg.type !== 'VH3D_CMD' || st.destroyed) return;
      const reqId = msg.requestId || msg.request_id || null;
      const reply = (ok, data, error) => {
        try {
          (ev.source || window.parent).postMessage({
            type: 'VH3D_RES',
            requestId: reqId,
            action: msg.action,
            ok,
            data: data === undefined ? null : data,
            error: error || null
          }, '*');
        } catch (_) {}
      };
      try {
        const act = msg.action;
        const p = msg.payload || {};
        if (act === 'getSummary') return reply(true, api.getSummary());
        if (act === 'getState') return reply(true, api.getState());
        if (act === 'getVessels') return reply(true, api.getVessels());
        if (act === 'getHoldsProgress') return reply(true, api.getHoldsProgress());
        if (act === 'getVisibleContainers') return reply(true, api.getVisibleContainers(p));
        if (act === 'getExportPayload') return reply(true, api.getExportPayload());
        if (act === 'exportSnapshot') return reply(true, api.exportSnapshot(p.mimeType, p.quality));
        if (act === 'findContainer') return reply(true, api.findContainer(p.cntr || p.query, p));
        if (act === 'setFilter') return reply(true, api.setFilter(p));
        if (act === 'setCamera') return reply(true, api.setCamera(p));
        if (act === 'setTheme') { api.setTheme(p.theme); return reply(true, api.getState()); }
        if (act === 'setCardsHidden') { api.setCardsHidden(p.hidden); return reply(true, api.getState()); }
        if (act === 'setHeaderHidden') { api.setHeaderHidden(p.hidden); return reply(true, api.getState()); }
        if (act === 'setLabelsHidden') { api.setLabelsHidden(p.hidden); return reply(true, api.getState()); }
        if (act === 'setAutoRotate') { api.setAutoRotate(p.enabled, p.speedIdx); return reply(true, api.getState()); }
        if (act === 'selectHolds') { api.selectHolds(p.holds); return reply(true, api.getState()); }
        if (act === 'setData') return reply(true, api.setData(p.vessel, p.files, p.opts));
        if (act === 'selectVessel') {
          Promise.resolve(api.selectVessel(p.sessionId)).then(() => reply(true, api.getSummary()));
          return;
        }
        if (act === 'selectVesselByName') return reply(true, { matched: api.selectVesselByName(p.vesselName || p.name) });
        if (act === 'refresh') {
          Promise.resolve(api.refresh()).then(() => reply(true, api.getSummary()));
          return;
        }
        reply(false, null, `Unknown VH3D_CMD action: ${act}`);
      } catch (err) {
        reply(false, null, String(err?.message || err));
      }
    } : null;
    if (onPostMessage) window.addEventListener('message', onPostMessage);

    // Đồng bộ nút ẩn/hiện thẻ ban đầu
    syncControlsDOM();

    // Khởi tải lần đầu (ưu tiên initialData nếu dự án cha bơm trực tiếp; nếu không tự tải Cloud)
    if (cfg.initialData && (cfg.initialData.vessel || cfg.initialData.files)) {
      api.setData(cfg.initialData.vessel || {}, cfg.initialData.files || {}, { holds: cfg.initialHolds });
    } else if (cfg.autoLoadCloud !== false) {
      fetchVesselList().then(list => {
        if (!list.length) {
          elProgressBadge.textContent = 'Chưa có tàu trên Cloud';
          return;
        }
        if (cfg.initialVessel) {
          const matched = api.selectVesselByName(cfg.initialVessel);
          if (matched) return;
        }
        loadVesselByIndex(0, false);
      });
    } else {
      elProgressBadge.textContent = 'Sẵn sàng nhận setData()';
      invalidateScene(true);
    }

    return api;
  }

  return { mount, version: WIDGET_VERSION };
}));
