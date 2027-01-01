/**
 * ============================================================================
 * vessel-ops-gateway-v2.6.js — CỔNG ĐỒNG BỘ DỮ LIỆU TÀU, CẨU BỜ & XE VẬN CHUYỂN (VỊ TRÍ KHÓ R≥11/B4-5 · NHƯỜNG QC 25M · EXCEL 7 SHEET)
 * Nhúng trực tiếp vào Trang Lịch Tàu (https://vesselcalldaily.vercel.app/)
 * ============================================================================
 * Nâng cấp v2.5 (Tự tính lại ngay khi Định mức Cloud mới hơn feed · Nhãn động 100% ở Widget/Popup/Excel · Xuất API getBenchmarks/syncBenchmarks) + kế thừa v2.4 + kế thừa v2.3 (Chuẩn hóa OPS_BENCHMARKS QC 2.2p/3.5p · TK 2.5p/3.8p · Chờ xe ≤20p · Tách trọn nghỉ tàu ≥30p & nghỉ sau move cuối) + kế thừa v2.2 (tích hợp nguyên khối lên trang vesselcalldaily.vercel.app):
 *  - Chuẩn hóa phân vị tuyến tính (PERCENTILE.INC): Avg / Min / P25 / Med (P50) / P75 / P90 / P95 / Max / IQR / CV% / SLA <=15p / Dual-Cycle.
 *  - Chỉ tập trung Tàu, Cẩu bờ (QC/TK) & Xe đầu kéo nội bộ (đã bỏ dữ liệu thiết bị bãi & xe cổng).
 *  - Tích hợp sẵn Widget & Popup bấm xem chi tiết Số Container + Thời gian thực hiện (mountAnalyticsPanel / openAnalyticsModal / exportAnalyticsExcel).
 *  - Kế thừa toàn bộ tính năng v2.1 (giải quyết toàn bộ ô "—", "0/0", "Chưa có dữ liệu hourly[]"):
 *  - Nếu feed trên Cloud thiếu bất kỳ nhóm nào (hourly[], truck_wait, vessel_gross_mph/net_mph,
 *    by_crane[].import_done/export_done/gross_mph/net_mph/avg_wait_truck_min, hoặc vessel_productivity)
 *    -> TỰ ĐỘNG tải {session_id}/jobs.json và tính bù ĐẦY ĐỦ 100% ngay tại Gateway!
 *  - Hỗ trợ đầy đủ cả schema popup chi tiết (NS 60p + Thuần/Gộp + Cẩu chờ xe >2.5p + Vòng xe kéo Med/P90
 *    + Chi tiết từng cẩu Nhập/Xuất/Gộp/Thuần/Chờ xe/Rỗi + Biểu đồ hourly[]) lẫn NS Tàu Xuyên suốt & Tổng cuối cùng.
 * ============================================================================
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) {
    module.exports = factory();
  } else {
    root.VesselOpsGateway = factory();
  }
}(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_CFG = {
    supabaseUrl: 'https://tncacmmosygygbplwobr.supabase.co',
    supabaseKey: 'sb_publishable_sIaJPsZCE_1GNMZJF7DfLQ_7Vbg3gsL',
    bucket: 'tos-vessel-plans',
    feedPath: '_integration/vessel_ops_feed.json',
    benchmarksPath: '_bot_control/ops_benchmarks.json',
    yardGateTurnaroundUrl: 'https://yahjghnicwomhezbqotv.supabase.co/storage/v1/object/public/tos-snapshots/snapshots/latest_gate_turnaround.json.gz',
    pollMs: 60000,
    feedCacheTtlMs: 15000,
    fetchTimeoutMs: 12000,
    hydrateConcurrency: 3
  };

  // Bộ nhớ đệm chống tải trùng & chống tính lặp jobs.json gây giật lag
  const _jobsCache = new Map();       // sessionId -> { sig, savedAt, payload }
  const _hydratedCache = new Map();   // sessionId -> { sig, cranes, truck_wait, vessel_productivity, equip_truck_analytics, benchmarks }
  let _feedCache = { key: '', ts: 0, data: null };
  let _inFlightFeed = new Map();      // cacheKey -> Promise
  let _inFlightBenchmarks = null;
  const _yieldFrame = () => new Promise(r => setTimeout(r, 0));

  const OPS_BENCHMARKS_DEFAULTS = {
    qc_imp_mph: 28.0, qc_exp_mph: 26.0,
    tk_imp_mph: 25.0, tk_exp_mph: 23.0,
    hard_imp_min: 5.0, hard_exp_min: 10.0,
    hard_row_from: 11, hard_deck_tier_min: 4,
    low_qc_ids: 'QC05,QC06',
    qc_leg_span_m: 25.0, tk_leg_span_m: 16.0, tk_slew_offset_m: 14.0, tk_shared_hold_max_row: 6, tk_adj_offset_max_row: 8, tk_free_max_row: 9, hatch_cover_gap_min: 6.0, crane_leg_widths: '',
    truck_imp_mph: 4.5, truck_exp_mph: 4.0,
    wait_tolerance_min: 1.3, stall_gap_min: 5.0,
    max_truck_wait_gap_min: 20.0, hold_shift_gap_min: 10.0,
    vessel_rest_gap_min: 30.0, ongoing_rest_cap_hr: 24.0,
    truck_min_cycle_min: 3.0, truck_max_cycle_min: 45.0,
    truck_slow_min: 20.0, truck_dual_max_min: 25.0,
    truck_twin20_max_min: 3.5
  };

  const OPS_BENCHMARKS = {
    _lastSyncAt: 0,
    updatedAt: '',
    QC_IMP_MPH: 28.0, QC_EXP_MPH: 26.0,
    TK_IMP_MPH: 25.0, TK_EXP_MPH: 23.0,
    HARD_IMP_MIN: 5.0, HARD_EXP_MIN: 10.0,
    HARD_IMP_MPH: 12.0, HARD_EXP_MPH: 6.0,
    HARD_ROW_FROM: 11, HARD_DECK_TIER_MIN: 4,
    LOW_QC_IDS: 'QC05,QC06',
    QC_LEG_SPAN_M: 25.0, TK_LEG_SPAN_M: 16.0, TK_SLEW_OFFSET_M: 14.0, TK_SHARED_HOLD_MAX_ROW: 6, TK_ADJ_OFFSET_MAX_ROW: 8, TK_FREE_MAX_ROW: 9, HATCH_COVER_GAP_MIN: 6.0, CRANE_LEG_WIDTHS_MAP: {},
    TRUCK_IMP_MPH: 4.5, TRUCK_EXP_MPH: 4.0,
    QC_IMP_CYCLE_MIN: 2.14, QC_EXP_CYCLE_MIN: 2.31,
    TK_IMP_CYCLE_MIN: 2.40, TK_EXP_CYCLE_MIN: 2.61,
    QC_STD_CYCLE_MIN: 2.22, TK_STD_CYCLE_MIN: 2.50,
    TRUCK_IMP_CYCLE_MIN: 13.3, TRUCK_EXP_CYCLE_MIN: 15.0,
    TRUCK_SLA_TARGET_MIN: 15.0,
    WAIT_TOLERANCE_MIN: 1.3, STALL_GAP_MIN: 5.0,
    MAX_TRUCK_WAIT_GAP_MIN: 20.0, HOLD_SHIFT_GAP_MIN: 10.0,
    VESSEL_REST_GAP_MIN: 30.0, ONGOING_REST_CAP_HR: 24.0,
    TRUCK_MIN_CYCLE_MIN: 3.0, TRUCK_MAX_CYCLE_MIN: 45.0,
    TRUCK_SLOW_MIN: 20.0, TRUCK_DUAL_MAX_MIN: 25.0,
    TRUCK_TWIN20_MAX_MIN: 3.5,
  isTwin20Size(sz) {
    return /^2/.test(String(sz || '').trim());
  },

  isTwin20Pair(prev, cur, diffMin, prevWasTwin20Second) {
    const twinMax = Number(this.TRUCK_TWIN20_MAX_MIN) || 0;
    if (twinMax <= 0 || prevWasTwin20Second) return false;
    if (!Number.isFinite(diffMin) || diffMin < 0 || diffMin > twinMax) return false;
    if (!prev || !cur) return false;
    const p20 = (prev.is20 !== undefined) ? Boolean(prev.is20) : this.isTwin20Size(prev.size || prev.iso);
    const c20 = (cur.is20 !== undefined) ? Boolean(cur.is20) : this.isTwin20Size(cur.size || cur.iso);
    if (!p20 || !c20) return false;
    const pIo = String(prev.ioTag || prev.io || '').toUpperCase();
    const cIo = String(cur.ioTag || cur.io || '').toUpperCase();
    if (pIo && cIo && pIo !== cIo) return false;
    const pCr = String(prev.craneId || prev.crane || '').trim().toUpperCase();
    const cCr = String(cur.craneId || cur.crane || '').trim().toUpperCase();
    if (pCr && cCr && pCr !== cCr) return false;
    return true;
  },

  extractTruckCycles(events) {
    const arr = Array.isArray(events) ? events.slice() : [];
    const norm = arr.map(x => (typeof x === 'number' ? { ts: x } : x)).filter(x => x && Number(x.ts) > 0);
    norm.sort((a, b) => a.ts - b.ts);
    const cycles = [];
    let twin20Pairs = 0;
    let prevWasTwin20Second = false;
    for (let k = 1; k < norm.length; k++) {
      const prev = norm[k - 1];
      const cur = norm[k];
      const diffMin = (cur.ts - prev.ts) / 60000;
      if (diffMin < 0) continue;
      if (this.isTwin20Pair(prev, cur, diffMin, prevWasTwin20Second)) {
        prevWasTwin20Second = true;
        twin20Pairs++;
        continue;
      }
      prevWasTwin20Second = false;
      if (diffMin >= this.TRUCK_MIN_CYCLE_MIN && diffMin <= this.TRUCK_MAX_CYCLE_MIN) {
        cycles.push(diffMin);
      }
    }
    return { cycles, twin20Pairs };
  },

    _clamp(v, min, max, fb) {
      const n = parseFloat(v);
      return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : fb;
    },

    normalizeCraneId(cid) {
      const s = String(cid || '').trim().toUpperCase().replace(/[\s_-]+/g, '');
      const m = s.match(/^(QC|TK|STS|EC)(\d{1,2})$/);
      if (m) return `${m[1]}${m[2].padStart(2, '0')}`;
      return s;
    },

    normalizeLowQcListStr(rawStr) {
      const tokens = String(rawStr || OPS_BENCHMARKS_DEFAULTS.low_qc_ids)
        .split(/[,;\s]+/)
        .map(x => this.normalizeCraneId(x))
        .filter(x => /^(QC|STS)\d{2}$/.test(x));
      const uniq = Array.from(new Set(tokens));
      return uniq.length ? uniq.join(',') : OPS_BENCHMARKS_DEFAULTS.low_qc_ids;
    },

    getLowQcSet() {
      return new Set(this.normalizeLowQcListStr(this.LOW_QC_IDS).split(',').filter(Boolean));
    },
    isTkCraneId(cid) { return /^TK/i.test(this.normalizeCraneId(cid)); },
    isLowQcCraneId(cid) { return this.getLowQcSet().has(this.normalizeCraneId(cid)); },
    isHighQcCraneId(cid) {
      const n = this.normalizeCraneId(cid);
      return /^(QC|STS)/i.test(n) && !this.getLowQcSet().has(n);
    },
    getCraneGroupInfo(cid) {
      if (this.isTkCraneId(cid)) return { key: 'TK', label: 'Turkal (TK)' };
      if (this.isLowQcCraneId(cid)) return { key: 'LOW_QC', label: 'QC thấp (QC05–06)' };
      if (/^(QC|STS)/i.test(this.normalizeCraneId(cid))) return { key: 'HIGH_QC', label: 'QC cao (Rà vị trí khó)' };
      return { key: 'OTHER', label: 'Thiết bị khác' };
    },
    getHardRule(ioDir = '') {
      const isExp = /^(EXP|EXPORT|XUẤT|XUAT|XẾP)/i.test(String(ioDir || '').trim());
      const allowMin = isExp ? this.HARD_EXP_MIN : this.HARD_IMP_MIN;
      return { allowMin, allowMph: Number((60 / Math.max(0.5, allowMin)).toFixed(1)) };
    },

    recalcDerived() {
      this.QC_IMP_CYCLE_MIN = Number((60 / this.QC_IMP_MPH).toFixed(2));
      this.QC_EXP_CYCLE_MIN = Number((60 / this.QC_EXP_MPH).toFixed(2));
      this.TK_IMP_CYCLE_MIN = Number((60 / this.TK_IMP_MPH).toFixed(2));
      this.TK_EXP_CYCLE_MIN = Number((60 / this.TK_EXP_MPH).toFixed(2));
      this.QC_STD_CYCLE_MIN = Number((60 / ((this.QC_IMP_MPH + this.QC_EXP_MPH) / 2)).toFixed(2));
      this.TK_STD_CYCLE_MIN = Number((60 / ((this.TK_IMP_MPH + this.TK_EXP_MPH) / 2)).toFixed(2));
      this.HARD_IMP_MPH = Number((60 / Math.max(0.5, this.HARD_IMP_MIN)).toFixed(1));
      this.HARD_EXP_MPH = Number((60 / Math.max(0.5, this.HARD_EXP_MIN)).toFixed(1));
      this.TRUCK_IMP_CYCLE_MIN = Number((60 / this.TRUCK_IMP_MPH).toFixed(1));
      this.TRUCK_EXP_CYCLE_MIN = Number((60 / this.TRUCK_EXP_MPH).toFixed(1));
      this.TRUCK_SLA_TARGET_MIN = Math.max(this.TRUCK_IMP_CYCLE_MIN, this.TRUCK_EXP_CYCLE_MIN);
    },

    applyConfig(cfg) {
      if (!cfg || typeof cfg !== 'object') return;
      const d = OPS_BENCHMARKS_DEFAULTS;
      this.QC_IMP_MPH = this._clamp(cfg.qc_imp_mph, 8, 60, d.qc_imp_mph);
      this.QC_EXP_MPH = this._clamp(cfg.qc_exp_mph, 8, 60, d.qc_exp_mph);
      this.TK_IMP_MPH = this._clamp(cfg.tk_imp_mph, 8, 50, d.tk_imp_mph);
      this.TK_EXP_MPH = this._clamp(cfg.tk_exp_mph, 8, 50, d.tk_exp_mph);
      this.HARD_IMP_MIN = this._clamp(cfg.hard_imp_min, 2, 20, d.hard_imp_min);
      this.HARD_EXP_MIN = this._clamp(cfg.hard_exp_min, 2, 30, d.hard_exp_min);
      this.HARD_ROW_FROM = Math.round(this._clamp(cfg.hard_row_from, 9, 14, d.hard_row_from));
      this.HARD_DECK_TIER_MIN = Math.round(this._clamp(cfg.hard_deck_tier_min, 3, 6, d.hard_deck_tier_min));
      this.LOW_QC_IDS = this.normalizeLowQcListStr(cfg.low_qc_ids || d.low_qc_ids);
      this.QC_LEG_SPAN_M = this._clamp(cfg.qc_leg_span_m, 10, 50, d.qc_leg_span_m);
      this.TK_LEG_SPAN_M = this._clamp(cfg.tk_leg_span_m, 6, 40, d.tk_leg_span_m);
      this.TK_SLEW_OFFSET_M = this._clamp(cfg.tk_slew_offset_m, 4, 26, d.tk_slew_offset_m);
      this.TK_SHARED_HOLD_MAX_ROW = Math.round(this._clamp(cfg.tk_shared_hold_max_row, 4, 8, d.tk_shared_hold_max_row));
      this.TK_ADJ_OFFSET_MAX_ROW = Math.round(this._clamp(cfg.tk_adj_offset_max_row, 6, 10, d.tk_adj_offset_max_row));
      this.TK_FREE_MAX_ROW = Math.round(this._clamp(cfg.tk_free_max_row, 6, 12, d.tk_free_max_row));
      this.HATCH_COVER_GAP_MIN = this._clamp(cfg.hatch_cover_gap_min, 3, 20, d.hatch_cover_gap_min);
      this.CRANE_LEG_WIDTHS_MAP = {};
      String(cfg.crane_leg_widths || '').split(/[,;\n]+/).forEach(tok => {
        const m = tok.trim().match(/^([A-Za-z0-9_-]+)\s*[:=]\s*(\d+(?:[.,]\d+)?)$/);
        if (m) {
          const num = parseFloat(m[2].replace(',', '.'));
          if (Number.isFinite(num) && num >= 6 && num <= 60) this.CRANE_LEG_WIDTHS_MAP[this.normalizeCraneId(m[1])] = num;
        }
      });
      this.TRUCK_IMP_MPH = this._clamp(cfg.truck_imp_mph, 1, 20, d.truck_imp_mph);
      this.TRUCK_EXP_MPH = this._clamp(cfg.truck_exp_mph, 1, 20, d.truck_exp_mph);
      this.WAIT_TOLERANCE_MIN = this._clamp(cfg.wait_tolerance_min, 0.2, 5, d.wait_tolerance_min);
      this.STALL_GAP_MIN = this._clamp(cfg.stall_gap_min, 2.5, 15, d.stall_gap_min);
      this.MAX_TRUCK_WAIT_GAP_MIN = this._clamp(cfg.max_truck_wait_gap_min, 10, 60, d.max_truck_wait_gap_min);
      this.HOLD_SHIFT_GAP_MIN = this._clamp(cfg.hold_shift_gap_min, 4, 30, d.hold_shift_gap_min);
      this.VESSEL_REST_GAP_MIN = this._clamp(cfg.vessel_rest_gap_min, 15, 120, d.vessel_rest_gap_min);
      this.ONGOING_REST_CAP_HR = this._clamp(cfg.ongoing_rest_cap_hr, 4, 72, d.ongoing_rest_cap_hr);
      this.TRUCK_MIN_CYCLE_MIN = this._clamp(cfg.truck_min_cycle_min, 1, 10, d.truck_min_cycle_min);
      this.TRUCK_MAX_CYCLE_MIN = this._clamp(cfg.truck_max_cycle_min, 20, 120, d.truck_max_cycle_min);
      this.TRUCK_SLOW_MIN = this._clamp(cfg.truck_slow_min, 8, 60, d.truck_slow_min);
      this.TRUCK_DUAL_MAX_MIN = this._clamp(cfg.truck_dual_max_min, 10, 60, d.truck_dual_max_min);
      this.TRUCK_TWIN20_MAX_MIN = this._clamp(cfg.truck_twin20_max_min, 0, 10, d.truck_twin20_max_min);
      if (cfg.updated_at) this.updatedAt = String(cfg.updated_at);
      this.recalcDerived();
    },

    toConfigObject() {
      return {
        qc_imp_mph: this.QC_IMP_MPH,
        qc_exp_mph: this.QC_EXP_MPH,
        tk_imp_mph: this.TK_IMP_MPH,
        tk_exp_mph: this.TK_EXP_MPH,
        hard_imp_min: this.HARD_IMP_MIN,
        hard_exp_min: this.HARD_EXP_MIN,
        hard_row_from: this.HARD_ROW_FROM,
        hard_deck_tier_min: this.HARD_DECK_TIER_MIN,
        low_qc_ids: this.LOW_QC_IDS,
        truck_imp_mph: this.TRUCK_IMP_MPH,
        truck_exp_mph: this.TRUCK_EXP_MPH,
        qc_imp_min_per_move: this.QC_IMP_CYCLE_MIN,
        qc_exp_min_per_move: this.QC_EXP_CYCLE_MIN,
        tk_imp_min_per_move: this.TK_IMP_CYCLE_MIN,
        tk_exp_min_per_move: this.TK_EXP_CYCLE_MIN,
        truck_imp_min_per_move: this.TRUCK_IMP_CYCLE_MIN,
        truck_exp_min_per_move: this.TRUCK_EXP_CYCLE_MIN,
        wait_tolerance_min: this.WAIT_TOLERANCE_MIN,
        stall_gap_min: this.STALL_GAP_MIN,
        max_truck_wait_gap_min: this.MAX_TRUCK_WAIT_GAP_MIN,
        hold_shift_gap_min: this.HOLD_SHIFT_GAP_MIN,
        vessel_rest_gap_min: this.VESSEL_REST_GAP_MIN,
        truck_min_cycle_min: this.TRUCK_MIN_CYCLE_MIN,
        truck_max_cycle_min: this.TRUCK_MAX_CYCLE_MIN,
        truck_slow_min: this.TRUCK_SLOW_MIN,
        truck_dual_max_min: this.TRUCK_DUAL_MAX_MIN,
        truck_twin20_max_min: this.TRUCK_TWIN20_MAX_MIN,
        updated_at: this.updatedAt || ''
      };
    },

    getSlaShortLabel() {
      if (this.TRUCK_IMP_CYCLE_MIN === this.TRUCK_EXP_CYCLE_MIN) return `SLA ≤${this.TRUCK_IMP_CYCLE_MIN}p`;
      return `SLA N≤${this.TRUCK_IMP_CYCLE_MIN}p/X≤${this.TRUCK_EXP_CYCLE_MIN}p`;
    },

    parseBayDeck(posStr, deckTierMin = 80) {
      const clean = String(posStr || '').replace(/\D/g, '');
      if (clean.length < 5 || clean.length > 7) return null;
      const raw = clean.length === 7 ? clean.slice(1) : clean.padStart(6, '0').slice(-6);
      if (raw === '000000') return null;
      const bay = raw.slice(0, 2);
      const row = raw.slice(2, 4);
      const tier = raw.slice(4, 6);
      const bayNum = parseInt(bay, 10);
      const rowNum = parseInt(row, 10);
      const tierNum = parseInt(tier, 10);
      if (bayNum < 1 || bayNum > 70 || rowNum < 0 || rowNum > 20) return null;
      return { raw, bay, row, tier, bayNum, rowNum, tierNum, isDeck: tierNum >= deckTierMin };
    },

    buildHardContextFromJobs(rows, deckTierMin = 80, berthingSide = 'PORT') {
      let maxRowNum = 0, hasRow00 = false, minDeckTier = Infinity;
      const tkIdsSet = new Set(), lowQcIdsSet = new Set();
      const tkBayNums = new Set(), lowQcBayNums = new Set();
      for (let i = 0; i < (rows || []).length; i++) {
        const r = rows[i];
        if (!r) continue;
        const p = this.parseBayDeck(r.pos, deckTierMin);
        if (p) {
          if (p.rowNum === 0) hasRow00 = true;
          if (p.rowNum > maxRowNum) maxRowNum = p.rowNum;
          if (p.isDeck && p.tierNum < minDeckTier) minDeckTier = p.tierNum;
        }
        const cid = this.normalizeCraneId(r.crane || '');
        if (!cid) continue;
        if (this.isTkCraneId(cid)) {
          tkIdsSet.add(cid);
          if (p && p.bayNum) tkBayNums.add(p.bayNum);
        } else if (this.isLowQcCraneId(cid)) {
          lowQcIdsSet.add(cid);
          if (p && p.bayNum) lowQcBayNums.add(p.bayNum);
        }
      }
      const evenMax = Math.max(8, Math.min(18, maxRowNum % 2 === 0 ? maxRowNum : maxRowNum + 1));
      // Trục Row chuẩn Port -> Center -> Stbd: evenMax..2, (00), 1..evenMax-1
      const axis = [];
      for (let r = evenMax; r >= 2; r -= 2) axis.push(String(r).padStart(2, '0'));
      if (hasRow00) axis.push('00');
      for (let r = 1; r <= evenMax - 1; r += 2) axis.push(String(r).padStart(2, '0'));
      const side = String(berthingSide || 'PORT').toUpperCase();
      const rowOrderFromQuay = side === 'STARBOARD' ? [...axis].reverse() : axis;
      const rowFromQuayMap = {};
      rowOrderFromQuay.forEach((rk, idx) => { rowFromQuayMap[rk] = idx + 1; });
      return {
        deckTierMin,
        defaultDeckBase: isFinite(minDeckTier) ? minDeckTier : (deckTierMin === 80 ? 82 : deckTierMin),
        berthingSide: side,
        rowFromQuayMap,
        hasTk: tkIdsSet.size > 0,
        hasLowQc: lowQcIdsSet.size > 0,
        tkIds: Array.from(tkIdsSet).sort(),
        lowQcIds: Array.from(lowQcIdsSet).sort(),
        tkBayNums,
        lowQcBayNums
      };
    },

    classifyHardPosition(posStr, craneId, ioDir = '', ctx = {}) {
      const emptyRes = {
        isHard: false, isHardRow: false, isHardDeck: false,
        hardKind: 'STD', hardLabel: 'Tiêu chuẩn',
        rowFromQuay: 0, deckLevel: 0, bay: '', bayNum: 0, row: '', tier: '',
        allowMin: 0, allowMph: 0, isSharedSweepBay: false, reasonText: ''
      };
      const cidNorm = this.normalizeCraneId(craneId);
      if (!cidNorm || this.isTkCraneId(cidNorm)) return emptyRes;
      const p = this.parseBayDeck(posStr, ctx.deckTierMin || 80);
      if (!p) return emptyRes;

      const rowFromQuay = ctx.rowFromQuayMap?.[p.row] || 0;
      const deckBase = ctx.defaultDeckBase || 82;
      const deckLevel = p.isDeck ? (Math.floor((p.tierNum - deckBase) / 2) + 1) : 0;
      const isHighQc = this.isHighQcCraneId(cidNorm);

      // 1) Row >= HARD_ROW_FROM (11) ngoài bờ sông: ÁP DỤNG CHO MỌI QC
      const isHardRow = rowFromQuay >= this.HARD_ROW_FROM;
      // 2) Boong cao tầng >= HARD_DECK_TIER_MIN (4-5): ÁP DỤNG CHO QC CAO khi tàu có TK hoặc QC thấp
      const isHardDeck = Boolean((ctx.hasTk || ctx.hasLowQc) && isHighQc && p.isDeck && deckLevel >= this.HARD_DECK_TIER_MIN);

      if (!isHardRow && !isHardDeck) {
        return { ...emptyRes, rowFromQuay, deckLevel, bay: p.bay, bayNum: p.bayNum, row: p.row, tier: p.tier };
      }

      const hardRule = this.getHardRule(ioDir);
      const hardKind = (isHardRow && isHardDeck) ? 'BOTH' : (isHardRow ? 'ROW_OUTER' : 'HIGH_DECK');
      const hardLabel = hardKind === 'BOTH'
        ? `Row #${rowFromQuay} sông + Boong T${deckLevel}`
        : (hardKind === 'ROW_OUTER' ? `Row #${rowFromQuay} ngoài sông` : `Boong cao tầng ${deckLevel}`);
      const nearSet = (setObj) => {
        if (!setObj || !setObj.size) return false;
        for (const bn of setObj) if (Math.abs(bn - p.bayNum) <= 2) return true;
        return false;
      };
      const isSharedSweepBay = nearSet(ctx.tkBayNums) || nearSet(ctx.lowQcBayNums);
      const reasonText = hardKind === 'BOTH'
        ? `Row #${rowFromQuay} ngoài sông (≥${this.HARD_ROW_FROM}) + Boong tầng ${deckLevel} (ĐM ${hardRule.allowMin}p)`
        : (hardKind === 'ROW_OUTER'
            ? `Row #${rowFromQuay} ngoài bờ sông (≥${this.HARD_ROW_FROM}, ĐM ${hardRule.allowMin}p)`
            : `Boong cao tầng ${deckLevel} (≥T${this.HARD_DECK_TIER_MIN}, QC cao rà hộ TK/QC thấp · ĐM ${hardRule.allowMin}p)`);

      return {
        isHard: true, isHardRow, isHardDeck, hardKind, hardLabel,
        rowFromQuay, deckLevel, bay: p.bay, bayNum: p.bayNum, row: p.row, tier: p.tier,
        allowMin: hardRule.allowMin, allowMph: hardRule.allowMph, isSharedSweepBay, reasonText
      };
    },

    getCraneRule(craneId, ioDir = '') {
      const isTk = /^TK/i.test(String(craneId || '').trim());
      const dir = String(ioDir || '').trim().toUpperCase();
      const isImp = /^(IMP|IMPORT|NHẬP|NHAP|DỠ)/.test(dir);
      const isExp = /^(EXP|EXPORT|XUẤT|XUAT|XẾP)/.test(dir);
      let targetMph = isTk ? ((this.TK_IMP_MPH + this.TK_EXP_MPH) / 2) : ((this.QC_IMP_MPH + this.QC_EXP_MPH) / 2);
      if (isImp) targetMph = isTk ? this.TK_IMP_MPH : this.QC_IMP_MPH;
      else if (isExp) targetMph = isTk ? this.TK_EXP_MPH : this.QC_EXP_MPH;
      const stdCycle = Number((60 / Math.max(1, targetMph)).toFixed(2));
      return { isTk, dir: isImp ? 'IMP' : (isExp ? 'EXP' : 'MIX'), targetMph, stdCycle, waitTrigger: Number((stdCycle + this.WAIT_TOLERANCE_MIN).toFixed(2)) };
    },

    getTruckRule(ioDir = '') {
      const dir = String(ioDir || '').trim().toUpperCase();
      const isImp = /^(IMP|IMPORT|NHẬP|NHAP|DỠ)/.test(dir);
      const isExp = /^(EXP|EXPORT|XUẤT|XUAT|XẾP)/.test(dir);
      let targetMph = (this.TRUCK_IMP_MPH + this.TRUCK_EXP_MPH) / 2;
      if (isImp) targetMph = this.TRUCK_IMP_MPH;
      else if (isExp) targetMph = this.TRUCK_EXP_MPH;
      return { dir: isImp ? 'IMP' : (isExp ? 'EXP' : 'MIX'), targetMph, stdCycle: Number((60 / Math.max(0.5, targetMph)).toFixed(1)) };
    },

    getCraneLegWidthM(cid) {
      const k = this.normalizeCraneId(cid);
      if (k && Number.isFinite(this.CRANE_LEG_WIDTHS_MAP[k])) return this.CRANE_LEG_WIDTHS_MAP[k];
      return this.isTkCraneId(k) ? (this.TK_LEG_SPAN_M || 16) : (this.QC_LEG_SPAN_M || 25);
    },

    evaluateBayClearance(bayA, bayB, cidA = '', cidB = '') {
      const a = parseInt(bayA, 10), b = parseInt(bayB, 10);
      const freeMax = this.TK_FREE_MAX_ROW || 9, adjMax = this.TK_ADJ_OFFSET_MAX_ROW || 8, sharedMax = this.TK_SHARED_HOLD_MAX_ROW || 6;
      if (isNaN(a) || isNaN(b) || a <= 0 || b <= 0) return { valid: false, sameHold: false, canWorkSimultaneously: true, distM: 999, tkReachMode: 'FREE', tkMaxReachRow: freeMax, tkCenterOffsetM: 0, qcProtrudingOdd: false };
      const pitch40 = Math.abs(b - a) / 4;
      const distM = Number((pitch40 * 13.7).toFixed(1));
      const sameHold = ((a % 4 !== 0) && (b % 4 !== 0)) ? (Math.floor((a - 1) / 4) === Math.floor((b - 1) / 4)) : (pitch40 < 0.75);
      const aTk = this.isTkCraneId(cidA), bTk = this.isTkCraneId(cidB);
      const wA = this.getCraneLegWidthM(cidA), wB = this.getCraneLegWidthM(cidB);
      const slewM = this.TK_SLEW_OFFSET_M || 14;
      if (!aTk && !bTk) {
        const req = (wA + wB) / 2;
        return { valid: true, sameHold, distM, canWorkSimultaneously: !sameHold && distM >= req && (req < 20 || (pitch40 - 1) >= 0.95), tkReachMode: 'FREE', tkMaxReachRow: freeMax, tkCenterOffsetM: 0, qcProtrudingOdd: false };
      }
      if (aTk !== bTk) {
        const wQc = aTk ? wB : wA, wTk = aTk ? wA : wB, qcBay = aTk ? b : a;
        const halfSum = Number(((wQc + wTk) / 2).toFixed(1));
        const tkCenterOffsetM = Math.max(0, Number((halfSum - distM).toFixed(1)));
        const qcProtrudingOdd = Boolean((qcBay % 2 === 1) && !sameHold && distM <= (halfSum - 5.5));
        const req = Number(Math.max(wQc / 2 - 2.5, halfSum - slewM).toFixed(1));
        if (sameHold) return { valid: true, sameHold: true, distM, canWorkSimultaneously: false, tkReachMode: 'SHARED_HOLD_QC_CENTER', tkMaxReachRow: sharedMax, tkCenterOffsetM, qcProtrudingOdd: false };
        if (distM < halfSum) {
          const rMax = (qcProtrudingOdd || tkCenterOffsetM >= 7.0) ? adjMax : Math.min(freeMax, adjMax + 1);
          return { valid: true, sameHold: false, distM, canWorkSimultaneously: distM >= req, tkReachMode: 'ADJACENT_OFFSET', tkMaxReachRow: rMax, tkCenterOffsetM, qcProtrudingOdd };
        }
        return { valid: true, sameHold: false, distM, canWorkSimultaneously: true, tkReachMode: 'FREE', tkMaxReachRow: freeMax, tkCenterOffsetM: 0, qcProtrudingOdd: false };
      }
      const req = Math.max(8, ((wA + wB) / 2) - slewM * 0.65);
      return { valid: true, sameHold, distM, canWorkSimultaneously: !sameHold && distM >= req, tkReachMode: 'FREE', tkMaxReachRow: freeMax, tkCenterOffsetM: 0, qcProtrudingOdd: false };
    },

    classifyWaitSubtype(prevIo = '', curIo = '', prevExt = false, curExt = false) {
      const a = String(prevIo || '').toUpperCase().startsWith('E') ? 'EXP' : (prevIo ? 'IMP' : '');
      const b = String(curIo || '').toUpperCase().startsWith('E') ? 'EXP' : (curIo ? 'IMP' : '');
      if (a && b && a !== b) return { waitCategory: 'WAIT_IO_SWITCH', kindCode: 'CHỜ_CHUYỂN_NHẬP_XUẤT' };
      if (Boolean(prevExt) !== Boolean(curExt)) return { waitCategory: 'WAIT_MIXED', kindCode: 'CHỜ_XE_XEN_KẼ' };
      if (Boolean(curExt)) return { waitCategory: 'WAIT_SHIPSIDE', kindCode: 'CHỜ_XE_BÃI_NGOÀI' };
      return { waitCategory: 'WAIT_CY', kindCode: 'CHỜ_XE_NỘI_BỘ' };
    },

    classifyCraneGap(craneId, gapMin, prevPos, curPos, deckTierMin = 80, ioDir = '', hardInfo = null, extraCtx = null) {
      const baseRule = this.getCraneRule(craneId, ioDir);
      const isHard = Boolean(hardInfo && hardInfo.isHard);
      const effStdCycle = isHard ? hardInfo.allowMin : baseRule.stdCycle;
      const effWaitTrigger = Number((effStdCycle + this.WAIT_TOLERANCE_MIN).toFixed(2));
      const rule = { ...baseRule, stdCycle: effStdCycle, waitTrigger: effWaitTrigger, isHard };
      const pPrev = this.parseBayDeck(prevPos, deckTierMin);
      const pCur = this.parseBayDeck(curPos, deckTierMin);
      const sameHold = Boolean(pPrev && pCur && Math.abs(pCur.bayNum - pPrev.bayNum) <= 2);
      const movedHold = Boolean(pPrev && pCur && Math.abs(pCur.bayNum - pPrev.bayNum) >= 4);
      const deckChanged = Boolean(pPrev && pCur && pPrev.isDeck !== pCur.isDeck);
      const swappedHatch = Boolean(sameHold && deckChanged);
      const hatchMin = Math.max(3, Number(this.HATCH_COVER_GAP_MIN) || 6.0);
      const hatchMax = Math.max(30, this.MAX_TRUCK_WAIT_GAP_MIN + 15);
      const holdMax = Math.max(35, this.MAX_TRUCK_WAIT_GAP_MIN + 20);
      const hatchAction = swappedHatch ? (pPrev.isDeck && !pCur.isDeck ? 'MỞ_NẮP_HẦM' : 'ĐÓNG_NẮP_HẦM') : '';
      if (swappedHatch && gapMin >= hatchMin && gapMin <= hatchMax) {
        return { kind: 'ĐÓNG_MỞ_NẮP_HẦM', hatchAction, sameHold, movedHold, swappedHatch, isDowntime: true, isWait: false, isStall: false, isHardPos: isHard, waitExcess: 0, waitCategory: '', rule };
      }
      if (movedHold && gapMin >= (deckChanged ? hatchMin : this.HOLD_SHIFT_GAP_MIN) && gapMin <= holdMax) {
        return { kind: 'CHUYỂN_HẦM', hatchAction: deckChanged ? 'KÈM_NẮP_HẦM' : '', sameHold, movedHold, swappedHatch: deckChanged, isDowntime: true, isWait: false, isStall: false, isHardPos: isHard, waitExcess: 0, waitCategory: '', rule };
      }
      if (gapMin > this.MAX_TRUCK_WAIT_GAP_MIN) {
        return { kind: 'DỪNG_MÁNG_NGHỈ', hatchAction, sameHold, movedHold, swappedHatch, isDowntime: true, isWait: false, isStall: false, isHardPos: isHard, waitExcess: 0, waitCategory: '', rule };
      }
      if (gapMin > rule.waitTrigger) {
        const waitExcess = Math.max(0, gapMin - rule.stdCycle);
        const isStall = gapMin >= this.STALL_GAP_MIN;
        const ws = this.classifyWaitSubtype(extraCtx?.prevIo || '', extraCtx?.curIo || ioDir || '', Boolean(extraCtx?.prevExternal), Boolean(extraCtx?.curExternal));
        const kind = isHard ? 'VỊ_TRÍ_KHÓ_CHỜ_XE' : ws.kindCode;
        return { kind, waitCategory: ws.waitCategory, hatchAction, sameHold, movedHold, swappedHatch, isDowntime: false, isWait: true, isStall, isHardPos: isHard, waitExcess, rule };
      }
      return { kind: isHard ? 'VỊ_TRÍ_KHÓ_ĐẠT' : 'NHỊP_CHUẨN', hatchAction, sameHold, movedHold, swappedHatch, isDowntime: false, isWait: false, isStall: false, isHardPos: isHard, waitExcess: 0, waitCategory: '', rule };
    }
  };
  OPS_BENCHMARKS.recalcDerived();

  async function syncBenchmarksFromCloud(cfg, headers, force) {
    const now = Date.now();
    if (!force && (now - OPS_BENCHMARKS._lastSyncAt) < 60000) return OPS_BENCHMARKS.toConfigObject();
    if (_inFlightBenchmarks) return _inFlightBenchmarks;
    OPS_BENCHMARKS._lastSyncAt = now;
    const bmPath = (cfg && cfg.benchmarksPath) || DEFAULT_CFG.benchmarksPath;
    _inFlightBenchmarks = fetchJson(storageUrl(cfg, bmPath), headers, cfg.fetchTimeoutMs || 8000)
      .then(data => {
        if (data && typeof data === 'object') OPS_BENCHMARKS.applyConfig(data);
        return OPS_BENCHMARKS.toConfigObject();
      })
      .finally(() => { _inFlightBenchmarks = null; });
    return _inFlightBenchmarks;
  }

  function getHeaders(cfg) {
    return {
      apikey: cfg.supabaseKey,
      Authorization: 'Bearer ' + cfg.supabaseKey
    };
  }

  function storageUrl(cfg, objectPath) {
    const cleanPath = encodeURI(String(objectPath || '').replace(/^\/+/, ''));
    return `${cfg.supabaseUrl}/storage/v1/object/${cfg.bucket}/${cleanPath}?v=${Math.floor(Date.now() / 60000)}`;
  }

  const _gwStoFolderCache = new Map();
  async function gwStoObjectExists(url, headers) {
    const m = /^https?:\/\/[^/]+\/storage\/v1\/object\/(?:public\/)?([^/]+)\/([^?]+)/i.exec(String(url || ''));
    if (!m) return true;
    const baseHost = url.slice(0, url.indexOf('/storage/v1/object/'));
    const bucket = m[1];
    const objPath = decodeURI(m[2]).replace(/^\/+/, '');
    const slash = objPath.lastIndexOf('/');
    const folder = slash >= 0 ? objPath.slice(0, slash) : '';
    const baseName = slash >= 0 ? objPath.slice(slash + 1) : objPath;
    const cacheKey = `${baseHost}|${bucket}|${folder}`;
    const hit = _gwStoFolderCache.get(cacheKey);
    if (hit && (Date.now() - hit.ts) < 45000) return hit.set.has(baseName);
    try {
      const h = Object.assign({}, headers || {}, { 'Content-Type': 'application/json' });
      if (/^sb_publishable_/i.test(String(h.apikey || ''))) delete h.Authorization;
      const r = await fetch(`${baseHost}/storage/v1/object/list/${bucket}`, {
        method: 'POST', cache: 'no-store', headers: h,
        body: JSON.stringify({ prefix: folder, limit: 1000, offset: 0, sortBy: { column: 'name', order: 'asc' } })
      });
      if (!r.ok) return true;
      const arr = await r.json();
      const set = new Set();
      if (Array.isArray(arr)) arr.forEach(it => { if (it && it.name) set.add(String(it.name)); });
      _gwStoFolderCache.set(cacheKey, { ts: Date.now(), set });
      return set.has(baseName);
    } catch (_) {
      return true;
    }
  }
  async function fetchJson(url, headers, timeoutMs) {
    if (String(url || '').includes('/storage/v1/object/') && headers && headers.apikey) {
      if (!(await gwStoObjectExists(url, headers))) return null;
    }
    const ms = Math.max(3000, Number(timeoutMs) || DEFAULT_CFG.fetchTimeoutMs || 12000);
    const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), ms) : null;
    try {
      const res = await fetch(url, { cache: 'default', headers, signal: ctrl ? ctrl.signal : undefined });
      if (!res.ok) return null;
      return await res.json();
    } catch (_) {
      return null;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  const _VN_OFFSET_MS = 7 * 3600000;
  const _VN_DATE_RE = /^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})\s+(\d{1,2}):(\d{2})(?::(\d{2}))?(?:\s*(AM|PM|SA|CH))?/i;

  function parseDoneAtMs(rawVal) {
    if (!rawVal) return 0;
    if (typeof rawVal === 'number') return Number.isFinite(rawVal) ? rawVal : 0;
    const s = String(rawVal).trim();
    const m = _VN_DATE_RE.exec(s);
    if (m) {
      let dd = +m[1], mo = +m[2], yy = +m[3];
      if (yy < 100) yy += 2000;
      if (mo > 12 && dd <= 12) { const tmp = dd; dd = mo; mo = tmp; }
      let hh = +m[4], mi = +m[5], ss = m[6] ? +m[6] : 0;
      if (m[7]) {
        const ap = m[7].toUpperCase();
        if ((ap === 'PM' || ap === 'CH') && hh < 12) hh += 12;
        if ((ap === 'AM' || ap === 'SA') && hh === 12) hh = 0;
      }
      const t = Date.UTC(yy, mo - 1, dd, hh, mi, ss) - _VN_OFFSET_MS;
      return Number.isFinite(t) ? t : 0;
    }
    const t = Date.parse(s);
    return Number.isFinite(t) ? t : 0;
  }

  function roundNum(v, d) {
    const n = Number(v);
    const dec = (typeof d === 'number') ? d : 1;
    return Number.isFinite(n) ? Number(n.toFixed(dec)) : null;
  }

  function calcPercentile(sortedNums, p, decimals) {
    if (!sortedNums || !sortedNums.length) return null;
    const dec = (typeof decimals === 'number') ? decimals : 1;
    if (sortedNums.length === 1) return roundNum(sortedNums[0], dec);
    const pos = (sortedNums.length - 1) * p;
    const lo = Math.floor(pos);
    const hi = Math.min(sortedNums.length - 1, Math.ceil(pos));
    const frac = pos - lo;
    return roundNum(sortedNums[lo] + (sortedNums[hi] - sortedNums[lo]) * frac, dec);
  }

  function calcDistributionStats(values, decimals) {
    const dec = (typeof decimals === 'number') ? decimals : 1;
    const clean = (values || []).filter(v => Number.isFinite(v) && v >= 0).sort((a, b) => a - b);
    const n = clean.length;
    if (!n) {
      return { n: 0, avg: null, min: null, p25: null, med: null, p75: null, p90: null, p95: null, max: null, iqr: null, std: null, cvPct: null };
    }
    const sum = clean.reduce((a, b) => a + b, 0);
    const avg = sum / n;
    const variance = n > 1 ? clean.reduce((a, b) => a + Math.pow(b - avg, 2), 0) / n : 0;
    const std = Math.sqrt(variance);
    const p25 = calcPercentile(clean, 0.25, 4);
    const med = calcPercentile(clean, 0.50, 4);
    const p75 = calcPercentile(clean, 0.75, 4);
    const p90 = calcPercentile(clean, 0.90, 4);
    const p95 = calcPercentile(clean, 0.95, 4);
    return {
      n,
      avg: roundNum(avg, dec),
      min: roundNum(clean[0], dec),
      p25: roundNum(p25, dec),
      med: roundNum(med, dec),
      p75: roundNum(p75, dec),
      p90: roundNum(p90, dec),
      p95: roundNum(p95, dec),
      max: roundNum(clean[n - 1], dec),
      iqr: roundNum(p75 - p25, dec),
      std: roundNum(std, dec),
      cvPct: avg > 0 ? roundNum((std / avg) * 100, 1) : 0
    };
  }

  function fmtClockVn(ms) {
    if (!ms || !Number.isFinite(ms)) return '—';
    const d = new Date(ms + 7 * 3600000);
    if (isNaN(d.getTime())) return '—';
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getUTCDate())}/${p(d.getUTCMonth() + 1)} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
  }

  function escHtml(s) {
    return String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function vnPartsFromMs(ms) {
    const d = new Date(ms + 7 * 3600000);
    const pad = n => String(n).padStart(2, '0');
    const yy = d.getUTCFullYear();
    const mo = d.getUTCMonth() + 1;
    const dd = d.getUTCDate();
    const hh = d.getUTCHours();
    return {
      key: `${yy}-${pad(mo)}-${pad(dd)} ${pad(hh)}`,
      date: `${pad(dd)}/${pad(mo)}`,
      hour: `${pad(hh)}h`,
      window: `${pad(hh)}h–${pad((hh + 1) % 24)}h`,
      label: `${pad(dd)}/${pad(mo)} ${pad(hh)}h`,
      floorMs: Date.UTC(yy, mo - 1, dd, hh, 0, 0) - 7 * 3600000
    };
  }

  function formatDurationHm(hoursVal) {
    const totalMin = Math.round(Math.max(0, Number(hoursVal) || 0) * 60);
    const hh = Math.floor(totalMin / 60);
    const mm = totalMin % 60;
    return hh > 0 ? `${hh}g ${String(mm).padStart(2, '0')}p` : `${mm}p`;
  }

  /**
   * Tính TRỌN BỘ tất cả chỉ số từ jobs.json:
   *  - cranes (vessel_gross_mph, vessel_net_mph, vessel_last_60m_mph, est_hours_remaining, est_etc_at, by_crane[], hourly[])
   *  - truck_wait (crane_wait + tractor_cycle Med/P90/trucks_per_crane/top_slow_trucks)
   *  - vessel_productivity (xuyên suốt theo giờ làm + tổng cuối cùng cả tàu)
   */
  function computeFullMetricsFromJobs(jobRows, meta) {
    const nowMs = Date.now();
    const rows = Array.isArray(jobRows) ? jobRows : [];
    const m = meta || {};
    const isFinalized = Boolean(m.isFinalized);
    const remaining = Math.max(0, Number(m.remaining || 0));

    const craneMap = new Map();
    const truckMap = new Map();
    const hourMap = new Map();
    const completedSorted = [];
    let vesselFirstDoneMs = 0;
    let vesselLastDoneMs = 0;

    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r || String(r.status || '').toUpperCase() !== 'C') continue;
      const ts = parseDoneAtMs(r.done_at);
      const cid = String(r.crane || '').trim().toUpperCase();
      const tid = String(r.truck || '').trim().toUpperCase();
      const isExp = (r.io === 'Export' || /xếp\s*tàu/i.test(r.job_type || ''));

      if (ts > 0) {
        if (!vesselFirstDoneMs || ts < vesselFirstDoneMs) vesselFirstDoneMs = ts;
        if (ts > vesselLastDoneMs) vesselLastDoneMs = ts;
        const vp = vnPartsFromMs(ts);
        completedSorted.push({ ts, isExp, cid, vp });

        let hRec = hourMap.get(vp.key);
        if (!hRec) {
          hRec = { hour_key: vp.key, label: vp.label, date: vp.date, hour: vp.hour, window: vp.window, floorMs: vp.floorMs, total_moves: 0, imp_moves: 0, exp_moves: 0, by_crane: {}, cranesSet: new Set() };
          hourMap.set(vp.key, hRec);
        }
        hRec.total_moves += 1;
        if (isExp) hRec.exp_moves += 1; else hRec.imp_moves += 1;
        if (cid) {
          hRec.by_crane[cid] = (hRec.by_crane[cid] || 0) + 1;
          hRec.cranesSet.add(cid);
        }
      }

      if (cid) {
        let cRec = craneMap.get(cid);
        if (!cRec) {
          cRec = { crane_id: cid, moves_done: 0, import_done: 0, export_done: 0, events: [], trucks: new Set() };
          craneMap.set(cid, cRec);
        }
        cRec.moves_done += 1;
        if (isExp) cRec.export_done += 1; else cRec.import_done += 1;
        if (ts > 0) cRec.events.push({ ts, pos: r.pos || '', io: isExp ? 'Export' : 'Import' });
        if (tid) cRec.trucks.add(tid);
      }

      if (tid && ts > 0) {
        let tRec = truckMap.get(tid);
        if (!tRec) {
          tRec = { truck_id: tid, trips: 0, timestamps: [], last_crane: '', last_done_ms: 0 };
          truckMap.set(tid, tRec);
        }
        tRec.trips += 1;
        tRec.timestamps.push({ ts, is20: OPS_BENCHMARKS.isTwin20Size(r.size || r.iso), io: isExp ? 'EXP' : 'IMP', crane: cid });
        if (ts >= tRec.last_done_ms) {
          tRec.last_done_ms = ts;
          if (cid) tRec.last_crane = cid;
        }
      }
    }

    completedSorted.sort((a, b) => a.ts - b.ts);
    const refNowMs = (!isFinalized && vesselLastDoneMs > 0 && (nowMs - vesselLastDoneMs) <= 15 * 60000) ? nowMs : (vesselLastDoneMs || nowMs);

    const allCraneGapsUnder30 = [];
    const allCraneWaitExcess = [];
    let totalStalls5to30 = 0, totalStallMin = 0, totalLongStopsOver30 = 0;
    let totalActiveCraneHours = 0, vesselLast60mMoves = 0;

    const byCrane = [];
    for (const cid of Array.from(craneMap.keys()).sort()) {
      const c = craneMap.get(cid);
      c.events.sort((a, b) => a.ts - b.ts);
      const firstMs = c.events[0]?.ts || 0;
      const lastMs = c.events[c.events.length - 1]?.ts || 0;
      const cRule = OPS_BENCHMARKS.getCraneRule(cid);

      let activeMin = c.events.length > 0 ? cRule.stdCycle : 0, stalls5to30 = 0, stallMin = 0, longStops = 0, maxGapUnder30 = 0;
      const gapsUnder30 = [], waitExcessList = [];
      for (let k = 1; k < c.events.length; k++) {
        const prevE = c.events[k - 1];
        const curE = c.events[k];
        const gMin = (curE.ts - prevE.ts) / 60000;
        if (gMin <= 0) continue;
        const gCls = OPS_BENCHMARKS.classifyCraneGap(cid, gMin, prevE.pos, curE.pos, 80, curE.io);
        if (!gCls.isDowntime) {
          activeMin += gMin;
          gapsUnder30.push(gMin); allCraneGapsUnder30.push(gMin);
          if (gMin > maxGapUnder30) maxGapUnder30 = gMin;
          waitExcessList.push(gCls.waitExcess); allCraneWaitExcess.push(gCls.waitExcess);
          if (gCls.isStall) { stalls5to30 += 1; stallMin += gCls.waitExcess; }
        } else {
          longStops += 1;
          activeMin += cRule.stdCycle;
        }
      }
      totalStalls5to30 += stalls5to30;
      totalStallMin += stallMin;
      totalLongStopsOver30 += longStops;

      const elapsedHr = (firstMs && lastMs > firstMs) ? Math.max(0.25, (lastMs - firstMs) / 3600000) : (c.moves_done > 0 ? 0.5 : 0);
      const activeHr = activeMin > 0 ? Math.max(0.15, activeMin / 60) : elapsedHr;
      totalActiveCraneHours += activeHr;

      const last60mCnt = c.events.filter(e => e.ts >= refNowMs - 3600000 && e.ts <= refNowMs).length;
      vesselLast60mMoves += last60mCnt;
      const idleNowMin = lastMs > 0 ? Number(Math.max(0, (nowMs - lastMs) / 60000).toFixed(1)) : null;

      let status = 'ACTIVE';
      if (isFinalized) status = 'DONE';
      else if (idleNowMin !== null && idleNowMin > OPS_BENCHMARKS.MAX_TRUCK_WAIT_GAP_MIN) status = 'PAUSED';
      else if (idleNowMin !== null && idleNowMin > 10) status = 'WAITING_TRUCK';

      byCrane.push({
        crane_id: cid,
        moves_done: c.moves_done,
        import_done: c.import_done,
        export_done: c.export_done,
        active_trucks_seen: c.trucks.size,
        first_done_at: firstMs ? new Date(firstMs).toISOString() : '',
        last_done_at: lastMs ? new Date(lastMs).toISOString() : '',
        active_hours: Number(activeHr.toFixed(2)),
        gross_mph: elapsedHr > 0 ? Number((c.moves_done / elapsedHr).toFixed(1)) : 0,
        net_mph: activeHr > 0 ? Number((c.moves_done / activeHr).toFixed(1)) : 0,
        last_60m_mph: last60mCnt,
        avg_cycle_min: gapsUnder30.length ? Number((gapsUnder30.reduce((a, b) => a + b, 0) / gapsUnder30.length).toFixed(2)) : null,
        avg_wait_truck_min: waitExcessList.length ? Number((waitExcessList.reduce((a, b) => a + b, 0) / waitExcessList.length).toFixed(2)) : null,
        stalls_5_to_30m: stalls5to30,
        stall_wait_min: Number(stallMin.toFixed(1)),
        max_gap_under_30m: Number(maxGapUnder30.toFixed(1)),
        long_stops_over_30m: longStops,
        current_idle_min: idleNowMin,
        status
      });
    }

    const allTractorCycles = [];
    const byTruck = [];
    for (const t of truckMap.values()) {
      const { cycles: cycs, twin20Pairs } = OPS_BENCHMARKS.extractTruckCycles(t.timestamps);
      cycs.forEach(d => allTractorCycles.push(d));
      byTruck.push({
        truck_id: t.truck_id,
        trips: t.trips,
        twin20_pairs: twin20Pairs,
        physical_trips: Math.max(0, t.trips - twin20Pairs),
        sample_cycles: cycs.length,
        avg_cycle_min: cycs.length ? Number((cycs.reduce((a, b) => a + b, 0) / cycs.length).toFixed(1)) : null,
        last_crane: t.last_crane,
        last_done_at: t.last_done_ms ? new Date(t.last_done_ms).toISOString() : ''
      });
    }
    allTractorCycles.sort((a, b) => a - b);
    byTruck.sort((a, b) => (b.avg_cycle_min || 0) - (a.avg_cycle_min || 0) || b.trips - a.trips);

    // Nghỉ toàn tàu ≥30p (tách trọn vẹn cả 30p đầu, gồm cả nghỉ đang diễn ra sau move cuối khi chưa chốt tàu)
    const restGapMs = OPS_BENCHMARKS.VESSEL_REST_GAP_MIN * 60000;
    let internalDowntimeMs = 0;
    const downtimeIntervals = [];
    for (let i = 1; i < completedSorted.length; i++) {
      const gapV = completedSorted[i].ts - completedSorted[i - 1].ts;
      if (gapV >= restGapMs) { internalDowntimeMs += gapV; downtimeIntervals.push([completedSorted[i - 1].ts, completedSorted[i].ts]); }
    }
    const trailingIdleMs = vesselLastDoneMs > 0 ? Math.max(0, nowMs - vesselLastDoneMs) : 0;
    const isVesselRestingNow = Boolean(!isFinalized && trailingIdleMs >= restGapMs && trailingIdleMs <= OPS_BENCHMARKS.ONGOING_REST_CAP_HR * 3600000);
    const ongoingRestMs = isVesselRestingNow ? trailingIdleMs : 0;
    if (isVesselRestingNow) downtimeIntervals.push([vesselLastDoneMs, nowMs]);
    const vesselDowntimeMs = internalDowntimeMs + ongoingRestMs;

    const dtUpTo = (tsMark) => {
      let s = 0;
      for (let i = 0; i < downtimeIntervals.length; i++) {
        const [a, b] = downtimeIntervals[i];
        if (tsMark <= a) break;
        s += Math.max(0, Math.min(tsMark, b) - a);
      }
      return s;
    };

    const grossEndMs = isVesselRestingNow ? nowMs : vesselLastDoneMs;
    const elapsedGrossHr = (vesselFirstDoneMs && grossEndMs > vesselFirstDoneMs)
      ? Math.max(0.15, (grossEndMs - vesselFirstDoneMs) / 3600000)
      : (completedSorted.length > 0 ? 0.15 : 0);
    const activeNetHr = elapsedGrossHr > 0
      ? Math.max(0.15, Math.max(0, (grossEndMs - vesselFirstDoneMs) - vesselDowntimeMs) / 3600000)
      : 0;
    const finalGrossMph = elapsedGrossHr > 0 ? Number((completedSorted.length / elapsedGrossHr).toFixed(1)) : 0;
    const finalNetMph = activeNetHr > 0 ? Number((completedSorted.length / activeNetHr).toFixed(1)) : 0;
    const craneIntensity = activeNetHr > 0 ? Number((totalActiveCraneHours / activeNetHr).toFixed(2)) : 0;
    const avgCraneGrossMph = totalActiveCraneHours > 0 ? Number((completedSorted.length / totalActiveCraneHours).toFixed(1)) : 0;

    let berthMph = null;
    if (m.etb && vesselLastDoneMs > 0) {
      const etbMs = parseDoneAtMs(m.etb);
      if (etbMs > 0 && etbMs < vesselLastDoneMs && (vesselLastDoneMs - etbMs) <= 120 * 3600000) {
        berthMph = Number((completedSorted.length / Math.max(0.25, (vesselLastDoneMs - etbMs) / 3600000)).toFixed(1));
      }
    }

    const sortedHours = Array.from(hourMap.values()).sort((a, b) => a.hour_key.localeCompare(b.hour_key));
    const hourly = sortedHours.slice(-48).map(h => ({
      hour_key: h.hour_key,
      label: h.label,
      total_moves: h.total_moves,
      by_crane: h.by_crane
    }));

    const cumulativeTimeline = [];
    let peakHourMph = 0, peakHourLabel = '';
    if (completedSorted.length > 0) {
      const startFloor = completedSorted[0].vp.floorMs;
      const endFloor = completedSorted[completedSorted.length - 1].vp.floorMs;
      const spanSlots = Math.max(0, Math.round((endFloor - startFloor) / 3600000));
      const slots = [];
      if (spanSlots <= 72) {
        for (let i = 0; i <= spanSlots; i++) slots.push(vnPartsFromMs(startFloor + i * 3600000));
      } else {
        sortedHours.forEach(h => slots.push({ key: h.hour_key, date: h.date, hour: h.hour, window: h.window, floorMs: h.floorMs }));
      }
      let cumMoves = 0, prevMph = null;
      slots.forEach((sl, idx) => {
        const hRec = hourMap.get(sl.key);
        const hm = hRec ? hRec.total_moves : 0;
        cumMoves += hm;
        if (hm > peakHourMph) { peakHourMph = hm; peakHourLabel = `${sl.date} ${sl.window}`; }
        const isLast = idx === slots.length - 1;
        const effEnd = isLast ? vesselLastDoneMs : Math.min(sl.floorMs + 3600000, vesselLastDoneMs);
        const elG = Math.max(0.15, (effEnd - vesselFirstDoneMs) / 3600000);
        const elN = Math.max(0.15, Math.max(0, (effEnd - vesselFirstDoneMs) - dtUpTo(effEnd)) / 3600000);
        const cg = Number((cumMoves / elG).toFixed(1));
        const cn = Number((cumMoves / elN).toFixed(1));
        const delta = prevMph !== null ? Number((cg - prevMph).toFixed(1)) : 0;
        prevMph = cg;
        cumulativeTimeline.push({
          key: sl.key,
          date: sl.date,
          hour: sl.hour,
          window: sl.window,
          hourly_moves: hm,
          hourly_imp: hRec ? hRec.imp_moves : 0,
          hourly_exp: hRec ? hRec.exp_moves : 0,
          active_cranes: hRec ? hRec.cranesSet.size : 0,
          cum_moves: cumMoves,
          elapsed_hr: Number(elG.toFixed(2)),
          cum_gross_mph: cg,
          cum_net_mph: cn,
          delta_vs_prev: delta
        });
      });
    }

    const activeCranesNow = byCrane.filter(c => c.status === 'ACTIVE' || c.status === 'WAITING_TRUCK').length || byCrane.length;
    const estRate = vesselLast60mMoves >= 8 ? vesselLast60mMoves : (finalGrossMph > 0 ? finalGrossMph : 0);
    const estHoursRem = (remaining > 0 && estRate > 0) ? Number((remaining / estRate).toFixed(2)) : (remaining === 0 ? 0 : null);
    const estEtcAt = estHoursRem !== null ? new Date(nowMs + estHoursRem * 3600000).toISOString() : '';

    return {
      vessel_productivity: {
        has_data: completedSorted.length > 0,
        is_finalized: isFinalized,
        final_gross_mph: finalGrossMph,
        final_net_mph: finalNetMph,
        berth_mph: berthMph,
        elapsed_gross_hr: Number(elapsedGrossHr.toFixed(2)),
        active_net_hr: Number(activeNetHr.toFixed(2)),
        vessel_downtime_min: Math.round(vesselDowntimeMs / 60000),
        crane_intensity: craneIntensity,
        avg_crane_gross_mph: avgCraneGrossMph,
        last_60m_mph: vesselLast60mMoves,
        latest_hour_mph: cumulativeTimeline.length ? cumulativeTimeline[cumulativeTimeline.length - 1].hourly_moves : 0,
        peak_hour_mph: peakHourMph,
        peak_hour_label: peakHourLabel,
        first_move_at: vesselFirstDoneMs ? new Date(vesselFirstDoneMs).toISOString() : '',
        last_move_at: vesselLastDoneMs ? new Date(vesselLastDoneMs).toISOString() : '',
        cumulative_timeline: cumulativeTimeline
      },
      cranes: {
        active_crane_count: activeCranesNow,
        active_crane_ids: byCrane.map(c => c.crane_id),
        total_cranes_worked: byCrane.length,
        vessel_gross_mph: finalGrossMph,
        vessel_net_mph: finalNetMph,
        vessel_final_gross_mph: finalGrossMph,
        vessel_final_net_mph: finalNetMph,
        vessel_last_60m_mph: vesselLast60mMoves,
        est_hours_remaining: estHoursRem,
        est_etc_at: estEtcAt,
        first_move_at: vesselFirstDoneMs ? new Date(vesselFirstDoneMs).toISOString() : '',
        last_move_at: vesselLastDoneMs ? new Date(vesselLastDoneMs).toISOString() : '',
        by_crane: byCrane,
        hourly
      },
      truck_wait: {
        crane_wait: {
          avg_cycle_min: allCraneGapsUnder30.length ? Number((allCraneGapsUnder30.reduce((a, b) => a + b, 0) / allCraneGapsUnder30.length).toFixed(2)) : null,
          avg_wait_excess_min: allCraneWaitExcess.length ? Number((allCraneWaitExcess.reduce((a, b) => a + b, 0) / allCraneWaitExcess.length).toFixed(2)) : null,
          stalls_5_to_30m: totalStalls5to30,
          total_stall_min: Number(totalStallMin.toFixed(1)),
          long_stops_over_30m: totalLongStopsOver30
        },
        tractor_cycle: {
          active_trucks_count: truckMap.size,
          trucks_per_crane: activeCranesNow > 0 ? Number((truckMap.size / activeCranesNow).toFixed(1)) : 0,
          sample_cycles: allTractorCycles.length,
          avg_cycle_min: allTractorCycles.length ? Number((allTractorCycles.reduce((a, b) => a + b, 0) / allTractorCycles.length).toFixed(1)) : null,
          median_cycle_min: calcPercentile(allTractorCycles, 0.5),
          p90_cycle_min: calcPercentile(allTractorCycles, 0.9),
          top_slow_trucks: byTruck.slice(0, 15)
        }
      }
    };
  }


  /**
   * Tính bộ phân tích chi tiết Cẩu bờ (QC/TK) & 100% Xe đầu kéo nội bộ (KHÔNG gồm thiết bị bãi / xe cổng)
   * Khớp 100% công thức với EquipTruckAnalyticsEngine trong dailyoperationsreport (index.html v2.50).
   */

  function _normVnPlanGw(v) {
    return String(v || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[đĐ]/g, 'd').toLowerCase().replace(/\s+/g, ' ').trim();
  }
  function _isValidTruckGw(v) {
    const s = String(v || '').trim().toUpperCase();
    return Boolean(s && s !== '-' && s !== '—' && s !== 'N/A' && s !== 'NONE' && s !== 'NULL' && s !== '0');
  }
  function _isInternalTvYardGw(v) {
    const s = String(v || '').trim().toUpperCase();
    if (!s || s === 'TV' || s === 'TAN VU' || s === 'TÂN VŨ' || s === 'VNTVP' || s === '---' || s === 'N/A') return true;
    return /^(?:[ABCD][0A-Z]|AHI|E0|EK|DV|CL|DR|DR1|DR2|DQ|KH|KH[1-4]|KHM|SOI)$/.test(s);
  }
  function _isExportShipsideGw(r, hasAnyTruckOnVessel) {
    if (!r) return false;
    const ioRaw = String(r.io || '').toUpperCase();
    const isExp = ioRaw === 'EXPORT' || ioRaw === 'EXP' || /xu[aấ]t/i.test(ioRaw) || /x[eế]p\s*t[aà]u/i.test(String(r.job_type || ''));
    if (!isExp) return false;
    const op = _normVnPlanGw(r.out_plan || r['Phương án ra'] || '');
    if (op.includes('xuat giao thang') || op.includes('giao thang') || op.includes('shipside') || op.includes('ship-side') || op === 'xgt') return true;
    const stVal = String(r.status || (r.done_at ? 'C' : '')).trim().toUpperCase();
    if (stVal === 'C' && hasAnyTruckOnVessel && !_isValidTruckGw(r.truck)) return true;
    return false;
  }
  function _isImportDirectGw(r) {
    if (!r) return false;
    const ioRaw = String(r.io || '').toUpperCase();
    const isImp = ioRaw === 'IMPORT' || ioRaw === 'IMP' || /nh[aậ]p/i.test(ioRaw) || /d[oỡ]\s*t[aà]u/i.test(String(r.job_type || ''));
    if (!isImp) return false;
    const op = _normVnPlanGw(r.out_plan || r['Phương án ra'] || '');
    const ip = _normVnPlanGw(r.in_plan || r['Phương án vào'] || '');
    return op.includes('giao thang') || ip.includes('giao thang') || op.includes('shipside') || ip.includes('shipside');
  }
  function _buildListYardMapGw(tentDoc, finalDoc) {
    const map = new Map();
    const absorb = (doc, srcLabel) => {
      const arr = Array.isArray(doc?.rows) ? doc.rows : (Array.isArray(doc) ? doc : []);
      for (let i = 0; i < arr.length; i++) {
        const it = arr[i];
        if (!it || !it.cntr) continue;
        const key = String(it.cntr).trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
        if (!key) continue;
        const tp = String(it.transfer_port || it.transferPort || '').trim().toUpperCase();
        const yp = String(it.yard_pos || it.yardPos || '').trim().toUpperCase();
        const blk = String(it.block || it.yardBlock || (yp && yp !== '---' ? yp.split('-')[0] : '') || '').trim().toUpperCase();
        let yard = '';
        if (tp && !_isInternalTvYardGw(tp)) yard = tp;
        else if (blk && !_isInternalTvYardGw(blk)) yard = blk;
        else if (yp && yp !== '---' && !_isInternalTvYardGw(yp)) yard = yp;
        else if (tp || blk) yard = tp || blk;
        const prev = map.get(key);
        if (!prev || (!prev.yard && yard) || (prev.isInternal && yard && !_isInternalTvYardGw(yard))) {
          map.set(key, {
            yard: yard || (prev ? prev.yard : ''),
            yardPos: (yp && yp !== '---') ? yp : (prev ? prev.yardPos : ''),
            listSource: srcLabel,
            isInternal: yard ? _isInternalTvYardGw(yard) : true
          });
        }
      }
    };
    absorb(tentDoc, 'Tentative');
    absorb(finalDoc, 'Final');
    return map;
  }
  function _summarizeShipsideGw(items, totalCraneWaitMin) {
    const byYardMap = new Map();
    const list = Array.isArray(items) ? items : [];
    const totCnt = list.length;
    let totSsWait = 0;
    list.forEach(it => {
      const yName = String(it.yardSource || 'Chưa khớp List').trim();
      let g = byYardMap.get(yName);
      if (!g) {
        g = { yard: yName, cnt: 0, waitEvents: 0, waitMin: 0, pctOfSs: 0, pctOfSsWait: 0, avgWaitPerCont: 0 };
        byYardMap.set(yName, g);
      }
      g.cnt++;
      const w = Number(it.waitMin || 0) || 0;
      if (w > 0) { g.waitEvents++; g.waitMin += w; totSsWait += w; }
    });
    const byYard = Array.from(byYardMap.values()).map(g => ({
      ...g,
      waitMin: roundNum(g.waitMin, 1),
      pctOfSs: totCnt > 0 ? roundNum((g.cnt / totCnt) * 100, 1) : 0,
      pctOfSsWait: totSsWait > 0 ? roundNum((g.waitMin / totSsWait) * 100, 1) : 0,
      avgWaitPerCont: g.cnt > 0 ? roundNum(g.waitMin / g.cnt, 2) : 0
    })).sort((a, b) => b.cnt - a.cnt || b.waitMin - a.waitMin);
    return {
      byYard,
      totalWaitMin: roundNum(totSsWait, 1),
      waitShareOfAllPct: totalCraneWaitMin > 0 ? roundNum((totSsWait / totalCraneWaitMin) * 100, 1) : 0,
      topTxt: byYard.slice(0, 3).map(x => `${x.yard}: ${x.cnt}c`).join(' · ')
    };
  }

  function computeDetailedAnalyticsFromJobs(jobRows, meta) {
    const m = meta || {};
    const nowMs = Date.now();
    const rows = Array.isArray(jobRows) ? jobRows : [];
    const deckTierMin = Number(m.deckTierMin) || 80;
    const berthingSide = String(m.berthingSide || 'PORT').toUpperCase();
    const hardCtx = OPS_BENCHMARKS.buildHardContextFromJobs(rows, deckTierMin, berthingSide);
    const craneEventsMap = new Map();
    const truckEventsMap = new Map();
    const completedJobs = [];
    const hardPositions = [];

    let firstVesselMs = 0, lastVesselMs = 0, totalCompleted = 0;

    const hasAnyTruckGw = rows.some(x => x && String(x.status || '').toUpperCase() === 'C' && _isValidTruckGw(x.truck));
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i];
      if (!r || String(r.status || '').toUpperCase() !== 'C') continue;
      totalCompleted++;
      const ts = parseDoneAtMs(r.done_at);
      const craneId = OPS_BENCHMARKS.normalizeCraneId(r.crane || '') || String(r.crane || '').trim().toUpperCase();
      const truckId = String(r.truck || '').trim().toUpperCase();
      const isExp = (r.io === 'Export' || /xếp\s*tàu/i.test(r.job_type || ''));
      const ioTag = isExp ? 'EXP' : 'IMP';
      const cntr = String(r.cntr || '').trim().toUpperCase();
      const pos = String(r.pos || '').trim();
      const size = String(r.size || r.iso || '').trim();
      const jobType = String(r.job_type || (isExp ? 'Xếp tàu' : 'Dỡ tàu')).trim();
      const hardInfo = OPS_BENCHMARKS.classifyHardPosition(pos, craneId, ioTag, hardCtx);

      const isExpShipside = _isExportShipsideGw(r, hasAnyTruckGw);
      const isImpDirect = _isImportDirectGw(r);
      const outPlanStr = String(r.out_plan || r['Phương án ra'] || '').trim();
      const jobRec = {
        cntr, ioTag, jobType, outPlan: outPlanStr, isExportShipside: isExpShipside, isImportDirect: isImpDirect, craneId: craneId || '—', truckId: truckId || '—',
        pos: pos || '—', size: size || '—', ts, doneAt: String(r.done_at || '').trim(),
        prevCraneGapMin: null, prevTruckDiffMin: null,
        isHardPos: hardInfo.isHard, hardKind: hardInfo.hardKind, hardLabel: hardInfo.hardLabel,
        hardAllowMin: hardInfo.allowMin, rowFromQuay: hardInfo.rowFromQuay, deckLevel: hardInfo.deckLevel
      };
      completedJobs.push(jobRec);

      if (hardInfo.isHard) {
        hardPositions.push({
          cntr, size: size || '—', ioTag, craneId: craneId || '—',
          craneGroupLabel: OPS_BENCHMARKS.getCraneGroupInfo(craneId).label,
          truckId: truckId || '—', pos: pos || '—', bay: hardInfo.bay, row: hardInfo.row, tier: hardInfo.tier,
          rowFromQuay: hardInfo.rowFromQuay, deckLevel: hardInfo.deckLevel,
          hardKind: hardInfo.hardKind, hardLabel: hardInfo.hardLabel,
          isHardRow: hardInfo.isHardRow, isHardDeck: hardInfo.isHardDeck,
          isSharedSweepBay: hardInfo.isSharedSweepBay, allowMin: hardInfo.allowMin,
          actualGapMin: null, deltaMin: null, ts, doneAt: String(r.done_at || '').trim(),
          reasonText: hardInfo.reasonText, _jobRef: jobRec
        });
      }

      if (ts > 0) {
        if (!firstVesselMs || ts < firstVesselMs) firstVesselMs = ts;
        if (ts > lastVesselMs) lastVesselMs = ts;
      }

      if (craneId) {
        if (!craneEventsMap.has(craneId)) {
          craneEventsMap.set(craneId, {
            id: craneId, moves: 0, imp: 0, exp: 0,
            hardMoves: 0, hardImpMoves: 0, hardExpMoves: 0, hardRowMoves: 0, hardDeckMoves: 0,
            trucks: new Set(), events: []
          });
        }
        const ce = craneEventsMap.get(craneId);
        ce.moves++;
        if (isExp) ce.exp++; else ce.imp++;
        if (hardInfo.isHard) {
          ce.hardMoves++;
          if (isExp) ce.hardExpMoves++; else ce.hardImpMoves++;
          if (hardInfo.isHardRow) ce.hardRowMoves++;
          if (hardInfo.isHardDeck) ce.hardDeckMoves++;
        }
        if (truckId) ce.trucks.add(truckId);
        if (isExpShipside) ce.expShipside = (ce.expShipside || 0) + 1;
        if (isImpDirect) ce.impDirect = (ce.impDirect || 0) + 1;
        if (ts > 0) ce.events.push({ ts, cntr, ioTag, truckId, pos, size, jobType, hardInfo, isShipside: isExpShipside, isImpDirect, ref: jobRec });
      }

      if (truckId) {
        if (!truckEventsMap.has(truckId)) truckEventsMap.set(truckId, { id: truckId, trips: 0, imp: 0, exp: 0, craneCounts: {}, events: [] });
        const te = truckEventsMap.get(truckId);
        te.trips++;
        if (isExp) te.exp++; else te.imp++;
        if (craneId) te.craneCounts[craneId] = (te.craneCounts[craneId] || 0) + 1;
        if (ts > 0) te.events.push({ ts, cntr, ioTag, craneId, pos, size, jobType, ref: jobRec });
      }
    }

    const hardPosByJobRef = new Map();
    hardPositions.forEach(hp => { if (hp._jobRef) hardPosByJobRef.set(hp._jobRef, hp); });
    const refNowMs = (lastVesselMs > 0 && (nowMs - lastVesselMs) <= 15 * 60000) ? nowMs : (lastVesselMs || nowMs);

    // Trục thời gian QC (phát hiện NHƯỜNG_QC_RÀ & NHƯỜNG_CHÂN_25M khi |ΔBay| < 8 tương đương < 25m / < 1 bay 40' trống)
    const qcTimeline = [];
    for (const [cidTmp, ceTmp] of craneEventsMap.entries()) {
      const isTkTmp = OPS_BENCHMARKS.isTkCraneId(cidTmp);
      const isHighTmp = !isTkTmp && OPS_BENCHMARKS.isHighQcCraneId(cidTmp);
      for (let i = 0; i < ceTmp.events.length; i++) {
        const ev = ceTmp.events[i];
        const p6 = OPS_BENCHMARKS.parseBayDeck(ev.pos, deckTierMin);
        if (ev.ts > 0 && p6 && p6.bayNum) {
          qcTimeline.push({ ts: ev.ts, craneId: cidTmp, isTk: isTkTmp, isHighQc: isHighTmp, bayNum: p6.bayNum, bay: p6.bay, rowFromQuay: Number(ev.hardInfo?.rowFromQuay || 0), deckLevel: Number(ev.hardInfo?.deckLevel || 0), isHard: Boolean(ev.hardInfo?.isHard) });
        }
      }
    }
    qcTimeline.sort((a, b) => a.ts - b.ts);
    const findInterferingQc = (selfCid, startTs, endTs, selfBayA, selfBayB, gapCtx = null) => {
      if (!qcTimeline.length) return null;
      const gapMin = (endTs - startTs) / 60000;
      const selfIsTk = OPS_BENCHMARKS.isTkCraneId(selfCid);
      const selfIsLow = !selfIsTk && OPS_BENCHMARKS.isLowQcCraneId(selfCid);
      const refBay = selfBayB || selfBayA || 0;
      const loT = startTs - 120000, hiT = endTs + 120000;
      let l = 0, rIdx = qcTimeline.length - 1, firstIdx = qcTimeline.length;
      while (l <= rIdx) {
        const mid = (l + rIdx) >> 1;
        if (qcTimeline[mid].ts >= loT) { firstIdx = mid; rIdx = mid - 1; } else { l = mid + 1; }
      }
      const hits = new Map();
      const sameHoldFinishers = new Map();
      let otherActiveCount = 0, leftN = null, rightN = null;
      for (let i = firstIdx; i < qcTimeline.length; i++) {
        const q = qcTimeline[i];
        if (q.ts > hiT) break;
        if (q.craneId === selfCid) continue;
        if (q.ts >= startTs && q.ts <= endTs) otherActiveCount++;
        if (selfIsTk && refBay > 0 && q.ts >= startTs - 60000 && q.ts <= endTs + 60000) {
          if (q.bayNum < refBay - 2 && (!leftN || q.bayNum > leftN.bayNum)) leftN = q;
          else if (q.bayNum > refBay + 2 && (!rightN || q.bayNum < rightN.bayNum)) rightN = q;
        }
        const shA = selfBayA > 0 && Math.abs(q.bayNum - selfBayA) <= 2;
        const shB = selfBayB > 0 && Math.abs(q.bayNum - selfBayB) <= 2;
        if ((shA || shB) && q.ts >= startTs - 90000 && q.ts <= endTs + 90000) {
          const sf = sameHoldFinishers.get(q.craneId) || { craneId: q.craneId, isTk: q.isTk, count: 0, minTs: q.ts, maxTs: q.ts, bays: new Set() };
          sf.count++; if (q.ts < sf.minTs) sf.minTs = q.ts; if (q.ts > sf.maxTs) sf.maxTs = q.ts; sf.bays.add(q.bay);
          sameHoldFinishers.set(q.craneId, sf);
        }
        const evA = selfBayA ? OPS_BENCHMARKS.evaluateBayClearance(selfBayA, q.bayNum, selfCid, q.craneId) : null;
        const evB = selfBayB ? OPS_BENCHMARKS.evaluateBayClearance(selfBayB, q.bayNum, selfCid, q.craneId) : null;
        const clashA = evA && evA.valid && !evA.canWorkSimultaneously;
        const clashB = evB && evB.valid && !evB.canWorkSimultaneously;
        const adjOffA = selfIsTk && !q.isTk && evA && evA.valid && evA.tkReachMode === 'ADJACENT_OFFSET' && (evA.qcProtrudingOdd || evA.tkCenterOffsetM >= 7.0);
        const adjOffB = selfIsTk && !q.isTk && evB && evB.valid && evB.tkReachMode === 'ADJACENT_OFFSET' && (evB.qcProtrudingOdd || evB.tkCenterOffsetM >= 7.0);
        if (clashA || clashB || adjOffA || adjOffB) {
          const minDist = Math.min((clashA || adjOffA) ? evA.distM : 999, (clashB || adjOffB) ? evB.distM : 999);
          const sameHold = Boolean((clashA && evA.sameHold) || (clashB && evB.sameHold));
          const actEv = (clashA || adjOffA) ? evA : evB;
          const tkMaxR = Math.min((clashA || adjOffA) ? (evA.tkMaxReachRow || 9) : 99, (clashB || adjOffB) ? (evB.tkMaxReachRow || 9) : 99);
          const isQcOnlySwp = Boolean(selfIsTk && !q.isTk && ((q.rowFromQuay > 0 && q.rowFromQuay > tkMaxR) || (q.deckLevel >= 4)));
          const rec = hits.get(q.craneId) || { craneId: q.craneId, isTk: q.isTk, isHighQc: q.isHighQc, count: 0, hardCount: 0, qcOnlySweepCount: 0, sameHold: false, directClash: false, adjOffset: false, qcProtrudingOdd: false, tkMaxReachRow: 9, minDist: 999, bays: new Set() };
          rec.count++; if (q.isHard) rec.hardCount++; if (isQcOnlySwp) rec.qcOnlySweepCount++; if (sameHold) rec.sameHold = true; if (clashA || clashB) rec.directClash = true; if (adjOffA || adjOffB) rec.adjOffset = true; if (actEv?.qcProtrudingOdd) rec.qcProtrudingOdd = true; if (tkMaxR < rec.tkMaxReachRow) rec.tkMaxReachRow = tkMaxR; if (minDist < rec.minDist) rec.minDist = minDist; rec.bays.add(q.bay);
          hits.set(q.craneId, rec);
        }
      }
      if (sameHoldFinishers.size > 0 && gapMin >= OPS_BENCHMARKS.HATCH_COVER_GAP_MIN && gapMin <= 45 && (gapCtx?.swappedHatch || gapCtx?.movedHold || (gapCtx?.prevIo && gapCtx?.curIo && gapCtx.prevIo !== gapCtx.curIo))) {
        const tf = Array.from(sameHoldFinishers.values()).sort((a, b) => b.count - a.count)[0];
        if (tf && tf.count >= 1 && tf.count <= 12) {
          const bayStr = Array.from(tf.bays).sort().slice(0, 3).join(',');
          return { kind: 'CHỜ_RÀ_VÀ_NẮP_HẦM', otherActiveCount, note: `chờ ${tf.isTk ? 'TK' : 'QC'} ${tf.craneId} làm nốt ${tf.count} cont Bay ${bayStr} + đóng/mở nắp hầm` };
        }
      }
      if (selfIsTk && leftN && rightN && gapMin >= OPS_BENCHMARKS.STALL_GAP_MIN) {
        const spanM = Number((((rightN.bayNum - leftN.bayNum) / 4) * 13.7).toFixed(1));
        const needM = (OPS_BENCHMARKS.getCraneLegWidthM(leftN.craneId) / 2) + (OPS_BENCHMARKS.getCraneLegWidthM(rightN.craneId) / 2) + OPS_BENCHMARKS.getCraneLegWidthM(selfCid) - 4;
        if (spanM > 0 && spanM < needM) {
          return { kind: 'NHƯỜNG_KẸP_2_ĐẦU', otherActiveCount, note: `TK bị kẹp giữa ${leftN.craneId} (Bay ${leftN.bay}) & ${rightN.craneId} (Bay ${rightN.bay})` };
        }
      }
      const validHits = Array.from(hits.values()).filter(rec => selfIsTk ? (rec.sameHold ? (rec.hardCount >= 1 || rec.qcOnlySweepCount >= 1 || rec.count >= 2) : (rec.directClash ? ((rec.qcProtrudingOdd && rec.count >= 1) || rec.count >= 2) : (rec.adjOffset && rec.qcProtrudingOdd && (rec.qcOnlySweepCount >= 1 || rec.hardCount >= 1 || rec.count >= 3)))) : (rec.count >= 2 || (rec.sameHold && rec.count >= 1)));
      if (!validHits.length) return otherActiveCount > 0 ? { noYield: true, otherActiveCount } : null;
      const top = validHits.sort((a, b) => (b.hardCount - a.hardCount) || (b.sameHold - a.sameHold) || (b.count - a.count))[0];
      const bayList = Array.from(top.bays).sort().slice(0, 3).join(',');
      const kind = top.isTk ? 'NHƯỜNG_CHÂN_TK' : ((selfIsTk || selfIsLow) ? 'NHƯỜNG_QC_RÀ' : 'NHƯỜNG_CHÂN_CẨU');
      const noteTxt = (selfIsTk && !top.isTk)
        ? (top.sameHold
            ? `${top.craneId} làm chung hầm Bay ${bayList} (${top.count} cont — TK chỉ với Row ≤${top.tkMaxReachRow} phía bờ, nhường QC rà Row ${top.tkMaxReachRow + 1}+)`
            : `${top.craneId} làm ${top.qcProtrudingOdd ? 'bay lẻ sát vách ' : ''}Bay ${bayList} nhô chân sang hầm bên (${top.count} cont, cách ${top.minDist}m — TK lệch tâm chỉ với Row ≤${top.tkMaxReachRow})`)
        : `${top.craneId} làm Bay ${bayList} (${top.count} cont${top.sameHold ? ', cùng hầm' : `, cách ${top.minDist}m`})`;
      return { kind, otherActiveCount, note: noteTxt };
    };

    // 1. Cẩu bờ (QC/TK) + Vị trí khó + Nhịp dừng giải trình (Nhường chân cẩu)
    const cranes = [];
    const craneIntervals = [];
    const stopEvents = [];
    const allCraneGaps = [];
    const allCraneWaits = [];
    let fleetCraneWorkMin = 0, fleetCraneWaitMin = 0, fleetCraneWaitEvents = 0, fleetCraneDowntimeMin = 0, fleetCraneLongStops = 0;
    let fleetEquivMoves = 0, fleetActiveHrSum = 0, fleetExpectedBenchMin = 0;

    for (const cid of Array.from(craneEventsMap.keys()).sort()) {
      const c = craneEventsMap.get(cid);
      c.events.sort((a, b) => a.ts - b.ts);
      const firstMs = c.events[0]?.ts || 0;
      const lastMs = c.events[c.events.length - 1]?.ts || 0;

      const cGroup = OPS_BENCHMARKS.getCraneGroupInfo(cid);
      const cRule = OPS_BENCHMARKS.getCraneRule(cid);
      const cRuleImp = OPS_BENCHMARKS.getCraneRule(cid, 'IMP');
      const cRuleExp = OPS_BENCHMARKS.getCraneRule(cid, 'EXP');
      const gaps = []; const impGaps = [], expGaps = [];
      const waits = [];
      let hardActualMin = 0;

      const firstEv = c.events[0];
      let firstMoveMin = cRule.stdCycle;
      if (firstEv) {
        const fh = firstEv.hardInfo;
        if (fh && fh.isHard) {
          firstMoveMin = fh.allowMin;
          hardActualMin += fh.allowMin;
          const hp = hardPosByJobRef.get(firstEv.ref);
          if (hp) { hp.actualGapMin = roundNum(fh.allowMin, 2); hp.deltaMin = 0; }
        } else {
          firstMoveMin = firstEv.ioTag === 'EXP' ? cRuleExp.stdCycle : cRuleImp.stdCycle;
        }
      }

      let impActiveMin = (c.events.length > 0 && c.events[0].ioTag !== 'EXP') ? firstMoveMin : 0, expActiveMin = (c.events.length > 0 && c.events[0].ioTag === 'EXP') ? firstMoveMin : 0;
      let waitImpMin = 0, waitImpEvents = 0, waitExpMin = 0, waitExpEvents = 0;
      let waitMin = 0, waitEvents = 0, waitCyMin = 0, waitCyEvents = 0, waitShipsideMin = 0, waitShipsideEvents = 0, waitCyOnlyMin = 0, waitShipsideOnlyMin = 0, waitIoSwitchMin = 0, waitMixedMin = 0, stalls5to30 = 0, stallMin = 0, downtimeMin = 0, longStops = 0;
      let nhuongQcStops = 0, stopDungMang = 0, stopChuyenHam = 0, stopNapHam = 0;

      for (let k = 1; k < c.events.length; k++) {
        const prev = c.events[k - 1];
        const cur = c.events[k];
        const gapMin = (cur.ts - prev.ts) / 60000;
        const hInfo = cur.hardInfo;
        const isHard = Boolean(hInfo && hInfo.isHard);
        if (gapMin <= 0) {
          if (isHard) {
            const hp = hardPosByJobRef.get(cur.ref);
            if (hp) { hp.actualGapMin = 0; hp.deltaMin = roundNum(-hInfo.allowMin, 2); }
          }
          continue;
        }
        cur.ref.prevCraneGapMin = roundNum(gapMin, 2);

        const prevExt = Boolean(prev.isShipside || prev.isImpDirect);
        const curExt  = Boolean(cur.isShipside || cur.isImpDirect);
        let gCls = OPS_BENCHMARKS.classifyCraneGap(cid, gapMin, prev.pos, cur.pos, deckTierMin, cur.ioTag, hInfo, {
          prevIo: prev.ioTag, curIo: cur.ioTag, prevExternal: prevExt, curExternal: curExt
        });
        let stopExtraNote = '';
        if (gapMin >= Math.min(OPS_BENCHMARKS.STALL_GAP_MIN, OPS_BENCHMARKS.HATCH_COVER_GAP_MIN)) {
          const pPrevB = OPS_BENCHMARKS.parseBayDeck(prev.pos, deckTierMin);
          const pCurB = OPS_BENCHMARKS.parseBayDeck(cur.pos, deckTierMin);
          const inter = findInterferingQc(cid, prev.ts, cur.ts, pPrevB?.bayNum || 0, pCurB?.bayNum || 0, {
            swappedHatch: gCls.swappedHatch, movedHold: gCls.movedHold, prevIo: prev.ioTag, curIo: cur.ioTag
          });
          if (inter && !inter.noYield) {
            if (inter.kind === 'CHỜ_RÀ_VÀ_NẮP_HẦM' || (gCls.kind !== 'CHUYỂN_HẦM' && gCls.kind !== 'ĐÓNG_MỞ_NẮP_HẦM')) {
              gCls = { ...gCls, kind: inter.kind, isDowntime: true, isWait: false, isStall: false, waitExcess: 0, waitCategory: '' };
              stopExtraNote = inter.note;
            }
          } else if (gCls.kind === 'DỪNG_MÁNG_NGHỈ' && gCls.sameHold && !gCls.swappedHatch && prev.ioTag === cur.ioTag && inter && inter.otherActiveCount >= 2) {
            gCls = { ...gCls, kind: 'NGHI_HƯ_HỎNG' };
            stopExtraNote = `nghi hư hỏng tại chỗ (cẩu khác vẫn làm ${inter.otherActiveCount} cont)`;
          }
        }
        const kind = gCls.kind;
        const waitExcess = gCls.waitExcess;

        if (!gCls.isDowntime) {
          gaps.push(gapMin);
          allCraneGaps.push(gapMin);
            if (cur.ioTag === 'EXP') { expActiveMin += gapMin; expGaps.push(gapMin); } else { impActiveMin += gapMin; impGaps.push(gapMin); }
          if (isHard) {
            hardActualMin += gapMin;
            const hp = hardPosByJobRef.get(cur.ref);
            if (hp) { hp.actualGapMin = roundNum(gapMin, 2); hp.deltaMin = roundNum(gapMin - hInfo.allowMin, 2); }
          }
          if (gCls.isWait) {
            waitMin += waitExcess;
            if (cur.ioTag === 'EXP') { waitExpMin += waitExcess; waitExpEvents++; } else { waitImpMin += waitExcess; waitImpEvents++; }
            waitEvents++;
            if (curExt) { waitShipsideMin += waitExcess; waitShipsideEvents++; }
            else { waitCyMin += waitExcess; waitCyEvents++; }
            if (gCls.waitCategory === 'WAIT_IO_SWITCH') waitIoSwitchMin += waitExcess;
            else if (gCls.waitCategory === 'WAIT_MIXED') waitMixedMin += waitExcess;
            else if (gCls.waitCategory === 'WAIT_SHIPSIDE') waitShipsideOnlyMin += waitExcess;
            else waitCyOnlyMin += waitExcess;
            waits.push(waitExcess);
            allCraneWaits.push(waitExcess);
          }
          if (gCls.isStall) {
            stalls5to30++;
            stallMin += waitExcess;
          }
        } else {
          longStops++;
          downtimeMin += gapMin;
          if (['NHƯỜNG_QC_RÀ','NHƯỜNG_CHÂN_CẨU','NHƯỜNG_CHÂN_25M','NHƯỜNG_CHÂN_TK','NHƯỜNG_KẸP_2_ĐẦU'].includes(kind)) nhuongQcStops++;
          else if (kind === 'CHUYỂN_HẦM') stopChuyenHam++;
          else if (kind === 'ĐÓNG_MỞ_NẮP_HẦM') stopNapHam++;
          else stopDungMang++;
          if (isHard) {
            hardActualMin += hInfo.allowMin;
            const hp = hardPosByJobRef.get(cur.ref);
            if (hp) { hp.actualGapMin = roundNum(hInfo.allowMin, 2); hp.deltaMin = 0; }
          }
          stopEvents.push({
            scope: 'CRANE', craneId: cid, craneGroupLabel: cGroup.label, kind,
            startTs: prev.ts, endTs: cur.ts, durationMin: roundNum(gapMin, 1),
            prevCntr: prev.cntr, prevPos: prev.pos || '—', curCntr: cur.cntr, curPos: cur.pos || '—',
            ioTag: `${prev.ioTag}→${cur.ioTag}`, truckId: cur.truckId || '—',
            reason: stopExtraNote
              ? `${cid} nghỉ ${roundNum(gapMin, 1)}p — ${stopExtraNote} (tách trọn khỏi chờ xe)`
              : `${cid} ${kind.replace(/_/g, ' ').toLowerCase()} ${roundNum(gapMin, 1)}p (${prev.pos || '—'} → ${cur.pos || '—'})`
          });
        }

        if (cur.ref) {
          cur.ref._waitExcessMin = gCls.isWait ? roundNum(waitExcess, 2) : 0;
          cur.ref._gapMin = roundNum(gapMin, 2);
          cur.ref._isWait = Boolean(gCls.isWait);
        }
        craneIntervals.push({
          craneId: cid, prevTs: prev.ts, curTs: cur.ts, isShipside: curExt, waitCategory: gCls.waitCategory || '', 
          gapMin: roundNum(gapMin, 2), waitExcessMin: roundNum(waitExcess, 2),
          stdCycleMin: gCls.rule.stdCycle, waitTriggerMin: gCls.rule.waitTrigger,
          prevCntr: prev.cntr, cntr: cur.cntr, pos: cur.pos || '—', ioTag: cur.ioTag,
          truckId: cur.truckId || '—', prevTruckId: prev.truckId || '—',
          kind, isHardPos: isHard, hardLabel: isHard ? hInfo.hardLabel : '',
          isActiveGap: !gCls.isDowntime, isSlow: gCls.isWait, isLongStop: gCls.isDowntime
        });
      }

      const cycleStats = calcDistributionStats(gaps, 2);
      const waitStats = calcDistributionStats(waits, 2);
      // Bảo toàn thời gian tuyệt đối: T_gross = (last - first)/60000 + c0; T_active = max(c0, T_gross - T_downtime) => Net >= Gross
      const grossMin = (firstMs && lastMs > firstMs) ? ((lastMs - firstMs) / 60000 + firstMoveMin) : (c.moves > 0 ? firstMoveMin : 0);
      const exactActiveMin = Math.max(firstMoveMin, grossMin - downtimeMin);
      const grossHr = grossMin > 0 ? Math.max(0.15, grossMin / 60) : 0;
      const activeHr = exactActiveMin > 0 ? Math.max(0.15, exactActiveMin / 60) : grossHr;
      const workingMin = exactActiveMin > 0 ? exactActiveMin : (grossHr * 60);
      const waitPct = workingMin > 0 ? roundNum(Math.min(100, (waitMin / workingMin) * 100), 1) : 0;
      const last60mMoves = c.events.filter(e => e.ts >= (refNowMs - 3600000) && e.ts <= refNowMs).length;
      const idleMin = lastMs > 0 ? roundNum(Math.max(0, (nowMs - lastMs) / 60000), 1) : null;

      const stdMoves = Math.max(0, c.moves - c.hardMoves);
      const stdImpMoves = Math.max(0, c.imp - c.hardImpMoves);
      const stdExpMoves = Math.max(0, c.exp - c.hardExpMoves);
      const stdActiveMin = Math.max(0, exactActiveMin - Math.min(exactActiveMin, hardActualMin));
      const stdNetMph = (stdMoves > 0 && stdActiveMin >= 3) ? roundNum(stdMoves / (stdActiveMin / 60), 1) : (c.hardMoves === 0 && activeHr > 0 ? roundNum(c.moves / activeHr, 1) : null);
      const impFactor = OPS_BENCHMARKS.HARD_IMP_MIN / Math.max(0.5, cRuleImp.stdCycle);
      const expFactor = OPS_BENCHMARKS.HARD_EXP_MIN / Math.max(0.5, cRuleExp.stdCycle);
      const equivMoves = roundNum(stdMoves + c.hardImpMoves * impFactor + c.hardExpMoves * expFactor, 1);
      const fairAdjMph = activeHr > 0 ? roundNum(equivMoves / activeHr, 1) : 0;
      const expectedBenchMin = (stdImpMoves * cRuleImp.stdCycle) + (stdExpMoves * cRuleExp.stdCycle) + (c.hardImpMoves * OPS_BENCHMARKS.HARD_IMP_MIN) + (c.hardExpMoves * OPS_BENCHMARKS.HARD_EXP_MIN);
      const benchPct = workingMin > 0 ? roundNum(Math.min(200, (expectedBenchMin / workingMin) * 100), 1) : null;

      let status = 'ACTIVE';
      if (m.isFinalized) status = 'DONE';
      else if (idleMin !== null && idleMin > OPS_BENCHMARKS.MAX_TRUCK_WAIT_GAP_MIN) status = 'PAUSED';
      else if (idleMin !== null && idleMin > 10) status = 'WAITING_TRUCK';

      let rating = 'Tốt';
      let ratingKey = 'fast';
      if (c.moves < 5) { rating = 'Ít mẫu'; ratingKey = 'ok'; }
      else if (waitPct >= 28 || (cycleStats.p90 && cycleStats.p90 >= 6.5 && c.hardMoves === 0)) { rating = 'Chậm/Chờ xe'; ratingKey = 'slow'; }
      else if (waitPct >= 15 || (cycleStats.p90 && cycleStats.p90 >= 4.5 && c.hardMoves === 0)) { rating = 'Theo dõi'; ratingKey = 'warn'; }
      else if (c.hardMoves > 0 && fairAdjMph >= cRule.targetMph * 0.9) { rating = 'Tốt (Rà khó)'; ratingKey = 'fast'; }

      fleetCraneWorkMin += workingMin;
      fleetCraneWaitMin += waitMin;
      fleetCraneWaitEvents += waitEvents;
      fleetCraneDowntimeMin += downtimeMin;
      fleetCraneLongStops += longStops;
      fleetEquivMoves += equivMoves;
      fleetActiveHrSum += activeHr;
      fleetExpectedBenchMin += expectedBenchMin;

      cranes.push({
        craneId: cid, craneGroup: cGroup.key, craneGroupLabel: cGroup.label,
        moves: c.moves, impMoves: c.imp, expMoves: c.exp,
        stdMoves, hardMoves: c.hardMoves, hardRowMoves: c.hardRowMoves, hardDeckMoves: c.hardDeckMoves,
        stdNetMph, equivMoves, fairAdjMph, benchPct,
        trucksCount: c.trucks.size, trucksList: Array.from(c.trucks).sort(),
        movesPerTruck: c.trucks.size > 0 ? roundNum(c.moves / c.trucks.size, 1) : 0,
        grossHr: roundNum(grossHr, 2), activeHr: roundNum(activeHr, 2),
        grossMph: grossHr > 0 ? roundNum(c.moves / grossHr, 1) : 0,
        netMph: activeHr > 0 ? roundNum(c.moves / activeHr, 1) : 0,
        last60mMoves, idleMin, status, cycleStats,
        waitPct, waitMin: roundNum(waitMin, 1), waitEvents, waitCyMin: roundNum(waitCyMin, 1), waitCyPct: workingMin > 0 ? roundNum(Math.min(100, (waitCyMin / workingMin) * 100), 1) : 0, waitCyEvents, waitShipsideMin: roundNum(waitShipsideMin, 1), waitShipsidePct: workingMin > 0 ? roundNum(Math.min(100, (waitShipsideMin / workingMin) * 100), 1) : 0, waitShipsideEvents, waitCyOnlyMin: roundNum(waitCyOnlyMin, 1), waitShipsideOnlyMin: roundNum(waitShipsideOnlyMin, 1), waitIoSwitchMin: roundNum(waitIoSwitchMin, 1), waitMixedMin: roundNum(waitMixedMin, 1), impActiveMin: roundNum(impActiveMin, 1), expActiveMin: roundNum(expActiveMin, 1), impNetMph: (c.imp > 0 && impActiveMin > 0) ? roundNum(c.imp / (impActiveMin / 60), 1) : null, expNetMph: (c.exp > 0 && expActiveMin > 0) ? roundNum(c.exp / (expActiveMin / 60), 1) : null, impCycleStats: calcDistributionStats(impGaps, 2), expCycleStats: calcDistributionStats(expGaps, 2), waitImpMin: roundNum(waitImpMin, 1), waitImpPct: impActiveMin > 0 ? roundNum(Math.min(100, (waitImpMin / impActiveMin) * 100), 1) : (c.imp > 0 ? 0 : null), waitImpEvents, waitExpMin: roundNum(waitExpMin, 1), waitExpPct: expActiveMin > 0 ? roundNum(Math.min(100, (waitExpMin / expActiveMin) * 100), 1) : (c.exp > 0 ? 0 : null), waitExpEvents, expShipsideMoves: c.expShipside || 0, impDirectMoves: c.impDirect || 0, waitMed: waitStats.med, waitP90: waitStats.p90,
        stalls5to30, stallMin: roundNum(stallMin, 1), downtimeMin: roundNum(downtimeMin, 1),
        longStops, nhuongQcStops, stopDungMang, stopChuyenHam, stopNapHam,
        firstMs, lastMs, rating, ratingKey
      });
    }

    // 1B. TÀU NGHỈ toàn tàu >= 30p
    const timedAll = completedJobs.filter(x => x.ts > 0).sort((a, b) => a.ts - b.ts);
    const restGapMs = OPS_BENCHMARKS.VESSEL_REST_GAP_MIN * 60000;
    for (let i = 1; i < timedAll.length; i++) {
      const gapMs = timedAll[i].ts - timedAll[i - 1].ts;
      if (gapMs >= restGapMs) {
        const durMin = roundNum(gapMs / 60000, 1);
        stopEvents.push({
          scope: 'VESSEL', craneId: 'TOÀN_TÀU', craneGroupLabel: 'Toàn tàu', kind: 'TÀU_NGHỈ',
          startTs: timedAll[i - 1].ts, endTs: timedAll[i].ts, durationMin: durMin,
          prevCntr: timedAll[i - 1].cntr, prevPos: `${timedAll[i - 1].craneId}·${timedAll[i - 1].pos}`,
          curCntr: timedAll[i].cntr, curPos: `${timedAll[i].craneId}·${timedAll[i].pos}`,
          ioTag: `${timedAll[i - 1].ioTag}→${timedAll[i].ioTag}`, truckId: '—',
          reason: `Toàn tàu nghỉ ${durMin}p (≥${OPS_BENCHMARKS.VESSEL_REST_GAP_MIN}p) — tách trọn khỏi NS thực làm (Net)`
        });
      }
    }

    // 2. 100% Xe đầu kéo nội bộ (truck)
    const trucks = [];
    const truckTrips = [];
    const allTruckCycles = [];
    let fleetTruckTrips = 0, fleetTruckSla15 = 0, fleetTruckSlow20 = 0, fleetDualCount = 0, fleetDualEligible = 0, fleetTwin20Pairs = 0;

    for (const tid of Array.from(truckEventsMap.keys()).sort()) {
      const t = truckEventsMap.get(tid);
      t.events.sort((a, b) => a.ts - b.ts);
      const firstMs = t.events[0]?.ts || 0;
      const lastMs = t.events[t.events.length - 1]?.ts || 0;

      const cycles = []; const impCycles = [], expCycles = []; let impSla15 = 0, expSla15 = 0, impSlow20 = 0, expSlow20 = 0;
      let sla15 = 0, slow20 = 0, longGaps = 0, shortNoise = 0, twin20Pairs = 0, dualCnt = 0, dualElig = 0;
      let prevWasTwin20Second = false;

      for (let k = 1; k < t.events.length; k++) {
        const prev = t.events[k - 1];
        const cur = t.events[k];
        const diffMin = (cur.ts - prev.ts) / 60000;
        if (diffMin < 0) continue;
        const isTwin20 = OPS_BENCHMARKS.isTwin20Pair(prev, cur, diffMin, prevWasTwin20Second);
        if (diffMin === 0 && !isTwin20) { prevWasTwin20Second = false; continue; }
        cur.ref.prevTruckDiffMin = roundNum(diffMin, 1);

        const tRule = OPS_BENCHMARKS.getTruckRule(cur.ioTag);
        const minC = OPS_BENCHMARKS.TRUCK_MIN_CYCLE_MIN;
        const maxC = OPS_BENCHMARKS.TRUCK_MAX_CYCLE_MIN;
        const slaLim = tRule.stdCycle;
        const slowLim = OPS_BENCHMARKS.TRUCK_SLOW_MIN;
        const dualLim = OPS_BENCHMARKS.TRUCK_DUAL_MAX_MIN;
        let kind = 'HỢP_LỆ';
        let isDual = false;
        let isValid = false;
        if (isTwin20) {
          prevWasTwin20Second = true;
          twin20Pairs++;
          kind = "KẸP_ĐÔI_2×20'";
        } else {
          prevWasTwin20Second = false;
          if (diffMin < minC) {
            shortNoise++;
            kind = `NHIỄU_<${minC}P`;
          } else if (diffMin <= maxC) {
            isValid = true;
            cycles.push(diffMin);
            allTruckCycles.push(diffMin);
            if (cur.ioTag === 'EXP') { expCycles.push(diffMin); if (diffMin <= slaLim) expSla15++; if (diffMin > slowLim) expSlow20++; } else { impCycles.push(diffMin); if (diffMin <= slaLim) impSla15++; if (diffMin > slowLim) impSlow20++; }
            if (diffMin <= slaLim) sla15++;
            if (diffMin > slowLim) { slow20++; kind = `CHẬM_>${slowLim}P`; }
            if (diffMin <= dualLim) {
              dualElig++;
              if (prev.ioTag !== cur.ioTag) {
                dualCnt++;
                isDual = true;
              }
            }
          } else {
            longGaps++;
            kind = `NGHỈ_CA_>${maxC}P`;
          }
        }

        truckTrips.push({
          truckId: tid,
          prevTs: prev.ts,
          curTs: cur.ts,
          diffMin: roundNum(diffMin, 1),
          slaLimitMin: slaLim,
          prevCrane: prev.craneId || '—',
          curCrane: cur.craneId || '—',
          prevCntr: prev.cntr,
          prevSize: prev.size || '',
          cntr: cur.cntr,
          size: cur.size || '',
          pos: cur.pos || '—',
          prevIo: prev.ioTag,
          curIo: cur.ioTag,
          isDual,
          isTwin20,
          kind,
          isSlow: isValid && diffMin > slowLim,
          isOver15: isValid && diffMin > slaLim,
          isSla15: isValid && diffMin <= slaLim,
          isValid
        });
      }

      const cycleStats = calcDistributionStats(cycles, 1);
      const activeHr = (firstMs && lastMs > firstMs) ? Math.max(0.25, (lastMs - firstMs) / 3600000) : (t.trips > 0 ? 0.5 : 0);
      const tripsPerHr = activeHr > 0 ? roundNum(t.trips / activeHr, 1) : 0;
      const sla15Pct = cycles.length ? roundNum((sla15 / cycles.length) * 100, 1) : null;
      const dualPct = dualElig ? roundNum((dualCnt / dualElig) * 100, 1) : 0;
      const p90ToMed = (cycleStats.p90 && cycleStats.med && cycleStats.med > 0) ? roundNum(cycleStats.p90 / cycleStats.med, 2) : null;

      const craneEntries = Object.entries(t.craneCounts).sort((a, b) => b[1] - a[1]);
      const primaryCrane = craneEntries[0]?.[0] || '—';
      const cranesServed = craneEntries.map(x => x[0]);
      const lastCrane = t.events[t.events.length - 1]?.craneId || primaryCrane;

      let rating = 'Ổn định';
      let ratingKey = 'ok';
      if (cycles.length < 2) { rating = 'Ít mẫu'; ratingKey = 'ok'; }
      else if (cycleStats.p90 > 22 || cycleStats.med > 16) { rating = 'Chậm/Nghẽn'; ratingKey = 'slow'; }
      else if (cycleStats.med <= 10 && cycleStats.p90 <= 16) { rating = 'Nhanh'; ratingKey = 'fast'; }
      else if (cycleStats.p90 > 18 || (sla15Pct !== null && sla15Pct < 60)) { rating = 'Cần theo dõi'; ratingKey = 'warn'; }

      fleetTruckTrips += t.trips;
      fleetTruckSla15 += sla15;
      fleetTruckSlow20 += slow20;
      fleetDualCount += dualCnt;
      fleetDualEligible += dualElig;
      fleetTwin20Pairs += twin20Pairs;

      trucks.push({
        truckId: tid,
        trips: t.trips,
        impTrips: t.imp,
        expTrips: t.exp,
        primaryCrane,
        lastCrane,
        cranesServed,
        craneCounts: t.craneCounts,
        activeHr: roundNum(activeHr, 2),
        tripsPerHr,
        cycleStats,
        impCycleStats: calcDistributionStats(impCycles, 1), expCycleStats: calcDistributionStats(expCycles, 1), impSlaPct: impCycles.length ? roundNum((impSla15 / impCycles.length) * 100, 1) : null, expSlaPct: expCycles.length ? roundNum((expSla15 / expCycles.length) * 100, 1) : null, impSlow20, expSlow20,
        p90ToMed,
        sla15Pct,
        slow20,
        shortNoise,
        twin20Pairs,
        physicalTrips: Math.max(0, t.trips - twin20Pairs),
        longGaps,
        dualCnt,
        dualPct,
        firstMs,
        lastMs,
        rating,
        ratingKey
      });
    }

    const fleetCraneCycle = calcDistributionStats(allCraneGaps, 2);
    const fleetCraneWaitStats = calcDistributionStats(allCraneWaits, 2);
    const fleetTruckCycle = calcDistributionStats(allTruckCycles, 1);

    const hardSummary = {
      total: hardPositions.length,
      rowOuter: hardPositions.filter(x => x.isHardRow).length,
      highDeck: hardPositions.filter(x => x.isHardDeck).length,
      sharedSweep: hardPositions.filter(x => x.isSharedSweepBay).length
    };
    const nhuongQcCnt = stopEvents.filter(x => ['NHƯỜNG_QC_RÀ','NHƯỜNG_CHÂN_CẨU','NHƯỜNG_CHÂN_25M','NHƯỜNG_CHÂN_TK','NHƯỜNG_KẸP_2_ĐẦU'].includes(x.kind)).length;
    const stopSummary = {
      total: stopEvents.length,
      nhuongQcCnt,
      choRaNapHamCnt: stopEvents.filter(x => x.kind === 'CHỜ_RÀ_VÀ_NẮP_HẦM').length,
      nghiHuHongCnt: stopEvents.filter(x => x.kind === 'NGHI_HƯ_HỎNG').length,
      vesselRestCnt: stopEvents.filter(x => x.kind === 'TÀU_NGHỈ').length,
      chuyenHamCnt: stopEvents.filter(x => x.kind === 'CHUYỂN_HẦM' || x.kind === 'ĐÓNG_MỞ_NẮP_HẦM').length,
      dungMangCnt: stopEvents.filter(x => x.kind === 'DỪNG_MÁNG_NGHỈ').length
    };
    const fleetFairAdjMph = fleetActiveHrSum > 0 ? roundNum(fleetEquivMoves / fleetActiveHrSum, 1) : null;
    const fleetBenchPct = fleetCraneWorkMin > 0 ? roundNum(Math.min(200, (fleetExpectedBenchMin / fleetCraneWorkMin) * 100), 1) : null;

    return {
      sessionId: m.sessionId || '',
      vesselName: String(m.vesselName || m.sessionId || 'VESSEL').trim().toUpperCase(),
      berth: String(m.berth || 'TV').trim().toUpperCase(),
      generatedAt: new Date().toISOString(),
      firstVesselMs,
      lastVesselMs,
      totalCompleted,
      cranes,
      trucks,
      hardPositions: hardPositions.map(({ _jobRef, ...rest }) => rest).sort((a, b) => b.ts - a.ts),
      stopEvents: stopEvents.sort((a, b) => b.endTs - a.endTs),
      hardSummary,
      stopSummary,
      completedJobs: completedJobs.sort((a, b) => b.ts - a.ts),
      craneIntervals: craneIntervals.sort((a, b) => b.curTs - a.curTs),
      truckTrips: truckTrips.sort((a, b) => b.curTs - a.curTs),
      fleet: {
        craneCount: cranes.length,
        craneCycle: fleetCraneCycle,
        craneWaitPct: fleetCraneWorkMin > 0 ? roundNum(Math.min(100, (fleetCraneWaitMin / fleetCraneWorkMin) * 100), 1) : 0,
        craneWaitMin: roundNum(fleetCraneWaitMin, 1),
        craneWaitEvents: fleetCraneWaitEvents,

        ...(() => {
          const wCyMin = cranes.reduce((s, x) => s + (x.waitCyMin || 0), 0);
          const wCyEv  = cranes.reduce((s, x) => s + (x.waitCyEvents || 0), 0);
          const wSsMin = cranes.reduce((s, x) => s + (x.waitShipsideMin || 0), 0);
          const wSsEv  = cranes.reduce((s, x) => s + (x.waitShipsideEvents || 0), 0);
          const totW   = wCyMin + wSsMin;
          const expDoneAll = completedJobs.filter(x => x.ioTag === 'EXP').length;
          const expSsDone = completedJobs.filter(x => x.isExportShipside).length;
          const impDirDone = completedJobs.filter(x => x.isImportDirect).length;
          const yMap = (m.listYardMap instanceof Map) ? m.listYardMap : new Map();
          const ssItems = completedJobs.filter(j => j.isExportShipside).map(j => {
            const nk = String(j.cntr || '').trim().toUpperCase().replace(/[^A-Z0-9]/g, '');
            const hit = yMap.get(nk) || null;
            const yName = hit && hit.yard ? (hit.isInternal ? `Nội bãi (${hit.yard})` : hit.yard) : 'Chưa khớp List';
            return {
              cntr: j.cntr, size: j.size || '—', craneId: j.craneId || '—', pos: j.pos || '—',
              ts: j.ts || 0, doneAt: j.doneAt || '',
              outPlan: j.outPlan || 'Xuất giao thẳng (Cột 11 trống)',
              gapMin: j._gapMin ?? j.prevCraneGapMin ?? null,
              waitMin: j._waitExcessMin || 0, isWait: Boolean(j._isWait),
              yardSource: yName, yardPos: hit?.yardPos || '—', listSource: hit?.listSource || 'Chưa có List'
            };
          }).sort((a, b) => (b.waitMin - a.waitMin) || (b.ts - a.ts));
          const ssSum = _summarizeShipsideGw(ssItems, fleetCraneWaitMin);
          const flImpWorkMin = cranes.reduce((s, x) => s + (x.impActiveMin || 0), 0);
          const flExpWorkMin = cranes.reduce((s, x) => s + (x.expActiveMin || 0), 0);
          const flImpMoves   = cranes.reduce((s, x) => s + (x.impMoves || 0), 0);
          const flExpMoves   = cranes.reduce((s, x) => s + (x.expMoves || 0), 0);
          const flWImpMin    = cranes.reduce((s, x) => s + (x.waitImpMin || 0), 0);
          const flWImpEv     = cranes.reduce((s, x) => s + (x.waitImpEvents || 0), 0);
          const flWExpMin    = cranes.reduce((s, x) => s + (x.waitExpMin || 0), 0);
          const flWExpEv     = cranes.reduce((s, x) => s + (x.waitExpEvents || 0), 0);
          const flImpCGaps   = craneIntervals.filter(ci => ci.isActiveGap && ci.ioTag !== 'EXP').map(ci => ci.gapMin);
          const flExpCGaps   = craneIntervals.filter(ci => ci.isActiveGap && ci.ioTag === 'EXP').map(ci => ci.gapMin);
          const flImpTT      = truckTrips.filter(tr => tr.isValid && tr.curIo !== 'EXP');
          const flExpTT      = truckTrips.filter(tr => tr.isValid && tr.curIo === 'EXP');
          return {
            craneImpNetMph: (flImpMoves > 0 && flImpWorkMin > 0) ? roundNum(flImpMoves / (flImpWorkMin / 60), 1) : null,
            craneExpNetMph: (flExpMoves > 0 && flExpWorkMin > 0) ? roundNum(flExpMoves / (flExpWorkMin / 60), 1) : null,
            craneImpCycle: calcDistributionStats(flImpCGaps, 2),
            craneExpCycle: calcDistributionStats(flExpCGaps, 2),
            craneWaitImpMin: roundNum(flWImpMin, 1),
            craneWaitImpPct: flImpWorkMin > 0 ? roundNum(Math.min(100, (flWImpMin / flImpWorkMin) * 100), 1) : (flImpMoves > 0 ? 0 : null),
            craneWaitImpEvents: flWImpEv,
            craneWaitExpMin: roundNum(flWExpMin, 1),
            craneWaitExpPct: flExpWorkMin > 0 ? roundNum(Math.min(100, (flWExpMin / flExpWorkMin) * 100), 1) : (flExpMoves > 0 ? 0 : null),
            craneWaitExpEvents: flWExpEv,
            truckImpCycle: calcDistributionStats(flImpTT.map(x => x.diffMin), 1),
            truckExpCycle: calcDistributionStats(flExpTT.map(x => x.diffMin), 1),
            truckSlaImpPct: flImpTT.length ? roundNum((flImpTT.filter(x => x.isSla15).length / flImpTT.length) * 100, 1) : null,
            truckSlaExpPct: flExpTT.length ? roundNum((flExpTT.filter(x => x.isSla15).length / flExpTT.length) * 100, 1) : null,
            truckSlowImp: flImpTT.filter(x => x.isSlow).length,
            truckSlowExp: flExpTT.filter(x => x.isSlow).length,
            craneWaitCyMin: roundNum(wCyMin, 1),
            craneWaitCyPct: fleetCraneWorkMin > 0 ? roundNum(Math.min(100, (wCyMin / fleetCraneWorkMin) * 100), 1) : 0,
            craneWaitCySharePct: totW > 0 ? roundNum((wCyMin / totW) * 100, 1) : 0,
            craneWaitCyEvents: wCyEv,
            craneWaitShipsideMin: roundNum(wSsMin, 1),
            craneWaitShipsidePct: fleetCraneWorkMin > 0 ? roundNum(Math.min(100, (wSsMin / fleetCraneWorkMin) * 100), 1) : 0,
            craneWaitShipsideSharePct: totW > 0 ? roundNum((wSsMin / totW) * 100, 1) : 0,
            craneWaitShipsideEvents: wSsEv,
            craneWaitCyOnlyMin: roundNum(cranes.reduce((s, x) => s + (x.waitCyOnlyMin || 0), 0), 1),
            craneWaitShipsideOnlyMin: roundNum(cranes.reduce((s, x) => s + (x.waitShipsideOnlyMin || 0), 0), 1),
            craneWaitIoSwitchMin: roundNum(cranes.reduce((s, x) => s + (x.waitIoSwitchMin || 0), 0), 1),
            craneWaitMixedMin: roundNum(cranes.reduce((s, x) => s + (x.waitMixedMin || 0), 0), 1),
            expDoneCount: expDoneAll,
            expShipsideDone: expSsDone,
            expShipsidePct: expDoneAll > 0 ? roundNum((expSsDone / expDoneAll) * 100, 1) : 0,
            impDirectDone: impDirDone,
            shipsideByYard: ssSum.byYard,
            shipsideItems: ssItems,
            topShipsideYardsTxt: ssSum.topTxt
          };
        })(),
        craneWaitMed: fleetCraneWaitStats.med,
        craneWaitP90: fleetCraneWaitStats.p90,
        craneDowntimeMin: roundNum(fleetCraneDowntimeMin, 1),
        craneLongStops: fleetCraneLongStops,
        hardMoves: hardSummary.total,
        hardRowMoves: hardSummary.rowOuter,
        hardDeckMoves: hardSummary.highDeck,
        stopEventsCount: stopSummary.total,
        nhuongQcCnt,
        fairAdjMph: fleetFairAdjMph,
        benchPct: fleetBenchPct,
        truckCount: trucks.length,
        trucksPerCrane: cranes.length > 0 ? roundNum(trucks.length / cranes.length, 1) : 0,
        truckTotalTrips: fleetTruckTrips,
        avgTripsPerTruck: trucks.length > 0 ? roundNum(fleetTruckTrips / trucks.length, 1) : 0,
        truckCycle: fleetTruckCycle,
        truckSla15Pct: allTruckCycles.length ? roundNum((fleetTruckSla15 / allTruckCycles.length) * 100, 1) : null,
        truckSlowOver20: fleetTruckSlow20,
        truckRecent2h: (() => {
          const wMin = 120;
          const validTr = truckTrips.filter(tr => tr && tr.isValid && tr.curTs > 0);
          const refMs = lastVesselMs || (validTr.length ? Math.max(...validTr.map(x => x.curTs)) : 0);
          if (!refMs || !validTr.length) return { windowMin: wMin, active: false, n: 0, med: null, p90: null, avg: null, slaPct: null, slowOver20: 0 };
          const rec = validTr.filter(tr => tr.curTs >= refMs - wMin * 60000);
          const stAll = calcDistributionStats(rec.map(tr => tr.diffMin), 1);
          return {
            windowMin: wMin,
            active: rec.length >= 5,
            n: rec.length,
            med: stAll.med,
            p90: stAll.p90,
            avg: stAll.avg,
            slaPct: rec.length ? roundNum((rec.filter(tr => tr.isSla15).length / rec.length) * 100, 1) : null,
            slowOver20: rec.filter(tr => tr.isSlow).length
          };
        })(),
        dualCycleCount: fleetDualCount,
        dualCyclePct: fleetDualEligible ? roundNum((fleetDualCount / fleetDualEligible) * 100, 1) : 0,
        twin20Pairs: fleetTwin20Pairs,
        physicalTrips: Math.max(0, fleetTruckTrips - fleetTwin20Pairs)
      }
    };
  }

  function compactAnalyticsFromReport(r) {
    if (!r || !r.fleet) return null;
    return {
      fleet: r.fleet,
      hardSummary: r.hardSummary || null,
      stopSummary: r.stopSummary || null,
      cranes: (r.cranes || []).map(c => ({
        craneId: c.craneId, craneGroup: c.craneGroup, moves: c.moves, impMoves: c.impMoves, expMoves: c.expMoves,
        hardMoves: c.hardMoves || 0, stdNetMph: c.stdNetMph, fairAdjMph: c.fairAdjMph, benchPct: c.benchPct,
        grossMph: c.grossMph, netMph: c.netMph, activeHr: c.activeHr, last60mMoves: c.last60mMoves,
        avg: c.cycleStats.avg, min: c.cycleStats.min, p25: c.cycleStats.p25, med: c.cycleStats.med,
        p75: c.cycleStats.p75, p90: c.cycleStats.p90, p95: c.cycleStats.p95, max: c.cycleStats.max,
        iqr: c.cycleStats.iqr, std: c.cycleStats.std, cvPct: c.cycleStats.cvPct,
        waitPct: c.waitPct, waitMin: c.waitMin, waitEvents: c.waitEvents, waitMed: c.waitMed, waitP90: c.waitP90,
        trucksCount: c.trucksCount, movesPerTruck: c.movesPerTruck, longStops: c.longStops, nhuongQcStops: c.nhuongQcStops || 0, downtimeMin: c.downtimeMin, rating: c.rating
      })),
      trucks: (r.trucks || []).map(t => ({
        truckId: t.truckId, primaryCrane: t.primaryCrane, cranesServed: t.cranesServed,
        trips: t.trips, impTrips: t.impTrips, expTrips: t.expTrips, tripsPerHr: t.tripsPerHr,
        n: t.cycleStats.n, avg: t.cycleStats.avg, min: t.cycleStats.min, p25: t.cycleStats.p25,
        med: t.cycleStats.med, p75: t.cycleStats.p75, p90: t.cycleStats.p90, p95: t.cycleStats.p95,
        max: t.cycleStats.max, iqr: t.cycleStats.iqr, std: t.cycleStats.std, cvPct: t.cycleStats.cvPct,
        p90ToMed: t.p90ToMed, sla15Pct: t.sla15Pct, slow20: t.slow20, dualCnt: t.dualCnt, dualPct: t.dualPct, rating: t.rating
      }))
    };
  }

  /**
   * Chuẩn hóa tiến độ ngay tại Gateway theo TỔNG JOB NHẬP + JOB XUẤT (không bị lệ thuộc Tentative):
   * Luôn chia trên tổng Job Nhập/Xuất thực tế từ OM; Tentative chỉ dùng để đối chiếu thiếu/thừa job.
   */
  function reconcileStaleTentativeProgress(v) {
    if (!v || !v.progress) return v;
    const p = v.progress;
    const imp = p.import || {};
    const exp = p.export || {};
    const jr = p.jobs_raw || {};

    const impTotal = Number(imp.total) || 0;
    const impDone = Number(imp.done) || 0;
    const impRem = Math.max(0, impTotal - impDone);

    const expDone = Number(exp.done) || 0;
    const expReadyB = Number(exp.ready_b ?? jr.ready_b ?? 0);
    const expHoldA = Number(exp.hold_a ?? jr.hold_a ?? 0);
    const expJobRem = expReadyB + expHoldA;
    const jobsRawTotal = Number(jr.total) || 0;
    const jobsRawDone = Number(jr.done_c) || 0;
    const jobsRawRem = Math.max(0, jobsRawTotal - jobsRawDone);
    const expJobTotalFromJobs = jobsRawTotal > 0
      ? Math.max(expDone + expJobRem, Math.max(0, jobsRawTotal - impTotal))
      : (expDone + expJobRem);

    if (expJobTotalFromJobs <= 0 && jobsRawTotal <= 0) return v;

    const fixedExpTotal = expJobTotalFromJobs;
    const fixedExpRem = Math.max(expJobRem, Math.max(0, fixedExpTotal - expDone));
    let fixedExpPct = fixedExpTotal > 0 ? Math.min(100, Math.round((expDone / fixedExpTotal) * 100)) : 0;
    if (fixedExpRem > 0 && fixedExpPct >= 100) fixedExpPct = 99;

    const fixedGrandTotal = impTotal + fixedExpTotal;
    const fixedGrandDone = impDone + expDone;
    const fixedGrandRem = Math.max(impRem + fixedExpRem, jobsRawRem, Math.max(0, fixedGrandTotal - fixedGrandDone));
    let fixedGrandPct = fixedGrandTotal > 0 ? Math.min(100, Math.round((fixedGrandDone / fixedGrandTotal) * 100)) : 0;
    if (fixedGrandRem > 0 && fixedGrandPct >= 100) fixedGrandPct = 99;

    p.total = fixedGrandTotal;
    p.done_c = fixedGrandDone;
    p.remaining = fixedGrandRem;
    p.pct = fixedGrandPct;
    exp.basis = 'JOB';
    exp.total = fixedExpTotal;
    exp.remaining = fixedExpRem;
    exp.pct = fixedExpPct;

    if (fixedGrandRem > 0) {
      v.is_finalized = false;
      if (v.bot_status === 'COMPLETED_100') v.bot_status = 'RUNNING';
      if (v.vessel_productivity) v.vessel_productivity.is_finalized = false;
    }
    return v;
  }

  function needsHydration(v) {
    if (!v || !v.session_id) return false;
    const c = v.cranes || {};
    const firstCr = Array.isArray(c.by_crane) && c.by_crane[0];
    const hasHourly = Array.isArray(c.hourly) && c.hourly.length > 0;
    const hasTruckWait = Boolean(v.truck_wait && v.truck_wait.crane_wait && v.truck_wait.tractor_cycle);
    const hasVesselRates = typeof c.vessel_gross_mph === 'number' && typeof c.vessel_net_mph === 'number';
    const hasCraneDetail = !firstCr || (typeof firstCr.gross_mph === 'number' && typeof firstCr.import_done === 'number');
    const hasVp = Boolean(v.vessel_productivity && Array.isArray(v.vessel_productivity.cumulative_timeline) && v.vessel_productivity.cumulative_timeline.length > 0);
    const hasEta = Boolean(v.equip_truck_analytics && v.equip_truck_analytics.fleet);
    const bmTs = OPS_BENCHMARKS.updatedAt ? Date.parse(OPS_BENCHMARKS.updatedAt) : 0;
    const vBmTs = v.benchmarks?.updated_at ? Date.parse(v.benchmarks.updated_at) : 0;
    const staleBenchmarks = Boolean(bmTs && (!vBmTs || bmTs > vBmTs));
    return staleBenchmarks || !(hasHourly && hasTruckWait && hasVesselRates && hasCraneDetail && hasVp && hasEta);
  }

  async function fetchJobsCached(sessionId, vUpdatedAt, cfg, headers, force) {
    const sid = String(sessionId || '').trim();
    if (!sid) return null;
    const sig = String(vUpdatedAt || '');
    const cached = _jobsCache.get(sid);
    if (!force && cached && cached.payload) {
      // Nếu cùng updated_at hoặc cache còn rất mới (<45s) -> tái sử dụng ngay, không tải lại MBs jobs.json!
      if ((sig && cached.sig === sig) || (Date.now() - cached.savedAt) < 45000) {
        return cached.payload;
      }
    }
    const payload = await fetchJson(storageUrl(cfg, `${sid}/jobs.json`), headers, cfg.fetchTimeoutMs || 12000);
    if (payload && Array.isArray(payload.rows)) {
      if (_jobsCache.size > 24) {
        const oldestKey = _jobsCache.keys().next().value;
        if (oldestKey) _jobsCache.delete(oldestKey);
      }
      _jobsCache.set(sid, { sig: sig || String(payload.updated_at || ''), savedAt: Date.now(), payload });
    }
    return payload;
  }

  async function runWithConcurrency(items, limit, worker) {
    const arr = Array.isArray(items) ? items : [];
    const maxC = Math.max(1, Number(limit) || 3);
    let idx = 0;
    const runners = Array.from({ length: Math.min(maxC, arr.length) }, async () => {
      while (idx < arr.length) {
        const cur = idx++;
        await worker(arr[cur], cur);
      }
    });
    await Promise.all(runners);
  }

  async function hydrateVesselIfIncomplete(v, cfg, headers) {
    reconcileStaleTentativeProgress(v);
    if (!needsHydration(v)) return v;

    const hydSig = `${v.session_id}|${v.updated_at || ''}|${v.progress?.done_c || 0}|${v.progress?.remaining ?? ''}|${v.bot_status || ''}|${OPS_BENCHMARKS.updatedAt || ''}`;
    const cachedHyd = _hydratedCache.get(v.session_id);
    if (cachedHyd && cachedHyd.sig === hydSig) {
      v.cranes = cachedHyd.cranes;
      v.truck_wait = cachedHyd.truck_wait;
      v.vessel_productivity = cachedHyd.vessel_productivity;
      v.equip_truck_analytics = cachedHyd.equip_truck_analytics;
      v.benchmarks = cachedHyd.benchmarks;
      return v;
    }

    const jobs = await fetchJobsCached(v.session_id, v.updated_at, cfg, headers, false);
    if (!jobs || !Array.isArray(jobs.rows) || !jobs.rows.length) return v;
    await _yieldFrame(); // Nhả main-thread tránh khựng UI trước khi tính toán nặng

    const rawRemJobs = jobs.rows.filter(r => r && String(r.status || '').toUpperCase() !== 'C').length;
    if (rawRemJobs > 0 && v.progress) {
      v.progress.jobs_raw = Object.assign({}, v.progress.jobs_raw || {}, {
        total: jobs.rows.length,
        done_c: jobs.rows.length - rawRemJobs
      });
      reconcileStaleTentativeProgress(v);
    }
    const isFinalized = rawRemJobs === 0 && (v.bot_status === 'COMPLETED_100' || ((v.progress?.total || 0) > 0 && (v.progress?.remaining ?? 1) <= 0));
    const full = computeFullMetricsFromJobs(jobs.rows, {
      etb: v.etb || '',
      remaining: v.progress?.remaining || rawRemJobs || 0,
      isFinalized
    });
    const det = computeDetailedAnalyticsFromJobs(jobs.rows, {
      sessionId: v.session_id,
      vesselName: v.vessel_name || v.session_id,
      berth: v.berth || '',
      isFinalized
    });
    const compactDet = compactAnalyticsFromReport(det);
    const bmSnap = OPS_BENCHMARKS.toConfigObject();
    v.cranes = full.cranes;
    v.truck_wait = full.truck_wait;
    v.vessel_productivity = full.vessel_productivity;
    v.equip_truck_analytics = compactDet;
    v.benchmarks = bmSnap;

    if (_hydratedCache.size > 30) {
      const oldestKey = _hydratedCache.keys().next().value;
      if (oldestKey) _hydratedCache.delete(oldestKey);
    }
    _hydratedCache.set(v.session_id, {
      sig: hydSig,
      cranes: full.cranes,
      truck_wait: full.truck_wait,
      vessel_productivity: full.vessel_productivity,
      equip_truck_analytics: compactDet,
      benchmarks: bmSnap
    });
    return v;
  }

  function renderProductivityChartSvg(vp, opts) {
    const tl = Array.isArray(vp?.cumulative_timeline) ? vp.cumulative_timeline : [];
    if (!tl.length) return '<div style="font-size:11px;color:#64748b;padding:8px;">Chưa có dữ liệu năng suất xuyên suốt.</div>';
    const o = Object.assign({ height: 175, colWidth: 44 }, opts || {});
    const padL = 34, padR = 20, padT = 20, padB = 34;
    const svgW = Math.max(460, padL + padR + tl.length * o.colWidth);
    const svgH = o.height;
    const plotH = svgH - padT - padB;
    const maxY = Math.max(20, Math.ceil(Math.max(vp.final_gross_mph || 0, ...tl.map(x => Math.max(x.hourly_moves, x.cum_gross_mph))) / 10) * 10);
    const yOf = v => Number((padT + plotH - (Math.max(0, v) / maxY) * plotH).toFixed(1));
    const xOf = i => Number((padL + i * o.colWidth + o.colWidth / 2).toFixed(1));

    const grid = [0, 0.5, 1].map(f => {
      const val = Math.round(maxY * f), y = yOf(val);
      return `<line x1="${padL}" y1="${y}" x2="${svgW - padR}" y2="${y}" stroke="rgba(148,163,184,0.3)" stroke-dasharray="${f === 0 ? '' : '3,3'}"/>` +
        `<text x="${padL - 5}" y="${y + 3}" text-anchor="end" font-size="9" fill="#64748b">${val}</text>`;
    }).join('');

    const bars = tl.map((pt, i) => {
      const x = xOf(i), y = yOf(pt.hourly_moves), h = Math.max(0, padT + plotH - y);
      return `<rect x="${x - 10}" y="${y}" width="20" height="${h}" rx="3" fill="rgba(2,132,199,0.24)" stroke="#0284c7" stroke-width="0.8"><title>${pt.date} ${pt.window}: Giờ đó ${pt.hourly_moves} mv | Lũy kế tàu ${pt.cum_gross_mph} mv/h (${pt.cum_moves} cont / ${pt.elapsed_hr}h)</title></rect>` +
        `<text x="${x}" y="${svgH - 18}" text-anchor="middle" font-size="9" fill="#475569" font-weight="700">${pt.hour}</text>` +
        (i === 0 || pt.date !== tl[i - 1].date ? `<text x="${x}" y="${svgH - 6}" text-anchor="middle" font-size="8" fill="#94a3b8">${pt.date}</text>` : '');
    }).join('');

    const linePts = tl.map((pt, i) => `${xOf(i)},${yOf(pt.cum_gross_mph)}`).join(' ');
    const finalY = yOf(vp.final_gross_mph);
    const dots = tl.map((pt, i) => {
      const x = xOf(i), y = yOf(pt.cum_gross_mph), isLast = i === tl.length - 1;
      return `<circle cx="${x}" cy="${y}" r="${isLast ? 4.5 : 3}" fill="${isLast ? '#059669' : '#ea580c'}" stroke="#fff" stroke-width="1.3"/>` +
        `<text x="${x}" y="${Math.max(11, y - 6)}" text-anchor="middle" font-size="9" fill="${isLast ? '#047857' : '#c2410c'}" font-weight="800">${pt.cum_gross_mph}</text>`;
    }).join('');

    return `<svg viewBox="0 0 ${svgW} ${svgH}" style="width:${svgW}px;min-width:100%;height:${svgH}px;display:block;">
      ${grid}${bars}
      <line x1="${padL}" y1="${finalY}" x2="${svgW - padR}" y2="${finalY}" stroke="#059669" stroke-width="1.4" stroke-dasharray="5,4"/>
      <polyline fill="none" stroke="#ea580c" stroke-width="2.3" stroke-linejoin="round" points="${linePts}"/>
      ${dots}
    </svg>`;
  }

  function computeAnalyticsFromJobs(sessionRow, cmdRow, jobsPayload, tentativePayload) {
    const rows = Array.isArray(jobsPayload?.rows) ? jobsPayload.rows : [];
    const totalRaw = rows.length;
    const doneC = rows.filter(r => r.status === 'C').length;
    const readyB = rows.filter(r => r.status === 'B').length;
    const holdA = rows.filter(r => r.status === 'A').length;
    const impRows = rows.filter(r => r.io !== 'Export');
    const expRows = rows.filter(r => r.io === 'Export');
    const impDone = impRows.filter(r => r.status === 'C').length;
    const expDone = expRows.filter(r => r.status === 'C').length;

    const ls = cmdRow?.last_stats || {};
    const tentRows = Array.isArray(tentativePayload?.rows) ? tentativePayload.rows.filter(x => x && !x.cancel) : [];
    const tentSet = new Set(tentRows.map(x => String(x.cntr || '').trim().toUpperCase()).filter(Boolean));
    const tentativeTotal = tentSet.size || Number(ls.tentativeTotal) || 0;
    const offDockCnt = tentRows.filter(x => x.is_off_dock).length;
    const expJobSet = new Set(expRows.map(x => String(x.cntr || '').trim().toUpperCase()).filter(Boolean));
    const missingJobList = [];
    const extraJobList = [];
    let matchedTentCount = 0;
    if (tentSet.size > 0) {
      tentSet.forEach(c => { if (expJobSet.has(c)) matchedTentCount++; else missingJobList.push(c); });
      expJobSet.forEach(c => { if (!tentSet.has(c)) extraJobList.push(c); });
    }
    const expJobTotal = expRows.length;
    const expJobRem = expRows.filter(r => r.status !== 'C').length;
    const jobAllRem = rows.filter(r => r.status !== 'C').length;
    // Tiến độ tính trực tiếp trên Tổng Job Nhập + Job Xuất
    const expBasis = 'JOB';
    const expTotal = expJobTotal;
    const expRem = expJobRem;
    let expPct = expTotal > 0 ? Math.min(100, Math.round((expDone / expTotal) * 100)) : 0;
    if (expRem > 0 && expPct >= 100) expPct = 99;

    const grandTotal = impRows.length + expTotal;
    const remaining = Math.max(jobAllRem, Math.max(0, grandTotal - (impDone + expDone)));
    let grandPct = grandTotal > 0 ? Math.min(100, Math.round(((impDone + expDone) / grandTotal) * 100)) : (Number(ls.pct) || 0);
    if (remaining > 0 && grandPct >= 100) grandPct = 99;
    const isFinalized = jobAllRem === 0 && remaining === 0 && (cmdRow?.status === 'COMPLETED_100' || grandTotal > 0);
    const tentativeReconcile = {
      tentative_total: tentativeTotal,
      matched_count: matchedTentCount,
      missing_job_count: missingJobList.length,
      missing_job_sample: missingJobList.slice(0, 30),
      extra_job_count: extraJobList.length,
      extra_job_sample: extraJobList.slice(0, 30),
      updated_at: tentativePayload?.updated_at || ''
    };

    const full = computeFullMetricsFromJobs(rows, {
      etb: sessionRow?.stats_summary?.scheduledEtb || '',
      remaining,
      isFinalized
    });

    return {
      schema_version: '1.2-fallback',
      session_id: sessionRow.session_id,
      vessel_name: sessionRow.vessel_name || sessionRow.session_id.replace(/_/g, ' '),
      vessel_code: cmdRow?.vessel_code || '',
      vessel_seq: cmdRow?.vessel_seq || '',
      berth: sessionRow.berth || '',
      etb: sessionRow.stats_summary?.scheduledEtb || '',
      etd: sessionRow.stats_summary?.etdAt || '',
      bot_status: isFinalized ? 'COMPLETED_100' : ((cmdRow?.status === 'COMPLETED_100') ? 'RUNNING' : (cmdRow?.status || 'RUNNING')),
      updated_at: jobsPayload?.updated_at || cmdRow?.last_sync_at || sessionRow.updated_at || '',
      progress: {
        total: grandTotal,
        done_c: impDone + expDone,
        remaining,
        pct: grandPct,
        import: { total: impRows.length, done: impDone, remaining: Math.max(0, impRows.length - impDone), pct: impRows.length ? Math.round((impDone / impRows.length) * 100) : 0 },
        export: { basis: expBasis, tentative_total: tentativeTotal, tentative_reconcile: tentativeReconcile, total: expTotal, done: expDone, remaining: expRem, ready_b: readyB, hold_a: holdA, no_job: missingJobList.length, extra_job_outside_tentative: extraJobList.length, off_dock: offDockCnt, pct: expPct },
        jobs_raw: { total: totalRaw, done_c: doneC, ready_b: readyB, hold_a: holdA, pct: totalRaw ? Math.round((doneC / totalRaw) * 100) : 0 }
      },
      vessel_productivity: full.vessel_productivity,
      cranes: full.cranes,
      truck_wait: full.truck_wait,
      equip_truck_analytics: compactAnalyticsFromReport(computeDetailedAnalyticsFromJobs(rows, {
        sessionId: sessionRow.session_id,
        vesselName: sessionRow.vessel_name || sessionRow.session_id,
        berth: sessionRow.berth || '',
        isFinalized
      }))
    };
  }

  async function buildFallbackFeed(cfg) {
    const headers = getHeaders(cfg);
    const [sessList, cmdList] = await Promise.all([
      fetchJson(`${cfg.supabaseUrl}/rest/v1/vessel_sessions?select=session_id,vessel_name,berth,stats_summary,updated_at&order=updated_at.desc&limit=20`, headers),
      fetchJson(`${cfg.supabaseUrl}/rest/v1/bot_commands?select=session_id,status,vessel_code,vessel_seq,last_sync_at,last_stats,updated_at&order=updated_at.desc&limit=30`, headers)
    ]);
    const sessions = Array.isArray(sessList) ? sessList : [];
    const cmdMap = new Map((Array.isArray(cmdList) ? cmdList : []).map(c => [c.session_id, c]));

    const vessels = [];
    await Promise.all(sessions.slice(0, 12).map(async (s) => {
      const cmd = cmdMap.get(s.session_id) || null;
      const [jobs, tent] = await Promise.all([
        fetchJson(storageUrl(cfg, `${s.session_id}/jobs.json`), headers),
        fetchJson(storageUrl(cfg, `${s.session_id}/tentative.json`), headers)
      ]);
      if (jobs && Array.isArray(jobs.rows) && jobs.rows.length > 0) {
        vessels.push(computeAnalyticsFromJobs(s, cmd, jobs, tent));
      }
    }));

    vessels.sort((a, b) => String(a.berth || 'ZZZ').localeCompare(String(b.berth || 'ZZZ')));
    const fleetTotal = vessels.reduce((s, v) => s + (v.progress?.total || 0), 0);
    const fleetDone = vessels.reduce((s, v) => s + (v.progress?.done_c || 0), 0);
    const fleetMph = vessels.reduce((s, v) => s + (v.cranes?.vessel_last_60m_mph || 0), 0);

    return {
      schema_version: '1.2-fallback',
      source: 'CLIENT_DIRECT_FALLBACK_v2.1',
      generated_at: new Date().toISOString(),
      summary: {
        total_vessels: vessels.length,
        active_vessels: vessels.filter(v => v.bot_status !== 'COMPLETED_100').length,
        active_cranes: vessels.reduce((s, v) => s + (v.cranes?.active_crane_count || 0), 0),
        fleet_last_60m_mph: fleetMph,
        fleet_done_c: fleetDone,
        fleet_total: fleetTotal,
        fleet_pct: fleetTotal > 0 ? Math.round((fleetDone / fleetTotal) * 100) : 0
      },
      vessels
    };
  }

  // ==================== EXCEL EXPORT (5 SHEETS, AUTO-LOAD XLSX CDN NẾU TRANG CHƯA CÓ) ====================
  function ensureXlsxLib() {
    if (typeof window !== 'undefined' && window.XLSX) return Promise.resolve(window.XLSX);
    if (typeof globalThis !== 'undefined' && globalThis.XLSX) return Promise.resolve(globalThis.XLSX);
    if (typeof document === 'undefined') return Promise.reject(new Error('Thiếu thư viện XLSX'));
    return new Promise((resolve, reject) => {
      const s = document.createElement('script');
      s.src = 'https://cdn.jsdelivr.net/npm/xlsx@0.18.5/dist/xlsx.full.min.js';
      s.async = true;
      s.onload = () => window.XLSX ? resolve(window.XLSX) : reject(new Error('Không tải được XLSX'));
      s.onerror = () => reject(new Error('Lỗi mạng khi tải thư viện xuất Excel (XLSX)'));
      document.head.appendChild(s);
    });
  }

  function autoFitSheet(ws, rows) {
    if (!ws || !Array.isArray(rows) || !rows.length) return ws;
    const keys = Object.keys(rows[0]);
    ws['!cols'] = keys.map(k => {
      let maxLen = k.length + 2;
      for (let i = 0; i < Math.min(rows.length, 300); i++) {
        const s = String(rows[i][k] ?? '');
        if (s.length + 2 > maxLen) maxLen = s.length + 2;
      }
      return { wch: Math.min(38, Math.max(10, maxLen)) };
    });
    if (ws['!ref']) ws['!autofilter'] = { ref: ws['!ref'] };
    return ws;
  }

  function fmtVal(v, unit) {
    if (v === null || v === undefined || !Number.isFinite(Number(v))) return '—';
    return `${v}${unit || ''}`;
  }

  async function exportAnalyticsExcel(report) {
    if (!report || !report.fleet) throw new Error('Thiếu dữ liệu phân tích để xuất Excel');
    const XLSX = await ensureXlsxLib();
    const r = report;
    const f = r.fleet;
    const wb = XLSX.utils.book_new();

    const s1 = [
      { 'Nhóm': 'Thông tin tàu', 'Chỉ số': 'Tên tàu / Session', 'Giá trị': `${r.vesselName} (${r.sessionId})`, 'Ghi chú': `Cầu bến: ${r.berth}` },
      { 'Nhóm': 'Thông tin tàu', 'Chỉ số': 'Mở máng → Chốt/Hiện tại', 'Giá trị': `${fmtClockVn(r.firstVesselMs)} → ${fmtClockVn(r.lastVesselMs)}`, 'Ghi chú': `Tổng job C: ${r.totalCompleted}` },
      { 'Nhóm': 'Cẩu bờ (QC/TK)', 'Chỉ số': 'Số cẩu khai thác', 'Giá trị': f.craneCount, 'Ghi chú': 'Đếm cẩu có job C' },
      { 'Nhóm': 'Cẩu bờ (QC/TK)', 'Chỉ số': 'Chu kỳ nhịp cẩu Avg / Med (P50) / P90 / P95 (p)', 'Giá trị': `${fmtVal(f.craneCycle.avg)} / ${fmtVal(f.craneCycle.med)} / ${fmtVal(f.craneCycle.p90)} / ${fmtVal(f.craneCycle.p95)}`, 'Ghi chú': `Min ${fmtVal(f.craneCycle.min)} · Max ${fmtVal(f.craneCycle.max)} · CV ${fmtVal(f.craneCycle.cvPct, '%')}` },
      { 'Nhóm': 'Cẩu bờ (QC/TK)', 'Chỉ số': 'Định mức QC / TK (Nhập - Xuất)', 'Giá trị': `QC ${OPS_BENCHMARKS.QC_IMP_MPH}/${OPS_BENCHMARKS.QC_EXP_MPH} · TK ${OPS_BENCHMARKS.TK_IMP_MPH}/${OPS_BENCHMARKS.TK_EXP_MPH} mv/h`, 'Ghi chú': `Dung sai +${OPS_BENCHMARKS.WAIT_TOLERANCE_MIN}p · Trần chờ ${OPS_BENCHMARKS.MAX_TRUCK_WAIT_GAP_MIN}p · Nghỉ tàu ≥${OPS_BENCHMARKS.VESSEL_REST_GAP_MIN}p` },
      { 'Nhóm': 'Cẩu bờ (QC/TK)', 'Chỉ số': 'Tỷ lệ thời gian cẩu bờ chờ xe (%)', 'Giá trị': f.craneWaitPct, 'Ghi chú': `${f.craneWaitMin}p · ${f.craneWaitEvents} nhịp vượt chuẩn · Wait Med/P90: ${fmtVal(f.craneWaitMed)}/${fmtVal(f.craneWaitP90)}p` },
      { 'Nhóm': 'Cẩu bờ (QC/TK)', 'Chỉ số': `Dừng / chuyển hầm >${OPS_BENCHMARKS.MAX_TRUCK_WAIT_GAP_MIN}p`, 'Giá trị': `${f.craneLongStops} lần (${f.craneDowntimeMin}p)`, 'Ghi chú': `Đã tách khỏi chờ xe (gồm chuyển hầm/nắp hầm ≥${OPS_BENCHMARKS.HOLD_SHIFT_GAP_MIN}p)` },
      { 'Nhóm': 'Xe đầu kéo', 'Chỉ số': 'Tổng số đầu kéo / Xe trên cẩu', 'Giá trị': `${f.truckCount} xe (${f.trucksPerCrane} xe/cẩu)`, 'Ghi chú': `Tổng ${f.truckTotalTrips} chuyến · TB ${f.avgTripsPerTruck} chuyến/xe` },
      { 'Nhóm': 'Xe đầu kéo', 'Chỉ số': 'Chu kỳ vòng xe Avg / Med (P50) / P90 / P95 (p)', 'Giá trị': `${fmtVal(f.truckCycle.avg)} / ${fmtVal(f.truckCycle.med)} / ${fmtVal(f.truckCycle.p90)} / ${fmtVal(f.truckCycle.p95)}`, 'Ghi chú': `Mẫu ${f.truckCycle.n} vòng (${OPS_BENCHMARKS.TRUCK_MIN_CYCLE_MIN}–${OPS_BENCHMARKS.TRUCK_MAX_CYCLE_MIN}p) · CV ${fmtVal(f.truckCycle.cvPct, '%')}` },
      { 'Nhóm': 'Xe đầu kéo', 'Chỉ số': `${OPS_BENCHMARKS.getSlaShortLabel()} (%) & Vòng chậm >${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p`, 'Giá trị': `${fmtVal(f.truckSla15Pct, '%')} (${f.truckSlowOver20} vòng >${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p)`, 'Ghi chú': `Định mức Nhập ${OPS_BENCHMARKS.TRUCK_IMP_MPH} ch/h · Xuất ${OPS_BENCHMARKS.TRUCK_EXP_MPH} ch/h` },
      { 'Nhóm': 'Xe đầu kéo', 'Chỉ số': `Dual-Cycle (2 chiều Nhập↔Xuất ≤${OPS_BENCHMARKS.TRUCK_DUAL_MAX_MIN}p)`, 'Giá trị': `${f.dualCycleCount} lượt (${f.dualCyclePct}%)`, 'Ghi chú': '' }
    ];
    XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(s1), s1), '1_Tong_Hop_KPI');

    const s2 = (r.cranes || []).map(c => ({
      'Thiết bị': c.craneId, 'Trạng thái': c.status, 'Tổng Moves (C)': c.moves, 'Nhập': c.impMoves, 'Xuất': c.expMoves,
      'Giờ tổng (h)': c.grossHr, 'Giờ thực (h)': c.activeHr, 'Gross (mv/h)': c.grossMph, 'Net (mv/h)': c.netMph, '60p gần nhất': c.last60mMoves,
      'Mẫu nhịp': c.cycleStats.n, 'Avg (p)': c.cycleStats.avg, 'Min (p)': c.cycleStats.min, 'P25 (p)': c.cycleStats.p25,
      'Med P50 (p)': c.cycleStats.med, 'P75 (p)': c.cycleStats.p75, 'P90 (p)': c.cycleStats.p90, 'P95 (p)': c.cycleStats.p95,
      'Max (p)': c.cycleStats.max, 'IQR (p)': c.cycleStats.iqr, 'StdDev (p)': c.cycleStats.std, 'CV (%)': c.cycleStats.cvPct,
      'Chờ xe (%)': c.waitPct, 'Tổng chờ xe (p)': c.waitMin, 'Nhịp chờ vượt chuẩn': c.waitEvents, 'Wait Med (p)': c.waitMed, 'Wait P90 (p)': c.waitP90,
      'Dừng/chuyển hầm (lần)': c.longStops, 'Tổng dừng/chuyển hầm (p)': c.downtimeMin, 'Số xe': c.trucksCount, 'Moves/xe': c.movesPerTruck, 'Đánh giá': c.rating
    }));
    XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(s2.length ? s2 : [{ 'Thông báo': 'Trống' }]), s2), '2_Cau_Bo_QC_TK');

    const s3 = (r.trucks || []).map(t => ({
      'Mã Xe': t.truckId, 'Cẩu chính': t.primaryCrane, 'Các cẩu': (t.cranesServed || []).join(', '),
      'Tổng chuyến': t.trips, 'Nhập': t.impTrips, 'Xuất': t.expTrips, 'Giờ chạy (h)': t.activeHr, 'Chuyến/h': t.tripsPerHr,
      'Mẫu vòng': t.cycleStats.n, 'Avg (p)': t.cycleStats.avg, 'Min (p)': t.cycleStats.min, 'P25 (p)': t.cycleStats.p25,
      'Med P50 (p)': t.cycleStats.med, 'P75 (p)': t.cycleStats.p75, 'P90 (p)': t.cycleStats.p90, 'P95 (p)': t.cycleStats.p95,
      'Max (p)': t.cycleStats.max, 'IQR (p)': t.cycleStats.iqr, 'StdDev (p)': t.cycleStats.std, 'CV (%)': t.cycleStats.cvPct,
      'P90/Med': t.p90ToMed, [`${OPS_BENCHMARKS.getSlaShortLabel()} (%)`]: t.sla15Pct, [`Vòng >${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p`]: t.slow20, [`Nghỉ >${OPS_BENCHMARKS.TRUCK_MAX_CYCLE_MIN}p`]: t.longGaps,
      'Dual-Cycle': t.dualCnt, 'Dual-Cycle (%)': t.dualPct, 'Mở chuyến': fmtClockVn(t.firstMs), 'Chuyến cuối': fmtClockVn(t.lastMs), 'Đánh giá': t.rating
    }));
    XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(s3.length ? s3 : [{ 'Thông báo': 'Trống' }]), s3), '3_Xe_Dau_Keo');

    const s4 = (r.truckTrips || []).map(x => ({
      'Mã Xe': x.truckId, 'Giờ trước': fmtClockVn(x.prevTs), 'Giờ sau': fmtClockVn(x.curTs), 'Vòng (p)': x.diffMin,
      'Cẩu trước': x.prevCrane, 'Cẩu sau': x.curCrane, 'Số Container': x.cntr, 'Cont trước': x.prevCntr || '',
      'Vị trí tàu': x.pos, 'Hướng trước': x.prevIo, 'Hướng sau': x.curIo, 'Dual-Cycle': x.isDual ? 'CÓ' : '', 'Phân loại': x.kind
    }));
    XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(s4.length ? s4 : [{ 'Thông báo': 'Trống' }]), s4), '4_Chi_Tiet_Vong_Xe');

    const s5 = (r.craneIntervals || []).map(x => ({
      'Cẩu bờ': x.craneId, 'Giờ trước': fmtClockVn(x.prevTs), 'Giờ sau': fmtClockVn(x.curTs), 'Gap (p)': x.gapMin,
      'Chờ dư (p)': x.waitExcessMin, 'Xe kéo': x.truckId, 'Số Container': x.cntr, 'Cont trước': x.prevCntr || '',
      'Vị trí tàu': x.pos, 'Nhập/Xuất': x.ioTag, 'Vị trí khó': x.hardLabel || '', 'Phân loại': x.kind
    }));
    XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(s5.length ? s5 : [{ 'Thông báo': 'Trống' }]), s5), '5_Chi_Tiet_Nhip_Cau');

    const s6 = (r.hardPositions || []).map(x => ({
      'Số Container': x.cntr, 'Cỡ': x.size, 'Hướng': x.ioTag, 'Cẩu': x.craneId, 'Nhóm cẩu': x.craneGroupLabel,
      'Vị trí tàu': x.pos, 'Row từ cầu': x.rowFromQuay, 'Tầng boong': x.deckLevel, 'Phân loại khó': x.hardLabel,
      'ĐM khó (p)': x.allowMin, 'Thực tế (p)': x.actualGapMin ?? '', 'Chênh (p)': x.deltaMin ?? '',
      'Giờ hoàn tất': x.ts ? fmtClockVn(x.ts) : x.doneAt, 'Giải thích': x.reasonText
    }));
    XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(s6.length ? s6 : [{ 'Thông báo': 'Không có cont vị trí khó' }]), s6), '6_Vi_Tri_Kho_R11_B45');

    const s7 = (r.stopEvents || []).map(x => ({
      'Phạm vi': x.scope, 'Cẩu': x.craneId, 'Loại dừng': x.kind,
      'Bắt đầu': fmtClockVn(x.startTs), 'Kết thúc': fmtClockVn(x.endTs), 'Thời lượng (p)': x.durationMin,
      'Cont trước': x.prevCntr, 'Vị trí trước': x.prevPos, 'Cont sau': x.curCntr, 'Vị trí sau': x.curPos,
      'Giải trình': x.reason
    }));
    XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(s7.length ? s7 : [{ 'Thông báo': 'Không có nhịp dừng / nhường QC 25m' }]), s7), '7_Nhip_Dung_Nhuong_QC25m');

    const safe = String(r.vesselName || 'VESSEL').replace(/[^A-Z0-9_-]/gi, '_').slice(0, 32);
    XLSX.writeFile(wb, `Phan_Tich_7Sheet_${safe}_${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  // ==================== SELF-CONTAINED EMBEDDABLE UI & POPUP DRILL-DOWN CHO TRANG VESSEL ====================
  function ensureGatewayUiStyles() {
    if (typeof document === 'undefined' || document.getElementById('vog-v22-style')) return;
    const style = document.createElement('style');
    style.id = 'vog-v22-style';
    style.textContent = `
      .vog-wrap{font:12.5px/1.45 Inter,"Segoe UI",system-ui,sans-serif;color:#0f172a;}
      [data-theme="dark"] .vog-wrap{color:#e2e8f0;}
      .vog-kpi-grid{display:grid;grid-template-columns:repeat(5,minmax(0,1fr));gap:8px;margin-bottom:10px;}
      @media(max-width:1100px){.vog-kpi-grid{grid-template-columns:repeat(3,minmax(0,1fr));}}
      @media(max-width:640px){.vog-kpi-grid{grid-template-columns:repeat(2,minmax(0,1fr));}}
      .vog-kpi{background:#f8fafc;border:1px solid #cbd5e1;border-left:4px solid #0284c7;border-radius:9px;padding:7px 9px;cursor:pointer;transition:transform .12s,box-shadow .15s,border-color .15s;}
      [data-theme="dark"] .vog-kpi{background:#102033;border-color:#243b55;}
      .vog-kpi:hover{transform:translateY(-1px);border-color:#0284c7;box-shadow:0 4px 12px rgba(2,132,199,.16);}
      .vog-kpi.k-green{border-left-color:#059669;}.vog-kpi.k-amber{border-left-color:#d97706;}.vog-kpi.k-red{border-left-color:#dc2626;}.vog-kpi.k-purple{border-left-color:#7c3aed;}
      .vog-kpi small{display:block;font-size:9.5px;font-weight:800;color:#64748b;text-transform:uppercase;}
      .vog-kpi strong{display:block;font-size:14px;font-weight:900;margin:2px 0;}
      .vog-kpi .vog-sub{font-size:10px;color:#64748b;line-height:1.35;}
      .vog-kpi .vog-hint{font-size:9.5px;color:#0284c7;font-weight:800;margin-top:3px;display:flex;justify-content:space-between;}
      .vog-bar{display:flex;gap:6px;flex-wrap:wrap;align-items:center;margin-bottom:8px;}
      .vog-btn{cursor:pointer;border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:8px;padding:4px 10px;font-size:11.5px;font-weight:800;min-height:29px;}
      [data-theme="dark"] .vog-btn{background:#102033;color:#e2e8f0;border-color:#243b55;}
      .vog-btn.active,.vog-btn.primary{background:#0284c7;border-color:#0284c7;color:#fff;}
      .vog-btn.success{background:#059669;border-color:#059669;color:#fff;}
      .vog-inp{border:1px solid #cbd5e1;background:#fff;color:#0f172a;border-radius:7px;padding:3px 8px;min-height:29px;font-size:11.5px;}
      [data-theme="dark"] .vog-inp{background:#0b1929;color:#e2e8f0;border-color:#243b55;}
      .vog-tbl-wrap{overflow:auto;max-height:420px;border:1px solid #cbd5e1;border-radius:8px;}
      [data-theme="dark"] .vog-tbl-wrap{border-color:#243b55;}
      .vog-tbl{width:100%;border-collapse:collapse;font-size:11.5px;}
      .vog-tbl th,.vog-tbl td{padding:6px 8px;border-bottom:1px solid #e2e8f0;text-align:left;white-space:nowrap;}
      [data-theme="dark"] .vog-tbl th,[data-theme="dark"] .vog-tbl td{border-color:#1e3550;}
      .vog-tbl th{background:#f1f5f9;font-weight:800;position:sticky;top:0;z-index:2;}
      [data-theme="dark"] .vog-tbl th{background:#0b1929;}
      .vog-num{text-align:right !important;font-variant-numeric:tabular-nums;}
      .vog-click{cursor:pointer;text-decoration:underline dotted rgba(2,132,199,.6);text-underline-offset:2px;padding:1px 3px;border-radius:4px;}
      .vog-click:hover{background:rgba(2,132,199,.15);color:#0284c7;}
      .vog-pill{display:inline-flex;align-items:center;padding:1px 7px;border-radius:999px;font-size:10px;font-weight:800;}
      .vog-pill.fast{background:rgba(5,150,105,.15);color:#047857;}.vog-pill.ok{background:rgba(2,132,199,.14);color:#0369a1;}
      .vog-pill.warn{background:rgba(217,119,6,.16);color:#b45309;}.vog-pill.slow{background:rgba(220,38,38,.15);color:#b91c1c;}
      .vog-pill.dual{background:rgba(124,58,237,.15);color:#6d28d9;}
      .vog-shade{position:fixed;inset:0;background:rgba(15,23,42,.62);backdrop-filter:blur(2px);display:none;align-items:center;justify-content:center;padding:12px;z-index:9990;}
      .vog-shade.open{display:flex;}
      .vog-modal{background:#fff;color:#0f172a;border-radius:12px;width:min(1160px,97vw);max-height:92vh;overflow:auto;padding:14px;box-shadow:0 20px 50px rgba(0,0,0,.38);display:flex;flex-direction:column;gap:9px;}
      [data-theme="dark"] .vog-modal{background:#0f2238;color:#e2e8f0;border:1px solid #243b55;}
      .vog-modal-head{display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding-bottom:8px;border-bottom:1.5px solid #cbd5e1;}
      [data-theme="dark"] .vog-modal-head{border-color:#243b55;}
      @media(max-width:768px){
        .vog-shade{padding:0 !important;align-items:stretch !important;overflow:hidden !important;}
        .vog-modal{display:block !important;width:100vw !important;max-width:100vw !important;min-width:0 !important;height:100dvh !important;max-height:100dvh !important;min-height:0 !important;border-radius:0 !important;padding:0 10px calc(22px + env(safe-area-inset-bottom)) !important;resize:none !important;overflow-y:auto !important;overflow-x:hidden !important;-webkit-overflow-scrolling:touch !important;overscroll-behavior:contain !important;touch-action:pan-x pan-y !important;}
        .vog-modal-head{position:sticky !important;top:0 !important;z-index:25 !important;background:#fff !important;padding:8px 0 6px !important;margin-bottom:6px !important;gap:5px !important;}
        [data-theme="dark"] .vog-modal-head{background:#0f2238 !important;}
        #vogMainBody{flex:none !important;height:auto !important;overflow:visible !important;padding-right:0 !important;}
        .vog-modal .vog-tbl-wrap{max-height:none !important;overflow-x:auto !important;overflow-y:visible !important;-webkit-overflow-scrolling:touch !important;touch-action:pan-x pan-y !important;}
      }
    `;
    document.head.appendChild(style);
  }

  function openGatewayDrilldownPopup(report, kind, id, initialChip) {
    ensureGatewayUiStyles();
    let shade = document.getElementById('vog-drilldown-shade');
    if (!shade) {
      shade = document.createElement('div');
      shade.id = 'vog-drilldown-shade';
      shade.className = 'vog-shade';
      shade.style.zIndex = '10020';
      shade.onclick = (e) => { if (e.target === shade) shade.classList.remove('open'); };
      document.body.appendChild(shade);
    }

    const r = report;
    const f = r.fleet;
    let mode = 'TRUCK_CYCLES', title = '', sub = '', rows = [], chip = initialChip || 'ALL', thresholdP90 = null, search = '', filenameTag = 'Chi_Tiet';

    if (kind === 'KPI_SHIPSIDE' || kind === 'CRANE_SHIPSIDE') {
      const allSs = Array.isArray(f.shipsideItems) ? f.shipsideItems : (Array.isArray(r.shipsideItems) ? r.shipsideItems : []);
      const scopedSs = (kind === 'CRANE_SHIPSIDE' && id) ? allSs.filter(x => x.craneId === id) : allSs;
      const totExpScope = (kind === 'CRANE_SHIPSIDE' && id)
        ? (((r.cranes || []).find(c => c.craneId === id)?.expMoves) || scopedSs.length)
        : (f.expDoneCount || scopedSs.length);
      const ssPctScope = totExpScope > 0 ? roundNum((scopedSs.length / totExpScope) * 100, 1) : 0;
      const ssWMin = roundNum(scopedSs.reduce((s, x) => s + (Number(x.waitMin) || 0), 0), 1);
      const ssWEv = scopedSs.filter(x => (Number(x.waitMin) || 0) > 0).length;
      mode = 'SHIPSIDE_DETAIL';
      title = kind === 'CRANE_SHIPSIDE'
        ? `🚢 Hàng Xuất Shipside — Cẩu ${id} (${scopedSs.length} cont · ${r.vesselName})`
        : `🚢 Chi tiết Hàng Xuất Shipside & Đối chiếu Bãi ngoài (${scopedSs.length} cont · ${r.vesselName})`;
      sub = `Chiếm ${ssPctScope}% hàng Xuất (${scopedSs.length}/${totExpScope} cont) · Chờ cẩu Shipside: ${ssWMin}p (${ssWEv} nhịp${f.craneWaitShipsideSharePct != null ? ` · chiếm ${f.craneWaitShipsideSharePct}% tổng chờ cẩu` : ''}) · So khớp Tentative/Final List`;
      rows = scopedSs;
      chip = initialChip || 'ALL';
      filenameTag = kind === 'CRANE_SHIPSIDE' ? `Shipside_${id}_${r.vesselName}` : `Shipside_BaiNgoai_${r.vesselName}`;
    } else if (kind === 'KPI_CRANE_CYCLE') {
      mode = 'CRANE_INTERVALS'; title = `🏗️ Nhịp Cẩu bờ toàn tàu — ${r.vesselName}`;
      sub = `Med ${fmtVal(f.craneCycle.med, 'p')} · P90 ${fmtVal(f.craneCycle.p90, 'p')} · P95 ${fmtVal(f.craneCycle.p95, 'p')}`;
      rows = r.craneIntervals; chip = 'ACTIVE'; thresholdP90 = f.craneCycle.p90; filenameTag = 'Nhip_Cau_Toan_Tau';
    } else if (kind === 'KPI_CRANE_WAIT') {
      mode = 'CRANE_INTERVALS'; title = `⏱️ Cẩu bờ Chờ xe (${f.craneWaitEvents} nhịp vượt chuẩn) — ${r.vesselName}`;
      sub = `Tổng chờ: ${f.craneWaitMin}p (${f.craneWaitPct}%) · Wait Med/P90: ${fmtVal(f.craneWaitMed, 'p')}/${fmtVal(f.craneWaitP90, 'p')}`;
      rows = r.craneIntervals; chip = 'WAIT'; thresholdP90 = f.craneCycle.p90; filenameTag = 'Cau_Bo_Cho_Xe';
    } else if (kind === 'KPI_TRUCK_CYCLE') {
      mode = 'TRUCK_CYCLES'; title = `🚛 Vòng Đầu kéo toàn đội (${f.truckCycle.n} mẫu) — ${r.vesselName}`;
      sub = `Med ${fmtVal(f.truckCycle.med, 'p')} · P90 ${fmtVal(f.truckCycle.p90, 'p')} · P95 ${fmtVal(f.truckCycle.p95, 'p')}`;
      rows = r.truckTrips; chip = 'VALID'; thresholdP90 = f.truckCycle.p90; filenameTag = 'Vong_Dau_Keo';
    } else if (kind === 'KPI_TRUCK_SLA') {
      mode = 'TRUCK_CYCLES'; title = `🎯 ${OPS_BENCHMARKS.getSlaShortLabel()} & Vòng chậm >${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p — ${r.vesselName}`;
      sub = `${OPS_BENCHMARKS.getSlaShortLabel()}: ${fmtVal(f.truckSla15Pct, '%')} · Vòng >${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p: ${f.truckSlowOver20} · Dual-Cycle: ${f.dualCycleCount}`;
      rows = r.truckTrips; chip = f.truckSlowOver20 > 0 ? 'SLOW20' : 'OVER15'; thresholdP90 = f.truckCycle.p90; filenameTag = 'SLA_Vong_Cham';
    } else if (kind === 'KPI_FLEET_JOBS') {
      mode = 'JOBS'; title = `🚚 Toàn bộ Container đã hoàn thành (${r.totalCompleted}) — ${r.vesselName}`;
      sub = `${f.truckCount} xe · ${f.craneCount} cẩu (${f.trucksPerCrane} xe/cẩu)`;
      rows = r.completedJobs; chip = 'ALL'; filenameTag = 'Tat_Ca_Cont';
    } else if (kind === 'TRUCK_JOBS') {
      const t = r.trucks.find(x => x.truckId === id);
      mode = 'JOBS'; title = `🚛 Container đã chạy — Xe ${id} (${t ? t.trips : 0} chuyến)`;
      sub = t ? `Cẩu: ${t.cranesServed.join(', ')} · Med ${fmtVal(t.cycleStats.med, 'p')} · P90 ${fmtVal(t.cycleStats.p90, 'p')}` : '';
      rows = r.completedJobs.filter(x => x.truckId === id); filenameTag = `Cont_Xe_${id}`;
    } else if (kind === 'TRUCK_CYCLES') {
      const t = r.trucks.find(x => x.truckId === id);
      mode = 'TRUCK_CYCLES'; title = `🚛 Chi tiết vòng chạy — Xe ${id}`;
      sub = t ? `Min ${fmtVal(t.cycleStats.min, 'p')} · Med ${fmtVal(t.cycleStats.med, 'p')} · P90 ${fmtVal(t.cycleStats.p90, 'p')} · Max ${fmtVal(t.cycleStats.max, 'p')}` : '';
      rows = r.truckTrips.filter(x => x.truckId === id); chip = initialChip || 'VALID'; thresholdP90 = t?.cycleStats?.p90 ?? null; filenameTag = `Vong_Xe_${id}`;
    } else if (kind === 'CRANE_JOBS') {
      const c = r.cranes.find(x => x.craneId === id);
      mode = 'JOBS'; title = `🏗️ Container đã làm — Cẩu ${id} (${c ? c.moves : 0} cont)`;
      sub = c ? `Gross ${c.grossMph} mv/h · Net ${c.netMph} mv/h · Chờ xe ${c.waitPct}%` : '';
      rows = r.completedJobs.filter(x => x.craneId === id); filenameTag = `Cont_Cau_${id}`;
    } else if (kind === 'CRANE_INTERVALS') {
      const c = r.cranes.find(x => x.craneId === id);
      mode = 'CRANE_INTERVALS'; title = `🏗️ Nhịp cẩu & Chờ xe — Cẩu ${id}`;
      sub = c ? `Med ${fmtVal(c.cycleStats.med, 'p')} · P90 ${fmtVal(c.cycleStats.p90, 'p')} · Chờ xe ${c.waitPct}% (${c.waitEvents} nhịp)` : '';
      rows = r.craneIntervals.filter(x => x.craneId === id); chip = initialChip || 'ACTIVE'; thresholdP90 = c?.cycleStats?.p90 ?? null; filenameTag = `Nhip_Cau_${id}`;
    } else if (kind === 'KPI_HARD_POSITIONS' || kind === 'CRANE_HARD_POSITIONS') {
      mode = 'HARD_POSITIONS';
      const isOne = kind === 'CRANE_HARD_POSITIONS' && id;
      title = isOne ? `🎯 Cont Vị trí khó — Cẩu ${id}` : `🎯 Cont Vị trí khó (Row ≥${OPS_BENCHMARKS.HARD_ROW_FROM} / Boong ≥T${OPS_BENCHMARKS.HARD_DECK_TIER_MIN}) — ${r.vesselName}`;
      rows = isOne ? (r.hardPositions || []).filter(x => x.craneId === id) : (r.hardPositions || []);
      sub = `Tổng ${rows.length} cont · Row sông: ${rows.filter(x => x.isHardRow).length} · Boong cao: ${rows.filter(x => x.isHardDeck).length} · ĐM Nhập ${OPS_BENCHMARKS.HARD_IMP_MIN}p / Xuất ${OPS_BENCHMARKS.HARD_EXP_MIN}p`;
      chip = initialChip || 'ALL'; filenameTag = isOne ? `Vi_Tri_Kho_${id}` : 'Vi_Tri_Kho_Toan_Tau';
    } else if (kind === 'KPI_STOP_EVENTS' || kind === 'CRANE_STOPS') {
      mode = 'STOP_EVENTS';
      const isOne = kind === 'CRANE_STOPS' && id;
      title = isOne ? `⏸️ Nhịp dừng & Nhường QC 25m — Cẩu ${id}` : `⏸️ Nhịp dừng giải trình & Nhường QC 25m — ${r.vesselName}`;
      rows = isOne ? (r.stopEvents || []).filter(x => x.craneId === id) : (r.stopEvents || []);
      const nq = rows.filter(x => ['NHƯỜNG_QC_RÀ','NHƯỜNG_CHÂN_CẨU','NHƯỜNG_CHÂN_25M','NHƯỜNG_CHÂN_TK','NHƯỜNG_KẸP_2_ĐẦU'].includes(x.kind)).length;
      sub = `Tổng ${rows.length} sự kiện · Nhường chân cẩu: ${nq} (0p chờ xe) · Đã tách khỏi chờ xe & NS thực làm`;
      chip = initialChip || 'ALL'; filenameTag = isOne ? `Nhip_Dung_${id}` : 'Nhip_Dung_Toan_Tau';
    }

    let currentFiltered = [];
    function drawPopup() {
      const q = search.trim().toUpperCase();
      let chips = [];
      let tblHtml = '';
      if (mode === 'SHIPSIDE_DETAIL') {
        const ySumPack = _summarizeShipsideGw(rows, f.craneWaitMin || 0);
        const wOnlyCnt = rows.filter(x => (Number(x.waitMin) || 0) > 0).length;
        chips = [
          { k: 'ALL', l: `Tất cả Shipside (${rows.length})` },
          { k: 'WAIT_ONLY', l: `⏱️ Có chờ cẩu (${wOnlyCnt})` },
          ...ySumPack.byYard.map(y => ({ k: `YARD:${y.yard}`, l: `📍 ${y.yard} (${y.cnt})` }))
        ];
        currentFiltered = rows.filter(x => {
          if (chip === 'WAIT_ONLY' && !(Number(x.waitMin) > 0)) return false;
          if (chip && chip.startsWith('YARD:') && x.yardSource !== chip.slice(5)) return false;
          if (q && ![x.cntr, x.yardSource, x.yardPos, x.listSource, x.craneId, x.pos, x.outPlan].some(v => String(v || '').toUpperCase().includes(q))) return false;
          return true;
        });
        const ySummaryHtml = ySumPack.byYard.length ? `
          <div style="margin-bottom:10px;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;">
            <div style="padding:6px 10px;background:rgba(2,132,199,0.08);font-size:11px;font-weight:800;color:#0284c7;">📊 1. Tổng hợp Container Shipside &amp; Chờ cẩu theo từng Bãi ngoài (so khớp List Tentative / Final)</div>
            <table class="vog-tbl"><thead><tr><th>Bãi ngoài (Khớp List)</th><th class="vog-num">Số cont SS</th><th class="vog-num">% tổng SS</th><th class="vog-num">Nhịp chờ</th><th class="vog-num">Tổng phút chờ</th><th class="vog-num">% tổng chờ SS</th><th class="vog-num">TB chờ/cont</th></tr></thead><tbody>${
              ySumPack.byYard.map(y => `<tr><td><b>📍 ${escHtml(y.yard)}</b></td><td class="vog-num"><b>${y.cnt}</b></td><td class="vog-num">${y.pctOfSs}%</td><td class="vog-num">${y.waitEvents}</td><td class="vog-num" style="font-weight:800;color:${y.waitMin > 0 ? '#d97706' : '#64748b'};">${y.waitMin}p</td><td class="vog-num">${y.pctOfSsWait}%</td><td class="vog-num">${y.avgWaitPerCont}p</td></tr>`).join('')
            }</tbody></table>
          </div>` : '';
        tblHtml = ySummaryHtml + `<table class="vog-tbl"><thead><tr><th>#</th><th>Container</th><th>Cỡ</th><th>Bãi ngoài (Khớp List)</th><th>Vị trí List</th><th>Nguồn</th><th>Cẩu</th><th>Vị trí tàu</th><th>Giờ HT</th><th class="vog-num">Nhịp (p)</th><th class="vog-num">Chờ (p)</th><th>Phương án ra</th></tr></thead><tbody>${
          currentFiltered.map((x, idx) => `<tr><td>${idx + 1}</td><td style="font-family:monospace;font-weight:800;">${escHtml(x.cntr)}</td><td>${escHtml(x.size)}</td><td><span class="vog-pill ${x.yardSource === 'Chưa khớp List' ? '' : 'warn'}">${escHtml(x.yardSource)}</span></td><td style="font-family:monospace;">${escHtml(x.yardPos)}</td><td>${escHtml(x.listSource)}</td><td><b>${escHtml(x.craneId)}</b></td><td style="font-family:monospace;">${escHtml(x.pos)}</td><td style="font-family:monospace;">${x.ts ? fmtClock(x.ts) : escHtml(x.doneAt)}</td><td class="vog-num">${x.gapMin != null ? x.gapMin + 'p' : '—'}</td><td class="vog-num" style="font-weight:900;color:${x.waitMin > 0 ? '#dc2626' : '#64748b'};">${x.waitMin > 0 ? x.waitMin + 'p' : '0'}</td><td>${escHtml(x.outPlan)}</td></tr>`).join('') || '<tr><td colspan="12" style="text-align:center;color:#64748b;">Không có container Xuất Shipside nào khớp bộ lọc.</td></tr>'
        }</tbody></table>`;
      } else if (mode === 'TRUCK_CYCLES') {
        chips = [
          { k: 'VALID', l: `Hợp lệ (${rows.filter(x => x.isValid).length})` },
          { k: 'IMP_ONLY', l: `📥 Nhập (${rows.filter(x => x.isValid && x.curIo !== 'EXP').length})` },
          { k: 'EXP_ONLY', l: `📤 Xuất (${rows.filter(x => x.isValid && x.curIo === 'EXP').length})` },
          ...(thresholdP90 !== null ? [{ k: 'GE_P90', l: `≥ P90 (${thresholdP90}p)` }] : []),
          { k: 'SLOW20', l: `>${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p (${rows.filter(x => x.isSlow).length})` },
          { k: 'OVER15', l: `Vượt SLA (${rows.filter(x => x.isOver15).length})` },
          { k: 'DUAL', l: `Dual (${rows.filter(x => x.isDual).length})` },
          { k: 'TWIN20', l: `🔗 Kẹp đôi 2×20' (${rows.filter(x => x.isTwin20).length})` },
          { k: 'NOISE', l: `Nhiễu/Nghỉ (${rows.filter(x => !x.isValid && !x.isTwin20).length})` },
          { k: 'ALL', l: `Tất cả (${rows.length})` }
        ];
        currentFiltered = rows.filter(x => {
          if (chip === 'VALID' && !x.isValid) return false;
          if (chip === 'IMP_ONLY' && !(x.isValid && x.curIo !== 'EXP')) return false;
          if (chip === 'EXP_ONLY' && !(x.isValid && x.curIo === 'EXP')) return false;
          if (chip === 'GE_P90' && !(x.isValid && thresholdP90 !== null && x.diffMin >= thresholdP90)) return false;
          if (chip === 'SLOW20' && !x.isSlow) return false;
          if (chip === 'OVER15' && !x.isOver15) return false;
          if (chip === 'DUAL' && !x.isDual) return false;
          if (chip === 'TWIN20' && !x.isTwin20) return false;
          if (chip === 'NOISE' && (x.isValid || x.isTwin20)) return false;
          if (q && ![x.truckId, x.cntr, x.prevCntr, x.curCrane, x.prevCrane, x.pos].some(v => String(v || '').toUpperCase().includes(q))) return false;
          return true;
        });
        if (chip === 'GE_P90' || chip === 'SLOW20' || chip === 'OVER15') currentFiltered = [...currentFiltered].sort((a, b) => b.diffMin - a.diffMin);
        tblHtml = `<table class="vog-tbl"><thead><tr><th>#</th><th>Mã Xe</th><th>Số Container</th><th>Vị trí</th><th>Cẩu</th><th>Hướng</th><th>Giờ trước → Hoàn tất</th><th class="vog-num">Vòng (p)</th><th>Loại</th></tr></thead><tbody>${
          currentFiltered.map((x, i) => `<tr><td>${i + 1}</td><td><b>${escHtml(x.truckId)}</b></td><td><b>${escHtml(x.cntr)}</b>${x.size ? ` <small style="color:#64748b;">(${escHtml(x.size)})</small>` : ''}</td><td>${escHtml(x.pos)}</td><td>${escHtml(x.prevCrane)} → <b>${escHtml(x.curCrane)}</b></td><td>${x.prevIo}→${x.curIo}</td><td>${fmtClockVn(x.prevTs)} → <b>${fmtClockVn(x.curTs)}</b></td><td class="vog-num" style="font-weight:900;color:${x.isSlow ? '#dc2626' : 'inherit'};">${x.diffMin}p</td><td><span class="vog-pill ${x.isTwin20 ? 'dual' : (x.isSlow ? 'slow' : (x.isValid ? 'ok' : 'warn'))}">${escHtml(x.kind)}</span></td></tr>`).join('') || '<tr><td colspan="9" style="text-align:center;color:#64748b;">Không có dòng khớp.</td></tr>'
        }</tbody></table>`;
      } else if (mode === 'CRANE_INTERVALS') {
        chips = [
          { k: 'ACTIVE', l: `Hoạt động ≤${OPS_BENCHMARKS.MAX_TRUCK_WAIT_GAP_MIN}p (${rows.filter(x => x.isActiveGap).length})` },
          { k: 'WAIT', l: `Tổng chờ xe (${rows.filter(x => x.isSlow).length})` },
          { k: 'WAIT_CY', l: `🏠 CY (${rows.filter(x => x.isSlow && x.waitCategory === 'WAIT_CY').length})` },
          { k: 'WAIT_SS', l: `🚚 Ngoài (${rows.filter(x => x.isSlow && x.waitCategory === 'WAIT_SHIPSIDE').length})` },
          { k: 'WAIT_IO', l: `⇄ N↔X (${rows.filter(x => x.isSlow && x.waitCategory === 'WAIT_IO_SWITCH').length})` },
          { k: 'WAIT_MIX', l: `🔀 Xen kẽ (${rows.filter(x => x.isSlow && x.waitCategory === 'WAIT_MIXED').length})` },
          { k: 'WAIT_IMP', l: `📥 Chờ Nhập (${rows.filter(x => x.isSlow && x.ioTag !== 'EXP').length})` },
          { k: 'WAIT_EXP', l: `📤 Chờ Xuất (${rows.filter(x => x.isSlow && x.ioTag === 'EXP').length})` },
          ...(thresholdP90 !== null ? [{ k: 'GE_P90', l: `≥ P90 (${thresholdP90}p)` }] : []),
          { k: 'LONG', l: `Dừng/Chuyển hầm (${rows.filter(x => x.isLongStop).length})` },
          { k: 'ALL', l: `Tất cả (${rows.length})` }
        ];
        currentFiltered = rows.filter(x => {
          if (chip === 'ACTIVE' && !x.isActiveGap) return false;
          if (chip === 'WAIT' && !x.isSlow) return false;
          if (chip === 'WAIT_CY' && !(x.isSlow && x.waitCategory === 'WAIT_CY')) return false;
          if (chip === 'WAIT_SS' && !(x.isSlow && x.waitCategory === 'WAIT_SHIPSIDE')) return false;
          if (chip === 'WAIT_IO' && !(x.isSlow && x.waitCategory === 'WAIT_IO_SWITCH')) return false;
          if (chip === 'WAIT_MIX' && !(x.isSlow && x.waitCategory === 'WAIT_MIXED')) return false;
          if (chip === 'WAIT_IMP' && !(x.isSlow && x.ioTag !== 'EXP')) return false;
          if (chip === 'WAIT_EXP' && !(x.isSlow && x.ioTag === 'EXP')) return false;
          if (chip === 'GE_P90' && !(x.isActiveGap && thresholdP90 !== null && x.gapMin >= thresholdP90)) return false;
          if (chip === 'LONG' && !x.isLongStop) return false;
          if (q && ![x.craneId, x.cntr, x.prevCntr, x.truckId, x.pos].some(v => String(v || '').toUpperCase().includes(q))) return false;
          return true;
        });
        if (chip === 'WAIT' || chip === 'GE_P90' || chip === 'LONG') currentFiltered = [...currentFiltered].sort((a, b) => b.gapMin - a.gapMin);
        tblHtml = `<table class="vog-tbl"><thead><tr><th>#</th><th>Cẩu</th><th>Số Container</th><th>Vị trí</th><th>Xe kéo</th><th>Giờ trước → Hoàn tất</th><th class="vog-num">Gap (p)</th><th class="vog-num">Chờ dư</th><th>Loại</th></tr></thead><tbody>${
          currentFiltered.map((x, i) => `<tr><td>${i + 1}</td><td><b>${escHtml(x.craneId)}</b></td><td><b>${escHtml(x.cntr)}</b> (${x.ioTag})</td><td>${escHtml(x.pos)}</td><td><b>${escHtml(x.truckId)}</b></td><td>${fmtClockVn(x.prevTs)} → <b>${fmtClockVn(x.curTs)}</b></td><td class="vog-num" style="font-weight:900;color:${x.isSlow ? '#dc2626' : 'inherit'};">${x.gapMin}p</td><td class="vog-num">${x.waitExcessMin > 0 ? `+${x.waitExcessMin}p` : '0'}</td><td><span class="vog-pill ${x.isSlow ? 'warn' : 'ok'}">${escHtml(x.kind)}</span></td></tr>`).join('') || '<tr><td colspan="9" style="text-align:center;color:#64748b;">Không có dòng khớp.</td></tr>'
        }</tbody></table>`;
      } else if (mode === 'HARD_POSITIONS') {
        chips = [
          { k: 'ALL', l: `Tất cả (${rows.length})` },
          { k: 'ROW', l: `Row ≥${OPS_BENCHMARKS.HARD_ROW_FROM} (${rows.filter(x => x.isHardRow).length})` },
          { k: 'DECK', l: `Boong ≥T${OPS_BENCHMARKS.HARD_DECK_TIER_MIN} (${rows.filter(x => x.isHardDeck).length})` },
          { k: 'SHARED', l: `Rà hộ TK/QC thấp (${rows.filter(x => x.isSharedSweepBay).length})` }
        ];
        currentFiltered = rows.filter(x => {
          if (chip === 'ROW' && !x.isHardRow) return false;
          if (chip === 'DECK' && !x.isHardDeck) return false;
          if (chip === 'SHARED' && !x.isSharedSweepBay) return false;
          if (q && ![x.cntr, x.craneId, x.truckId, x.pos, x.hardLabel].some(v => String(v || '').toUpperCase().includes(q))) return false;
          return true;
        });
        tblHtml = `<table class="vog-tbl"><thead><tr><th>#</th><th>Số Container</th><th>Hướng</th><th>Cẩu</th><th>Vị trí</th><th>Phân loại khó</th><th class="vog-num">ĐM (p)</th><th class="vog-num">Thực tế</th><th>Hoàn tất</th><th>Giải thích</th></tr></thead><tbody>${
          currentFiltered.map((x, i) => `<tr><td>${i + 1}</td><td><b>${escHtml(x.cntr)}</b> (${escHtml(x.size)})</td><td>${x.ioTag}</td><td><b>${escHtml(x.craneId)}</b></td><td><b>${escHtml(x.pos)}</b></td><td><span class="vog-pill dual">${escHtml(x.hardLabel)}</span></td><td class="vog-num">${x.allowMin}p</td><td class="vog-num"><b>${fmtVal(x.actualGapMin, 'p')}</b></td><td>${x.ts ? fmtClockVn(x.ts) : escHtml(x.doneAt)}</td><td style="white-space:normal;min-width:180px;">${escHtml(x.reasonText)}</td></tr>`).join('') || '<tr><td colspan="10" style="text-align:center;color:#64748b;">Không có cont vị trí khó khớp.</td></tr>'
        }</tbody></table>`;
      } else if (mode === 'STOP_EVENTS') {
        const isYldG = k => ['NHƯỜNG_QC_RÀ','NHƯỜNG_CHÂN_CẨU','NHƯỜNG_CHÂN_25M','NHƯỜNG_CHÂN_TK','NHƯỜNG_KẸP_2_ĐẦU'].includes(k);
        const nqCnt = rows.filter(x => isYldG(x.kind)).length;
        chips = [
          { k: 'ALL', l: `Tất cả (${rows.length})` },
          { k: 'NGHI_HH', l: `🔧 Nghi hư hỏng (${rows.filter(x => x.kind === 'NGHI_HƯ_HỎNG').length})` },
          { k: 'CHO_RA', l: `🤝 Chờ rà+Nắp (${rows.filter(x => x.kind === 'CHỜ_RÀ_VÀ_NẮP_HẦM').length})` },
          { k: 'NHUONG_QC', l: `🏗️ Nhường chân (${nqCnt})` },
          { k: 'CHUYEN', l: `🔄 Chuyển hầm/Nắp (${rows.filter(x => x.kind === 'CHUYỂN_HẦM' || x.kind === 'ĐÓNG_MỞ_NẮP_HẦM').length})` },
          { k: 'VESSEL', l: `🚢 Tàu nghỉ (${rows.filter(x => x.kind === 'TÀU_NGHỈ').length})` },
          { k: 'DUNG', l: `⏹️ Dừng máng (${rows.filter(x => x.kind === 'DỪNG_MÁNG_NGHỈ').length})` }
        ];
        currentFiltered = rows.filter(x => {
          if (chip === 'NGHI_HH' && x.kind !== 'NGHI_HƯ_HỎNG') return false;
          if (chip === 'CHO_RA' && x.kind !== 'CHỜ_RÀ_VÀ_NẮP_HẦM') return false;
          if (chip === 'NHUONG_QC' && !isYldG(x.kind)) return false;
          if (chip === 'VESSEL' && x.kind !== 'TÀU_NGHỈ') return false;
          if (chip === 'CHUYEN' && x.kind !== 'CHUYỂN_HẦM' && x.kind !== 'ĐÓNG_MỞ_NẮP_HẦM') return false;
          if (chip === 'DUNG' && x.kind !== 'DỪNG_MÁNG_NGHỈ') return false;
          if (q && ![x.craneId, x.kind, x.prevCntr, x.curCntr, x.reason].some(v => String(v || '').toUpperCase().includes(q))) return false;
          return true;
        });
        tblHtml = `<table class="vog-tbl"><thead><tr><th>#</th><th>Cẩu</th><th>Loại dừng</th><th>Bắt đầu → Kết thúc</th><th class="vog-num">Thời lượng</th><th>Vị trí trước → sau</th><th>Giải trình</th></tr></thead><tbody>${
          currentFiltered.map((x, i) => `<tr><td>${i + 1}</td><td><b>${escHtml(x.craneId)}</b></td><td><span class="vog-pill ${['NHƯỜNG_QC_RÀ','NHƯỜNG_CHÂN_CẨU','NHƯỜNG_CHÂN_25M','NHƯỜNG_CHÂN_TK','NHƯỜNG_KẸP_2_ĐẦU'].includes(x.kind) ? 'dual' : 'warn'}">${escHtml(x.kind)}</span></td><td>${fmtClockVn(x.startTs)} → <b>${fmtClockVn(x.endTs)}</b></td><td class="vog-num" style="font-weight:900;">${x.durationMin}p</td><td>${escHtml(x.prevPos)} → ${escHtml(x.curPos)}</td><td style="white-space:normal;min-width:220px;">${escHtml(x.reason)}</td></tr>`).join('') || '<tr><td colspan="7" style="text-align:center;color:#64748b;">Không có nhịp dừng khớp.</td></tr>'
        }</tbody></table>`;
      } else {
        chips = [
          { k: 'ALL', l: `Tất cả (${rows.length})` },
          { k: 'IMP', l: `Nhập (${rows.filter(x => x.ioTag === 'IMP').length})` },
          { k: 'EXP', l: `Xuất (${rows.filter(x => x.ioTag === 'EXP').length})` }
        ];
        currentFiltered = rows.filter(x => {
          if (chip === 'IMP' && x.ioTag !== 'IMP') return false;
          if (chip === 'EXP' && x.ioTag !== 'EXP') return false;
          if (q && ![x.cntr, x.craneId, x.truckId, x.pos, x.size].some(v => String(v || '').toUpperCase().includes(q))) return false;
          return true;
        });
        tblHtml = `<table class="vog-tbl"><thead><tr><th>#</th><th>Số Container</th><th>Cỡ</th><th>Hướng</th><th>Vị trí</th><th>Cẩu</th><th>Xe kéo</th><th>Thời gian hoàn tất</th><th class="vog-num">Nhịp cẩu</th><th class="vog-num">Vòng xe</th></tr></thead><tbody>${
          currentFiltered.map((x, i) => `<tr><td>${i + 1}</td><td><b>${escHtml(x.cntr)}</b></td><td>${escHtml(x.size)}</td><td>${x.ioTag}</td><td>${escHtml(x.pos)}</td><td><b>${escHtml(x.craneId)}</b></td><td><b>${escHtml(x.truckId)}</b></td><td><b>${x.ts ? fmtClockVn(x.ts) : escHtml(x.doneAt)}</b></td><td class="vog-num">${fmtVal(x.prevCraneGapMin, 'p')}</td><td class="vog-num">${fmtVal(x.prevTruckDiffMin, 'p')}</td></tr>`).join('') || '<tr><td colspan="10" style="text-align:center;color:#64748b;">Không có container khớp.</td></tr>'
        }</tbody></table>`;
      }

      shade.innerHTML = `<div class="vog-modal vog-wrap">
        <div class="vog-modal-head">
          <div><h3 style="margin:0;font-size:14.5px;">${escHtml(title)}</h3><div style="font-size:11px;color:#64748b;margin-top:2px;">${escHtml(sub)}</div></div>
          <div style="display:flex;gap:6px;">
            <button type="button" class="vog-btn success" id="vogPopExportBtn">📥 Xuất Excel nhóm này</button>
            <button type="button" class="vog-btn" id="vogPopCloseBtn">✕ Đóng</button>
          </div>
        </div>
        <div class="vog-bar" style="justify-content:space-between;">
          <div class="vog-bar" style="margin:0;" id="vogPopChips">${chips.map(c => `<button type="button" class="vog-btn ${chip === c.k ? 'active' : ''}" data-chip="${c.k}">${c.l}</button>`).join('')}</div>
          <input id="vogPopSearch" class="vog-inp" type="search" value="${escHtml(search)}" placeholder="🔎 Tìm cont, xe, cẩu..." style="width:190px;">
        </div>
        <div class="vog-tbl-wrap" style="max-height:60vh;">${tblHtml}</div>
      </div>`;

      shade.querySelector('#vogPopCloseBtn').onclick = () => shade.classList.remove('open');
      shade.querySelectorAll('#vogPopChips button').forEach(btn => {
        btn.onclick = () => { chip = btn.dataset.chip; drawPopup(); };
      });
      const sInp = shade.querySelector('#vogPopSearch');
      let _popSearchT = null;
      sInp.oninput = () => {
        search = sInp.value;
        clearTimeout(_popSearchT);
        _popSearchT = setTimeout(() => {
          drawPopup();
          const ni = shade.querySelector('#vogPopSearch');
          if (ni) { ni.focus(); ni.setSelectionRange(ni.value.length, ni.value.length); }
        }, 160);
      };
      shade.querySelector('#vogPopExportBtn').onclick = async () => {
        if (!currentFiltered.length) return;
        const XLSX = await ensureXlsxLib();
        if (mode === 'SHIPSIDE_DETAIL') {
          const ySumX = _summarizeShipsideGw(currentFiltered, f.craneWaitMin || 0);
          const sYards = ySumX.byYard.map((y, idx) => ({
            STT: idx + 1, 'Bãi ngoài (Khớp List)': y.yard, 'Số cont Shipside': y.cnt,
            '% tổng Shipside': y.pctOfSs, 'Nhịp chờ cẩu': y.waitEvents,
            'Tổng phút chờ cẩu': y.waitMin, '% tổng chờ Shipside': y.pctOfSsWait, 'TB chờ/cont (p)': y.avgWaitPerCont
          }));
          const sConts = currentFiltered.map((x, idx) => ({
            STT: idx + 1, 'Số Container': x.cntr, 'Cỡ': x.size,
            'Bãi ngoài (Khớp List)': x.yardSource, 'Vị trí trên List': x.yardPos, 'Nguồn List': x.listSource,
            'Cẩu bờ': x.craneId, 'Vị trí tàu': x.pos,
            'Giờ hoàn tất': x.ts ? fmtClock(x.ts) : (x.doneAt || ''),
            'Nhịp cẩu (p)': x.gapMin ?? '', 'Chờ cẩu (p)': x.waitMin || 0, 'Phương án ra': x.outPlan || ''
          }));
          const wbS = XLSX.utils.book_new();
          XLSX.utils.book_append_sheet(wbS, autoFitSheet(XLSX.utils.json_to_sheet(sYards.length ? sYards : [{ 'Thông báo': 'Trống' }]), sYards), 'TongHop_Theo_BaiNgoai');
          XLSX.utils.book_append_sheet(wbS, autoFitSheet(XLSX.utils.json_to_sheet(sConts), sConts), 'ChiTiet_Cont_Shipside');
          XLSX.writeFile(wbS, `${filenameTag}_${new Date().toISOString().slice(0, 10)}.xlsx`);
          return;
        }
        const outRows = currentFiltered.map((x, idx) => {
          if (mode === 'TRUCK_CYCLES') return { STT: idx + 1, 'Mã Xe': x.truckId, 'Số Container': x.cntr, 'Cỡ': x.size || '', 'Cont trước': x.prevCntr || '', 'Cỡ trước': x.prevSize || '', 'Vị trí': x.pos, 'Cẩu trước': x.prevCrane, 'Cẩu sau': x.curCrane, 'Giờ trước': fmtClockVn(x.prevTs), 'Giờ hoàn tất': fmtClockVn(x.curTs), 'Vòng (p)': x.diffMin, 'Kẹp đôi 2x20': x.isTwin20 ? 'CÓ' : '', 'Loại': x.kind };
          if (mode === 'CRANE_INTERVALS') return { STT: idx + 1, 'Cẩu': x.craneId, 'Số Container': x.cntr, 'Vị trí': x.pos, 'Xe kéo': x.truckId, 'Giờ trước': fmtClockVn(x.prevTs), 'Giờ hoàn tất': fmtClockVn(x.curTs), 'Gap (p)': x.gapMin, 'Chờ dư (p)': x.waitExcessMin, 'Loại': x.kind };
          if (mode === 'HARD_POSITIONS') return { STT: idx + 1, 'Số Container': x.cntr, 'Cỡ': x.size, 'Hướng': x.ioTag, 'Cẩu': x.craneId, 'Vị trí': x.pos, 'Phân loại khó': x.hardLabel, 'ĐM (p)': x.allowMin, 'Thực tế (p)': x.actualGapMin ?? '', 'Giờ hoàn tất': x.ts ? fmtClockVn(x.ts) : x.doneAt, 'Giải thích': x.reasonText };
          if (mode === 'STOP_EVENTS') return { STT: idx + 1, 'Cẩu': x.craneId, 'Loại dừng': x.kind, 'Bắt đầu': fmtClockVn(x.startTs), 'Kết thúc': fmtClockVn(x.endTs), 'Thời lượng (p)': x.durationMin, 'Vị trí trước': x.prevPos, 'Vị trí sau': x.curPos, 'Giải trình': x.reason };
          return { STT: idx + 1, 'Số Container': x.cntr, 'Cỡ': x.size, 'Hướng': x.ioTag, 'Vị trí': x.pos, 'Cẩu': x.craneId, 'Xe kéo': x.truckId, 'Giờ hoàn tất': x.ts ? fmtClockVn(x.ts) : x.doneAt, 'Nhịp cẩu (p)': x.prevCraneGapMin ?? '', 'Vòng xe (p)': x.prevTruckDiffMin ?? '' };
        });
        const wb = XLSX.utils.book_new();
        XLSX.utils.book_append_sheet(wb, autoFitSheet(XLSX.utils.json_to_sheet(outRows), outRows), 'Chi_Tiet');
        XLSX.writeFile(wb, `${filenameTag}_${new Date().toISOString().slice(0, 10)}.xlsx`);
      };
    }

    drawPopup();
    shade.classList.add('open');
  }

  function renderAnalyticsWidgetInto(containerEl, report, opts) {
    ensureGatewayUiStyles();
    const el = typeof containerEl === 'string' ? document.getElementById(containerEl) : containerEl;
    if (!el || !report) return;
    const stateUi = { tab: (opts && opts.defaultTab) || 'trucks', search: '', craneFilter: 'ALL', logSub: 'TRUCK' };
    const f = report.fleet;

    function draw() {
      const waitCls = f.craneWaitPct >= 28 ? 'k-red' : (f.craneWaitPct >= 15 ? 'k-amber' : 'k-green');
      const truckCls = (f.truckCycle.p90 || 0) > 22 ? 'k-red' : ((f.truckCycle.p90 || 0) > 16 ? 'k-amber' : 'k-green');
      const slaCls = f.truckSla15Pct === null ? '' : (f.truckSla15Pct >= 75 ? 'k-green' : (f.truckSla15Pct >= 55 ? 'k-amber' : 'k-red'));
      const q = stateUi.search.trim().toUpperCase();

      let bodyHtml = '';
      if (stateUi.tab === 'trucks') {
        const list = (report.trucks || []).filter(t => {
          if (q && !t.truckId.includes(q) && !t.cranesServed.some(c => c.includes(q))) return false;
          if (stateUi.craneFilter !== 'ALL' && !t.cranesServed.includes(stateUi.craneFilter)) return false;
          return true;
        }).sort((a, b) => (b.cycleStats.p90 || 0) - (a.cycleStats.p90 || 0));
        bodyHtml = `<table class="vog-tbl"><thead><tr><th>Mã Xe</th><th>Cẩu</th><th class="vog-num">Chuyến</th><th class="vog-num">Chuyến/h</th><th class="vog-num">Mẫu</th><th class="vog-num">Avg</th><th class="vog-num">Min</th><th class="vog-num">Med (P50)</th><th class="vog-num">P90</th><th class="vog-num">P95</th><th class="vog-num">Max</th><th class="vog-num">CV%</th><th class="vog-num">P90/Med</th><th class="vog-num">${OPS_BENCHMARKS.getSlaShortLabel()}</th><th class="vog-num">&gt;${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p</th><th class="vog-num">Dual</th><th>Đánh giá</th></tr></thead><tbody>${
          list.map(t => `<tr>
            <td><span class="vog-click" data-act="TRUCK_JOBS" data-id="${escHtml(t.truckId)}" style="font-weight:900;">${escHtml(t.truckId)}</span></td>
            <td>${escHtml(t.primaryCrane)}${t.cranesServed.length > 1 ? ` +${t.cranesServed.length - 1}` : ''}</td>
            <td class="vog-num"><span class="vog-click" data-act="TRUCK_JOBS" data-id="${escHtml(t.truckId)}"><b>${t.trips}</b> (${t.impTrips}N/${t.expTrips}X)</span></td>
            <td class="vog-num">${fmtVal(t.tripsPerHr)}</td>
            <td class="vog-num">${t.cycleStats.n}</td>
            <td class="vog-num">${fmtVal(t.cycleStats.avg)}</td>
            <td class="vog-num">${fmtVal(t.cycleStats.min)}</td>
            <td class="vog-num" style="font-weight:900;color:#059669;"><span class="vog-click" data-act="TRUCK_CYCLES" data-id="${escHtml(t.truckId)}" data-chip="VALID">${fmtVal(t.cycleStats.med)}</span></td>
            <td class="vog-num" style="font-weight:900;color:#dc2626;"><span class="vog-click" data-act="TRUCK_CYCLES" data-id="${escHtml(t.truckId)}" data-chip="GE_P90">${fmtVal(t.cycleStats.p90)}</span></td>
            <td class="vog-num">${fmtVal(t.cycleStats.p95)}</td>
            <td class="vog-num">${fmtVal(t.cycleStats.max)}</td>
            <td class="vog-num">${fmtVal(t.cycleStats.cvPct, '%')}</td>
            <td class="vog-num">${fmtVal(t.p90ToMed, '×')}</td>
            <td class="vog-num"><span class="vog-click" data-act="TRUCK_CYCLES" data-id="${escHtml(t.truckId)}" data-chip="OVER15">${fmtVal(t.sla15Pct, '%')}</span></td>
            <td class="vog-num">${t.slow20 ? `<span class="vog-click" data-act="TRUCK_CYCLES" data-id="${escHtml(t.truckId)}" data-chip="SLOW20" style="color:#dc2626;font-weight:800;">${t.slow20}</span>` : '0'}</td>
            <td class="vog-num">${t.dualCnt ? `${t.dualCnt} (${t.dualPct}%)` : '0'}</td>
            <td><span class="vog-pill ${t.ratingKey}">${escHtml(t.rating)}</span></td>
          </tr>`).join('') || '<tr><td colspan="17" style="text-align:center;color:#64748b;">Chưa có dữ liệu đầu kéo.</td></tr>'
        }</tbody></table>`;
      } else if (stateUi.tab === 'cranes') {
        const list = (report.cranes || []).filter(c => !q || c.craneId.includes(q)).sort((a, b) => b.waitPct - a.waitPct);
        bodyHtml = `<table class="vog-tbl"><thead><tr><th>Thiết bị</th><th class="vog-num">Tổng C</th><th class="vog-num">Gross mv/h</th><th class="vog-num">Net mv/h</th><th class="vog-num">60p</th><th class="vog-num">Avg</th><th class="vog-num">Med (P50)</th><th class="vog-num">P90</th><th class="vog-num">P95</th><th class="vog-num">CV%</th><th class="vog-num">Chờ xe %</th><th class="vog-num">Wait Med/P90</th><th class="vog-num">Dừng &gt;${OPS_BENCHMARKS.MAX_TRUCK_WAIT_GAP_MIN}p</th><th class="vog-num">Số xe</th><th>Đánh giá</th></tr></thead><tbody>${
          list.map(c => `<tr>
            <td><span class="vog-click" data-act="CRANE_JOBS" data-id="${escHtml(c.craneId)}" style="font-weight:900;">${escHtml(c.craneId)}</span></td>
            <td class="vog-num"><span class="vog-click" data-act="CRANE_JOBS" data-id="${escHtml(c.craneId)}"><b>${c.moves}</b> (${c.impMoves}N/${c.expMoves}X)</span></td>
            <td class="vog-num" style="font-weight:800;color:#0284c7;">${c.grossMph}</td>
            <td class="vog-num" style="font-weight:800;color:#7c3aed;">${c.netMph}</td>
            <td class="vog-num">${c.last60mMoves}</td>
            <td class="vog-num">${fmtVal(c.cycleStats.avg, 'p')}</td>
            <td class="vog-num" style="font-weight:900;color:#059669;"><span class="vog-click" data-act="CRANE_INTERVALS" data-id="${escHtml(c.craneId)}" data-chip="ACTIVE">${fmtVal(c.cycleStats.med, 'p')}</span></td>
            <td class="vog-num" style="font-weight:900;color:#dc2626;"><span class="vog-click" data-act="CRANE_INTERVALS" data-id="${escHtml(c.craneId)}" data-chip="GE_P90">${fmtVal(c.cycleStats.p90, 'p')}</span></td>
            <td class="vog-num">${fmtVal(c.cycleStats.p95, 'p')}</td>
            <td class="vog-num">${fmtVal(c.cycleStats.cvPct, '%')}</td>
            <td class="vog-num" style="font-weight:900;color:${c.waitPct >= 28 ? '#dc2626' : '#059669'};"><span class="vog-click" data-act="CRANE_INTERVALS" data-id="${escHtml(c.craneId)}" data-chip="WAIT">${c.waitPct}% (${c.waitMin}p)</span>${(c.waitImpPct != null || c.waitExpPct != null) ? `<div style="font-size:9px;color:#64748b;line-height:1.35;white-space:nowrap;"><div>📥 N: ${c.waitImpPct != null ? `${c.waitImpPct}% (${c.waitImpMin}p)` : '—'}</div><div>📤 X: ${c.waitExpPct != null ? `${c.waitExpPct}% (${c.waitExpMin}p)` : '—'}</div></div>` : ''}${(c.waitShipsideMin > 0 || c.expShipsideMoves > 0) ? `<div style="font-size:9.5px;color:#64748b;cursor:pointer;" class="vog-click" data-act="CRANE_SHIPSIDE" data-id="${escHtml(c.craneId)}" title="Bấm xem chi tiết cont Shipside của cẩu ${escHtml(c.craneId)}">CY:${c.waitCyMin ?? 0}p · SS:${c.waitShipsideMin ?? 0}p (${c.expShipsideMoves || 0}c)</div>` : ''}</td>
            <td class="vog-num">${fmtVal(c.waitMed, 'p')}/${fmtVal(c.waitP90, 'p')}</td>
            <td class="vog-num">${c.longStops ? `<span class="vog-click" data-act="CRANE_INTERVALS" data-id="${escHtml(c.craneId)}" data-chip="LONG">${c.longStops} (${c.downtimeMin}p)</span>` : '0'}</td>
            <td class="vog-num">${c.trucksCount}</td>
            <td><span class="vog-pill ${c.ratingKey}">${escHtml(c.rating)}</span></td>
          </tr>`).join('') || '<tr><td colspan="15" style="text-align:center;color:#64748b;">Chưa có dữ liệu cẩu bờ.</td></tr>'
        }</tbody></table>`;
      } else {
        const list = (stateUi.logSub === 'TRUCK' ? report.truckTrips : report.craneIntervals).filter(x => {
          if (!q) return true;
          return [x.truckId, x.craneId, x.curCrane, x.cntr, x.pos].some(v => String(v || '').toUpperCase().includes(q));
        });
        bodyHtml = stateUi.logSub === 'TRUCK'
          ? `<table class="vog-tbl"><thead><tr><th>Xe</th><th>Giờ trước → Hoàn tất</th><th class="vog-num">Vòng (p)</th><th>Cẩu</th><th>Container</th><th>Vị trí</th><th>Loại</th></tr></thead><tbody>${list.slice(0, 200).map(x => `<tr><td><b>${escHtml(x.truckId)}</b></td><td>${fmtClockVn(x.prevTs)} → <b>${fmtClockVn(x.curTs)}</b></td><td class="vog-num" style="font-weight:900;color:${x.isSlow ? '#dc2626' : 'inherit'};">${x.diffMin}p</td><td>${escHtml(x.prevCrane)}→<b>${escHtml(x.curCrane)}</b></td><td><b>${escHtml(x.cntr)}</b></td><td>${escHtml(x.pos)}</td><td><span class="vog-pill ${x.isSlow ? 'slow' : 'ok'}">${escHtml(x.kind)}</span></td></tr>`).join('')}</tbody></table>`
          : `<table class="vog-tbl"><thead><tr><th>Cẩu</th><th>Giờ trước → Hoàn tất</th><th class="vog-num">Gap (p)</th><th class="vog-num">Chờ dư</th><th>Xe</th><th>Container</th><th>Loại</th></tr></thead><tbody>${list.slice(0, 200).map(x => `<tr><td><b>${escHtml(x.craneId)}</b></td><td>${fmtClockVn(x.prevTs)} → <b>${fmtClockVn(x.curTs)}</b></td><td class="vog-num" style="font-weight:900;color:${x.isSlow ? '#dc2626' : 'inherit'};">${x.gapMin}p</td><td class="vog-num">${x.waitExcessMin > 0 ? `+${x.waitExcessMin}p` : '0'}</td><td><b>${escHtml(x.truckId)}</b></td><td><b>${escHtml(x.cntr)}</b> (${x.ioTag})</td><td><span class="vog-pill ${x.isSlow ? 'warn' : 'ok'}">${escHtml(x.kind)}</span></td></tr>`).join('')}</tbody></table>`;
      }

      el.innerHTML = `<div class="vog-wrap">
        <div class="vog-bar" style="justify-content:space-between;">
          <div style="font-weight:900;font-size:13px;">📈 ${escHtml(report.vesselName)} (${escHtml(report.berth)}) — ${f.craneCount} cẩu · ${f.truckCount} xe · ${report.totalCompleted} cont (C)</div>
          <button type="button" class="vog-btn success" data-export-all="1">📥 Xuất Excel 7 sheet (.xlsx)</button>
        </div>
        <div class="vog-kpi-grid">
          <div class="vog-kpi" data-act="KPI_CRANE_CYCLE"><small>🏗️ Nhịp Cẩu bờ (Med/P90)</small><strong>${fmtVal(f.craneCycle.med, 'p')} / ${fmtVal(f.craneCycle.p90, 'p')}</strong><div class="vog-sub">P95: ${fmtVal(f.craneCycle.p95, 'p')} · Avg: ${fmtVal(f.craneCycle.avg, 'p')} · CV ${fmtVal(f.craneCycle.cvPct, '%')}<br><b>📥 N:</b> ${fmtVal(f.craneImpCycle?.med, 'p')}/${fmtVal(f.craneImpCycle?.p90, 'p')}${f.craneImpNetMph != null ? ` (${f.craneImpNetMph})` : ''}<br><b>📤 X:</b> ${fmtVal(f.craneExpCycle?.med, 'p')}/${fmtVal(f.craneExpCycle?.p90, 'p')}${f.craneExpNetMph != null ? ` (${f.craneExpNetMph})` : ''}</div><div class="vog-hint"><span>🔍 Xem chi tiết</span><span>→</span></div></div>
          <div class="vog-kpi ${waitCls}" data-act="KPI_CRANE_WAIT"><small>⏱️ Cẩu bờ chờ xe</small><strong>${f.craneWaitPct}% (${f.craneWaitMin}p)</strong><div class="vog-sub"><b>CY:</b> ${f.craneWaitCyMin ?? f.craneWaitMin ?? 0}p (${f.craneWaitCyPct ?? f.craneWaitPct ?? 0}%) · <b>SS:</b> ${f.craneWaitShipsideMin ?? 0}p (${f.craneWaitShipsidePct ?? 0}%)<br><b>📥 N:</b> ${f.craneWaitImpPct != null ? `${f.craneWaitImpPct}%(${f.craneWaitImpMin ?? 0}p)` : '—'}<br><b>📤 X:</b> ${f.craneWaitExpPct != null ? `${f.craneWaitExpPct}%(${f.craneWaitExpMin ?? 0}p)` : '—'}</div><div class="vog-hint"><span>🔍 Xem ${f.craneWaitEvents} nhịp</span><span>→</span></div></div>
          <div class="vog-kpi ${truckCls}" data-act="KPI_TRUCK_CYCLE"><small>🚛 Vòng Đầu kéo (Med/P90)</small><strong>${fmtVal(f.truckCycle.med, 'p')} / ${fmtVal(f.truckCycle.p90, 'p')}</strong><div class="vog-sub">P95: ${fmtVal(f.truckCycle.p95, 'p')} · Avg: ${fmtVal(f.truckCycle.avg, 'p')} · Mẫu ${f.truckCycle.n}<br><b>📥 N:</b> ${fmtVal(f.truckImpCycle?.med, 'p')}/${fmtVal(f.truckImpCycle?.p90, 'p')} (${f.truckImpCycle?.n || 0})<br><b>📤 X:</b> ${fmtVal(f.truckExpCycle?.med, 'p')}/${fmtVal(f.truckExpCycle?.p90, 'p')} (${f.truckExpCycle?.n || 0})</div><div class="vog-hint"><span>🔍 Xem ${f.truckCycle.n} vòng</span><span>→</span></div></div>
          <div class="vog-kpi ${slaCls}" data-act="KPI_TRUCK_SLA"><small>🎯 ${OPS_BENCHMARKS.getSlaShortLabel()} &amp; Ổn định</small><strong>${fmtVal(f.truckSla15Pct, '%')} (CV ${fmtVal(f.truckCycle.cvPct, '%')})</strong><div class="vog-sub">&gt;${OPS_BENCHMARKS.TRUCK_SLOW_MIN}p: ${f.truckSlowOver20} · Dual: ${f.dualCycleCount} (${f.dualCyclePct}%)<br><b>📥 N:</b> ${fmtVal(f.truckSlaImpPct, '%')} (chậm:${f.truckSlowImp ?? 0})<br><b>📤 X:</b> ${fmtVal(f.truckSlaExpPct, '%')} (chậm:${f.truckSlowExp ?? 0})</div><div class="vog-hint"><span>🔍 Soi vòng chậm</span><span>→</span></div></div>
          <div class="vog-kpi ${(f.craneWaitShipsideSharePct || 0) >= 35 ? 'k-amber' : 'k-purple'}" data-act="KPI_SHIPSIDE"><small><span>🚢 Hàng Xuất Shipside (Bãi ngoài)</span></small><strong>${f.expShipsideDone ?? 0} cont (${f.expShipsidePct ?? 0}% X)</strong><div class="vog-sub">Chờ SS: <b>${f.craneWaitShipsideMin ?? 0}p</b> (${f.craneWaitShipsidePct ?? 0}% làm · <b>${f.craneWaitShipsideSharePct ?? 0}% tổng chờ</b>)${f.topShipsideYardsTxt ? ` · ${escHtml(f.topShipsideYardsTxt)}` : ''}</div><div class="vog-hint"><span>🔍 Đối chiếu List từng bãi ngoài</span><span>→</span></div></div>
          <div class="vog-kpi k-purple" data-act="KPI_FLEET_JOBS"><small>🚚 Quy mô Đội xe</small><strong>${f.truckCount} xe (${f.trucksPerCrane} xe/cẩu)</strong><div class="vog-sub">${f.truckTotalTrips} chuyến · TB ${f.avgTripsPerTruck}/xe</div><div class="vog-hint"><span>🔍 Xem ${report.totalCompleted} cont</span><span>→</span></div></div>
          <div class="vog-kpi k-purple" data-act="KPI_HARD_POSITIONS"><small>🎯 Vị trí khó (R≥${OPS_BENCHMARKS.HARD_ROW_FROM}/B≥${OPS_BENCHMARKS.HARD_DECK_TIER_MIN})</small><strong>${f.hardMoves || 0} cont (R:${f.hardRowMoves || 0}/B:${f.hardDeckMoves || 0})</strong><div class="vog-sub">NS Quy đổi: ${fmtVal(f.fairAdjMph, ' mv/h')} · Đạt ĐM: ${fmtVal(f.benchPct, '%')}</div><div class="vog-hint"><span>🔍 Soi cont khó</span><span>→</span></div></div>
          <div class="vog-kpi k-amber" data-act="KPI_STOP_EVENTS" data-chip="NHUONG_QC"><small>⏸️ Dừng &amp; Nhường QC 25m</small><strong>${f.stopEventsCount || 0} lần (Nhường: ${f.nhuongQcCnt || 0})</strong><div class="vog-sub">Tách trọn khỏi chờ xe (0p chờ xe)</div><div class="vog-hint"><span>🔍 Giải trình dừng</span><span>→</span></div></div>
        </div>
        <div class="vog-bar">
          <button type="button" class="vog-btn ${stateUi.tab === 'trucks' ? 'active' : ''}" data-tab="trucks">🚛 Xe đầu kéo (${f.truckCount})</button>
          <button type="button" class="vog-btn ${stateUi.tab === 'cranes' ? 'active' : ''}" data-tab="cranes">🏗️ Cẩu bờ (${f.craneCount})</button>
          <button type="button" class="vog-btn ${stateUi.tab === 'logs' ? 'active' : ''}" data-tab="logs">📄 Chi tiết Vòng xe &amp; Nhịp cẩu</button>
          ${stateUi.tab === 'logs' ? `<button type="button" class="vog-btn ${stateUi.logSub === 'TRUCK' ? 'primary' : ''}" data-lsub="TRUCK">Vòng xe</button><button type="button" class="vog-btn ${stateUi.logSub === 'CRANE' ? 'primary' : ''}" data-lsub="CRANE">Nhịp cẩu</button>` : ''}
          <input class="vog-inp" type="search" data-search="1" value="${escHtml(stateUi.search)}" placeholder="🔎 Tìm xe, cẩu, cont..." style="margin-left:auto;width:180px;">
        </div>
        <div class="vog-tbl-wrap">${bodyHtml}</div>
      </div>`;

      el.querySelector('[data-export-all]')?.addEventListener('click', () => exportAnalyticsExcel(report));
      el.querySelectorAll('[data-tab]').forEach(b => b.addEventListener('click', () => { stateUi.tab = b.dataset.tab; stateUi.search = ''; draw(); }));
      el.querySelectorAll('[data-lsub]').forEach(b => b.addEventListener('click', () => { stateUi.logSub = b.dataset.lsub; draw(); }));
      el.querySelectorAll('[data-act]').forEach(node => node.addEventListener('click', () => {
        openGatewayDrilldownPopup(report, node.dataset.act, node.dataset.id || '', node.dataset.chip || 'ALL');
      }));
      const sInp = el.querySelector('[data-search]');
      if (sInp) {
        let _wSearchT = null;
        sInp.addEventListener('input', () => {
          stateUi.search = sInp.value;
          clearTimeout(_wSearchT);
          _wSearchT = setTimeout(() => {
            draw();
            const ni = el.querySelector('[data-search]');
            if (ni) { ni.focus(); ni.setSelectionRange(ni.value.length, ni.value.length); }
          }, 160);
        });
      }
    }

    draw();
  }

  return {
    config: Object.assign({}, DEFAULT_CFG),

    configure(custom) {
      Object.assign(this.config, custom || {});
      return this;
    },

    getBenchmarks() {
      return OPS_BENCHMARKS.toConfigObject();
    },
    async syncBenchmarks(force, opts) {
      const cfg = Object.assign({}, this.config, opts || {});
      return await syncBenchmarksFromCloud(cfg, getHeaders(cfg), force !== false);
    },
    computeFullMetricsFromJobs,
    computeDetailedAnalyticsFromJobs,
    computeVesselProductivity(jobRows, meta) {
      return computeFullMetricsFromJobs(jobRows, meta).vessel_productivity;
    },
    renderProductivityChartSvg,
    formatDurationHm,
    exportAnalyticsExcel,
    renderAnalyticsWidgetInto,
    openDrilldownPopup: openGatewayDrilldownPopup,

    /**
     * Tải trọn bộ dữ liệu chi tiết đến từng Container, từng Vòng xe & Nhịp cẩu cho 1 tàu
     * (nhận session_id hoặc tên tàu, tự động tra session_id từ feed nếu truyền tên tàu).
     */
    async fetchDetailedAnalytics(sessionIdOrVesselName, opts) {
      const cfg = Object.assign({}, this.config, opts || {});
      const headers = getHeaders(cfg);
      await syncBenchmarksFromCloud(cfg, headers);
      const rawKey = String(sessionIdOrVesselName || '').trim();
      if (!rawKey) return null;

      let sessionId = rawKey;
      let vMeta = null;
      const forceJobs = Boolean(opts && opts.force);
      // Ưu tiên khớp metadata từ feed cache sẵn có để tận dụng cache jobs.json (mở popup tức thì 0ms)
      if (_feedCache.data && Array.isArray(_feedCache.data.vessels)) {
        const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const target = norm(rawKey);
        vMeta = _feedCache.data.vessels.find(v =>
          v.session_id === rawKey || norm(v.vessel_name) === target || norm(v.session_id).includes(target)
        ) || null;
        if (vMeta) sessionId = vMeta.session_id;
      }
      let jobs = await fetchJobsCached(sessionId, vMeta?.updated_at || '', cfg, headers, forceJobs);
      if (!jobs || !Array.isArray(jobs.rows)) {
        const feed = await this.fetchFeed(cfg);
        const norm = s => String(s || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
        const target = norm(rawKey);
        vMeta = (feed.vessels || []).find(v =>
          v.session_id === rawKey || norm(v.vessel_name) === target || norm(v.session_id).includes(target)
        );
        if (vMeta) {
          sessionId = vMeta.session_id;
          jobs = await fetchJobsCached(sessionId, vMeta.updated_at || '', cfg, headers, forceJobs);
        }
      }
      if (!jobs || !Array.isArray(jobs.rows)) return null;
      if (!vMeta) {
        vMeta = await fetchJson(storageUrl(cfg, `${sessionId}/ops_summary.json`), headers);
      }
      const isFinalized = Boolean(vMeta && (vMeta.bot_status === 'COMPLETED_100' || vMeta.is_finalized));
      let listYardMap = new Map();
      if (sessionId) {
        try {
          const [tDoc, fDoc] = await Promise.all([
            fetchJson(storageUrl(cfg, `${sessionId}/tentative.json`), headers).catch(() => null),
            fetchJson(storageUrl(cfg, `${sessionId}/final.json`), headers).catch(() => null)
          ]);
          listYardMap = _buildListYardMapGw(tDoc, fDoc);
        } catch (_) {}
      }
      const report = computeDetailedAnalyticsFromJobs(jobs.rows, {
        sessionId,
        vesselName: vMeta?.vessel_name || sessionId,
        berth: vMeta?.berth || '',
        listYardMap,
        isFinalized
      });
      report.vesselSummary = vMeta || null;
      return report;
    },

    /**
     * Nhúng trực tiếp Bảng phân tích Cẩu bờ & Xe đầu kéo (kèm Popup chi tiết cont & Xuất Excel 5 sheet)
     * vào bất kỳ thẻ <div> nào trên trang vesselcalldaily.vercel.app.
     */
    async mountAnalyticsPanel(containerElOrId, sessionIdOrVesselName, opts) {
      const el = typeof containerElOrId === 'string' ? document.getElementById(containerElOrId) : containerElOrId;
      if (!el) return null;
      el.innerHTML = '<div style="padding:14px;font-size:12px;color:#64748b;">⏳ Đang đồng bộ dữ liệu Cẩu bờ &amp; Xe vận chuyển từ hệ thống Điều hành...</div>';
      const report = await this.fetchDetailedAnalytics(sessionIdOrVesselName, opts);
      if (!report) {
        el.innerHTML = '<div style="padding:14px;font-size:12px;color:#dc2626;">⚠️ Chưa tìm thấy dữ liệu Job hoàn thành (jobs.json) của tàu này trên Cloud.</div>';
        return null;
      }
      renderAnalyticsWidgetInto(el, report, opts);
      return report;
    },

    /**
     * Mở Popup toàn màn hình phân tích Cẩu bờ & Xe vận chuyển (kèm bấm soi chi tiết từng Cont & Xuất Excel)
     * chỉ bằng 1 dòng gọi từ bất kỳ nút nào trên trang vesselcalldaily.vercel.app.
     */
    async openDrilldown(sessionIdOrVesselName, kind, id = '', initialChip = 'ALL', opts = {}) {
      const report = await this.fetchDetailedAnalytics(sessionIdOrVesselName, opts);
      if (!report) return null;
      openGatewayDrilldownPopup(report, kind || 'KPI_FLEET_JOBS', id || '', initialChip || 'ALL');
      return report;
    },

    async openAnalyticsModal(sessionIdOrVesselName, opts) {
      
      ensureGatewayUiStyles();
      let shade = document.getElementById('vog-main-analytics-shade');
      if (!shade) {
        shade = document.createElement('div');
        shade.id = 'vog-main-analytics-shade';
        shade.className = 'vog-shade';
        shade.onclick = (e) => { if (e.target === shade) shade.classList.remove('open'); };
        document.body.appendChild(shade);
      }
      const hubDash = (typeof window !== 'undefined' && window.HubKpiDashboard) || null;
      const hubPool = (hubDash && typeof hubDash.getTanVuModalVesselPool === 'function')
        ? hubDash.getTanVuModalVesselPool()
        : [...(hubDash?.lastSummary?.vesselsDetailed || []), ...(hubDash?.lastSummary?.vesselsRecentDone || []).slice(0, 8)];
      const rawPool = [...(Array.isArray(opts?.vesselsList) ? opts.vesselsList : []), ...hubPool];
      const seenSw = new Set();
      const switcherList = [];
      rawPool.forEach(v => {
        const sid = String(v?.session_id || v?.sessionId || v?.vessel_name || '').trim();
        if (!sid || seenSw.has(sid)) return;
        seenSw.add(sid);
        switcherList.push({
          session_id: sid,
          vessel_name: v.vessel_name || v.vesselName || sid,
          berth: v.berth || '',
          pct: v.pct ?? null,
          isActive: Boolean(v.isActiveNow !== undefined ? v.isActiveNow : true),
          voyage: v.voyage || '',
          callDate: v.call_date || v.callDate || ''
        });
      });
      const curKey = String(sessionIdOrVesselName || '').trim();
      if (curKey && !seenSw.has(curKey)) {
        switcherList.unshift({
          session_id: curKey,
          vessel_name: opts?.vesselName || curKey,
          berth: opts?.berth || '',
          pct: null,
          isActive: true,
          voyage: opts?.voyage || '',
          callDate: opts?.callDate || ''
        });
      }
      const initTitle = String(opts?.vesselName || sessionIdOrVesselName || '');
      const activeSw = switcherList.filter(x => x.isActive);
      const switcherHtml = switcherList.length >= 2 ? `
        <div id="vogVesselSwitcherBar" style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;width:100%;padding-top:6px;border-top:1px dashed rgba(148,163,184,0.38);">
          <span style="font-size:11px;font-weight:800;color:#64748b;text-transform:uppercase;white-space:nowrap;">Chuyển tàu (${activeSw.length} đang làm):</span>
          <div style="display:flex;gap:5px;flex-wrap:wrap;flex:1 1 auto;">
            ${activeSw.map(x => `<button type="button" class="vog-btn" data-vog-sw="${escHtml(x.session_id)}" style="${x.session_id === curKey ? 'background:#0284c7;color:#fff;border-color:#0284c7;font-weight:800;' : ''}">🚢 ${escHtml(x.vessel_name)}${x.berth ? ' · ' + escHtml(x.berth) : ''}${x.pct != null ? ` (${x.pct}%)` : ''}</button>`).join('')}
          </div>
          <select id="vogVesselSelect" class="vog-btn" style="max-width:250px;font-weight:700;">
            ${switcherList.map(x => `<option value="${escHtml(x.session_id)}" ${x.session_id === curKey ? 'selected' : ''}>${x.isActive ? '🟢 ' : '⏱ '}${escHtml(x.vessel_name)}${x.berth ? ' (' + escHtml(x.berth) + ')' : ''}${x.pct != null ? ' · ' + x.pct + '%' : ''}</option>`).join('')}
          </select>
        </div>` : '';
      const reqSeq = (this._openModalSeq = (this._openModalSeq || 0) + 1);
      shade.innerHTML = `<div class="vog-modal vog-wrap">
        <div class="vog-modal-head" style="flex-wrap:wrap;">
          <h3 id="vogMainTitle" style="margin:0;font-size:15px;">📈 Phân tích Cẩu bờ &amp; Xe vận chuyển — ${escHtml(initTitle)}</h3>
          <div style="display:flex;gap:6px;align-items:center;">
            
            <button type="button" class="vog-btn" id="vogMainClose">✕ Đóng</button>
          </div>
          ${switcherHtml}
        </div>
        <div id="vogMainBody"><div style="padding:18px;text-align:center;color:#64748b;">⏳ Đang tải số liệu chi tiết từ Cloud...</div></div>
      </div>`;
      shade.querySelector('#vogMainClose').onclick = () => shade.classList.remove('open');
      
      const switchTo = (nextSid) => {
        if (!nextSid || nextSid === curKey) return;
        const hit = switcherList.find(x => x.session_id === nextSid);
        this.openAnalyticsModal(nextSid, Object.assign({}, opts || {}, {
          vesselName: hit?.vessel_name || nextSid,
          berth: hit?.berth || '',
          voyage: hit?.voyage || '',
          callDate: hit?.callDate || '',
          vesselsList: rawPool
        }));
      };
      shade.querySelectorAll('[data-vog-sw]').forEach(btn => { btn.onclick = () => switchTo(btn.getAttribute('data-vog-sw')); });
      const selEl = shade.querySelector('#vogVesselSelect');
      if (selEl) selEl.onchange = () => switchTo(selEl.value);
      shade.classList.add('open');
      const report = await this.mountAnalyticsPanel(shade.querySelector('#vogMainBody'), sessionIdOrVesselName, opts);
      if (reqSeq !== this._openModalSeq) return report;
      
      return report;
    },

    async fetchFeed(opts) {
      const cfg = Object.assign({}, this.config, opts || {});
      const force = Boolean(opts && opts.force);
      const cacheKey = `${cfg.supabaseUrl}|${cfg.bucket}|${cfg.feedPath}`;
      const ttl = Math.max(0, Number(cfg.feedCacheTtlMs ?? DEFAULT_CFG.feedCacheTtlMs) || 15000);
      if (!force && _feedCache.data && _feedCache.key === cacheKey && (Date.now() - _feedCache.ts) < ttl) {
        return _feedCache.data;
      }
      if (!force && _inFlightFeed.has(cacheKey)) {
        return _inFlightFeed.get(cacheKey);
      }
      const p = (async () => {
        const headers = getHeaders(cfg);
        // Tải song song benchmarks + feed thay vì chờ tuần tự 2 round-trip mạng
        const [, feed] = await Promise.all([
          syncBenchmarksFromCloud(cfg, headers, force),
          fetchJson(storageUrl(cfg, cfg.feedPath), headers, cfg.fetchTimeoutMs || 12000)
        ]);
        let result;
        if (feed && Array.isArray(feed.vessels)) {
          await runWithConcurrency(feed.vessels, cfg.hydrateConcurrency || 3, v => hydrateVesselIfIncomplete(v, cfg, headers));
          result = feed;
        } else {
          result = await buildFallbackFeed(cfg);
        }
        _feedCache = { key: cacheKey, ts: Date.now(), data: result };
        return result;
      })();
      _inFlightFeed.set(cacheKey, p);
      try {
        return await p;
      } finally {
        _inFlightFeed.delete(cacheKey);
      }
    },

    async fetchVessel(sessionId, opts) {
      const cfg = Object.assign({}, this.config, opts || {});
      const headers = getHeaders(cfg);
      await syncBenchmarksFromCloud(cfg, headers);
      const direct = await fetchJson(storageUrl(cfg, `${sessionId}/ops_summary.json`), headers);
      if (direct && direct.session_id) {
        return await hydrateVesselIfIncomplete(direct, cfg, headers);
      }
      const feed = await this.fetchFeed(cfg);
      return (feed.vessels || []).find(v => v.session_id === sessionId) || null;
    },

    async fetchBerthMapFormat(opts) {
      const feed = await this.fetchFeed(opts);
      const mapByVessel = {};
      for (const v of (feed.vessels || [])) {
        const key = String(v.vessel_name || v.session_id).trim().toUpperCase();
        const vp = v.vessel_productivity || {};
        mapByVessel[key] = {
          session_id: v.session_id,
          berth: v.berth || '',
          doneCont: v.progress?.done_c || 0,
          totalCont: v.progress?.total || 0,
          remCont: v.progress?.remaining || 0,
          pct: v.progress?.pct || 0,
          importDone: v.progress?.import?.done || 0,
          importTotal: v.progress?.import?.total || 0,
          exportDone: v.progress?.export?.done || 0,
          exportTotal: v.progress?.export?.total || 0,
          exportPct: v.progress?.export?.pct || 0,
          exportBasis: v.progress?.export?.basis || 'JOB',
          tentativeTotal: v.progress?.export?.tentative_total || 0,
          tentativeReconcile: v.progress?.export?.tentative_reconcile || null,
          tentMissingJobCount: v.progress?.export?.tentative_reconcile?.missing_job_count ?? v.progress?.export?.no_job ?? 0,
          jobExtraOutsideTentCount: v.progress?.export?.tentative_reconcile?.extra_job_count ?? v.progress?.export?.extra_job_outside_tentative ?? 0,
          offDockCount: v.progress?.export?.off_dock || 0,
          craneMph60m: v.cranes?.vessel_last_60m_mph ?? vp.last_60m_mph ?? 0,
          finalVesselMph: v.cranes?.vessel_gross_mph ?? vp.final_gross_mph ?? 0,
          finalVesselNetMph: v.cranes?.vessel_net_mph ?? vp.final_net_mph ?? 0,
          berthMph: vp.berth_mph ?? null,
          elapsedHours: vp.elapsed_gross_hr ?? 0,
          activeNetHours: vp.active_net_hr ?? 0,
          vesselDowntimeMin: vp.vessel_downtime_min ?? 0,
          craneIntensity: vp.crane_intensity ?? 0,
          avgCraneMph: vp.avg_crane_gross_mph ?? 0,
          peakHourMph: vp.peak_hour_mph ?? 0,
          isFinalized: Boolean(vp.is_finalized || v.bot_status === 'COMPLETED_100'),
          firstMoveAt: vp.first_move_at || v.cranes?.first_move_at || '',
          lastMoveAt: vp.last_move_at || v.cranes?.last_move_at || '',
          cumulativeTimeline: Array.isArray(vp.cumulative_timeline) ? vp.cumulative_timeline : [],
          hourly: Array.isArray(v.cranes?.hourly) ? v.cranes.hourly : [],
          byCrane: Array.isArray(v.cranes?.by_crane) ? v.cranes.by_crane : [],
          activeCranes: v.cranes?.active_crane_count || 0,
          avgCraneWaitTruckMin: v.truck_wait?.crane_wait?.avg_wait_excess_min ?? null,
          avgTractorCycleMin: v.truck_wait?.tractor_cycle?.avg_cycle_min ?? null,
          truckWait: v.truck_wait || null,
          equipTruckAnalytics: v.equip_truck_analytics || null,
          craneMedMin: v.equip_truck_analytics?.fleet?.craneCycle?.med ?? null,
          craneP90Min: v.equip_truck_analytics?.fleet?.craneCycle?.p90 ?? null,
          craneWaitPct: v.equip_truck_analytics?.fleet?.craneWaitPct ?? null,
          hardMoves: v.equip_truck_analytics?.fleet?.hardMoves ?? 0,
          nhuongQcCnt: v.equip_truck_analytics?.fleet?.nhuongQcCnt ?? 0,
          fairAdjMph: v.equip_truck_analytics?.fleet?.fairAdjMph ?? null,
          benchPct: v.equip_truck_analytics?.fleet?.benchPct ?? null,
          truckMedMin: v.equip_truck_analytics?.fleet?.truckCycle?.med ?? v.truck_wait?.tractor_cycle?.median_cycle_min ?? null,
          truckP90Min: v.equip_truck_analytics?.fleet?.truckCycle?.p90 ?? v.truck_wait?.tractor_cycle?.p90_cycle_min ?? null,
          truckP95Min: v.equip_truck_analytics?.fleet?.truckCycle?.p95 ?? null,
          truckSla15Pct: v.equip_truck_analytics?.fleet?.truckSla15Pct ?? null,
          truckSlowOver20: v.equip_truck_analytics?.fleet?.truckSlowOver20 ?? 0,
          dualCyclePct: v.equip_truck_analytics?.fleet?.dualCyclePct ?? 0,
          truckCount: v.equip_truck_analytics?.fleet?.truckCount ?? v.truck_wait?.tractor_cycle?.active_trucks_count ?? 0,
          trucksPerCrane: v.equip_truck_analytics?.fleet?.trucksPerCrane ?? v.truck_wait?.tractor_cycle?.trucks_per_crane ?? 0,
          etb: v.etb || '',
          etd: v.etd || '',
          estEtcAt: v.cranes?.est_etc_at || '',
          benchmarks: v.benchmarks || OPS_BENCHMARKS.toConfigObject(),
          botStatus: v.bot_status,
          updatedAt: v.updated_at,
          source: 'DAILY_OPS_GATEWAY_v2.6'
        };
      }
      return { feed, mapByVessel, benchmarks: OPS_BENCHMARKS.toConfigObject() };
    },

    startPolling(onData, opts) {
      const cfg = Object.assign({}, this.config, opts || {});
      let stopped = false;
      let busy = false;
      let lastRunMs = 0;
      const pollInterval = Math.max(15000, Number(cfg.pollMs) || 60000);
      const run = async (force) => {
        if (stopped || busy) return;
        if (!force && typeof document !== 'undefined' && document.hidden) return;
        busy = true;
        lastRunMs = Date.now();
        try {
          const data = await this.fetchFeed(force ? Object.assign({}, cfg, { force: true }) : cfg);
          if (!stopped && typeof onData === 'function') onData(data, null);
        } catch (err) {
          if (!stopped && typeof onData === 'function') onData(null, err);
        } finally {
          busy = false;
        }
      };
      const onVis = () => {
        if (!stopped && typeof document !== 'undefined' && !document.hidden && (Date.now() - lastRunMs) >= Math.min(45000, pollInterval)) {
          run(false);
        }
      };
      if (typeof document !== 'undefined') document.addEventListener('visibilitychange', onVis);
      run(false);
      const timer = setInterval(() => run(false), pollInterval);
      return function stop() {
        stopped = true;
        clearInterval(timer);
        if (typeof document !== 'undefined') document.removeEventListener('visibilitychange', onVis);
      };
    }
  };
}));
