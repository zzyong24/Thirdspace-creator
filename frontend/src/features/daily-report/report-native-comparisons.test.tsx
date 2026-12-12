import {describe,it,expect} from "vitest";
import {render,screen} from "@testing-library/react";
import {ReportNativeComparisons} from "./report-native-comparisons";
import {ReportBar} from "./report-details";
import {dailyReportCsv} from "./report-export";
import {buildShareModel} from "./share-model";
import {nativeMetric,totals} from "./report-metrics";
import {overviewMetrics,type DailyReport} from "./report-metrics";
const report:DailyReport={date:"2026-09-01",timeZone:"Asia/Shanghai",generatedAt:"2026-10-01T00:00:00Z",accountId:"g",accountName:"组",positioning:null,warnings:[],recentWorks:[],works:[{publicationId:"v",projectId:"pv",platform:"douyin",title:"视频作品",publishedAt:"2026-09-01T00:00:00Z",capturedAt:null,script:null,metrics:{views:0},traffic:[]},{publicationId:"a",projectId:"pa",platform:"wechatOfficial",title:"文章作品",publishedAt:"2026-09-01T00:00:00Z",capturedAt:null,script:null,metrics:{reads:20},traffic:[]},{publicationId:"missing",projectId:"pm",platform:"kuaishou",title:"未采集作品",publishedAt:"2026-09-01T00:00:00Z",capturedAt:null,script:null,metrics:{},traffic:[]}]};
describe("原生指标与坐标",()=>{
 it("小红书只给浏览指标绘图，保留零和其他口径的文字说明",()=>{
  const work={...report.works[0]!,platform:"xiaohongshu",metrics:{views:0}};
  const view=render(<ReportNativeComparisons report={{...report,works:[work]}}/>);
  expect(screen.getAllByRole("figure")).toHaveLength(1);
  expect(screen.getByRole("figure",{name:"浏览比较"})).toHaveTextContent("0 次");
  expect(screen.getByText("当前筛选作品不含视频播放指标")).toBeVisible();
  expect(screen.getByText("当前筛选作品不含文章阅读指标")).toBeVisible();
  view.rerender(<ReportNativeComparisons report={{...report,works:[{...work,metrics:{}}]}}/>);
  expect(screen.getByText("尚未采集浏览指标")).toBeVisible();
  expect(screen.getByText("0/1 条有数据")).toBeVisible();
  expect(view.container.querySelector('[data-slot="report-browses-svg"]')).toBeNull();
 });
 it("整期没有发布时只说明一次，不显示空图或采集时间说明",()=>{
  render(<ReportNativeComparisons report={{...report,works:[]}}/>);
  expect(screen.getAllByText("所选期间暂无发布记录")).toHaveLength(1);
  expect(screen.queryByRole("figure")).toBeNull();
  expect(screen.queryByText(/指标截至各作品采集时刻/)).toBeNull();
 });
 it("浏览独立比较，卡片、战报、CSV 同口径，保留实测零并排除未采集读数",()=>{
  const works=[...report.works,
    {...report.works[0]!,publicationId:"note",platform:"xiaohongshu",metrics:{views:90}},
    {...report.works[0]!,publicationId:"x",platform:"x",metrics:{views:0}},
    {...report.works[0]!,publicationId:"missing-x",platform:"x",metrics:{}},
    {...report.works[0]!,publicationId:"wx",platform:"wechatOfficialAccount",metrics:{views:5}},
  ];
  const mixed={...report,works};
  expect(nativeMetric(works[3]!,"views")).toBeNull();
  expect(nativeMetric(works[4]!,"browses")).toBe(0);
  expect(totals(mixed).find(m=>m.key==="views")?.value).toBe(0);
  expect(overviewMetrics(mixed,works[3]).find(m=>m.label==="累计浏览")).toMatchObject({value:"90",note:expect.stringContaining("2/3")});
  expect(buildShareModel(mixed)).toMatchObject({
   views:{value:0,coverage:1,expected:2},reads:{value:25,coverage:2,expected:2},
   browses:{value:90,coverage:2,expected:3},
  });
  const csv=dailyReportCsv(mixed);
  expect(csv).toContain('"累计播放","累计阅读","累计浏览"');
  expect(csv.split("\r\n").find(row=>row.includes("小红书"))).toContain('"","","90"');
  const {container}=render(<ReportNativeComparisons report={mixed}/>);
  expect(container.querySelector('[data-slot="report-views"]')).not.toHaveTextContent("小红书");
  expect(container.querySelector('[data-slot="report-browses"]')).toHaveTextContent("90 次");
 });
 it("同一期同平台的两个账号可以辨认，并共用内容复盘入口",()=>{
  const works=[{...report.works[0]!,publicationId:"pub-a",projectId:"one-content",accountId:"account-a"},{...report.works[0]!,publicationId:"pub-b",projectId:"one-content",accountId:"account-b",metrics:{views:300}}];
  render(<ReportNativeComparisons report={{...report,works}} accountNames={{"account-a":"主账号","account-b":"品牌账号"}}/>);
  expect(screen.getByText("抖音 · 主账号")).toBeVisible();
  expect(screen.getByText("抖音 · 品牌账号")).toBeVisible();
  expect(screen.getAllByRole("link",{name:"视频作品 · 复盘 →"})).toHaveLength(1);
  expect(screen.getByRole("link",{name:"视频作品 · 复盘 →"})).toHaveAttribute("href","/projects/one-content/review?startDate=2026-09-01&endDate=2026-09-01");
 });
 it("文章阅读与视频播放各自有共同坐标、单位和真实零",()=>{const {container}=render(<ReportNativeComparisons report={report}/>);expect(screen.getByRole("heading",{name:"视频播放比较"})).toBeVisible();expect(screen.getByRole("heading",{name:"文章阅读比较"})).toBeVisible();expect(screen.getByText("0 次")).toBeVisible();expect(screen.getByText("20 次")).toBeVisible();expect(container.querySelector('[data-slot="report-reads-axis"]')).toBeTruthy();expect(screen.getByText(/暂无指标快照：快手/)).toBeVisible();expect(screen.getByRole("link",{name:"未采集作品 · 复盘 →"})).toHaveAttribute("href","/projects/pm/review?startDate=2026-09-01&endDate=2026-09-01");});
 it("公众号没有视频口径与支持口径未采集明确区分",()=>{const view=render(<ReportNativeComparisons report={{...report,works:[report.works[1]!]}}/>);expect(screen.getByText("当前筛选作品不含视频播放指标")).toBeVisible();view.rerender(<ReportNativeComparisons report={{...report,works:[{...report.works[0]!,metrics:{}}]}}/>);expect(screen.getByText("尚未采集视频播放指标")).toBeVisible();expect(view.container.querySelector('[data-slot="report-views-svg"]')).toBeNull();});
 it("摘要不会把文章阅读算为播放，阅读独立保留",()=>{const metrics=overviewMetrics(report,report.works[0]);expect(metrics.find(m=>m.label==="文章累计阅读")?.value).toBe("20");expect(metrics.find(m=>m.label==="视频累计播放")?.value).toBe("0");});
 it("未知比例不绘制零条；真实比例展示0/50/100百分比坐标",()=>{const view=render(<ReportBar label="未知留存" value={null}/>);expect(view.container.querySelector('[style*="width"]')).toBeNull();view.rerender(<ReportBar label="真实留存" value={20}/>);expect(screen.getByText("0%")).toBeVisible();expect(screen.getByText("100%")).toBeVisible();});
});
