// Reporter P6-73: chạy xong ra MỘT file HTML tự chứa cho người đọc không chuyên — `e2e/results/BAO_CAO_E2E_MOI_NHAT.html`.
// Đầu trang kết luận chung; mỗi kịch bản có từng bước kèm ảnh chụp sau bước (ảnh nhúng base64, không cần thư mục kèm);
// kịch bản hỏng có lỗi nói bằng lời, ảnh lúc hỏng, đường dẫn video / trace. Bản có ngày giờ ở `results/reports/`, giữ 5 bản gần nhất.
// Xong thì nạp kết quả vào bảng "Kiểm thử" của TADSS (`perf/board.py playwright`), bản tổng BAO_CAO_MOI_NHAT.html có link sang file này.
import { spawnSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { FullConfig, Reporter, TestCase, TestResult, TestStep } from "@playwright/test/reporter";

const KEEP_REPORTS = 5;
const LATEST = "BAO_CAO_E2E_MOI_NHAT.html";

interface Options {
  /** Thư mục ghi báo cáo, tương đối với file cấu hình */
  outputDir?: string;
  /** File JSON của reporter "json" để nạp vào bảng Kiểm thử */
  jsonFile?: string;
  /** Repo TADSS-Runtime (chứa perf/board.py) */
  tadssRepoDir?: string;
}

interface Entry {
  test: TestCase;
  result: TestResult;
}

const STATUS_TEXT: Record<string, { label: string; css: string }> = {
  passed: { label: "ĐẠT", css: "ok" },
  failed: { label: "HỎNG", css: "bad" },
  timedOut: { label: "HỎNG (quá giờ)", css: "bad" },
  interrupted: { label: "BỊ DỪNG", css: "warn" },
  skipped: { label: "BỎ QUA", css: "skip" },
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (ch) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[ch] ?? ch);
}

export function stripAnsi(text: string): string {
  // eslint không cho ký tự điều khiển trong regex literal ⇒ dựng từ chuỗi
  return text.replace(new RegExp(String.fromCharCode(27) + "\\[[0-9;]*m", "g"), "");
}

