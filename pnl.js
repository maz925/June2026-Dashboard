const logic = window.PnlLogic;
const VIEW_STORAGE_KEY = "ufcgym-pnl-view";

const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const state = {
  revenue: [],
  model: { loaded: false },
  revenueUpdated: null,
  xero: { clubs: {} },
  operatingRows: [],
  operatingCaption: ""
};

const clubFilter = document.querySelector("#clubFilter");
const weekRange = document.querySelector("#weekRange");
const WEEK_STORAGE_KEY = "ufcgym-pnl-weeks";
const chartRows = new Map();
let chartLightboxIndex = 0;
let chartLightboxOpener = null;

async function init() {
  try {
    window.DashboardUI?.showStatus("Loading profit and loss…");
    await window.dashboardAuth?.ready;
    await load();
    setupClubs();
    restoreWeekFilter();
    restoreView();
    setupAdmin();
    render();
    document.body.classList.remove("dashboard-pending");
    window.DashboardUI?.hideStatus();
    window.dashboardAuth?.logView?.({ page: "P&L", view: weekRange.value, club: "All Clubs" });
  } catch (error) {
    document.body.classList.remove("dashboard-pending");
    window.DashboardUI?.showStatus(error.message || "Profit and loss could not load.", "error");
  }
}

async function load() {
  const fetchImpl = window.DashboardUI?.fetch || fetch;
  const revenueResponse = await fetchImpl("/api/hapana", { headers: { "Accept": "application/json" } });
  if (!revenueResponse.ok) throw new Error("Revenue could not be loaded");
  const revenuePayload = await revenueResponse.json();
  state.revenue = Array.isArray(revenuePayload.rolling) ? revenuePayload.rolling : [];
  state.revenueUpdated = revenuePayload.updated || null;
  const modelResponse = await fetchImpl("/api/pnl-cost-model", { headers: { "Accept": "application/json" } });
  state.model = modelResponse.ok ? await modelResponse.json() : { loaded: false };
  const xeroResponse = await fetchImpl("/api/pnl-xero?stored=1", { headers: { Accept: "application/json" } });
  state.xero = xeroResponse.ok ? await xeroResponse.json() : { clubs: {} };
}

function setupClubs() {
  const clubs = ["All Clubs", ...logic.CLUBS];
  clubFilter.multiple = true;
  clubFilter.size = Math.min(5, clubs.length);
  clubFilter.innerHTML = clubs.map((club) => `<option value="${escapeHtml(club)}"${club === "All Clubs" ? " selected" : ""}>${escapeHtml(club)}</option>`).join("");
  window.DashboardUI?.installClubFilter(clubFilter);
}

function setupAdmin() {
  const admin = document.querySelector("#pnlAdmin");
  if (!window.PnlAdmin?.isPnlAdmin(signedInEmail())) return;
  admin.hidden = false;
  document.querySelector("#pnlAdminForm").addEventListener("submit", storeCostModel);
  document.querySelector("#pnlOwnerForm").addEventListener("submit", storeOwnerInputs);
  document.querySelector("#pnlOwnerForm").addEventListener("click", onOwnerFormClick);
  document.querySelector("#pnlOwnerForm").addEventListener("change", syncAmountCaption);
  document.querySelector("#pnlXeroPull").hidden = false;
  document.querySelector("#pullXero").addEventListener("click", pullXeroData);
  syncPullWeeks();
  renderOwnerForm();
}

function defaultPullWeeks() {
  const period = selectedPeriod();
  if (period === "12") return 12;
  if (period === "26") return 26;
  if (period === "fytd" || period === "all") return 52;
  return 8;
}

function syncPullWeeks() {
  const select = document.querySelector("#xeroPullWeeks");
  if (!select) return;
  select.value = String(defaultPullWeeks());
}

function selectedPullWeeks() {
  const chosen = Number(document.querySelector("#xeroPullWeeks")?.value);
  return [8, 12, 26, 52].includes(chosen) ? chosen : defaultPullWeeks();
}

async function pullXeroData() {
  const button = document.querySelector("#pullXero");
  const status = document.querySelector("#pnlXeroStatus");
  const select = document.querySelector("#xeroPullWeeks");
  button.disabled = true;
  if (select) select.disabled = true;
  const total = selectedPullWeeks();
  const batchSize = 8;
  const batches = Math.ceil(total / batchSize);
  const failures = [];
  let clubs = [];
  let updated = "";
  try {
    for (let index = 0; index < batches; index += 1) {
      const count = Math.min(batchSize, total - index * batchSize);
      const skip = index * batchSize;
      status.textContent = `Pulling from Xero… batch ${index + 1} of ${batches}`;
      const response = await (window.DashboardUI?.fetch || fetch)(`/api/pnl-xero?weeks=${count}&skip=${skip}`, {
        method: "POST",
        headers: { Accept: "application/json" }
      });
      const payload = await response.json().catch(() => ({}));
      const completed = response.ok || response.status === 207;
      if (!completed) {
        status.textContent = payload.error || "Xero data could not be pulled.";
        return;
      }
      if (Array.isArray(payload.clubs) && payload.clubs.length) clubs = payload.clubs;
      if (payload.updated) updated = payload.updated;
      (payload.failures || []).forEach((failure) => failures.push(failure));
    }
    status.textContent = xeroPullResult({ clubs, updated, failures });
    await loadStoredXero();
    render();
  } catch (error) {
    status.textContent = "Xero data could not be pulled.";
  } finally {
    button.disabled = false;
    if (select) select.disabled = false;
  }
}

function xeroPullResult(payload) {
  const clubs = Array.isArray(payload.clubs) ? payload.clubs.filter(Boolean) : [];
  const when = payload.updated ? formatStamp(payload.updated) : "";
  const failures = (Array.isArray(payload.failures) ? payload.failures : []).map((failure) => {
    const club = failure?.club || "A club";
    const message = failure?.error || "Xero request failed";
    return `${club}: ${message}`;
  });
  const stored = `Xero data stored${when ? ` ${when}` : ""}${clubs.length ? ` for ${clubs.join(", ")}` : ""}.`;
  return failures.length ? `${stored} ${failures.join(" ")}` : stored;
}

function formatStamp(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return formatIso(value);
  return date.toLocaleString("en-AU", { timeZone: "Australia/Sydney", dateStyle: "medium", timeStyle: "short" });
}

async function loadStoredXero() {
  const fetchImpl = window.DashboardUI?.fetch || fetch;
  const xeroResponse = await fetchImpl("/api/pnl-xero?stored=1", { headers: { Accept: "application/json" } });
  if (xeroResponse.ok) state.xero = await xeroResponse.json();
}

