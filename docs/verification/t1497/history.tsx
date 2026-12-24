import * as React from "react";
import { createRoot } from "react-dom/client";
import { OverlayController } from "@/components/overlays/overlay-controller";
import { AICopilotDialog } from "@/components/overlays/ai-copilot-dialog";
import { getLiveChatSession } from "@/features/copilot/live-chat-session";
import { conversationStorageOwner } from "@/features/copilot/conversation-persistence";
import { Chat } from "@ai-sdk/react";
const label = JSON.stringify([conversationStorageOwner(), "global"]);
const session = getLiveChatSession(
  label,
  (state) =>
    new Chat({
      id: label,
      transport: {
        sendMessages: (request) => state.transport.sendMessages(request),
        reconnectToStream: (request) =>
          state.transport.reconnectToStream(request),
      },
      sendAutomaticallyWhen: (input) => state.shouldResume?.(input) ?? false,
    }),
);
// 各条数代表不同会话。单轮尾部追加不更换已有消息的身份。
const message = (i, series) => ({
  id: "set-" + series + "-turn-" + i,
  role: i % 2 ? "assistant" : "user",
  parts: [
    {
      type: "text",
      text:
        i % 2
          ? "**第" +
            (i + 1) +
            "条** 为一条对照说明。\n\n- 先确定这次要解决的具体问题，并保留材料。\n- 确认使用范围，再逐条检查结果。" +
            (window.richHistory
              ? "\n\n| 来源 | 进展 |\n| --- | --- |\n| https://example.invalid/record | ~~草稿~~ 已复核 |"
              : "")
          : "请帮我归纳第" + (i + 1) + "条记录的重点。",
    },
  ],
});
const root = createRoot(document.getElementById("app"));
function app() {
  return (
    <OverlayController>
      <AICopilotDialog pathname="/" />
    </OverlayController>
  );
}
window.testHistory = (n) => {
  session.chat.messages = Array.from({ length: n }, (_, i) => message(i, n));
};
window.testAppendAssistant = () => {
  session.chat.messages = [
    ...session.chat.messages,
    message(session.chat.messages.length + 1, session.chat.messages.length),
  ];
};
window.testMount = (open) => {
  root.render(open ? app() : null);
};
window.testLength = () => session.chat.messages.length;
window.testStatus = () => session.chat.status;
window.testHistory(10);
window.testMount(true);
