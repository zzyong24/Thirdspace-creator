import { desktopUpdateBlocker } from "@/lib/desktop-update-guard";
import {afterEach,it,expect,vi} from "vitest";
import {cleanup,render,screen,fireEvent,waitFor} from "@testing-library/react";
import {productionPlanV2} from "@creatoros/contract";
import {ProductionOverlayPanel} from "./production-overlay-panel";
const plan=()=>productionPlanV2.parse({editorVersion:2,mainTrack:{sources:[{sourceId:"s",assetId:"asset",assetFileId:"exact-file",fileDigest:"a".repeat(64),probeDigest:"b".repeat(64),timebase:{num:1,den:100},durationTicks:800,hasAudio:true}],clips:[{clipId:"clip",sourceId:"s",sourceInTicks:0,sourceOutTicks:800}]},overlayDraft:{meta:{title:"保留真实稿面"},scenes:[{id:"scene",title:"已有场景",startSec:0,endSec:8,cards:[],extension:{keep:true}}],captions:[{id:"caption",cn:"原字幕",start:1,end:2,anchor:{kind:"clip",clipId:"clip",sourceInTicks:100,sourceOutTicks:200},emphasis:[{text:"原",startChar:0,endChar:1,startSec:1,endSec:1.5}]}],broll:[{id:"broll",file:`overlay-${"c".repeat(64)}.video`,at:2,durationSec:2,label:"确切现场",anchor:{kind:"timeline",startUs:2000000,endUs:4000000},extension:{keep:true}}],delivery:{width:1920,height:1080,fps:30}},sourceTranscripts:[],extension:{keep:true}});
afterEach(cleanup);
it("编辑字幕走真实保存，保留源转写与片段锚点并清除失效旧重点词",async()=>{
 const onSave=vi.fn().mockResolvedValue(undefined);render(<ProductionOverlayPanel plan={plan()} durationUs={8000000} disabled={false} onSave={onSave}/>);fireEvent.click(screen.getByText("字幕、画面卡片与插入视频"));fireEvent.change(await screen.findByLabelText("编辑画面项"),{target:{value:"caption"}});const text=screen.getByLabelText("中文字幕");fireEvent.change(text,{target:{value:"明确手改字幕"}});fireEvent.blur(text);fireEvent.click(screen.getByRole("button",{name:"保存所选画面项"}));await waitFor(()=>expect(onSave).toHaveBeenCalledOnce());const next=productionPlanV2.parse(onSave.mock.calls[0][0]);expect(next.overlayDraft.captions[0]).toMatchObject({cn:"明确手改字幕",anchor:plan().overlayDraft.captions[0].anchor});expect(next.overlayDraft.captions[0].emphasis).toBeUndefined();expect(next.mainTrack).toEqual(plan().mainTrack);expect(next.sourceTranscripts).toEqual([]);expect(next.extension).toEqual({keep:true});
});
it("手工新增字幕只用用户文本与确切微秒范围，不伪造原始词句时间码",async()=>{
 const onSave=vi.fn().mockResolvedValue(undefined);render(<ProductionOverlayPanel plan={plan()} durationUs={8000000} disabled={false} onSave={onSave}/>);fireEvent.click(screen.getByText("字幕、画面卡片与插入视频"));fireEvent.change(await screen.findByLabelText("新增画面文本"),{target:{value:"用户明确字幕"}});fireEvent.change(screen.getByLabelText("新增画面开始（成片秒）"),{target:{value:"1.000001"}});fireEvent.change(screen.getByLabelText("新增画面结束（成片秒）"),{target:{value:"2"}});fireEvent.click(screen.getByRole("button",{name:"新增字幕并保存"}));await waitFor(()=>expect(onSave).toHaveBeenCalledOnce());const next=productionPlanV2.parse(onSave.mock.calls[0][0]);expect(next.overlayDraft.captions.at(-1)).toMatchObject({cn:"用户明确字幕",anchor:{kind:"timeline",startUs:1000001,endUs:2000000}});expect(next.sourceTranscripts).toEqual([]);expect(next.overlayDraft.captions[0]).toEqual(plan().overlayDraft.captions[0]);
});
it("插入视频编辑保留确切文件引用和未知扩展，失败保留手工输入",async()=>{
 const onSave=vi.fn().mockRejectedValue(Error("版本冲突，原稿保留"));render(<ProductionOverlayPanel plan={plan()} durationUs={8000000} disabled={false} onSave={onSave}/>);fireEvent.click(screen.getByText("字幕、画面卡片与插入视频"));fireEvent.change(await screen.findByLabelText("编辑画面项"),{target:{value:"broll"}});expect(screen.queryByLabelText("替换素材")).not.toBeInTheDocument();const label=screen.getByLabelText("素材说明");fireEvent.change(label,{target:{value:"手工说明"}});fireEvent.blur(label);fireEvent.click(screen.getByRole("button",{name:"保存所选画面项"}));await screen.findByRole("alert");expect(screen.getByLabelText("素材说明")).toHaveValue("手工说明");expect(onSave.mock.calls[0][0].overlayDraft.broll[0]).toMatchObject({label:"手工说明",file:plan().overlayDraft.broll[0].file,extension:{keep:true},anchor:plan().overlayDraft.broll[0].anchor});
});

it("新增字幕和已有画面项各自保护重启，编辑失败保留保护，成功提交后释放", async () => {
  const onSave=vi.fn().mockRejectedValueOnce(Error("保存未确认")).mockResolvedValue(undefined);
  render(<ProductionOverlayPanel plan={plan()} durationUs={8000000} disabled={false} onSave={onSave}/>);
  fireEvent.click(screen.getByText("字幕、画面卡片与插入视频"));
  const create = await screen.findByLabelText("新增画面文本");
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.change(create,{target:{value:"新文字"}});
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.change(create,{target:{value:""}});
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.change(screen.getByLabelText("编辑画面项"),{target:{value:"caption"}});
  const caption=screen.getByLabelText("中文字幕") as HTMLTextAreaElement;
  const saved=caption.value;
  const start=screen.getByLabelText("画面开始（成片秒）") as HTMLInputElement;
  const initialStart=start.value;
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.change(start,{target:{value:"0.25"}});
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.change(start,{target:{value:initialStart}});
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.change(caption,{target:{value:"新字幕"}});
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.change(caption,{target:{value:saved}});
  expect(desktopUpdateBlocker()).toBeNull();
  fireEvent.change(caption,{target:{value:"手工字幕"}});
  fireEvent.blur(caption);
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.click(screen.getByText("保存所选画面项"));
  await screen.findByRole("alert");
  expect(desktopUpdateBlocker()).toContain("未保存");
  fireEvent.click(screen.getByText("保存所选画面项"));
  await waitFor(() => expect(desktopUpdateBlocker()).toBeNull());
});
