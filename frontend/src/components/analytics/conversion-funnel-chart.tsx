"use client";

/** 顺序由复盘依据决定，互动次数可能多于播放次数，图表和文字必须一致。 */

import * as React from "react";
import type { EChartsOption } from "echarts";

import { EChart, useChartTokens } from "@/components/analytics/echarts-base";

export interface FunnelStage {
  readonly label: string;
  readonly value: number;
}

export interface ConversionFunnelChartProps {
  readonly data: ReadonlyArray<FunnelStage>;
  readonly testId?: string;
}

export function ConversionFunnelChart({
  data,
  testId = "conversion-funnel-chart",
}: ConversionFunnelChartProps) {
  const tokens = useChartTokens();

  const option = React.useMemo<EChartsOption>(() => {
    const max = Math.max(...data.map((d) => d.value), 1);
    return {
      tooltip: {
        trigger: "item" as const,
        backgroundColor: tokens.surface,
        borderColor: tokens.border,
        borderWidth: 1,
        textStyle: { color: tokens.foreground, fontSize: 12 },
        formatter: (p) => {
          const one = Array.isArray(p) ? p[0] : p;
          const v = typeof one?.value === "number" ? one.value : null;
          return `${one?.name ?? ""}<br/>${v?.toLocaleString("zh-CN") ?? "—"}`;
        },
      },
      series: [
        {
          type: "funnel" as const,
          left: "4%",
          right: "4%",
          top: 8,
          bottom: 8,
          min: 0,
          max,
          minSize: "24%",
          maxSize: "100%",
          sort: "none" as const,
          gap: 2,
          funnelAlign: "center" as const,
          label: {
            show: true,
            position: "inside" as const,
            color: "#ffffff",
            fontSize: 11,
            // "{b}" = the data item's name (曝光 / 点击 / …). Built-in template →
            // no callback typing needed.
            formatter: "{b}",
          },
          labelLine: { show: false },
          itemStyle: {
            borderColor: tokens.surface,
            borderWidth: 1,
          },
          data: data.map((d, i) => ({
            name: d.label,
            value: d.value,
            itemStyle: { color: tokens.chart[i % tokens.chart.length] },
          })),
        },
      ],
    };
  }, [data, tokens]);

  return (
    <EChart
      option={option}
      testId={testId}
      className="h-40 w-full"
      style={{ height: "10rem", width: "100%" }}
    />
  );
}