async function storeCostModel(event) {
  event.preventDefault();
  const status = document.querySelector("#pnlAdminStatus");
  let body;
  try {
    body = JSON.parse(document.querySelector("#pnlAdminJson").value);
  } catch (error) {
    status.textContent = "Cost model must be JSON.";
    return;
  }
  const response = await (window.DashboardUI?.fetch || fetch)("/api/pnl-cost-model", {
    method: "POST",
    headers: { "Content-Type": "application/json", "Accept": "application/json" },
    body: JSON.stringify(body)
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    status.textContent = payload.error || "Cost model could not be stored.";
    return;
  }
  document.querySelector("#pnlAdminJson").value = "";
  status.textContent = "Cost model stored.";
  await load();
  renderOwnerForm();
  render();
}

function signedInEmail() {
  try {
    const profile = JSON.parse(sessionStorage.getItem("ufcgym_google_profile") || "null");
    return String(profile?.email || "").trim().toLowerCase();
  } catch (error) {
    return "";
  }
}

function selectedClubs() {
  const values = [...clubFilter.selectedOptions].map((option) => option.value);
  if (!values.length || values.includes("All Clubs")) return logic.CLUBS.slice();
  return logic.CLUBS.filter((club) => values.includes(club));
}

function restoreWeekFilter() {
  const saved = logic.normaliseWeekFilter(localStorage.getItem(WEEK_STORAGE_KEY));
  if ([...weekRange.options].some((option) => option.value === saved)) weekRange.value = saved;
}

function selectedPeriod() {
  return logic.normaliseWeekFilter(weekRange.value);
}

function filteredSeries(clubs) {
  const endings = new Set(logic.periodWeekEndings(
    clubs.flatMap((club) => modelledWeeks(club).map((week) => week.weekEnding)),
    selectedPeriod()
  ));
  return clubs.map((club) => ({
    club,
    weeks: modelledWeeks(club).filter((week) => endings.has(week.weekEnding))
  }));
}

function render() {
  const loaded = Boolean(state.model?.loaded && state.model.sets?.length);
  const operatingOn = loaded && operatingReady();
  document.querySelector("#pnlEmpty").hidden = loaded;
  document.querySelector("#pnlApp").hidden = !loaded;
  document.querySelector("#operatingBlock").hidden = !operatingOn;
  document.querySelector("#viewFilterLabel").hidden = !operatingOn;
  document.querySelector("#monthFilterLabel").hidden = !operatingOn || selectedView() !== "monthly";
  const modelled = document.querySelector("#modelledBlock");
  const inputsMissing = loaded && !operatingOn;
  document.querySelector("#pnlInputsBanner").hidden = !inputsMissing;
  document.querySelector("#modelledSummary").textContent = inputsMissing
    ? "Owner inputs not stored — showing modelled averages"
    : "Modelled averages from the cost model";
  modelled.classList.toggle("modelled-primary", !operatingOn);
  if (operatingOn) modelled.removeAttribute("open");
  else modelled.setAttribute("open", "");
  window.DashboardUI?.paintFreshness(state.revenueUpdated, "pnl-v1");
  const status = document.querySelector("#connectionStatus");
  const source = document.querySelector("#sourceName");
  if (status) status.textContent = state.revenue.length ? "Live Hapana data" : "No stored revenue";
  if (source) {
    source.textContent = operatingOn
      ? `Hapana revenue${state.xero?.updated ? ` · Xero ${formatIso(state.xero.updated)}` : " · Xero not stored"}`
      : (loaded ? "Private cost model" : "Cost model not loaded");
  }
  if (!loaded) return;

  document.querySelector("#pnlDisclaimer").textContent = operatingOn ? operatingDisclaimer() : disclaimer();
  const clubs = selectedClubs();
  const series = filteredSeries(clubs);
  const portfolio = portfolioWeeks(series);
  const showTotal = clubs.length > 1;
  const summaryWeeks = showTotal ? portfolio : series[0].weeks;
  document.querySelector("#pnlSummary").innerHTML = summaryCards(summaryWeeks, clubs);
  renderStatement(series, showTotal ? portfolio : null);
  chartRows.clear();
  document.querySelector("#pnlCharts").innerHTML = [
    ...series.map((item) => chartCard(item.club, item.weeks)),
    showTotal ? chartCard("All clubs", portfolio) : ""
  ].join("");
  document.querySelector("#pnlTable").innerHTML = detailTable(showTotal ? [{ club: "All clubs", weeks: portfolio }, ...series] : series);
  if (operatingOn) renderOperating();
}

function disclaimer() {
  const asAt = formatIso(state.model.asAt);
  const note = `Costs are modelled weekly averages from Xero P&L Nov 2025–Oct 2026, not live Xero. Cost model as at ${asAt}.`;
  return state.model.sourceNote ? `${note} ${state.model.sourceNote}` : note;
}

function modelledWeeks(club) {
  return state.revenue
    .filter((row) => row.club === club && Number.isFinite(Number(row.ddActual)) && Number.isFinite(Number(row.posActual)))
    .sort((a, b) => String(b.weekEnding).localeCompare(String(a.weekEnding)))
    .map((row) => {
      const costs = logic.costsFor(state.model, club, row.weekEnding);
      const result = costs ? logic.weekResult({
        revenue: Number(row.ddActual) + Number(row.posActual),
        fixedCashWeekly: costs.fixedCashWeekly,
        depreciationWeekly: costs.depreciationWeekly,
        variablePct: costs.variablePct
      }) : null;
      return {
        club,
        weekEnding: row.weekEnding,
        dateFrom: row.dateFrom,
        dateTo: row.dateTo,
        dd: Number(row.ddActual),
        pos: Number(row.posActual),
        costs,
        result
      };
    })
    .filter((row) => row.result);
}

function portfolioWeeks(series) {
  const byWeek = new Map();
  series.forEach((item) => {
    item.weeks.forEach((week) => {
      const list = byWeek.get(week.weekEnding) || [];
      list.push({ ...week.result, dateFrom: week.dateFrom, dateTo: week.dateTo, weekEnding: week.weekEnding });
      byWeek.set(week.weekEnding, list);
    });
  });
  return [...byWeek.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([weekEnding, rows]) => ({
      club: "All clubs",
      weekEnding,
      dateFrom: rows[0].dateFrom,
      dateTo: rows[0].dateTo,
      result: logic.portfolioWeek(rows)
    }))
    .filter((row) => row.result);
}

function summaryCards(weeks, clubs) {
  if (!weeks.length) return `<p class="trend-empty">No stored weeks in this period have a cost model yet.</p>`;
  const summary = logic.summarise(weeks.map((week) => ({ ...week.result, weekEnding: week.weekEnding })));
  const last = summary.last;
  const comparison = targetSentence(last.accountingBreakeven, last.weekEnding || weeks[0].weekEnding, clubs);
  const periodNet = logic.round2(weeks.reduce((sum, week) => sum + Number(week.result.netProfit || 0), 0));
  return [
    card("Last week net profit", money.format(last.netProfit), `<span class="status ${last.status.level}">${escapeHtml(last.status.label)}</span>`),
    card("Last week cash profit", money.format(last.cashProfit)),
    card(`${periodLabelFor(selectedPeriod())} net profit`, money.format(periodNet), `<span class="mini-label">${weeks.length} week${weeks.length === 1 ? "" : "s"}</span>`),
    card("Gap to breakeven", gapText(last.accountingGap), `<span class="mini-label">Last week in the selection</span>`),
    card("Accounting breakeven", money.format(last.accountingBreakeven), `<span class="mini-label">${escapeHtml(comparison)}</span>`)
  ].join("");
}

function card(label, value, extra = "") {
  return `<article><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>${extra}</article>`;
}

function targetSentence(breakeven, weekEnding, clubs) {
  const targets = clubs.map((club) => window.DDTargets?.forClub(club, weekEnding)).filter(Boolean);
  if (!targets.length) return "Floor, Target 1 and Target 2 are direct debit. Breakeven is total revenue.";
  const summed = {
    floor: targets.reduce((sum, item) => sum + item.floor, 0),
    target1: targets.reduce((sum, item) => sum + item.target1, 0),
    target2: targets.reduce((sum, item) => sum + item.target2, 0)
  };
  const comparison = logic.targetComparison(breakeven, summed);
  if (!comparison) return "Floor, Target 1 and Target 2 are direct debit. Breakeven is total revenue.";
  return `DD Floor is ${comparison.floorShare}% of this breakeven, Target 1 is ${comparison.target1Share}%, Target 2 is ${comparison.target2Share}%. Those targets are direct debit. Breakeven is total revenue.`;
}

function gapText(gap) {
  if (gap > 0) return `${money.format(gap)} above breakeven`;
  if (gap < 0) return `${money.format(Math.abs(gap))} below breakeven`;
  return "At breakeven";
}

function chartCard(name, weeks, options = {}) {
  const chronological = [...weeks].reverse();
  const chartKey = options.chartKey || `modelled:${name}`;
  const mode = options.mode || "modelled";
  chartRows.set(chartKey, chronological);
  const width = options.width || 720;
  const height = options.height || 240;
  const enlarged = Boolean(options.enlarged);
  const lineField = Object.prototype.hasOwnProperty.call(options, "line") ? options.line : "accountingBreakeven";
  const charts = chronological.length
    ? `${barChart({ rows: chronological, title: `${name} revenue`, width, height, bars: "revenue", line: lineField, barLabel: "Revenue", lineLabel: lineField ? (options.lineLabel || "Accounting breakeven") : "", anchorZero: false })}
       ${barChart({ rows: chronological, title: `${name} net profit`, width, height: Math.max(220, height), bars: "netProfit", barLabel: mode === "operating" ? "Net operating profit" : "Net profit", anchorZero: true })}`
    : `<p class="trend-empty">No weeks in this range.</p>`;
  const note = options.note || "Revenue bars are DD plus POS. The line is accounting breakeven. Profit bars above zero are a profit, and bars below zero are a loss.";
  return `
    <article class="graph-card${enlarged ? "" : " is-expandable"}" ${enlarged ? "" : `tabindex="0" role="button" data-club="${escapeHtml(name)}" data-chart-key="${escapeHtml(chartKey)}" data-mode="${escapeHtml(mode)}" aria-label="Enlarge chart: ${escapeHtml(name)}"`}>
      <div class="trend-head">
        <h3>${escapeHtml(name)}</h3>
        ${enlarged ? "" : `<span class="expand-icon" aria-hidden="true">Expand</span>`}
      </div>
      <div class="pnl-charts">${charts}</div>
      <p class="note">${escapeHtml(note)}</p>
    </article>
  `;
}

function barChart({ rows, title, width, height, bars, line, barLabel, lineLabel, anchorZero }) {
  const dark = document.documentElement.dataset.theme === "dark";
  const values = rows.map((row) => Number(row.result[bars]));
  const lineValues = line ? rows.map((row) => Number(row.result[line])).filter(Number.isFinite) : [];
  const domain = logic.chartDomain([...values.filter(Number.isFinite), ...lineValues], { anchorZero: Boolean(anchorZero), padRatio: 0.1 });
  const pad = { top: 22, right: 12, bottom: 32, left: 78 };
  const plotWidth = width - pad.left - pad.right;
  const plotHeight = height - pad.top - pad.bottom;
  const span = domain.max - domain.min || 1;
  const y = (value) => pad.top + plotHeight - ((value - domain.min) / span) * plotHeight;
  const slot = plotWidth / Math.max(rows.length, 1);
  const barWidth = Math.max(3, Math.min(slot * 0.62, 28));
  const grid = domain.ticks.map((tick) => `
    <line class="trend-grid" x1="${pad.left}" y1="${y(tick)}" x2="${width - pad.right}" y2="${y(tick)}"></line>
    <text class="trend-label" x="${pad.left - 8}" y="${y(tick) + 4}" text-anchor="end">${escapeHtml(money.format(tick))}</text>
  `).join("");
  const labelStep = Math.max(1, Math.ceil(rows.length / Math.max(2, Math.floor(plotWidth / 36))));
  const labels = rows.map((row, index) => {
    if (index % labelStep !== 0 && index !== rows.length - 1) return "";
    const x = pad.left + slot * index + slot / 2;
    return `<text class="trend-label" x="${x}" y="${height - 8}" text-anchor="middle">${escapeHtml(compactDate(row.weekEnding))}</text>`;
  }).join("");
  const baseline = anchorZero ? y(0) : y(domain.min);
  const rects = rows.map((row, index) => {
    const value = values[index];
    if (!Number.isFinite(value)) return "";
    const x = pad.left + slot * index + (slot - barWidth) / 2;
    const origin = anchorZero ? 0 : domain.min;
    const top = y(Math.max(value, origin));
    const bottom = y(Math.min(value, origin));
    const colour = bars === "netProfit" ? (value < 0 ? "#b4232c" : "#0c6b3c") : (dark ? "#f4f6f8" : "#1c2128");
    const tip = `${barLabel}, ${periodLabel(row)}: ${money.format(value)}. ${row.result.status.label}.`;
    return `<rect x="${x}" y="${top}" width="${barWidth}" height="${Math.max(1, bottom - top)}" fill="${colour}"><title>${escapeHtml(tip)}</title></rect>`;
  }).join("");
  const constantLine = lineValues.length && lineValues.every((value) => Math.abs(value - lineValues[0]) < 0.5);
  const lineLabelValue = constantLine ? money.format(lineValues[0]) : "";
  const linePath = lineValues.length ? `<path class="trend-target" d="${lineValues.map((value, index) => `${index === 0 ? "M" : "L"} ${pad.left + slot * index + slot / 2},${y(value)}`).join(" ")}" stroke="#7a4e00" stroke-width="2" fill="none" stroke-dasharray="6 4"></path>
    <text class="trend-label" x="${width - pad.right - 4}" y="${Math.max(pad.top + 12, y(lineValues[lineValues.length - 1]) - 6)}" text-anchor="end">${escapeHtml(lineLabelValue || money.format(lineValues[lineValues.length - 1]))}</text>` : "";
  const axisBreak = domain.breaksAxis ? `<path d="M ${pad.left - 7} ${y(domain.min) - 10} l 7 3.5 l -7 3.5 l 7 3.5" fill="none" stroke="currentColor" stroke-width="1.4"></path>` : "";
  const legend = `<span><i class="trend-swatch" style="background:${bars === "netProfit" ? "#0c6b3c" : "#1c2128"}"></i>${escapeHtml(barLabel)}</span>`
    + (bars === "netProfit" ? `<span><i class="trend-swatch" style="background:#b4232c"></i>Loss</span>` : "")
    + (lineLabel ? `<span><i class="trend-swatch" style="background:repeating-linear-gradient(90deg,#7a4e00 0 6px,transparent 6px 10px)"></i>${escapeHtml(lineLabel)}${lineLabelValue ? ` ${escapeHtml(lineLabelValue)}` : ""}</span>` : "");
  const axisNote = domain.breaksAxis ? `<p class="pnl-axis-note">Axis does not start at $0.</p>` : "";
  return `
    <svg viewBox="0 0 ${width} ${height}" role="img" aria-label="${escapeHtml(title)}">
      ${grid}
      <line class="trend-axis" x1="${pad.left}" y1="${baseline}" x2="${width - pad.right}" y2="${baseline}"></line>
      ${axisBreak}
      ${labels}
      ${rects}
      ${linePath}
    </svg>
    ${axisNote}
    <div class="trend-legend">${legend}</div>
  `;
}

function detailTable(groups) {
  const rows = groups.flatMap((group) => group.weeks.map((week) => ({ ...week, club: group.club })));
  if (!rows.length) return `<p class="trend-empty">No modelled weeks in this range.</p>`;
  return `<table>
    <thead><tr><th scope="col">Club</th><th scope="col">Week</th><th scope="col">Revenue</th><th scope="col">Cash profit</th><th scope="col">Net profit</th><th scope="col">Gap to breakeven</th><th scope="col">Status</th></tr></thead>
    <tbody>${rows.map((row) => `<tr>
      <th scope="row">${escapeHtml(row.club)}</th>
      <td>${escapeHtml(periodLabel(row))}</td>
      <td>${escapeHtml(money.format(row.result.revenue))}</td>
      <td>${escapeHtml(money.format(row.result.cashProfit))}</td>
      <td>${escapeHtml(money.format(row.result.netProfit))}</td>
      <td>${escapeHtml(gapText(row.result.accountingGap))}</td>
      <td><span class="status ${row.result.status.level}">${escapeHtml(row.result.status.label)}</span></td>
    </tr>`).join("")}</tbody>
  </table>`;
}

function periodLabel(row) {
  if (row.dateFrom && row.dateTo) return `${row.dateFrom} to ${row.dateTo}`;
  return formatIso(row.weekEnding);
}

function compactDate(iso) {
  const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return "";
  return `${Number(match[3])}/${Number(match[2])}`;
}

function formatIso(iso) {
  const match = String(iso || "").match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!match) return String(iso || "");
  return new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])))
    .toLocaleDateString("en-AU", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" })
    .replace("Sept", "Sep");
}

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;"
  }[char]));
}

