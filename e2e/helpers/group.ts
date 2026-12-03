// Trạng thái một nhóm kịch bản (plan F17 Mục 4): mốc bắt đầu cho K-SC6 và outcome TADSS kỳ vọng cho K-OUT kiểm dồn cuối nhóm.
// Giữ trong file chứ không trong biến module vì Playwright khởi động lại worker sau mỗi test hỏng (mất biến module).
// File gắn với mã lượt dựng dữ liệu: lượt mới (seed mới) thì bắt đầu lại.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadRun, RESULTS_DIR } from "../setup/env";
import { Sc6Window } from "./sc6";

export interface ExpectedOutcome {
  scenario: string;
  bookingCode: string;
  decisionId: string;
  outcome: string;
}

interface GroupState {
  runId: string;
  from: string;
  outcomes: ExpectedOutcome[];
}

function groupFile(group: string): string {
  return path.join(RESULTS_DIR, `group-${group}.json`);
}

function save(group: string, state: GroupState): void {
  mkdirSync(RESULTS_DIR, { recursive: true });
  writeFileSync(groupFile(group), JSON.stringify(state, null, 2), "utf8");
}

/** Đọc trạng thái nhóm; chưa có hoặc của lượt cũ thì mở nhóm mới với mốc bắt đầu là bây giờ */
export function loadGroup(group: string): GroupState {
  const runId = loadRun().runId;
  const file = groupFile(group);
  if (existsSync(file)) {
    const state = JSON.parse(readFileSync(file, "utf8")) as GroupState;
    if (state.runId === runId) return state;
  }
  const state: GroupState = { runId, from: new Date().toISOString(), outcomes: [] };
  save(group, state);
  return state;
}

/** Ghi một outcome kỳ vọng để kiểm dồn ở cuối nhóm (job báo outcome của BE chạy 5 phút một lần) */
export function expectOutcome(group: string, expected: ExpectedOutcome): void {
  const state = loadGroup(group);
  state.outcomes = state.outcomes.filter((o) => o.decisionId !== expected.decisionId).concat(expected);
  save(group, state);
}

/** Khoảng thời gian của nhóm cho K-SC6, đóng ở thời điểm gọi */
export function closedSc6Window(group: string): Sc6Window {
  const window = new Sc6Window(new Date(loadGroup(group).from));
  window.close();
  return window;
}
