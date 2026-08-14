"use strict";

// Estado da aplicação.
const state = {
  cube: null,
  zones: { rows: [], cols: [], measures: [], filters: [], order: [] },
  samples: {}, // "dim|level" -> [membros de amostra]
  last: null,  // último resultado bruto
  view: "table", // table | bar | line
};

// Zonas (id da div -> chave no estado).
const ZONES = [["zone-rows", "rows"], ["zone-cols", "cols"], ["zone-measures", "measures"], ["zone-filters", "filters"], ["zone-order", "order"]];
const PAGE_SIZE = 100;
state.flatRes = null;
state.sort = { col: -1, dir: 1 };
state.page = 0;

const $ = (sel) => document.querySelector(sel);
const api = (path, opts) => fetch(path, opts).then((r) => r.json().then((j) => ({ ok: r.ok, body: j })));

function setStatus(msg, isErr) {
  const el = $("#status");
  el.textContent = msg || "";
  el.classList.toggle("err", !!isErr);
}

// ---- carga inicial: cubos --------------------------------------------------
async function loadCubes() {
  const { ok, body } = await api("/saiku/api/ai/cubes");
  if (!ok) return setStatus("falha ao listar cubos", true);
  const sel = $("#cube");
  sel.innerHTML = "";
  body.forEach((c) => {
    const o = document.createElement("option");
    o.value = c.cubeName;
    // exibe o caption (nome de autoria preservado); o value segue o nome interno
    o.textContent = `${c.cubeCaption || c.cubeName} (${c.measureCount} medidas)`;
    sel.appendChild(o);
  });
  if (body.length) loadSchema(body[0].cubeName);
}

// ---- schema do cubo: campos ------------------------------------------------
async function loadSchema(cube) {
  state.cube = cube;
  state.zones = { rows: [], cols: [], measures: [], filters: [], order: [] };
  state.samples = {};
  renderZones();
  setStatus("carregando schema…");
  const { ok, body } = await api("/saiku/api/ai/schema/" + encodeURIComponent(cube));
  if (!ok) return setStatus("falha ao carregar schema", true);

  // Medidas
  const mUl = $("#measures");
  mUl.innerHTML = "";
  (body.measures || []).forEach((m) => mUl.appendChild(fieldChip({ kind: "measure", name: m.name })));

  // Dimensões → níveis
  const dimWrap = $("#dimensions");
  dimWrap.innerHTML = "";
  (body.dimensions || []).forEach((d) => {
    const det = document.createElement("details");
    det.className = "dim";
    det.open = false;
    const sum = document.createElement("summary");
    sum.textContent = d.name;
    det.appendChild(sum);
    (d.hierarchies || []).forEach((h) =>
      (h.levels || []).forEach((l) => {
        const key = d.name + "|" + l.name;
        state.samples[key] = l.sampleMembers || [];
        det.appendChild(fieldChip({ kind: "level", dimension: d.name, level: l.name, name: l.name }));
      })
    );
    dimWrap.appendChild(det);
  });
  setStatus("");
}

// ---- chips arrastáveis (painel de campos) ----------------------------------
function fieldChip(field) {
  const li = document.createElement("li");
  li.className = "chip";
  li.dataset.kind = field.kind;
  li.textContent = field.name;
  li.draggable = true;
  li.addEventListener("dragstart", (e) => {
    e.dataTransfer.setData("application/json", JSON.stringify(field));
  });
  return li;
}

// ---- zonas de drop ---------------------------------------------------------
function setupZones() {
  document.querySelectorAll(".zone").forEach((zone) => {
    const accept = zone.dataset.accept;
    zone.addEventListener("dragover", (e) => {
      e.preventDefault();
      zone.classList.add("over");
    });
    zone.addEventListener("dragleave", () => zone.classList.remove("over"));
    zone.addEventListener("drop", (e) => {
      e.preventDefault();
      zone.classList.remove("over");
      let field;
      try { field = JSON.parse(e.dataTransfer.getData("application/json")); } catch { return; }
      // uma zona pode aceitar mais de um tipo (ex.: Ordenação = medida + nível)
      if (!accept.split(" ").includes(field.kind)) return setStatus(`esta zona aceita "${accept}"`, true);
      addToZone(zone.id, field);
    });
  });
}

function zoneKey(id) {
  return { "zone-rows": "rows", "zone-cols": "cols", "zone-measures": "measures", "zone-filters": "filters", "zone-order": "order" }[id];
}

function addToZone(zoneId, field) {
  const key = zoneKey(zoneId);
  if (key === "filters") {
    const sk = field.dimension + "|" + field.level;
    const def = (state.samples[sk] || []).slice(0, 3).join(", ");
    const input = prompt(`Membros de ${field.dimension} · ${field.level} (separados por vírgula):`, def);
    if (input === null) return;
    field.members = input.split(",").map((s) => s.trim()).filter(Boolean);
  }
  if (key === "order") {
    // medidas ordenam melhor decrescente por padrão; níveis, crescente
    field.desc = field.kind === "measure";
  }
  // evita duplicados simples
  const mesmoCampo = (f) =>
    f.kind === field.kind &&
    (field.kind === "measure" ? f.name === field.name
      : f.dimension === field.dimension && f.level === field.level);
  const exists = state.zones[key].some((f) =>
    key === "order" ? mesmoCampo(f)
      : key === "measures" ? f.name === field.name
        : f.dimension === field.dimension && f.level === field.level
  );
  if (!exists) state.zones[key].push(field);
  renderZones();
}

