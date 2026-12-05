/**
 * multi-platform.js —— 「多平台」视图（2026-12-01）
 *
 * 为什么单独一个视图：
 *   驾驶舱主舞台比的是探域 AI 指标（采纳率/生成率/纯智/3分钟回复），
 *   天猫、京东、抖音这 5 家店压根没有这套数据，它们看的是
 *   询单人数、询单转化、售前接待、24H 下单、评价与满意。
 *   两套口径塞进同一条赛道只会互相干扰，所以物理隔离：
 *     主舞台 / 指标卡 / 排行 / 告警 → 只认拼多多（app.js 的 pddShops）
 *     本视图 → 只认天猫/京东/抖音（app.js 的 multiShops）
 *
 * 数据来源：window.__wbState.days（workbench.js 已挂载，含 __library__.shops）
 * 写入通道：work/multi-sync-cloud.cjs（采集结果 → 云端 days[日期].shopData[店铺id]）
 *
 * 口径：
 *   · 区间合计 = Σ 每日值（比率类用 Σ分子÷Σ分母 加权，不做简单平均）
 *   · 日均     = 区间合计 ÷ 有数据天数
 *   天猫的「最终付款」在大促后有 T+2 延迟回填，当日取不到就留空，
 *   不拿即时值顶替（用户 2026-12-01 定 A 方案）。
 */
