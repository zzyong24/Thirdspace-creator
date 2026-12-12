interface Props {
  resetHref: string;
  invalid?: boolean;
  review?: boolean;
}

export function WorkspaceError({ resetHref, invalid, review }: Props) {
  return (
    <section role="alert" className="flex flex-col items-start gap-3 rounded-panel border border-border bg-surface p-4">
      <p className="text-sm">
        {invalid
          ? "筛选条件无效。请重置后重新选择平台、账号和日期。"
          : "暂时无法核实所选范围的数据，请刷新页面或重置筛选。"}
        {review && "手动复盘和历史记录仍可使用。"}
      </p>
      <a className="text-sm font-medium text-brand underline underline-offset-4" href={resetHref}>
        重置筛选
      </a>
    </section>
  );
}