function renderZones() {
  for (const [zoneId, key] of ZONES) {
    const ul = $("#" + zoneId + " .dropchips");
    ul.innerHTML = "";
    state.zones[key].forEach((f, i) => {
      const li = document.createElement("li");
      li.className = "chip";
      li.dataset.kind = key === "measures" ? "measure" : key === "order" ? f.kind : "level";
      let label = key === "measures" ? f.name
        : key === "order" ? (f.kind === "measure" ? f.name : `${f.dimension} · ${f.level}`)
          : `${f.dimension} · ${f.level}`;
      if (key === "filters" && f.members) label += " = " + f.members.join(", ");
      li.append(label);
      if (key === "order") {
        // clique no chip alterna a direção da ordenação
        const dir = document.createElement("span");
        dir.className = "dir";
        dir.textContent = f.desc ? " ▼" : " ▲";
        dir.title = f.desc ? "decrescente (clique para crescente)" : "crescente (clique para decrescente)";
        li.appendChild(dir);
        li.style.cursor = "pointer";
        li.onclick = (e) => {
          if (e.target.className === "x") return;
          f.desc = !f.desc;
          renderZones();
        };
      }
      const x = document.createElement("span");
      x.className = "x"; x.textContent = "✕";
      x.onclick = (e) => { e.stopPropagation(); state.zones[key].splice(i, 1); renderZones(); };
      li.appendChild(x);
      ul.appendChild(li);
    });
  }
}

// ---- executar a consulta ---------------------------------------------------
async function run() {
  if (!state.cube) return;
  if (!state.zones.measures.length) return setStatus("arraste ao menos uma medida", true);
  const rowsLevels = state.zones.rows.map((r) => ({ dimension: r.dimension, level: r.level }));
  const colsLevels = state.zones.cols.map((c) => ({ dimension: c.dimension, level: c.level }));
  const measures = state.zones.measures.map((m) => m.name);
  const filters = state.zones.filters.map((f) => ({ dimension: f.dimension, level: f.level, members: f.members || [] }));
  const order = state.zones.order.map((o) =>
    o.kind === "measure" ? { measure: o.name, desc: !!o.desc }
      : { dimension: o.dimension, level: o.level, desc: !!o.desc });
  const payload = {
    cube: state.cube,
    measures,
    rows: [...rowsLevels, ...colsLevels], // todos como group-by; o pivot é feito no cliente
    filters,
    order,
  };
  setStatus("executando…");
  const postQ = (p) => api("/saiku/api/query", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(p),
  });
  const { ok, body } = await postQ(payload);
  if (!ok) { setStatus(body.error || "erro na consulta", true); return; }
  state.last = body;

  // Totais: recalculados no servidor com o agregador de cada medida (média de
  // médias não!) — total geral + total por linha/coluna quando há pivot.
  state.totals = null;
  const querTotais = $("#totais").checked && (rowsLevels.length + colsLevels.length > 0);
  if (querTotais) {
    const base = { cube: state.cube, measures, filters };
    const jobs = [postQ({ ...base, rows: [] })]; // total geral
    const temPivot = rowsLevels.length > 0 && colsLevels.length > 0;
    if (temPivot) {
      jobs.push(postQ({ ...base, rows: rowsLevels }));  // total por linha
      jobs.push(postQ({ ...base, rows: colsLevels }));  // total por coluna
    }
    const rs = await Promise.all(jobs);
    if (rs.every((r) => r.ok)) {
      const mapa = (res, nLev) => {
        const m = new Map();
        (res.rows || []).forEach((r) => {
          m.set(r.slice(0, nLev).map((c) => c.formatted).join(""),
            r.slice(nLev).map((c) => c.formatted));
        });
        return m;
      };
      state.totals = {
        grand: (rs[0].body.rows[0] || []).map((c) => c.formatted),
        rowT: temPivot ? mapa(rs[1].body, rowsLevels.length) : null,
        colT: temPivot ? mapa(rs[2].body, colsLevels.length) : null,
      };
    }
  }

  setStatus(`${body.rows.length} linha(s)`);
  $("#sql").textContent = body.sql || "";
  renderResult(body);
}

function renderResult(res) {
  const grid = $("#grid"), chart = $("#chart");
  if (state.view === "table") {
    chart.hidden = true; grid.hidden = false;
    if (state.zones.cols.length === 0) renderFlat(res);
    else renderPivot(res, state.zones.rows.length, state.zones.cols.length, state.zones.measures.length);
  } else {
    grid.hidden = true; chart.hidden = false;
    drawChart(state.view, buildChartData(res));
  }
}

// Tabela achatada (sem zona Colunas), com ordenação por cabeçalho e paginação.
function renderFlat(res) {
  state.flatRes = res;
  state.sort = { col: -1, dir: 1 };
  state.page = 0;
  renderFlatView();
}

function setSort(col) {
  if (state.sort.col === col) state.sort.dir = -state.sort.dir;
  else state.sort = { col, dir: 1 };
  state.page = 0;
  renderFlatView();
}

