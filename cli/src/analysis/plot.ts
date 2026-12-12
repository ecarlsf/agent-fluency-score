/**
 * Every attempt, per task and tool, as a static SVG. No plotting dependency. No composite score, no ranking.
 *
 * Marks: filled circle = cost to pass (log scale); cross in the top band = never passed;
 * hollow square in the bottom band = a void attempt. A void has no cost to pass, so it sits in a band, not on the scale.
 * Within a column, attempts are spread sideways by repetition number so that equal values stay visible.
 */
import { TASKS, TOOLS, TOOL_NAMES } from "./constants.js";
import type { StudyResult } from "./study.js";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

export function attemptsSvg(s: StudyResult): string {
  const panelW = 230;
  const left = 100;
  const top = 75;
  const plotH = 300;
  const neverY = top - 25;
  const voidY = top + plotH + 30;
  const width = left + panelW * TASKS.length + 20;
  const height = voidY + 105;

  const finite = s.slots.filter((x) => x.valid && x.costToPass !== null && Number.isFinite(x.costToPass)).map((x) => x.costToPass!);
  const lo = finite.length ? Math.min(...finite) : 0.1;
  const hi = finite.length ? Math.max(...finite) : 10;
  const lmin = Math.log10(Math.max(lo, 1e-3)) - 0.1;
  const lmax = Math.log10(Math.max(hi, lo * 1.01, 1e-3)) + 0.1;
  const y = (v: number) => top + plotH - ((Math.log10(v) - lmin) / (lmax - lmin)) * plotH;

  const out: string[] = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="Helvetica, Arial, sans-serif" font-size="11">`);
  out.push(`<rect width="100%" height="100%" fill="#ffffff"/>`);
  if (s.notAResult) out.push(`<text x="${width / 2}" y="16" text-anchor="middle" font-size="14" font-weight="bold" fill="#b00020">NOT A RESULT</text>`);

  // y axis ticks at 1, 2, 5 x 10^k
  const ticks: number[] = [];
  for (let k = Math.floor(lmin); k <= Math.ceil(lmax); k++) for (const m of [1, 2, 5]) { const v = m * 10 ** k; if (Math.log10(v) >= lmin && Math.log10(v) <= lmax) ticks.push(v); }
  for (const v of ticks) {
    out.push(`<line x1="${left - 4}" x2="${width - 20}" y1="${y(v).toFixed(1)}" y2="${y(v).toFixed(1)}" stroke="#e6e6e6"/>`);
    out.push(`<text x="${left - 8}" y="${(y(v) + 4).toFixed(1)}" text-anchor="end" fill="#444">$${v >= 1 ? v.toFixed(0) : v.toFixed(v >= 0.1 ? 1 : 2)}</text>`);
  }
  out.push(`<text x="14" y="${top + plotH / 2}" transform="rotate(-90 14 ${top + plotH / 2})" text-anchor="middle" fill="#222">Cost to pass (US dollars, log scale)</text>`);
  out.push(`<text x="${left - 8}" y="${neverY + 4}" text-anchor="end" fill="#444">never passed</text>`);
  out.push(`<text x="${left - 8}" y="${voidY + 4}" text-anchor="end" fill="#444">void</text>`);

  TASKS.forEach((task, ti) => {
    const x0 = left + ti * panelW;
    out.push(`<rect x="${x0 + 4}" y="${top - 40}" width="${panelW - 8}" height="${plotH + 85}" fill="none" stroke="#cccccc"/>`);
    out.push(`<text x="${x0 + panelW / 2}" y="${top - 46}" text-anchor="middle" font-weight="bold" fill="#222">Task ${task}</text>`);
    TOOLS.forEach((tool, ci) => {
      const cx = x0 + 20 + (ci + 0.5) * ((panelW - 40) / TOOLS.length);
      out.push(`<text x="${cx}" y="${voidY + 30}" text-anchor="end" transform="rotate(-35 ${cx} ${voidY + 30})" fill="#222">${esc(TOOL_NAMES[tool])}</text>`);
      for (const a of s.slots.filter((x) => x.tool === tool && x.task === task && x.valid)) {
        const dx = (a.rep - 3) * 5;
        if (a.costToPass === Infinity) {
          const px = cx + dx, py = neverY;
          out.push(`<path d="M${px - 3.5},${py - 3.5}L${px + 3.5},${py + 3.5}M${px - 3.5},${py + 3.5}L${px + 3.5},${py - 3.5}" stroke="#b00020" stroke-width="1.6"><title>${tool} task ${task} rep ${a.rep}: never passed</title></path>`);
        } else if (a.costToPass !== null) {
          out.push(`<circle cx="${(cx + dx).toFixed(1)}" cy="${y(a.costToPass).toFixed(1)}" r="3.5" fill="#1f4e79" fill-opacity="0.8"><title>${tool} task ${task} rep ${a.rep}: $${a.costToPass.toFixed(2)}</title></circle>`);
        }
      }
      const voids = s.voidList.filter((v) => !v.sentinel && v.tool === tool && v.task === task);
      voids.forEach((v, i) => {
        const px = cx + (i - (voids.length - 1) / 2) * 6;
        out.push(`<rect x="${(px - 3).toFixed(1)}" y="${voidY - 3}" width="6" height="6" fill="none" stroke="#666" stroke-width="1.2"><title>${esc(v.attemptId)}: void (${esc(v.reasons.map((r) => r.rule).join(", "))})</title></rect>`);
      });
    });
  });

  const ly = height - 14;
  out.push(`<circle cx="${left + 6}" cy="${ly - 4}" r="3.5" fill="#1f4e79"/><text x="${left + 14}" y="${ly}">cost to pass, one attempt</text>`);
  out.push(`<path d="M${left + 186},${ly - 7.5}L${left + 193},${ly - 0.5}M${left + 186},${ly - 0.5}L${left + 193},${ly - 7.5}" stroke="#b00020" stroke-width="1.6"/><text x="${left + 200}" y="${ly}">never passed</text>`);
  out.push(`<rect x="${left + 296}" y="${ly - 7}" width="6" height="6" fill="none" stroke="#666"/><text x="${left + 308}" y="${ly}">void attempt (re-run)</text>`);
  out.push(`</svg>`);
  return out.join("\n") + "\n";
}
