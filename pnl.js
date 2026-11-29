const ADMIN_EMAIL = "maz.hagemrad@ufcgym.com.au";
const logic = window.PnlLogic;

const money = new Intl.NumberFormat("en-AU", { style: "currency", currency: "AUD", maximumFractionDigits: 0 });
const state = {
  revenue: [],
  model: { loaded: false },
  revenueUpdated: null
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
  if (signedInEmail() !== ADMIN_EMAIL) return;
  admin.hidden = false;
  document.querySelector("#pnlAdminForm").addEventListener("submit", storeCostModel);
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
  document.querySelector("#pnlEmpty").hidden = loaded;
  document.querySelector("#pnlApp").hidden = !loaded;
  window.DashboardUI?.paintFreshness(state.revenueUpdated, "pnl-v1");
  const status = document.querySelector("#connectionStatus");
  const source = document.querySelector("#sourceName");
  if (status) status.textContent = state.revenue.length ? "Live Hapana data" : "No stored revenue";
  if (source) source.textContent = loaded ? "Private cost model" : "Cost model not loaded";
  if (!loaded) return;

  document.querySelector("#pnlDisclaimer").textContent = disclaimer();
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
  chartRows.set(name, chronological);
  const width = options.width || 720;
  const height = options.height || 240;
  const enlarged = Boolean(options.enlarged);
  const charts = chronological.length
    ? `${barChart({ rows: chronological, title: `${name} revenue and accounting breakeven`, width, height, bars: "revenue", line: "accountingBreakeven", barLabel: "Revenue", lineLabel: "Accounting breakeven", anchorZero: false })}
       ${barChart({ rows: chronological, title: `${name} net profit`, width, height: Math.max(220, height), bars: "netProfit", barLabel: "Net profit", anchorZero: true })}`
    : `<p class="trend-empty">No modelled weeks in this range.</p>`;
  return `
    <article class="graph-card${enlarged ? "" : " is-expandable"}" ${enlarged ? "" : `tabindex="0" role="button" data-club="${escapeHtml(name)}" aria-label="Enlarge chart: ${escapeHtml(name)}"`}>
      <div class="trend-head">
        <h3>${escapeHtml(name)}</h3>
        ${enlarged ? "" : `<span class="expand-icon" aria-hidden="true">Expand</span>`}
      </div>
      <div class="pnl-charts">${charts}</div>
      <p class="note">Revenue bars are DD plus POS. The line is accounting breakeven. Profit bars above zero are a profit, and bars below zero are a loss.</p>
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
  return [...document.querySelectorAll(".graph-card.is-expandable")];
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
  const size = window.DashboardLogic.enlargedChartSize({ width: window.innerWidth, height: window.innerHeight });
  chartLightboxTitle.textContent = name;
  chartLightboxBody.innerHTML = chartCard(name, [...(chartRows.get(name) || [])].reverse(), {
    enlarged: true,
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
  return `<tr class="${escapeHtml(row.emphasis)}"><th scope="row">${escapeHtml(row.label)}</th><td class="num">${statementMoney(row.amount)}</td><td class="num">${statementPercent(row.pct)}</td></tr>`;
}

function statementMoney(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const formatted = money.format(Math.abs(value));
  return value < 0 ? `(${formatted})` : formatted;
}

function statementPercent(value) {
  if (value === null || value === undefined || !Number.isFinite(Number(value))) return "—";
  const formatted = `${Math.abs(value).toLocaleString("en-AU", { maximumFractionDigits: 1 })}%`;
  return value < 0 ? `(${formatted})` : formatted;
}

function statementCsv(rows) {
  const lines = ["Description,Amount,% of revenue"];
  rows.forEach((row) => {
    if (row.emphasis === "section") {
      lines.push(`"${row.label.replace(/"/g, "\"\"")}",,`);
      return;
    }
    lines.push(`"${row.label.replace(/"/g, "\"\"")}",${row.amount ?? ""},${row.pct ?? ""}`);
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
  render();
});

init();