function renderFlatView() {
  const res = state.flatRes;
  const cols = res.columns || [];
  if (!cols.length) { $("#grid").innerHTML = '<div class="empty">sem dados</div>'; return; }
  const isMeasure = cols.map((c) => c.kind === "measure");

  let rows = res.rows.slice();
  const sc = state.sort.col;
  if (sc >= 0) {
    const meas = isMeasure[sc], dir = state.sort.dir;
    rows.sort((a, b) => {
      if (meas) return ((+a[sc].value || 0) - (+b[sc].value || 0)) * dir;
      return String(a[sc].value).localeCompare(String(b[sc].value), "pt") * dir;
    });
  }
  const total = rows.length;
  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  if (state.page >= pages) state.page = pages - 1;
  const pageRows = rows.slice(state.page * PAGE_SIZE, (state.page + 1) * PAGE_SIZE);
  state.gridCtx = { mode: "flat", rows: pageRows, levels: state.zones.rows };

  let html = "<table><thead><tr>";
  cols.forEach((c, i) => {
    const arrow = sc === i ? (state.sort.dir > 0 ? " ▲" : " ▼") : "";
    html += `<th class="sortable ${isMeasure[i] ? "measure" : ""}" data-col="${i}">${esc(c.name)}${arrow}</th>`;
  });
  html += "</tr></thead><tbody>";
  pageRows.forEach((row, ri) => {
    html += "<tr>";
    row.forEach((cell, i) => {
      const cls = isMeasure[i] ? "measure clickable" : "";
      const attr = isMeasure[i] ? ` data-row="${ri}"` : "";
      html += `<td class="${cls}"${attr}>${esc(cell.formatted)}</td>`;
    });
    html += "</tr>";
  });
  // total geral fixado no rodapé (fora de ordenação/paginação)
  if (state.totals && state.totals.grand.length) {
    html += `<tr class="total-row"><td>Total</td>`;
    for (let i = 1; i < cols.length - state.totals.grand.length; i++) html += "<td></td>";
    state.totals.grand.forEach((v) => (html += `<td class="measure">${esc(v)}</td>`));
    html += "</tr>";
  }
  html += "</tbody></table>";
  if (total > PAGE_SIZE) {
    html += `<div class="pager">
      <button class="ghost" data-page="prev"${state.page <= 0 ? " disabled" : ""}>← anterior</button>
      <span>página ${state.page + 1} de ${pages} · ${total} linhas</span>
      <button class="ghost" data-page="next"${state.page >= pages - 1 ? " disabled" : ""}>próxima →</button>
    </div>`;
  }
  $("#grid").innerHTML = html;
}

// Cross-tab: linhas (nRow níveis) × colunas (nCol níveis) × nMeas medidas.
// O resultado vem com as colunas na ordem: [níveis-linha…, níveis-coluna…, medidas…].
function renderPivot(res, nRow, nCol, nMeas) {
  const cols = res.columns || [];
  const rows = res.rows || [];
  const measNames = [];
  for (let i = nRow + nCol; i < cols.length; i++) measNames.push(cols[i].name);

  const SEP = "";
  const rowKeys = [], rowSeen = new Set();
  const colKeys = [], colSeen = new Set();
  const cell = new Map();
  rows.forEach((r) => {
    const rk = []; for (let i = 0; i < nRow; i++) rk.push(r[i].formatted);
    const ck = []; for (let i = nRow; i < nRow + nCol; i++) ck.push(r[i].formatted);
    const rkS = rk.join(SEP), ckS = ck.join(SEP);
    if (!rowSeen.has(rkS)) { rowSeen.add(rkS); rowKeys.push(rk); }
    if (!colSeen.has(ckS)) { colSeen.add(ckS); colKeys.push(ck); }
    for (let m = 0; m < nMeas; m++) cell.set(rkS + SEP + ckS + SEP + m, r[nRow + nCol + m].formatted);
  });

  state.gridCtx = { mode: "pivot", rowKeys, colKeys, rowLevels: state.zones.rows, colLevels: state.zones.cols };
  const tot = state.totals; // totais recalculados no servidor (podem ser null)
  const rowHead = state.zones.rows.map((r) => r.level);
  let html = "<table><thead><tr>";
  rowHead.forEach((n) => (html += `<th rowspan="${nMeas > 1 ? 2 : 1}">${esc(n)}</th>`));
  colKeys.forEach((ck) => {
    const label = esc(ck.join(" / "));
    html += nMeas > 1 ? `<th class="grp" colspan="${nMeas}">${label}</th>` : `<th class="measure">${label}</th>`;
  });
  if (tot && tot.rowT) {
    html += nMeas > 1 ? `<th class="grp total-col" colspan="${nMeas}">Total</th>`
      : `<th class="measure total-col">Total</th>`;
  }
  html += "</tr>";
  if (nMeas > 1) {
    html += "<tr>";
    colKeys.forEach(() => measNames.forEach((mn) => (html += `<th class="measure">${esc(mn)}</th>`)));
    if (tot && tot.rowT) measNames.forEach((mn) => (html += `<th class="measure total-col">${esc(mn)}</th>`));
    html += "</tr>";
  }
  html += "</thead><tbody>";
  rowKeys.forEach((rk, rki) => {
    const rkS = rk.join(SEP);
    html += "<tr>";
    rk.forEach((v) => (html += `<td>${esc(v)}</td>`));
    colKeys.forEach((ck, cki) => {
      const ckS = ck.join(SEP);
      for (let m = 0; m < nMeas; m++) {
        const v = cell.get(rkS + SEP + ckS + SEP + m);
        html += `<td class="measure clickable" data-r="${rki}" data-c="${cki}">${esc(v == null ? "" : v)}</td>`;
      }
    });
    if (tot && tot.rowT) {
      const tv = tot.rowT.get(rkS) || [];
      for (let m = 0; m < nMeas; m++) html += `<td class="measure total-cell">${esc(tv[m] == null ? "" : tv[m])}</td>`;
    }
    html += "</tr>";
  });
  // linha de totais por coluna + total geral no canto
  if (tot && tot.colT) {
    html += `<tr class="total-row"><td>Total</td>`;
    for (let i = 1; i < nRow; i++) html += "<td></td>";
    colKeys.forEach((ck) => {
      const tv = tot.colT.get(ck.join(SEP)) || [];
      for (let m = 0; m < nMeas; m++) html += `<td class="measure">${esc(tv[m] == null ? "" : tv[m])}</td>`;
    });
    for (let m = 0; m < nMeas; m++) html += `<td class="measure total-cell">${esc(tot.grand[m] == null ? "" : tot.grand[m])}</td>`;
    html += "</tr>";
  }
  html += "</tbody></table>";
  $("#grid").innerHTML = html;
}