const chartLightbox = document.querySelector("#chartLightbox");
const chartLightboxDialog = document.querySelector("#chartLightboxDialog");
const chartLightboxTitle = document.querySelector("#chartLightboxTitle");
const chartLightboxBody = document.querySelector("#chartLightboxBody");
const chartLightboxStatus = document.querySelector("#chartLightboxStatus");

function expandableCharts() {
  return [...document.querySelectorAll(".graph-card.is-expandable")].filter((card) => card.offsetParent !== null);
}

function openChartLightbox(card) {
  const cards = expandableCharts();
  const index = cards.indexOf(card);
  if (index < 0) return;
  chartLightboxOpener = card;
  chartLightboxIndex = index;
  chartLightbox.hidden = false;
  document.body.classList.add("chart-open");
  renderEnlargedChart();
  chartLightbox.querySelector("[data-close='button']")?.focus();
}

function renderEnlargedChart() {
  const card = expandableCharts()[chartLightboxIndex];
  if (!card) return closeChartLightbox();
  const name = card.dataset.club;
  const chartKey = card.dataset.chartKey || `modelled:${name}`;
  const operatingMode = card.dataset.mode === "operating";
  const size = window.DashboardLogic.enlargedChartSize({ width: window.innerWidth, height: window.innerHeight });
  chartLightboxTitle.textContent = name;
  chartLightboxBody.innerHTML = chartCard(name, [...(chartRows.get(chartKey) || [])].reverse(), {
    enlarged: true,
    chartKey,
    mode: card.dataset.mode || "modelled",
    line: operatingMode ? null : "accountingBreakeven",
    note: operatingMode ? "Revenue bars are Hapana direct debit plus POS. Profit bars are net operating profit." : undefined,
    width: size.chartWidth,
    height: Math.max(220, Math.round(size.chartHeight / 2))
  });
  chartLightboxStatus.textContent = `Chart ${chartLightboxIndex + 1} of ${expandableCharts().length}`;
}

