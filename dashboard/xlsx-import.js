/* ============================================================
 * xlsx-import.js — 「导入表格」：把影刀导出的 Excel 直接写进工作台
 *
 * 为什么单独一个文件：app.js 很大，这个功能只改一处入口，
 * 独立文件可以避免动主流程造成回归。
 *
 * 依赖的本地服务（serve.js）路由：
 *   POST /ingest/qianniu-xlsx  { base64, filename, shop, dryRun }
 *   返回 { ok, shop, shopId, rows, dateRange, unmapped, error }
 *
 * 说明：线上（https://wt1013.github.io/...）受浏览器本地网络访问限制，
 *      无法调用本机 127.0.0.1:8080，只能在本地 http 页面使用。
 * ============================================================ */
(function () {
  "use strict";

  var API_BASE = (typeof window.__LOCAL_HOST === "string")
    ? window.__LOCAL_HOST
    : ((location.port === "8080" || location.protocol === "file:") ? "" : "http://127.0.0.1:8080");

  var state = {
    file: null,
    base64: "",
    preview: null,
    busy: false
  };

  /* ---------------- 样式 ---------------- */

  var CSS = [
    ".xi-overlay{position:fixed;inset:0;z-index:9600;display:none;align-items:center;justify-content:center;",
    "background:rgba(8,12,20,.55);backdrop-filter:blur(6px);padding:24px}",
    ".xi-overlay.open{display:flex}",
    ".xi-panel{width:min(680px,94vw);max-height:88vh;overflow:auto;border-radius:20px;",
    "background:var(--panel,#151a24);border:1px solid var(--line-bright,rgba(255,255,255,.14));",
    "box-shadow:0 24px 80px rgba(0,0,0,.45);color:var(--text,#e8ecf4);",
    "font-family:inherit;padding:22px 24px 18px}",
    ".xi-head{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;margin-bottom:6px}",
    ".xi-head h3{margin:0;font-size:17px;font-weight:600;letter-spacing:.2px}",
    ".xi-head p{margin:5px 0 0;font-size:12.5px;line-height:1.6;color:var(--text-dim,rgba(232,236,244,.62))}",
    ".xi-x{border:1px solid var(--line,rgba(255,255,255,.12));background:var(--panel-2,rgba(255,255,255,.05));",
    "color:var(--text,#e8ecf4);width:30px;height:30px;border-radius:9px;cursor:pointer;font-size:15px;line-height:1;flex:none}",
    ".xi-drop{margin-top:16px;border:1.5px dashed var(--line-bright,rgba(255,255,255,.2));border-radius:14px;",
    "padding:26px 18px;text-align:center;cursor:pointer;transition:.18s;background:var(--panel-soft,rgba(255,255,255,.03))}",
    ".xi-drop:hover,.xi-drop.over{border-color:rgb(var(--accent-rgb,110 160 255) / .75);",
    "background:rgb(var(--accent-rgb,110 160 255) / .08)}",
    ".xi-drop b{display:block;font-size:14px;font-weight:600;margin-bottom:6px}",
    ".xi-drop span{font-size:12px;color:var(--text-dim,rgba(232,236,244,.6))}",
    ".xi-file{margin-top:12px;font-size:12.5px;padding:9px 12px;border-radius:10px;",
    "background:var(--panel-2,rgba(255,255,255,.05));border:1px solid var(--line,rgba(255,255,255,.1));",
    "display:none;justify-content:space-between;gap:10px;align-items:center}",
    ".xi-file.show{display:flex}",
    ".xi-file b{font-weight:600}",
    ".xi-file em{font-style:normal;color:var(--text-dim,rgba(232,236,244,.6));font-size:11.5px}",
    ".xi-result{margin-top:14px;display:none}",
    ".xi-result.show{display:block}",
    ".xi-kv{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:10px;margin-bottom:12px}",
    ".xi-kv div{background:var(--panel-2,rgba(255,255,255,.05));border:1px solid var(--line,rgba(255,255,255,.1));",
    "border-radius:11px;padding:9px 11px;min-width:0}",
    ".xi-kv span{display:block;font-size:11px;color:var(--text-dim,rgba(232,236,244,.55));margin-bottom:3px}",
    ".xi-kv b{font-size:13.5px;font-weight:600;display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}",
    ".xi-field{display:flex;gap:10px;align-items:center;margin:10px 0 4px}",
    ".xi-field label{font-size:12.5px;color:var(--text-dim,rgba(232,236,244,.7));flex:none;min-width:52px}",
    ".xi-field input{flex:1;background:var(--panel-2,rgba(255,255,255,.06));border:1px solid var(--line,rgba(255,255,255,.14));",
    "border-radius:9px;padding:8px 11px;color:var(--text,#e8ecf4);font-size:13px;font-family:inherit;outline:none}",
    ".xi-field input:focus{border-color:rgb(var(--accent-rgb,110 160 255) / .8)}",
    ".xi-tbl{margin-top:10px;max-height:190px;overflow:auto;border:1px solid var(--line,rgba(255,255,255,.1));border-radius:11px}",
    ".xi-tbl table{width:100%;border-collapse:collapse;font-size:11.5px;white-space:nowrap}",
    ".xi-tbl th,.xi-tbl td{padding:6px 9px;text-align:right;border-bottom:1px solid var(--line,rgba(255,255,255,.07))}",
    ".xi-tbl th:first-child,.xi-tbl td:first-child{text-align:left}",
    ".xi-tbl th{position:sticky;top:0;background:var(--panel-2,rgba(255,255,255,.08));font-weight:600;",
    "color:var(--text-dim,rgba(232,236,244,.75))}",
    ".xi-note{margin-top:10px;font-size:12px;line-height:1.65;color:var(--text-dim,rgba(232,236,244,.6))}",
    ".xi-note.warn{color:#ffb020}",
    ".xi-note.err{color:#ff6b6b}",
    ".xi-foot{display:flex;justify-content:flex-end;gap:10px;margin-top:16px}",
    ".xi-btn{border:1px solid var(--line,rgba(255,255,255,.14));background:var(--panel-2,rgba(255,255,255,.06));",
    "color:var(--text,#e8ecf4);padding:9px 18px;border-radius:10px;font-size:13px;cursor:pointer;font-family:inherit}",
    ".xi-btn.primary{background:rgb(var(--accent-rgb,110 160 255) / .9);border-color:transparent;color:#08121f;font-weight:600}",
    ".xi-btn:disabled{opacity:.5;cursor:not-allowed}",
    ".xi-nav-dot{width:6px;height:6px;border-radius:50%;background:#3ddc97;display:inline-block;margin-left:6px;vertical-align:middle}"
  ].join("");

  function injectCss() {
    if (document.getElementById("xi-style")) return;
    var s = document.createElement("style");
    s.id = "xi-style";
    s.textContent = CSS;
    document.head.appendChild(s);
  }

  /* ---------------- 工具 ---------------- */

  function el(tag, cls, html) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (html != null) n.innerHTML = html;
    return n;
  }

  function esc(s) {
    return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) {
      return ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c];
    });
  }

  function fmtSize(n) {
    if (!n) return "";
    if (n < 1024) return n + " B";
    if (n < 1024 * 1024) return (n / 1024).toFixed(1) + " KB";
    return (n / 1024 / 1024).toFixed(2) + " MB";
  }

  function getShopNames() {
    try {
      var st = window.__wbState || {};
      var arr = st.shops || st.cloudShops || [];
      if (!Array.isArray(arr)) return [];
      return arr.map(function (s) { return typeof s === "string" ? s : (s && s.name) || ""; }).filter(Boolean);
    } catch (e) { return []; }
  }

  function toast(msg, bad) {
    var t = document.getElementById("xi-toast");
    if (!t) {
      t = el("div", "");
      t.id = "xi-toast";
      t.style.cssText = "position:fixed;left:50%;bottom:42px;transform:translateX(-50%);z-index:9700;" +
        "padding:11px 20px;border-radius:12px;font-size:13px;pointer-events:none;transition:.25s;" +
        "box-shadow:0 12px 40px rgba(0,0,0,.35);font-family:inherit;opacity:0";
      document.body.appendChild(t);
    }
    t.style.background = bad ? "rgba(255,80,80,.95)" : "rgba(24,30,42,.96)";
    t.style.color = bad ? "#fff" : "#e8ecf4";
    t.style.border = "1px solid rgba(255,255,255,.14)";
    t.textContent = msg;
    t.style.opacity = "1";
    clearTimeout(t._tm);
    t._tm = setTimeout(function () { t.style.opacity = "0"; }, 3200);
  }

  /* ---------------- 弹窗 ---------------- */

  var ui = {};

  function build() {
    injectCss();

    var ov = el("div", "xi-overlay");
    ov.innerHTML =
      '<div class="xi-panel">' +
        '<div class="xi-head">' +
          '<div><h3>导入表格</h3>' +
          '<p>把影刀采集导出的 Excel 拖进来，直接写进工作台（不用再手工填数据）。</p></div>' +
          '<button class="xi-x" data-xi-close aria-label="关闭">×</button>' +
        '</div>' +
        '<div class="xi-drop" data-xi-drop>' +
          '<b>拖入 .xlsx 文件，或点击选择</b>' +
          '<span>表头需包含「日期」和「咨询消息数 / 话术采纳数」等列</span>' +
        '</div>' +
        '<input type="file" accept=".xlsx,.xls,.csv" hidden data-xi-file>' +
        '<div class="xi-file" data-xi-filebar><span><b data-xi-fname></b> <em data-xi-fsize></em></span>' +
        '<button class="xi-btn" data-xi-repick style="padding:5px 12px;font-size:12px">重选</button></div>' +
        '<div class="xi-result" data-xi-result>' +
          '<div class="xi-kv">' +
            '<div><span>工作表</span><b data-xi-sheet>—</b></div>' +
            '<div><span>数据行</span><b data-xi-rows>—</b></div>' +
            '<div><span>日期范围</span><b data-xi-range>—</b></div>' +
            '<div><span>识别店铺</span><b data-xi-shop>—</b></div>' +
          '</div>' +
          '<div class="xi-field"><label for="xi-shop-input">店铺</label>' +
          '<input id="xi-shop-input" data-xi-shopinput list="xi-shopl" placeholder="填店铺全名，如 恒源祥鸿远专卖店">' +
          '<datalist id="xi-shopl"></datalist></div>' +
          '<div class="xi-tbl" data-xi-tblwrap></div>' +
          '<p class="xi-note" data-xi-note></p>' +
        '</div>' +
        '<div class="xi-foot">' +
          '<button class="xi-btn" data-xi-close>取消</button>' +
          '<button class="xi-btn primary" data-xi-go disabled>导入到工作台</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(ov);

    ui.overlay = ov;
    ui.drop = ov.querySelector("[data-xi-drop]");
    ui.fileInput = ov.querySelector("[data-xi-file]");
    ui.fileBar = ov.querySelector("[data-xi-filebar]");
    ui.fname = ov.querySelector("[data-xi-fname]");
    ui.fsize = ov.querySelector("[data-xi-fsize]");
    ui.result = ov.querySelector("[data-xi-result]");
    ui.sheet = ov.querySelector("[data-xi-sheet]");
    ui.rows = ov.querySelector("[data-xi-rows]");
    ui.range = ov.querySelector("[data-xi-range]");
    ui.shop = ov.querySelector("[data-xi-shop]");
    ui.shopInput = ov.querySelector("[data-xi-shopinput]");
    ui.tblWrap = ov.querySelector("[data-xi-tblwrap]");
    ui.note = ov.querySelector("[data-xi-note]");
    ui.go = ov.querySelector("[data-xi-go]");

    // 店铺候选
    getShopNames().forEach(function (n) {
      var o = document.createElement("option");
      o.value = n;
      ov.querySelector("#xi-shopl").appendChild(o);
    });

    // 事件
    ov.querySelectorAll("[data-xi-close]").forEach(function (b) {
      b.addEventListener("click", close);
    });
    ov.addEventListener("click", function (e) {
      if (e.target === ov) close();
    });
    document.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && ov.classList.contains("open")) close();
    });

    ui.drop.addEventListener("click", function () { ui.fileInput.click(); });
    ov.querySelector("[data-xi-repick]").addEventListener("click", function () { ui.fileInput.click(); });
    ui.fileInput.addEventListener("change", function () {
      if (ui.fileInput.files && ui.fileInput.files[0]) handleFile(ui.fileInput.files[0]);
    });

    ["dragenter", "dragover"].forEach(function (ev) {
      ui.drop.addEventListener(ev, function (e) { e.preventDefault(); ui.drop.classList.add("over"); });
    });
    ["dragleave", "drop"].forEach(function (ev) {
      ui.drop.addEventListener(ev, function (e) { e.preventDefault(); ui.drop.classList.remove("over"); });
    });
    ui.drop.addEventListener("drop", function (e) {
      var f = e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files[0];
      if (f) handleFile(f);
    });

    ui.go.addEventListener("click", doImport);

    // 手动补填店铺后，导入按钮要能亮起来，提示语同步更新
    ui.shopInput.addEventListener("input", function () {
      var v = (ui.shopInput.value || "").trim();
      if (!state.busy) ui.go.disabled = !v || !state.preview;
      if (v) {
        ui.shop.textContent = v;
        ui.shop.style.color = "";
        if (state.preview) {
          var rg = state.preview.dateRange || [];
          ui.note.className = "xi-note";
          ui.note.textContent = "将写入 " + state.preview.rows + " 天数据" +
            (rg.length ? "（" + rg[0] + " ~ " + rg[1] + "）" : "") + "，点右下角按钮确认。";
        }
      } else {
        ui.shop.textContent = "未识别";
        ui.shop.style.color = "#ffb020";
        ui.note.className = "xi-note warn";
        ui.note.textContent = "表里没有店铺信息，请在上面的「店铺」里填写后再导入。";
      }
    });
  }

  function open() {
    if (!ui.overlay) build();
    ui.overlay.classList.add("open");

    // 线上 https 页面无法访问本机服务，提前说清楚
    var https = location.protocol === "https:" && !/^(127\.0\.0\.1|localhost)$/.test(location.hostname);
    if (https) {
      ui.note.className = "xi-note err";
      ui.note.textContent = "当前是线上页面，浏览器不允许访问本机工作台服务。请改用 http://10.10.12.157:8080/dashboard/ 打开后再导入。";
    }
  }

  function close() {
    if (ui.overlay) ui.overlay.classList.remove("open");
  }

  /* ---------------- 解析预览 ---------------- */

  function readBase64(file) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () {
        var s = String(r.result || "");
        resolve(s.replace(/^data:[^,]*,/, ""));
      };
      r.onerror = function () { reject(new Error("文件读取失败")); };
      r.readAsDataURL(file);
    });
  }

  function handleFile(file) {
    if (!/\.(xlsx|xls|csv)$/i.test(file.name)) {
      toast("只支持 .xlsx / .xls / .csv", true);
      return;
    }
    if (file.size > 20 * 1024 * 1024) {
      toast("文件超过 20MB", true);
      return;
    }
    state.file = file;
    ui.fname.textContent = file.name;
    ui.fsize.textContent = fmtSize(file.size);
    ui.fileBar.classList.add("show");
    ui.go.disabled = true;
    ui.note.className = "xi-note";
    ui.note.textContent = "正在解析…";

    readBase64(file).then(function (b64) {
      state.base64 = b64;
      return request({ base64: b64, filename: file.name, dryRun: true });
    }).then(function (res) {
      state.preview = res;
      renderPreview(res, file.name);
    }).catch(function (e) {
      ui.note.className = "xi-note err";
      ui.note.textContent = "解析失败：" + (e && e.message ? e.message : e);
      toast("解析失败", true);
    });
  }

  function request(payload) {
    return fetch(API_BASE + "/ingest/qianniu-xlsx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload)
    }).then(function (r) {
      return r.json().then(function (j) {
        // needShop：解析成功但认不出店铺，交给用户补填，不算错误
        if (!j.ok && !j.needShop) throw new Error(j.error || ("HTTP " + r.status));
        return j;
      });
    });
  }

  function renderPreview(res, filename) {
    ui.result.classList.add("show");
    ui.sheet.textContent = res.sheet || "—";
    ui.rows.textContent = (res.rows || 0) + " 行";
    ui.range.textContent = res.dateRange ? (res.dateRange[0] + " ~ " + res.dateRange[1]) : "—";
    ui.shop.textContent = res.shop ? (res.shop + (res.shopId ? "（" + res.shopId + "）" : "")) : "未识别";
    ui.shop.style.color = res.shop ? "" : "#ffb020";
    ui.shop.title = res.shop || "";
    ui.shopInput.value = res.shop || "";

    // 预览表
    var det = res.detail || {};
    var rows = det.rows || [];
    if (rows.length) {
      var cols = ["date", "agenticMsgCount", "adoptCount", "adoptionRate"];
      var head = ["日期", "Agentic消息", "采纳数", "采纳率"];
      var html = "<table><thead><tr>" + head.map(function (h) { return "<th>" + h + "</th>"; }).join("") + "</tr></thead><tbody>";
      rows.slice(0, 30).forEach(function (r) {
        html += "<tr>" + cols.map(function (c) {
          var v = r[c];
          return "<td>" + esc(v == null ? "—" : v) + "</td>";
        }).join("") + "</tr>";
      });
      html += "</tbody></table>";
      ui.tblWrap.innerHTML = html;
    } else {
      ui.tblWrap.innerHTML = "";
    }

    var msgs = [];
    if (res.unmapped && res.unmapped.length) msgs.push("未识别的列（已忽略）：" + res.unmapped.join("、"));
    if (det.warnings && det.warnings.length) msgs.push("提示：" + det.warnings.slice(0, 3).join("；"));
    if (!res.shop) msgs.push("表里没有店铺信息，请在上面的「店铺」里填写后再导入。");
    ui.note.className = "xi-note" + (res.shop ? "" : " warn");
    ui.note.textContent = msgs.length ? msgs.join("　·　") : "解析正常，可以直接导入。";

    ui.go.disabled = !res.shop;
  }

  /* ---------------- 导入 ---------------- */

  function doImport() {
    if (state.busy || !state.base64) return;
    var shop = (ui.shopInput.value || "").trim();
    if (!shop) { toast("请先填写店铺名", true); return; }

    state.busy = true;
    ui.go.disabled = true;
    ui.go.textContent = "导入中…";

    request({
      base64: state.base64,
      filename: state.file ? state.file.name : "",
      shop: shop,
      dryRun: false
    }).then(function (res) {
      ui.shop.textContent = res.shop + (res.shopId ? "（" + res.shopId + "）" : "");
      ui.note.className = "xi-note";
      ui.note.textContent = "已写入 " + res.rows + " 天数据（" + (res.dateRange || []).join(" ~ ") + "）。页面即将刷新。";
      toast("导入成功：" + res.rows + " 天数据");
      setTimeout(function () { location.reload(); }, 1400);
    }).catch(function (e) {
      ui.note.className = "xi-note err";
      ui.note.textContent = "导入失败：" + (e && e.message ? e.message : e);
      toast("导入失败", true);
      ui.go.disabled = false;
      ui.go.textContent = "导入到工作台";
    }).then(function () {
      state.busy = false;
    });
  }

  /* ---------------- 入口按钮 ---------------- */

  function mountButton() {
    var nav = document.querySelector(".primary-nav");
    if (!nav || document.getElementById("xlsxImportBtn")) return;
    var btn = document.createElement("button");
    btn.id = "xlsxImportBtn";
    btn.className = "nav-item";
    btn.title = "把影刀采集导出的 Excel 直接导入工作台";
    btn.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" ' +
      'stroke-linecap="round" stroke-linejoin="round"><path d="M12 16V4"/><path d="m7 9 5-5 5 5"/>' +
      '<path d="M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3"/></svg><span>导入表格</span>';
    btn.addEventListener("click", open);

    // 插在「同步补缺」后面，和同类同步操作放一起
    var anchor = null;
    nav.querySelectorAll(".nav-item").forEach(function (b) {
      var t = (b.textContent || "").trim();
      if (t.indexOf("同步补缺") >= 0) anchor = b;
    });
    if (anchor && anchor.nextSibling) nav.insertBefore(btn, anchor.nextSibling);
    else nav.appendChild(btn);
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", mountButton);
  } else {
    mountButton();
  }

  window.__wbOpenXlsxImport = open;
})();