function esc(s) {
  return String(s == null ? "" : s).replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]));
}

// ---- gráficos (canvas nativo) ---------------------------------------------
const PALETTE = ["#5aa9ff", "#7ee0a0", "#c8a8ff", "#ffcf6b", "#ff8a8a", "#6be0d3", "#f7a072", "#a0c4ff"];

// Constrói categorias (eixo X = linhas) e séries (sem colunas: 1 por medida;
// com colunas: colKey × medida) a partir do resultado achatado.
function buildChartData(res) {
  const nRow = state.zones.rows.length, nCol = state.zones.cols.length, nMeas = state.zones.measures.length;
  const rows = res.rows || [];
  const measNames = state.zones.measures.map((m) => m.name);
  const SEP = String.fromCharCode(1);
  const cats = [], catIdx = new Map();
  const colKeys = [], colSeen = new Set();
  const vals = new Map();
  rows.forEach((r) => {
    const rk = []; for (let i = 0; i < nRow; i++) rk.push(r[i].formatted);
    const ck = []; for (let i = nRow; i < nRow + nCol; i++) ck.push(r[i].formatted);
    const rkS = rk.join(SEP) || "Total", ckS = ck.join(SEP);
    if (!catIdx.has(rkS)) { catIdx.set(rkS, cats.length); cats.push(rkS); }
    if (!colSeen.has(ckS)) { colSeen.add(ckS); colKeys.push(ck); }
    for (let m = 0; m < nMeas; m++) vals.set(catIdx.get(rkS) + SEP + ckS + SEP + m, num(r[nRow + nCol + m].value));
  });
  const series = [];
  const push = (name, ckS, m) => series.push({ name, values: cats.map((_, ci) => vals.get(ci + SEP + ckS + SEP + m) || 0) });
  if (nCol === 0) measNames.forEach((mn, m) => push(mn, "", m));
  else colKeys.forEach((ck) => measNames.forEach((mn, m) => push(ck.join(" / ") + (nMeas > 1 ? " · " + mn : ""), ck.join(SEP), m)));
  return { categories: cats.map((c) => c.split(SEP).join(" / ")), series };
}

function num(v) { const n = typeof v === "number" ? v : parseFloat(v); return isFinite(n) ? n : 0; }
function niceCeil(x) { const p = Math.pow(10, Math.floor(Math.log10(x))); const f = x / p; return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p; }
function fmtNum(v) { if (v >= 1e6) return (v / 1e6).toFixed(1) + "M"; if (v >= 1e3) return (v / 1e3).toFixed(1) + "k"; return String(Math.round(v * 100) / 100); }

function drawChart(type, data) {
  const canvas = $("#chart");
  const dpr = window.devicePixelRatio || 1;
  const cssW = canvas.clientWidth || 820, cssH = canvas.clientHeight || 360;
  canvas.width = cssW * dpr; canvas.height = cssH * dpr;
  const ctx = canvas.getContext("2d");
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cssW, cssH);
  ctx.font = "11px sans-serif";
  const { categories, series } = data;
  if (!categories.length || !series.length) { ctx.fillStyle = "#8b93a7"; ctx.fillText("sem dados", 20, 30); return; }

  const padL = 64, padR = 16, padT = 40, padB = 56;
  const x0 = padL, x1 = cssW - padR, y1 = cssH - padB, plotW = x1 - x0, plotH = y1 - padT;
  let max = 0; series.forEach((s) => s.values.forEach((v) => { if (v > max) max = v; }));
  const niceMax = niceCeil(max || 1);

  // gridlines + eixo Y
  ctx.strokeStyle = "#2a3040"; ctx.fillStyle = "#8b93a7"; ctx.textAlign = "right"; ctx.textBaseline = "middle";
  for (let g = 0; g <= 5; g++) {
    const y = y1 - plotH * g / 5;
    ctx.beginPath(); ctx.moveTo(x0, y); ctx.lineTo(x1, y); ctx.stroke();
    ctx.fillText(fmtNum(niceMax * g / 5), x0 - 6, y);
  }
  // legenda
  ctx.textAlign = "left"; ctx.textBaseline = "alphabetic"; let lx = padL, ly = 18;
  series.forEach((s, i) => {
    ctx.fillStyle = PALETTE[i % PALETTE.length]; ctx.fillRect(lx, ly - 8, 12, 12);
    ctx.fillStyle = "#dce1ea"; ctx.fillText(s.name, lx + 16, ly);
    lx += 30 + ctx.measureText(s.name).width; if (lx > x1 - 80) { lx = padL; ly += 16; }
  });
  // rótulos X
  const n = categories.length, slot = plotW / n;
  ctx.textAlign = "center"; ctx.textBaseline = "top"; ctx.fillStyle = "#8b93a7";
  categories.forEach((cat, ci) => {
    let label = cat.length > 14 ? cat.slice(0, 13) + "…" : cat;
    ctx.fillText(label, x0 + slot * (ci + 0.5), y1 + 6);
  });

  if (type === "bar") {
    const groupW = slot * 0.72, bw = groupW / series.length;
    categories.forEach((_, ci) => {
      const gx = x0 + slot * ci + (slot - groupW) / 2;
      series.forEach((s, si) => {
        const h = (s.values[ci] || 0) / niceMax * plotH;
        ctx.fillStyle = PALETTE[si % PALETTE.length];
        ctx.fillRect(gx + bw * si, y1 - h, Math.max(1, bw - 1), h);
      });
    });
  } else {
    series.forEach((s, si) => {
      const color = PALETTE[si % PALETTE.length];
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.beginPath();
      s.values.forEach((v, ci) => {
        const cx = x0 + slot * (ci + 0.5), cy = y1 - (v / niceMax) * plotH;
        ci === 0 ? ctx.moveTo(cx, cy) : ctx.lineTo(cx, cy);
      });
      ctx.stroke();
      ctx.fillStyle = color;
      s.values.forEach((v, ci) => {
        const cx = x0 + slot * (ci + 0.5), cy = y1 - (v / niceMax) * plotH;
        ctx.beginPath(); ctx.arc(cx, cy, 3, 0, Math.PI * 2); ctx.fill();
      });
    });
  }
}