/** Giải thích lỗi của Playwright bằng lời thường; chi tiết kỹ thuật để phần mở rộng */
export function plainError(message: string): string {
  const text = stripAnsi(message);
  if (/toHaveURL|waitForURL/.test(text)) return "Trang không chuyển tới địa chỉ mong đợi trong thời gian chờ.";
  if (/toBeVisible|waiting for (getBy|locator)/i.test(text)) return "Không thấy trên màn hình phần tử mà kịch bản chờ (nút, chữ hoặc thông báo).";
  if (/toHaveText|toContainText/.test(text)) return "Màn hình hiện nội dung khác với mong đợi.";
  if (/toEqual|toBe\(|toStrictEqual|toBeCloseTo/.test(text)) return "Số liệu hoặc trạng thái kiểm được khác với mong đợi.";
  if (/Timeout|timed out|exceeded/i.test(text)) return "Chờ quá lâu mà hệ thống chưa phản hồi.";
  if (/ECONNREFUSED|fetch failed|net::ERR/i.test(text)) return "Không kết nối được tới hệ thống (BE, DB hoặc trang web không chạy).";
  if (/E2E: /.test(text)) return text.split("\n")[0].replace(/^.*E2E: /, "");
  return "Kịch bản gặp lỗi không mong đợi.";
}

function vnTime(date: Date): string {
  return new Intl.DateTimeFormat("vi-VN", {
    timeZone: "Asia/Ho_Chi_Minh",
    hour: "2-digit",
    minute: "2-digit",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hourCycle: "h23",
  }).format(date);
}

function stamp(date: Date): string {
  const vn = new Date(date.getTime() + 7 * 3600_000);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${vn.getUTCFullYear()}${pad(vn.getUTCMonth() + 1)}${pad(vn.getUTCDate())}-${pad(vn.getUTCHours())}${pad(vn.getUTCMinutes())}${pad(vn.getUTCSeconds())}`;
}

function seconds(ms: number): string {
  return ms >= 60_000 ? `${Math.floor(ms / 60_000)} phút ${Math.round((ms % 60_000) / 1000)} giây` : `${(ms / 1000).toFixed(1).replace(".", ",")} giây`;
}

function image(attachment: TestResult["attachments"][number], stepTitle?: string): string {
  const body = attachment.body ?? (attachment.path && existsSync(attachment.path) ? readFileSync(attachment.path) : null);
  if (!body) return "";
  // Ảnh của bước: bỏ phần tên bước đã có ở dòng tiêu đề (tên ảnh đặt ở helpers/step.ts)
  const caption = escapeHtml(stepTitle ? attachment.name.replace(` — ${stepTitle}`, "") : attachment.name);
  return `<figure><img loading="lazy" alt="${caption}" src="data:${attachment.contentType};base64,${body.toString("base64")}"><figcaption>${caption}</figcaption></figure>`;
}

// Chỉ các bước do kịch bản đặt tên (helpers/step.ts ⇒ category "test.step"); bước con của Playwright (expect, click) không hiện
function userSteps(steps: TestStep[]): TestStep[] {
  return steps.flatMap((s) => (s.category === "test.step" ? [s] : userSteps(s.steps)));
}

function allSteps(steps: TestStep[]): TestStep[] {
  return steps.flatMap((s) => [s, ...allSteps(s.steps)]);
}

// Ảnh của một bước: Playwright gắn mỗi lần attach vào một bước con riêng (category "test.attach") ⇒ gom từ các bước con
// không phải bước do kịch bản đặt tên (bước lồng "test.step" có ảnh riêng của nó)
function ownAttachments(stepItem: TestStep): TestStep["attachments"] {
  return [...stepItem.attachments, ...stepItem.steps.filter((s) => s.category !== "test.step").flatMap(ownAttachments)];
}

function renderStep(stepItem: TestStep, index: number): string {
  const failed = Boolean(stepItem.error);
  const images = ownAttachments(stepItem)
    .filter((a) => a.contentType.startsWith("image/"))
    .map((a) => image(a, stepItem.title))
    .join("");
  const children = userSteps(stepItem.steps);
  return `<li class="${failed ? "bad" : "ok"}">
  <div class="step-title"><span class="mark">${failed ? "✗" : "✓"}</span> Bước ${index + 1}: ${escapeHtml(stepItem.title)} <span class="muted">(${seconds(stepItem.duration)})</span></div>
  ${failed && stepItem.error?.message ? `<div class="why">${escapeHtml(plainError(stepItem.error.message))}</div>` : ""}
  ${images ? `<div class="shots">${images}</div>` : ""}
  ${children.length ? `<ol class="sub">${children.map(renderStep).join("")}</ol>` : ""}
</li>`;
}

function relativeLink(fromDir: string, file: string): string {
  return path.relative(fromDir, file).split(path.sep).join("/");
}

function renderCase({ test, result }: Entry, index: number, reportDir: string): string {
  const status = STATUS_TEXT[result.status] ?? STATUS_TEXT.failed;
  const steps = userSteps(result.steps);
  const stepImageNames = new Set(allSteps(result.steps).flatMap((s) => s.attachments.map((a) => a.name)));
  const looseImages = result.attachments.filter((a) => a.contentType.startsWith("image/") && !stepImageNames.has(a.name));
  const files = result.attachments.filter((a) => a.path && !a.contentType.startsWith("image/"));
  const error = result.errors[0]?.message ?? result.error?.message;
  const annotations = test.annotations.filter((a) => a.description);
  return `<section class="case ${status.css}" id="case-${index + 1}">
  <h2><span class="badge ${status.css}">${status.label}</span> ${escapeHtml(test.title)}</h2>
  <p class="muted">${escapeHtml(path.basename(test.location.file))} · ${seconds(result.duration)}</p>
  ${error ? `<div class="error"><strong>Vì sao hỏng:</strong> ${escapeHtml(plainError(error))}<details><summary>Chi tiết kỹ thuật</summary><pre>${escapeHtml(stripAnsi(error))}</pre></details></div>` : ""}
  ${annotations.length ? `<ul class="notes">${annotations.map((a) => `<li><strong>${escapeHtml(a.type)}:</strong> ${escapeHtml(a.description ?? "")}</li>`).join("")}</ul>` : ""}
  ${steps.length ? `<ol class="steps">${steps.map(renderStep).join("")}</ol>` : ""}
  ${looseImages.length ? `<div class="shots">${looseImages.map((a) => image(a)).join("")}</div>` : ""}
  ${files.length ? `<p class="files">Tệp kèm (xem lại thao tác): ${files.map((a) => `<a href="${escapeHtml(relativeLink(reportDir, a.path ?? ""))}">${escapeHtml(a.name)}</a>`).join(" · ")}</p>` : ""}
</section>`;
}

const STYLE = `
body{font-family:system-ui,"Segoe UI",Roboto,sans-serif;margin:0;background:#f5f7f6;color:#14231b;line-height:1.5}
main{max-width:1180px;margin:0 auto;padding:24px}
h1{margin:0 0 4px;font-size:26px} h2{font-size:18px;margin:0 0 4px}
.muted{color:#5b6b62;font-size:13px}
.verdict{padding:16px 20px;border-radius:12px;margin:16px 0;font-size:20px;font-weight:700}
.verdict.ok{background:#e3f6e7;color:#145a26}.verdict.bad{background:#fde5e3;color:#8a1c12}.verdict.warn{background:#fff4d6;color:#7a5600}
table{border-collapse:collapse;width:100%;background:#fff;border-radius:12px;overflow:hidden;margin-bottom:24px}
th,td{padding:8px 12px;border-bottom:1px solid #e4e9e6;text-align:left;font-size:14px} th{background:#eef2ef}
.badge{display:inline-block;padding:2px 8px;border-radius:6px;font-size:12px;font-weight:700;vertical-align:middle}
.badge.ok{background:#1f7a3a;color:#fff}.badge.bad{background:#c0392b;color:#fff}.badge.warn{background:#d68910;color:#fff}.badge.skip{background:#8a948e;color:#fff}
.case{background:#fff;border-radius:12px;padding:18px 20px;margin-bottom:20px;border-left:6px solid #1f7a3a}
.case.bad{border-left-color:#c0392b}.case.warn{border-left-color:#d68910}.case.skip{border-left-color:#8a948e}
.error{background:#fdecea;border-radius:8px;padding:10px 14px;margin:10px 0}
pre{white-space:pre-wrap;font-size:12px;background:#f6f6f6;padding:8px;border-radius:6px;max-height:320px;overflow:auto}
ol.steps,ol.sub{padding-left:20px} ol.steps>li{margin:12px 0}
.step-title{font-weight:600}.mark{display:inline-block;width:18px}
li.bad>.step-title{color:#a52a1d}.why{color:#a52a1d;font-size:14px;margin:4px 0}
.shots{display:flex;flex-wrap:wrap;gap:10px;margin-top:8px}
figure{margin:0;max-width:560px}figure img{width:100%;border:1px solid #d5ddd8;border-radius:8px;cursor:zoom-in}
figure img.zoom{position:fixed;inset:2vh 2vw;width:96vw;height:96vh;object-fit:contain;background:#000c;z-index:10;cursor:zoom-out;border:0}
figcaption{font-size:12px;color:#5b6b62}
.files a{margin-right:6px}
`;

const SCRIPT = `document.addEventListener("click",e=>{if(e.target.tagName==="IMG")e.target.classList.toggle("zoom")});`;

export function renderReport(entries: Entry[], startedAt: Date, finishedAt: Date, baseUrl: string, reportDir: string): string {
  const scenarios = entries.filter((e) => !/^(Chuẩn bị|Dọn dẹp)/.test(e.test.title));
  const preparation = entries.filter((e) => /^(Chuẩn bị|Dọn dẹp)/.test(e.test.title));
  const passed = scenarios.filter((e) => e.result.status === "passed").length;
  const skipped = scenarios.filter((e) => e.result.status === "skipped").length;
  const failed = scenarios.length - passed - skipped;
  const prepFailed = preparation.filter((e) => e.result.status !== "passed" && e.result.status !== "skipped");
  const verdictCss = failed > 0 || prepFailed.length > 0 ? "bad" : skipped > 0 ? "warn" : "ok";
  const verdict =
    prepFailed.length > 0
      ? `CHƯA CHẠY ĐƯỢC: bước chuẩn bị bị lỗi (${prepFailed.map((e) => escapeHtml(e.test.title)).join(", ")})`
      : failed > 0
        ? `CHƯA ĐẠT: ${failed}/${scenarios.length} kịch bản hỏng`
        : `ĐẠT: ${passed}/${scenarios.length} kịch bản${skipped ? `, ${skipped} bỏ qua` : ""}`;
  const all = [...preparation.filter((e) => e.test.title.startsWith("Chuẩn bị")), ...scenarios, ...preparation.filter((e) => e.test.title.startsWith("Dọn dẹp"))];
  const rows = all
    .map((entry, i) => {
      const status = STATUS_TEXT[entry.result.status] ?? STATUS_TEXT.failed;
      return `<tr><td>${i + 1}</td><td><a href="#case-${i + 1}">${escapeHtml(entry.test.title)}</a></td><td><span class="badge ${status.css}">${status.label}</span></td><td>${seconds(entry.result.duration)}</td></tr>`;
    })
    .join("");
  return `<!doctype html><html lang="vi"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Báo cáo E2E SmashCourt ${escapeHtml(vnTime(finishedAt))}</title><style>${STYLE}</style></head><body><main>
<h1>Báo cáo kiểm thử giao diện (E2E) — SmashCourt</h1>
<p class="muted">Chạy lúc ${escapeHtml(vnTime(startedAt))} → ${escapeHtml(vnTime(finishedAt))} · trang web ${escapeHtml(baseUrl)} · mỗi kịch bản là một người dùng thật thao tác trên trình duyệt, hệ thống phía sau là bản deploy của nhóm.</p>
<div class="verdict ${verdictCss}">Kết luận: ${verdict}</div>
<p>Cách đọc: mỗi kịch bản dưới đây liệt kê từng bước và ảnh màn hình ngay sau bước đó (bấm vào ảnh để phóng to). Kịch bản hỏng có dòng "Vì sao hỏng", ảnh lúc hỏng và video quay lại thao tác.</p>
<table><thead><tr><th>#</th><th>Kịch bản</th><th>Kết quả</th><th>Thời gian</th></tr></thead><tbody>${rows}</tbody></table>
${all.map((entry, i) => renderCase(entry, i, reportDir)).join("\n")}
</main><script>${SCRIPT}</script></body></html>`;
}

class HtmlReport implements Reporter {
  private readonly entries: Entry[] = [];
  private startedAt = new Date();
  private config: FullConfig | null = null;

  constructor(private readonly options: Options = {}) {}

  onBegin(config: FullConfig): void {
    this.config = config;
    this.startedAt = new Date();
  }

  onTestEnd(test: TestCase, result: TestResult): void {
    const existing = this.entries.findIndex((e) => e.test.id === test.id);
    if (existing >= 0) this.entries[existing] = { test, result };
    else this.entries.push({ test, result });
  }

  async onEnd(): Promise<void> {
    const configDir = this.config?.configFile ? path.dirname(this.config.configFile) : process.cwd();
    const outputDir = path.resolve(configDir, this.options.outputDir ?? "results");
    const reportsDir = path.join(outputDir, "reports");
    mkdirSync(reportsDir, { recursive: true });
    const finishedAt = new Date();
    const baseUrl = String(this.config?.projects[0]?.use.baseURL ?? "");

    const latest = path.join(outputDir, LATEST);
    writeFileSync(latest, renderReport(this.entries, this.startedAt, finishedAt, baseUrl, outputDir), "utf8");
    const dated = path.join(reportsDir, `BAO_CAO_E2E_${stamp(finishedAt)}.html`);
    copyFileSync(latest, dated);
    for (const old of readdirSync(reportsDir).filter((f) => /^BAO_CAO_E2E_\d{8}-\d{6}\.html$/.test(f)).sort().slice(0, -KEEP_REPORTS)) {
      rmSync(path.join(reportsDir, old), { force: true });
    }
    console.log(`\nBáo cáo E2E: ${latest}`);
    this.feedBoard(configDir, latest);
  }

  // Nạp vào bảng "Kiểm thử" của TADSS và để bản tổng có link sang báo cáo này; thiếu python / repo TADSS thì chỉ báo, không làm hỏng lượt
  private feedBoard(configDir: string, latest: string): void {
    const tadssDir = path.resolve(configDir, this.options.tadssRepoDir ?? "../../TADSS-Runtime");
    const jsonFile = path.resolve(configDir, this.options.jsonFile ?? "results/results.json");
    const board = path.join(tadssDir, "perf", "board.py");
    if (!existsSync(board) || !existsSync(jsonFile)) {
      console.log("Bảng Kiểm thử: bỏ qua (không thấy perf/board.py hoặc results.json)");
      return;
    }
    const run = spawnSync("python", [board, "playwright", jsonFile, "--report", latest], {
      cwd: tadssDir,
      encoding: "utf8",
      env: { ...process.env, PYTHONIOENCODING: "utf-8" },
    });
    const output = `${run.stdout ?? ""}${run.stderr ?? ""}`.trim();
    console.log(run.status === 0 ? `Bảng Kiểm thử: đã nạp. ${output.split("\n").pop() ?? ""}` : `Bảng Kiểm thử: nạp lỗi (${run.status}): ${output.slice(-400)}`);
  }
}

export default HtmlReport;
