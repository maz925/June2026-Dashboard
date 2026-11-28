const test = require("node:test");
const assert = require("node:assert/strict");
const { enlargedChartSize } = require("../dashboard-logic.js");

test("desktop charts enlarge to about 95vw by 90vh and stay vector sized", () => {
  const size = enlargedChartSize({ width: 1440, height: 1100 });
  assert.equal(size.phone, false);
  assert.equal(size.frameWidth, 1368);
  assert.equal(size.frameHeight, 990);
  assert.equal(size.chartWidth, 1304);
  assert.ok(size.chartHeight > 700);
});

test("phone charts use the full screen, including landscape width", () => {
  const portrait = enlargedChartSize({ width: 390, height: 844 });
  assert.equal(portrait.phone, true);
  assert.equal(portrait.frameWidth, 390);
  assert.equal(portrait.frameHeight, 844);
  assert.equal(portrait.chartWidth, 362);

  const landscape = enlargedChartSize({ width: 844, height: 390 });
  assert.equal(landscape.phone, false);
  assert.equal(landscape.frameWidth, Math.round(844 * 0.95));
  assert.ok(landscape.chartWidth > portrait.chartWidth);
});