// ---- drill-through ---------------------------------------------------------
async function drillCell(contextFilters) {
  const filters = contextFilters.concat(
    state.zones.filters.map((f) => ({ dimension: f.dimension, level: f.level, members: f.members || [] }))
  );
  setStatus("drill-through…");
  const { ok, body } = await api("/saiku/api/query/drillthrough", {
    method: "POST", headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cube: state.cube, filters, maxrows: 200 }),
  });
  if (!ok) { setStatus(body.error || "erro no drill-through", true); return; }
  setStatus(`${body.rows.length} linha(s) de fato`);
  openModal(body);
}

function gridCellFilters(td) {
  const ctx = state.gridCtx;
  if (!ctx) return null;
  const out = [];
  if (ctx.mode === "flat") {
    const row = ctx.rows[+td.dataset.row];
    ctx.levels.forEach((lv, k) => out.push({ dimension: lv.dimension, level: lv.level, members: [row[k].formatted] }));
  } else {
    const rk = ctx.rowKeys[+td.dataset.r], ck = ctx.colKeys[+td.dataset.c];
    ctx.rowLevels.forEach((lv, k) => out.push({ dimension: lv.dimension, level: lv.level, members: [rk[k]] }));
    ctx.colLevels.forEach((lv, k) => out.push({ dimension: lv.dimension, level: lv.level, members: [ck[k]] }));
  }
  return out;
}

function openModal(res) {
  const cols = res.columns || [], rows = res.rows || [];
  let html = "<table><thead><tr>" + cols.map((c) => `<th>${esc(c.name)}</th>`).join("") + "</tr></thead><tbody>";
  rows.forEach((r) => (html += "<tr>" + r.map((c) => `<td>${esc(c.formatted)}</td>`).join("") + "</tr>"));
  html += "</tbody></table>";
  if (!rows.length) html = '<div class="empty">nenhuma linha de fato neste contexto</div>';
  $("#modal-body").innerHTML = html;
  $("#modal").hidden = false;
}
function closeModal() { $("#modal").hidden = true; }

// ---- salvar / abrir consultas (localStorage) -------------------------------
function savedQueries() {
  try { return JSON.parse(localStorage.getItem("cubodw.queries") || "[]"); } catch { return []; }
}
function saveQuery() {
  if (!state.cube) return;
  const name = prompt("Nome da consulta:");
  if (!name) return;
  const list = savedQueries().filter((q) => q.name !== name);
  list.push({ name, cube: state.cube, zones: state.zones });
  localStorage.setItem("cubodw.queries", JSON.stringify(list));
  refreshOpenSelect();
  setStatus("consulta salva: " + name);
}
function refreshOpenSelect() {
  const sel = $("#open");
  sel.innerHTML = '<option value="">Abrir…</option>';
  savedQueries().forEach((q) => {
    const o = document.createElement("option");
    o.value = q.name; o.textContent = q.name;
    sel.appendChild(o);
  });
}
async function openQuery(name) {
  const q = savedQueries().find((x) => x.name === name);
  if (!q) return;
  $("#cube").value = q.cube;
  await loadSchema(q.cube);            // popula campos e zera as zonas
  state.zones = Object.assign(
    { rows: [], cols: [], measures: [], filters: [], order: [] },
    JSON.parse(JSON.stringify(q.zones)));
  renderZones();
  setStatus("consulta aberta: " + name);
}

