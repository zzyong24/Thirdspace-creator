import type {AgenticToolOutcome} from "@creatoros/contract/execution-worker";

/** 浏览器准备被宿主明确阻止；原始读取不能把它改成 HTTP 或网络错误。 */
export class ResearchReadBlockedError extends Error {
  readonly outcome: AgenticToolOutcome;
  constructor(outcome: AgenticToolOutcome) { super("BROWSER_READ_BLOCKED"); this.outcome=structuredClone(outcome); }
}