function closeChartLightbox() {
  if (!chartLightbox || chartLightbox.hidden) return;
  chartLightbox.hidden = true;
  document.body.classList.remove("chart-open");
  chartLightboxBody.innerHTML = "";
  const opener = chartLightboxOpener;
  chartLightboxOpener = null;
  opener?.focus();
}

function stepChart(direction) {
  const cards = expandableCharts();
  if (!cards.length) return;
  chartLightboxIndex = (chartLightboxIndex + direction + cards.length) % cards.length;
  renderEnlargedChart();
}

document.addEventListener("click", (event) => {
  const card = event.target.closest?.(".graph-card.is-expandable");
  if (!card || chartLightbox?.contains(event.target)) return;
  openChartLightbox(card);
});

document.addEventListener("keydown", (event) => {
  const card = event.target.closest?.(".graph-card.is-expandable");
  if (card && (event.key === "Enter" || event.key === " ")) {
    event.preventDefault();
    openChartLightbox(card);
    return;
  }
  if (!chartLightbox || chartLightbox.hidden) return;
  if (event.key === "Escape") {
    event.preventDefault();
    closeChartLightbox();
    return;
  }
  if (event.key === "ArrowRight") {
    event.preventDefault();
    stepChart(1);
    return;
  }
  if (event.key === "ArrowLeft") {
    event.preventDefault();
    stepChart(-1);
    return;
  }
  if (event.key !== "Tab") return;
  const focusable = [...chartLightboxDialog.querySelectorAll("button")].filter((node) => !node.disabled);
  if (!focusable.length) return;
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
});