// ---- exportar CSV ----------------------------------------------------------
function exportCSV() {
  const table = document.querySelector("#grid table");
  if (!table) { setStatus("nada para exportar", true); return; }
  const lines = [];
  table.querySelectorAll("tr").forEach((tr) => {
    const cells = Array.from(tr.querySelectorAll("th,td")).map((c) => csvCell(c.textContent));
    lines.push(cells.join(","));
  });
  downloadText("﻿" + lines.join("\r\n"), (state.cube || "cubodw") + ".csv", "text/csv");
  setStatus("CSV exportado");
}
function csvCell(s) {
  s = String(s == null ? "" : s);
  return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function downloadText(text, filename, mime) {
  const blob = new Blob([text], { type: mime + ";charset=utf-8" });
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}

// ---- modo MDX --------------------------------------------------------------
function setMode(mode) {
  const builder = mode === "builder";
  $("#zones-panel").hidden = !builder;
  $("#mdx-panel").hidden = builder;
  $("#run").hidden = !builder;
  document.querySelectorAll(".modes .seg").forEach((b) => b.classList.toggle("active", b.dataset.mode === mode));
}

function crossjoin(sets) {
  return sets.length === 1 ? sets[0] : `CrossJoin(${sets[0]}, ${crossjoin(sets.slice(1))})`;
}

// Gera um MDX a partir do estado do construtor (medidas em COLUMNS, níveis em ROWS).
function mdxFromBuilder() {
  if (!state.cube) return "";
  const measures = state.zones.measures.map((m) => `[Measures].[${m.name}]`);
  const rowSets = state.zones.rows.concat(state.zones.cols).map((r) => `[${r.dimension}].[${r.level}].Members`);
  let mdx = "SELECT";
  const parts = [];
  if (measures.length) parts.push(`  {${measures.join(", ")}} ON COLUMNS`);
  if (rowSets.length) parts.push(`  ${crossjoin(rowSets)} ON ROWS`);
  mdx += "\n" + parts.join(",\n") + `\nFROM [${state.cube}]`;
  const slicers = state.zones.filters
    .filter((f) => f.members && f.members.length)
    .map((f) => `[${f.dimension}].[${f.level}].[${f.members[0]}]`);
  if (slicers.length) mdx += `\nWHERE (${slicers.join(", ")})`;
  return mdx;
}

async function mdxValidate() {
  const mdx = $("#mdx-text").value.trim();
  if (!mdx) return;
  const { ok, body } = await api("/saiku/api/mdx/parse", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mdx }),
  });
  if (!ok) { setStatus((body.status || "erro") + ": " + (body.error || ""), true); return; }
  const axes = (body.axes || []).map((a) => a.name).join(", ");
  setStatus(`✓ válido · cubo ${body.cube}${body.cubeKnown ? "" : " (desconhecido!)"} · eixos: ${axes || "—"}`);
}

async function mdxExecute() {
  const mdx = $("#mdx-text").value.trim();
  if (!mdx) return;
  setStatus("executando MDX…");
  const { ok, body } = await api("/saiku/api/mdx/execute", {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ mdx }),
  });
  if (!ok) { setStatus((body.status ? body.status + ": " : "") + (body.error || "erro"), true); return; }
  // O CellSet do MDX só tem renderizador de grade — mostra o grid, mas SEM
  // gravar em state.view/segmentos: a visualização escolhida pelo usuário
  // permanece para quando ele voltar ao Construtor.
  $("#chart").hidden = true; $("#grid").hidden = false;
  $("#sql").textContent = body.sql || "";
  setStatus(`${(body.cells || []).length} célula(s)`);
  renderCellSet(body);
  // o textarea do MDX empurra o resultado para baixo da dobra em telas
  // menores — traz o resultado à vista para o retorno ser imediato
  document.querySelector(".result").scrollIntoView({ behavior: "smooth", block: "start" });
}

// Renderiza o CellSet do /mdx/execute (usa o grid de 2 eixos quando disponível).
function renderCellSet(cs) {
  const g = cs.grid;
  if (!g) {
    const n = (cs.axes || []).length;
    $("#grid").innerHTML = `<div class="empty">resultado com ${n} eixo(s) — use COLUMNS e ROWS para a grade</div>`;
    return;
  }
  let html = "<table><thead><tr><th></th>";
  g.columnHeaders.forEach((h) => (html += `<th class="measure">${esc(h)}</th>`));
  html += "</tr></thead><tbody>";
  (g.rowHeaders || []).forEach((rh, ri) => {
    html += `<tr><td>${esc(rh)}</td>`;
    (g.rows[ri] || []).forEach((v) => (html += `<td class="measure">${esc(v)}</td>`));
    html += "</tr>";
  });
  html += "</tbody></table>";
  $("#grid").innerHTML = html;
}

// ---- gerenciar cubos -------------------------------------------------------
const SCHEMA_EXAMPLE = `schema: Inventory
cubes:
  - name: WarehouseDemo
    fact: inventory_fact_1997
    defaultMeasure: Units Shipped
    measures:
      - {name: Units Shipped, column: units_shipped, agg: sum}
      - {name: Warehouse Sales, column: warehouse_sales, agg: sum, format: "#,###.00"}
    dimensions:
      - name: Store
        foreignKey: store_id
        table: store
        primaryKey: store_id
        levels:
          - {name: Country, column: store_country}
          - {name: State, column: store_state}
`;

const postJSON = (obj) => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });

async function openSchemas() {
  await renderSchemas();
  $("#schemas-modal").hidden = false;
  loadBuilderTables(); // construtor visual (idempotente)
}

// ---- construtor visual de cubos --------------------------------------------
// Fluxo: escolhe tabela/view → marca papéis dos campos (medida/dimensão) →
// nomeia → "Gerar YAML" preenche o editor abaixo (validar/adicionar seguem o
// pipeline normal de schemas). Dimensões saem degeneradas (colunas da própria
// tabela), sem JOIN — o engine agrupa e enumera membros direto na fonte.
const AGGS_BUILDER = [
  ["sum", "Soma"], ["avg", "Média"], ["count", "Contagem"],
  ["distinct-count", "Distintos"], ["min", "Mínimo"], ["max", "Máximo"],
];
let builderTablesLoaded = false;