(function () {
  "use strict";

  /* ── 平台字段规格 ─────────────────────────────────────────────── */
  var SPEC = {
    "天猫": {
      color: "#ff6b35",
      fields: [
        { key: "inquiryCount", label: "店铺询单", unit: "人", agg: "sum" },
        { key: "inquiryFinalPay", label: "店铺终付", unit: "人", agg: "sum" },
        { key: "inquiryConvRate", label: "询单转化", unit: "%", agg: "ratio", num: "inquiryFinalPay", den: "inquiryCount" },
        { key: "preInquiryCount", label: "前置询单", unit: "人", agg: "sum" },
        { key: "preFinalPay", label: "前置终付", unit: "人", agg: "sum" },
        { key: "preReviewCount", label: "前置评价", unit: "条", agg: "sum" },
        { key: "preSatisfyCount", label: "前置满意", unit: "条", agg: "sum" }
      ]
    },
    "京东": {
      color: "#e1251b",
      fields: [
        { key: "preReception", label: "售前接待", unit: "人", agg: "sum" },
        { key: "order24h", label: "24H下单", unit: "人", agg: "sum" },
        { key: "reviewCount", label: "评价量", unit: "条", agg: "sum" },
        { key: "goodReviewCount", label: "好评量", unit: "条", agg: "sum" },
        { key: "preReceptionPrev", label: "前置售前", unit: "人", agg: "sum" },
        { key: "order24hPrev", label: "前置24H", unit: "人", agg: "sum" }
      ]
    },
    "抖音": {
      color: "#fe2c55",
      fields: [
        { key: "dydCommentCnt", label: "前置评价", unit: "条", agg: "sum" },
        { key: "dydGoodCommentCnt", label: "前置满意", unit: "条", agg: "sum" }
      ]
    }
  };
  var PLATFORMS = ["天猫", "京东", "抖音"];

  /* ── 工具 ────────────────────────────────────────────────────── */
  function $(sel, root) { return (root || document).querySelector(sel); }
  function pad(n) { return n < 10 ? "0" + n : String(n); }
  function todayKey() { var d = new Date(); return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate()); }
  function toNum(v) {
    if (v === null || v === undefined || v === "") return null;
    var n = typeof v === "number" ? v : parseFloat(String(v).replace(/[,%]/g, ""));
    return isFinite(n) ? n : null;
  }
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]; }); }
  function fmt(v, unit) {
    if (v === null || v === undefined) return "--";
    var n = Math.round(v * 10) / 10;
    return (Math.abs(n) >= 1000 ? n.toLocaleString("zh-CN") : String(n)) + (unit === "%" ? "%" : "");
  }
  function shiftDate(key, delta) {
    var p = String(key).split("-").map(Number);
    var d = new Date(p[0], p[1] - 1, p[2] + delta);
    return d.getFullYear() + "-" + pad(d.getMonth() + 1) + "-" + pad(d.getDate());
  }

  /* ── 数据源 ──────────────────────────────────────────────────── */
  function getState() {
    var live = typeof window !== "undefined" ? window.__wbState : null;
    var days = (live && live.days) || {};
    if (!days || !Object.keys(days).length) {
      try {
        var wb = JSON.parse(localStorage.getItem("csa-workbench-v1") || "{}");
        days = (wb && wb.days) || {};
      } catch (e) { days = {}; }
    }
    var shops = (days.__library__ && days.__library__.shops) || [];
    return { days: days, shops: shops };
  }

  /* 店铺属于哪个平台 */
  function platformOf(s) {
    var p = String((s && s.platform) || "");
    if (p) return p === "淘宝" ? "天猫" : p;
    if (!s) return "";
    if (s.jdm === true || s.source === "jdm") return "京东";
    if (s.dyd === true || s.source === "dyd") return "抖音";
    if (s.source === "sycm" || s.source === "qianniu") return "天猫";
    return "";
  }

  /* 区间内这家店有没有「本平台口径」的数据（不套 activeFrom：11 月这几家确实在营，
     只是库里的 activeFrom 按 12 月建表填的，硬套会把 11 月历史整片吃掉）。
     注意必须校验平台字段：户野医生这类退店店 11 月留有探域指标，
     只判断「shopData 有 key」会把它们误当成多平台店显示成一片 0。 */
  function hasDataIn(st, shopId, start, end, platform) {
    var spec = SPEC[platform];
    if (!spec) return false;
    var keys = Object.keys(st.days);
    var dayCount = 0, nonZero = false;
    for (var i = 0; i < keys.length; i++) {
      var k = keys[i];
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) continue;
      if (k < start || k > end) continue;
      var sd = st.days[k] && st.days[k].shopData && st.days[k].shopData[shopId];
      if (!sd) continue;
      var hit = false;
      for (var j = 0; j < spec.fields.length; j++) {
        var v = toNum(sd[spec.fields[j].key]);
        if (v !== null) { hit = true; if (v !== 0) nonZero = true; }
      }
      if (hit) dayCount++;
    }
    if (!dayCount) return false;
    /* 单日全 0：退店店的历史残值视为噪声、不占一行；
       在营店要保留 —— 抖音某天「0 条评价」是真实业务结果，
       按噪声过滤会让用户以为「没采到」。 */
    if (dayCount < 2 && !nonZero) {
      var self = (st.shops || []).filter(function (x) { return x.id === shopId; })[0];
      if (!self || self.retired === true) return false;
    }
    return true;
  }

  /* 最新有数据的日期（多平台视角，跟拼多多的 latest 不一定同一天） */
  function latestMultiDate(st) {
    var idPlat = {};
    (st.shops || []).forEach(function (s) { var p = platformOf(s); if (SPEC[p]) idPlat[s.id] = p; });
    var keys = Object.keys(st.days).filter(function (k) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(k)) return false;
      var sd = st.days[k] && st.days[k].shopData;
      if (!sd) return false;
      return Object.keys(sd).some(function (id) {
        var p = idPlat[id];
        if (!p) return false;
        var fields = SPEC[p].fields;
        for (var i = 0; i < fields.length; i++) { if (toNum(sd[id][fields[i].key]) !== null) return true; }
        return false;
      });
    }).sort();
    return keys.length ? keys[keys.length - 1] : todayKey();
  }

  /* 区间内按天枚举 */
  function dateRange(start, end) {
    var out = [], cur = start, guard = 0;
    while (cur <= end && guard++ < 400) { out.push(cur); cur = shiftDate(cur, 1); }
    return out;
  }

  /* 汇总一家店一段区间的指标 */
  function summarize(st, shopId, start, end, fields, cal) {
    var dates = dateRange(start, end);
    var res = {}, dayCount = 0;
    var acc = {};
    /* 比率类的分子分母必须用独立槽位累加（#n_/#d_）：直接复用 acc[f.num]
       会和同名字段自己的求和撞车 —— 天猫「询单转化率」的分母就是「询单人数」，
       共用槽位会让询单人数被加两遍（801 变 1602）。 */
    fields.forEach(function (f) {
      if (f.agg === "ratio") { acc["#n_" + f.key] = 0; acc["#d_" + f.key] = 0; }
      else { acc[f.key] = 0; }
    });
    var any = false;
    var hits = {};   /* 该字段在区间内是否真的取到过值（区分「真 0」和「没出数」） */
    dates.forEach(function (dt) {
      var sd = st.days[dt] && st.days[dt].shopData && st.days[dt].shopData[shopId];
      if (!sd) return;
      var touched = false;
      fields.forEach(function (f) {
        if (f.agg === "ratio") {
          var n = toNum(sd[f.num]), d = toNum(sd[f.den]);
          if (n !== null) { acc["#n_" + f.key] += n; touched = true; hits["#n_" + f.key] = 1; }
          if (d !== null) { acc["#d_" + f.key] += d; hits["#d_" + f.key] = 1; }
        } else {
          var v = toNum(sd[f.key]);
          if (v !== null) { acc[f.key] += v; touched = true; hits[f.key] = 1; }
        }
      });
      if (touched) { dayCount++; any = true; }
    });
    if (!any) return null;
    fields.forEach(function (f) {
      if (f.agg === "ratio") {
        /* 分子分母任一没取到（天猫延迟列未回填）→ 显示 --，不要算成 0% */
        if (!hits["#n_" + f.key] || !hits["#d_" + f.key]) { res[f.key] = null; return; }
        var nn = acc["#n_" + f.key], dd = acc["#d_" + f.key];
        res[f.key] = dd > 0 ? Math.round(nn / dd * 1000) / 10 : null;
      } else {
        if (!hits[f.key]) { res[f.key] = null; return; }
        var total = acc[f.key];
        res[f.key] = cal === "day" ? (dayCount ? Math.round(total / dayCount * 10) / 10 : null) : total;
      }
    });
    res.__days = dayCount;
    return res;
  }

  /* ── 状态 ────────────────────────────────────────────────────── */
  var mpState = { start: "", end: "", cal: "range" };

  function initRange(st) {
    var latest = latestMultiDate(st);
    if (!mpState.end) mpState.end = latest;
    if (!mpState.start) mpState.start = latest.slice(0, 7) + "-01";
    if (mpState.start > mpState.end) mpState.start = mpState.end.slice(0, 7) + "-01";
  }

  /* ── 渲染 ────────────────────────────────────────────────────── */
  function render() {
    var root = $("#multiView");
    if (!root) return;
    var st = getState();
    initRange(st);

    var sIn = $("#mpStart"), eIn = $("#mpEnd");
    if (sIn) sIn.value = mpState.start;
    if (eIn) eIn.value = mpState.end;

    var start = mpState.start, end = mpState.end;
    var cal = mpState.cal;

    /* 按平台分组店铺 */
    var groups = {};
    PLATFORMS.forEach(function (p) { groups[p] = []; });
    (st.shops || []).forEach(function (s) {
      var p = platformOf(s);
      if (!SPEC[p]) return;
      if (hasDataIn(st, s.id, start, end, p)) groups[p].push(s);
    });
    PLATFORMS.forEach(function (p) {
      groups[p].sort(function (a, b) { return (a.name || "").localeCompare(b.name || "", "zh"); });
    });

    var totalShops = PLATFORMS.reduce(function (n, p) { return n + groups[p].length; }, 0);

    /* 区间标签 */
    var lbl = $("#mpRangeLabel");
    if (lbl) lbl.textContent = start + " ~ " + end + " · " + totalShops + " 家";

    /* KPI 卡：各平台核心指标（区间合计口径） */
    var kpiHtml = "";
    var kpiDefs = [
      { p: "天猫", key: "inquiryCount", label: "天猫询单人数", unit: "人" },
      { p: "天猫", key: "inquiryConvRate", label: "天猫询单转化", unit: "%" },
      { p: "京东", key: "preReception", label: "京东售前接待", unit: "人" },
      { p: "京东", key: "order24h", label: "京东24H下单", unit: "人" },
      { p: "抖音", key: "dydCommentCnt", label: "抖音前置评价", unit: "条" }
    ];
    kpiDefs.forEach(function (k) {
      var spec = SPEC[k.p];
      var field = spec.fields.filter(function (f) { return f.key === k.key; })[0];
      var sum = 0, num = 0, den = 0, has = false, n = 0;
      groups[k.p].forEach(function (s) {
        var r = summarize(st, s.id, start, end, [field], "range");
        if (!r) return;
        n++;
        if (field.agg === "ratio") {
          /* 转化率按平台整体再加权，不能平均 */
          var d = 0, nm = 0;
          dateRange(start, end).forEach(function (dt) {
            var sd = st.days[dt] && st.days[dt].shopData && st.days[dt].shopData[s.id];
            if (!sd) return;
            var a = toNum(sd[field.num]), b = toNum(sd[field.den]);
            if (a !== null) { nm += a; has = true; }
            if (b !== null) { d += b; }
          });
          num += nm; den += d;
        } else if (r[k.key] !== null && r[k.key] !== undefined) {
          sum += r[k.key]; has = true;
        }
      });
      var val = null;
      if (has) {
        if (field.agg === "ratio") val = den > 0 ? Math.round(num / den * 1000) / 10 : null;
        else val = Math.round(sum * 10) / 10;
      }
      var sub = groups[k.p].length ? groups[k.p].length + " 家店" : "无店铺";
      kpiHtml += '<article class="mp-kpi" style="--mp-color:' + spec.color + '">' +
        '<span class="mp-kpi-label">' + k.label + '</span>' +
        '<strong class="mp-kpi-value">' + fmt(val, k.unit) + '</strong>' +
        '<span class="mp-kpi-sub">' + sub + (cal === "day" ? " · 按日口径" : " · 区间合计") + '</span>' +
        "</article>";
    });
    var kpiBox = $("#mpKpis");
    if (kpiBox) kpiBox.innerHTML = kpiHtml;

    /* 表格 */
    var bodyHtml = "";
    PLATFORMS.forEach(function (p) {
      var spec = SPEC[p];
      var shops = groups[p];
      var head = '<tr><th class="mp-th-shop">店铺</th>';
      spec.fields.forEach(function (f) {
        head += '<th title="' + esc(f.key) + '">' + f.label + '<i>(' + f.unit + ")</i></th>";
      });
      head += '<th class="mp-th-days">有数</th></tr>';

      var rows = "";
      var totalDays = 0;

      shops.forEach(function (s) {
        var r = summarize(st, s.id, start, end, spec.fields, cal);
        rows += '<tr><td class="mp-td-shop"><b>' + esc(s.name) + "</b>" +
          (s.key === true ? '<em class="mp-key">重点</em>' : "") +
          (s.retired === true ? '<em class="mp-retired">退店</em>' : "") + "</td>";
        spec.fields.forEach(function (f) {
          var v = r ? r[f.key] : null;
          rows += '<td class="mp-td-num">' + fmt(v, f.unit) + "</td>";
        });
        rows += '<td class="mp-td-days">' + (r ? r.__days : 0) + "</td></tr>";
        if (r) totalDays = Math.max(totalDays, r.__days);
      });

      /* 平台合计：sum 类把各店区间值相加；比率类用整体分子分母 */
      var totalCells = spec.fields.map(function (f) {
        if (f.agg === "ratio") {
          var nm = 0, dn = 0;
          shops.forEach(function (s) {
            dateRange(start, end).forEach(function (dt) {
              var sd = st.days[dt] && st.days[dt].shopData && st.days[dt].shopData[s.id];
              if (!sd) return;
              var a = toNum(sd[f.num]), b = toNum(sd[f.den]);
              if (a !== null) nm += a;
              if (b !== null) dn += b;
            });
          });
          return dn > 0 ? Math.round(nm / dn * 1000) / 10 : null;
        }
        var sum = 0, has = false;
        shops.forEach(function (s) {
          var r = summarize(st, s.id, start, end, [f], cal);
          if (r && r[f.key] !== null) { sum += r[f.key]; has = true; }
        });
        return has ? Math.round(sum * 10) / 10 : null;
      });
      var foot = "";
      if (shops.length) {
        foot = '<tr class="mp-row-total"><td class="mp-td-shop">平台合计 <i>' + shops.length + " 家</i></td>" +
          totalCells.map(function (v, i) { return '<td class="mp-td-num">' + fmt(v, spec.fields[i].unit) + "</td>"; }).join("") +
          '<td class="mp-td-days">' + totalDays + "</td></tr>";
      }

      var bodyHtmlInner = '<div class="mp-table-wrap"><table class="mp-table"><thead>' + head + "</thead><tbody>" + rows + foot + "</tbody></table></div>";
      /* 天猫延迟提示：整块询单都是 -- 时说明延迟列还没回填，不是没采 */
      var delayTip = "";
      if (p === "天猫" && shops.length && shops.every(function (s) {
        var rx = summarize(st, s.id, start, end, [spec.fields[0]], cal);
        return !rx || rx[spec.fields[0].key] === null;
      })) {
        delayTip = '<p class="mp-tip">天猫「店铺询单人数 / 最终付款人数」是延迟回填列，T+2 才出最终值。' +
          "最近 2 天显示 <code>--</code> 属正常，第 3 天会自动补齐，不用重采。</p>";
      }
      /* 京东口径提示：2026-12-02 起主统计日改为前日（T-2），昨日不采 */
      if (p === "京东" && shops.length) {
        delayTip = '<p class="mp-tip">京东口径为<strong>前日（T-2）</strong>：昨日数据当天取是即时值，' +
          "买家可能在统计时点后下单导致偏低，故不采昨日。每次采集会重采上一次的前日做复查，值有变化自动修正。</p>";
      }

      bodyHtml += '<section class="mp-block" style="--mp-color:' + spec.color + '">' +
        '<header class="mp-block-head"><h3>' + p + "</h3>" +
        '<span class="mp-block-sub">' + (shops.length ? shops.length + " 家 · " + (cal === "day" ? "日均" : "区间合计") : "区间内无数据") + "</span></header>" +
        (shops.length ? bodyHtmlInner + delayTip : '<p class="mp-empty">' + emptyHint(p) + "</p>") +
        "</section>";
    });

    var body = $("#mpBody");
    if (body) body.innerHTML = bodyHtml;
  }

  /* 平台块无数据时的说明：天猫 T+2 延迟最容易被误判成「没采到」 */
  function emptyHint(p) {
    if (p === "天猫") {
      return "这段区间没有天猫数据。天猫「店铺询单人数 / 最终付款人数」取的是延迟回填列，T+2 才出最终值，" +
        "最近 2 天通常为空、第 3 天自动补齐，属正常现象。";
    }
    if (p === "京东") {
      return "这段区间没有京东数据。京东统计口径为前日（T-2），昨天那格为空属正常（当日取昨日值会漏掉统计时点后的下单）。" +
        "可点右上角「同步多平台」重采，或检查京麦登录态是否失效。";
    }
    if (p === "抖音") {
      return "这段区间没有抖音数据。点右上角「同步多平台」重采，或检查飞鸽登录态是否失效。";
    }
    return "这段区间没有 " + p + " 数据";
  }

  /* ── CSV 导出 ────────────────────────────────────────────────── */
  function exportCsv() {
    var st = getState();
    var lines = [];
    PLATFORMS.forEach(function (p) {
      var spec = SPEC[p];
      var shops = (st.shops || []).filter(function (s) { return platformOf(s) === p && hasDataIn(st, s.id, mpState.start, mpState.end, p); });
      if (!shops.length) return;
      lines.push([p].concat(spec.fields.map(function (f) { return f.label + "(" + f.unit + ")"; })).join(","));
      shops.forEach(function (s) {
        var r = summarize(st, s.id, mpState.start, mpState.end, spec.fields, mpState.cal);
        lines.push([s.name].concat(spec.fields.map(function (f) { return r && r[f.key] !== null ? r[f.key] : ""; })).join(","));
      });
      lines.push("");
    });
    if (!lines.length) { toast("没有可导出的数据"); return; }
    var csv = "\uFEFF" + lines.join("\r\n");
    var blob = new Blob([csv], { type: "text/csv;charset=utf-8" });
    var a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = "多平台_" + mpState.start + "_" + mpState.end + ".csv";
    a.click();
    setTimeout(function () { URL.revokeObjectURL(a.href); }, 2000);
  }

  function toast(msg) {
    if (typeof window.showToast === "function") { window.showToast(msg); return; }
    var t = document.createElement("div");
    t.className = "mp-toast";
    t.textContent = msg;
    document.body.appendChild(t);
    setTimeout(function () { t.remove(); }, 2400);
  }

  /* ── 事件绑定（只绑一次） ──────────────────────────────────────── */
  var bound = false;
  function bind() {
    if (bound) return;
    var root = $("#multiView");
    if (!root) return;
    bound = true;

    var sIn = $("#mpStart"), eIn = $("#mpEnd");
    if (sIn) sIn.addEventListener("change", function () { if (this.value) { mpState.start = this.value; if (mpState.start > mpState.end) mpState.end = mpState.start; render(); } });
    if (eIn) eIn.addEventListener("change", function () { if (this.value) { mpState.end = this.value; if (mpState.end < mpState.start) mpState.start = mpState.end; render(); } });

    Array.prototype.forEach.call(root.querySelectorAll("[data-mp-cal]"), function (b) {
      b.addEventListener("click", function () {
        mpState.cal = b.dataset.mpCal;
        Array.prototype.forEach.call(root.querySelectorAll("[data-mp-cal]"), function (x) { x.classList.toggle("active", x === b); });
        render();
      });
    });
    Array.prototype.forEach.call(root.querySelectorAll("[data-mp-quick]"), function (b) {
      b.addEventListener("click", function () {
        var st = getState();
        var latest = latestMultiDate(st);
        var q = b.dataset.mpQuick;
        if (q === "today") { mpState.start = latest; mpState.end = latest; }
        else if (q === "month") { mpState.start = latest.slice(0, 7) + "-01"; mpState.end = latest; }
        else if (q === "7d") { mpState.start = shiftDate(latest, -6); mpState.end = latest; }
        render();
      });
    });

    var exp = $("#mpExportBtn");
    if (exp) exp.addEventListener("click", exportCsv);

    var sync = $("#mpSyncBtn");
    if (sync) sync.addEventListener("click", function () { runSync(sync); });
  }

  /* ── 同步多平台（走本地 serve.js 的 /sync-multi） ─────────────────
     采集要开有头浏览器跑 4 分钟左右，所以上面只负责点火，
     这里按 4 秒一轮轮询 /sync-multi-status 回显进度，结束后刷新。 */
  /* 复用底部「正在同步」浮动条（与探域/拼多多同一根），让多平台采集也有进度提示 */
  function mpSyncBar(task, cancelable, hide) {
    var bar = document.getElementById("syncStatusBar");
    if (!bar) { return; }
    if (hide) { bar.hidden = true; return; }
    var t = document.getElementById("syncStatusTask");
    if (t) { t.textContent = task || "多平台采集（天猫/京东/抖音）"; }
    var c = document.getElementById("syncCancelBtn");
    if (c) { c.style.display = cancelable === false ? "none" : ""; }
    bar.hidden = false;
  }

  function runSync(btn) {
    var host = window.__LOCAL_HOST || (location.port === "8080" || location.protocol === "file:" ? "" : "http://127.0.0.1:8080");
    if (!host) {
      toast("采集需要本机服务：请通过 127.0.0.1:8080 打开工作台再点这个按钮");
      return;
    }
    var old = btn.textContent;
    btn.disabled = true;
    btn.textContent = "启动中…";
    fetch(host + "/sync-multi?scope=all")
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (!j || !j.ok) {
          btn.disabled = false; btn.textContent = old;
          mpSyncBar("", false, true);
          toast((j && j.msg) || "启动失败");
          return;
        }
        toast("已开始采集：天猫 2 家 → 京东 2 家 → 抖音 → 写云端，约 4 分钟");
        mpSyncBar("多平台采集（天猫/京东/抖音）已 0s · 启动浏览器", true);
        poll(btn, old, host, 0);
      })
      .catch(function (e) {
        btn.disabled = false; btn.textContent = old;
        mpSyncBar("", false, true);
        toast("请求失败：" + ((e && e.message) || e) + "（本机服务是否在跑？）");
      });
  }

  function poll(btn, old, host, n) {
    if (n > 200) { btn.disabled = false; btn.textContent = old; mpSyncBar("", false, true); toast("采集超时，请查看 multi-daily.log"); return; }
    fetch(host + "/sync-multi-status")
      .then(function (r) { return r.json(); })
      .then(function (j) {
        if (j && j.running) {
          btn.textContent = "采集中 " + (j.elapsed || 0) + "s";
          var lines = String(j.log || "").split("\n").filter(function (l) { return l.trim(); });
          var last = lines[lines.length - 1] || "";
          if (last) btn.title = last.slice(0, 120);
          mpSyncBar("多平台采集（天猫/京东/抖音）已 " + (j.elapsed || 0) + "s" + (last ? " · " + last.replace(/^\[\d\d:\d\d:\d\d\]\s*/, "").slice(0, 46) : ""), true);
          setTimeout(function () { poll(btn, old, host, n + 1); }, 4000);
        } else {
          btn.disabled = false;
          btn.textContent = old;
          mpSyncBar("", false, true);
          toast("采集完成，正在刷新数据");
          setTimeout(function () { location.reload(); }, 1500);
        }
      })
      .catch(function () {
        setTimeout(function () { poll(btn, old, host, n + 1); }, 6000);
      });
  }

  /* ── 对外入口 ────────────────────────────────────────────────── */
  window.wbRenderMulti = function () { bind(); render(); };

  /* 也允许外部传入新数据后强制刷新 */
  window.wbMultiRefresh = render;

  /* 首次挂载 */
  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { bind(); });
  } else {
    bind();
  }
})();