chartLightbox?.addEventListener("click", (event) => {
  if (event.target.closest("[data-close]")) closeChartLightbox();
  const step = event.target.closest("[data-step]");
  if (step) stepChart(Number(step.dataset.step));
});

function renderStatement(series, portfolio) {
  const clubs = series.map((item) => item.club);
  const periods = series.map((item) => {
    const parts = item.weeks
      .filter((week) => week.costs)
      .map((week) => logic.clubPeriod(week.costs, [{ dd: week.dd, pos: week.pos }]));
    return logic.combinePeriods(parts, { weekCount: parts.length });
  }).filter(Boolean);
  const period = periods.length === 1 ? periods[0] : logic.combinePeriods(periods);
  const rows = logic.statementTable(period);
  const weekCount = portfolio ? portfolio.length : (series[0]?.weeks.length || 0);
  const caption = document.querySelector("#statementCaption");
  caption.textContent = period
    ? `${selectionLabel(clubs)} · ${periodLabelFor(selectedPeriod())} · ${weekCount} week${weekCount === 1 ? "" : "s"}`
    : "No modelled weeks in this period.";
  state.statementCaption = caption.textContent;
  document.querySelector("#statementTable").innerHTML = rows.length ? statementHtml(rows) : `<p class="trend-empty">No modelled weeks in this period.</p>`;
  state.statementRows = rows;
}

function selectionLabel(clubs) {
  if (clubs.length === logic.CLUBS.length) return "All clubs";
  if (clubs.length === 1) return clubs[0];
  return clubs.join(", ");
}

function periodLabelFor(period) {
  return {
    week: "Last week",
    4: "Last 4 weeks",
    12: "Last 12 weeks",
    26: "Last 26 weeks",
    fytd: "Financial year to date, from 1 July",
    all: "All stored weeks"
  }[period] || "Selected period";
}

function statementHtml(rows) {
  return `<table class="pnl-statement-table">
    <thead><tr><th scope="col">Description</th><th class="num" scope="col">Amount</th><th class="num" scope="col">% of revenue</th></tr></thead>
    <tbody>${rows.filter((row) => row.emphasis !== "footer").map((row) => statementRow(row)).join("")}</tbody>
    <tfoot>${rows.filter((row) => row.emphasis === "footer").map((row) => statementRow(row)).join("")}</tfoot>
  </table>`;
}

function statementRow(row) {
  if (row.emphasis === "section") return `<tr class="section"><th scope="colgroup" colspan="3">${escapeHtml(row.label)}</th></tr>`;
  return `<tr class="${escapeHtml(row.emphasis)}"><th scope="row">${escapeHtml(row.label)}</th><td class="num">${statementAmount(row)}</td><td class="num">${statementPercent(row.pct, row.partial)}</td></tr>`;
}

function statementMoney(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const formatted = money.format(Math.abs(value));
  return value < 0 ? `(${formatted})` : formatted;
}

function statementAmount(row) {
  if (row.note && (row.amount == null || !Number.isFinite(Number(row.amount)))) return escapeHtml(row.note);
  const formatted = statementMoney(row.amount);
  return row.partial ? `${formatted} partial` : formatted;
}

function statementPercent(value, partial) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const formatted = `${Math.abs(value).toLocaleString("en-AU", { maximumFractionDigits: 1 })}%`;
  const text = value < 0 ? `(${formatted})` : formatted;
  return partial ? `${text} partial` : text;
}

function statementCsv(rows) {
  const lines = ["Description,Amount,% of revenue"];
  rows.forEach((row) => {
    if (row.emphasis === "section") {
      lines.push(`"${row.label.replace(/"/g, "\"\"")}",,`);
      return;
    }
    const amount = row.note ? `"${row.note.replace(/"/g, "\"\"")}"` : (row.amount ?? "");
    lines.push(`"${row.label.replace(/"/g, "\"\"")}",${amount},${row.pct ?? ""}`);
  });
  return lines.join("\n");
}