function roleSugerido(c) {
  if (c.name === "id" || c.name.endsWith("_id")) return "ignorar";
  if (!c.numeric) return "dimensao";
  // inteiros "categóricos" comuns lêem melhor como dimensão
  if (/(^|_)(ano|mes|exercicio|numero|nivel|bimestre|trimestre|semestre)($|_)/.test(c.name)) return "dimensao";
  return "medida";
}

async function loadBuilderTables() {
  if (builderTablesLoaded) return;
  const sel = $("#b-table");
  const { ok, body } = await api("/saiku/api/db/tables");
  if (!ok || !Array.isArray(body)) {
    sel.innerHTML = '<option value="">— sem acesso aos metadados —</option>';
    return;
  }
  builderTablesLoaded = true;
  const porSchema = {};
  for (const t of body) (porSchema[t.schema] = porSchema[t.schema] || []).push(t);
  sel.innerHTML = '<option value="">— selecione —</option>' +
    Object.keys(porSchema).sort().map((sc) =>
      `<optgroup label="${esc(sc)}">` + porSchema[sc].map((t) =>
        `<option value="${esc(t.schema)}.${esc(t.name)}">${esc(t.name)}${t.type === "view" ? " · view" : ""}</option>`
      ).join("") + `</optgroup>`
    ).join("");
}

async function loadBuilderCols() {
  const alvo = $("#b-table").value;
  const wrap = $("#b-cols");
  wrap.innerHTML = "";
  if (!alvo) return;
  const i = alvo.indexOf(".");
  const schema = alvo.slice(0, i), table = alvo.slice(i + 1);
  const { ok, body } = await api(
    `/saiku/api/db/columns?schema=${encodeURIComponent(schema)}&table=${encodeURIComponent(table)}`);
  if (!ok || !Array.isArray(body)) {
    wrap.innerHTML = '<div class="empty">erro ao listar colunas</div>';
    return;
  }
  const aggOpts = AGGS_BUILDER.map(([v, l]) => `<option value="${v}">${l}</option>`).join("");
  wrap.innerHTML =
    `<div class="b-row b-head"><span>Campo</span><span>Papel</span><span>Agregador</span><span>Nome de exibição</span></div>` +
    body.map((c, idx) => {
      const role = roleSugerido(c);
      return `<div class="b-row" data-col="${esc(c.name)}">
        <span class="b-col">${esc(c.name)} <em>${esc(c.dataType)}</em></span>
        <select class="b-role">
          <option value="ignorar"${role === "ignorar" ? " selected" : ""}>ignorar</option>
          <option value="medida"${role === "medida" ? " selected" : ""}${c.numeric ? "" : " disabled"}>medida</option>
          <option value="dimensao"${role === "dimensao" ? " selected" : ""}>dimensão</option>
        </select>
        <select class="b-agg"${role === "medida" ? "" : " hidden"}>${aggOpts}</select>
        <input class="b-label" type="text" value="${esc(rotuloBonito(c.name))}">
      </div>`;
    }).join("");
}

// "valor_empenhado" → "Valor Empenhado"
function rotuloBonito(coluna) {
  return coluna.replace(/_/g, " ").replace(/\b\w/g, (m) => m.toUpperCase());
}

