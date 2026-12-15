import "server-only";

/** 安装前的可撤销检查与正式关库共享同一个入口。登记和暂停之间没有异步间隔。 */
export function createDesktopUpdateStop() {
  const active = new Set<symbol>();
  // 启动恢复和空队列轮询也必须在关库前结束，但它们本身不代表用户正在执行任务。
  const polling = new Set<symbol>();
  let closing: Promise<boolean> | undefined;

  function begin(entries: Set<symbol>) {
    if (closing) return;
    const id = Symbol();
    entries.add(id);
    return () => {
      entries.delete(id);
    };
  }

  const busy = () => active.size > 0 || polling.size > 0;

  function close(idle: () => Promise<boolean>, dispose: () => Promise<void>): Promise<boolean> {
    if (closing) return closing;
    if (busy()) return Promise.resolve(false);
    // 先同步封闭入口。只有在尚未开始停止工作进程和浏览器时可以恢复接单。
    closing = Promise.resolve().then(async () => {
      try {
        if (!(await idle())) {
          closing = undefined;
          return false;
        }
      } catch (error) {
        closing = undefined;
        throw error;
      }
      // disposer 可能已经释放部分资源。无论成功或失败都保留本次结果，禁止重新装配。
      await dispose();
      return true;
    });
    return closing;
  }

  return {
    tryBegin: () => begin(active),
    tryPoll: () => begin(polling),
    close,
    paused: () => !!closing,
    busy,
    writing: () => active.size > 0,
  };
}

// Next 分别打包路由，服务端共享进程中的活动与停机结果。
const owner = globalThis as typeof globalThis & {
  __creatorosUpdateStop?: ReturnType<typeof createDesktopUpdateStop>;
};
export const desktopUpdateStop = (owner.__creatorosUpdateStop ??= createDesktopUpdateStop());