document.querySelector("#copyStatement").addEventListener("click", async () => {
  const text = statementCsv(state.statementRows || []);
  try {
    await navigator.clipboard.writeText(text);
    document.querySelector("#statementCaption").textContent = `${state.statementCaption} Copied.`;
  } catch (error) {
    document.querySelector("#statementCaption").textContent = `${state.statementCaption} Copy failed. Use Download CSV.`;
  }
});
document.querySelector("#downloadStatement").addEventListener("click", () => {
  const blob = new Blob([statementCsv(state.statementRows || [])], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "profit-and-loss.csv";
  link.click();
  URL.revokeObjectURL(url);
});

function operatingApi() {
  return window.PnlOperating;
}

function operatingReady() {
  return Boolean(state.model?.operating?.clubs && operatingApi());
}

function selectedView() {
  return document.querySelector("#pnlView")?.value === "monthly" ? "monthly" : "weekly";
}

function restoreView() {
  const saved = localStorage.getItem(VIEW_STORAGE_KEY);
  if (saved === "monthly" || saved === "weekly") document.querySelector("#pnlView").value = saved;
}

function operatingDisclaimer() {
  return "Membership is Hapana direct debit and other revenue is Hapana POS. Royalty is converted from USD at the stored AUD per USD rate and is GST-free. Rent is entered ex GST. Other owner amounts default to inc GST and are shown ex GST. Xero lines are already ex GST and refresh on the Thursday pull, not when this page opens.";
}

function revenueWeeks(club) {
  const engine = operatingApi();
  const byEnding = new Map();
  state.revenue
    .filter((row) => row.club === club && Number.isFinite(Number(row.ddActual)) && Number.isFinite(Number(row.posActual)))
    .forEach((row) => {
      const weekEnding = String(row.weekEnding || "").slice(0, 10);
      if (!weekEnding || byEnding.has(weekEnding)) return;
      byEnding.set(weekEnding, {
        club,
        weekEnding,
        dateFrom: row.dateFrom || engine.addDays(weekEnding, -6),
        dateTo: row.dateTo || weekEnding,
        dd: Number(row.ddActual),
        pos: Number(row.posActual)
      });
    });
  return [...byEnding.values()].sort((a, b) => b.weekEnding.localeCompare(a.weekEnding));
}

function selectedOperatingSeries(clubs) {
  const endings = logic.periodWeekEndings(
    clubs.flatMap((club) => revenueWeeks(club).map((week) => week.weekEnding)),
    selectedPeriod()
  );
  return clubs.map((club) => {
    const byEnding = new Map(revenueWeeks(club).map((week) => [week.weekEnding, week]));
    return {
      club,
      weeks: endings.map((weekEnding) => byEnding.get(weekEnding) || {
        club,
        weekEnding,
        dateFrom: operatingApi().addDays(weekEnding, -6),
        dateTo: weekEnding,
        dd: 0,
        pos: 0
      })
    };
  });
}

function renderOperating() {
  const engine = operatingApi();
  const clubs = selectedClubs();
  const series = selectedOperatingSeries(clubs);
  const view = selectedView();
  document.querySelector("#operatingDetailHeading").textContent = view === "monthly" ? "Monthly detail" : "Weekly detail";
  if (view === "monthly") populateMonths(series.flatMap((item) => item.weeks));
  const month = view === "monthly" ? (document.querySelector("#monthFilter").value || "all") : "all";
  const built = series.map((item) => engine.buildClubPeriod({
    club: item.club,
    operating: state.model.operating,
    weeks: item.weeks,
    xeroClub: state.xero?.clubs?.[item.club] || null,
    view,
    month
  })).filter(Boolean);
  const period = built.length === 1 ? built[0] : engine.combinePeriods(built);
  const rows = engine.statementRows(period);
  const caption = operatingCaption(period, clubs, view);
  document.querySelector("#operatingCaption").textContent = caption;
  state.operatingCaption = caption;
  document.querySelector("#operatingTable").innerHTML = rows.length
    ? statementHtml(rows)
    : `<p class="trend-empty">No weeks in this period.</p>`;
  state.operatingRows = rows;
  document.querySelector("#operatingNote").textContent = operatingNote(period, built);
  document.querySelector("#operatingSummary").innerHTML = operatingCards(period);
  const chartSeries = view === "monthly" ? monthlySeries(series, month) : series.map((item) => ({
    club: item.club,
    weeks: weeklyPoints(item)
  }));
  const showTotal = clubs.length > 1;
  document.querySelector("#operatingCharts").innerHTML = [
    ...chartSeries.map((item) => operatingChart(item.club, item.weeks)),
    showTotal ? operatingChart("All clubs", portfolioOperatingPoints(chartSeries)) : ""
  ].join("");
  document.querySelector("#operatingDetail").innerHTML = operatingDetailTable(chartSeries);
}

function operatingCaption(period, clubs, view) {
  const month = view === "monthly"
    ? (period?.month ? formatMonth(period.month) : "All months in range")
    : "";
  const basis = view === "monthly"
    ? "Revenue is day-prorated when a Mon–Sun week crosses a month, and a week inside the month counts in full. Owner lines use the monthly rate times the share of the month included."
    : "Owner lines use the weekly rate times the week count. A monthly owner amount converts with × 12/52.";
  return `${selectionLabel(clubs)} · ${view === "monthly" ? "Monthly" : "Weekly"}${month ? ` · ${month}` : ""} · ${periodLabelFor(selectedPeriod())}. ${basis}`;
}

function operatingNote(period, clubPeriods) {
  const warnings = new Set(period?.warnings || []);
  const parts = ["Amounts are AUD ex GST. Consulting percent uses Hapana revenue only. Xero other income is below net operating profit. Labour is Xero wages and super, allocated by day, plus workers compensation."];
  const coverage = operatingApi()?.coverageNotes?.(clubPeriods || [period]) || [];
  if (coverage.length) parts.push(coverage.join(" "));
  if (warnings.has("xero-missing") || warnings.has("labour-missing")) parts.push("Xero labour has not been stored yet.");
  if (warnings.has("labour-partial")) parts.push("Xero labour covers only part of this range, so the labour percentages are partial.");
  if (warnings.has("xero-partial")) parts.push("The Xero P&L is missing for some weeks in this range.");
  const failed = [...new Set((state.xero?.failures || []).map((failure) => failure.club).filter(Boolean))];
  if (failed.length) parts.push(`The last Xero pull reported a problem for ${failed.join(", ")}.`);
  return parts.join(" ");
}

function operatingCards(period) {
  if (!period) return `<p class="trend-empty">No weeks in this period.</p>`;
  const pct = (value, partial) => value == null ? "—" : `${value.toLocaleString("en-AU", { maximumFractionDigits: 1 })}%${partial ? " partial" : ""}`;
  return [
    card("Revenue", money.format(period.revenue)),
    card("Net operating profit", money.format(period.netOperatingProfit)),
    card("Labour % as booked", pct(period.labourBookedPct, period.labourPartial)),
    card("Labour % recharge-adjusted", pct(period.labourAdjustedPct, period.labourPartial))
  ].join("");
}

function weeklyPoints(item) {
  const engine = operatingApi();
  return item.weeks.map((week) => pointFromPeriod(
    week.weekEnding,
    week.dateFrom,
    week.dateTo,
    engine.buildClubPeriod({
      club: item.club,
      operating: state.model.operating,
      weeks: [week],
      xeroClub: state.xero?.clubs?.[item.club] || null,
      view: "weekly"
    })
  )).filter((row) => row.result);
}

function monthlySeries(series, month) {
  const engine = operatingApi();
  const months = month === "all" ? engine.monthsTouched(series.flatMap((item) => item.weeks)) : [month];
  return series.map((item) => ({
    club: item.club,
    weeks: months.map((key) => {
      const end = monthEnd(key);
      return pointFromPeriod(end, `${key}-01`, end, engine.buildClubPeriod({
        club: item.club,
        operating: state.model.operating,
        weeks: item.weeks,
        xeroClub: state.xero?.clubs?.[item.club] || null,
        view: "monthly",
        month: key
      }), formatMonth(key));
    }).filter((row) => row.result)
  }));
}

function pointFromPeriod(weekEnding, dateFrom, dateTo, period, label = "") {
  if (!period) return { weekEnding, dateFrom, dateTo, label, result: null };
  const net = period.netOperatingProfit;
  return {
    weekEnding,
    dateFrom,
    dateTo,
    label,
    result: {
      revenue: period.revenue,
      netProfit: net,
      status: {
        level: net > 0 ? "green" : net < 0 ? "red" : "amber",
        label: net > 0 ? "Profit" : net < 0 ? "Loss" : "Breakeven"
      }
    }
  };
}

function portfolioOperatingPoints(series) {
  const byKey = new Map();
  series.forEach((item) => {
    item.weeks.forEach((week) => {
      if (!week.result) return;
      const list = byKey.get(week.weekEnding) || [];
      list.push(week);
      byKey.set(week.weekEnding, list);
    });
  });
  return [...byKey.entries()]
    .sort((a, b) => b[0].localeCompare(a[0]))
    .map(([weekEnding, rows]) => {
      const revenue = logic.round2(rows.reduce((sum, row) => sum + row.result.revenue, 0));
      const net = logic.round2(rows.reduce((sum, row) => sum + row.result.netProfit, 0));
      return pointFromPeriod(weekEnding, rows[0].dateFrom, rows[0].dateTo, {
        revenue,
        netOperatingProfit: net
      }, rows[0].label);
    });
}

function operatingChart(name, weeks) {
  return chartCard(name, weeks.filter((week) => week.result), {
    mode: "operating",
    chartKey: `operating:${name}`,
    line: null,
    note: "Revenue bars are Hapana direct debit plus POS. Profit bars are net operating profit."
  });
}

function operatingDetailTable(series) {
  const rows = series.flatMap((group) => group.weeks.filter((week) => week.result).map((week) => ({ ...week, club: group.club })));
  if (!rows.length) return `<p class="trend-empty">No periods in this range.</p>`;
  return `<table>
    <thead><tr><th scope="col">Club</th><th scope="col">Period</th><th scope="col">Revenue</th><th scope="col">Net operating profit</th><th scope="col">Status</th></tr></thead>
    <tbody>${rows.map((row) => `<tr>
      <th scope="row">${escapeHtml(row.club)}</th>
      <td>${escapeHtml(row.label || periodLabel(row))}</td>
      <td>${escapeHtml(money.format(row.result.revenue))}</td>
      <td>${escapeHtml(money.format(row.result.netProfit))}</td>
      <td><span class="status ${row.result.status.level}">${escapeHtml(row.result.status.label)}</span></td>
    </tr>`).join("")}</tbody>
  </table>`;
}

function populateMonths(weeks) {
  const select = document.querySelector("#monthFilter");
  const previous = select.value || "all";
  const months = operatingApi().monthsTouched(weeks);
  select.innerHTML = `<option value="all">All months in range</option>${months.map((month) => `<option value="${month}">${escapeHtml(formatMonth(month))}</option>`).join("")}`;
  if ([...select.options].some((option) => option.value === previous)) select.value = previous;
}

function formatMonth(month) {
  const [year, monthNumber] = String(month || "").split("-").map(Number);
  if (!year || !monthNumber) return String(month || "");
  return new Date(Date.UTC(year, monthNumber - 1, 1))
    .toLocaleDateString("en-AU", { month: "long", year: "numeric", timeZone: "UTC" });
}

function monthEnd(month) {
  const [year, monthNumber] = month.split("-").map(Number);
  const last = new Date(Date.UTC(year, monthNumber, 0)).getUTCDate();
  return `${month}-${String(last).padStart(2, "0")}`;
}

function renderOwnerForm() {
  const engine = operatingApi();
  if (!engine || !document.querySelector("#pnlOwnerClubs")) return;
  const inputs = state.model?.operating || {};
  document.querySelector("#pnlAudPerUsd").value = inputs.audPerUsd ? String(inputs.audPerUsd) : "";
  document.querySelector("#pnlOwnerClubs").innerHTML = engine.CLUBS.map((club) => ownerClub(club, inputs.clubs?.[club], engine)).join("");
  const subscriptions = engine.CLUBS.flatMap((club) => (inputs.clubs?.[club]?.subscriptions || []).map((item) => ({ ...item, club })));
  document.querySelector("#pnlOwnerSubscriptions").innerHTML = subscriptions.map((item) => subscriptionRow(item, engine)).join("");
  document.querySelector("#pnlOwnerRecharges").innerHTML = (inputs.recharges || []).map((item) => rechargeRow(item, engine)).join("");
}

function ownerClub(club, source, engine) {
  const lines = engine.LINE_DEFS.map((def) => ownerLine(club, def, source?.lines?.[def.key] || {})).join("");
  return `<fieldset class="owner-club"><legend>${escapeHtml(club)}</legend>${lines}</fieldset>`;
}

function frequencyWord(value) {
  return value === "monthly" ? "Monthly" : "Weekly";
}

function amountCaption(base, frequency) {
  return `${base} · ${frequencyWord(frequency)}`;
}

function amountField(base, frequency, value, label) {
  return `<label class="owner-amount"><span data-amount-caption data-amount-base="${escapeHtml(base)}">${escapeHtml(amountCaption(base, frequency))}</span><input data-field="amount" inputmode="decimal" value="${escapeHtml(value)}" aria-label="${escapeHtml(label || amountCaption(base, frequency))}"></label>`;
}

function ownerLine(club, def, line) {
  const gst = def.key === "royalty" ? "free" : (line.gst || def.gst);
  const frequency = line.frequency || def.frequency;
  const base = `${def.label}${def.currency === "USD" ? " (USD)" : ""}`;
  const percent = def.percent
    ? `<label><span>Percent of revenue</span><input data-field="percent" inputmode="decimal" value="${escapeHtml(line.percentOfRevenue ? String(roundPercent(line.percentOfRevenue)) : "")}" aria-label="${escapeHtml(def.label)} percent"></label>`
    : "";
  return `<div class="owner-line" data-club="${escapeHtml(club)}" data-line="${def.key}">
    ${amountField(base, frequency, amountValue(line.amount), `${club} ${def.label}`)}
    ${percent}
    <label><span>Frequency</span><select data-field="frequency" aria-label="${escapeHtml(def.label)} frequency">${frequencyOptions(frequency)}</select></label>
    <label><span>GST</span><select data-field="gst" aria-label="${escapeHtml(def.label)} GST"${def.key === "royalty" ? " disabled" : ""}>${gstOptions(gst)}</select></label>
  </div>`;
}

function subscriptionRow(item, engine) {
  return `<div class="owner-repeat" data-kind="subscription">
    ${clubSelect(item?.club || engine.CLUBS[0], "club", "Subscription club", engine)}
    <label><span>Name</span><input data-field="label" value="${escapeHtml(item?.label || "")}" aria-label="Subscription name"></label>
    ${amountField("Amount", item?.frequency || "monthly", amountValue(item?.amount), "Subscription amount")}
    <label><span>Frequency</span><select data-field="frequency">${frequencyOptions(item?.frequency || "monthly")}</select></label>
    <label><span>GST</span><select data-field="gst">${gstOptions(item?.gst || "inc")}</select></label>
    <button type="button" class="remove-row">Remove</button>
  </div>`;
}

function rechargeRow(item, engine) {
  return `<div class="owner-repeat" data-kind="recharge">
    <label><span>Label</span><input data-field="label" value="${escapeHtml(item?.label || "")}" aria-label="Recharge label"></label>
    ${clubSelect(item?.fromClub || engine.CLUBS[0], "fromClub", "Recharge from club", engine)}
    ${clubSelect(item?.toClub || engine.CLUBS[1], "toClub", "Recharge to club", engine)}
    ${amountField("Amount", item?.frequency || "weekly", amountValue(item?.amount), "Recharge amount")}
    <label><span>Frequency</span><select data-field="frequency">${frequencyOptions(item?.frequency || "weekly")}</select></label>
    <label><span>GST</span><select data-field="gst">${gstOptions(item?.gst || "inc")}</select></label>
    <button type="button" class="remove-row">Remove</button>
  </div>`;
}

function clubSelect(selected, field, label, engine) {
  return `<label><span>${escapeHtml(label)}</span><select data-field="${field}" aria-label="${escapeHtml(label)}">${engine.CLUBS.map((club) => `<option value="${escapeHtml(club)}"${club === selected ? " selected" : ""}>${escapeHtml(club)}</option>`).join("")}</select></label>`;
}

function gstOptions(selected) {
  return [["inc", "Inc GST"], ["ex", "Ex GST"], ["free", "GST-free"]]
    .map(([value, label]) => `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`)
    .join("");
}

function frequencyOptions(selected) {
  return [["weekly", "Weekly"], ["monthly", "Monthly"]]
    .map(([value, label]) => `<option value="${value}"${value === selected ? " selected" : ""}>${label}</option>`)
    .join("");
}

function amountValue(value) {
  const number = Number(value);
  return Number.isFinite(number) && number !== 0 ? String(value) : "";
}

function roundPercent(share) {
  return Math.round(Number(share) * 10000) / 100;
}

function syncAmountCaption(event) {
  const select = event.target;
  if (select?.dataset?.field !== "frequency") return;
  const caption = select.closest(".owner-line, .owner-repeat")?.querySelector("[data-amount-caption]");
  if (!caption) return;
  caption.textContent = amountCaption(caption.dataset.amountBase || "Amount", select.value);
}

function onOwnerFormClick(event) {
  const engine = operatingApi();
  if (!engine) return;
  if (event.target.id === "addSubscription") {
    document.querySelector("#pnlOwnerSubscriptions").insertAdjacentHTML("beforeend", subscriptionRow({}, engine));
  }
  if (event.target.id === "addRecharge") {
    document.querySelector("#pnlOwnerRecharges").insertAdjacentHTML("beforeend", rechargeRow({}, engine));
  }
  if (event.target.classList?.contains("remove-row")) event.target.closest(".owner-repeat")?.remove();
}

async function storeOwnerInputs(event) {
  event.preventDefault();
  const status = document.querySelector("#pnlOwnerStatus");
  if (!state.model?.sets?.length) {
    status.textContent = "Store a cost model before owner inputs.";
    return;
  }
  clearOwnerRowErrors();
  let operatingInputs;
  try {
    operatingInputs = readOwnerForm();
  } catch (error) {
    if (error.row) showOwnerRowError(error.row, error.message);
    status.textContent = error.message || "Owner inputs could not be read.";
    return;
  }
  const response = await (window.DashboardUI?.fetch || fetch)("/api/pnl-cost-model", {
    method: "POST",
    headers: { "Content-Type": "application/json", Accept: "application/json" },
    body: JSON.stringify({
      asAt: state.model.asAt,
      sourceNote: state.model.sourceNote || "",
      sets: state.model.sets,
      operating: operatingInputs
    })
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    status.textContent = response.status === 401
      ? "Your entries are still on the form. Sign in and click Store again."
      : (payload.error || "Owner inputs could not be stored.");
    return;
  }
  status.textContent = "Owner inputs stored.";
  await load();
  renderOwnerForm();
  render();
}

function readOwnerForm() {
  const engine = operatingApi();
  const clubs = {};
  engine.CLUBS.forEach((club) => {
    clubs[club] = { lines: {}, subscriptions: [] };
  });
  document.querySelectorAll("#pnlOwnerClubs .owner-line").forEach((row) => {
    const key = row.dataset.line;
    const def = engine.LINE_DEFS.find((line) => line.key === key);
    const line = {
      amount: readNumber(fieldValue(row, "amount")),
      frequency: fieldValue(row, "frequency"),
      gst: key === "royalty" ? "free" : fieldValue(row, "gst")
    };
    if (def?.currency) line.currency = "USD";
    if (def?.percent) {
      const points = readNumber(fieldValue(row, "percent"));
      if (points < 0 || points > 100) throw new Error("Consulting percent must be from 0 to 100.");
      line.percentOfRevenue = points / 100;
    }
    clubs[row.dataset.club].lines[key] = line;
  });
  document.querySelectorAll("#pnlOwnerSubscriptions .owner-repeat").forEach((row) => {
    const label = String(fieldValue(row, "label") || "").trim();
    const amount = readNumber(fieldValue(row, "amount"));
    if (!label && !amount) return;
    if (!label || label.length > 60) {
      const error = new Error("Enter a subscription name of 1 to 60 characters.");
      error.row = row;
      throw error;
    }
    const club = fieldValue(row, "club");
    clubs[club].subscriptions.push({
      label,
      amount,
      frequency: fieldValue(row, "frequency"),
      gst: fieldValue(row, "gst")
    });
  });
  const recharges = [];
  document.querySelectorAll("#pnlOwnerRecharges .owner-repeat").forEach((row) => {
    const label = String(fieldValue(row, "label") || "").trim();
    const amount = readNumber(fieldValue(row, "amount"));
    if (!label && !amount) return;
    recharges.push({
      label,
      fromClub: fieldValue(row, "fromClub"),
      toClub: fieldValue(row, "toClub"),
      amount,
      frequency: fieldValue(row, "frequency"),
      gst: fieldValue(row, "gst")
    });
  });
  return {
    audPerUsd: readNumber(document.querySelector("#pnlAudPerUsd").value),
    clubs,
    recharges
  };
}

function fieldValue(row, name) {
  return row.querySelector(`[data-field="${name}"]`)?.value;
}

function clearOwnerRowErrors() {
  document.querySelectorAll(".owner-row-error").forEach((node) => node.remove());
}

function showOwnerRowError(row, message) {
  const note = document.createElement("p");
  note.className = "owner-row-error";
  note.setAttribute("role", "alert");
  note.textContent = message;
  row.appendChild(note);
}

function readNumber(value) {
  if (String(value ?? "").trim() === "") return 0;
  const number = Number(value);
  if (!Number.isFinite(number)) throw new Error("Enter amounts as numbers.");
  return number;
}

clubFilter.addEventListener("change", () => {
  render();
  window.dashboardAuth?.logView?.({
    page: "P&L",
    view: weekRange.value,
    club: selectedClubs().length === logic.CLUBS.length ? "All Clubs" : selectedClubs().join(", ")
  });
});
weekRange.addEventListener("change", () => {
  localStorage.setItem(WEEK_STORAGE_KEY, selectedPeriod());
  syncPullWeeks();
  render();
});
document.querySelector("#pnlView").addEventListener("change", () => {
  localStorage.setItem(VIEW_STORAGE_KEY, selectedView());
  render();
});
document.querySelector("#monthFilter").addEventListener("change", () => render());
document.querySelector("#copyOperating").addEventListener("click", async () => {
  const text = statementCsv(state.operatingRows || []);
  const caption = document.querySelector("#operatingCaption");
  try {
    await navigator.clipboard.writeText(text);
    caption.textContent = `${state.operatingCaption} Copied.`;
  } catch (error) {
    caption.textContent = `${state.operatingCaption} Copy failed. Use Download CSV.`;
  }
});
document.querySelector("#downloadOperating").addEventListener("click", () => {
  const blob = new Blob([statementCsv(state.operatingRows || [])], { type: "text/csv" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = "operating-profit-and-loss.csv";
  link.click();
  URL.revokeObjectURL(url);
});

init();