function yamlStr(s) {
  return '"' + String(s).replace(/\\/g, "\\\\").replace(/"/g, '\\"') + '"';
}

function gerarYamlBuilder() {
  const alvo = $("#b-table").value;
  const nome = $("#b-name").value.trim();
  const status = $("#b-status");
  if (!alvo) { status.textContent = "escolha uma tabela ou view"; return; }
  if (!nome) { status.textContent = "dê um nome ao cubo"; return; }
  const i = alvo.indexOf(".");
  const schema = alvo.slice(0, i), table = alvo.slice(i + 1);

  const medidas = [], dims = [];
  $("#b-cols").querySelectorAll(".b-row[data-col]").forEach((row) => {
    const col = row.dataset.col;
    const role = row.querySelector(".b-role").value;
    const rotulo = row.querySelector(".b-label").value.trim() || rotuloBonito(col);
    if (role === "medida") {
      const agg = row.querySelector(".b-agg").value;
      medidas.push({ col, rotulo, agg });
    } else if (role === "dimensao") {
      dims.push({ col, rotulo });
    }
  });
  if (!medidas.length) { status.textContent = "marque ao menos um campo como medida"; return; }
  if (!dims.length) { status.textContent = "marque ao menos um campo como dimensão"; return; }

  const linhas = [];
  linhas.push(`schema: ${yamlStr(nome)}`);
  linhas.push("cubes:");
  linhas.push(`  - name: ${yamlStr(nome)}`);
  linhas.push(`    fact: ${yamlStr(table)}`);
  linhas.push(`    factSchema: ${yamlStr(schema)}`);
  linhas.push(`    defaultMeasure: ${yamlStr(medidas[0].rotulo)}`);
  linhas.push("    measures:");
  for (const m of medidas) {
    const fmt = (m.agg === "count" || m.agg === "distinct-count") ? "" : ', format: "#,###.00"';
    linhas.push(`      - {name: ${yamlStr(m.rotulo)}, column: ${yamlStr(m.col)}, agg: ${m.agg}${fmt}}`);
  }
  linhas.push("    dimensions:");
  for (const d of dims) {
    // dimensão degenerada: sem table/foreignKey — a coluna vive na própria fonte
    linhas.push(`      - name: ${yamlStr(d.rotulo)}`);
    linhas.push("        levels:");
    linhas.push(`          - {name: ${yamlStr(d.rotulo)}, column: ${yamlStr(d.col)}}`);
  }
  $("#schema-text").value = linhas.join("\n") + "\n";
  status.textContent = `YAML gerado (${medidas.length} medida(s), ${dims.length} dimensão(ões)) — valide e adicione abaixo.`;
  schemaStatus("", "");
}
async function renderSchemas() {
  const { ok, body } = await api("/saiku/api/schemas");
  const list = $("#schemas-list");
  if (!ok || !Array.isArray(body)) { list.innerHTML = '<div class="empty">erro ao listar</div>'; return; }
  list.innerHTML = body.map((s) => `
    <div class="sch">
      <div class="sch-head"><b>${esc(s.name)}</b>
        <button class="del" data-schema="${esc(s.name)}">remover</button></div>
      <div class="cubes">${(s.cubes || []).map((c) => `<span class="cube" title="${c.measures} medidas · ${c.dimensions} dim.">${esc(c.name)}</span>`).join("")}</div>
    </div>`).join("");
}
function schemaStatus(msg, kind) {
  const el = $("#schema-status");
  el.textContent = msg;
  el.className = "schema-status" + (kind ? " " + kind : "");
}
async function validateSchema() {
  const { ok, body } = await api("/saiku/api/schemas/validate", postJSON({ content: $("#schema-text").value }));
  if (ok && body.valid) {
    schemaStatus(`válido ✓ — será salvo como schema "${body.schema.name}": ${(body.schema.cubes || []).map((c) => c.name).join(", ")}`, "ok");
  } else schemaStatus(body.error || "inválido", "err");
}
async function addSchema() {
  const { ok, body } = await api("/saiku/api/schemas", postJSON({ content: $("#schema-text").value }));
  if (!ok) { schemaStatus(body.error || "falha ao adicionar", "err"); return; }
  schemaStatus(`adicionado ✓ — cubos: ${(body.schema.cubes || []).map((c) => c.name).join(", ")}`, "ok");
  $("#schema-text").value = "";
  await renderSchemas();
  await loadCubes();
}
async function deleteSchema(name) {
  if (!confirm(`Remover o schema "${name}" e seus cubos?`)) return;
  const { ok, body } = await api("/saiku/api/schemas/" + encodeURIComponent(name), { method: "DELETE" });
  if (!ok) { schemaStatus(body.error || "falha ao remover", "err"); return; }
  await renderSchemas();
  await loadCubes();
}

// ---- boot ------------------------------------------------------------------
setupZones();
$("#cube").addEventListener("change", (e) => loadSchema(e.target.value));
$("#run").addEventListener("click", run);
$("#toggle-sql").addEventListener("click", () => {
  const el = $("#sql"); el.hidden = !el.hidden;
});
// Só os segmentos de VISUALIZAÇÃO (data-view). Os botões de modo
// Construtor/MDX também têm a classe .seg — sem o escopo, o clique neles
// apagava o active da visualização e punha state.view=undefined, e o
// resultado pulava para o gráfico de Linhas ao alternar de modo.
document.querySelectorAll(".seg[data-view]").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".seg[data-view]").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    state.view = btn.dataset.view;
    if (state.last) renderResult(state.last);
  });
});
window.addEventListener("resize", () => {
  if (state.last && state.view !== "table") drawChart(state.view, buildChartData(state.last));
});
$("#grid").addEventListener("click", (e) => {
  const th = e.target.closest("th.sortable");
  if (th) { setSort(+th.dataset.col); return; }
  const pg = e.target.closest("[data-page]");
  if (pg && !pg.disabled) {
    if (pg.dataset.page === "prev") state.page--; else state.page++;
    renderFlatView();
    return;
  }
  const td = e.target.closest("td.clickable");
  if (!td) return;
  const filters = gridCellFilters(td);
  if (filters) drillCell(filters);
});
$("#save").addEventListener("click", saveQuery);
$("#open").addEventListener("change", (e) => { if (e.target.value) openQuery(e.target.value); });
$("#modal-close").addEventListener("click", closeModal);
$("#modal").addEventListener("click", (e) => { if (e.target.id === "modal") closeModal(); });
document.querySelectorAll(".modes .seg").forEach((b) => b.addEventListener("click", () => setMode(b.dataset.mode)));
$("#mdx-run").addEventListener("click", mdxExecute);
$("#mdx-validate").addEventListener("click", mdxValidate);
$("#mdx-from-builder").addEventListener("click", () => { $("#mdx-text").value = mdxFromBuilder(); setStatus("MDX gerado do construtor"); });
$("#export-csv").addEventListener("click", exportCSV);
$("#manage").addEventListener("click", openSchemas);
$("#schemas-close").addEventListener("click", () => { $("#schemas-modal").hidden = true; });
$("#b-table").addEventListener("change", loadBuilderCols);
$("#b-gerar").addEventListener("click", gerarYamlBuilder);
$("#b-cols").addEventListener("change", (e) => {
  // papel → mostra/esconde o agregador da linha
  if (e.target.classList.contains("b-role")) {
    const agg = e.target.closest(".b-row").querySelector(".b-agg");
    if (agg) agg.hidden = e.target.value !== "medida";
  }
});
$("#schema-validate").addEventListener("click", validateSchema);
$("#schema-add").addEventListener("click", addSchema);
$("#schema-example").addEventListener("click", () => { $("#schema-text").value = SCHEMA_EXAMPLE; schemaStatus(""); });
$("#schemas-list").addEventListener("click", (e) => {
  const b = e.target.closest("[data-schema]");
  if (b) deleteSchema(b.dataset.schema);
});
refreshOpenSelect();
loadCubes();
